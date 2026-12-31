// pages/api/public/get-pricing-plans.js
// ============================================================
// 💰 عام (بدون تسجيل دخول): خيارات القوائم المنسدلة لصفحة /prices
// ============================================================
// - بيرجّع القوائم فقط (أعداد الكورسات 1 2 3 ... / باقات الطلاب / باقات الساعات) — بدون أي أسعار.
// - السعر نفسه بيتجاب لاختيار واحد فقط من /api/public/get-plan-price.
// - الإعدادات تُقرأ من app_settings (مفتاح pricing_plans) ويُرجَع الافتراضي لو لم تُحفظ بعد.
// - لو السوبر أدمن عطّل الصفحة نرجّع { enabled: false } فقط.
// - مغطّى تلقائياً بسقف الـ IP الخاص بـ /api/public/ في rateLimitPolicies.js.
// ============================================================
import { getSettings } from '../../../lib/cache/appSettingsCache';
import { PRICING_PLANS_KEY, normalizePricingPlans, buildPlanOptions } from '../../../lib/teachers/pricingPlans';

export default async function handler(req, res) {
  if (req.method !== 'GET') return res.status(405).json({ error: 'Method Not Allowed' });

  try {
    const settings = await getSettings([PRICING_PLANS_KEY]);
    const { value: plans } = normalizePricingPlans(settings[PRICING_PLANS_KEY], { strict: false });

    res.setHeader('Cache-Control', 'public, max-age=0, s-maxage=30, stale-while-revalidate=60');

    if (!plans.enabled) return res.status(200).json({ success: true, enabled: false });

    return res.status(200).json({ success: true, enabled: true, options: buildPlanOptions(plans) });
  } catch (err) {
    console.error('Public Pricing Plans Error:', err);
    return res.status(500).json({ error: 'فشل جلب خيارات الأسعار' });
  }
}
