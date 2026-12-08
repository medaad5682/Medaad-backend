// pages/api/dashboard/teacher/watermark.js
// ===================================================================
// 💧 [WEB] قراءة/حفظ إعدادات العلامة المائية لكورس أو مادة (لوحة المدرس)
//   GET  ?level=course|subject&id=      ← بيانات المحرر (own / parent / effective / limits)
//   POST { level, id, settings }        ← حفظ (settings=null أو بلوك=null ⇒ اتبع الأب)
// المنطق كله في lib/content/watermarkHelper.js (مشترك مع endpoint التطبيق).
// ===================================================================
import { requireTeacherOrAdmin } from '../../../../lib/auth/dashboardHelper';
import { loadWatermarkForEditor, saveWatermarkSettings } from '../../../../lib/content/watermarkHelper';

export default async (req, res) => {
  // requireTeacherOrAdmin يرسل رد الخطأ بنفسه عند الفشل
  const { user, error } = await requireTeacherOrAdmin(req, res);
  if (error) return;

  const auth = {
    teacherId: user.teacherId,
    isSuperAdmin: user.role === 'super_admin',
  };

  try {
    if (req.method === 'GET') {
      const { level, id } = req.query;
      const result = await loadWatermarkForEditor({ level, id, auth });
      return res.status(result.status).json(result.body);
    }

    if (req.method === 'POST') {
      const { level, id, settings } = req.body || {};
      const result = await saveWatermarkSettings({ level, id, settings, auth });
      return res.status(result.status).json(result.body);
    }

    return res.status(405).json({ error: 'Method Not Allowed' });
  } catch (err) {
    console.error('watermark (dashboard) error:', err);
    return res.status(500).json({ error: 'حدث خطأ غير متوقع' });
  }
};
