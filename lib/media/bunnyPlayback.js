// lib/media/bunnyPlayback.js
// ===================================================================
// 🐰 روابط تشغيل Bunny Stream: توليد رابط موقّع + استخراج الجودات
// ===================================================================
// - هذا الملف مسؤول فقط عن توليد روابط التشغيل (الرفع والإدارة في bunnyStream.js).
// - الروابط الراجعة منه على هوست Bunny الأصلي دائماً. استبدال الهوست بـ CDN
//   (حسب إعدادات السوبر أدمن) يتم في lib/media/cdnHostRouting.js وقت الرد.
// - متغيرات البيئة المطلوبة: BUNNY_STREAM_DOMAIN, BUNNY_PULL_ZONE_KEY
// ===================================================================

import axios from 'axios';
import crypto from 'crypto';
import { getBunnyVideoStatus } from './bunnyStream';

// ⚠️ لازم تفضل أكبر من مدة كاش الروابط CACHE_VIDEO_LINK_TTL_SEC (الافتراضي 20 ساعة)
export const TOKEN_EXPIRATION_HOURS = 24;

const MASTER_FILE_NAME = 'playlist.m3u8';
const PLAYLIST_TIMEOUT_MS = 10000;

// -------------------------------------------------------------------
// 1) توليد رابط الـ master playlist الموقّع
// -------------------------------------------------------------------
// الخوارزمية مطابقة لبايثون (Bunny Token Authentication - path based)
function buildSignedMasterUrl(bunnyVideoId) {
    const streamDomain = process.env.BUNNY_STREAM_DOMAIN;
    const pullZoneKey = process.env.BUNNY_PULL_ZONE_KEY;

    if (!streamDomain || !pullZoneKey) {
        throw new Error('Missing BunnyCDN environment variables (BUNNY_STREAM_DOMAIN or BUNNY_PULL_ZONE_KEY)');
    }

    const expires = Math.floor(Date.now() / 1000) + TOKEN_EXPIRATION_HOURS * 3600;
    const tokenPath = `/${bunnyVideoId}/`;

    const hashableString = `${pullZoneKey}${tokenPath}${expires}token_path=${tokenPath}`;
    const hash = crypto.createHash('sha256').update(hashableString, 'utf-8').digest();
    const token = hash
        .toString('base64')
        .replace(/\n/g, '')
        .replace(/\+/g, '-')
        .replace(/\//g, '_')
        .replace(/=/g, '');

    const encodedPath = encodeURIComponent(tokenPath);
    return `https://${streamDomain}/bcdn_token=${token}&expires=${expires}&token_path=${encodedPath}${tokenPath}${MASTER_FILE_NAME}`;
}

// -------------------------------------------------------------------
// 2) تحليل الـ master playlist (m3u8) واستخراج الجودات (240p/360p/480p/720p...)
// -------------------------------------------------------------------

// يحوّل ارتفاع الفيديو (height) إلى أقرب تصنيف جودة متعارف عليه في التطبيق
function labelForHeight(height) {
    const buckets = [144, 240, 360, 480, 720, 1080, 1440, 2160];
    let closest = buckets[0];
    let bestDiff = Math.abs(height - closest);
    for (const b of buckets) {
        const diff = Math.abs(height - b);
        if (diff < bestDiff) {
            bestDiff = diff;
            closest = b;
        }
    }
    return closest; // رقم فقط، الـ "p" تُضاف لاحقاً لتطابق شكل availableQualities الحالي
}

// يحوّل رابط (قد يكون نسبيًا) إلى رابط مطلق بناءً على رابط الـ master playlist،
// مع الحفاظ على query string الخاص بالـ master (توكن الحماية)
// لأن روابط الـ variant عادة لا تحمل توكنها الخاص وتحتاج توكن الماستر نفسه.
function resolveVariantUrl(masterUrl, variantUri) {
    if (variantUri.startsWith('http://') || variantUri.startsWith('https://')) {
        return variantUri;
    }

    const masterUrlObj = new URL(masterUrl);

    let resolvedPath;
    if (variantUri.startsWith('/')) {
        resolvedPath = variantUri;
    } else {
        const basePath = masterUrlObj.pathname.substring(0, masterUrlObj.pathname.lastIndexOf('/') + 1);
        resolvedPath = basePath + variantUri;
    }

    const resolved = new URL(resolvedPath, `${masterUrlObj.protocol}//${masterUrlObj.host}`);
    resolved.search = masterUrlObj.search; // نفس التوكن الموجود في رابط الماستر
    return resolved.toString();
}

// يوزّع الـ variants (بدون RESOLUTION) على تسميات تقريبية حسب الـ bandwidth
function labelByBandwidth(byBandwidth) {
    const qualitiesMap = new Map();
    byBandwidth.sort((a, b) => a.bandwidth - b.bandwidth);

    const fallbackScale = [240, 360, 480, 720, 1080, 1440];
    const n = byBandwidth.length;

    if (n === 1) {
        qualitiesMap.set(fallbackScale[0], byBandwidth[0].url);
        return qualitiesMap;
    }

    byBandwidth.forEach((item, idx) => {
        // نوزّع idx (0..n-1) بالتناسب على مدى fallbackScale (0..scale.length-1)
        const scaledIdx = Math.round((idx / (n - 1)) * (fallbackScale.length - 1));
        qualitiesMap.set(fallbackScale[scaledIdx], item.url);
    });
    return qualitiesMap;
}

// يجلب نص الـ master playlist ويستخرج منه كل الجودات المتاحة
async function extractQualities(masterUrl, { log, errLog, videoInfo = '' }) {
    try {
        const response = await axios.get(masterUrl, { responseType: 'text', timeout: PLAYLIST_TIMEOUT_MS });
        const body = typeof response.data === 'string' ? response.data : String(response.data);

        if (!body.includes('#EXT-X-STREAM-INF')) {
            log('⚠️ Bunny playlist has no #EXT-X-STREAM-INF lines (not a master playlist).');
            return [];
        }

        const lines = body.split('\n').map((l) => l.trim());
        const qualitiesMap = new Map(); // quality(number) -> url
        const byBandwidth = [];

        for (let i = 0; i < lines.length; i++) {
            const line = lines[i];
            if (!line.startsWith('#EXT-X-STREAM-INF')) continue;

            // أول سطر تالٍ غير فارغ وغير تعليق هو رابط الـ variant
            let variantUri = null;
            for (let j = i + 1; j < lines.length; j++) {
                if (lines[j] === '' || lines[j].startsWith('#')) continue;
                variantUri = lines[j];
                break;
            }
            if (!variantUri) continue;

            const fullUrl = resolveVariantUrl(masterUrl, variantUri);

            const resMatch = line.match(/RESOLUTION=(\d+)x(\d+)/);
            if (resMatch) {
                // لو فيه أكثر من variant لنفس الجودة التقريبية، نحتفظ بآخر واحد
                qualitiesMap.set(labelForHeight(parseInt(resMatch[2], 10)), fullUrl);
            } else {
                const bwMatch = line.match(/BANDWIDTH=(\d+)/);
                byBandwidth.push({ bandwidth: bwMatch ? parseInt(bwMatch[1], 10) : 0, url: fullUrl });
            }
        }

        // لو ما وجدنا RESOLUTION أبدًا، نرتب حسب bandwidth ونعطي تسميات تقريبية
        const finalMap = qualitiesMap.size === 0 && byBandwidth.length > 0 ? labelByBandwidth(byBandwidth) : qualitiesMap;

        const availableQualities = Array.from(finalMap.entries())
            .map(([quality, url]) => ({ quality, url }))
            .sort((a, b) => a.quality - b.quality);

        log(`✅ Bunny master playlist parsed: ${availableQualities.length} qualities found.`);
        return availableQualities;
    } catch (parseErr) {
        errLog(`⚠️ Bunny m3u8 parsing failed: ${parseErr.message}${videoInfo ? ` | ${videoInfo}` : ''}`);
        return [];
    }
}

// -------------------------------------------------------------------
// 2.5) هل اكتمل تشفير كل الجودات؟
// -------------------------------------------------------------------
// الفيديو بيبقى قابل للتشغيل من أول جودة تخلص (Webhook Status=4)، والـ master playlist
// بيعرض الجودات اللي خلصت لحد اللحظة دي بس. فلازم نعرف الفيديو خلص فعلاً (status=4 + 100%)
// قبل ما الكاش يثبّت القائمة. أي فشل في الفحص = نعتبره لسه ناقص (كاش قصير بس).
async function isEncodingComplete(bunnyVideoId, { errLog, videoInfo = '' }) {
    try {
        const s = await getBunnyVideoStatus(bunnyVideoId);
        return s.statusCode === 4 && s.encodeProgress >= 100;
    } catch (statusErr) {
        errLog(`⚠️ Bunny status check failed: ${statusErr.message}${videoInfo ? ` | ${videoInfo}` : ''}`);
        return false;
    }
}

// -------------------------------------------------------------------
// 3) الدالة الرئيسية: رابط الماستر + الجودات (على هوست Bunny الأصلي)
// -------------------------------------------------------------------
/**
 * @param {string} bunnyVideoId
 * @param {{ log?: Function, errLog?: Function, videoInfo?: string }} [opts]
 * @returns {Promise<{ url: string, availableQualities: Array<{quality: number, url: string}>, complete: boolean }>}
 */
export async function getBunnyPlaybackLinks(bunnyVideoId, opts = {}) {
    const { log = () => {}, errLog = () => {}, videoInfo = '' } = opts;

    const masterUrl = buildSignedMasterUrl(bunnyVideoId);
    log('✅ Bunny Stream Master URL Generated Successfully!');

    // ⚠️ الترتيب مهم: نفحص حالة التشفير *قبل* جلب الـ playlist. لو اكتمل التشفير بينهما
    // نعتبره ناقصاً (كاش قصير) بدل ما نعتبر playlist ناقصة كاملة وتتكاش 20 ساعة.
    const complete = await isEncodingComplete(bunnyVideoId, { errLog, videoInfo });
    const availableQualities = await extractQualities(masterUrl, { log, errLog, videoInfo });

    // لو فشل التحليل (مثلاً الملف لم يكن master playlist) -> رابط الماستر فقط
    return { url: masterUrl, availableQualities, complete };
}
