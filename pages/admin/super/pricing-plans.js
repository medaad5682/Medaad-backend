// pages/admin/super/pricing-plans.js
// السوبر أدمن يحدد من هنا: شرائح عدد الكورسات / شرائح عدد الطلاب / اختيارات ساعات الكورس
// والسعر لكل تركيبة، وهي اللي بتظهر للمدرسين في الصفحة العامة /prices.
import { useEffect, useMemo, useState } from 'react';
import SuperLayout from '../../../components/SuperLayout';
import { parseNumber } from '../../../lib/teachers/pricingCalculator';
import {
  courseTierLabel,
  studentTierLabel,
  hoursLabel,
  priceKey,
  PRICING_PLANS_LIMITS,
} from '../../../lib/teachers/pricingPlans';

const TagIcon = () => (<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M20.59 13.41l-7.17 7.17a2 2 0 0 1-2.83 0L2 12V2h10l8.59 8.59a2 2 0 0 1 0 2.82z"></path><line x1="7" y1="7" x2="7.01" y2="7"></line></svg>);

const uid = (prefix) => `${prefix}${Math.random().toString(36).slice(2, 8)}`;

// السيرفر يرجّع أرقاماً؛ الفورم يشتغل بنصوص (عشان الكتابة الحرة في الحقول).
const toForm = (p) => ({
  enabled: p.enabled !== false,
  unitLabel: p.unitLabel || '',
  note: p.note || '',
  courseTiers: p.courseTiers.map((t) => ({ id: t.id, min: String(t.min), max: String(t.max) })),
  studentTiers: p.studentTiers.map((t) => ({ id: t.id, min: String(t.min), max: String(t.max) })),
  hoursOptions: p.hoursOptions.map((h) => ({ id: h.id, hours: String(h.hours) })),
  prices: Object.fromEntries(Object.entries(p.prices || {}).map(([k, v]) => [k, String(v)])),
});

// تسمية شريحة من قيم الفورم (لو القيم لسه غير صالحة نرجّع نص بديل)
function tierText(t, labelFn) {
  const min = parseNumber(t.min);
  const max = parseNumber(t.max);
  if (!Number.isInteger(min) || !Number.isInteger(max) || min < 1 || max < min) return 'شريحة غير مكتملة';
  return labelFn({ min, max });
}
function hoursText(h) {
  const n = parseNumber(h.hours);
  return Number.isNaN(n) || n <= 0 ? 'غير مكتمل' : hoursLabel(n);
}

function TierEditor({ title, hint, tiers, labelFn, onChange, onRemove, onAdd, max }) {
  return (
    <section className="pp-panel">
      <div className="pp-panel-head">
        <div>
          <h3>{title}</h3>
          {hint && <p className="pp-hint">{hint}</p>}
        </div>
        <button type="button" className="pp-btn-add" onClick={onAdd} disabled={tiers.length >= max}>+ إضافة شريحة</button>
      </div>
      <div className="pp-rows">
        {tiers.map((t) => (
          <div key={t.id} className="pp-row">
            <label className="pp-mini">من
              <input className="pp-input" inputMode="numeric" value={t.min} onChange={(e) => onChange(t.id, 'min', e.target.value)} />
            </label>
            <label className="pp-mini">إلى
              <input className="pp-input" inputMode="numeric" value={t.max} onChange={(e) => onChange(t.id, 'max', e.target.value)} />
            </label>
            <span className="pp-preview">{tierText(t, labelFn)}</span>
            <button type="button" className="pp-btn-del" onClick={() => onRemove(t.id)} disabled={tiers.length <= 1} aria-label="حذف الشريحة">حذف</button>
          </div>
        ))}
      </div>
    </section>
  );
}

export default function PricingPlansAdmin() {
  const [plans, setPlans] = useState(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [isSaved, setIsSaved] = useState(true);
  const [errors, setErrors] = useState([]);
  const [activeCourseId, setActiveCourseId] = useState(null);
  const [toast, setToast] = useState({ show: false, message: '', type: '' });
  const [origin, setOrigin] = useState('');

  const showToast = (message, type = 'success') => {
    setToast({ show: true, message, type });
    setTimeout(() => setToast({ show: false, message: '', type: '' }), 3500);
  };

  useEffect(() => {
    setOrigin(window.location.origin);
    (async () => {
      try {
        const res = await fetch('/api/dashboard/super/pricing-plans');
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'failed');
        const form = toForm(data.plans);
        setPlans(form);
        setIsSaved(data.isSaved !== false);
        setActiveCourseId(form.courseTiers[0]?.id || null);
      } catch (e) {
        showToast('فشل جلب باقات الأسعار', 'error');
      } finally {
        setLoading(false);
      }
    })();
  }, []);

  // تحذير لو في تعديلات غير محفوظة
  useEffect(() => {
    if (!dirty) return undefined;
    const h = (e) => { e.preventDefault(); e.returnValue = ''; };
    window.addEventListener('beforeunload', h);
    return () => window.removeEventListener('beforeunload', h);
  }, [dirty]);

  const edit = (updater) => { setDirty(true); setPlans((p) => updater(p)); };
  const setField = (field) => (e) => edit((p) => ({ ...p, [field]: e.target.value }));

  // ── الشرائح ──
  const changeTier = (list) => (id, field, value) =>
    edit((p) => ({ ...p, [list]: p[list].map((t) => (t.id === id ? { ...t, [field]: value } : t)) }));

  const addTier = (list, prefix) => () =>
    edit((p) => {
      const last = p[list][p[list].length - 1];
      const lastMax = last ? parseNumber(last.max) : 0;
      const start = Number.isInteger(lastMax) ? lastMax + 1 : 1;
      return { ...p, [list]: [...p[list], { id: uid(prefix), min: String(start), max: String(start) }] };
    });

  const removeTier = (list, what) => (id) => {
    if (!window.confirm(`حذف ${what} سيحذف كل الأسعار المرتبطة بها. متأكد؟`)) return;
    edit((p) => {
      const next = p[list].filter((t) => t.id !== id);
      const prices = Object.fromEntries(Object.entries(p.prices).filter(([k]) => {
        const [c, s] = k.split(':');
        return list === 'courseTiers' ? c !== id : s !== id;
      }));
      return { ...p, [list]: next, prices };
    });
    if (list === 'courseTiers' && activeCourseId === id) {
      const rest = plans.courseTiers.filter((t) => t.id !== id);
      setActiveCourseId(rest[0]?.id || null);
    }
  };

  // ── الساعات ──
  const changeHours = (id, value) => edit((p) => ({ ...p, hoursOptions: p.hoursOptions.map((h) => (h.id === id ? { ...h, hours: value } : h)) }));
  const addHours = () => edit((p) => ({ ...p, hoursOptions: [...p.hoursOptions, { id: uid('h'), hours: '' }] }));
  const removeHours = (id) => {
    if (!window.confirm('حذف هذا الاختيار سيحذف كل الأسعار المرتبطة به. متأكد؟')) return;
    edit((p) => ({
      ...p,
      hoursOptions: p.hoursOptions.filter((h) => h.id !== id),
      prices: Object.fromEntries(Object.entries(p.prices).filter(([k]) => k.split(':')[2] !== id)),
    }));
  };

  // ── الأسعار ──
  const setPrice = (key, value) => edit((p) => ({ ...p, prices: { ...p.prices, [key]: value } }));

  const activeCourse = plans?.courseTiers.find((t) => t.id === activeCourseId) || plans?.courseTiers[0] || null;

  const missingCount = useMemo(() => {
    if (!plans) return 0;
    let n = 0;
    plans.courseTiers.forEach((c) => plans.studentTiers.forEach((s) => plans.hoursOptions.forEach((h) => {
      const v = plans.prices[priceKey(c.id, s.id, h.id)];
      if (v === undefined || String(v).trim() === '') n += 1;
    })));
    return n;
  }, [plans]);

  const save = async () => {
    setSaving(true);
    setErrors([]);
    try {
      const res = await fetch('/api/dashboard/super/pricing-plans', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ plans }),
      });
      const data = await res.json();
      if (!res.ok) {
        setErrors(Array.isArray(data.errors) ? data.errors : [data.error || 'فشل الحفظ']);
        showToast('لم يتم الحفظ، راجع الأخطاء', 'error');
        return;
      }
      const form = toForm(data.plans);
      setPlans(form);
      setDirty(false);
      setIsSaved(true);
      if (!form.courseTiers.some((t) => t.id === activeCourseId)) setActiveCourseId(form.courseTiers[0]?.id || null);
      showToast('تم حفظ باقات الأسعار ✅');
    } catch (e) {
      showToast('حدث خطأ في الاتصال', 'error');
    } finally {
      setSaving(false);
    }
  };

  const copyLink = async () => {
    try {
      await navigator.clipboard.writeText(`${origin}/prices`);
      showToast('تم نسخ الرابط');
    } catch (_) {
      showToast('تعذر النسخ، انسخ الرابط يدوياً', 'error');
    }
  };

  const L = PRICING_PLANS_LIMITS;

  return (
    <SuperLayout title="باقات الأسعار">
      <div className="pp-container">
        <div className="pp-header">
          <div className="pp-header-icon"><TagIcon /></div>
          <h1>باقات الأسعار (الصفحة العامة)</h1>
          <button type="button" className="pp-btn-save" onClick={save} disabled={saving || loading || !plans}>
            {saving ? 'جاري الحفظ...' : dirty ? '💾 حفظ التعديلات' : '💾 حفظ'}
          </button>
        </div>

        {loading && <div className="pp-panel">جاري التحميل...</div>}

        {plans && (
          <>
            {!isSaved && (
              <div className="pp-banner">هذه الباقات المبدئية لم تُحفظ بعد. راجعها ثم اضغط «حفظ» لتثبيتها.</div>
            )}
            {dirty && <div className="pp-banner warn">لديك تعديلات غير محفوظة.</div>}
            {errors.length > 0 && (
              <div className="pp-banner bad" role="alert">
                <b>يرجى تصحيح الأخطاء التالية:</b>
                <ul>{errors.map((e, i) => <li key={i}>{e}</li>)}</ul>
              </div>
            )}

            {/* ── عام ── */}
            <section className="pp-panel">
              <div className="pp-panel-head"><h3>الإعدادات العامة</h3></div>
              <div className="pp-link-box">
                <span>رابط الصفحة العامة:</span>
                <code>{origin}/prices</code>
                <button type="button" className="pp-btn-ghost" onClick={copyLink}>نسخ</button>
                <a className="pp-btn-ghost" href="/prices" target="_blank" rel="noopener noreferrer">فتح</a>
              </div>
              <label className="pp-check">
                <input type="checkbox" checked={plans.enabled} onChange={(e) => edit((p) => ({ ...p, enabled: e.target.checked }))} />
                <span>إظهار صفحة الأسعار للزوار</span>
              </label>
              <div className="pp-grid">
                <label className="pp-field">
                  <span className="pp-label">وحدة السعر (تظهر جنب الرقم)</span>
                  <input className="pp-input" maxLength={L.maxUnitLabel} value={plans.unitLabel} onChange={setField('unitLabel')} placeholder="جنيه للطالب الواحد" />
                </label>
                <label className="pp-field">
                  <span className="pp-label">ملاحظة تحت السعر (اختياري)</span>
                  <textarea className="pp-input pp-textarea" maxLength={L.maxNote} rows={2} value={plans.note} onChange={setField('note')} placeholder="مثال: الأسعار شاملة الاستضافة" />
                </label>
              </div>
              <p className="pp-hint">زر «تواصل معنا» في الصفحة العامة بياخد رابط الواتساب من «إعدادات المنصة».</p>
            </section>

            <TierEditor
              title="شرائح عدد الكورسات"
              hint="مثال: من 1 إلى 3، ومن 4 إلى 8. الشرائح لا يجوز أن تتداخل."
              tiers={plans.courseTiers}
              labelFn={courseTierLabel}
              onChange={changeTier('courseTiers')}
              onRemove={removeTier('courseTiers', 'الشريحة')}
              onAdd={addTier('courseTiers', 'c')}
              max={L.maxTiers}
            />

            <TierEditor
              title="شرائح عدد الطلاب"
              hint="مثال: من 5 إلى 30، ومن 31 إلى 100."
              tiers={plans.studentTiers}
              labelFn={studentTierLabel}
              onChange={changeTier('studentTiers')}
              onRemove={removeTier('studentTiers', 'الشريحة')}
              onAdd={addTier('studentTiers', 's')}
              max={L.maxTiers}
            />

            <section className="pp-panel">
              <div className="pp-panel-head">
                <div>
                  <h3>اختيارات عدد ساعات الكورس</h3>
                  <p className="pp-hint">القيم اللي هتظهر للمدرس للاختيار منها (مثال: 10 و20 و30 و50).</p>
                </div>
                <button type="button" className="pp-btn-add" onClick={addHours} disabled={plans.hoursOptions.length >= L.maxHoursOptions}>+ إضافة اختيار</button>
              </div>
              <div className="pp-hours">
                {plans.hoursOptions.map((h) => (
                  <div key={h.id} className="pp-hour">
                    <input className="pp-input" inputMode="decimal" value={h.hours} onChange={(e) => changeHours(h.id, e.target.value)} aria-label="عدد الساعات" />
                    <span className="pp-preview">{hoursText(h)}</span>
                    <button type="button" className="pp-btn-del" onClick={() => removeHours(h.id)} disabled={plans.hoursOptions.length <= 1} aria-label="حذف الاختيار">حذف</button>
                  </div>
                ))}
              </div>
            </section>

            {/* ── الأسعار ── */}
            <section className="pp-panel">
              <div className="pp-panel-head">
                <div>
                  <h3>الأسعار</h3>
                  <p className="pp-hint">اختر شريحة الكورسات ثم اكتب السعر في كل خانة. الخانة الفاضية = «الباقة غير متاحة».</p>
                </div>
              </div>

              {missingCount > 0 && <div className="pp-banner warn">عدد الخانات الفارغة: {missingCount}</div>}

              <div className="pp-tabs" role="tablist">
                {plans.courseTiers.map((c) => (
                  <button
                    key={c.id}
                    type="button"
                    role="tab"
                    aria-selected={activeCourse?.id === c.id}
                    className={`pp-tab ${activeCourse?.id === c.id ? 'on' : ''}`}
                    onClick={() => setActiveCourseId(c.id)}
                  >
                    {tierText(c, courseTierLabel)}
                  </button>
                ))}
              </div>

              {activeCourse && (
                <div className="pp-table-scroll">
                  <table className="pp-table">
                    <thead>
                      <tr>
                        <th>عدد الطلاب \ الساعات</th>
                        {plans.hoursOptions.map((h) => <th key={h.id}>{hoursText(h)}</th>)}
                      </tr>
                    </thead>
                    <tbody>
                      {plans.studentTiers.map((s) => (
                        <tr key={s.id}>
                          <th scope="row">{tierText(s, studentTierLabel)}</th>
                          {plans.hoursOptions.map((h) => {
                            const key = priceKey(activeCourse.id, s.id, h.id);
                            return (
                              <td key={h.id}>
                                <input
                                  className="pp-input pp-price-input"
                                  inputMode="decimal"
                                  value={plans.prices[key] ?? ''}
                                  onChange={(e) => setPrice(key, e.target.value)}
                                  placeholder="—"
                                  aria-label={`${tierText(activeCourse, courseTierLabel)} - ${tierText(s, studentTierLabel)} - ${hoursText(h)}`}
                                />
                              </td>
                            );
                          })}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>

            <div className="pp-footer">
              <button type="button" className="pp-btn-save" onClick={save} disabled={saving}>
                {saving ? 'جاري الحفظ...' : '💾 حفظ باقات الأسعار'}
              </button>
            </div>
          </>
        )}
      </div>

      <div className={`pp-toast ${toast.show ? 'show' : ''} ${toast.type}`}>{toast.message}</div>

      <style jsx global>{`
        .pp-container { max-width: 1100px; margin: 0 auto; padding-bottom: 80px; direction: rtl; }
        .pp-header { display: flex; align-items: center; gap: 16px; flex-wrap: wrap; margin-bottom: 24px; padding-bottom: 18px; border-bottom: 1px solid var(--border); }
        .pp-header-icon { width: 48px; height: 48px; flex-shrink: 0; border-radius: 12px; background: var(--gold-dim); color: var(--gold); border: 1px solid var(--border-accent); display: flex; align-items: center; justify-content: center; }
        .pp-header h1 { flex: 1; margin: 0; font-size: 1.5rem; font-weight: 800; color: var(--text-primary); }

        .pp-panel { background: var(--bg-surface); border: 1px solid var(--border); border-radius: 16px; padding: 20px; box-shadow: var(--shadow); margin-bottom: 20px; color: var(--text-primary); }
        .pp-panel-head { display: flex; justify-content: space-between; align-items: flex-start; gap: 12px; flex-wrap: wrap; margin-bottom: 14px; }
        .pp-panel-head h3 { margin: 0 0 4px; color: var(--gold); font-size: 1.1rem; }
        .pp-hint { margin: 0; color: var(--text-muted); font-size: 0.82rem; line-height: 1.6; }

        .pp-banner { background: var(--gold-dimmer); border: 1px solid var(--border-accent); color: var(--text-secondary); padding: 11px 15px; border-radius: 12px; font-weight: 600; margin-bottom: 16px; font-size: 0.9rem; }
        .pp-banner.warn { color: var(--gold); }
        .pp-banner.bad { background: rgba(229,72,77,0.1); border-color: rgba(229,72,77,0.5); color: #e5484d; }
        .pp-banner ul { margin: 8px 0 0; padding-inline-start: 20px; font-weight: 500; }

        .pp-btn-save { background: linear-gradient(180deg, #fceebb 0%, #dca742 100%); color: #111009; border: none; border-radius: 10px; padding: 10px 20px; font-weight: 800; cursor: pointer; font-size: 0.95rem; font-family: inherit; }
        .pp-btn-save:disabled { opacity: 0.6; cursor: not-allowed; }
        .pp-btn-add, .pp-btn-ghost { background: var(--gold-dimmer); color: var(--gold); border: 1px solid var(--border-accent); border-radius: 9px; padding: 8px 14px; font-weight: 700; cursor: pointer; font-size: 0.85rem; font-family: inherit; text-decoration: none; display: inline-block; }
        .pp-btn-add:hover:not(:disabled), .pp-btn-ghost:hover { background: var(--gold); color: #111009; }
        .pp-btn-add:disabled { opacity: 0.5; cursor: not-allowed; }
        .pp-btn-del { background: transparent; color: #e5484d; border: 1px solid rgba(229,72,77,0.5); border-radius: 9px; padding: 8px 12px; font-weight: 700; cursor: pointer; font-size: 0.82rem; font-family: inherit; }
        .pp-btn-del:hover:not(:disabled) { background: rgba(229,72,77,0.12); }
        .pp-btn-del:disabled { opacity: 0.4; cursor: not-allowed; }

        .pp-link-box { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; margin-bottom: 14px; color: var(--text-secondary); font-size: 0.88rem; }
        .pp-link-box code { direction: ltr; unicode-bidi: isolate; background: var(--bg-elevated); border: 1px solid var(--border); border-radius: 8px; padding: 6px 10px; color: var(--gold); }
        .pp-check { display: flex; align-items: center; gap: 10px; margin-bottom: 16px; font-weight: 700; cursor: pointer; }
        .pp-check input { width: 18px; height: 18px; accent-color: var(--gold); }

        .pp-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(260px, 1fr)); gap: 16px; margin-bottom: 10px; }
        .pp-field { display: flex; flex-direction: column; gap: 6px; }
        .pp-label { color: var(--text-secondary); font-size: 0.88rem; font-weight: 600; }
        .pp-input { width: 100%; background: var(--bg-elevated); color: var(--text-primary); border: 1px solid var(--border); border-radius: 10px; padding: 10px 12px; font-size: 0.98rem; font-family: inherit; direction: rtl; outline: none; transition: border-color 0.2s; }
        .pp-input:focus { border-color: var(--gold); }
        .pp-textarea { resize: vertical; min-height: 60px; }

        .pp-rows { display: flex; flex-direction: column; gap: 10px; }
        .pp-row { display: flex; align-items: flex-end; gap: 12px; flex-wrap: wrap; background: var(--bg-elevated); border: 1px solid var(--border); border-radius: 12px; padding: 12px; }
        .pp-mini { display: flex; flex-direction: column; gap: 4px; color: var(--text-secondary); font-size: 0.8rem; font-weight: 600; width: 110px; }
        .pp-preview { flex: 1; min-width: 140px; color: var(--gold); font-weight: 700; font-size: 0.92rem; padding-bottom: 10px; }

        .pp-hours { display: grid; grid-template-columns: repeat(auto-fill, minmax(260px, 1fr)); gap: 10px; }
        .pp-hour { display: flex; align-items: center; gap: 10px; background: var(--bg-elevated); border: 1px solid var(--border); border-radius: 12px; padding: 10px 12px; }
        .pp-hour .pp-input { width: 90px; flex-shrink: 0; }
        .pp-hour .pp-preview { padding-bottom: 0; min-width: 0; }

        .pp-tabs { display: flex; flex-wrap: wrap; gap: 8px; margin-bottom: 14px; }
        .pp-tab { background: var(--bg-elevated); color: var(--text-secondary); border: 1px solid var(--border); border-radius: 9px; padding: 8px 14px; font-weight: 700; cursor: pointer; font-size: 0.88rem; font-family: inherit; }
        .pp-tab.on { background: var(--gold); color: #111009; border-color: var(--gold); }

        .pp-table-scroll { overflow-x: auto; }
        .pp-table { width: 100%; border-collapse: collapse; min-width: 520px; }
        .pp-table th, .pp-table td { padding: 8px 6px; border-bottom: 1px solid var(--border); text-align: center; }
        .pp-table thead th { color: var(--gold); font-size: 0.82rem; font-weight: 800; white-space: nowrap; }
        .pp-table tbody th { text-align: right; color: var(--text-secondary); font-size: 0.88rem; font-weight: 700; white-space: nowrap; }
        .pp-price-input { text-align: center; direction: ltr; min-width: 70px; max-width: 110px; font-variant-numeric: tabular-nums; }

        .pp-footer { display: flex; justify-content: flex-start; }

        .pp-toast { position: fixed; bottom: 30px; left: 50%; transform: translateX(-50%) translateY(100px); background: var(--bg-surface); color: var(--text-primary); padding: 14px 28px; border-radius: 50px; font-weight: 700; box-shadow: 0 10px 40px rgba(0,0,0,0.6); z-index: 2000; opacity: 0; pointer-events: none; transition: all 0.3s; }
        .pp-toast.show { transform: translateX(-50%) translateY(0); opacity: 1; }
        .pp-toast.success { border-bottom: 3px solid #4ade80; }
        .pp-toast.error { border-bottom: 3px solid #f87171; }

        @media (max-width: 600px) {
          .pp-header h1 { font-size: 1.2rem; }
          .pp-panel { padding: 14px; }
          .pp-mini { width: calc(50% - 8px); }
        }
      `}</style>
    </SuperLayout>
  );
}
