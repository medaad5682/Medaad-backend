import { supabase } from '../core/supabaseClient';

// ============================================================
// 🔎 مساعد مشترك لصفحة "فريق العمل" (إضافة مشرف)
// يُستخدم في:
//   - pages/api/dashboard/teacher/team.js  (لوحة تحكم المدرس)
//   - pages/api/teacher/team.js            (تطبيق المدرس)
// ============================================================

/**
 * 🔧 تطبيع معرّف المستخدم القادم من الـ body.
 * users.id قد يكون رقماً (bigint) أو نصاً (uuid) حسب الجدول، والـ JSON يعيده كما هو،
 * لذلك لا نفرض النوع 'string' (كان هذا سبب الخطأ "userId is required":
 * الفرونت يرسل id كرقم فيُرفض). نقبل نصاً آمناً أو عدداً صحيحاً موجباً،
 * ونُرجع القيمة بنفس نوعها الأصلي (أو null لو غير صالحة).
 */
export function normalizeUserId(raw) {
  if (typeof raw === 'number') {
    return Number.isSafeInteger(raw) && raw > 0 ? raw : null;
  }
  if (typeof raw === 'string') {
    const v = raw.trim();
    return v.length > 0 && v.length <= 64 && /^[A-Za-z0-9_-]+$/.test(v) ? v : null;
  }
  return null;
}

// إخفاء معظم رقم الهاتف (نُبقي آخر 3 أرقام فقط)
export const maskPhone = (p) =>
  p ? '*'.repeat(Math.max(0, String(p).length - 3)) + String(p).slice(-3) : '';

// إخفاء الإيميل: حرفان من الاسم + النطاق كاملاً (مثال: ah***@gmail.com)
export const maskEmail = (e) => {
  if (!e || !String(e).includes('@')) return '';
  const [name, domain] = String(e).split('@');
  return `${name.slice(0, 2)}${'*'.repeat(Math.max(1, name.length - 2))}@${domain}`;
};

/**
 * 🔒 بحث بمطابقة تامة 100% عن طلاب بالمعرّف: اسم مستخدم أو رقم هاتف أو إيميل.
 *  - لا بحث جزئي (يمنع تخمين/تسريب بيانات الطلاب).
 *  - فلاتر .eq منفصلة بدل .or(string) حتى لا يمكن حقن شروط في الفلتر.
 *  - لو المدخل فيه "@" نعتبره إيميل (الإيميلات تُحفظ lowercase في signup)،
 *    غير ذلك نبحث في اسم المستخدم ورقم الهاتف.
 *
 * @param {string} rawQuery
 * @returns {Promise<{ results: Array<{id, first_name, username, phone, email}>, error: any }>}
 *   النتائج خام (يجب تقنيعها قبل إرسالها للمستخدم).
 */
export async function findStudentsByIdentifier(rawQuery) {
  const q = typeof rawQuery === 'string' ? rawQuery.trim() : '';
  if (q.length < 3 || q.length > 64) return { results: [], error: null };

  const base = () =>
    supabase.from('users').select('id, first_name, username, phone, email').eq('role', 'student');

  let queries;
  if (q.includes('@')) {
    queries = [base().eq('email', q.toLowerCase()).limit(1)];
  } else {
    queries = [base().eq('username', q).limit(1), base().eq('phone', q).limit(5)];
  }

  const responses = await Promise.all(queries);
  const failed = responses.find((r) => r.error);
  if (failed) return { results: [], error: failed.error };

  const seen = new Set();
  const results = responses
    .flatMap((r) => r.data || [])
    .filter((u) => (seen.has(u.id) ? false : (seen.add(u.id), true)));

  return { results, error: null };
}

/**
 * يحوّل نتيجة خام إلى الشكل الآمن المُرسَل للعميل (بيانات مُقنّعة).
 */
export const toPublicCandidate = (u) => ({
  id: u.id,
  first_name: u.first_name,
  username: u.username,
  phone: maskPhone(u.phone),
  email: maskEmail(u.email),
});

/**
 * يحدّد الطالب المستهدف للترقية من الـ body:
 *   - userId (مفضّل — من نتيجة البحث)
 *   - أو identifier (username/phone/email) بمطابقة تامة، بشرط أن تكون النتيجة واحدة فقط.
 * @returns {Promise<{ id?: string|number, status?: number, error?: string }>}
 */
export async function resolvePromoteTarget(body) {
  const direct = normalizeUserId(body?.userId);
  if (direct !== null) return { id: direct };

  if (typeof body?.identifier === 'string' && body.identifier.trim()) {
    const { results, error } = await findStudentsByIdentifier(body.identifier);
    if (error) return { status: 500, error: error.message };
    if (results.length === 0) return { status: 404, error: 'لم يتم العثور على طالب بهذه البيانات' };
    if (results.length > 1) return { status: 409, error: 'يوجد أكثر من حساب بهذه البيانات، اختر الحساب من نتائج البحث' };
    return { id: results[0].id };
  }

  return { status: 400, error: 'userId is required' };
}
