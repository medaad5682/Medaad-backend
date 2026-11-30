// ============================================================
// 🚦 rateLimit.js — محرك الـ Rate Limiting المركزي
// ============================================================
// مكتوب بدون أي dependency وبدون Node APIs، فيشتغل في الـ Edge (middleware.js)
// وفي الـ Node (withRateLimit.js) بنفس الكود.
//
// التحكم بالكامل من .env (أي تغيير يحتاج: pm2 restart <app-name> --update-env)
//
//  ┌─────────────────────────────┬──────────┬─────────────────────────────────────────────────┐
//  │ المتغير                     │ الافتراضي│ المعنى                                          │
//  ├─────────────────────────────┼──────────┼─────────────────────────────────────────────────┤
//  │ RATE_LIMIT_MODE             │ log      │ log     => يسجّل في اللوج "كان هيتحجب" ولا يحجب  │
//  │                             │          │ enforce => يحجب فعلياً (429)                     │
//  │                             │          │ off     => إيقاف كامل                            │
//  │ RATE_LIMIT_DISABLED         │ (فارغ)   │ true => مفتاح الطوارئ: إيقاف كل شيء فوراً        │
//  │ RATE_LIMIT_MAX_KEYS         │ 50000    │ أقصى عدد عدّادات في الذاكرة                      │
//  │ RATE_LIMIT_DEBUG            │ (فارغ)   │ true => يضيف هيدرز X-RateLimit-* لكل رد (للفحص)  │
//  │ CLIENT_IP_HEADER            │ x-real-ip│ نفس متغير clientIp.js (هيدر الـ CDN الموثوق)     │
//  └─────────────────────────────┴──────────┴─────────────────────────────────────────────────┘
//
// ⚠️ العدّادات في ذاكرة العملية (per process). لو شغّال pm2 cluster أو أكتر من
//    سيرفر، كل عملية لها عدّاداتها (الحد الفعلي = الحد × عدد العمليات) — وقتها
//    الحل Redis. على instance واحد ده كافي.
//
// 🔒 الخوارزمية: Fixed window counter. الطلب رقم (max+1) في نفس النافذة يتحجب.
// ============================================================

// ---------------------------------------------------------------
// الإعدادات (تُقرأ في كل نداء — مرجع static لـ process.env عشان الـ Edge)
// ---------------------------------------------------------------
export function getMode() {
  const disabled = String(process.env.RATE_LIMIT_DISABLED || '').trim().toLowerCase();
  if (disabled === 'true' || disabled === '1' || disabled === 'yes') return 'off';

  const mode = String(process.env.RATE_LIMIT_MODE || 'log').trim().toLowerCase();
  if (mode === 'enforce' || mode === 'off') return mode;
  return 'log'; // أي قيمة غير مفهومة => الوضع الآمن (لا يحجب)
}

export function isDebug() {
  const v = String(process.env.RATE_LIMIT_DEBUG || '').trim().toLowerCase();
  return v === 'true' || v === '1' || v === 'yes';
}

function maxKeys() {
  const n = Number(process.env.RATE_LIMIT_MAX_KEYS);
  return Number.isFinite(n) && n >= 1000 ? Math.floor(n) : 50000;
}

// ---------------------------------------------------------------
// المخزن: Map على globalThis (يعيش حتى لو الموديول اتعمله re-evaluate)
// ---------------------------------------------------------------
const SWEEP_EVERY_MS = 30 * 1000;
const EVICT_BATCH = 100;

function getStore() {
  const g = globalThis;
  if (!g.__rateLimitStore) {
    g.__rateLimitStore = { map: new Map(), nextSweepAt: 0 };
  }
  return g.__rateLimitStore;
}

// تنظيف دوري خفيف (بدون setInterval): يمسح العدّادات المنتهية مرة كل 30 ثانية كحد أقصى
function sweepExpired(store, now) {
  if (now < store.nextSweepAt) return;
  store.nextSweepAt = now + SWEEP_EVERY_MS;
  for (const [k, e] of store.map) {
    if (e.r <= now) store.map.delete(k);
  }
}

// لو المخزن امتلأ: نطرد أقدم عدّادات بكمية صغيرة (O(100) مش O(n)) عشان هجوم
// بـ IPs كتيرة ما يخلّيش كل طلب يكلّف مسح المخزن كله.
function evictIfFull(store) {
  if (store.map.size <= maxKeys()) return;
  let n = 0;
  for (const k of store.map.keys()) {
    store.map.delete(k);
    if (++n >= EVICT_BATCH) break;
  }
}

function hit(key, windowSec, now) {
  const store = getStore();
  sweepExpired(store, now);

  let e = store.map.get(key);
  if (!e || e.r <= now) {
    e = { c: 0, r: now + windowSec * 1000 };
    store.map.delete(key); // يرجّعه لآخر الترتيب (الأقدم يتطرد الأول)
    store.map.set(key, e);
    evictIfFull(store);
  }
  e.c += 1;
  return { count: e.c, resetAt: e.r };
}

// ---------------------------------------------------------------
// الفحص
// ---------------------------------------------------------------
/**
 * @param {string} policyId   اسم السياسة (جزء من مفتاح العدّاد)
 * @param {string} who        هوية الطالب: "1.2.3.4" أو "u:<userId>" ...
 * @param {{max:number, windowSec:number}[]} limits  رتّبها من الأقصر للأطول
 * @returns {{limited:boolean, limit:number, windowSec:number, count:number, remaining:number, retryAfterSec:number}}
 *
 * عند تجاوز أول حد نتوقف (الحدود الأطول لا تُعدّ الطلبات المحجوبة)، يعني حد
 * "30 في الساعة" يقصد 30 طلب مقبول، مش 30 محاولة بما فيها المحجوبة.
 */
export function checkLimits(policyId, who, limits, now = Date.now()) {
  let tightest = null;

  for (const { max, windowSec } of limits) {
    const { count, resetAt } = hit(`${policyId}|${windowSec}|${who}`, windowSec, now);
    const result = {
      limited: count > max,
      limit: max,
      windowSec,
      count,
      remaining: Math.max(0, max - count),
      retryAfterSec: Math.max(1, Math.ceil((resetAt - now) / 1000)),
    };
    if (result.limited) return result;
    if (!tightest || result.remaining < tightest.remaining) tightest = result;
  }

  return tightest || { limited: false, limit: 0, windowSec: 0, count: 0, remaining: 0, retryAfterSec: 0 };
}

/** نسجّل أول تجاوز ثم كل 50 تجاوز، عشان هجوم ما يملّاش اللوج. */
export function shouldLogExceed(count, max) {
  const over = count - max;
  return over === 1 || over % 50 === 0;
}

// ---------------------------------------------------------------
// رد الـ 429
// ---------------------------------------------------------------
export function rateLimitMessage(retryAfterSec) {
  const wait = retryAfterSec <= 90
    ? `${retryAfterSec} ثانية`
    : `${Math.ceil(retryAfterSec / 60)} دقيقة`;
  return `تم تجاوز عدد الطلبات المسموح به. حاول مرة أخرى بعد ${wait}.`;
}

// نرجع message و error الاتنين لأن الـ routes الحالية بعضها بيستخدم message وبعضها error
export function buildLimitBody(retryAfterSec) {
  const message = rateLimitMessage(retryAfterSec);
  return { success: false, message, error: message, retryAfterSec };
}

export function limitHeaders(r) {
  return {
    'Retry-After': String(r.retryAfterSec),
    'X-RateLimit-Limit': String(r.limit),
    'X-RateLimit-Remaining': String(r.remaining),
    'X-RateLimit-Reset': String(r.retryAfterSec),
  };
}

// ---------------------------------------------------------------
// الـ IP
// ---------------------------------------------------------------
// IPv6: المستخدم الواحد عنده /64 كامل (مليارات العناوين) فلو عدّينا كل عنوان
// لوحده يتخطى الحد بسهولة. بنجمّع على أول 64 bit.
function ipv6Prefix64(ip) {
  const clean = ip.split('%')[0].toLowerCase();
  if (clean.includes('.')) return clean; // ipv6 فيه ipv4 مدمج (نادر) نسيبه زي ما هو

  const halves = clean.split('::');
  if (halves.length > 2) return clean;

  const head = halves[0] ? halves[0].split(':') : [];
  const tail = halves.length === 2 && halves[1] ? halves[1].split(':') : [];

  let groups = head;
  if (halves.length === 2) {
    const fill = 8 - head.length - tail.length;
    if (fill < 0) return clean;
    groups = [...head, ...Array(fill).fill('0'), ...tail];
  }
  if (groups.length !== 8) return clean;

  return groups.slice(0, 4).map((g) => g.replace(/^0+(?=.)/, '')).join(':') + '::/64';
}

export function normalizeIp(raw) {
  if (!raw) return 'unknown';
  let ip = String(raw).trim();
  if (!ip) return 'unknown';

  ip = ip.replace(/^\[([^\]]+)\](?::\d+)?$/, '$1');             // [::1]:443
  if (/^\d{1,3}(\.\d{1,3}){3}:\d+$/.test(ip)) ip = ip.split(':')[0]; // 1.2.3.4:5555
  if (ip.toLowerCase().startsWith('::ffff:') && ip.includes('.')) ip = ip.slice(7); // ipv4-mapped

  if (ip.includes(':')) return ipv6Prefix64(ip);
  return ip.toLowerCase();
}

/**
 * نفس منطق lib/core/clientIp.js (الهيدر الموثوق ← x-forwarded-for ← عنوان الاتصال)
 * لكن بصيغة getter عشان يشتغل مع NextRequest (Edge) ومع req (Node) على السواء.
 */
export function clientIpFromHeaders(getHeader, fallbackIp) {
  const trusted = String(process.env.CLIENT_IP_HEADER || 'x-real-ip').toLowerCase();
  const first = (v) => (v ? String(v).split(',')[0].trim() : '');

  const raw = first(getHeader(trusted)) || first(getHeader('x-forwarded-for')) || fallbackIp || '';
  return normalizeIp(raw);
}

// للاختبارات فقط
export function _resetForTests() {
  globalThis.__rateLimitStore = undefined;
}
