// pages/api/auth/reset-password.js
import { supabase } from '../../../lib/core/supabaseClient';
import bcrypt from 'bcryptjs';
import { consumeVerifyToken } from '../../../lib/auth/otpHelper';
import { verifyClientAttestation, ATTESTATION_FAILED_MESSAGE } from '../../../lib/auth/clientAttestation'; // 🆕 App Check / هواوي / القائمة البيضاء
import { invalidateUserCaches } from '../../../lib/access/accessCache'; // 🗄️ إبطال الكاش (cacheConfig.js)

import { normalizeEmail, EMAIL_REGEX } from '../../../lib/auth/emailNormalize';

export default async (req, res) => {
  if (req.method !== 'POST') return res.status(405).json({ success: false, message: 'Method Not Allowed' });

  const appSecret = req.headers['x-app-secret'];
  if (appSecret !== process.env.APP_SECRET) {
    return res.status(403).json({ success: false, message: 'غير مصرح لك باستخدام هذا الرابط' });
  }

  let { email, verifyToken, newPassword } = req.body;

  if (!email || !EMAIL_REGEX.test(normalizeEmail(email))) {
    return res.status(400).json({ success: false, message: 'يرجى إدخال بريد إلكتروني صحيح' });
  }
  if (!verifyToken) {
    return res.status(400).json({ success: false, message: 'يجب التحقق من البريد الإلكتروني أولاً' });
  }
  if (!newPassword || newPassword.length < 6) {
    return res.status(400).json({ success: false, message: 'كلمة المرور يجب أن تكون 6 أحرف على الأقل' });
  }

  const emailToCheck = normalizeEmail(email);

  try {
    // 🆕 البحث عن الحساب مبكراً: نحتاج user_id لمطابقة القائمة البيضاء، ونتيجته
    //    تُستخدم لاحقاً بدل استعلام ثانٍ.
    const { data: user } = await supabase
      .from('users')
      .select('id')
      .eq('email', emailToCheck)
      .maybeSingle();

    // 🆕 إثبات أن الطلب من تطبيقنا الأصلي. يتم *قبل* استهلاك verifyToken
    //    (لمرة واحدة) حتى لا يضيع الرمز على المستخدم لو فشل الإثبات.
    const attestation = await verifyClientAttestation(req, [user?.id], 'ResetPassword API');
    if (!attestation.ok) {
      return res.status(attestation.status).json({
        success: false,
        message: ATTESTATION_FAILED_MESSAGE,
        code: attestation.reason,
      });
    }

    // تأكيد أن verifyToken صالح وفعلاً ناتج عن تحقق OTP ناجح لهذا البريد
    // بغرض "reset_password" تحديداً (لا يمكن استخدام توكن تسجيل الدخول هنا).
    const isEmailVerified = await consumeVerifyToken({
      email: emailToCheck,
      purpose: 'reset_password',
      verifyToken,
    });

    if (!isEmailVerified) {
      return res.status(400).json({
        success: false,
        message: 'رمز التحقق غير صالح أو منتهي الصلاحية. يرجى إعادة طلب رمز جديد.',
      });
    }

    if (!user) {
      return res.status(400).json({ success: false, message: 'لا يوجد حساب مرتبط بهذا البريد الإلكتروني' });
    }

    const hashedPassword = await bcrypt.hash(newPassword, 10);

    // تحديث كلمة المرور + إبطال أي جلسة دخول حالية (JWT) وتصفير قفل
    // المحاولات الفاشلة، تماماً كما يحدث بعد نجاح تسجيل الدخول.
    const { error: updateError } = await supabase
      .from('users')
      .update({
        password: hashedPassword,
        jwt_token: null,
        windows_jwt_token: null, // تغيير كلمة المرور يخرّج الموبايل والويندوز معاً
        failed_attempts: 0,
        lockout_until: null,
      })
      .eq('id', user.id);

    if (updateError) throw updateError;

    invalidateUserCaches(user.id); // 🗄️ الجلسة القديمة أُبطلت في الداتابيز، نبطلها في الكاش أيضاً

    return res.status(200).json({ success: true, message: 'تم تغيير كلمة المرور بنجاح' });
  } catch (error) {
    console.error('reset-password error:', error);
    return res.status(500).json({ success: false, message: 'خطأ في السيرفر' });
  }
};
