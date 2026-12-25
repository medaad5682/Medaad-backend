// lib/content/platformAccessHelper.js
// ===================================================================
// 🪟📱 التحكم في منصة التشغيل المسموحة لكل كورس أو مادة — ويندوز / موبايل / الاثنين
// ===================================================================
// الوراثة: المادة ← الكورس ← 'both' (الافتراضي، يعادل السلوك القديم قبل هذه الميزة).
// التخزين: عمود نصي platform_access في جدولي courses و subjects:
//     NULL            = اتبع الأب (في subjects) / 'both' (في courses)
//     'both'          = مسموح على الموبايل والويندوز معاً
//     'windows_only'  = الويندوز فقط — الموبايل مرفوض
//     'mobile_only'   = الموبايل فقط — الويندوز مرفوض
//
// 🔒 الكتابة الوحيدة المسموحة عبر savePlatformAccess() (endpoint مخصص)، والعمود
//    محجوب من المسارات العامة عبر lib/media/contentWriteGuard.js.
//
// يُستخدم من:
//   - pages/api/dashboard/teacher/platform-access.js (شاشة التحكم في لوحة المدرس)
//   - lib/auth/authHelper.js         (رفض الموبايل لو windows_only)
//   - lib/auth/authHelperWindows.js  (رفض الويندوز لو mobile_only)
//   - pages/api/secure/get-subject-content.js (الموبايل)
//   - pages/api/windows/secure/get-subject-content.js (الويندوز)
// ===================================================================

import { supabase } from '../core/supabaseClient';

export const PLATFORM_ACCESS_VALUES = ['both', 'windows_only', 'mobile_only'];

const isValidId = (id) => /^\d+$/.test(String(id ?? ''));

/** القيمة الفعلية (أبداً null) بعد تطبيق الوراثة. */
export function resolvePlatformAccess(course, subject) {
  const sub = subject?.platform_access;
  if (sub && PLATFORM_ACCESS_VALUES.includes(sub)) return sub;
  const crs = course?.platform_access;
  if (crs && PLATFORM_ACCESS_VALUES.includes(crs)) return crs;
  return 'both';
}

export const isWindowsAllowed = (access) => access !== 'mobile_only';
export const isMobileAllowed = (access) => access !== 'windows_only';

/**
 * استعلام واحد خفيف يُستخدم وقت تقديم المحتوى الفعلي (فيديو/PDF/امتحان/فلاش
 * كارد) — بيرجع القيمة الفعلية بس، من غير أي تفاصيل تانية. أي خطأ أو مادة
 * غير موجودة ⇒ 'both' (fail-open: رفض التشغيل مش حل مناسب لخطأ في فحص
 * نفسه، ده إعداد عمل مش حماية أمنية).
 */
export async function getEffectivePlatformAccessForSubject(subjectId) {
  try {
    const { data, error } = await supabase
      .from('subjects')
      .select('platform_access, courses(platform_access)')
      .eq('id', subjectId)
      .single();
    if (error || !data) return 'both';
    return resolvePlatformAccess(data.courses, data);
  } catch (e) {
    return 'both';
  }
}

// ===================================================================
// 🗄️ شاشة التحكم في لوحة المدرس (مطابقة بنية watermarkHelper.js تماماً)
// auth = { teacherId, isSuperAdmin }
// ===================================================================

async function loadTarget(level, id) {
  if (level === 'course') {
    const { data, error } = await supabase
      .from('courses')
      .select('id, teacher_id, platform_access')
      .eq('id', id)
      .maybeSingle();
    if (error) throw error;
    return data ? { course: data, subject: null } : null;
  }

  const { data: subject, error } = await supabase
    .from('subjects')
    .select('id, course_id, platform_access')
    .eq('id', id)
    .maybeSingle();
  if (error) throw error;
  if (!subject) return null;

  const { data: course, error: cErr } = await supabase
    .from('courses')
    .select('id, teacher_id, platform_access')
    .eq('id', subject.course_id)
    .maybeSingle();
  if (cErr) throw cErr;
  if (!course) return null;
  return { course, subject };
}

const ownsCourse = (auth, course) =>
  !!auth?.isSuperAdmin ||
  (auth?.teacherId != null && String(course.teacher_id) === String(auth.teacherId));

function buildEditorPayload(level, course, subject) {
  const own = level === 'course' ? (course.platform_access || null) : (subject.platform_access || null);
  const parent = level === 'subject' ? resolvePlatformAccess(course, null) : null; // قيمة الكورس الفعلية (للعرض فقط)
  const effective = resolvePlatformAccess(course, level === 'subject' ? subject : null);
  return { success: true, level, own, parent, effective };
}

/** GET — بيانات شاشة التحرير */
export async function loadPlatformAccessForEditor({ level, id, auth }) {
  if (level !== 'course' && level !== 'subject') return { status: 400, body: { error: 'level غير صالح' } };
  if (!isValidId(id)) return { status: 400, body: { error: 'id غير صالح' } };

  const target = await loadTarget(level, id);
  if (!target) return { status: 404, body: { error: 'غير موجود' } };
  if (!ownsCourse(auth, target.course)) return { status: 403, body: { error: 'لا تملك صلاحية على هذا المحتوى.' } };

  return { status: 200, body: buildEditorPayload(level, target.course, target.subject) };
}

/** POST — حفظ (allowed: 'both' | 'windows_only' | 'mobile_only' | null) */
export async function savePlatformAccess({ level, id, allowed, auth }) {
  if (level !== 'course' && level !== 'subject') return { status: 400, body: { error: 'level غير صالح' } };
  if (!isValidId(id)) return { status: 400, body: { error: 'id غير صالح' } };
  if (allowed !== null && !PLATFORM_ACCESS_VALUES.includes(allowed)) {
    return { status: 400, body: { error: 'قيمة غير صالحة' } };
  }
  // على مستوى الكورس: null يعني 'both' فعليًا — نخزّنها null برضه (نفس التأثير، أبسط).
  if (level === 'course' && allowed === null) allowed = null;

  const target = await loadTarget(level, id);
  if (!target) return { status: 404, body: { error: 'غير موجود' } };
  if (!ownsCourse(auth, target.course)) return { status: 403, body: { error: 'لا تملك صلاحية على هذا المحتوى.' } };

  const table = level === 'course' ? 'courses' : 'subjects';
  const { error } = await supabase.from(table).update({ platform_access: allowed }).eq('id', id);
  if (error) throw error;

  if (level === 'course') target.course.platform_access = allowed;
  else target.subject.platform_access = allowed;

  return { status: 200, body: buildEditorPayload(level, target.course, target.subject) };
}
