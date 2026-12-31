// lib/teachers/pricingPlans.js
// ─────────────────────────────────────────────────────────────────────────────
// باقات الأسعار العامة (صفحة /prices) — منطق نقي بدون React أو شبكة أو DB.
//
// المخزن في app_settings تحت المفتاح PRICING_PLANS_KEY كنص JSON بالشكل:
// {
//   enabled:      true,
//   unitLabel:    'جنيه للطالب الواحد',      // الوحدة اللي تظهر جنب السعر
//   note:         '',                         // ملاحظة اختيارية تظهر تحت السعر
//   courseTiers:  [{ id, min, max }],         // شرائح عدد الكورسات
//   studentTiers: [{ id, min, max }],         // شرائح عدد الطلاب
//   hoursOptions: [{ id, hours }],            // اختيارات عدد ساعات الكورس
//   prices:       { 'courseId:studentId:hoursId': 60, ... }
// }
// السعر الفارغ/غير الموجود = "الباقة غير متاحة".
// ─────────────────────────────────────────────────────────────────────────────

import { parseNumber } from './pricingCalculator';

export const PRICING_PLANS_KEY = 'pricing_plans';

export const PRICING_PLANS_LIMITS = Object.freeze({
  maxTiers: 20,
  maxHoursOptions: 20,
  maxCount: 1_000_000,
  maxHours: 10_000,
  maxPrice: 1_000_000,
  maxUnitLabel: 60,
  maxNote: 600,
});

const ID_RE = /^[A-Za-z0-9_-]{1,24}$/;
const DEFAULT_UNIT_LABEL = 'جنيه للطالب الواحد';

export const priceKey = (courseTierId, studentTierId, hoursId) =>
  `${courseTierId}:${studentTierId}:${hoursId}`;

// ── الإعدادات الافتراضية (الباقات المبدئية) ──────────────────────────────────
// باقات 35 / 40 / 45 ساعة أُضيفت بين 30 و50، وأسعارها محسوبة خطياً من سعر 30 وسعر 50
// لنفس (شريحة الكورسات × شريحة الطلاب)، مقرَّبة لأقرب 5.
const BASE_HOURS = [10, 20, 30, 50];
const EXTRA_HOURS = [35, 40, 45];

function interpolatePrice(h, loHours, loPrice, hiHours, hiPrice) {
  const raw = loPrice + ((hiPrice - loPrice) * (h - loHours)) / (hiHours - loHours);
  return Math.round(raw / 5) * 5;
}

export function defaultPricingPlans() {
  const courseTiers = [
    { id: 'c1', min: 1, max: 3 },
    { id: 'c2', min: 4, max: 8 },
  ];
  const studentTiers = [
    { id: 's1', min: 5, max: 30 },
    { id: 's2', min: 31, max: 100 },
    { id: 's3', min: 101, max: 300 },
    { id: 's4', min: 301, max: 500 },
  ];
  const hoursOptions = [
    { id: 'h1', hours: 10 },
    { id: 'h2', hours: 20 },
    { id: 'h3', hours: 30 },
    { id: 'h35', hours: 35 },
    { id: 'h40', hours: 40 },
    { id: 'h45', hours: 45 },
    { id: 'h4', hours: 50 },
  ];
  const idOfHours = (n) => hoursOptions.find((h) => h.hours === n).id;

  // صف لكل شريحة طلاب، عمود لكل قيمة في BASE_HOURS (10 / 20 / 30 / 50)
  const table = {
    c1: [[60, 80, 100, 140], [35, 45, 55, 75], [25, 35, 45, 65], [20, 30, 40, 60]],
    c2: [[45, 65, 85, 125], [25, 35, 45, 65], [20, 30, 40, 60], [15, 25, 35, 55]],
  };

  const prices = {};
  courseTiers.forEach((c) => {
    studentTiers.forEach((s, si) => {
      const row = table[c.id][si];
      BASE_HOURS.forEach((hrs, hi) => {
        prices[priceKey(c.id, s.id, idOfHours(hrs))] = row[hi];
      });
      EXTRA_HOURS.forEach((hrs) => {
        prices[priceKey(c.id, s.id, idOfHours(hrs))] = interpolatePrice(hrs, 30, row[2], 50, row[3]);
      });
    });
  });

  return { enabled: true, unitLabel: DEFAULT_UNIT_LABEL, note: '', courseTiers, studentTiers, hoursOptions, prices };
}

// ── التسميات (تُستخدم في صفحة الأدمن والصفحة العامة) ─────────────────────────
function noun(n, one, few, many) {
  if (n === 1) return one;
  return n >= 2 && n <= 10 ? few : many;
}

export function courseTierLabel(t) {
  if (!t) return '';
  if (t.min === t.max) {
    if (t.min === 1) return 'كورس واحد';
    if (t.min === 2) return 'كورسان';
    return `${t.min} ${noun(t.min, 'كورس', 'كورسات', 'كورس')}`;
  }
  return `من ${t.min} إلى ${t.max} ${noun(t.max, 'كورس', 'كورسات', 'كورس')}`;
}

export function studentTierLabel(t) {
  if (!t) return '';
  if (t.min === t.max) {
    if (t.min === 1) return 'طالب واحد';
    if (t.min === 2) return 'طالبان';
    return `${t.min} ${noun(t.min, 'طالب', 'طلاب', 'طالب')}`;
  }
  return `من ${t.min} إلى ${t.max} ${noun(t.max, 'طالب', 'طلاب', 'طالب')}`;
}

export function hoursLabel(h) {
  const n = typeof h === 'object' && h !== null ? h.hours : h;
  return `${n} ${noun(n, 'ساعة', 'ساعات', 'ساعة')}`;
}

// ── البحث عن السعر ───────────────────────────────────────────────────────────
// يرجّع رقماً أو null لو الباقة غير متاحة.
export function getPlanPrice(plans, courseTierId, studentTierId, hoursId) {
  if (!plans || !plans.prices) return null;
  const v = plans.prices[priceKey(courseTierId, studentTierId, hoursId)];
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

// ── صفحة /prices: القوائم المنسدلة + سعر اختيار واحد ─────────────────────────
// الصفحة العامة لا تستلم جدول الأسعار كاملاً؛ تستلم القوائم فقط، ثم تسأل عن سعر اختيار واحد.
export const MAX_COURSE_COUNT_OPTIONS = 200;

// أعداد الكورسات الفردية (1 2 3 4 ...) مستخرجة من الشرائح، بدون تكرار ومرتبة.
export function expandCourseCounts(plans, cap = MAX_COURSE_COUNT_OPTIONS) {
  const out = [];
  const tiers = [...(plans?.courseTiers || [])].sort((a, b) => a.min - b.min);
  for (const t of tiers) {
    for (let n = t.min; n <= t.max; n++) {
      if (out.length >= cap) return out;
      out.push(n);
    }
  }
  return out;
}

export function findCourseTierForCount(plans, count) {
  if (!Number.isInteger(count)) return null;
  return (plans?.courseTiers || []).find((t) => count >= t.min && count <= t.max) || null;
}

// بيانات القوائم فقط — بدون أي أسعار.
export function buildPlanOptions(plans) {
  return {
    unitLabel: plans.unitLabel,
    courseCounts: expandCourseCounts(plans),
    studentTiers: plans.studentTiers.map((t) => ({ id: t.id, label: studentTierLabel(t) })),
    hoursOptions: plans.hoursOptions.map((h) => ({ id: h.id, label: hoursLabel(h) })),
  };
}

// سعر اختيار واحد: عدد كورسات (رقم) + id شريحة الطلاب + id ساعات. يرجّع null لو التركيبة غير موجودة/غير متاحة.
export function lookupSelectionPrice(plans, courseCount, studentTierId, hoursId) {
  const course = findCourseTierForCount(plans, courseCount);
  const student = plans?.studentTiers?.find((t) => t.id === studentTierId);
  const hours = plans?.hoursOptions?.find((h) => h.id === hoursId);
  if (!course || !student || !hours) return { found: false, price: null };
  return {
    found: true,
    price: getPlanPrice(plans, course.id, student.id, hours.id),
    labels: { courses: `${courseCount} ${noun(courseCount, 'كورس', 'كورسات', 'كورس')}`, students: studentTierLabel(student), hours: hoursLabel(hours) },
  };
}

// ── التحقق والتطبيع ──────────────────────────────────────────────────────────
function parseIntStrict(raw) {
  const n = parseNumber(raw);
  return Number.isInteger(n) ? n : NaN;
}

function normalizeTiers(list, { what, labelFn, errors }) {
  const L = PRICING_PLANS_LIMITS;
  if (!Array.isArray(list) || list.length === 0) {
    errors.push(`${what}: أضف شريحة واحدة على الأقل`);
    return [];
  }
  if (list.length > L.maxTiers) {
    errors.push(`${what}: الحد الأقصى ${L.maxTiers} شريحة`);
    return [];
  }

  const out = [];
  const seen = new Set();
  list.forEach((item, i) => {
    const pos = `${what} (الصف ${i + 1})`;
    const id = typeof item?.id === 'string' ? item.id.trim() : '';
    const min = parseIntStrict(item?.min);
    const max = parseIntStrict(item?.max);

    if (!ID_RE.test(id)) return errors.push(`${pos}: معرّف غير صالح`);
    if (seen.has(id)) return errors.push(`${pos}: معرّف مكرر`);
    if (Number.isNaN(min) || Number.isNaN(max)) return errors.push(`${pos}: أدخل أعداداً صحيحة في "من" و"إلى"`);
    if (min < 1) return errors.push(`${pos}: "من" يجب أن يكون 1 أو أكثر`);
    if (max < min) return errors.push(`${pos}: "إلى" يجب أن يكون أكبر من أو يساوي "من"`);
    if (max > L.maxCount) return errors.push(`${pos}: القيمة كبيرة جداً`);

    seen.add(id);
    out.push({ id, min, max });
  });

  out.sort((a, b) => a.min - b.min || a.max - b.max);
  for (let i = 1; i < out.length; i++) {
    if (out[i].min <= out[i - 1].max) {
      errors.push(`${what}: الشريحتان "${labelFn(out[i - 1])}" و"${labelFn(out[i])}" متداخلتان`);
    }
  }
  return out;
}

function normalizeHours(list, errors) {
  const L = PRICING_PLANS_LIMITS;
  const what = 'ساعات الكورس';
  if (!Array.isArray(list) || list.length === 0) {
    errors.push(`${what}: أضف اختياراً واحداً على الأقل`);
    return [];
  }
  if (list.length > L.maxHoursOptions) {
    errors.push(`${what}: الحد الأقصى ${L.maxHoursOptions} اختياراً`);
    return [];
  }

  const out = [];
  const seenIds = new Set();
  const seenHours = new Set();
  list.forEach((item, i) => {
    const pos = `${what} (الصف ${i + 1})`;
    const id = typeof item?.id === 'string' ? item.id.trim() : '';
    const hours = parseNumber(item?.hours);

    if (!ID_RE.test(id)) return errors.push(`${pos}: معرّف غير صالح`);
    if (seenIds.has(id)) return errors.push(`${pos}: معرّف مكرر`);
    if (Number.isNaN(hours) || hours <= 0) return errors.push(`${pos}: أدخل عدد ساعات أكبر من صفر`);
    if (hours > L.maxHours) return errors.push(`${pos}: القيمة كبيرة جداً`);
    const rounded = Math.round(hours * 100) / 100;
    if (seenHours.has(rounded)) return errors.push(`${pos}: عدد الساعات ${rounded} مكرر`);

    seenIds.add(id);
    seenHours.add(rounded);
    out.push({ id, hours: rounded });
  });

  out.sort((a, b) => a.hours - b.hours);
  return out;
}

/**
 * @param {object|string} raw  القيمة الخام (كائن أو نص JSON)
 * @param {{strict?: boolean}} opts
 *   strict=true  → للحفظ من الداش بورد: أي خطأ يرجّع ok=false مع قائمة errors.
 *   strict=false → للقراءة: أي بيانات تالفة تُستبدل بالافتراضي بدل ما نكسر الصفحة.
 * @returns {{ok: boolean, errors: string[], value: object}}
 */
export function normalizePricingPlans(raw, { strict = false } = {}) {
  const L = PRICING_PLANS_LIMITS;
  const errors = [];

  let src = raw;
  if (typeof src === 'string') {
    try { src = JSON.parse(src); } catch (_) { src = null; }
  }
  if (!src || typeof src !== 'object' || Array.isArray(src)) {
    if (strict) return { ok: false, errors: ['صيغة البيانات غير صالحة'], value: defaultPricingPlans() };
    return { ok: true, errors: [], value: defaultPricingPlans() };
  }

  const enabled = src.enabled === undefined ? true : src.enabled === true || src.enabled === 'true';

  let unitLabel = typeof src.unitLabel === 'string' ? src.unitLabel.trim() : '';
  if (unitLabel.length > L.maxUnitLabel) { errors.push(`وحدة السعر: الحد الأقصى ${L.maxUnitLabel} حرفاً`); unitLabel = ''; }
  if (!unitLabel) unitLabel = DEFAULT_UNIT_LABEL;

  let note = typeof src.note === 'string' ? src.note.trim() : '';
  if (note.length > L.maxNote) { errors.push(`الملاحظة: الحد الأقصى ${L.maxNote} حرفاً`); note = ''; }

  const courseTiers = normalizeTiers(src.courseTiers, { what: 'شرائح عدد الكورسات', labelFn: courseTierLabel, errors });
  const studentTiers = normalizeTiers(src.studentTiers, { what: 'شرائح عدد الطلاب', labelFn: studentTierLabel, errors });
  const hoursOptions = normalizeHours(src.hoursOptions, errors);

  // الأسعار: نمر على كل التركيبات الموجودة فقط، وأي مفتاح قديم لتركيبة محذوفة يُهمل.
  const prices = {};
  const rawPrices = src.prices && typeof src.prices === 'object' ? src.prices : {};
  courseTiers.forEach((c) => {
    studentTiers.forEach((s) => {
      hoursOptions.forEach((h) => {
        const key = priceKey(c.id, s.id, h.id);
        const v = rawPrices[key];
        if (v === undefined || v === null || (typeof v === 'string' && v.trim() === '')) return;
        const n = parseNumber(v);
        const where = `${courseTierLabel(c)} / ${studentTierLabel(s)} / ${hoursLabel(h)}`;
        if (Number.isNaN(n)) return errors.push(`السعر (${where}): أدخل رقماً صحيحاً`);
        if (n < 0) return errors.push(`السعر (${where}): لا يمكن أن يكون سالباً`);
        if (n > L.maxPrice) return errors.push(`السعر (${where}): القيمة كبيرة جداً`);
        prices[key] = Math.round(n * 100) / 100;
      });
    });
  });

  if (strict) {
    return { ok: errors.length === 0, errors, value: { enabled, unitLabel, note, courseTiers, studentTiers, hoursOptions, prices } };
  }

  // وضع القراءة: لو البنية الأساسية فاضية/تالفة نرجع للافتراضي بدل صفحة فاضية
  if (!courseTiers.length || !studentTiers.length || !hoursOptions.length) {
    return { ok: true, errors: [], value: defaultPricingPlans() };
  }
  return { ok: true, errors: [], value: { enabled, unitLabel, note, courseTiers, studentTiers, hoursOptions, prices } };
}
