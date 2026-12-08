// ============================================================
// ⚡ examStatsCache.js — كاش قصير لإحصائيات أسئلة الامتحان (RPC: get_exam_question_stats)
// ------------------------------------------------------------
// - الحساب نفسه بيتم جوه الداتابيز (دالة SQL واحدة) وبيفلتر على امتحان واحد بس،
//   والكاش ده بيمنع تكراره لو المعلم عمل refresh كذا مرة، أو لو أكتر من معلم/مشرف فتحوا نفس الصفحة.
// - المدة: CACHE_EXAM_STATS_TTL_SEC (الافتراضي 20 ثانية، 0 = إيقاف).
// - DISABLE_AUTH_CACHE=true بيوقف الكاش كله (زي باقي الكاشات).
// - single-flight: لو 5 طلبات جُم في نفس اللحظة لنفس الامتحان، بيتنفذ استعلام واحد بس.
// - مفيش خطر بيانات قديمة تضر: الإحصائيات تحليلية، والتأخير أقصاه ثواني.
// ============================================================

import { supabase } from '../core/supabaseClient';
import { getGlobalState, isCacheActive, bump, singleFlight, TtlLruCache } from './cacheConfig';

const STATE_KEY = 'examStats';

function readTtlSec() {
  const raw = process.env.CACHE_EXAM_STATS_TTL_SEC;
  if (raw === undefined || raw === null || String(raw).trim() === '') return 20;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : 20;
}

function getCache(ttlSec) {
  const st = getGlobalState();
  if (!st.caches[STATE_KEY]) {
    st.caches[STATE_KEY] = new TtlLruCache({ max: 200, ttlMs: ttlSec * 1000 });
  }
  return st.caches[STATE_KEY];
}

async function loadFromDb(examId) {
  const { data, error } = await supabase.rpc('get_exam_question_stats', { p_exam_id: Number(examId) });
  if (error) throw error;
  return Array.isArray(data) ? data : [];
}

/** إحصائيات أسئلة امتحان واحد (مصفوفة جاهزة للواجهة: question + options + image_file_id) */
export async function getExamQuestionStats(examId) {
  const ttlSec = readTtlSec();
  if (!isCacheActive(ttlSec)) return loadFromDb(examId);

  const cache = getCache(ttlSec);
  const key = String(examId);
  const hit = cache.get(key);
  if (hit !== undefined) {
    bump('examStats_hit');
    return hit;
  }

  bump('examStats_miss');
  return singleFlight(`examStats:${key}`, async () => {
    const data = await loadFromDb(examId);
    cache.set(key, data);
    return data;
  });
}

/** إبطال كاش امتحان بعينه (لو احتجته من أي endpoint بيعدّل الامتحان) */
export function invalidateExamStats(examId) {
  const st = getGlobalState();
  const cache = st.caches[STATE_KEY];
  if (cache) cache.delete(String(examId));
}
