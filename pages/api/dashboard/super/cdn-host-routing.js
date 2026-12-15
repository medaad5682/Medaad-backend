import { supabase } from '../../../../lib/core/supabaseClient';
import { requireSuperAdmin } from '../../../../lib/auth/dashboardHelper';
import {
  CDN_MODE_KEY,
  CDN_MODES,
  CDN_WHITELIST_TABLE,
  DEFAULT_CDN_MODE,
  getCdnBaseUrl,
  invalidateCdnRoutingCache,
  normalizeCdnMode,
} from '../../../../lib/media/cdnHostRouting';

// ==========================================================
// 🔎 البحث عن المستخدم من أي مُدخل (user_id / رقم هاتف / بريد / اسم مستخدم)
// نفس منطق القائمة البيضاء لـ App Check تماماً.
// ==========================================================
async function findUser(rawInput) {
  const columns = 'id, username, phone, email';
  const users = () => supabase.from('users').select(columns);

  if (/^\d+$/.test(rawInput)) {
    // رقم: نجرّبه كـ user_id أولاً، وإلا كرقم هاتف
    const { data: byId } = await users().eq('id', rawInput).maybeSingle();
    if (byId) return byId;
    const { data: byPhone } = await users().eq('phone', rawInput).maybeSingle();
    return byPhone || null;
  }

  if (rawInput.includes('@')) {
    const { data: byEmail } = await users().eq('email', rawInput.toLowerCase()).maybeSingle();
    return byEmail || null;
  }

  const { data: byUsername } = await users().eq('username', rawInput).maybeSingle();
  return byUsername || null;
}

// ==========================================================
// 🟢 GET: الوضع الحالي + عناصر القائمة البيضاء
// ==========================================================
async function handleGet(res) {
  try {
    const [modeRes, listRes] = await Promise.all([
      supabase.from('app_settings').select('value').eq('key', CDN_MODE_KEY).maybeSingle(),
      supabase.from(CDN_WHITELIST_TABLE).select('*').order('created_at', { ascending: false }),
    ]);

    if (modeRes.error) throw modeRes.error;
    if (listRes.error) throw listRes.error;

    return res.status(200).json({
      mode: modeRes.data ? normalizeCdnMode(modeRes.data.value) : DEFAULT_CDN_MODE,
      cdnHost: getCdnBaseUrl(),
      items: listRes.data || [],
    });
  } catch (err) {
    console.error('CDN Routing Get Error:', err);
    return res.status(500).json({ error: 'فشل جلب إعدادات تحويل الهوست' });
  }
}

// ==========================================================
// 🟠 الإجراءات (POST)
// ==========================================================
const actions = {
  // تغيير الوضع: all | whitelist
  async set_mode(payload) {
    const mode = String(payload?.mode || '').trim().toLowerCase();
    if (!Object.values(CDN_MODES).includes(mode)) {
      return { status: 400, body: { error: 'وضع غير صالح' } };
    }

    const { error } = await supabase
      .from('app_settings')
      .upsert({ key: CDN_MODE_KEY, value: mode }, { onConflict: 'key' });
    if (error) throw error;

    return {
      status: 200,
      body: {
        success: true,
        mode,
        message:
          mode === CDN_MODES.ALL
            ? '🌐 تم تفعيل التحويل على كل التطبيق'
            : '👥 تم تفعيل التحويل للمستخدمين المحددين فقط',
      },
    };
  },

  // إضافة طالب للقائمة البيضاء (مع استخراج user_id تلقائياً)
  async add(payload) {
    const rawInput = (payload?.value || '').trim();
    const note = (payload?.note || '').trim() || null;
    let label = (payload?.label || '').trim() || null;

    if (!rawInput) {
      return {
        status: 400,
        body: { error: 'يجب إدخال معرّف المستخدم (user_id) أو اسم المستخدم أو رقم الهاتف أو البريد الإلكتروني' },
      };
    }

    const matchedUser = await findUser(rawInput);
    const resolvedUserId = matchedUser ? String(matchedUser.id) : null;
    if (matchedUser && !label) label = matchedUser.username || null;

    // نخزّن user_id الحقيقي إن وُجد المستخدم، وإلا المُدخل كما هو كحل احتياطي
    const { error } = await supabase.from(CDN_WHITELIST_TABLE).insert({
      value: resolvedUserId || rawInput,
      label,
      note,
      is_active: true,
    });

    if (error) {
      if (error.code === '23505') {
        return { status: 400, body: { error: 'هذا المعرّف موجود بالفعل في القائمة' } };
      }
      throw error;
    }

    return {
      status: 200,
      body: {
        success: true,
        resolvedUserId,
        message: resolvedUserId
          ? `✅ تم العثور على المستخدم "${matchedUser.username}" وإضافته بمعرّف (user_id: ${resolvedUserId})`
          : '⚠️ لم يتم العثور على مستخدم مطابق حالياً، تمت إضافة القيمة كما هي (اسم مستخدم / هاتف / بريد) وستُطبَّق تلقائياً بمجرد وجود مستخدم بها',
      },
    };
  },

  // تفعيل / تعطيل عنصر
  async toggle(payload) {
    if (!payload?.id) return { status: 400, body: { error: 'معرّف العنصر مفقود' } };

    const { error } = await supabase
      .from(CDN_WHITELIST_TABLE)
      .update({ is_active: !!payload?.is_active })
      .eq('id', payload?.id);
    if (error) throw error;

    return {
      status: 200,
      body: { success: true, message: payload?.is_active ? '🟢 تم تفعيل العنصر' : '🔴 تم تعطيل العنصر' },
    };
  },

  // حذف عنصر نهائياً
  async delete(payload) {
    if (!payload?.id) return { status: 400, body: { error: 'معرّف العنصر مفقود' } };

    const { error } = await supabase.from(CDN_WHITELIST_TABLE).delete().eq('id', payload?.id);
    if (error) throw error;

    return { status: 200, body: { success: true, message: '🗑️ تم الحذف من القائمة' } };
  },
};

async function handlePost(req, res) {
  const { action, payload } = req.body || {};
  const run = Object.prototype.hasOwnProperty.call(actions, action) ? actions[action] : null;

  if (!run) return res.status(400).json({ error: 'إجراء غير معروف' });

  try {
    const result = await run(payload);
    // أي تعديل ناجح يمسح كاش الإعدادات ليسري فوراً
    if (result.status === 200) invalidateCdnRoutingCache();
    return res.status(result.status).json(result.body);
  } catch (err) {
    console.error('CDN Routing Admin Error:', err);
    return res.status(500).json({ error: err.message });
  }
}

export default async function handler(req, res) {
  // حماية المسار: السوبر أدمن فقط
  const authResult = await requireSuperAdmin(req, res);
  if (authResult?.error) return;

  if (req.method === 'GET') return handleGet(res);
  if (req.method === 'POST') return handlePost(req, res);

  return res.status(405).json({ error: 'Method Not Allowed' });
}
