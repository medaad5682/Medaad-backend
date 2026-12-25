// pages/api/dashboard/teacher/platform-access.js
// ===================================================================
// 🪟📱 [WEB] قراءة/حفظ منصة التشغيل المسموحة لكورس أو مادة (لوحة المدرس)
//   GET  ?level=course|subject&id=      ← own / parent / effective
//   POST { level, id, allowed }         ← allowed: 'both'|'windows_only'|'mobile_only'|null
// المنطق كله في lib/content/platformAccessHelper.js (مشترك مع كل الـ endpoints).
// ===================================================================
import { requireTeacherOrAdmin } from '../../../../lib/auth/dashboardHelper';
import { loadPlatformAccessForEditor, savePlatformAccess } from '../../../../lib/content/platformAccessHelper';

export default async (req, res) => {
  const { user, error } = await requireTeacherOrAdmin(req, res);
  if (error) return;

  const auth = {
    teacherId: user.teacherId,
    isSuperAdmin: user.role === 'super_admin',
  };

  try {
    if (req.method === 'GET') {
      const { level, id } = req.query;
      const result = await loadPlatformAccessForEditor({ level, id, auth });
      return res.status(result.status).json(result.body);
    }

    if (req.method === 'POST') {
      const { level, id, allowed } = req.body || {};
      const result = await savePlatformAccess({ level, id, allowed, auth });
      return res.status(result.status).json(result.body);
    }

    return res.status(405).json({ error: 'Method Not Allowed' });
  } catch (err) {
    console.error('platform-access (dashboard) error:', err);
    return res.status(500).json({ error: 'حدث خطأ غير متوقع' });
  }
};
