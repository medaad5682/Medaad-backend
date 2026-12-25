// 🪟 نسخة Windows من check-version — تتحقق من المنصة windows فقط. لا حاجة
// لأي تحقق x-app-secret هنا (نفس سلوك النسخة الأصلية: نقطة عامة تماماً).
import { getAppVersionRow } from '../../../../lib/cache/appVersionCache';

export default async function handler(req, res) {
  if (req.method !== 'GET') {
    return res.status(405).json({ message: 'Method not allowed' });
  }

  const { platform } = req.query;

  if (platform !== 'windows') {
    return res.status(400).json({ message: 'Invalid platform. Must be "windows"' });
  }

  try {
    const { data, error } = await getAppVersionRow('windows');

    if (error) {
      if (error.code === 'PGRST116') {
        return res.status(404).json({ message: 'Version info not found for windows' });
      }
      throw error;
    }

    return res.status(200).json(data);
  } catch (error) {
    console.error('Check version (windows) error:', error);
    return res.status(500).json({ message: 'Internal server error' });
  }
}
