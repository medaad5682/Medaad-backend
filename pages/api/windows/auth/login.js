import { supabase } from '../../../../lib/core/supabaseClient';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { invalidateUserCaches } from '../../../../lib/access/accessCache';
import { sanitizeDeviceInfo } from '../../../../lib/auth/deviceInfo';
import { isWindowsAppRequest } from '../../../../lib/auth/authHelperWindows'; // 🪟 x-app-secret + x-platform فقط

export default async (req, res) => {
  if (req.method !== 'POST') return res.status(405).json({ message: 'Method Not Allowed' });

  // 🪟 مفتاح التطبيق + المنصة أول حاجة — قبل أي استعلام داتابيز، بدون
  // attestation وبدون قائمة بيضاء (غير موجودين في نسخة Windows).
  if (!isWindowsAppRequest(req)) {
    return res.status(403).json({ success: false, message: 'غير مصرح لك باستخدام هذا الرابط (Invalid App Secret)' });
  }

  const { identifier, password, deviceId, deviceInfo } = req.body;

  try {
    const normalizedIdentifier = (identifier || '').toString().replace(/[\u00AD\u061C\u180E\u200B-\u200F\u202A-\u202E\u2060-\u2064\u2066-\u2069\uFEFF]/g, '').trim();
    const identifierForEmail = normalizedIdentifier.toLowerCase().replace(/[(),]/g, '');
    const identifierSafe = normalizedIdentifier.replace(/[(),]/g, '');

    const { data: user } = await supabase
      .from('users')
      .select('id, password, first_name, username, is_admin, is_blocked, role, teacher_profile_id, failed_attempts, lockout_until')
      .or(`username.eq.${identifierSafe},phone.eq.${identifierSafe},email.eq.${identifierForEmail}`)
      .maybeSingle();

    if (!user) {
      return res.status(401).json({ success: false, message: 'بيانات الدخول غير صحيحة' });
    }

    // 🪟 حسابات المدرس/المشرف غير مدعومة على Windows خالص — رفض من السيرفر
    // كمان (الـ Flutter برضه بيرفضها، لكن ده احتياط ضد أي تلاعب بالعميل).
    if (user.role === 'teacher' || user.role === 'moderator') {
      return res.status(403).json({ success: false, message: 'حسابات المدرسين غير مدعومة في نسخة Windows.' });
    }

    if (user.is_blocked) {
      return res.status(403).json({ success: false, message: 'هذا الحساب محظور. تواصل مع الدعم.' });
    }

    if (user.lockout_until && new Date(user.lockout_until) > new Date()) {
      const remainingMinutes = Math.ceil((new Date(user.lockout_until) - new Date()) / 60000);
      return res.status(429).json({
        success: false,
        message: `تم حظر الدخول مؤقتاً لحماية الحساب. يرجى المحاولة بعد ${remainingMinutes} دقيقة.`
      });
    }

    const isMatch = await bcrypt.compare(password, user.password);

    if (!isMatch) {
      const newAttempts = (user.failed_attempts || 0) + 1;
      let lockoutUntil = null;

      if (newAttempts >= 5) {
        const lockoutMinutes = Math.pow(2, newAttempts - 5) * 5;
        lockoutUntil = new Date(Date.now() + lockoutMinutes * 60000).toISOString();
      }

      await supabase.from('users').update({
        failed_attempts: newAttempts,
        lockout_until: lockoutUntil
      }).eq('id', user.id);

      return res.status(401).json({ success: false, message: 'بيانات الدخول غير صحيحة' });
    }

    if (user.failed_attempts > 0 || user.lockout_until) {
      await supabase.from('users').update({
        failed_attempts: 0,
        lockout_until: null
      }).eq('id', user.id);
    }

    // 🔒 قفل جهاز واحد للحساب كله (موبايل أو ويندوز، أيهما سبق). أول جهاز
    // يسجل دخول (موبايل أو ويندوز) هو اللي بيتربط بالحساب؛ أي جهاز تاني
    // مختلف - حتى لو منصة مختلفة - بيترفض.
    const { data: deviceData, error: deviceErr } = await supabase
      .from('devices')
      .select('fingerprint, windows_fingerprint')
      .eq('user_id', user.id)
      .maybeSingle();
    if (deviceErr) throw deviceErr;

    // 🪟 نفس sanitizeDeviceInfo المشترك، لكن نفرض platform: 'windows' بعدها
    // (الدالة الأصلية بتفترض ios/android بس حسب بادئة البصمة).
    const cleanDeviceInfo = sanitizeDeviceInfo(deviceInfo && typeof deviceInfo === 'object' ? deviceInfo : { platform: 'windows' }, {
      fingerprint: deviceId,
      userAgent: req.headers['user-agent'],
    });
    if (cleanDeviceInfo) cleanDeviceInfo.platform = 'windows';

    if (!deviceId || typeof deviceId !== 'string') {
      return res.status(400).json({ success: false, message: 'بصمة الجهاز مطلوبة' });
    }

    const DEVICE_LOCK_MESSAGE = 'لا يمكن تسجيل الدخول من هذا الجهاز. الحساب مرتبط بجهاز آخر.';

    if (deviceData && deviceData.windows_fingerprint) {
      // بصمة ويندوز مسجلة مسبقاً: لازم تتطابق
      if (deviceData.windows_fingerprint !== deviceId) {
        return res.status(403).json({ success: false, message: DEVICE_LOCK_MESSAGE });
      }
    } else if (deviceData && deviceData.fingerprint) {
      // 🔒 الحساب مربوط بالفعل بجهاز موبايل - نرفض تسجيل دخول الويندوز من جهاز مختلف
      return res.status(403).json({ success: false, message: DEVICE_LOCK_MESSAGE });
    } else if (deviceData) {
      // فيه صف أجهزة (فاضي من الاتنين، مثلاً بعد تصفير إداري): نسجل بصمة الويندوز لأول مرة
      const { error: linkErr } = await supabase
        .from('devices')
        .update({ windows_fingerprint: deviceId })
        .eq('user_id', user.id);
      if (linkErr) throw linkErr;
    } else {
      // أول جهاز للحساب (ويندوز أولاً): بنسجل بصمة الويندوز وبصمة الموبايل تفضل فاضية
      const { error: insertErr } = await supabase.from('devices').insert({
        user_id: user.id,
        windows_fingerprint: deviceId
      });
      if (insertErr) throw insertErr;
    }

    if (cleanDeviceInfo) {
      try {
        const { error: infoError } = await supabase
          .from('devices')
          .update({ windows_device_info: cleanDeviceInfo })
          .eq('user_id', user.id);
        if (infoError) console.warn('⚠️ [Login Windows] تعذر حفظ device_info:', infoError.message);
      } catch (infoErr) {
        console.warn('⚠️ [Login Windows] تعذر حفظ device_info:', infoErr?.message || infoErr);
      }
    }

    // لا حسابات مدرس على Windows، فلا حاجة لمنطق صورة المدرس هنا خالص.
    const token = jwt.sign(
      {
        // 🔒 مفيش deviceId ولا username هنا: الـ JWT مش مشفّر وأي حد معاه
        // التوكن يقدر يقرا اللي جواه. ربط الجهاز بيتم من الداتابيز (windows_fingerprint).
        userId: user.id
      },
      process.env.JWT_SECRET,
      { expiresIn: '365d' }
    );

    // 🪟 توكن الويندوز في عمود مستقل: ما بيطردش جلسة الموبايل (والعكس)
    const { error: updateError } = await supabase
      .from('users')
      .update({ windows_jwt_token: token })
      .eq('id', user.id);

    if (updateError) throw updateError;

    invalidateUserCaches(user.id);

    console.log(`✅ [Login Windows Success]: User ID: ${user.id} | Username: ${user.username} | Device ID: ${deviceId}`);

    return res.status(200).json({
      success: true,
      token,
      user: {
        id: user.id,
        firstName: user.first_name,
        username: user.username,
        isAdmin: user.is_admin,
        role: user.role,
        profileImage: null
      }
    });

  } catch (err) {
    console.error('Login Windows Error:', err);
    return res.status(500).json({ success: false, message: 'خطأ في السيرفر' });
  }
};
