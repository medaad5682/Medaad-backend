import { supabase } from '../../../../lib/core/supabaseClient';
import { requireTeacherOrAdmin } from '../../../../lib/auth/dashboardHelper';
import { getExamQuestionStats } from '../../../../lib/cache/examStatsCache';

export default async (req, res) => {
  try {
    // 1. التحقق من الصلاحية
    const { user, error } = await requireTeacherOrAdmin(req, res);
    if (error) return res.status(401).json({ error: 'Unauthorized' });

    const teacherId = user.teacherId;
    const { examId } = req.query;

    if (!examId) return res.status(400).json({ error: 'Exam ID is required' });

    // 2. التحقق من الملكية
    const { data: exam, error: examError } = await supabase
      .from('exams')
      .select('id, title, teacher_id, essay_auto_reveal')
      .eq('id', examId)
      .single();

    if (examError || !exam) return res.status(404).json({ error: 'Exam not found' });

    if (user.role !== 'admin' && String(exam.teacher_id) !== String(teacherId)) {
      return res.status(403).json({ error: 'Forbidden' });
    }

    // ========================================================
    // ⚡ 3. إحصائيات الأسئلة + الاختيارات + الصور — استدعاء RPC واحد (بدل 3 استعلامات)
    //    الحساب كله جوه الداتابيز ومفلتر على الامتحان ده بس، ويدعم الإجابات
    //    الجديدة (JSONB) والقديمة (user_answers) معاً، مع كاش قصير (examStatsCache).
    // ========================================================
    let formattedQuestionStats = [];
    try {
        formattedQuestionStats = await getExamQuestionStats(examId);
    } catch (statsErr) {
        console.warn("⚠️ فشل جلب إحصائيات الأسئلة (RPC get_exam_question_stats). هل نفّذت ملف الـ migration؟", statsErr.message);
    }

    // ========================================================
    // 6. جلب محاولات الطلاب المكتملة (مع إضافة id كممثل لـ attempt_id)
    // ========================================================
    const { data: attemptsData, error: attemptsError } = await supabase
      .from('user_attempts')
      .select(`
        id,  
        score,
        percentage,
        student_name_input,
        completed_at,
        users (
          first_name,
          phone
        )
      `)
      .eq('exam_id', examId)
      .eq('status', 'completed')
      .order('percentage', { ascending: false });

    if (attemptsError) throw attemptsError;

    // ✅ 6.ب. جلب المحاولات التي بانتظار التصحيح اليدوي (أسئلة مقالية لم تُصحح بعد)
    const { data: pendingData, error: pendingError } = await supabase
      .from('user_attempts')
      .select(`
        id,
        student_name_input,
        completed_at,
        users (
          first_name,
          phone
        )
      `)
      .eq('exam_id', examId)
      .eq('status', 'pending_grading')
      .order('completed_at', { ascending: false });

    if (pendingError) throw pendingError;

    // 7. الحسابات الأساسية
    const totalAttempts = attemptsData ? attemptsData.length : 0;
    
    // حساب متوسط الدرجات (Score)
    const averageScore = totalAttempts > 0 
        ? (attemptsData.reduce((acc, curr) => acc + (Number(curr.score) || 0), 0) / totalAttempts).toFixed(1) 
        : 0;

    // حساب متوسط النسبة المئوية (Percentage)
    const averagePercentage = totalAttempts > 0 
        ? (attemptsData.reduce((acc, curr) => acc + (Number(curr.percentage) || 0), 0) / totalAttempts).toFixed(1) 
        : 0;

    // 8. تنسيق قائمة الطلاب لتتوافق مع الفرونت اند
    const formattedAttempts = attemptsData ? attemptsData.map((attempt) => {
      const userData = Array.isArray(attempt.users) ? attempt.users[0] : attempt.users;
      const finalName = attempt.student_name_input || userData?.first_name || 'طالب غير مسجل';
      
      return {
        attempt_id: attempt.id, 
        student_name_input: finalName, 
        score: attempt.score,
        percentage: attempt.percentage,
        completed_at: attempt.completed_at,
        phone: userData?.phone,
        status: 'completed'
      };
    }) : [];

    // ✅ 8.ب. تنسيق قائمة الطلاب الذين بانتظار التصحيح اليدوي
    const formattedPending = pendingData ? pendingData.map((attempt) => {
      const userData = Array.isArray(attempt.users) ? attempt.users[0] : attempt.users;
      const finalName = attempt.student_name_input || userData?.first_name || 'طالب غير مسجل';

      return {
        attempt_id: attempt.id,
        student_name_input: finalName,
        score: null,
        percentage: null,
        completed_at: attempt.completed_at,
        phone: userData?.phone,
        status: 'pending_grading'
      };
    }) : [];

    // 9. إرسال الرد النهائي (شاملاً الإحصائيات الجديدة المدمجة)
    return res.status(200).json({
      examTitle: exam.title,
      essayAutoReveal: exam.essay_auto_reveal === true, // ✅ هل المقالي في هذا الامتحان بيتصحح يدوي ولا بيتعرض النموذج تلقائياً
      averageScore: averageScore,        
      averagePercentage: averagePercentage, 
      totalAttempts: totalAttempts,
      attempts: formattedAttempts,
      pendingAttempts: formattedPending, // ✅ محاولات بانتظار تصحيح الأسئلة المقالية
      questionStats: formattedQuestionStats // ✅ إحصائيات الأسئلة + الاختيارات + الصور معاً
    });

  } catch (err) {
    console.error("❌ [ExamStats] Error:", err);
    return res.status(500).json({ error: err.message });
  }
};
