// 🪟🛡️ إعدادات فحوصات الأمان لتطبيق Windows — التطبيق بيسأل عنها في كل فتحة
// (وكل فترة أثناء التشغيل، وعند الضغط على «إعادة المحاولة» في شاشة الحظر).
//
// - محمي بـ x-app-secret + x-platform (زي report-client-error)، عشان الرد
//   (اللي بيكشف أنهي فحوصات مقفولة) مايتجابش من أي حد بـ curl.
// - الرد أرقام/بوليانات فقط: مفيش أي نص شرح ولا كود خطأ.
// - غياب الصف في app_settings = الافتراضي (كل الفحوصات مفعّلة + تقارير).
// - قراءة مباشرة من الداتابيز (المفتاح مش في قايمة الكاش) → أي حفظ من الداشبورد بيبان فورًا.
import { getSettings } from '../../../../lib/cache/appSettingsCache';
import { isWindowsAppRequest } from '../../../../lib/auth/authHelperWindows';
import {
  WINDOWS_SECURITY_SETTING_KEY,
  buildAppPayload,
} from '../../../../lib/content/windowsSecurityConfigHelper';

export default async function handler(req, res) {
  if (req.method !== 'GET') {
    return res.status(405).json({ success: false, message: 'Method not allowed' });
  }

  if (!isWindowsAppRequest(req)) {
    return res.status(403).json({ success: false, message: 'Invalid app signature' });
  }

  res.setHeader('Cache-Control', 'no-store');

  try {
    const stored = await getSettings([WINDOWS_SECURITY_SETTING_KEY]);
    return res.status(200).json(buildAppPayload(stored[WINDOWS_SECURITY_SETTING_KEY]));
  } catch (err) {
    console.error('[windows/get-security-config] error:', err.message);
    // فشل السيرفر: التطبيق هيستخدم افتراضيه المدمج (كله مفعّل).
    return res.status(500).json({ success: false, message: 'Server Error' });
  }
}
