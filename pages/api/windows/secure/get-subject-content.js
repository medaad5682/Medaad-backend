import { supabase } from '../../../../lib/core/supabaseClient';
import { checkUserAccessWindows } from '../../../../lib/auth/authHelperWindows';
import { parsePlayerSettings, defaultPlayerSettings } from '../../../../lib/content/playerSettingsHelper';
import { checkSubjectAccess } from '../../../../lib/access/accessCache'; // 🗄️ فحص الصلاحية المشترك (⏳ يراعي انتهاء الصلاحية — Feature B)
import { getSetting } from '../../../../lib/cache/appSettingsCache'; // ⚙️ كاش الإعدادات (التحكم: cacheConfig.js)
import { withRateLimit } from '../../../../lib/core/withRateLimit'; // 🚦 Rate limit per user (lib/core/rateLimitPolicies.js)
import { resolveWatermark } from '../../../../lib/content/watermarkHelper'; // 💧 العلامة المائية (المادة ← الكورس ← الافتراضي)
import { getEffectivePlatformAccessForSubject, isWindowsAllowed } from '../../../../lib/content/platformAccessHelper'; // 🪟📱 منصة التشغيل المسموحة

const handler = async (req, res) => {
  if (req.method !== 'GET') return res.status(405).json({ message: 'Method Not Allowed' });

  const { subjectId } = req.query;

  // 1. التحقق الأمني من الهوية والجهاز
  const isAuthorized = await checkUserAccessWindows(req);
   
  if (!isAuthorized) {
      return res.status(401).json({ error: 'Unauthorized: Invalid Token or Device' });
  }

  // 2. استخدام المعرف الآمن
  const userId = req.headers['x-user-id'];

  if (!subjectId || !userId) {
    return res.status(400).json({ error: 'Missing required parameters' });
  }

  try {
    // 3. التحقق من الاشتراك (Subscription Check) — ⏳ مع مراعاة انتهاء الصلاحية
    // 🗄️ نفس الدالة المشتركة التي يستخدمها authHelper (كاش صفوف الاشتراك؛ الرفض يُتأكد منه من الداتابيز)
    const access = await checkSubjectAccess(userId, subjectId);
    const hasAccess = access.ok;
    const sawExpiredRow = access.expired; // ⏳ لتمييز "منتهي" عن "لم يشترك أبداً" في رسالة الخطأ

    if (!hasAccess) {
      // ⏳ نميّز بين "لم يشترك أبداً" و"انتهت صلاحية اشتراكه" حتى يستطيع التطبيق
      // توجيه الطالب لتجديد الاشتراك بدل رسالة رفض عامة.
      return res.status(403).json({
        error: sawExpiredRow ? 'Your access to this content has expired' : 'You do not own this content',
        reason: sawExpiredRow ? 'expired' : 'not_owned'
      });
    }

    // 🪟📱 المادة دي "موبايل فقط"؟ (إعداد المدرس في لوحة التحكم)
    const platformAccess = await getEffectivePlatformAccessForSubject(subjectId);
    if (!isWindowsAllowed(platformAccess)) {
      return res.status(403).json({
        error: 'This content is only available on the mobile version of the app',
        reason: 'mobile_only'
      });
    }

    // 4. جلب البيانات (✅ تم إضافة encoding_status و bunny_video_id للتحقق من جاهزية الفيديو)
    const { data: subjectData, error: contentError } = await supabase
      .from('subjects')
      .select(`
        id, title, course_id, watermark_settings,
        courses ( id, title, teacher_id, watermark_settings ),
        chapters (
          id, title, sort_order, folder_name,
          videos (id, title, sort_order, youtube_video_id, duration, encoding_status, bunny_video_id), 
          pdfs (id, title, sort_order)
        ),
        exams (id, title, duration_minutes, sort_order, start_time, end_time, is_active, allow_retake),
        flashcard_decks (id, title, description, sort_order, is_active, updated_at, flashcards ( count ))
      `)
      .eq('id', subjectId)
      .single();

    if (contentError) throw contentError;

    // ✅ 4.5 معرفة ما إذا كان المستخدم الحالي هو المدرس صاحب الكورس
    // 🗄️ بيانات المستخدم جاهزة من authHelper (بدون قراءة users مرة ثانية)
    const currentUser = req.authUser;

    const isOwner = currentUser?.teacher_profile_id && 
                    String(currentUser.teacher_profile_id) === String(subjectData.courses?.teacher_id);

    // ✅ 5. جلب إعدادات المشغلات (Player Settings) من جدول app_settings ديناميكياً
    const playerSettingsValue = await getSetting('player_settings');

    // ✅ إعدادات ديناميكية: مصفوفة "players" غير محدودة العدد بدلاً من
    // خانات ثابتة (player_1/2/3). الدالة تتكفل أيضاً بتحويل أي بيانات
    // قديمة محفوظة بالشكل السابق تلقائياً، وبإرجاع قيم افتراضية آمنة
    // إذا لم يوجد أي إعداد محفوظ بعد.
    const playerSettings = playerSettingsValue
      ? parsePlayerSettings(playerSettingsValue)
      : defaultPlayerSettings();

    // 6. جلب محاولات الطالب المكتملة (بشكل آمن)
    const safeExams = subjectData.exams || [];
    const safeChapters = subjectData.chapters || [];
    
    const examIds = safeExams.map(e => e.id);
    let attemptsMap = {}; 

    if (examIds.length > 0) {
      // ✅ جلب المحاولات المكتملة والتي بانتظار التصحيح اليدوي معاً
      const { data: attempts } = await supabase
        .from('user_attempts')
        .select('id, exam_id, status') 
        .eq('user_id', userId)
        .in('exam_id', examIds)
        .in('status', ['completed', 'pending_grading']); 
        
      attempts?.forEach(attempt => {
        // completed تأخذ الأولوية على pending_grading في حال وجود كلتيهما
        const existing = attemptsMap[attempt.exam_id];
        if (!existing || (existing.status === 'pending_grading' && attempt.status === 'completed')) {
          attemptsMap[attempt.exam_id] = { id: attempt.id, status: attempt.status };
        }
      });
    }

    const now = new Date();

    // 7. تنسيق البيانات وترتيبها وفلترتها
    const formattedData = {
      id: subjectData.id,
      title: subjectData.title,
      course_id: subjectData.course_id,
      course_title: subjectData.courses?.title || "Unknown Course",
      
      // ✅ إرفاق الإعدادات التي تم جلبها من القاعدة لتذهب لتطبيق فلاتر
      player_settings: playerSettings,

      // 💧 إعداد العلامة المائية النهائي (فيديو + PDF) بعد تطبيق الوراثة:
      //    المادة ← الكورس ← الافتراضي. التطبيق يحفظ آخر نسخة منه محلياً
      //    ليستخدمها في التشغيل الأوفلاين.
      watermark: resolveWatermark(subjectData.courses, subjectData),
      
      chapters: safeChapters
        .sort((a, b) => (a.sort_order || 0) - (b.sort_order || 0))
        .map(ch => ({
          ...ch,
          // ✅ الطلاب (وأي مدرس غير مالك) يرون الفيديوهات الجاهزة (ready) فقط.
          //    المدرس المالك للكورس يرى كل الفيديوهات بغض النظر عن حالتها
          //    (waiting/encoding/ready) حتى يستطيع متابعة تقدم المعالجة من
          //    داخل التطبيق، مع إرفاق encoding_status و bunny_video_id له
          //    فقط ليتمكن من عرض شارة الحالة وزر التحديث اليدوي.
          videos: (ch.videos || [])
            .filter(v => isOwner || v.encoding_status === 'ready')
            .sort((a, b) => (a.sort_order || 0) - (b.sort_order || 0))
            .map(v => ({
              id: v.id, 
              title: v.title, 
              duration: v.duration, 
              hasId: !!v.youtube_video_id,
              ...(isOwner ? {
                encoding_status: v.encoding_status,
                // 🔒 التطبيق يستخدمه كعلامة (!= null) فقط ⇒ لا حاجة لإرسال الـ GUID الحقيقي
                bunny_video_id: v.bunny_video_id ? 'bunny' : null,
              } : {}),
            })),
          pdfs: (ch.pdfs || []).sort((a, b) => (a.sort_order || 0) - (b.sort_order || 0))
        })),
        
      exams: safeExams
        .filter(ex => {
            // استبعاد المعطل يدوياً
            if (ex.is_active === false) return false;

            // ✅ فلتر الوقت: إذا لم يحن الوقت، يتم إخفاؤه للجميع باستثناء المدرس المالك
            if (ex.start_time) {
                const startTime = new Date(ex.start_time);
                if (now < startTime && !isOwner) {
                    return false; 
                }
            }
            
            return true; 
        })
        .sort((a, b) => (a.sort_order || 0) - (b.sort_order || 0))
        .map(ex => {
          const attemptEntry = attemptsMap[ex.id] || null;
          // ✅ isPendingGrading: صحيح فقط إذا كانت المحاولة بانتظار تصحيح المعلم اليدوي
          const isPendingGrading = attemptEntry?.status === 'pending_grading';
          // ✅ isCompleted: صحيح إذا أُنجز الامتحان بأي شكل (completed أو pending_grading)
          const isCompleted = !!attemptEntry && attemptEntry.status === 'completed';
          const attemptId = attemptEntry?.id || null;
          
          // فحص هل انتهى وقت الامتحان؟
          let isExpired = false;
          if (ex.end_time) {
              const endTime = new Date(ex.end_time);
              // إذا انتهى الوقت ولم يحل الطالب الامتحان (أو لم يُسلِّم)
              if (now > endTime && !isCompleted && !isPendingGrading) {
                  isExpired = true;
              }
          }

          return {
            ...ex,
            isCompleted: isCompleted,      // true فقط إذا اكتمل بنتيجة منشورة
            isPendingGrading: isPendingGrading, // ✅ حالة جديدة: بانتظار تصحيح المعلم
            isExpired: isExpired, 
            attempt_id: attemptId        
          };
        }),

      // 🗂️ مجموعات الفلاش كاردس: المعطّلة مخفية عن الطلاب، والمعلم المالك يراها مع is_active
      flashcard_decks: (subjectData.flashcard_decks || [])
        .filter(d => isOwner || d.is_active !== false)
        .sort((a, b) => (a.sort_order || 0) - (b.sort_order || 0))
        .map(d => ({
          id: d.id,
          title: d.title,
          description: d.description,
          sort_order: d.sort_order,
          card_count: d.flashcards?.[0]?.count ?? 0,
          updated_at: d.updated_at,
          ...(isOwner ? { is_active: d.is_active } : {}),
        })),
    };

    return res.status(200).json(formattedData);

  } catch (err) {
    console.error("Content API Error:", err);
    return res.status(500).json({ error: err.message });
  }
};

// 🚦 حد الطلبات (سياسة "secure")
export default withRateLimit('secure', handler);
