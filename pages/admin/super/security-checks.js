import { useState, useEffect, useMemo, useCallback } from 'react';
import Head from 'next/head';
import SuperLayout from '../../../components/SuperLayout';
import {
  WINDOWS_SECURITY_CHECKS,
  WINDOWS_SECURITY_FIXED,
  SECURITY_GROUPS,
  SIGNAL_CATEGORIES,
  DEFAULT_WINDOWS_SECURITY_CONFIG,
} from '../../../lib/content/windowsSecurityConfigHelper';

// ⚠️ كل الـ classes هنا بادئة بـ sc- عمداً (نفس سبب ac- في صفحة ألوان التطبيق): في
// styles/globals.css قواعد عامة كانت بتكسر التخطيط. ولا نستخدم أي عنصر افتراضي
// من المتصفح (checkbox / confirm / أزرار غير منسّقة).
// ده يشمل الـ modifiers كمان: class اسمه overlay لوحده بياخد position:absolute من
// globals.css وبيغطي الصفحة، فنكتبه sc-err--overlay.

// ─── Icons ──────────────────────────────────────────────
const ShieldIcon = () => (<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"></path><polyline points="9 12 11 14 15 10"></polyline></svg>);
const SearchIcon = () => (<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><circle cx="11" cy="11" r="8"></circle><line x1="21" y1="21" x2="16.65" y2="16.65"></line></svg>);
const ResetIcon = () => (<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><polyline points="1 4 1 10 7 10"></polyline><path d="M3.51 15a9 9 0 1 0 2.13-9.36L1 10"></path></svg>);
const SaveIcon = () => (<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z"></path><polyline points="17 21 17 13 7 13 7 21"></polyline><polyline points="7 3 7 8 15 8"></polyline></svg>);
const UndoIcon = () => (<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><polyline points="9 14 4 9 9 4"></polyline><path d="M20 20v-7a4 4 0 0 0-4-4H4"></path></svg>);
const ChevronIcon = ({ open }) => (<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" style={{ transform: open ? 'rotate(180deg)' : 'none', transition: 'transform .2s' }}><polyline points="6 9 12 15 18 9"></polyline></svg>);

// ─── مفتاح تشغيل/إيقاف مخصّص (بدل checkbox المتصفح) ─────
function Switch({ on, onChange, label, hint, disabled }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      disabled={disabled}
      className={`sc-switch ${on ? 'on' : ''}`}
      onClick={() => onChange(!on)}
    >
      <span className="sc-track"><span className="sc-knob" /></span>
      <span className="sc-switch-text">
        <b>{label}</b>
        {hint && <i>{hint}</i>}
      </span>
    </button>
  );
}

// ─── حالة الفحص الفعلية (تركيبة مفعّل × تقارير) ─────────
function modeOf(check, c, globals) {
  const reportable = check.can_report;
  const reports = reportable && c.report && globals.reports_enabled;
  if (!c.enabled && (!reports || check.no_monitor)) return { label: 'متوقف', tone: 'off' };
  if (globals.report_only && c.enabled) {
    return { label: reports ? 'مراقبة فقط (الوضع الشامل)' : 'متوقف عمليًا (الوضع الشامل)', tone: reports ? 'watch' : 'off' };
  }
  if (!c.enabled) return { label: 'مراقبة فقط', tone: 'watch' };
  if (!reportable) return { label: 'يعمل', tone: 'on' };
  return { label: reports ? 'حجب + تقارير' : 'حجب بدون تقارير', tone: 'on' };
}

// ─── لاصق ولا لا (الحجب بيفضل لحد إعادة تشغيل التطبيق؟) ───
function stickyInfo(c) {
  const kind = c.error?.kind;
  if (kind === 'overlay') {
    if (c.sticky === true) return { tone: 'yes', label: 'لاصق', tip: 'الحجب بيفضل لحد ما الطالب يقفل التطبيق ويفتحه تاني. زر «إعادة المحاولة» مبيفكّوش، إلا لو قفلت الفحص من هنا.' };
    if (c.sticky === 'partial') return { tone: 'part', label: 'لاصق جزئيًا', tip: 'الكود الأساسي مش لاصق (بيتشال لما الإشارة تختفي)، لكن الكود التاني في الأسفل لاصق.' };
    return { tone: 'no', label: 'مش لاصق', tip: 'الحجب بيتشال لوحده (أو بزر «إعادة المحاولة») لما السبب يزول.' };
  }
  if (kind === 'player') return { tone: 'no', label: 'مش لاصق', tip: 'خطأ في المشغّل فقط، وزر «إعادة المحاولة» بيعيد الفحص.' };
  return null;
}

// ─── صندوق "اللي بيظهر للمستخدم" ────────────────────────
function UserError({ check }) {
  const e = check.error;
  if (e.kind === 'none') {
    return (
      <div className="sc-err sc-err--none">
        <div className="sc-err-head"><span className="sc-err-label">اللي بيظهر للمستخدم</span></div>
        <div className="sc-err-msg">{e.message}</div>
      </div>
    );
  }
  return (
    <div className={`sc-err sc-err--${e.kind}`}>
      <div className="sc-err-head">
        <span className="sc-err-label">اللي بيظهر للمستخدم</span>
        {e.code && <span className="sc-code" dir="ltr">{e.code}</span>}
      </div>
      {e.title && <div className="sc-err-title">{e.title}</div>}
      <div className="sc-err-msg" style={{ whiteSpace: 'pre-line' }}>{e.message}</div>
      {e.en && <div className="sc-err-en" dir="ltr">{e.en}</div>}
      {e.code && e.kind === 'overlay' && <div className="sc-err-sub" dir="ltr">Error code: {e.code}</div>}
      {e.when && <div className="sc-err-when">متى: {e.when}</div>}
      {e.note && <div className="sc-err-when">{e.note}</div>}
      {Array.isArray(check.alt_errors) && check.alt_errors.map((a) => (
        <div key={a.code} className="sc-err-alt">
          <div className="sc-err-head">
            <span className="sc-err-label">كود تاني لنفس الفحص</span>
            <span className="sc-code" dir="ltr">{a.code}</span>
            <span className={`sc-sticky ${a.sticky ? 'yes' : 'no'}`}>{a.sticky ? 'لاصق' : 'مش لاصق'}</span>
          </div>
          {a.label && <div className="sc-err-title">{a.label}</div>}
          {a.when && <div className="sc-err-when">متى: {a.when}</div>}
        </div>
      ))}
    </div>
  );
}

// ─── نافذة تأكيد مخصّصة (بدل window.confirm) ────────────
function ConfirmModal({ open, title, message, confirmLabel, busy, onConfirm, onCancel }) {
  useEffect(() => {
    if (!open) return undefined;
    const onKey = (e) => { if (e.key === 'Escape') onCancel(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onCancel]);

  if (!open) return null;
  return (
    <div className="sc-overlay" onClick={onCancel}>
      <div className="sc-modal" role="dialog" aria-modal="true" onClick={(e) => e.stopPropagation()}>
        <div className="sc-modal-title">{title}</div>
        <div className="sc-modal-msg">{message}</div>
        <div className="sc-modal-actions">
          <button type="button" className="sc-btn sc-btn-danger-solid" onClick={onConfirm} disabled={busy}>{busy ? 'جاري التنفيذ...' : confirmLabel}</button>
          <button type="button" className="sc-btn sc-btn-ghost" onClick={onCancel} disabled={busy}>إلغاء</button>
        </div>
      </div>
    </div>
  );
}

const cloneCfg = (c) => JSON.parse(JSON.stringify(c));

// اسم فئة الإشارة (تجميع الإشارات E1E8) واسم الفحص بالـ id
const catLabel = (id) => SIGNAL_CATEGORIES.find((c) => c.id === id)?.label || id;
const checkTitle = (id) => WINDOWS_SECURITY_CHECKS.find((c) => c.id === id)?.title || id;

// ─── الصفحة ─────────────────────────────────────────────
export default function SuperSecurityChecks() {
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [cfg, setCfg] = useState(cloneCfg(DEFAULT_WINDOWS_SECURITY_CONFIG));
  const [saved, setSaved] = useState(cloneCfg(DEFAULT_WINDOWS_SECURITY_CONFIG));
  const [isCustom, setIsCustom] = useState(false);
  const [query, setQuery] = useState('');
  const [openIds, setOpenIds] = useState(() => new Set());
  const [confirmReset, setConfirmReset] = useState(false);
  const [toast, setToast] = useState({ show: false, message: '', type: 'success' });

  const showToast = useCallback((message, type = 'success') => {
    setToast({ show: true, message, type });
    setTimeout(() => setToast(t => ({ ...t, show: false })), 3500);
  }, []);

  const applyServer = useCallback((serverCfg) => {
    // أي id مش موجود في الرد = الافتراضي (عشان فحص جديد يتضاف في التطبيق قبل ما الصفحة تتحدّث).
    const base = cloneCfg(DEFAULT_WINDOWS_SECURITY_CONFIG);
    const merged = {
      report_only: serverCfg?.report_only === true,
      reports_enabled: serverCfg?.reports_enabled !== false,
      checks: { ...base.checks },
    };
    for (const c of WINDOWS_SECURITY_CHECKS) {
      const s = serverCfg?.checks?.[c.id];
      if (s) merged.checks[c.id] = { enabled: s.enabled === true, report: s.report === true };
    }
    return merged;
  }, []);

  useEffect(() => {
    (async () => {
      try {
        const res = await fetch('/api/dashboard/super/security-checks');
        if (!res.ok) throw new Error('fetch failed');
        const data = await res.json();
        const merged = applyServer(data.config);
        setCfg(merged);
        setSaved(cloneCfg(merged));
        setIsCustom(!!data.is_custom);
      } catch (e) {
        showToast('فشل جلب إعدادات الفحوصات', 'error');
      } finally {
        setLoading(false);
      }
    })();
  }, [applyServer, showToast]);

  const changedIds = useMemo(() => {
    const out = [];
    for (const c of WINDOWS_SECURITY_CHECKS) {
      const a = cfg.checks[c.id], b = saved.checks[c.id];
      if (a.enabled !== b.enabled || a.report !== b.report) out.push(c.id);
    }
    return out;
  }, [cfg, saved]);
  const globalsChanged = cfg.report_only !== saved.report_only || cfg.reports_enabled !== saved.reports_enabled;
  const dirty = changedIds.length > 0 || globalsChanged;
  const dirtyCount = changedIds.length + (cfg.report_only !== saved.report_only ? 1 : 0) + (cfg.reports_enabled !== saved.reports_enabled ? 1 : 0);

  const setCheck = useCallback((id, patch) => {
    setCfg(prev => ({ ...prev, checks: { ...prev.checks, [id]: { ...prev.checks[id], ...patch } } }));
  }, []);
  const setGlobal = useCallback((patch) => setCfg(prev => ({ ...prev, ...patch })), []);

  const toggleOpen = (id) => setOpenIds(prev => {
    const n = new Set(prev);
    if (n.has(id)) n.delete(id); else n.add(id);
    return n;
  });

  const q = query.trim().toLowerCase();
  const matches = useCallback((c) => {
    if (!q) return true;
    const hay = [
      c.id, c.title, c.simple || '', c.what, c.detects || '', c.event || '',
      ...(c.extra_events || []),
      c.error?.code || '', c.error?.message || '',
      ...(c.alt_errors || []).flatMap((a) => [a.code || '', a.label || '']),
    ].join(' ').toLowerCase();
    return hay.includes(q.replace(/^0x/, '')) || hay.includes(q);
  }, [q]);

  const visibleCount = WINDOWS_SECURITY_CHECKS.filter(matches).length;

  const handleSave = async () => {
    setSaving(true);
    try {
      const res = await fetch('/api/dashboard/super/security-checks', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(cfg),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'فشل الحفظ');
      const merged = applyServer(data.config);
      setCfg(merged);
      setSaved(cloneCfg(merged));
      setIsCustom(true);
      showToast('تم الحفظ. التطبيق هيطبّقها عند الفتح القادم، وكل 15 دقيقة، وعند «إعادة المحاولة» في شاشة الحظر');
    } catch (e) {
      showToast(e.message || 'فشل الحفظ', 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleResetAll = async () => {
    setSaving(true);
    try {
      const res = await fetch('/api/dashboard/super/security-checks', { method: 'DELETE' });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'فشلت إعادة الضبط');
      const merged = applyServer(DEFAULT_WINDOWS_SECURITY_CONFIG);
      setCfg(merged);
      setSaved(cloneCfg(merged));
      setIsCustom(false);
      setConfirmReset(false);
      showToast('تمت إعادة كل الفحوصات للوضع الافتراضي');
    } catch (e) {
      showToast(e.message || 'فشلت إعادة الضبط', 'error');
    } finally {
      setSaving(false);
    }
  };

  const globals = { report_only: cfg.report_only, reports_enabled: cfg.reports_enabled };

  return (
    <SuperLayout title="فحوصات أمان Windows">
      <Head><title>فحوصات أمان Windows | الإدارة العليا</title></Head>

      <div className={`sc-toast ${toast.show ? 'show' : ''} ${toast.type}`}>{toast.message}</div>

      <div className="sc-page">
        {/* ── الرأس ── */}
        <div className="sc-header">
          <div className="sc-header-icon"><ShieldIcon /></div>
          <div className="sc-header-text">
            <h1>فحوصات أمان تطبيق Windows</h1>
            <p>شغّل أو اقفل أي فحص من غير تحديث للتطبيق، وتحكّم هل يبعت تقارير ولا لأ. جنب كل فحص مكتوب الخطأ اللي بيظهر للمستخدم، عشان لو طالب بلّغك بالكود تعرف الفحص فورًا.</p>
          </div>
          <div className="sc-pills">
            <span className={`sc-pill ${isCustom ? 'custom' : ''}`}>{isCustom ? 'مخصصة' : 'الافتراضية'}</span>
            {dirty && <span className="sc-pill unsaved">{dirtyCount} تعديل غير محفوظ</span>}
          </div>
        </div>

        {loading ? (
          <div className="sc-loading"><div className="sc-spinner" /></div>
        ) : (
          <>
            {/* ── مفاتيح عامة ── */}
            <section className="sc-card">
              <div className="sc-card-title">مفاتيح عامة (بتأثر على كل الفحوصات)</div>
              <div className="sc-globals">
                <div className="sc-global">
                  <Switch
                    on={cfg.report_only}
                    onChange={(v) => setGlobal({ report_only: v })}
                    label="وضع المراقبة الشامل (بدون أي حجب)"
                    hint="كل الفحوصات بتشتغل وتبلّغ بس، ومفيش طالب بيتحجب. استخدمه كمفتاح طوارئ لو ظهر حجب غلط على ناس كتير."
                  />
                  {cfg.report_only && <div className="sc-banner warn">الوضع الشامل شغّال: ولا فحص هيحجب حاليًا مهما كانت إعداداته تحت.</div>}
                </div>
                <div className="sc-global">
                  <Switch
                    on={cfg.reports_enabled}
                    onChange={(v) => setGlobal({ reports_enabled: v })}
                    label="إرسال تقارير الأمان للسيرفر"
                    hint="قفلها = لا تقرير من أي فحص مهما كان مفتاح التقارير بتاعه."
                  />
                  {!cfg.reports_enabled && <div className="sc-banner warn">كل التقارير متوقفة: مفيش أي بلاغ أمان هيوصل لوج السيرفر.</div>}
                </div>
              </div>
            </section>

            {/* ── شرح التركيبات ── */}
            <section className="sc-card sc-legend">
              <div className="sc-card-title">إزاي المفتاحين بيشتغلوا</div>
              <div className="sc-legend-grid">
                <div><span className="sc-mode on">حجب + تقارير</span><p>مفعّل ✓ تقارير ✓ — الفحص بيحجب ويبلّغ.</p></div>
                <div><span className="sc-mode on">حجب بدون تقارير</span><p>مفعّل ✓ تقارير ✗ — بيحجب ومبيبعتش حاجة.</p></div>
                <div><span className="sc-mode watch">مراقبة فقط</span><p>مفعّل ✗ تقارير ✓ — الفحص شغّال وبيبلّغ، لكن مفيش حجب. مناسب لأي فحص جديد أو مشكوك فيه.</p></div>
                <div><span className="sc-mode off">متوقف</span><p>مفعّل ✗ تقارير ✗ — الفحص مبيتنفّذش أصلًا.</p></div>
              </div>
            </section>

            {/* ── تجميع الإشارات (E1E8) ── */}
            {!q && (
              <section className="sc-card">
                <div className="sc-card-title">تجميع الإشارات (كود E1E8)</div>
                <p className="sc-cat-intro">
                  الفحوصات البنيوية وبعض الفحوصات التانية مبتحجبش لوحدها. كل إشارة بتتحسب في فئة مستقلة، ولو فئتين مختلفتين أو أكتر اتلقطوا في نفس الفحص، التطبيق بيحجب حجب قوي لاصق بالكود E1E8.
                  الإشارة بتدخل فئتها بس لو الفحص التابعة له «مفعّل»، وعشان الحجب يتنفّذ لازم كمان يكون فحص «خيط غريب في ذاكرة التطبيق + تجميع الإشارات» مفعّل. فئة واحدة لوحدها بتتبلّغ بس.
                </p>
                <div className="sc-cat-grid">
                  {SIGNAL_CATEGORIES.map((cat) => (
                    <div key={cat.id} className="sc-cat-box">
                      <b>{cat.label}</b>
                      <p>{cat.signals}</p>
                      <span>{cat.checks.map(checkTitle).join(' • ')}</span>
                    </div>
                  ))}
                </div>
              </section>
            )}

            {/* ── بحث ── */}
            <div className="sc-search">
              <SearchIcon />
              <input
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="ابحث بكود الخطأ اللي الطالب قالّك عليه (مثال: E1A3) أو باسم الفحص"
                dir="auto"
              />
              {query && <button type="button" className="sc-search-clear" onClick={() => setQuery('')}>مسح</button>}
            </div>
            {q && <div className="sc-result-count">{visibleCount ? `${visibleCount} فحص مطابق` : 'مفيش فحص مطابق'}</div>}

            {/* ── الفحوصات حسب المجموعة ── */}
            {SECURITY_GROUPS.map((g) => {
              const items = WINDOWS_SECURITY_CHECKS.filter(c => c.group === g.id && matches(c));
              if (!items.length) return null;
              return (
                <section key={g.id} className="sc-group">
                  <div className="sc-group-head">
                    <h2>{g.label}</h2>
                    <p>{g.hint}</p>
                  </div>
                  {items.map((c) => {
                    const cur = cfg.checks[c.id];
                    const mode = modeOf(c, cur, globals);
                    const open = openIds.has(c.id);
                    const modified = changedIds.includes(c.id);
                    return (
                      <article key={c.id} className={`sc-row ${modified ? 'modified' : ''}`}>
                        <div className="sc-row-main">
                          <div className="sc-row-head">
                            <h3>{c.title}</h3>
                            <span className={`sc-mode ${mode.tone}`}>{mode.label}</span>
                            {(() => { const st = stickyInfo(c); return st ? <span className={`sc-sticky ${st.tone}`} title={st.tip}>{st.label}</span> : null; })()}
                            {c.category && <span className="sc-cat" title="الفئة اللي إشارة الفحص ده بتتحسب فيها في «تجميع الإشارات» (فئتين مختلفتين أو أكتر في نفس الفحص = حجب E1E8)">فئة الإشارة: {catLabel(c.category)}</span>}
                            {c.aggregate_only && <span className="sc-cat agg" title="الفحص ده لوحده بيتسجّل ويتبلّغ بس، ومبيحجبش غير لما يتجمع مع فئة مستقلة تانية">بيحجب بالتجميع فقط</span>}
                            {modified && <span className="sc-mod-dot" title="تعديل غير محفوظ" />}
                          </div>

                          {c.simple && <p className="sc-simple">{c.simple}</p>}

                          <UserError check={c} />

                          {c.warn && <div className="sc-banner warn">{c.warn}</div>}

                          <button type="button" className="sc-more" onClick={() => toggleOpen(c.id)} aria-expanded={open}>
                            <span>شرح الفحص</span>
                            <ChevronIcon open={open} />
                          </button>
                          {open && (
                            <div className="sc-details">
                              <p><b>بيعمل إيه:</b> {c.what}</p>
                              <p><b>بيكشف:</b> {c.detects}</p>
                              {c.note && <p><b>ملحوظة:</b> {c.note}</p>}
                              <p className="sc-meta" dir="ltr">
                                id: {c.id}
                                {c.event
                                  ? `  |  server log: ${[c.event, ...(c.extra_events || [])].map((ev) => `security_event:${ev}`).join(' , ')}`
                                  : '  |  no server report'}
                                {c.sticky ? '  |  sticky until restart' : ''}
                              </p>
                            </div>
                          )}
                        </div>

                        <div className="sc-row-ctl">
                          <Switch
                            on={cur.enabled}
                            onChange={(v) => setCheck(c.id, { enabled: v })}
                            label="مفعّل (يحجب)"
                          />
                          <Switch
                            on={cur.report}
                            onChange={(v) => setCheck(c.id, { report: v })}
                            label="يبعت تقارير"
                            hint={c.can_report ? undefined : 'الفحص ده مبيبعتش تقارير'}
                            disabled={!c.can_report}
                          />
                        </div>
                      </article>
                    );
                  })}
                </section>
              );
            })}

            {/* ── فحوصات ثابتة (عرض فقط) ── */}
            {!q && (
              <section className="sc-group">
                <div className="sc-group-head">
                  <h2>فحوصات قبل الاتصال بالسيرفر (عرض فقط)</h2>
                  <p>بتشتغل قبل ما التطبيق يسأل السيرفر، فمينفعش تتحكم فيها من هنا. التغيير فيها بيحتاج بناء نسخة جديدة.</p>
                </div>
                {WINDOWS_SECURITY_FIXED.map((f) => (
                  <article key={f.id} className="sc-row fixed">
                    <div className="sc-row-main">
                      <div className="sc-row-head">
                        <h3>{f.title}</h3>
                        <span className="sc-mode fixed">ثابت</span>
                      </div>
                      {f.simple && <p className="sc-simple">{f.simple}</p>}
                      <UserError check={f} />
                      <div className="sc-details always">
                        <p><b>بيعمل إيه:</b> {f.what}</p>
                        <p><b>التحكم:</b> {f.control}</p>
                        {f.event && <p className="sc-meta" dir="ltr">server log: security_event:{f.event}</p>}
                      </div>
                    </div>
                  </article>
                ))}
              </section>
            )}

            {/* ── شريط الإجراءات ── */}
            <div className="sc-actions">
              <button type="button" className="sc-btn sc-btn-primary" onClick={handleSave} disabled={saving || !dirty}>
                <SaveIcon /> {saving ? 'جاري الحفظ...' : 'حفظ الإعدادات'}
              </button>
              <button type="button" className="sc-btn sc-btn-ghost" onClick={() => setCfg(cloneCfg(saved))} disabled={saving || !dirty}>
                <UndoIcon /> تراجع عن التعديلات
              </button>
              <button type="button" className="sc-btn sc-btn-danger" onClick={() => setConfirmReset(true)} disabled={saving || (!isCustom && !dirty)}>
                <ResetIcon /> إعادة الكل للافتراضي
              </button>
            </div>

            <p className="sc-note">
              التطبيق بيسأل السيرفر عن الإعدادات في كل فتحة، وكل 15 دقيقة أثناء التشغيل، وعند الضغط على «إعادة المحاولة» في شاشة الحظر.
              لو السيرفر مردّش، التطبيق بيستخدم الافتراضي المدمج فيه (كل الفحوصات مفعّلة وتقاريرها شغّالة، ما عدا «منع التشغيل لو الجهاز رفض الوضع الحصري» فهو مقفول افتراضيًا، و«إدخال ماوس محقون» فهو «مراقبة فقط» افتراضيًا).
              لو فحص اتقفل وفيه طالب كان محجوب بحجب «لاصق»، بيتفك عنه عند أول تحديث للإعدادات من غير ما يقفل التطبيق (الاستثناء: الكود E1C1 لو سببه «نبض المراقب البنيوي»، بيتفك بقفل «تعطيل الفحوصات نفسها»). الفحوصات البنيوية الجديدة مفعّلة افتراضيًا بتقاريرها، وقياسها الأساسي اتعمل على جهاز واحد، فراجع التقارير (structural_memory / export_hooks / handle_holders / would_block) على أجهزة فيها مضاد فيروسات قبل ما تعتمد عليها.
              تقارير الأمان بتظهر في لوج السيرفر باسم security_event:&lt;الاسم&gt;.
            </p>
          </>
        )}
      </div>

      <ConfirmModal
        open={confirmReset}
        title="إعادة الفحوصات للوضع الافتراضي؟"
        message="هيتم حذف كل التخصيصات المحفوظة، وكل الفحوصات هترجع للافتراضي: مفعّلة بتقاريرها، ما عدا «منع التشغيل عند رفض الوضع الحصري» (مقفول) و«إدخال ماوس محقون» (مراقبة فقط)، عند الفتح القادم للتطبيق."
        confirmLabel="نعم، أعد الضبط"
        busy={saving}
        onConfirm={handleResetAll}
        onCancel={() => { if (!saving) setConfirmReset(false); }}
      />

      <style jsx global>{`
        .sc-page { width: 100%; max-width: 1000px; margin: 0 auto; padding-bottom: 40px; }

        /* header */
        .sc-header { display: flex; align-items: center; gap: 14px; flex-wrap: wrap; margin-bottom: 22px; }
        .sc-header-icon { width: 46px; height: 46px; flex-shrink: 0; border-radius: 12px; display: flex; align-items: center; justify-content: center; background: var(--gold-dim); color: var(--gold); border: 1px solid var(--border-accent); }
        .sc-header-text { flex: 1 1 260px; min-width: 0; }
        .sc-header-text h1 { margin: 0 0 4px; font-size: 1.5rem; font-weight: 800; color: var(--text-primary); }
        .sc-header-text p { margin: 0; font-size: 0.9rem; color: var(--text-secondary); line-height: 1.7; }
        .sc-pills { display: flex; gap: 8px; flex-wrap: wrap; }
        .sc-pill { padding: 4px 12px; border-radius: 999px; font-size: 0.78rem; font-weight: 700; border: 1px solid var(--border); color: var(--text-muted); background: var(--bg-elevated); }
        .sc-pill.custom { color: var(--gold); border-color: var(--border-accent); background: var(--gold-dim); }
        .sc-pill.unsaved { color: #f59e0b; border-color: rgba(245,158,11,0.4); background: rgba(245,158,11,0.1); }

        /* cards */
        .sc-card { background: var(--bg-surface); border: 1px solid var(--border); border-radius: 18px; padding: 20px; box-shadow: var(--shadow); min-width: 0; margin-bottom: 18px; }
        .sc-card-title { margin-bottom: 14px; font-size: 0.95rem; font-weight: 700; color: var(--gold); }
        .sc-globals { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 18px; }
        .sc-global { min-width: 0; }
        @media (max-width: 760px) { .sc-globals { grid-template-columns: minmax(0, 1fr); } }

        .sc-legend-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 14px 18px; }
        .sc-legend-grid p { margin: 6px 0 0; font-size: 0.82rem; line-height: 1.7; color: var(--text-secondary); }
        @media (max-width: 760px) { .sc-legend-grid { grid-template-columns: minmax(0, 1fr); } }

        /* switch */
        .sc-switch { display: flex; align-items: flex-start; gap: 12px; width: 100%; padding: 6px 0; border: 0; background: transparent; color: var(--text-primary); font-family: inherit; text-align: start; cursor: pointer; -webkit-appearance: none; appearance: none; outline: none; }
        .sc-switch:disabled { opacity: 0.45; cursor: not-allowed; }
        .sc-switch:focus-visible .sc-track { box-shadow: 0 0 0 3px var(--gold-dim); }
        .sc-track { position: relative; flex-shrink: 0; width: 46px; height: 26px; margin-top: 1px; border-radius: 13px; background: var(--bg-base); border: 1px solid var(--border); transition: background-color .2s, border-color .2s, box-shadow .2s; }
        .sc-knob { position: absolute; top: 2px; inset-inline-start: 2px; width: 20px; height: 20px; border-radius: 50%; background: #9ca3af; box-shadow: 0 1px 4px rgba(0,0,0,0.4); transition: inset-inline-start .2s cubic-bezier(.4,0,.2,1), background-color .2s; }
        .sc-switch.on .sc-track { background: var(--gold); border-color: var(--gold); }
        .sc-switch.on .sc-knob { inset-inline-start: 22px; background: #fff; }
        .sc-switch-text { display: flex; flex-direction: column; gap: 3px; min-width: 0; }
        .sc-switch-text b { font-size: 0.9rem; font-weight: 700; line-height: 1.5; }
        .sc-switch-text i { font-style: normal; font-size: 0.78rem; line-height: 1.7; color: var(--text-muted); }

        /* banners */
        .sc-banner { margin-top: 8px; padding: 8px 12px; border-radius: 10px; font-size: 0.8rem; line-height: 1.8; }
        .sc-banner.warn { color: #f59e0b; background: rgba(245,158,11,0.08); border: 1px solid rgba(245,158,11,0.3); }

        /* modes */
        .sc-mode { display: inline-block; padding: 3px 11px; border-radius: 999px; font-size: 0.74rem; font-weight: 800; border: 1px solid var(--border); white-space: nowrap; }
        .sc-mode.on { color: #22c55e; background: rgba(34,197,94,0.1); border-color: rgba(34,197,94,0.35); }
        .sc-mode.watch { color: #f59e0b; background: rgba(245,158,11,0.1); border-color: rgba(245,158,11,0.4); }
        .sc-mode.off { color: var(--text-muted); background: var(--bg-elevated); }
        .sc-sticky { display: inline-block; padding: 3px 11px; border-radius: 999px; font-size: 0.74rem; font-weight: 800; border: 1px solid var(--border); white-space: nowrap; cursor: help; }
        .sc-sticky.yes { color: #ef4444; background: rgba(239,68,68,0.1); border-color: rgba(239,68,68,0.4); }
        .sc-sticky.part { color: #f59e0b; background: rgba(245,158,11,0.1); border-color: rgba(245,158,11,0.4); }
        .sc-sticky.no { color: var(--text-secondary); background: var(--bg-elevated); }
        .sc-cat { display: inline-block; padding: 3px 11px; border-radius: 999px; font-size: 0.74rem; font-weight: 700; border: 1px solid var(--border); color: var(--text-secondary); background: var(--bg-elevated); white-space: nowrap; cursor: help; }
        .sc-cat.agg { color: #38bdf8; background: rgba(56,189,248,0.1); border-color: rgba(56,189,248,0.4); }
        .sc-cat-intro { margin: 0 0 14px; font-size: 0.85rem; line-height: 1.9; color: var(--text-secondary); }
        .sc-cat-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px; }
        .sc-cat-box { min-width: 0; padding: 12px 14px; border-radius: 12px; background: var(--bg-elevated); border: 1px solid var(--border); }
        .sc-cat-box b { display: block; margin-bottom: 4px; font-size: 0.9rem; color: var(--text-primary); }
        .sc-cat-box p { margin: 0 0 8px; font-size: 0.8rem; line-height: 1.8; color: var(--text-secondary); }
        .sc-cat-box span { display: block; font-size: 0.74rem; line-height: 1.7; color: var(--text-muted); }
        @media (max-width: 760px) { .sc-cat-grid { grid-template-columns: minmax(0, 1fr); } }
        .sc-mode.fixed { color: var(--text-secondary); background: var(--bg-elevated); }

        /* search */
        .sc-search { display: flex; align-items: center; gap: 10px; padding: 0 14px; margin-bottom: 10px; border-radius: 14px; background: var(--bg-surface); border: 1px solid var(--border); color: var(--text-muted); }
        .sc-search:focus-within { border-color: var(--gold); box-shadow: 0 0 0 3px var(--gold-dim); }
        .sc-search input { flex: 1; min-width: 0; padding: 13px 0; border: 0; outline: none; background: transparent; color: var(--text-primary); font-family: inherit; font-size: 0.92rem; -webkit-appearance: none; appearance: none; }
        .sc-search-clear { border: 0; background: transparent; color: var(--gold); font-family: inherit; font-size: 0.82rem; font-weight: 700; cursor: pointer; }
        .sc-result-count { margin: 0 2px 14px; font-size: 0.8rem; color: var(--text-muted); }

        /* groups + rows */
        .sc-group { margin: 26px 0 0; }
        .sc-group-head { margin-bottom: 12px; }
        .sc-group-head h2 { margin: 0 0 3px; font-size: 1.1rem; font-weight: 800; color: var(--text-primary); }
        .sc-group-head p { margin: 0; font-size: 0.82rem; color: var(--text-muted); line-height: 1.7; }
        .sc-row { display: grid; grid-template-columns: minmax(0, 1fr) 230px; gap: 18px; align-items: start; margin-bottom: 12px; padding: 18px; border-radius: 18px; background: var(--bg-surface); border: 1px solid var(--border); box-shadow: var(--shadow); transition: border-color .2s; }
        .sc-row.modified { border-color: rgba(245,158,11,0.55); }
        .sc-row.fixed { grid-template-columns: minmax(0, 1fr); }
        .sc-row-main { min-width: 0; }
        .sc-row-head { display: flex; align-items: center; flex-wrap: wrap; gap: 10px; margin-bottom: 12px; }
        .sc-row-head h3 { margin: 0; font-size: 1rem; font-weight: 800; color: var(--text-primary); }
        .sc-mod-dot { width: 8px; height: 8px; border-radius: 50%; background: #f59e0b; }
        .sc-row-ctl { padding: 12px 14px; border-radius: 14px; background: var(--bg-elevated); border: 1px solid var(--border); }
        @media (max-width: 760px) { .sc-row { grid-template-columns: minmax(0, 1fr); } }

        /* plain-language one-liner under each title */
        .sc-simple { margin: 0 0 12px; font-size: 0.9rem; line-height: 1.9; color: var(--text-secondary); }

        /* user error box */
        .sc-err { padding: 12px 14px; border-radius: 14px; background: var(--bg-base); border: 1px solid var(--border); border-inline-start: 4px solid var(--gold); }
        .sc-err--none { border-inline-start-color: var(--border); }
        .sc-err-head { display: flex; align-items: center; justify-content: space-between; gap: 10px; margin-bottom: 8px; }
        .sc-err-label { font-size: 0.74rem; font-weight: 800; color: var(--gold); }
        .sc-err--none .sc-err-label { color: var(--text-muted); }
        .sc-code { padding: 3px 12px; border-radius: 8px; font-family: monospace; font-size: 0.95rem; font-weight: 800; letter-spacing: 1px; color: #111; background: var(--gold); }
        .sc-err-title { font-size: 0.9rem; font-weight: 800; color: var(--text-primary); margin-bottom: 3px; }
        .sc-err-msg { font-size: 0.86rem; line-height: 1.8; color: var(--text-primary); }
        .sc-err-en { margin-top: 4px; font-size: 0.78rem; line-height: 1.6; color: var(--text-muted); text-align: left; }
        .sc-err-alt { margin-top: 10px; padding-top: 10px; border-top: 1px dashed var(--border); }
        .sc-err-sub { margin-top: 6px; font-size: 0.72rem; font-family: monospace; color: var(--text-muted); text-align: left; }
        .sc-err-when { margin-top: 8px; padding-top: 8px; border-top: 1px dashed var(--border); font-size: 0.78rem; line-height: 1.7; color: var(--text-secondary); }

        /* details */
        .sc-more { display: inline-flex; align-items: center; gap: 6px; margin-top: 12px; padding: 5px 2px; border: 0; background: transparent; color: var(--gold); font-family: inherit; font-size: 0.82rem; font-weight: 700; cursor: pointer; -webkit-appearance: none; appearance: none; outline: none; }
        .sc-more:focus-visible { box-shadow: 0 0 0 3px var(--gold-dim); border-radius: 6px; }
        .sc-details { margin-top: 8px; font-size: 0.84rem; line-height: 1.9; color: var(--text-secondary); }
        .sc-details.always { margin-top: 12px; }
        .sc-details p { margin: 0 0 6px; }
        .sc-details b { color: var(--text-primary); }
        .sc-meta { font-family: monospace; font-size: 0.74rem !important; color: var(--text-muted); word-break: break-all; }

        /* actions */
        .sc-actions { position: sticky; bottom: 12px; z-index: 5; display: flex; flex-wrap: wrap; gap: 10px; margin-top: 26px; padding: 12px; border-radius: 16px; background: var(--bg-surface); border: 1px solid var(--border); box-shadow: 0 -6px 24px rgba(0,0,0,0.25); }
        .sc-btn { display: inline-flex; align-items: center; justify-content: center; gap: 8px; padding: 11px 20px; border-radius: 12px; border: 1px solid transparent; font-family: inherit; font-size: 0.93rem; font-weight: 700; cursor: pointer; transition: opacity .15s, transform .1s, background-color .15s, border-color .15s; -webkit-appearance: none; appearance: none; outline: none; }
        .sc-btn:disabled { opacity: 0.4; cursor: not-allowed; }
        .sc-btn:not(:disabled):active { transform: scale(0.97); }
        .sc-btn:focus-visible { box-shadow: 0 0 0 3px var(--gold-dim); }
        .sc-btn-primary { background: var(--gold); color: #111; }
        .sc-btn-primary:not(:disabled):hover { background: var(--gold-light); }
        .sc-btn-ghost { background: transparent; color: var(--text-primary); border-color: var(--border); }
        .sc-btn-ghost:not(:disabled):hover { border-color: var(--border-accent); }
        .sc-btn-danger { background: transparent; color: #ef4444; border-color: rgba(239,68,68,0.45); margin-inline-start: auto; }
        .sc-btn-danger:not(:disabled):hover { background: rgba(239,68,68,0.1); }
        .sc-btn-danger-solid { background: #dc2626; color: #fff; }
        @media (max-width: 560px) { .sc-actions .sc-btn { flex: 1 1 100%; } .sc-btn-danger { margin-inline-start: 0; } }

        .sc-note { margin: 16px 2px 0; font-size: 0.82rem; line-height: 1.9; color: var(--text-muted); }

        /* modal */
        .sc-overlay { position: fixed; inset: 0; z-index: 10000; display: flex; align-items: center; justify-content: center; padding: 16px; background: rgba(0,0,0,0.6); animation: sc-fade .15s ease; }
        .sc-modal { width: 100%; max-width: 400px; padding: 22px; border-radius: 18px; background: var(--bg-surface); border: 1px solid var(--border); box-shadow: 0 20px 50px rgba(0,0,0,0.5); animation: sc-pop .18s ease; }
        .sc-modal-title { margin-bottom: 8px; font-size: 1.1rem; font-weight: 800; color: var(--text-primary); }
        .sc-modal-msg { margin-bottom: 20px; font-size: 0.9rem; line-height: 1.8; color: var(--text-secondary); }
        .sc-modal-actions { display: flex; flex-direction: column; gap: 8px; }
        @keyframes sc-fade { from { opacity: 0; } to { opacity: 1; } }
        @keyframes sc-pop { from { opacity: 0; transform: translateY(8px) scale(0.98); } to { opacity: 1; transform: none; } }

        /* loading + toast */
        .sc-loading { display: flex; justify-content: center; padding: 80px 0; }
        .sc-spinner { width: 38px; height: 38px; border-radius: 50%; border: 4px solid var(--border); border-top-color: var(--gold); animation: sc-spin .8s linear infinite; }
        @keyframes sc-spin { to { transform: rotate(360deg); } }
        .sc-toast { position: fixed; top: 20px; left: 50%; transform: translate(-50%, -140px); z-index: 10001; max-width: 90vw; padding: 12px 22px; border-radius: 12px; background: #16a34a; color: #fff; font-weight: 700; line-height: 1.7; text-align: center; box-shadow: 0 8px 24px rgba(0,0,0,0.35); transition: transform .3s; }
        .sc-toast.error { background: #dc2626; }
        .sc-toast.show { transform: translate(-50%, 0); }
      `}</style>
    </SuperLayout>
  );
}
