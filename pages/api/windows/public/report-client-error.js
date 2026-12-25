// 🪟 بديل Firebase Crashlytics لنسخة Windows — تسجيل في لوج السيرفر بس
// (console)، بدون أي حفظ في قاعدة البيانات. الـ Flutter يرسل لها من
// core/services/crash_reporter.dart.
import jwt from 'jsonwebtoken';
import { isWindowsAppRequest } from '../../../../lib/auth/authHelperWindows';

const clip = (v, max) => (typeof v === 'string' ? v.slice(0, max) : v);

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ success: false, message: 'Method not allowed' });
  }

  if (!isWindowsAppRequest(req)) {
    return res.status(403).json({ success: false, message: 'Invalid app signature' });
  }

  // فحص ناعم: المستخدم مش شرط يكون مسجّل دخول (ممكن الخطأ يحصل قبل تسجيل
  // الدخول)، فلو مفيش توكن صالح نسجّله بدون user_id.
  let userId = null;
  const authHeader = req.headers['authorization'];
  if (authHeader && authHeader.startsWith('Bearer ')) {
    try {
      const decoded = jwt.verify(authHeader.split(' ')[1], process.env.JWT_SECRET);
      userId = decoded?.userId || null;
    } catch (e) {
      // توكن غير صالح/منتهي — يُسجَّل بدون user_id
    }
  }

  const body = req.body || {};
  if (!body.message) {
    return res.status(400).json({ success: false, message: 'Missing message' });
  }

  try {
    const breadcrumbs = Array.isArray(body.breadcrumbs) ? body.breadcrumbs.slice(0, 30) : [];
    const customKeys = (body.custom_keys && typeof body.custom_keys === 'object') ? body.custom_keys : {};
    const fatal = body.fatal === true;

    const report = {
      user_id: userId,
      platform: 'windows',
      app_version: clip(body.app_version, 50) || null,
      fatal,
      message: clip(body.message, 1000),
      reason: clip(body.reason, 500) || null,
      stack: clip(body.stack, 6000) || null,
      breadcrumbs,
      custom_keys: customKeys,
      occurred_at: body.occurred_at || new Date().toISOString(),
    };

    // fatal → console.error (أوضح في معظم لوحات اللوج)، غير كده console.warn.
    const logFn = fatal ? console.error : console.warn;
    logFn('[windows-client-error]', JSON.stringify(report));

    return res.status(200).json({ success: true });
  } catch (err) {
    console.error('[windows/report-client-error] logging failed:', err.message);
    return res.status(200).json({ success: false });
  }
}
