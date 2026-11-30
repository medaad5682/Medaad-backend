import crypto from 'crypto';
import { verifyTeacher } from '../../../lib/teachers/teacherAuth';
import { checkTeacherPermission } from '../../../lib/teachers/teacherPermissions'; // ✅ التحقق من صلاحيات المعلم
import { supabase } from '../../../lib/core/supabaseClient';
import { recordUploadSession, releaseUploadSession } from '../../../lib/media/uploadSessionLedger'; // 🔒 سجل جلسات الرفع
import { withRateLimit } from '../../../lib/core/withRateLimit'; // 🚦 Rate limit per user (lib/core/rateLimitPolicies.js)

// ===================================================================
// 📱 [APP] إنشاء جلسة رفع مباشرة (TUS) من تطبيق المعلم إلى Bunny Stream
// ===================================================================
// نفس منطق /api/dashboard/teacher/create-upload-session.js الخاص بلوحة
// التحكم على الويب، لكنه يستخدم verifyTeacher (مصادقة Bearer Token
// الخاصة بالتطبيق) بدلاً من جلسة الكوكيز الخاصة بالداشبورد.
//
// ✅ ما يفعله هذا الـ API:
//   1) التحقق من صلاحية المعلم (توكن + جهاز) وملكيته للفصل (chapter)
//   2) إنشاء كائن فيديو فارغ في Bunny Stream
//   3) إنشاء توقيع أمني (Signature) للرفع المباشر بروتوكول TUS
//   4) الرد بـ (signature + بيانات التوثيق) فقط — بدون لمس أي بايت من الفيديو
//
// ❌ لا يمر الفيديو بالسيرفر إطلاقاً — يرفعه التطبيق مباشرة إلى Bunny
// ✅ بروتوكول TUS قابل للاستئناف بطبيعته: لو انقطع الاتصال أو أُغلق
//    التطبيق، يكفي استدعاء نفس الجلسة المحفوظة محلياً والمتابعة من
//    آخر نقطة وصل إليها الرفع (لا حاجة لإعادة الرفع من الصفر).
// ===================================================================

function getLibraryConfig() {
  const libraryId = process.env.BUNNY_STREAM_LIBRARY_ID;
  const apiKey = process.env.BUNNY_STREAM_API_KEY;
  if (!libraryId || !apiKey) {
    throw new Error('متغيرات البيئة الخاصة بـ Bunny Stream غير مكتملة');
  }
  return { libraryId, apiKey };
}

async function verifyChapterOwnership(chapterId, teacherId) {
  if (!chapterId) return false;
  const { data: chapter } = await supabase
    .from('chapters')
    .select('subjects ( courses ( teacher_id ) )')
    .eq('id', chapterId)
    .single();

  const courseTeacherId = chapter?.subjects?.courses?.teacher_id;
  return courseTeacherId && String(courseTeacherId) === String(teacherId);
}

async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method Not Allowed' });
  }

  // 1. التحقق من صلاحية المعلم (Bearer Token + Device)
  const auth = await verifyTeacher(req);
  if (auth.error) {
    return res.status(auth.status).json({ error: auth.error });
  }

  // 🛡️ التحقق من صلاحية "رفع الفيديوهات" (يتحكم بها السوبر أدمن)
  const perm = await checkTeacherPermission(auth.teacherId, 'can_upload_video');
  if (!perm.allowed) {
    return res.status(403).json({ error: perm.error });
  }

  const { chapterId, title, fileSize, expirationHours = 6 } = req.body || {};

  if (!chapterId) {
    return res.status(400).json({ error: 'chapterId مطلوب' });
  }
  if (!fileSize || fileSize <= 0) {
    return res.status(400).json({ error: 'fileSize مطلوب (بالبايت)' });
  }

  // 2. التحقق من ملكية الفصل (المشرفون moderator مسموح لهم أيضاً ضمن صلاحية الفريق)
  const isOwner = await verifyChapterOwnership(chapterId, auth.teacherId);
  if (!isOwner) {
    return res.status(403).json({ error: 'غير مصرح لك بالإضافة في هذا الفصل.' });
  }

  const { libraryId, apiKey } = getLibraryConfig();
  const videoTitle = title || 'Untitled Video';

  // 3. إنشاء كائن الفيديو في Bunny
  let bunnyVideoId;
  try {
    const createRes = await fetch(
      `https://video.bunnycdn.com/library/${libraryId}/videos`,
      {
        method: 'POST',
        headers: {
          AccessKey: apiKey,
          'Content-Type': 'application/json',
          accept: 'application/json',
        },
        body: JSON.stringify({ title: videoTitle }),
      }
    );
    if (!createRes.ok) {
      const errBody = await createRes.text();
      throw new Error(`Bunny create video failed: ${createRes.status} — ${errBody}`);
    }
    const createData = await createRes.json();
    bunnyVideoId = createData?.guid;
    if (!bunnyVideoId) throw new Error('لم يتم استلام Video GUID من Bunny');
  } catch (err) {
    console.error('❌ [teacher/create-upload-session] Create video error:', err.message);
    return res.status(502).json({ error: 'فشل إنشاء الفيديو على السيرفر' });
  }

  // 3.5 🔒 تسجيل الجلسة باسم هذا المعلم. confirm-upload/cancel-upload لا يقبلان GUID إلا إذا
  //      أُنشئ هنا بواسطة نفس المعلم (يمنع خطف جلسة رفع غيره أو فيديو يتيم على Bunny).
  const sessionRec = await recordUploadSession({ bunnyVideoId, teacherId: auth.teacherId, chapterId });
  if (!sessionRec.ok) {
    console.error(`❌ [teacher/create-upload-session] ledger insert failed: ${sessionRec.error?.message}`);
    await fetch(`https://video.bunnycdn.com/library/${libraryId}/videos/${bunnyVideoId}`, {
      method: 'DELETE',
      headers: { AccessKey: apiKey },
    }).catch(() => {});
    return res.status(500).json({ error: 'فشل تجهيز جلسة الرفع. حاول مرة أخرى.' });
  }

  // 4. إنشاء توقيع (Signature) للرفع المباشر الموثق من Bunny
  let signature;
  let expiresAt;
  try {
    expiresAt = Math.floor(Date.now() / 1000) + Math.min(Math.max(Number(expirationHours) || 6, 1), 48) * 3600 /* 🔒 سقف 48 ساعة — القيمة تأتي من العميل */;
    const signatureString = `${libraryId}${apiKey}${expiresAt}${bunnyVideoId}`;
    signature = crypto.createHash('sha256').update(signatureString).digest('hex');
  } catch (err) {
    console.error('❌ [teacher/create-upload-session] Signature error:', err.message);
    await releaseUploadSession(bunnyVideoId);
    await fetch(`https://video.bunnycdn.com/library/${libraryId}/videos/${bunnyVideoId}`, {
      method: 'DELETE',
      headers: { AccessKey: apiKey },
    }).catch(() => {});
    return res.status(502).json({ error: `فشل إنشاء توقيع الرفع: ${err.message}` });
  }

  console.log(`✅ [teacher/create-upload-session] TUS session created. videoId=${bunnyVideoId}`);

  // 5. الرد بالبيانات المطلوبة للتطبيق لبدء/استئناف الرفع المباشر عبر TUS
  return res.status(200).json({
    success: true,
    bunnyVideoId,      // سيُستخدم لاحقاً لربط الفيديو بالـ chapter في DB
    libraryId,         // سيحتاجه التطبيق في headers
    signature,         // التوقيع الذي سيتم إرساله في الـ headers
    expiresAt,         // وقت الانتهاء (يُنشئ التطبيق جلسة جديدة بعد هذا الوقت)
    chapterId,
    title: videoTitle,
    tusEndpoint: 'https://video.bunnycdn.com/tusupload',
  });
}

// 🚦 حد الطلبات (سياسة "upload-session")
export default withRateLimit('upload-session', handler);
