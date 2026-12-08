// pages/api/teacher/watermark.js
// ===================================================================
// 💧 [APP] قراءة/حفظ إعدادات العلامة المائية لكورس أو مادة (تطبيق المدرس)
// نفس عقد /api/dashboard/teacher/watermark.js لكن بمصادقة Bearer (verifyTeacher):
//   GET  ?level=course|subject&id=
//   POST { level, id, settings }
// ===================================================================
import { verifyTeacher } from '../../../lib/teachers/teacherAuth';
import { loadWatermarkForEditor, saveWatermarkSettings } from '../../../lib/content/watermarkHelper';

export default async (req, res) => {
  if (req.method !== 'GET' && req.method !== 'POST') {
    return res.status(405).json({ error: 'Method Not Allowed' });
  }

  const teacher = await verifyTeacher(req);
  if (teacher.error) return res.status(teacher.status).json({ error: teacher.error });

  const auth = { teacherId: teacher.teacherId, isSuperAdmin: false };

  try {
    if (req.method === 'GET') {
      const { level, id } = req.query;
      const result = await loadWatermarkForEditor({ level, id, auth });
      return res.status(result.status).json(result.body);
    }

    const { level, id, settings } = req.body || {};
    const result = await saveWatermarkSettings({ level, id, settings, auth });
    return res.status(result.status).json(result.body);
  } catch (err) {
    console.error('watermark (app) error:', err);
    return res.status(500).json({ error: 'حدث خطأ غير متوقع' });
  }
};
