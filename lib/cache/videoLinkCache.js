// ============================================================
// 🎬 videoLinkCache.js — كاش روابط الفيديو (Bunny Stream) لمدة 20 ساعة
// ------------------------------------------------------------
// - المفتاح: bunny_video_id (التوكن مرتبط بمسار الفيديو وليس بالطالب،
//   فنفس الرابط يصلح لكل الطلاب. فحص الصلاحية checkUserAccess يتم قبل الكاش دائماً).
// - المدة: CACHE_VIDEO_LINK_TTL_SEC (الافتراضي 72000 ثانية = 20 ساعة، 0 = إيقاف).
//   ⚠️ الكود نفسه بيقصّ المدة لتبقى أقل من صلاحية التوكن (TOKEN_EXPIRATION_HOURS في
//   lib/media/bunnyPlayback.js) بساعتين، عشان أي رابط راجع من الكاش يفضل له وقت كافي للتشغيل.
// - الحد الأقصى: CACHE_VIDEO_LINK_MAX (الافتراضي 5000 فيديو).
// - DISABLE_AUTH_CACHE=true بيوقف الكاش كله (زي باقي الكاشات).
// - single-flight: لو 50 طالب طلبوا نفس الفيديو في نفس اللحظة، بيتولّد رابط واحد بس.
// - ما بنكاشش النتيجة لو مفيش جودات (availableQualities فاضية) عشان نتجنب تثبيت
//   نتيجة ناقصة بسبب فشل مؤقت في جلب الـ playlist.
// - الفيديو بيبقى قابل للتشغيل من أول جودة تخلص تشفير (Webhook Status=4)، فالـ playlist
//   ممكن تضم جودة واحدة بس لفترة. النتيجة بتتكاش المدة الكاملة فقط لو loader رجّع
//   complete=true (Bunny status=4 + 100%)، وإلا بتتكاش مدة قصيرة
//   CACHE_VIDEO_LINK_PARTIAL_TTL_SEC (الافتراضي 30 ثانية، 0 = بدون كاش للناقص).
//   ده بيصلّح نفسه حتى لو الـ webhook وصل لـ instance تانية وماسحش الكاش هنا.
// - الكاش بيخزّن الروابط على هوست Bunny الأصلي؛ تحويل الهوست لـ CDN بيتم وقت الرد
//   (lib/media/cdnHostRouting.js)، فتغيير الوضع من لوحة السوبر أدمن يسري فوراً بدون مسح الكاش.
// - invalidateVideoLinks(id) بيُستدعى من webhook التشفير (pages/api/webhooks/bunny-encoding.js).
// - الكاش في ذاكرة الـ instance (بيتمسح مع restart)، زي باقي كاشات المشروع.
// ============================================================

import { getGlobalState, isCacheActive, bump, singleFlight, TtlLruCache } from './cacheConfig';
import { TOKEN_EXPIRATION_HOURS } from '../media/bunnyPlayback';

const STATE_KEY = 'videoLinks';
const DEFAULT_TTL_SEC = 20 * 60 * 60; // 20 ساعة
const DEFAULT_MAX = 5000;
const DEFAULT_PARTIAL_TTL_SEC = 30; // مدة كاش النتيجة الناقصة (التشفير لسه شغال)
// هامش أمان: أي رابط راجع من الكاش لازم يفضل له ساعتين على الأقل قبل انتهاء توكن Bunny
const TOKEN_SAFETY_MARGIN_SEC = 2 * 60 * 60;
const MAX_TTL_SEC = TOKEN_EXPIRATION_HOURS * 3600 - TOKEN_SAFETY_MARGIN_SEC;

function readInt(name, def) {
    const raw = process.env[name];
    if (raw === undefined || raw === null || String(raw).trim() === '') return def;
    const n = Number(raw);
    return Number.isFinite(n) && n >= 0 ? Math.floor(n) : def;
}

// المدة الفعلية = القيمة من .env لكن لا تتجاوز (صلاحية التوكن - هامش الأمان)
function resolveTtlSec() {
    return Math.min(readInt('CACHE_VIDEO_LINK_TTL_SEC', DEFAULT_TTL_SEC), MAX_TTL_SEC);
}

function getCache(ttlSec) {
    const st = getGlobalState();
    if (!st.caches[STATE_KEY]) {
        st.caches[STATE_KEY] = new TtlLruCache({
            max: Math.max(1, readInt('CACHE_VIDEO_LINK_MAX', DEFAULT_MAX)),
            ttlMs: ttlSec * 1000,
        });
    }
    return st.caches[STATE_KEY];
}

// نسخة جديدة في كل مرة حتى لا يعدّل أي كود على الكائن المخزّن في الكاش بالغلط
function cloneLinks(v) {
    return {
        url: v.url,
        availableQualities: (v.availableQualities || []).map((q) => ({ ...q })),
    };
}

/**
 * يرجّع { url, availableQualities } من الكاش لو موجودة، وإلا ينفّذ loader ويخزّن النتيجة.
 * @param {string} bunnyVideoId
 * @param {() => Promise<{url: string|null, availableQualities: Array}>} loader
 */
export async function getCachedVideoLinks(bunnyVideoId, loader) {
    const ttlSec = resolveTtlSec();
    if (!isCacheActive(ttlSec)) return cloneLinks(await loader());

    const cache = getCache(ttlSec);
    const key = String(bunnyVideoId);

    const hit = cache.get(key);
    if (hit !== undefined) {
        bump('videoLinks_hit');
        return cloneLinks(hit);
    }

    bump('videoLinks_miss');
    const result = await singleFlight(`videoLinks:${key}`, async () => {
        const epochBefore = cache.epoch || 0;
        const data = await loader();
        // لو حصل invalidate أثناء التحميل (مثلاً webhook التشفير) لا نحفظ النتيجة القديمة
        const unchanged = (cache.epoch || 0) === epochBefore;
        if (unchanged && data && Array.isArray(data.availableQualities) && data.availableQualities.length > 0) {
            if (data.complete) {
                cache.set(key, data);
            } else {
                const partialTtlSec = readInt('CACHE_VIDEO_LINK_PARTIAL_TTL_SEC', DEFAULT_PARTIAL_TTL_SEC);
                if (partialTtlSec > 0) cache.set(key, data, partialTtlSec * 1000);
            }
        }
        return data;
    });
    return cloneLinks(result);
}

/** إبطال كاش فيديو بعينه (مثلاً لو الفيديو اتبدّل أو اتعمله re-encode). */
export function invalidateVideoLinks(bunnyVideoId) {
    const st = getGlobalState();
    const cache = st.caches[STATE_KEY];
    if (!cache) return;
    cache.epoch = (cache.epoch || 0) + 1; // يمنع تحميلاً جارياً من إعادة تخزين نتيجة قديمة
    cache.delete(String(bunnyVideoId));
}
