// pages/api/dashboard/super/security-checks.js
// 🛡️ التحكم في فحوصات أمان تطبيق Windows (سوبر أدمن فقط)
//   GET    → الإعدادات الحالية (المخصصة أو الافتراضية)
//   POST   → حفظ { report_only, reports_enabled, checks: { <id>: { enabled, report } } }
//   DELETE → إعادة كل شيء للوضع الافتراضي (يحذف الصف، فالتطبيق يرجع لافتراضيه المدمج = كله مفعّل)
// مخزّن في app_settings (key = windows_security_config) — مفيش SQL migration.
// مستقل عن /settings عمداً (نفس سبب app-theme.js: ذاك الـ POST بيعمل upsert لمفاتيحه كلها).
import { supabase } from '../../../../lib/core/supabaseClient';
import { requireSuperAdmin } from '../../../../lib/auth/dashboardHelper';
import { invalidateAppSettings } from '../../../../lib/cache/appSettingsCache';
import {
  WINDOWS_SECURITY_SETTING_KEY,
  DEFAULT_WINDOWS_SECURITY_CONFIG,
  parseStoredSecurityConfig,
  sanitizeSecurityConfig,
} from '../../../../lib/content/windowsSecurityConfigHelper';

export default async function handler(req, res) {
  const authResult = await requireSuperAdmin(req, res);
  if (authResult?.error) return;

  res.setHeader('Cache-Control', 'no-store');

  // ── GET ──────────────────────────────────────────────
  if (req.method === 'GET') {
    try {
      const { data, error } = await supabase
        .from('app_settings')
        .select('value')
        .eq('key', WINDOWS_SECURITY_SETTING_KEY)
        .maybeSingle();
      if (error) throw error;

      const stored = parseStoredSecurityConfig(data?.value);
      return res.status(200).json({
        is_custom: !!stored,
        version: stored ? stored.version : 0,
        config: stored ? stored.config : DEFAULT_WINDOWS_SECURITY_CONFIG,
      });
    } catch (err) {
      console.error('Get windows security config error:', err);
      return res.status(500).json({ error: 'فشل جلب إعدادات فحوصات الأمان' });
    }
  }

  // ── POST (حفظ) ───────────────────────────────────────
  if (req.method === 'POST') {
    try {
      const { config, error: validationError } = sanitizeSecurityConfig(req.body);
      if (validationError) return res.status(400).json({ error: validationError });

      const version = Date.now();
      const { error } = await supabase
        .from('app_settings')
        .upsert(
          [{ key: WINDOWS_SECURITY_SETTING_KEY, value: JSON.stringify({ version, ...config }) }],
          { onConflict: 'key' }
        );
      if (error) throw error;

      invalidateAppSettings();
      const who = authResult?.user?.admin_username || authResult?.user?.id || 'unknown';
      console.info(`[security-checks] saved by=${who} version=${version} report_only=${config.report_only} reports_enabled=${config.reports_enabled}`);
      return res.status(200).json({ success: true, message: 'تم حفظ إعدادات الفحوصات', version, config });
    } catch (err) {
      console.error('Save windows security config error:', err);
      return res.status(500).json({ error: 'فشل حفظ إعدادات فحوصات الأمان' });
    }
  }

  // ── DELETE (إعادة للافتراضي) ─────────────────────────
  if (req.method === 'DELETE') {
    try {
      const { error } = await supabase
        .from('app_settings')
        .delete()
        .eq('key', WINDOWS_SECURITY_SETTING_KEY);
      if (error) throw error;

      invalidateAppSettings();
      const who = authResult?.user?.admin_username || authResult?.user?.id || 'unknown';
      console.info(`[security-checks] reset to defaults by=${who}`);
      return res.status(200).json({
        success: true,
        message: 'تمت إعادة الفحوصات للوضع الافتراضي (كلها مفعّلة)',
        config: DEFAULT_WINDOWS_SECURITY_CONFIG,
      });
    } catch (err) {
      console.error('Reset windows security config error:', err);
      return res.status(500).json({ error: 'فشل إعادة الفحوصات للافتراضي' });
    }
  }

  return res.status(405).json({ error: 'Method not allowed' });
}
