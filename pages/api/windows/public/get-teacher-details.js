import { supabase } from '../../../../lib/core/supabaseClient';
import { BASE_URL } from '../../../../lib/core/config';
import { isWindowsAppRequest } from '../../../../lib/auth/authHelperWindows'; // 🪟 x-app-secret + x-platform فقط

export default async (req, res) => {
  if (req.method !== 'GET') {
    return res.status(405).json({ message: 'Method Not Allowed' });
  }

  if (!isWindowsAppRequest(req)) {
    return res.status(403).json({ error: 'Invalid app signature' });
  }

  const { teacherId } = req.query;
  if (!teacherId) return res.status(400).json({ error: 'Missing Id' });

  try {
    const { data: teacher } = await supabase
      .from('teachers')
      .select('id, name, bio, specialty, whatsapp_number, profile_image')
      .eq('id', teacherId)
      .single();

    if (!teacher) return res.status(404).json({ error: 'Not found' });

    // ملاحظة: get-avatar نقطة عامة بلا أي تحقق أصلاً (تعرض ملف ثابت فقط)،
    // فنعتمد عليها هي نفسها بدون نسخة Windows منفصلة.
    if (teacher.profile_image && !teacher.profile_image.startsWith('http')) {
      teacher.profile_image = `${BASE_URL}/api/public/get-avatar?file=${teacher.profile_image}`;
    }

    const { data: courses } = await supabase
      .from('courses')
      .select('id, title, price, code')
      .eq('teacher_id', teacherId);

    return res.status(200).json({
      ...teacher,
      courses: courses || []
    });
  } catch (err) {
    console.error('Error in windows/get-teacher-details:', err);
    return res.status(500).json({ error: err.message });
  }
};
