// lib/content/watermarkHelper.js
// ===================================================================
// 💧 العلامة المائية للطلاب (فيديو + PDF) — تحكم المدرس على مستوى الكورس أو المادة
// ===================================================================
// الوراثة (لكل نوع video / pdf على حدة، والتجاوز يكون "بلوك كامل"):
//     المادة  ←  الكورس  ←  الافتراضي (نفس السلوك القديم للتطبيق)
//
// التخزين: عمود jsonb اسمه watermark_settings في جدولي courses و subjects:
//     NULL                       = اتبع الأب
//     { v:1, video:{...} }       = تجاوز الفيديو فقط (الـ PDF يتبع الأب)
//     { v:1, video:{...}, pdf:{...} } = تجاوز النوعين
//
// 🔒 الكتابة الوحيدة المسموحة تتم عبر saveWatermarkSettings() (endpoints مخصصة)،
//    والعمود محجوب من المسارات العامة عبر contentWriteGuard.js.
// ===================================================================

import { supabase } from '../core/supabaseClient';

export const WATERMARK_KINDS = ['video', 'pdf'];

// ⚠️ القيم الافتراضية مطابقة لما كان مكتوباً ثابتاً داخل التطبيق قبل هذه الميزة
export const WATERMARK_DEFAULTS = {
  video: {
    enabled: true,
    content: 'phone',       // phone | username | both
    motion: 'jump',         // static | jump
    interval_sec: 4,        // الفاصل بين كل انتقال (في وضع jump)
    glide_sec: 2,           // مدة انزلاق العلامة للمكان الجديد
    position: 'top_right',  // مكان العلامة في الوضع الثابت (ومكان البداية)
    size: 12,
    opacity: 0.85,
    bg: true,               // خلفية سوداء شفافة خلف النص
  },
  pdf: {
    enabled: true,
    content: 'phone',
    layout: 'center',       // center | tiled
    count: 2,               // عدد النصوص في وضع center
    size: 16,
    opacity: 0.22,
    angle: -28.65,          // بالدرجات (= -0.5 راديان كما كانت في التطبيق)
  },
};

// [min, max] — أي رقم خارج المدى يُحصَر داخله
export const WATERMARK_LIMITS = {
  video: { size: [8, 28], opacity: [0.1, 1], interval_sec: [2, 30], glide_sec: [0.5, 5] },
  pdf: { size: [10, 40], opacity: [0.05, 0.6], angle: [-60, 60], count: [1, 4] },
};

const ENUMS = {
  content: ['phone', 'username', 'both'],
  motion: ['static', 'jump'],
  position: [
    'top_left', 'top_center', 'top_right',
    'center_left', 'center', 'center_right',
    'bottom_left', 'bottom_center', 'bottom_right',
  ],
  layout: ['center', 'tiled'],
};

// نوع كل حقل (ما عداه يُحذف)
const FIELD_TYPES = {
  video: {
    enabled: 'bool', content: 'enum', motion: 'enum', position: 'enum', bg: 'bool',
    interval_sec: 'num', glide_sec: 'num', size: 'num', opacity: 'num',
  },
  pdf: {
    enabled: 'bool', content: 'enum', layout: 'enum',
    count: 'int', size: 'num', opacity: 'num', angle: 'num',
  },
};

// الحد الأقصى لحجم JSON المخزّن (حماية من الحمولات الضخمة)
const MAX_JSON_LENGTH = 2000;

const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

const clamp = (n, [min, max]) => Math.min(max, Math.max(min, n));
const round2 = (n) => Math.round(n * 100) / 100;

/**
 * يُنظّف بلوك واحد (video أو pdf) ويُرجعه كاملاً (الحقول الناقصة تأخذ الافتراضي).
 *  - strict=true  (عند الكتابة): أي نوع بيانات غلط أو قيمة enum غير معروفة ⇒ خطأ.
 *  - strict=false (عند القراءة): أي قيمة غلط ⇒ تُستبدل بالافتراضي بصمت.
 * @returns {{ value: object, errors: string[] }}
 */
export function normalizeBlock(kind, input, { strict = false } = {}) {
  const defaults = WATERMARK_DEFAULTS[kind];
  const types = FIELD_TYPES[kind];
  const limits = WATERMARK_LIMITS[kind];
  const errors = [];
  const out = { ...defaults };

  if (!isPlainObject(input)) {
    if (strict) errors.push(`${kind}: يجب أن يكون كائناً`);
    return { value: out, errors };
  }

  for (const [field, type] of Object.entries(types)) {
    if (!(field in input) || input[field] === undefined) continue; // يبقى الافتراضي
    const raw = input[field];

    if (type === 'bool') {
      if (typeof raw === 'boolean') out[field] = raw;
      else if (strict) errors.push(`${kind}.${field}: يجب أن يكون true/false`);
    } else if (type === 'enum') {
      if (typeof raw === 'string' && ENUMS[field].includes(raw)) out[field] = raw;
      else if (strict) errors.push(`${kind}.${field}: قيمة غير مسموحة`);
    } else {
      // num / int
      if (typeof raw === 'number' && Number.isFinite(raw)) {
        let n = clamp(raw, limits[field]);
        n = type === 'int' ? Math.round(n) : round2(n);
        out[field] = n;
      } else if (strict) {
        errors.push(`${kind}.${field}: يجب أن يكون رقماً`);
      }
    }
  }

  return { value: out, errors };
}

/**
 * قراءة متسامحة لقيمة watermark_settings المخزّنة في قاعدة البيانات.
 * يرجع { video?, pdf? } (كل بلوك كامل ونظيف) أو null إن لم يوجد شيء صالح.
 * 🔒 يمر عليها كل ما يصل للطالب — فحتى لو دخلت قيمة غلط بأي طريقة لن تصل كما هي.
 */
export function readStoredSettings(raw) {
  if (!isPlainObject(raw)) return null;
  const out = {};
  for (const kind of WATERMARK_KINDS) {
    if (isPlainObject(raw[kind])) {
      out[kind] = normalizeBlock(kind, raw[kind], { strict: false }).value;
    }
  }
  return Object.keys(out).length ? out : null;
}

/**
 * يحسب الإعداد النهائي الذي يراه الطالب:  المادة ← الكورس ← الافتراضي (لكل نوع على حدة).
 * @returns {{ v:number, video:object, pdf:object }} كل بلوك فيه source: 'subject'|'course'|'default'
 */
export function resolveWatermark(course, subject) {
  const fromSubject = readStoredSettings(subject?.watermark_settings);
  const fromCourse = readStoredSettings(course?.watermark_settings);
  const out = { v: 1 };
  for (const kind of WATERMARK_KINDS) {
    if (fromSubject?.[kind]) out[kind] = { ...fromSubject[kind], source: 'subject' };
    else if (fromCourse?.[kind]) out[kind] = { ...fromCourse[kind], source: 'course' };
    else out[kind] = { ...WATERMARK_DEFAULTS[kind], source: 'default' };
  }
  return out;
}

/**
 * يتحقق من إعدادات قادمة من العميل ويبني التحديث الجديد (دمج مع المخزّن الحالي).
 *  settings === null        ⇒ مسح كل شيء (اتبع الأب بالكامل)
 *  settings.video === null  ⇒ مسح بلوك الفيديو فقط (اتبع الأب)
 *  settings.video = {...}   ⇒ استبدال بلوك الفيديو كاملاً بالنسخة المنظّفة
 *  بلوك غير مذكور           ⇒ يبقى كما هو
 * @returns {{ ok:true, value:object|null } | { ok:false, error:string }}
 */
export function buildUpdatedSettings(currentRaw, settings) {
  if (settings === null) return { ok: true, value: null };
  if (!isPlainObject(settings)) return { ok: false, error: 'settings يجب أن تكون كائناً أو null' };

  let sizeProbe = '';
  try { sizeProbe = JSON.stringify(settings); } catch { return { ok: false, error: 'settings غير صالحة' }; }
  if (sizeProbe.length > MAX_JSON_LENGTH) return { ok: false, error: 'حجم الإعدادات أكبر من المسموح' };

  const known = new Set(['v', ...WATERMARK_KINDS]);
  const unknown = Object.keys(settings).filter((k) => !known.has(k));
  if (unknown.length) return { ok: false, error: `حقول غير معروفة: ${unknown.join(', ')}` };

  const next = { ...(readStoredSettings(currentRaw) || {}) };

  for (const kind of WATERMARK_KINDS) {
    if (!(kind in settings)) continue;
    if (settings[kind] === null) {
      delete next[kind];
      continue;
    }
    const { value, errors } = normalizeBlock(kind, settings[kind], { strict: true });
    if (errors.length) return { ok: false, error: errors.join(' | ') };
    next[kind] = value;
  }

  if (!Object.keys(next).length) return { ok: true, value: null };
  return { ok: true, value: { v: 1, ...next } };
}

// ===================================================================
// 🗄️ الوصول لقاعدة البيانات (مع فحص الملكية)
// auth = { teacherId, isSuperAdmin }
// ===================================================================

const isValidId = (id) => /^\d+$/.test(String(id ?? ''));

async function loadTarget(level, id) {
  if (level === 'course') {
    const { data, error } = await supabase
      .from('courses')
      .select('id, teacher_id, watermark_settings')
      .eq('id', id)
      .maybeSingle();
    if (error) throw error;
    return data ? { course: data, subject: null } : null;
  }

  const { data: subject, error } = await supabase
    .from('subjects')
    .select('id, course_id, watermark_settings')
    .eq('id', id)
    .maybeSingle();
  if (error) throw error;
  if (!subject) return null;

  const { data: course, error: cErr } = await supabase
    .from('courses')
    .select('id, teacher_id, watermark_settings')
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
  const own = readStoredSettings(level === 'course' ? course.watermark_settings : subject.watermark_settings);
  // ما سترثه المادة (أو ما يرثه الكورس = الافتراضي)
  const parent = level === 'course' ? resolveWatermark(null, null) : resolveWatermark(course, null);
  const effective = resolveWatermark(course, level === 'subject' ? subject : null);
  return {
    success: true,
    level,
    own: own || null,
    parent,
    effective,
    defaults: WATERMARK_DEFAULTS,
    limits: WATERMARK_LIMITS,
  };
}

/** GET — بيانات شاشة التحرير */
export async function loadWatermarkForEditor({ level, id, auth }) {
  if (level !== 'course' && level !== 'subject') return { status: 400, body: { error: 'level غير صالح' } };
  if (!isValidId(id)) return { status: 400, body: { error: 'id غير صالح' } };

  const target = await loadTarget(level, id);
  if (!target) return { status: 404, body: { error: 'غير موجود' } };
  if (!ownsCourse(auth, target.course)) return { status: 403, body: { error: 'لا تملك صلاحية على هذا المحتوى.' } };

  return { status: 200, body: buildEditorPayload(level, target.course, target.subject) };
}

/** POST — حفظ الإعدادات */
export async function saveWatermarkSettings({ level, id, settings, auth }) {
  if (level !== 'course' && level !== 'subject') return { status: 400, body: { error: 'level غير صالح' } };
  if (!isValidId(id)) return { status: 400, body: { error: 'id غير صالح' } };
  if (settings === undefined) return { status: 400, body: { error: 'settings مطلوبة' } };

  const target = await loadTarget(level, id);
  if (!target) return { status: 404, body: { error: 'غير موجود' } };
  if (!ownsCourse(auth, target.course)) return { status: 403, body: { error: 'لا تملك صلاحية على هذا المحتوى.' } };

  const row = level === 'course' ? target.course : target.subject;
  const built = buildUpdatedSettings(row.watermark_settings, settings);
  if (!built.ok) return { status: 400, body: { error: built.error } };

  const table = level === 'course' ? 'courses' : 'subjects';
  const { error } = await supabase.from(table).update({ watermark_settings: built.value }).eq('id', id);
  if (error) throw error;

  row.watermark_settings = built.value;
  return { status: 200, body: buildEditorPayload(level, target.course, target.subject) };
}
