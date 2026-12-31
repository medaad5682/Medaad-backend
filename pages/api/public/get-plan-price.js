// pages/api/public/get-plan-price.js
// ============================================================
// 💰 عام (بدون تسجيل دخول): سعر اختيار واحد لصفحة /prices
// ============================================================
// GET /api/public/get-plan-price?courses=5&studentTierId=s2&hoursId=h40
// - يرجّع سعر الاختيار المحدد فقط (مش جدول الأسعار كله).
// - courses: رقم صحيح (عدد الكورسات) — السيرفر هو اللي يحدد شريحته.
// - studentTierId / hoursId: معرّفات الباقات اللي رجعت من /api/public/get-pricing-plans.
// - لو الباقة غير متاحة: success=true و available=false (مفيش سعر).
// - زر التواصل من support_whatsapp ولا يُرجَع إلا لو رابط http(s) سليم.
// - مغطّى بسقف الـ IP الخاص بـ /api/public/ في rateLimitPolicies.js.
// - 📝 مع كل جلب سعر بيتطبع سطر واحد في اللوج يبدأ بـ [PRICE-QUOTE] فيه مواصفات الاختيار
//   (الكورسات / الطلاب / الساعات) ونتيجته (السعر أو سبب عدم التوفر).
// - الرد no-store: عشان كل جلب سعر يوصل للسيرفر ويتسجّل (ومفيش CDN يرجّع رد قديم لاختيار تاني).
// ============================================================
import { getSettings } from '../../../lib/cache/appSettingsCache';
import {
  PRICING_PLANS_KEY,
  PRICING_PLANS_LIMITS,
  normalizePricingPlans,
  lookupSelectionPrice,
  findCourseTierForCount,
  priceKey,
} from '../../../lib/teachers/pricingPlans';

const ID_RE = /^[A-Za-z0-9_-]{1,24}$/;

function safeHttpUrl(raw) {
  if (typeof raw !== 'string') return '';
  const s = raw.trim();
  if (!s) return '';
  try {
    const u = new URL(s);
    return u.protocol === 'https:' || u.protocol === 'http:' ? u.toString() : '';
  } catch (_) {
    return '';
  }
}

const one = (v) => (Array.isArray(v) ? v[0] : v);

// سطر لوج واحد بصيغة key=value مفصولة بـ " | "
function logQuote(fields) {
  const line = Object.entries(fields)
    .map(([k, v]) => `${k}=${v === undefined || v === null || v === '' ? '-' : String(v).replace(/[\r\n]+/g, ' ').slice(0, 120)}`)
    .join(' | ');
  console.log(`[PRICE-QUOTE] ${line}`);
}

export default async function handler(req, res) {
  if (req.method !== 'GET') return res.status(405).json({ error: 'Method Not Allowed' });

  res.setHeader('Cache-Control', 'no-store');

  const coursesRaw = String(one(req.query.courses) ?? '').trim();
  const studentTierId = String(one(req.query.studentTierId) ?? '').trim();
  const hoursId = String(one(req.query.hoursId) ?? '').trim();

  const courses = /^\d{1,7}$/.test(coursesRaw) ? Number(coursesRaw) : NaN;
  if (!Number.isInteger(courses) || courses < 1 || courses > PRICING_PLANS_LIMITS.maxCount || !ID_RE.test(studentTierId) || !ID_RE.test(hoursId)) {
    logQuote({ result: 'invalid-input', courses: coursesRaw, students: studentTierId, hours: hoursId });
    return res.status(400).json({ error: 'اختيار غير صالح' });
  }

  try {
    const settings = await getSettings([PRICING_PLANS_KEY, 'support_whatsapp']);
    const { value: plans } = normalizePricingPlans(settings[PRICING_PLANS_KEY], { strict: false });

    if (!plans.enabled) {
      logQuote({ result: 'page-disabled', courses, students: studentTierId, hours: hoursId });
      return res.status(200).json({ success: true, enabled: false });
    }

    const result = lookupSelectionPrice(plans, courses, studentTierId, hoursId);

    // تفاصيل التشخيص (للّوج فقط)
    const courseTier = findCourseTierForCount(plans, courses);
    const key = courseTier ? priceKey(courseTier.id, studentTierId, hoursId) : '';
    const pricesStored = Object.keys(plans.prices || {}).length;

    if (!result.found) {
      const reason = !courseTier
        ? 'courses-not-in-any-tier'
        : !plans.studentTiers.some((t) => t.id === studentTierId)
          ? 'unknown-student-tier'
          : 'unknown-hours-option';
      logQuote({ result: 'invalid-selection', reason, courses, courseTier: courseTier?.id, students: studentTierId, hours: hoursId, key, pricesStored });
      return res.status(400).json({ error: 'اختيار غير صالح' });
    }

    const available = result.price !== null;
    logQuote({
      result: available ? 'ok' : 'unavailable',
      courses,
      courseTier: courseTier?.id,
      students: `${studentTierId} (${result.labels.students})`,
      hours: `${hoursId} (${result.labels.hours})`,
      key,
      price: available ? result.price : null,
      ...(available ? {} : { reason: 'no-price-saved-for-key', pricesStored }),
    });

    return res.status(200).json({
      success: true,
      enabled: true,
      available,
      price: result.price,
      unitLabel: plans.unitLabel,
      note: plans.note || '',
      labels: result.labels,
      contactUrl: safeHttpUrl(settings['support_whatsapp']),
    });
  } catch (err) {
    console.error('Public Plan Price Error:', err);
    logQuote({ result: 'error', courses, students: studentTierId, hours: hoursId, error: err?.message });
    return res.status(500).json({ error: 'فشل جلب السعر' });
  }
}
