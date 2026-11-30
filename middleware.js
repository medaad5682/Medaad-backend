// ============================================================
// 🚦 middleware.js — الطبقة الأولى: Rate Limit بالـ IP على كل /api/*
// ============================================================
// بيشتغل قبل أي handler، فالطلب المحجوب مبيوصلش لـ Supabase ولا Firebase.
// الأرقام في lib/core/rateLimitPolicies.js والتحكم في lib/core/rateLimit.js (.env).
//
// ملاحظة: الـ middleware بيشتغل على Edge runtime، فمفيش jsonwebtoken هنا.
// حدود المستخدم (userId) بتتطبق في withRateLimit() داخل الـ routes الحساسة.
// ============================================================
import { NextResponse } from 'next/server';
import {
  getMode,
  isDebug,
  checkLimits,
  clientIpFromHeaders,
  buildLimitBody,
  limitHeaders,
  shouldLogExceed,
} from './lib/core/rateLimit';
import { resolveIpRules } from './lib/core/rateLimitPolicies';

export const config = {
  matcher: '/api/:path*',
};

let warnedUnknownIp = false;

export function middleware(req) {
  const mode = getMode();
  if (mode === 'off' || req.method === 'OPTIONS') return NextResponse.next();

  const { pathname } = req.nextUrl;
  const { exempt, rules } = resolveIpRules(pathname);
  if (exempt) return NextResponse.next();

  const ip = clientIpFromHeaders((name) => req.headers.get(name), req.ip);

  // مفيش IP موثوق؟ لو حسبنا الكل على "unknown" هنحجب كل الطلاب مع بعض. نفتح (fail-open).
  if (ip === 'unknown') {
    if (!warnedUnknownIp) {
      warnedUnknownIp = true;
      console.warn('[RATE-LIMIT] could not determine client IP — skipping limits. Check CLIENT_IP_HEADER / CDN headers.');
    }
    return NextResponse.next();
  }

  let decisive = null;
  let decisiveRuleId = null;

  for (const rule of rules) {
    const r = checkLimits(rule.id, ip, rule.limits);

    if (r.limited) {
      if (shouldLogExceed(r.count, r.limit)) {
        console.warn(
          `[RATE-LIMIT] mode=${mode} ${mode === 'enforce' ? 'BLOCKED' : 'WOULD-BLOCK'} ` +
          `ip=${ip} policy=${rule.id} path=${pathname} count=${r.count}/${r.limit} per ${r.windowSec}s`
        );
      }

      if (mode === 'enforce') {
        return new NextResponse(JSON.stringify(buildLimitBody(r.retryAfterSec)), {
          status: 429,
          headers: {
            'Content-Type': 'application/json; charset=utf-8',
            'Cache-Control': 'no-store',
            ...limitHeaders(r),
          },
        });
      }

      // وضع log: نكمل الطلب بس نعلّم إنه كان هيتحجب
      decisive = { ...r, wouldBlock: true };
      decisiveRuleId = rule.id;
      break;
    }

    if (!decisive || r.remaining < decisive.remaining) {
      decisive = r;
      decisiveRuleId = rule.id;
    }
  }

  const res = NextResponse.next();

  if (isDebug() && decisive) {
    res.headers.set('X-RateLimit-Policy', decisiveRuleId);
    res.headers.set('X-RateLimit-Limit', String(decisive.limit));
    res.headers.set('X-RateLimit-Remaining', String(decisive.remaining));
    if (decisive.wouldBlock) res.headers.set('X-RateLimit-Would-Block', '1');
  }

  return res;
}
