// pages/api/dashboard/super/pricing-plans.js
// ============================================================
// 💰 السوبر أدمن: إدارة باقات الأسعار العامة (صفحة /prices)
// ============================================================
// GET  -> الباقات الحالية (أو الافتراضية لو لم تُحفظ بعد)
// POST -> { plans } يتحقق من البيانات بصرامة ثم يحفظها في app_settings
// ============================================================
import { supabase } from '../../../../lib/core/supabaseClient';
import { requireSuperAdmin } from '../../../../lib/auth/dashboardHelper';
import { invalidateAppSettings } from '../../../../lib/cache/appSettingsCache';
import { PRICING_PLANS_KEY, normalizePricingPlans } from '../../../../lib/teachers/pricingPlans';

export default async function handler(req, res) {
  const authResult = await requireSuperAdmin(req, res);
  if (authResult?.error) return;

  res.setHeader('Cache-Control', 'no-store');

  if (req.method === 'GET') {
    try {
      const { data, error } = await supabase
        .from('app_settings')
        .select('value')
        .eq('key', PRICING_PLANS_KEY)
        .maybeSingle();
      if (error) throw error;

      const { value } = normalizePricingPlans(data?.value, { strict: false });
      return res.status(200).json({ success: true, plans: value, isSaved: !!data });
    } catch (err) {
      console.error('Pricing Plans GET Error:', err);
      return res.status(500).json({ error: 'فشل جلب باقات الأسعار' });
    }
  }

  if (req.method === 'POST') {
    try {
      const { ok, errors, value } = normalizePricingPlans(req.body?.plans, { strict: true });
      if (!ok) {
        return res.status(400).json({ error: 'يرجى تصحيح الأخطاء التالية', errors });
      }

      const { error } = await supabase
        .from('app_settings')
        .upsert({ key: PRICING_PLANS_KEY, value: JSON.stringify(value) }, { onConflict: 'key' });
      if (error) throw error;

      invalidateAppSettings();
      return res.status(200).json({ success: true, message: 'تم حفظ باقات الأسعار', plans: value });
    } catch (err) {
      console.error('Pricing Plans POST Error:', err);
      return res.status(500).json({ error: 'فشل حفظ باقات الأسعار' });
    }
  }

  return res.status(405).json({ error: 'Method not allowed' });
}
