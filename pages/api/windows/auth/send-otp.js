// pages/api/windows/auth/send-otp.js
import { supabase } from '../../../../lib/core/supabaseClient';
import { requestOtp, maskEmail } from '../../../../lib/auth/otpHelper';
import { normalizeEmail, EMAIL_REGEX } from '../../../../lib/auth/emailNormalize';
import { isWindowsAppRequest } from '../../../../lib/auth/authHelperWindows'; // 🪟 x-app-secret + x-platform فقط

const USERNAME_REGEX = /^[a-zA-Z0-9]+$/;
const PHONE_REGEX = /^01[0-9]{9}$/;
// 🪟 change_email مش مستخدم في تطبيق Windows خالص — signup وreset_password بس
const ALLOWED_PURPOSES = ['signup', 'reset_password'];

export default async (req, res) => {
  if (req.method !== 'POST') return res.status(405).json({ success: false, message: 'Method Not Allowed' });

  if (!isWindowsAppRequest(req)) {
    return res.status(403).json({ success: false, message: 'غير مصرح لك باستخدام هذا الرابط' });
  }

  let { email, purpose, username, phone, identifier } = req.body;
  purpose = ALLOWED_PURPOSES.includes(purpose) ? purpose : 'signup';

  try {
    if (purpose === 'reset_password') {
      const rawIdentifierBase = (identifier ?? username ?? phone ?? email ?? '').toString().trim();
      const rawIdentifierEmail = normalizeEmail(rawIdentifierBase);
      const rawIdentifier = EMAIL_REGEX.test(rawIdentifierEmail) ? rawIdentifierEmail : rawIdentifierBase;

      if (!rawIdentifier) {
        return res.status(400).json({ success: false, message: 'يرجى إدخال اسم المستخدم أو رقم الهاتف أو البريد الإلكتروني' });
      }

      const genericError = { success: false, message: 'لا يوجد حساب مطابق للبيانات المدخلة' };

      let query = supabase.from('users').select('id, email').limit(1);

      if (EMAIL_REGEX.test(rawIdentifier)) {
        query = query.eq('email', rawIdentifier.toLowerCase());
      } else if (PHONE_REGEX.test(rawIdentifier)) {
        query = query.eq('phone', rawIdentifier);
      } else if (USERNAME_REGEX.test(rawIdentifier)) {
        query = query.eq('username', rawIdentifier);
      } else {
        return res.status(400).json(genericError);
      }

      const { data: existing } = await query.maybeSingle();

      if (!existing || !existing.email) {
        return res.status(400).json(genericError);
      }

      const accountEmail = existing.email;

      const result = await requestOtp({ email: accountEmail, purpose });

      if (!result.ok) {
        return res.status(result.status).json({ success: false, message: result.message });
      }

      return res.status(200).json({
        success: true,
        message: 'تم إرسال رمز التحقق إلى بريدك الإلكتروني',
        email: accountEmail,
        maskedEmail: maskEmail(accountEmail),
      });
    }

    // signup: يعمل دائماً على بريد إلكتروني صريح أرسله العميل
    email = normalizeEmail(email);
    if (!email || !EMAIL_REGEX.test(email)) {
      return res.status(400).json({ success: false, message: 'يرجى إدخال بريد إلكتروني صحيح' });
    }

    if (purpose === 'signup') {
      if (!username || !USERNAME_REGEX.test(username)) {
        return res.status(400).json({ success: false, message: 'اسم المستخدم يجب أن يحتوي على حروف إنجليزية وأرقام فقط.' });
      }

      const phoneToCheck = (phone && phone !== 'null' && String(phone).trim() !== '') ? String(phone).trim() : null;
      if (phoneToCheck && !PHONE_REGEX.test(phoneToCheck)) {
        return res.status(400).json({ success: false, message: 'رقم هاتف غير صالح (11 رقم يبدأ بـ 01)' });
      }

      const { data: existingEmail } = await supabase
        .from('users')
        .select('id')
        .eq('email', email)
        .maybeSingle();

      if (existingEmail) {
        return res.status(400).json({ success: false, message: 'البريد الإلكتروني مسجل بالفعل' });
      }

      const { data: existingUsername } = await supabase
        .from('users')
        .select('id')
        .eq('username', username)
        .maybeSingle();

      if (existingUsername) {
        return res.status(400).json({ success: false, message: 'اسم المستخدم مسجل بالفعل، اختر اسماً آخر.' });
      }

      if (phoneToCheck) {
        const { data: existingPhone } = await supabase
          .from('users')
          .select('id')
          .eq('phone', phoneToCheck)
          .maybeSingle();

        if (existingPhone) {
          return res.status(400).json({ success: false, message: 'رقم الهاتف مسجل مسبقاً. حاول تسجيل الدخول.' });
        }
      }
    }

    const result = await requestOtp({ email, purpose });

    if (!result.ok) {
      return res.status(result.status).json({ success: false, message: result.message });
    }

    return res.status(200).json({ success: true, message: 'تم إرسال رمز التحقق إلى بريدك الإلكتروني' });
  } catch (error) {
    console.error('send-otp (windows) error:', error);
    return res.status(500).json({ success: false, message: 'خطأ في السيرفر' });
  }
};
