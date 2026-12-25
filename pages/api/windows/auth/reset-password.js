// pages/api/windows/auth/reset-password.js
import { supabase } from '../../../../lib/core/supabaseClient';
import bcrypt from 'bcryptjs';
import { consumeVerifyToken } from '../../../../lib/auth/otpHelper';
import { invalidateUserCaches } from '../../../../lib/access/accessCache';
import { normalizeEmail, EMAIL_REGEX } from '../../../../lib/auth/emailNormalize';
import { isWindowsAppRequest } from '../../../../lib/auth/authHelperWindows'; // 🪟 x-app-secret + x-platform فقط

export default async (req, res) => {
  if (req.method !== 'POST') return res.status(405).json({ success: false, message: 'Method Not Allowed' });

  if (!isWindowsAppRequest(req)) {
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
    const { data: user } = await supabase
      .from('users')
      .select('id')
      .eq('email', emailToCheck)
      .maybeSingle();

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

    invalidateUserCaches(user.id);

    return res.status(200).json({ success: true, message: 'تم تغيير كلمة المرور بنجاح' });
  } catch (error) {
    console.error('reset-password (windows) error:', error);
    return res.status(500).json({ success: false, message: 'خطأ في السيرفر' });
  }
};
