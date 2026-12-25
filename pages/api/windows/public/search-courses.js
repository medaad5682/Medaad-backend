import { supabase } from '../../../../lib/core/supabaseClient';
import { isWindowsAppRequest } from '../../../../lib/auth/authHelperWindows'; // 🪟 x-app-secret + x-platform فقط

// ============================================================
// 🔎 بحث عام في كل كورسات المتجر (نسخة Windows)
// ============================================================
// GET ?q=<term>  -> حتى 30 نتيجة تطابق العنوان أو الكود
// GET (بدون q)   -> فارغة (لا داعي لجلب كل شيء بدون كلمة بحث)
// ============================================================

export default async (req, res) => {
  if (req.method !== 'GET') {
    return res.status(405).json({ message: 'Method Not Allowed' });
  }

  if (!isWindowsAppRequest(req)) {
    return res.status(403).json({ message: 'Invalid app signature' });
  }

  const q = (req.query.q || '').toString().trim();

  if (!q) {
    return res.status(200).json({ success: true, courses: [] });
  }

  try {
    const escaped = q.replace(/[%_]/g, '');
    const isNumericCode = /^\d+$/.test(escaped);

    const { data: titleMatches, error: titleErr } = await supabase
      .from('view_course_details')
      .select('*')
      .ilike('course_title', `${escaped}%`)
      .order('course_title', { ascending: true })
      .limit(30);

    if (titleErr) throw titleErr;

    const merged = new Map();
    (titleMatches || []).forEach(course => merged.set(course.course_id, course));

    if (isNumericCode) {
      const { data: allCourses, error: allErr } = await supabase
        .from('view_course_details')
        .select('*');

      if (allErr) throw allErr;

      (allCourses || [])
        .filter(course => course.code != null && course.code.toString().startsWith(escaped))
        .forEach(course => merged.set(course.course_id, course));
    }

    const courses = Array.from(merged.values()).slice(0, 30);

    return res.status(200).json({ success: true, courses });
  } catch (err) {
    console.error('[SearchCourses API Windows Error]:', err.message);
    return res.status(500).json({ success: false, message: 'Server Error' });
  }
};
