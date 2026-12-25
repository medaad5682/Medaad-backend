// pages/api/windows/auth/verify-otp.js
import { verifyOtp } from '../../../../lib/auth/otpHelper';
import { normalizeEmail } from '../../../../lib/auth/emailNormalize';
import { isWindowsAppRequest } from '../../../../lib/auth/authHelperWindows'; // 🪟 x-app-secret + x-platform فقط

// 🪟 change_email مش مستخدم في تطبيق Windows
const ALLOWED_PURPOSES = ['signup', 'reset_password'];

export default async (req, res) => {
  if (req.method !== 'POST') return res.status(405).json({ success: false, message: 'Method Not Allowed' });

  if (!isWindowsAppRequest(req)) {
    return res.status(403).json({ success: false, message: 'غير مصرح لك باستخدام هذا الرابط' });
  }

  let { email, code, purpose } = req.body;
  purpose = ALLOWED_PURPOSES.includes(purpose) ? purpose : 'signup';

  if (!email || !code) {
    return res.status(400).json({ success: false, message: 'البريد الإلكتروني والرمز مطلوبان' });
  }
  email = normalizeEmail(email);

  try {
    const result = await verifyOtp({ email, code, purpose });

    if (!result.ok) {
      return res.status(result.status).json({ success: false, message: result.message });
    }

    return res.status(200).json({
      success: true,
      message: 'تم التحقق من البريد الإلكتروني بنجاح',
      verifyToken: result.verifyToken,
    });
  } catch (error) {
    console.error('verify-otp (windows) error:', error);
    return res.status(500).json({ success: false, message: 'خطأ في السيرفر' });
  }
};
