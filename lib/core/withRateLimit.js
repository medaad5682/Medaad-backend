// ============================================================
// 🚦 withRateLimit.js — الطبقة الثانية: Rate Limit بالمستخدم (userId)
// ============================================================
// الاستخدام في أي route حساس:
//
//     import { withRateLimit } from '../../../lib/core/withRateLimit';
//     async function handler(req, res) { ... }
//     export default withRateLimit('secure', handler);
//
// أسماء السياسات في lib/core/rateLimitPolicies.js (USER_POLICIES).
//
// الهوية:
//   - لو فيه Authorization: Bearer <JWT> صالح التوقيع => userId (الطلاب في الشبكات
//     المشتركة مش بيأثروا على بعض).
//   - غير كده => الـ IP. (routes الداشبورد بتستخدم كوكي admin_session مش JWT
//     فبتتحدد بالـ IP. ومنستخدمش قيمة كوكي/توكن غير موثّقة كمفتاح، لأن أي حد
//     كان هيغيّرها كل طلب ويتخطى الحد.)
//
// الـ `export const config` في الـ route (bodyParser ...) بيشتغل زي ما هو،
// لأن Next بيقراه من الموديول مش من الـ handler.
// ============================================================
import jwt from 'jsonwebtoken';
import { getClientIp } from './clientIp';
import {
  getMode,
  isDebug,
  checkLimits,
  normalizeIp,
  buildLimitBody,
  limitHeaders,
  shouldLogExceed,
} from './rateLimit';
import { USER_POLICIES } from './rateLimitPolicies';

function identify(req) {
  const auth = req.headers['authorization'];
  if (typeof auth === 'string' && auth.startsWith('Bearer ')) {
    try {
      const decoded = jwt.verify(auth.slice(7), process.env.JWT_SECRET);
      if (decoded && decoded.userId) return `u:${decoded.userId}`;
    } catch (_) {
      // توكن غير صالح: هيترفض في checkUserAccess، إحنا بس نقع على الـ IP
    }
  }
  const ip = normalizeIp(getClientIp(req));
  return ip !== 'unknown' ? `ip:${ip}` : null;
}

export function withRateLimit(policyName, handler) {
  const policy = USER_POLICIES[policyName];
  // نفشل وقت التحميل (build/أول استدعاء) لو الاسم غلط، بدل ما نكتشفه في الإنتاج
  if (!policy) throw new Error(`withRateLimit: unknown policy "${policyName}"`);

  return async function rateLimitedHandler(req, res) {
    const mode = getMode();
    if (mode === 'off' || req.method === 'OPTIONS') return handler(req, res);

    const who = identify(req);
    if (!who) return handler(req, res); // مفيش هوية موثوقة => fail-open

    const r = checkLimits(policy.id, who, policy.limits);

    if (isDebug()) {
      res.setHeader('X-RateLimit-Policy', policy.id);
      res.setHeader('X-RateLimit-Remaining', String(r.remaining));
    }

    if (r.limited) {
      if (shouldLogExceed(r.count, r.limit)) {
        console.warn(
          `[RATE-LIMIT] mode=${mode} ${mode === 'enforce' ? 'BLOCKED' : 'WOULD-BLOCK'} ` +
          `who=${who} policy=${policy.id} path=${(req.url || '').split('?')[0]} ` +
          `count=${r.count}/${r.limit} per ${r.windowSec}s`
        );
      }

      if (mode === 'enforce') {
        const headers = limitHeaders(r);
        for (const [k, v] of Object.entries(headers)) res.setHeader(k, v);
        res.setHeader('Cache-Control', 'no-store');
        return res.status(429).json(buildLimitBody(r.retryAfterSec));
      }
      if (isDebug()) res.setHeader('X-RateLimit-Would-Block', '1');
    }

    return handler(req, res);
  };
}
