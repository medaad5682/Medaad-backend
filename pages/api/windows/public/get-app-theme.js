// 🪟 نفس get-app-theme.js الأصلي بالحرف — نقطة عامة بالكامل أصلاً (بدون أي
// تحقق لا على الموبايل ولا هنا)، فمفيش داعي لنسخة منفصلة فعليًا غير
// الإبقاء عليها هنا كمان عشان "اقتصارها على /api/windows بالكامل".
import { getSettings } from '../../../../lib/cache/appSettingsCache';
import { APP_THEME_SETTING_KEY, parseStoredTheme } from '../../../../lib/content/appThemeHelper';

export default async function handler(req, res) {
  if (req.method !== 'GET') {
    return res.status(405).json({ success: false, message: 'Method not allowed' });
  }

  try {
    const stored = await getSettings([APP_THEME_SETTING_KEY]);
    const theme = parseStoredTheme(stored[APP_THEME_SETTING_KEY]);

    res.setHeader('Cache-Control', 'no-store');
    return res.status(200).json({
      success: true,
      version: theme ? theme.version : 0,
      colors: theme ? theme.colors : null,
    });
  } catch (err) {
    console.error('[windows/get-app-theme] error:', err.message);
    return res.status(500).json({ success: false, message: 'Server Error' });
  }
}
