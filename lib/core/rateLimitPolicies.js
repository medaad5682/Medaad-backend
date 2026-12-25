// ============================================================
// 📋 rateLimitPolicies.js — جدول الحدود (المكان الوحيد لتعديل الأرقام)
// ============================================================
// كل limit = { max, windowSec }. الطلب رقم (max+1) داخل النافذة يتحجب.
// رتّب الـ limits في كل سياسة من النافذة الأقصر للأطول.
//
// الأرقام دي مبدئية. ابدأ بـ RATE_LIMIT_MODE=log لمدة أسبوع، راجع اللوج
// (دوّر على "[RATE-LIMIT]")، عدّل الأرقام، وبعدها حوّل لـ enforce.
// ============================================================

// ---------------------------------------------------------------
// 1) حدود الـ IP — تُطبَّق من middleware.js على كل /api/*
// ---------------------------------------------------------------

// سقف عام لكل IP على أي /api (يُطبَّق بجانب القاعدة المخصصة، إلا لو skipGlobal)
export const GLOBAL_IP_RULE = {
  id: 'global',
  limits: [{ max: 300, windowSec: 60 }],
};

// مسارات مستثناة بالكامل (متأمَّنة بـ secret / signature في الـ handler نفسه)
const EXEMPT_PREFIXES = [
  '/api/cron/',      // Authorization: Bearer CRON_SECRET
  '/api/webhooks/',  // توقيع HMAC من Bunny
];

// قواعد مخصصة. أول قاعدة تتطابق هي اللي تُطبَّق (فرتّب الأخص قبل الأعم).
// prefix ينتهي بـ "/" => يطابق كل ما تحته. بدون "/" => يطابق المسار نفسه وما تحته.
const IP_RULES = [
  // --- الدخول والتسجيل (الأخطر: brute force / mail bombing) ---
  { id: 'auth-login',          prefix: '/api/auth/login',          limits: [{ max: 10, windowSec: 60 }, { max: 30, windowSec: 3600 }] },
  { id: 'auth-admin-login',    prefix: '/api/auth/admin-login',    limits: [{ max: 10, windowSec: 60 }, { max: 30, windowSec: 3600 }] },
  { id: 'auth-signup',         prefix: '/api/auth/signup',         limits: [{ max: 5,  windowSec: 3600 }] },
  { id: 'auth-send-otp',       prefix: '/api/auth/send-otp',       limits: [{ max: 5,  windowSec: 600 }] },
  { id: 'auth-verify-otp',     prefix: '/api/auth/verify-otp',     limits: [{ max: 10, windowSec: 60 }] },
  { id: 'auth-reset-password', prefix: '/api/auth/reset-password', limits: [{ max: 10, windowSec: 60 }] },

  // --- 🪟 نفس قواعد الدخول/التسجيل، لنقاط نهاية Windows المنفصلة تمامًا ---
  { id: 'win-auth-login',          prefix: '/api/windows/auth/login',          limits: [{ max: 10, windowSec: 60 }, { max: 30, windowSec: 3600 }] },
  { id: 'win-auth-signup',         prefix: '/api/windows/auth/signup',         limits: [{ max: 5,  windowSec: 3600 }] },
  { id: 'win-auth-send-otp',       prefix: '/api/windows/auth/send-otp',       limits: [{ max: 5,  windowSec: 600 }] },
  { id: 'win-auth-verify-otp',     prefix: '/api/windows/auth/verify-otp',     limits: [{ max: 10, windowSec: 60 }] },
  { id: 'win-auth-reset-password', prefix: '/api/windows/auth/reset-password', limits: [{ max: 10, windowSec: 60 }] },

  // --- عامة بدون تسجيل دخول ---
  { id: 'public-spin',         prefix: '/api/public/spin',         limits: [{ max: 5, windowSec: 60 }] },

  // ملفات/صور بتتطلب بالعشرات في الشاشة الواحدة (قوائم أفاتار، صور أسئلة) => سقف أعلى
  // ومش بتتحسب في السقف العام.
  { id: 'assets', skipGlobal: true, limits: [{ max: 600, windowSec: 60 }], prefixes: [
      '/api/public/get-avatar',
      '/api/exams/get-image',
      '/api/admin/file-proxy',
      '/api/windows/exams/get-image', // 🪟
  ] },

  { id: 'public',              prefix: '/api/public/',             limits: [{ max: 60, windowSec: 60 }] },
  { id: 'windows-public',      prefix: '/api/windows/public/',     limits: [{ max: 60, windowSec: 60 }] }, // 🪟
];

// ---------------------------------------------------------------
// 2) حدود المستخدم — تُطبَّق من withRateLimit() على routes بعينها
// ---------------------------------------------------------------
// الهوية: userId من الـ JWT (Bearer) لو موجود وصالح، وإلا الـ IP.
// (routes الداشبورد بتستخدم كوكي admin_session مش JWT، فبتتحدد بالـ IP)
export const USER_POLICIES = {
  // فيديو / PDF / محتوى المادة (الأغلى والأكثر عرضة للسحب)
  secure:           { id: 'u-secure',         limits: [{ max: 60,  windowSec: 60 }] },
  // بدء/تسليم الامتحان
  exam:             { id: 'u-exam',           limits: [{ max: 10,  windowSec: 60 }] },
  // رفع ملفات (صور/PDF) — المعلم بيرفع صور الأسئلة 3 بالتوازي فلازم الحد يستوعب ده
  'upload-file':    { id: 'u-upload-file',    limits: [{ max: 500, windowSec: 60 }] },
  // إنشاء جلسة رفع فيديو (كل جلسة بتنشئ فيديو في Bunny)
  'upload-session': { id: 'u-upload-session', limits: [{ max: 30,  windowSec: 60 }] },
  // رفع صورة بروفايل
  'upload-avatar':  { id: 'u-upload-avatar',  limits: [{ max: 10,  windowSec: 60 }] },
};

// ---------------------------------------------------------------
// المطابقة
// ---------------------------------------------------------------
// نوحّد شكل المسار قبل المطابقة عشان أي حيلة (حروف كبيرة، // ، %-encoding، / في الآخر)
// ما تخلّيش المسار يفلت من القاعدة المخصصة. (والسقف العام بيتطبق في كل الأحوال.)
export function normalizePath(pathname) {
  let p = String(pathname || '/');
  try { p = decodeURIComponent(p); } catch (_) { /* نسيبه كما هو */ }
  p = p.toLowerCase().replace(/\/{2,}/g, '/');
  if (p.length > 1 && p.endsWith('/')) p = p.slice(0, -1);
  return p;
}

function matches(prefix, path) {
  if (prefix.endsWith('/')) return path.startsWith(prefix) || path === prefix.slice(0, -1);
  return path === prefix || path.startsWith(prefix + '/');
}

/**
 * @returns {{exempt:boolean, rules:{id:string, limits:{max:number,windowSec:number}[]}[]}}
 */
export function resolveIpRules(pathname) {
  const path = normalizePath(pathname);

  if (EXEMPT_PREFIXES.some((p) => matches(p, path))) return { exempt: true, rules: [] };

  const rule = IP_RULES.find((r) => (r.prefixes || [r.prefix]).some((p) => matches(p, path)));

  const rules = [];
  if (rule) rules.push({ id: rule.id, limits: rule.limits });
  if (!rule || !rule.skipGlobal) rules.push(GLOBAL_IP_RULE);

  return { exempt: false, rules };
}
