// 🪟 authHelper خاص بنسخة Windows فقط — منفصل تمامًا عن authHelper.js
// (الموبايل). الفروق عن النسخة الأصلية:
//   1) لا يوجد أي تحقق "attestation" (Firebase App Check / هواوي / القائمة
//      البيضاء) — نسخة Windows بتعتمد على x-app-secret + x-platform فقط،
//      بالضبط زي ما قرر أحمد في تصميم تطبيق الويندوز نفسه.
//   2) السر (secret) منفصل تمامًا عن سر الموبايل: WINDOWS_APP_SECRET.
//   3) لا يوجد fallback على referer/ALLOWED_DOMAINS (ده كان للويب/الداشبورد؛
//      نقاط الويندوز بينادي عليها التطبيق الأصلي بس).
//   4) حسابات المدرس/المشرف (teacher/moderator) مرفوضة هنا على مستوى
//      السيرفر كمان (مش بس في الـ Flutter) — تطبيق Windows ملوش شاشات مدرس
//      خالص، فمفيش سبب يسمح لحساب مدرس يعدي من هنا حتى لو حصل تلاعب بالعميل.
import { supabase } from '../core/supabaseClient';
import jwt from 'jsonwebtoken';
import crypto from 'crypto';
import { getUserRow, checkSubjectAccess } from '../access/accessCache';
import { getEffectivePlatformAccessForSubject, isWindowsAllowed } from '../content/platformAccessHelper'; // 🪟📱 منصة التشغيل المسموحة لكل مادة

// 🔒 معرّف الجهاز **مش موجود جوّه الـ JWT** (الـ JWT مش مشفّر، أي حد معاه التوكن
// كان يقدر يقرا الـ deviceId منه). المصدر الوحيد للمقارنة هو بصمة الجهاز
// المسجّلة في الداتابيز (devices.windows_fingerprint) مقابل هيدر x-device-id.
const fingerprintOf = (u) =>
  u && u.devices
    ? (Array.isArray(u.devices) ? u.devices[0]?.windows_fingerprint : u.devices.windows_fingerprint)
    : null;

// مقارنة نصوص بزمن ثابت (تمنع timing attacks على معرّف الجهاز).
function safeEq(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || !a || !b) return false;
  const ba = Buffer.from(a, 'utf8');
  const bb = Buffer.from(b, 'utf8');
  return ba.length === bb.length && crypto.timingSafeEqual(ba, bb);
}

export async function checkUserAccessWindows(req, resourceId = null, resourceType = null) {
  const reqId = Math.random().toString(36).substring(7).toUpperCase();
  const authTag = `[AuthHelperWindows - ${reqId}]`;

  req.authUser = null;

  let extractedToken = 'NOT_PRESENT';
  let decodedData = 'NOT_DECODED';
  let dbUserData = 'NOT_FETCHED';

  const logFullError = (reason, extraDetails = {}) => {
    console.error(`\n❌ ---------------- ${authTag} ACCESS DENIED ----------------`);
    console.error(`📌 Reason: ${reason}`);
    const debugReport = {
      reason,
      request_info: {
        url: req.url || 'Unknown',
        method: req.method || 'Unknown',
        headers: req.headers,
      },
      tokens_comparison: {
        incoming_token: extractedToken,
        db_token: dbUserData?.windows_jwt_token || 'NOT_IN_DB',
      },
      decoded_jwt: decodedData,
      database_record: dbUserData,
      ...extraDetails,
    };
    console.error(JSON.stringify(debugReport, null, 2));
    console.error(`------------------------------------------------------------\n`);
  };

  try {
    // =========================================================
    // 1. مفتاح التطبيق + المنصة (بديل referer/ALLOWED_DOMAINS تمامًا)
    // =========================================================
    const incomingSecret = req.headers['x-app-secret'];
    const incomingPlatform = req.headers['x-platform'];
    const validSecret = process.env.WINDOWS_APP_SECRET;

    const isAppRequest = !!incomingSecret && incomingSecret === validSecret && incomingPlatform === 'windows';
    if (!isAppRequest) {
      logFullError('Invalid Windows App Secret / Platform Header', {
        check_details: {
          secret_present: !!incomingSecret,
          secret_matches: incomingSecret === validSecret,
          platform_header: incomingPlatform,
        },
      });
      return false;
    }

    // =========================================================
    // 2. استخراج التوكن وبصمة الجهاز
    // =========================================================
    const authHeader = req.headers['authorization'];
    const deviceIdFromHeader = req.headers['x-device-id'];

    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      logFullError('Missing or Invalid Authorization Header');
      return false;
    }

    extractedToken = authHeader.split(' ')[1];

    if (!deviceIdFromHeader) {
      logFullError('Missing Device ID Header');
      return false;
    }

    // =========================================================
    // 3. فك التوكن والتحقق من التوقيع
    // =========================================================
    try {
      decodedData = jwt.verify(extractedToken, process.env.JWT_SECRET);
    } catch (error) {
      decodedData = 'INVALID_SIGNATURE_OR_EXPIRED';
      logFullError('JWT Verification Failed', { jwt_error: error.message });
      return false;
    }

    const safeUserId = decodedData.userId;

    // =========================================================
    // 4. (اتشالت) مطابقة الهيدر بالتوكن — التوكن مبقاش فيه deviceId.
    //    المطابقة بقت في خطوة 5 ضد بصمة الجهاز المسجّلة في الداتابيز.
    // =========================================================
    if (!safeUserId) {
      logFullError('JWT Without userId');
      return false;
    }

    req.headers['x-user-id'] = safeUserId;

    // =========================================================
    // 5. التحقق من قاعدة البيانات (عبر نفس كاش المستخدم المشترك)
    // =========================================================
    // 🪟 الويندوز بيتحقق من windows_fingerprint + windows_jwt_token فقط
    // (بصمة وتوكن الموبايل في أعمدة منفصلة ومش بتأثر على الويندوز).
    const isUserRowValid = (u) =>
      !!u && !u.is_blocked && !!u.windows_jwt_token && u.windows_jwt_token === extractedToken && safeEq(fingerprintOf(u), deviceIdFromHeader);

    let { data: userData, error: userErr, fromCache } = await getUserRow(safeUserId);

    if (!userErr && fromCache && !isUserRowValid(userData)) {
      ({ data: userData, error: userErr } = await getUserRow(safeUserId, { fresh: true }));
    }

    if (userErr) {
      logFullError('DB Error Fetching User', { db_error: userErr });
      return false;
    }

    if (!userData) {
      logFullError('User Not Found in DB', { user_id_searched: safeUserId });
      return false;
    }

    dbUserData = userData;

    if (userData.is_blocked) {
      logFullError('User is Blocked in DB');
      return false;
    }

    // 🪟 لا حسابات مدرس/مشرف على Windows خالص — رفض من السيرفر كمان، مش بس
    // من الـ Flutter، احتياطًا لأي تلاعب بالعميل.
    if (userData.role === 'teacher' || userData.role === 'moderator') {
      logFullError('Teacher/Moderator Account Rejected on Windows', { role: userData.role });
      return false;
    }

    if (!userData.windows_jwt_token || userData.windows_jwt_token !== extractedToken) {
      logFullError('Token Mismatch (Multi-Login Detected)', {
        match_status: 'FAILED',
        note: 'The token in DB is different from the token sent. User likely logged in elsewhere.',
      });
      return false;
    }

    const dbFingerprint = fingerprintOf(userData);

    if (!safeEq(dbFingerprint, deviceIdFromHeader)) {
      logFullError('DB Device Mismatch', {
        db_fingerprint: dbFingerprint,
        header_device_id: deviceIdFromHeader,
      });
      return false;
    }

    req.authUser = {
      id: userData.id,
      first_name: userData.first_name,
      username: userData.username,
      role: userData.role,
      created_at: userData.created_at,
      is_admin: userData.is_admin,
    };

    if (!resourceId) {
      return true;
    }

    // =========================================================
    // 6. التحقق من صلاحيات المحتوى (نفس منطق الموبايل بالحرف)
    // =========================================================
    let subjectId = null;
    let resourceData = null;

    if (resourceType === 'video') {
      const { data } = await supabase.from('videos').select('chapter_id, chapters(subject_id)').eq('id', resourceId).single();
      resourceData = data;
      if (data?.chapters) subjectId = data.chapters.subject_id;
    } else if (resourceType === 'pdf') {
      const { data } = await supabase.from('pdfs').select('chapter_id, chapters(subject_id)').eq('id', resourceId).single();
      resourceData = data;
      if (data?.chapters) subjectId = data.chapters.subject_id;
    } else if (resourceType === 'exam') {
      const { data } = await supabase.from('exams').select('subject_id').eq('id', resourceId).single();
      resourceData = data;
      if (data) subjectId = data.subject_id;
    } else if (resourceType === 'flashcard_deck') {
      const { data } = await supabase.from('flashcard_decks').select('subject_id').eq('id', resourceId).single();
      resourceData = data;
      if (data) subjectId = data.subject_id;
    } else if (resourceType === 'flashcard') {
      const { data } = await supabase.from('flashcards').select('deck_id, flashcard_decks(subject_id)').eq('id', resourceId).single();
      resourceData = data;
      if (data?.flashcard_decks) subjectId = data.flashcard_decks.subject_id;
    }

    if (!subjectId) {
      logFullError('Resource/Subject Not Found', { resourceId, resourceType, fetched_data: resourceData });
      return false;
    }

    const access = await checkSubjectAccess(safeUserId, subjectId);
    const courseId = access.courseId;
    const sawExpiredRow = access.expired;

    if (access.error) {
      logFullError('DB Error Checking Content Access', { db_error: access.error?.message || String(access.error) });
    }

    if (access.ok) {
      // 🪟📱 بعد التأكد من الاشتراك: هل المادة دي مسموحة على الويندوز؟
      // (المدرس يقدر يحدد "موبايل فقط" لكورس أو مادة من لوحة التحكم)
      const platformAccess = await getEffectivePlatformAccessForSubject(subjectId);
      if (!isWindowsAllowed(platformAccess)) {
        req.authUser = null;
        req.headers['x-access-denial-reason'] = 'mobile_only';
        logFullError('Platform Restricted (Mobile Only)', {
          resource_id: resourceId, resource_type: resourceType,
          subject_id: subjectId, user_id: safeUserId,
        });
        return false;
      }
      return true;
    }

    req.authUser = null;
    req.headers['x-access-denial-reason'] = sawExpiredRow ? 'expired' : 'not_owned';

    logFullError('Content Access Denied (No Subscription / Expired)', {
      resource_id: resourceId,
      resource_type: resourceType,
      subject_id: subjectId,
      course_id: courseId,
      user_id: safeUserId,
      denial_reason: req.headers['x-access-denial-reason'],
    });
    return false;
  } catch (error) {
    logFullError('Critical System Error', { error_message: error.message, stack: error.stack });
    return false;
  }
}

/// 🪟 فحص ناعم (Soft Check) للـ endpoints العامة اللي بتسمح للزوار: بيرجّع
/// userId لو التوكن سليم + هو التوكن الحالي في الداتابيز + هيدر x-device-id
/// مطابق لبصمة الجهاز المسجّلة، وإلا null (يعني زائر). مش بيرمي exception أبدًا.
export async function softWindowsUserId(req) {
  try {
    const h = req.headers['authorization'];
    const deviceId = req.headers['x-device-id'];
    if (typeof h !== 'string' || !h.startsWith('Bearer ') || !deviceId) return null;

    const token = h.split(' ')[1];
    const decoded = jwt.verify(token, process.env.JWT_SECRET);
    if (!decoded || !decoded.userId) return null;

    let { data: u, error, fromCache } = await getUserRow(decoded.userId);
    const valid = (row) =>
      !!row && !row.is_blocked && !!row.windows_jwt_token && row.windows_jwt_token === token && safeEq(fingerprintOf(row), deviceId);

    // نفس منطق checkUserAccessWindows: لو الكاش مش مطابق جرّب نسخة طازة قبل ما نحكم.
    if (!error && fromCache && !valid(u)) {
      ({ data: u, error } = await getUserRow(decoded.userId, { fresh: true }));
    }
    if (error || !valid(u)) return null;
    return decoded.userId;
  } catch (_) {
    return null; // توكن غير صالح/منتهي => زائر
  }
}

/// 🪟 فحص "تطبيق Windows الأصلي" فقط (بدون JWT) — يُستخدم في نقاط النهاية
/// العامة (public) اللي بتتفتح قبل تسجيل الدخول (مثل get-app-init-data
/// للضيف، get-app-theme، check-version).
export function isWindowsAppRequest(req) {
  const incomingSecret = req.headers['x-app-secret'];
  const incomingPlatform = req.headers['x-platform'];
  const validSecret = process.env.WINDOWS_APP_SECRET;
  return !!incomingSecret && incomingSecret === validSecret && incomingPlatform === 'windows';
}
