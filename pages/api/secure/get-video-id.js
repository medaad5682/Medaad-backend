import { supabase } from '../../../lib/core/supabaseClient';
import axios from 'axios';
import { checkUserAccess } from '../../../lib/auth/authHelper';
import { getSetting } from '../../../lib/cache/appSettingsCache'; // ⚙️ كاش الإعدادات (التحكم: cacheConfig.js)
import { getCachedVideoLinks } from '../../../lib/cache/videoLinkCache'; // 🎬 كاش روابط Bunny (20 ساعة)
import { getBunnyPlaybackLinks } from '../../../lib/media/bunnyPlayback'; // 🐰 توليد الرابط + استخراج الجودات
import { shouldUseCdnHost, applyCdnHost } from '../../../lib/media/cdnHostRouting'; // 🌐 تحويل الهوست (تحكم السوبر أدمن)
import { withRateLimit } from '../../../lib/core/withRateLimit'; // 🚦 Rate limit per user (lib/core/rateLimitPolicies.js)

// ✅ Firebase (تسجيل المشاهدات)
import { db } from '../../../lib/core/firebaseAdmin';
import admin from 'firebase-admin';

// السيرفرات الاحتياطية (تُستخدم فقط لو الفيديو بدون bunny_video_id أو فشل Bunny)
const PYTHON_PROXY_BASE_URL = process.env.PYTHON_PROXY_BASE_URL;
const PYTHON_HLS_BACKUP_URL = process.env.PYTHON_HLS_BACKUP_URL;

const emptyPlayback = () => ({ url: null, availableQualities: [] });

// ===================================================================
// 1) جلب بيانات الفيديو وتجهيز سياقه
// ===================================================================

// بيانات الفيديو + المسار الهرمي (فصل ← مادة ← كورس ← مدرس)
async function fetchVideoRecord(lessonId) {
    const { data, error } = await supabase
        .from('videos')
        .select(`
            youtube_video_id,
            bunny_video_id, 
            title, 
            chapters ( 
                title, 
                subjects ( 
                    title,
                    courses (
                        title,
                        teacher_id,
                        teachers ( name )
                    )
                ) 
            )
        `)
        .eq('id', lessonId)
        .single();

    return error || !data ? null : data;
}

// استخراج الأسماء بأمان لتجنب أخطاء undefined
function buildVideoContext(videoData, lessonId) {
    const chapter = videoData.chapters;
    const subject = chapter?.subjects;
    const course = subject?.courses;

    const ctx = {
        chapterName: chapter?.title || 'بدون فصل',
        subjectName: subject?.title || 'بدون مادة',
        courseName: course?.title || 'بدون كورس',
        teacherId: course?.teacher_id || 'UNKNOWN_TEACHER',
        teacherName: course?.teachers?.name || 'بدون مدرس',
    };

    // ملخص بيانات الفيديو يُستخدم في اللوجات (خصوصاً عند غياب bunny_video_id أو فشل البروكسي)
    ctx.videoInfoLog = `[VideoID: ${lessonId} | Title: "${videoData.title || 'بدون عنوان'}" | YouTubeID: ${videoData.youtube_video_id || 'N/A'} | Chapter: "${ctx.chapterName}" | Subject: "${ctx.subjectName}" | Course: "${ctx.courseName}"]`;
    return ctx;
}

// ===================================================================
// 2) تسجيل المشاهدة في Firebase بصمت (Fire and Forget)
// ===================================================================
function logVideoView({ req, lessonId, videoData, ctx, errLog }) {
    try {
        const studentId = req.headers['x-user-id']; // مستخرج من authHelper
        if (!studentId) return;

        // 🗄️ البيانات جاهزة من authHelper (بدون قراءة users مرة ثانية)
        const studentData = req.authUser;
        const studentFullName = studentData ? studentData.first_name || studentData.username || 'مستخدم' : 'مستخدم';

        // تسجيل البيانات في فايربيز دون انتظار (لا يوجد await)
        db.collection('video_views')
            .doc(`${lessonId}_${studentId}`)
            .set(
                {
                    videoId: lessonId,
                    studentId: studentId,
                    teacherId: ctx.teacherId.toString(),
                    teacherName: ctx.teacherName,
                    studentName: studentFullName,
                    videoTitle: videoData.title || 'بدون عنوان',
                    courseName: ctx.courseName,
                    subjectName: ctx.subjectName,
                    chapterName: ctx.chapterName,
                    lastViewedAt: admin.firestore.FieldValue.serverTimestamp(),
                },
                { merge: true }
            )
            .catch((err) => errLog(`Firebase View Log Error: ${err.message}`));
    } catch (firebaseSetupErr) {
        errLog(`Firebase Setup Error (Ignored): ${firebaseSetupErr.message}`);
    }
}

// ===================================================================
// 3) روابط التشغيل
// ===================================================================

// معرّفات المستخدم المستخدمة في مطابقة القائمة البيضاء لتحويل الهوست (user_id / username)
function getUserIdentifiers(req) {
    return [req.authUser?.id, req.headers['x-user-id'], req.authUser?.username];
}

// 🟢 المصدر الأساسي: Bunny Stream
// الروابط تُكاش على هوست Bunny الأصلي (20 ساعة)، ثم نستبدل الهوست بـ CDN
// لهذا المستخدم فقط إذا كان مشمولاً بإعدادات التحويل (الكل / قائمة بيضاء).
async function resolveBunnyPlayback({ req, videoData, ctx, log, errLog }) {
    const bunnyId = videoData.bunny_video_id;
    if (!bunnyId) return null;

    log('➡️ Trying Primary Server (Bunny Stream)...');
    try {
        const links = await getCachedVideoLinks(bunnyId, () =>
            getBunnyPlaybackLinks(bunnyId, { log, errLog, videoInfo: ctx.videoInfoLog })
        );

        const useCdn = await shouldUseCdnHost(getUserIdentifiers(req));
        return useCdn ? applyCdnHost(links) : links;
    } catch (bunnyErr) {
        errLog(`⚠️ Bunny Stream Generation Failed: ${bunnyErr.message}`);
        return null;
    }
}

// 🟡 السيرفرات الاحتياطية: Proxy أول ثم HLS ثاني (روابطها لا يُستبدل هوستها)
async function resolveBackupPlayback({ videoData, ctx, log, errLog }) {
    if (!PYTHON_PROXY_BASE_URL) return emptyPlayback();

    const headers = process.env.PYTHON_PROXY_KEY ? { 'X-API-Key': process.env.PYTHON_PROXY_KEY } : {};
    const params = { youtubeId: videoData.youtube_video_id };

    try {
        let result;

        try {
            log('➡️ Trying First Backup (Primary Proxy)...');
            const res = await axios.get(`${PYTHON_PROXY_BASE_URL}/api/get-hls-playlist`, { params, headers });
            result = res.data;
            log('✅ First Backup Proxy Succeeded!');
        } catch (primaryErr) {
            errLog(`⚠️ First Backup Proxy Failed: ${primaryErr.message}. Switching IMMEDIATELY to Second Backup... ${ctx.videoInfoLog}`);

            if (!PYTHON_HLS_BACKUP_URL) {
                errLog(`⚠️ No Second Backup URL configured. ${ctx.videoInfoLog}`);
                throw primaryErr;
            }

            try {
                const res = await axios.get(`${PYTHON_HLS_BACKUP_URL}/api/get-hls-playlist`, { params, headers });
                result = res.data;
                log('✅ Second Backup Proxy Succeeded!');
            } catch (backupErr) {
                errLog(`⚠️ Second Backup Proxy Also Failed: ${backupErr.message}. ${ctx.videoInfoLog}`);
                throw backupErr;
            }
        }

        // لو الرد بدون url رئيسي نستخدم أعلى جودة متاحة
        if (!result.url && result.availableQualities?.length > 0) {
            result.url = result.availableQualities.sort((a, b) => b.quality - a.quality)[0].url;
        }
        return result;
    } catch (proxyErr) {
        errLog(`Proxy Failed (Ignored for Player 2): ${proxyErr.message}`);
        return emptyPlayback();
    }
}

// وضع الأوفلاين من إعدادات المنصة (الافتراضي: مفعّل)
async function resolveOfflineMode() {
    try {
        const value = await getSetting('offline_mode');
        return value !== null && value !== undefined ? value === 'true' : true;
    } catch (e) {
        return true;
    }
}

// ===================================================================
// 4) الـ Handler
// ===================================================================
const handler = async (req, res) => {
    const reqId = Math.random().toString(36).substring(7).toUpperCase();

    // تعطيل جميع DEBUG logs والاحتفاظ بتسجيل الأخطاء الحقيقية فقط
    const log = () => {};
    const errLog = (msg) => console.error(`❌ [ERROR-${reqId}] ${msg}`);

    const { lessonId } = req.query;
    if (!lessonId) {
        return res.status(400).json({ message: 'Missing Lesson ID' });
    }

    // 1. التحقق الأمني
    const hasAccess = await checkUserAccess(req, lessonId, 'video');
    if (!hasAccess) {
        return res.status(403).json({ message: 'Access Denied' });
    }

    try {
        // 2. بيانات الفيديو
        const videoData = await fetchVideoRecord(lessonId);
        if (!videoData) {
            return res.status(404).json({ message: 'Video not found' });
        }
        const ctx = buildVideoContext(videoData, lessonId);

        // 3. تسجيل المشاهدة (بدون انتظار)
        logVideoView({ req, lessonId, videoData, ctx, errLog });

        // 4. روابط التشغيل: Bunny أولاً ← السيرفرات الاحتياطية
        const [isOfflineMode, bunnyPlayback] = await Promise.all([
            resolveOfflineMode(),
            resolveBunnyPlayback({ req, videoData, ctx, log, errLog }),
        ]);

        let playback = bunnyPlayback;

        if (!playback) {
            if (!videoData.bunny_video_id) {
                // لا يوجد bunny_video_id لهذا الفيديو بعد - نطبع تفاصيله كاملة للمتابعة
                errLog(`⚠️ No bunny_video_id yet, falling back to YouTube proxy. ${ctx.videoInfoLog}`);
            }
            playback = await resolveBackupPlayback({ videoData, ctx, log, errLog });
        }

        // 5. الرد النهائي
        res.status(200).json({
            ...playback,
            url: playback.url || null,
            duration: '0',
            youtube_video_id: videoData.youtube_video_id,
            bunny_video_id: videoData.bunny_video_id,
            db_video_title: videoData.title,
            subject_name: ctx.subjectName,
            chapter_name: ctx.chapterName,
            offline_mode: isOfflineMode,
        });
    } catch (err) {
        errLog(`Critical Error: ${err.message}`);
        res.status(500).json({ message: err.message });
    }
};

// 🚦 حد الطلبات (سياسة "secure")
export default withRateLimit('secure', handler);
