// lib/media/cdnHostRouting.js
// ===================================================================
// 🌐 تحويل هوست روابط الفيديو (Bunny → Gcore CDN) بتحكم من السوبر أدمن
// ===================================================================
// السوبر أدمن (من صفحة /admin/super/cdn-host-routing) يختار أحد وضعين:
//   • all       : التحويل يُطبَّق على كل المستخدمين.
//   • whitelist : التحويل يُطبَّق فقط على المستخدمين المضافين في القائمة البيضاء
//                 (مثلاً طالب اشتكى من بطء/عدم تشغيل الفيديو على هوست Bunny).
// الوضع الافتراضي (لو لم يُحفظ أي إعداد بعد) = whitelist، أي لا تحويل لأحد.
//
// ما الذي يُستبدل؟ بروتوكول + هوست الرابط فقط (المسار والتوكن كما هما)،
// ويُطبَّق على روابط Bunny فقط (الماستر + كل الجودات). روابط السيرفرات
// الاحتياطية لا تُمس.
//
// 🗄️ التخزين (Supabase):
//   - الوضع: جدول app_settings، المفتاح cdn_host_mode (قيمته all أو whitelist).
//   - القائمة البيضاء: جدول cdn_host_whitelist (شغّل الأمر التالي مرة واحدة):
//
//     create table if not exists public.cdn_host_whitelist (
//       id bigint generated always as identity primary key,
//       value text not null unique,
//       label text,
//       note text,
//       is_active boolean not null default true,
//       created_at timestamptz not null default now()
//     );
//
// ⚙️ متغيرات البيئة:
//   BUNNY_REPLACEMENT_HOST : هوست الـ CDN الجديد
//                            (الافتراضي https://my-site-a9jyuyog.gcorecdn.com)
//
// 🔎 المطابقة: القيمة المخزّنة في القائمة قد تكون user_id أو username أو رقم هاتف أو بريد.
//    user_id و username يُطابقان مباشرة مع جلسة الطالب، أما الهاتف والبريد فيُحوَّلان إلى user_id
//    تلقائياً عند تحميل القائمة (كل دقيقة)، فتعمل المطابقة حتى لو أُضيفت القيمة قبل ظهور المستخدم.
//
// ⏱️ الكاش: الإعدادات تُكاش في الذاكرة 60 ثانية (مثل appCheckWhitelist)،
//    وأي تعديل من لوحة التحكم يمسحه فوراً على نفس السيرفر.
//    الحالة على globalThis (مثل cacheConfig) لتُشارك بين كل الـ routes.
// ===================================================================

import { supabase } from '../core/supabaseClient';
import { singleFlight } from '../cache/cacheConfig';

export const CDN_MODE_KEY = 'cdn_host_mode';
export const CDN_WHITELIST_TABLE = 'cdn_host_whitelist';
export const CDN_MODES = Object.freeze({ ALL: 'all', WHITELIST: 'whitelist' });
export const DEFAULT_CDN_MODE = CDN_MODES.WHITELIST;

const DEFAULT_CDN_BASE = 'https://my-site-a9jyuyog.gcorecdn.com';
const CACHE_TTL_MS = 60 * 1000; // دقيقة - تحديث سريع بعد أي تعديل
const RETRY_AFTER_FAILURE_MS = 15 * 1000; // لو فشلت القراءة نعيد المحاولة بعد 15 ثانية
const GLOBAL_KEY = '__medaadCdnRoutingState__';

// -------------------------------------------------------------------
// الحالة المشتركة
// -------------------------------------------------------------------
function getState() {
    if (!globalThis[GLOBAL_KEY]) {
        globalThis[GLOBAL_KEY] = { mode: DEFAULT_CDN_MODE, whitelist: new Set(), resolvedIds: new Set(), expiry: 0, epoch: 0 };
    }
    return globalThis[GLOBAL_KEY];
}

export function normalizeCdnMode(value) {
    return String(value ?? '').trim().toLowerCase() === CDN_MODES.ALL ? CDN_MODES.ALL : CDN_MODES.WHITELIST;
}

function normalizeIdentifier(v) {
    return v === null || v === undefined ? '' : String(v).trim().toLowerCase();
}

// -------------------------------------------------------------------
// تحويل قيم القائمة (رقم هاتف / بريد / اسم مستخدم) إلى user_id
// -------------------------------------------------------------------
// جلسة الطالب (req.authUser) فيها id و username فقط، ولا نخزّن phone/email في كاش المستخدم.
// فلو الأدمن أضاف رقم هاتف أو بريد (حتى لو لم يُوجد مستخدم وقتها)، نحوّله هنا إلى user_id
// مرة كل دقيقة مع تحميل القائمة (استعلام واحد لكل حقل، وليس مع كل طلب فيديو).
async function resolveContactsToUserIds(rawValues) {
    const candidates = new Set();
    rawValues.forEach((v) => {
        const t = String(v ?? '').trim();
        if (!t) return;
        candidates.add(t);
        candidates.add(t.toLowerCase());
    });
    if (candidates.size === 0) return { ids: new Set(), failed: false };

    const list = Array.from(candidates);
    const [byPhone, byEmail] = await Promise.all([
        supabase.from('users').select('id').in('phone', list),
        supabase.from('users').select('id').in('email', list),
    ]);

    const failed = !!(byPhone.error || byEmail.error);
    if (byPhone.error) console.error('❌ [CdnRouting] Failed to resolve phones:', byPhone.error.message);
    if (byEmail.error) console.error('❌ [CdnRouting] Failed to resolve emails:', byEmail.error.message);

    const ids = new Set();
    [...(byPhone.data || []), ...(byEmail.data || [])].forEach((row) => {
        const id = normalizeIdentifier(row.id);
        if (id) ids.add(id);
    });
    return { ids, failed };
}

// -------------------------------------------------------------------
// تحميل الإعدادات (الوضع + القائمة البيضاء) مع الاحتفاظ بآخر قيم سليمة عند الفشل
// -------------------------------------------------------------------
async function loadConfig() {
    const state = getState();
    if (state.expiry > Date.now()) return state;

    return singleFlight('cdnRouting:load', async () => {
        const epochBefore = state.epoch;
        let failed = false;

        try {
            const [modeRes, listRes] = await Promise.all([
                supabase.from('app_settings').select('value').eq('key', CDN_MODE_KEY).maybeSingle(),
                supabase.from(CDN_WHITELIST_TABLE).select('value').eq('is_active', true),
            ]);

            if (modeRes.error) {
                failed = true;
                console.error('❌ [CdnRouting] Failed to load mode:', modeRes.error.message);
            } else {
                state.mode = modeRes.data ? normalizeCdnMode(modeRes.data.value) : DEFAULT_CDN_MODE;
            }

            if (listRes.error) {
                failed = true;
                console.error('❌ [CdnRouting] Failed to load whitelist:', listRes.error.message);
            } else {
                const rawValues = (listRes.data || []).map((row) => row.value);
                const resolved = await resolveContactsToUserIds(rawValues);
                if (resolved.failed) {
                    failed = true; // نبقي آخر ids سليمة ونعيد المحاولة بعد 15 ثانية
                } else {
                    state.resolvedIds = resolved.ids;
                }
                state.whitelist = new Set([
                    ...rawValues.map(normalizeIdentifier).filter(Boolean),
                    ...state.resolvedIds,
                ]);
            }
        } catch (err) {
            failed = true;
            console.error('❌ [CdnRouting] Unexpected load error:', err.message);
        }

        // عند الفشل نبقي آخر قيم سليمة ونعيد المحاولة بعد وقت قصير بدل ضرب الداتابيز في كل طلب
        // ولو حصل invalidate أثناء التحميل فالنتيجة ممكن تكون قديمة: نعيد التحميل في الطلب القادم
        const ttl = failed ? RETRY_AFTER_FAILURE_MS : CACHE_TTL_MS;
        state.expiry = state.epoch === epochBefore ? Date.now() + ttl : 0;
        return state;
    });
}

/** يفرض إعادة تحميل الإعدادات في الطلب القادم (يُستدعى بعد أي تعديل من لوحة التحكم). */
export function invalidateCdnRoutingCache() {
    const state = getState();
    state.expiry = 0;
    state.epoch += 1;
}

/** الإعدادات الحالية: { mode, whitelist: Set } */
export async function getCdnRoutingConfig() {
    try {
        const { mode, whitelist } = await loadConfig();
        return { mode, whitelist };
    } catch (err) {
        console.error('❌ [CdnRouting] Unexpected error:', err.message);
        const { mode, whitelist } = getState();
        return { mode, whitelist };
    }
}

/**
 * هل نحوّل روابط هذا المستخدم إلى هوست الـ CDN؟
 * @param {Array<string|number|null|undefined>} candidates معرّفات المستخدم (user_id, username...)
 */
export async function shouldUseCdnHost(candidates = []) {
    const { mode, whitelist } = await getCdnRoutingConfig();
    if (mode === CDN_MODES.ALL) return true;

    return candidates.map(normalizeIdentifier).filter(Boolean).some((id) => whitelist.has(id));
}

// -------------------------------------------------------------------
// استبدال الهوست
// -------------------------------------------------------------------
export function getCdnBaseUrl() {
    return process.env.BUNNY_REPLACEMENT_HOST || DEFAULT_CDN_BASE;
}

/** يستبدل البروتوكول والهوست فقط، ويحافظ على المسار والتوكن. أي رابط غير صالح يرجع كما هو. */
export function replaceHost(url) {
    if (!url) return url;
    try {
        const target = new URL(getCdnBaseUrl());
        const u = new URL(url);
        u.protocol = target.protocol;
        u.host = target.host; // يشمل الـ port لو موجود
        return u.toString();
    } catch (e) {
        return url;
    }
}

/** نسخة جديدة من { url, availableQualities } بعد استبدال الهوست (الأصل لا يتغير). */
export function applyCdnHost(links) {
    return {
        ...links,
        url: replaceHost(links.url),
        availableQualities: (links.availableQualities || []).map((q) => ({ ...q, url: replaceHost(q.url) })),
    };
}
