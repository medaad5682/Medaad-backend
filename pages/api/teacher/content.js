import { supabase } from '../../../lib/core/supabaseClient';
import { verifyTeacher } from '../../../lib/teachers/teacherAuth';
import { stripServerOnlyFields, validatePdfFilePath } from '../../../lib/media/contentWriteGuard'; // 🔒 منع mass assignment
import { checkTeacherPermission } from '../../../lib/teachers/teacherPermissions'; // ✅ التحقق من صلاحيات المعلم (يتحكم بها السوبر أدمن)
import { sendToTopicOrThrow } from '../../../lib/push/pushService'; // ✅ إرسال الإشعارات (FCM + HMS)
import { deleteVideoViewLogs } from '../../../lib/content/videoViewLogsHelper'; // ✅ حذف سجلات مشاهدة الفيديو عند حذف المحتوى
// ✅ منطق حذف الكورس بالكامل (والدوال المساعدة لتنظيف Bunny) بات مشتركاً في lib/courseDeletionHelper.js
// بدلاً من تكراره هنا — يستخدمه أيضاً pages/api/dashboard/teacher/content.js وcron المستقبلي للحذف المجدول.
import {
  deepDeleteCourse,
  getVideoRowsUnder,
  getBunnyIdsSafeToDelete,
  deleteVideoFromBunny,
} from '../../../lib/content/courseDeletionHelper';

// ============================================================
// 🛠️ دوال مساعدة لمعالجة فيديوهات يوتيوب
// ============================================================
const extractYouTubeID = (url) => {
  if (!url) return null;
  
  // إذا تم إدخال الـ ID مباشرة (11 حرف) بدون رابط
  if (url.length === 11 && !url.includes('/')) return url;

  // تعبير نمطي (Regex) حديث وشامل يدعم جميع روابط يوتيوب بما فيها youtu.be والروابط التي تحتوي على ?si=
  const regExp = /(?:https?:\/\/)?(?:www\.)?(?:youtube\.com\/(?:[^\/\n\s]+\/\S+\/|(?:v|e(?:mbed)?)\/|\S*?[?&]v=)|youtu\.be\/)([a-zA-Z0-9_-]{11})/;
  const match = url.match(regExp);
  
  return match ? match[1] : url;
};

// ============================================================
// 🔢 دالة مساعدة: جلب قيمة sort_order التالية لعنصر جديد
// بدلاً من 999 الثابتة، نحسب: MAX(sort_order) + 1 داخل نفس الحاوية
// ============================================================
async function getNextSortOrder(type, data, teacherId = null) {
  try {
    let query = supabase.from(type).select('sort_order');

    if (type === 'courses') {
      if (teacherId) query = query.eq('teacher_id', teacherId);
    } else if (type === 'subjects') {
      if (data.course_id) query = query.eq('course_id', data.course_id);
    } else if (type === 'chapters') {
      if (data.subject_id) query = query.eq('subject_id', data.subject_id);
    } else if (type === 'exams') {
      if (data.subject_id) query = query.eq('subject_id', data.subject_id);
    } else if (type === 'videos' || type === 'pdfs') {
      if (data.chapter_id) query = query.eq('chapter_id', data.chapter_id);
    }

    const { data: rows } = await query;
    if (!rows || rows.length === 0) return 0;

    const maxOrder = Math.max(...rows.map(r => r.sort_order ?? 0));
    return maxOrder + 1;
  } catch {
    return 0; // fallback آمن
  }
}

export default async (req, res) => {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method Not Allowed' });

  // 1. التحقق من الصلاحية
  const auth = await verifyTeacher(req);
  if (auth.error) return res.status(auth.status).json({ error: auth.error });

  // ✅ استقبال الخيارات والبيانات
  const { action, type, data } = req.body; 

  // ============================================================
  // 🛡️ دالة للتحقق من ملكية الكورس
  // ============================================================
  const checkCourseOwnership = async (courseId) => {
      if (!courseId) return false;
      const { data: course } = await supabase
          .from('courses')
          .select('teacher_id')
          .eq('id', courseId)
          .single();
      return course && course.teacher_id === auth.teacherId;
  };

  // ============================================================
  // 🛡️ دالة لاستخراج معرف الكورس (Course ID) من العناصر الفرعية
  // ============================================================
  const getParentCourseId = async (itemType, itemData, isUpdateOrDelete = false) => {
      if (itemType === 'subjects') {
          if (!isUpdateOrDelete) return itemData.course_id;
          const { data: subject } = await supabase.from('subjects').select('course_id').eq('id', itemData.id).single();
          return subject?.course_id;
      }

      if (itemType === 'chapters') {
          let subjectId = itemData.subject_id;
          if (isUpdateOrDelete) {
              const { data: chapter } = await supabase.from('chapters').select('subject_id').eq('id', itemData.id).single();
              subjectId = chapter?.subject_id;
          }
          if (subjectId) {
              const { data: subject } = await supabase.from('subjects').select('course_id').eq('id', subjectId).single();
              return subject?.course_id;
          }
      }

      if (itemType === 'videos' || itemType === 'pdfs') {
          let chapterId = itemData.chapter_id;
          if (isUpdateOrDelete) {
              const { data: item } = await supabase.from(itemType).select('chapter_id').eq('id', itemData.id).single();
              chapterId = item?.chapter_id;
          }
          if (chapterId) {
              const { data: chapter } = await supabase
                  .from('chapters')
                  .select('subjects (course_id)')
                  .eq('id', chapterId)
                  .single();
              return chapter?.subjects?.course_id;
          }
      }
      return null;
  };

  // ============================================================
  // 🛡️ دالة مساعدة للحصول على subject_id من chapter_id (للإشعارات)
  // ============================================================
  const getSubjectIdFromChapter = async (chapterId) => {
      if (!chapterId) return null;
      const { data: chapter } = await supabase.from('chapters').select('subject_id, subjects!inner(courses!inner(title))').eq('id', chapterId).single();
      return chapter ? { subjectId: chapter.subject_id, courseTitle: chapter.subjects?.courses?.title } : null;
  };

  try {
    // --- إضافة عنصر جديد (Create) ---
    if (action === 'create') {
      // 🛡️ التحقق من صلاحيات المعلم (يتحكم بها السوبر أدمن من لوحة التحكم)
      if (type === 'pdfs' || type === 'videos') {
        const permissionKey = type === 'pdfs' ? 'can_upload_pdf' : 'can_upload_video';
        const perm = await checkTeacherPermission(auth.teacherId, permissionKey);
        if (!perm.allowed) return res.status(403).json({ error: perm.error });
      }

      let insertData = { ...data };
      // 🔒 حقول يحددها السيرفر فقط (bunny_video_id / encoding_status / teacher_id / id) لا تُقبل من العميل.
      //    فيديوهات Bunny تُحفظ حصراً عبر confirm-upload بعد التحقق من الملكية.
      stripServerOnlyFields(type, insertData, { isCreate: true });
      // 🔒 file_path لملف PDF: ملف موجود فعلاً (رفعه التطبيق عبر /upload) ولا يخص مدرساً آخر
      if (type === 'pdfs' && insertData.file_path !== undefined) {
          const pdfCheck = await validatePdfFilePath(auth.teacherId, insertData.file_path);
          if (!pdfCheck.ok) return res.status(400).json({ error: pdfCheck.error });
      }
      let isBunnyVideo = false; // 👈 يُحدَّد أدناه — يُستخدم لاحقاً لتأجيل الإشعار حتى اكتمال التشفير

      // 🚀 التحقق الإجباري من الفيديو والمدة
      // ✅ ملاحظة: فيديوهات Bunny (المرفوعة كملف من التطبيق) تُحفظ مباشرة عبر
      //    /api/teacher/confirm-upload.js وليس من هنا. هذا المسار (create/videos)
      //    يبقى مخصصاً بشكل أساسي لإضافة فيديوهات بروابط يوتيوب، لكننا لا نمنع
      //    أيضاً إدخالاً يحمل bunny_video_id مباشرة لو احتاج التطبيق ذلك مستقبلاً.
      if (type === 'videos') {
          const hasBunnyId = !!insertData.bunny_video_id;
          isBunnyVideo = hasBunnyId;
          const videoUrl = insertData.url || insertData.youtube_video_id;

          if (!hasBunnyId && !videoUrl) {
              return res.status(400).json({ error: 'رابط الفيديو مطلوب.' });
          }

          if (videoUrl) {
              insertData.youtube_video_id = extractYouTubeID(videoUrl);
          }
          delete insertData.url;
          delete insertData.notifyStudents;

          // 🚨 [تحقق إجباري]: لا تتم الإضافة إلا إذا تم إرسال مدة صحيحة من التطبيق
          // (Bunny قد يرسل المدة لاحقاً تلقائياً عبر الـ Webhook بعد المعالجة)
          if (!hasBunnyId && (!insertData.duration || insertData.duration.trim() === '' || insertData.duration === '00:00')) {
              return res.status(400).json({ error: 'إرسال مدة الفيديو الفعلي إلزامي، ولا يمكن تركها فارغة أو أصفاراً.' });
          }
      }
      
      const shouldNotify = data.notifyStudents === true || data.notifyStudents === 'true';
      if (insertData.notifyStudents !== undefined) {
          delete insertData.notifyStudents;
      }

      // 🔔 فيديوهات Bunny تحتاج وقتاً للمعالجة (Encoding) قبل أن تصبح قابلة للتشغيل.
      // بدلاً من إرسال الإشعار فور الإضافة، نخزّنه كعلَم على صف الفيديو نفسه
      // ليُرسله /api/webhooks/bunny-encoding.js تلقائياً عند اكتمال التشفير فعلاً.
      if (type === 'videos' && isBunnyVideo) {
          insertData.notify_students = shouldNotify;
      }
      
      // 🛡️ التحقق الأمني
      if (type !== 'courses') {
          const targetCourseId = await getParentCourseId(type, insertData, false);

          if (targetCourseId) {
              const isOwner = await checkCourseOwnership(targetCourseId);
              if (!isOwner) {
                  return res.status(403).json({ error: 'غير مسموح لك بالإضافة في هذا الكورس.' });
              }
          } else {
               if (['subjects', 'chapters', 'videos', 'pdfs'].includes(type)) {
                   return res.status(400).json({ error: 'بيانات غير كافية للتحقق من الأمان.' });
               }
          }
      }

      if (type === 'courses') {
        insertData.teacher_id = auth.teacherId;
        // ✅ تعيين الترتيب تلقائياً: آخر كورس للمعلم + 1
        insertData.sort_order = await getNextSortOrder(type, insertData, auth.teacherId);
        if (!insertData.code) insertData.code = Math.floor(100000 + Math.random() * 900000);
      } else {
        // ✅ تعيين الترتيب تلقائياً: آخر عنصر داخل نفس الحاوية + 1
        insertData.sort_order = await getNextSortOrder(type, insertData);
      }
      
      const { data: newItem, error } = await supabase
        .from(type)
        .insert(insertData)
        .select()
        .single();

      if (error) {
          if (error.code === '23505') { 
             return res.status(400).json({ error: 'تكرار في البيانات (Duplicate Code/ID)' });
          }
          throw error;
      }

      if (type === 'courses' && newItem) {
          try {
            const accessList = [];
            const currentUserId = auth.userId || auth.id;
            if (currentUserId) accessList.push({ user_id: currentUserId, course_id: newItem.id });
            const { data: mainTeacherUser } = await supabase.from('users').select('id').eq('teacher_profile_id', auth.teacherId).eq('role', 'teacher').maybeSingle();
            if (mainTeacherUser && mainTeacherUser.id !== currentUserId) accessList.push({ user_id: mainTeacherUser.id, course_id: newItem.id });
            const { data: moderators } = await supabase.from('users').select('id').eq('teacher_profile_id', auth.teacherId).eq('role', 'moderator');
            if (moderators) moderators.forEach(mod => { if (!accessList.some(item => item.user_id === mod.id)) accessList.push({ user_id: mod.id, course_id: newItem.id }); });
            if (accessList.length > 0) await supabase.from('user_course_access').upsert(accessList, { onConflict: 'user_id, course_id' });
          } catch (permError) { console.error("Error granting permissions:", permError); }
      }

      // إرسال الإشعارات فوراً — فقط لفيديوهات يوتيوب (لا معالجة/تشفير لها) والملفات PDF.
      // فيديوهات Bunny (isBunnyVideo) تم تخزين علَم notify_students عليها أعلاه،
      // وسيُرسل الإشعار الفعلي لاحقاً من /api/webhooks/bunny-encoding.js عند الجاهزية.
      if (shouldNotify && (type === 'pdfs' || (type === 'videos' && !isBunnyVideo))) {
          try {
              const subjectInfo = await getSubjectIdFromChapter(insertData.chapter_id);
              if (subjectInfo && subjectInfo.subjectId) {
                  const courseTitle = subjectInfo.courseTitle || 'تحديث جديد';
                  const itemTitle = insertData.title || 'محتوى جديد';
                  const itemTypeName = type === 'videos' ? 'فيديو جديد' : 'ملف جديد';

                  await sendToTopicOrThrow(`subject_${subjectInfo.subjectId}`, {
                      title: courseTitle,
                      body: `تم رفع ${itemTypeName}: ${itemTitle}`,
                      type: 'subject',
                      data: { id: subjectInfo.subjectId.toString() }
                  });

                  await supabase.from('notifications').insert({
                      title: courseTitle,
                      body: `تم رفع ${itemTypeName}: ${itemTitle}`,
                      target_type: 'subject',
                      target_id: subjectInfo.subjectId.toString(),
                      sender_role: 'teacher'
                  });
              }
          } catch (notifyErr) {
              console.error("⚠️ Push Notify Error:", notifyErr.message);
          }
      }

      return res.status(200).json({ success: true, item: newItem });
    }

    // --- تعديل عنصر (Update) ---
    if (action === 'update') {
       const { id, ...updates } = data;
       let isAuthorized = false;

       if (updates.notifyStudents !== undefined) delete updates.notifyStudents;

       if (type === 'videos') {
           const videoUrl = updates.url || updates.youtube_video_id;
           if (videoUrl) {
               updates.youtube_video_id = extractYouTubeID(videoUrl);
               delete updates.url;
           }

           // 🚨 [تحقق إجباري]: التأكد من أن المدة المرسلة للتحديث صالحة
           if (updates.duration !== undefined && (updates.duration.trim() === '' || updates.duration === '00:00')) {
               return res.status(400).json({ error: 'تحديث مدة الفيديو إلزامي، ولا يمكن تركها فارغة أو أصفاراً.' });
           }
       }

       if (type === 'courses') {
           const { data: course } = await supabase.from('courses').select('teacher_id').eq('id', id).single();
           if (course && course.teacher_id === auth.teacherId) {
               isAuthorized = true;
           }
       } else {
           const targetCourseId = await getParentCourseId(type, { id }, true);
           if (targetCourseId && await checkCourseOwnership(targetCourseId)) {
               isAuthorized = true;
           }
       }

       if (!isAuthorized) {
           return res.status(403).json({ error: 'لا تملك صلاحية تعديل هذا المحتوى.' });
       }

       // 🔒 حقول يحددها السيرفر فقط (bunny_video_id / encoding_status / teacher_id) لا تُقبل من العميل
       stripServerOnlyFields(type, updates);
       // 🔒 لو لم يتبقَّ أي حقل قابل للتعديل بعد التنظيف ⇒ لا نرسل update فارغاً لقاعدة البيانات
       if (Object.keys(updates).length === 0) {
           return res.status(400).json({ error: 'لا توجد حقول قابلة للتعديل في الطلب.' });
       }

       // 🔒 file_path لملف PDF: ملف موجود فعلاً ولا يخص مدرساً آخر
       if (type === 'pdfs' && updates.file_path !== undefined) {
           const pdfCheck = await validatePdfFilePath(auth.teacherId, updates.file_path);
           if (!pdfCheck.ok) return res.status(400).json({ error: pdfCheck.error });
       }

       // 🔒 نقل العنصر لأب جديد (كورس/مادة/فصل): لازم الأب الجديد يخص نفس المدرس
       const PARENT_KEYS = { subjects: 'course_id', chapters: 'subject_id', videos: 'chapter_id', pdfs: 'chapter_id' };
       const parentKey = PARENT_KEYS[type];
       if (parentKey && updates[parentKey] !== undefined && updates[parentKey] !== null) {
           const newCourseId = await getParentCourseId(type, { [parentKey]: updates[parentKey] }, false);
           if (!newCourseId || !(await checkCourseOwnership(newCourseId))) {
               return res.status(403).json({ error: 'لا يمكنك نقل هذا العنصر إلى محتوى لا يخصك.' });
           }
       }

       const { error } = await supabase.from(type).update(updates).eq('id', id);
       
       if (error) throw error;
       return res.status(200).json({ success: true });
    }

    // --- حذف عنصر (Delete) ---
    if (action === 'delete') {
       const { id } = data;
       let isAuthorized = false;

       if (type === 'courses') {
           const { data: course } = await supabase.from('courses').select('teacher_id').eq('id', id).single();
           if (course && course.teacher_id === auth.teacherId) {
               isAuthorized = true;
           }
       } else {
           const targetCourseId = await getParentCourseId(type, { id }, true);
           if (targetCourseId && await checkCourseOwnership(targetCourseId)) {
               isAuthorized = true;
           }
       }

       if (!isAuthorized) {
           return res.status(403).json({ error: 'لا تملك صلاحية حذف هذا المحتوى.' });
       }

       // ✅ حذف كورس بالكامل يستخدم الآن الدالة المشتركة deepDeleteCourse
       // (نفس المنطق المستخدم في pages/api/dashboard/teacher/content.js وcron الحذف المجدول)
       if (type === 'courses') {
           const result = await deepDeleteCourse(id);
           if (!result.success) {
               return res.status(404).json({ error: result.error || 'تعذر حذف الكورس.' });
           }
           return res.status(200).json({ success: true, message: result.packageWarning || undefined });
       }

       // ✅ تنظيف Bunny Stream: نجمع كل معرفات الفيديوهات المرتبطة بالعنصر المحذوف
       // (فيديو مباشرة، أو كل فيديوهات فصل/مادة سيُحذف عبر Cascade)
       let bunnyVideoIdsToDelete = [];
       let videoIdsToDelete = []; // 👈 كل معرفات صفوف الفيديو (videos.id) لتنظيف سجلات المشاهدة في Firestore
       if (type === 'videos') {
           const { data: videoRecord } = await supabase.from('videos').select('bunny_video_id').eq('id', id).single();
           if (videoRecord?.bunny_video_id) {
               bunnyVideoIdsToDelete = [videoRecord.bunny_video_id];
           }
           videoIdsToDelete = [id];
       } else if (type === 'chapters' || type === 'subjects') {
           const videoRows = await getVideoRowsUnder(type, id);
           bunnyVideoIdsToDelete = videoRows.map(v => v.bunny_video_id).filter(Boolean);
           videoIdsToDelete = videoRows.map(v => v.id);
       }

       const { error } = await supabase.from(type).delete().eq('id', id);

       if (error) throw error;

       if (bunnyVideoIdsToDelete.length > 0) {
           const idsSafeToDelete = await getBunnyIdsSafeToDelete(bunnyVideoIdsToDelete);
           // لا ننتظر النتيجة حتى لا نؤخر الرد على التطبيق
           idsSafeToDelete.forEach(vid => deleteVideoFromBunny(vid));
       }

       // 👈 حذف سجلات مشاهدة الفيديو (video_views) الخاصة بالفيديوهات المحذوفة من Firestore
       // في الخلفية دون انتظار النتيجة (لا تؤثر على استجابة التطبيق)
       if (videoIdsToDelete.length > 0) {
           deleteVideoViewLogs(videoIdsToDelete);
       }

       return res.status(200).json({ success: true });
    }

  } catch (err) {
    console.error("Teacher Content API Error:", err);
    return res.status(500).json({ error: err.message });
  }
};
