import { supabase } from '../../../../lib/core/supabaseClient';
import bcrypt from 'bcryptjs';
import { consumeVerifyToken } from '../../../../lib/auth/otpHelper';
import { applyAutoEnrollToUser } from '../../../../lib/access/autoEnrollHelper';
import { normalizeEmail, EMAIL_REGEX } from '../../../../lib/auth/emailNormalize';
import { isWindowsAppRequest } from '../../../../lib/auth/authHelperWindows'; // 🪟 x-app-secret + x-platform فقط

export default async (req, res) => {
  if (req.method !== 'POST') return res.status(405).json({ message: 'Method Not Allowed' });

  if (!isWindowsAppRequest(req)) {
    return res.status(403).json({ success: false, message: 'غير مصرح لك باستخدام هذا الرابط' });
  }

  const { firstName, username, password, phone, email, verifyToken } = req.body;

  const phoneToSave = (phone && phone !== 'null' && phone.trim() !== '') ? phone : null;

  if (!firstName || !username || !password) {
    return res.status(400).json({ success: false, message: 'الاسم واسم المستخدم وكلمة المرور حقول مطلوبة' });
  }

  const isEmailFlow = email !== undefined && email !== null && email !== '';

  let emailToSave = null;

  if (isEmailFlow) {
    if (!EMAIL_REGEX.test(normalizeEmail(email))) {
      return res.status(400).json({ success: false, message: 'يرجى إدخال بريد إلكتروني صحيح' });
    }
    if (!verifyToken) {
      return res.status(400).json({ success: false, message: 'يجب التحقق من البريد الإلكتروني أولاً' });
    }
    emailToSave = normalizeEmail(email);
  }

  const usernameRegex = /^[a-zA-Z0-9]+$/;
  if (!usernameRegex.test(username)) {
    return res.status(400).json({ success: false, message: 'اسم المستخدم يجب أن يحتوي على حروف إنجليزية وأرقام فقط.' });
  }

  if (password.length < 6) {
    return res.status(400).json({ success: false, message: 'كلمة المرور يجب أن تكون 6 أحرف على الأقل' });
  }

  try {
    const [
      isEmailVerified,
      { data: existingUser },
      { data: existingEmail },
      { data: existingPhone },
      hashedPassword,
    ] = await Promise.all([
      isEmailFlow
        ? consumeVerifyToken({ email: emailToSave, purpose: 'signup', verifyToken })
        : Promise.resolve(true),
      supabase.from('users').select('id').eq('username', username).maybeSingle(),
      isEmailFlow
        ? supabase.from('users').select('id').eq('email', emailToSave).maybeSingle()
        : Promise.resolve({ data: null }),
      phoneToSave
        ? supabase.from('users').select('id').eq('phone', phoneToSave).maybeSingle()
        : Promise.resolve({ data: null }),
      bcrypt.hash(password, 10),
    ]);

    if (isEmailFlow && !isEmailVerified) {
      return res.status(400).json({
        success: false,
        message: 'رمز التحقق غير صالح أو منتهي الصلاحية. يرجى إعادة التحقق من البريد الإلكتروني.',
      });
    }
    const emailVerified = isEmailFlow;

    if (existingUser) {
      return res.status(400).json({ success: false, message: 'اسم المستخدم مسجل بالفعل، اختر اسماً آخر.' });
    }

    if (isEmailFlow && existingEmail) {
      return res.status(400).json({ success: false, message: 'البريد الإلكتروني مسجل بالفعل.' });
    }

    if (phoneToSave && existingPhone) {
      return res.status(400).json({ success: false, message: 'رقم الهاتف مسجل مسبقاً. حاول تسجيل الدخول.' });
    }

    const insertPayload = {
      first_name: firstName,
      username: username,
      password: hashedPassword,
      phone: phoneToSave,
      is_admin: false,
      is_blocked: false
    };

    if (isEmailFlow) {
      insertPayload.email = emailToSave;
      insertPayload.email_verified = emailVerified;
    }

    const { data: createdUser, error: insertError } = await supabase
      .from('users')
      .insert(insertPayload)
      .select('id')
      .single();

    if (insertError) throw insertError;

    await applyAutoEnrollToUser(createdUser?.id);

    return res.status(200).json({ success: true, message: 'تم إنشاء الحساب بنجاح!' });

  } catch (error) {
    console.error('Signup Windows Error:', error);
    return res.status(500).json({ success: false, message: 'خطأ في السيرفر' });
  }
};
