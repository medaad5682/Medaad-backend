// pages/prices.js — صفحة الأسعار العامة (بدون تسجيل دخول)
// المدرس يختار من 3 قوائم منسدلة (عدد الكورسات / باقة الطلاب / باقة الساعات) ثم يضغط "عرض السعر".
// الصفحة بتحمّل القوائم فقط؛ السعر بيتجاب من الباك اند لاختيار واحد بس عند الضغط.
// كل الاختيارات والأسعار يحددها السوبر أدمن من /admin/super/pricing-plans.
import { useCallback, useEffect, useRef, useState } from 'react';
import Head from 'next/head';
import medaadLogo from '../styles/medaad-logo.png';

// اختيار "غير ذلك" موجود دايماً آخر كل قائمة، ولو اتختار يتعرض للمدرس التواصل مع الدعم الفني.
const OTHER = '__other__';
const OTHER_OPTION = { value: OTHER, label: 'غير ذلك', other: true };

const fmtPrice = (n) => Number(n).toLocaleString('en-US', { maximumFractionDigits: 2 });

// قائمة منسدلة مخصصة (بديل <select> الافتراضي للمتصفح) — تدعم الكيبورد وقارئ الشاشة واللمس.
function CustomSelect({ id, step, title, placeholder, value, options, onChange }) {
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const [dropUp, setDropUp] = useState(false);
  const wrapRef = useRef(null);
  const btnRef = useRef(null);
  const listRef = useRef(null);

  const selectedIdx = options.findIndex((o) => o.value === value);
  const selected = selectedIdx >= 0 ? options[selectedIdx] : null;
  const optId = (i) => `${id}-opt-${i}`;

  const openList = () => {
    const rect = wrapRef.current?.getBoundingClientRect();
    if (rect) {
      const below = window.innerHeight - rect.bottom;
      setDropUp(below < 280 && rect.top > below); // لو المساحة تحت ضيقة نفتح القائمة لفوق
    }
    setActive(selectedIdx >= 0 ? selectedIdx : 0);
    setOpen(true);
  };

  const choose = (i) => {
    if (i < 0 || i >= options.length) return;
    onChange(options[i].value);
    setOpen(false);
    btnRef.current?.focus();
  };

  // إغلاق عند الضغط خارج القائمة
  useEffect(() => {
    if (!open) return undefined;
    const onOutside = (e) => { if (wrapRef.current && !wrapRef.current.contains(e.target)) setOpen(false); };
    document.addEventListener('mousedown', onOutside);
    document.addEventListener('touchstart', onOutside);
    return () => {
      document.removeEventListener('mousedown', onOutside);
      document.removeEventListener('touchstart', onOutside);
    };
  }, [open]);

  // إبقاء العنصر النشط ظاهراً داخل القائمة (تمرير داخلي فقط بدون تحريك الصفحة)
  useEffect(() => {
    if (!open || active < 0) return;
    const list = listRef.current;
    const el = list?.children[active];
    if (!el) return;
    if (el.offsetTop < list.scrollTop) list.scrollTop = el.offsetTop;
    else if (el.offsetTop + el.offsetHeight > list.scrollTop + list.clientHeight) list.scrollTop = el.offsetTop + el.offsetHeight - list.clientHeight;
  }, [open, active]);

  const onKeyDown = (e) => {
    if (!open) {
      if (['ArrowDown', 'ArrowUp', 'Enter', ' '].includes(e.key)) { e.preventDefault(); openList(); }
      return;
    }
    switch (e.key) {
      case 'ArrowDown': e.preventDefault(); setActive((a) => Math.min(a + 1, options.length - 1)); break;
      case 'ArrowUp': e.preventDefault(); setActive((a) => Math.max(a - 1, 0)); break;
      case 'Home': e.preventDefault(); setActive(0); break;
      case 'End': e.preventDefault(); setActive(options.length - 1); break;
      case 'Enter':
      case ' ': e.preventDefault(); choose(active); break;
      case 'Escape': e.preventDefault(); setOpen(false); break;
      case 'Tab': setOpen(false); break;
      default: break;
    }
  };

  return (
    <div className="pr-field">
      <span className="pr-group-title" id={`${id}-label`}><span className="pr-step">{step}</span>{title}</span>
      <div className={`pr-dd ${open ? 'open' : ''} ${dropUp ? 'up' : ''}`} ref={wrapRef}>
        <button
          type="button"
          id={id}
          ref={btnRef}
          className={`pr-dd-btn ${selected ? 'has-value' : ''}`}
          role="combobox"
          aria-haspopup="listbox"
          aria-expanded={open}
          aria-controls={`${id}-list`}
          aria-labelledby={`${id}-label ${id}`}
          aria-activedescendant={open && active >= 0 ? optId(active) : undefined}
          onClick={() => (open ? setOpen(false) : openList())}
          onKeyDown={onKeyDown}
        >
          <span className="pr-dd-text">{selected ? selected.label : placeholder}</span>
          <span className="pr-dd-chevron" aria-hidden="true" />
        </button>

        {open && (
          <ul className="pr-dd-list" id={`${id}-list`} role="listbox" aria-labelledby={`${id}-label`} ref={listRef}>
            {options.map((o, i) => (
              <li
                key={o.value}
                id={optId(i)}
                role="option"
                aria-selected={i === selectedIdx}
                className={`pr-dd-opt ${i === active ? 'active' : ''} ${i === selectedIdx ? 'sel' : ''} ${o.other ? 'other' : ''}`}
                onMouseDown={(e) => e.preventDefault()}
                onMouseMove={() => setActive(i)}
                onClick={() => choose(i)}
              >
                <span>{o.label}</span>
                {i === selectedIdx && <span className="pr-dd-check" aria-hidden="true">✓</span>}
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

export default function PricesPage() {
  const [state, setState] = useState({ loading: true, error: '', enabled: true, options: null, contactUrl: '' });
  const [courses, setCourses] = useState('');
  const [studentId, setStudentId] = useState('');
  const [hoursId, setHoursId] = useState('');
  const [quote, setQuote] = useState({ status: 'idle', data: null, error: '' }); // idle | loading | done | error
  const reqId = useRef(0);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch('/api/public/get-pricing-plans');
        const data = await res.json();
        if (cancelled) return;
        if (!res.ok || !data.success) throw new Error(data.error || 'failed');
        setState({ loading: false, error: '', enabled: data.enabled !== false, options: data.options || null, contactUrl: data.contactUrl || '' });
      } catch (_) {
        if (!cancelled) setState((p) => ({ ...p, loading: false, error: 'تعذر تحميل الخيارات حالياً، حاول مرة أخرى بعد قليل.' }));
      }
    })();
    return () => { cancelled = true; };
  }, []);

  // أي تغيير في الاختيار يمسح النتيجة القديمة (ويتجاهل أي طلب سعر لسه راجع)
  const resetQuote = useCallback(() => {
    reqId.current += 1;
    setQuote({ status: 'idle', data: null, error: '' });
  }, []);
  const pick = (setter) => (v) => { setter(v); resetQuote(); };

  const allChosen = !!(courses && studentId && hoursId);
  const hasOther = [courses, studentId, hoursId].includes(OTHER);
  const canQuote = allChosen && !hasOther;

  const showPrice = async () => {
    if (!canQuote || quote.status === 'loading') return;
    const myReq = ++reqId.current;
    setQuote({ status: 'loading', data: null, error: '' });
    try {
      const qs = new URLSearchParams({ courses, studentTierId: studentId, hoursId });
      const res = await fetch(`/api/public/get-plan-price?${qs.toString()}`);
      const data = await res.json();
      if (myReq !== reqId.current) return;
      if (!res.ok || !data.success) throw new Error(data.error || 'failed');
      setQuote({ status: 'done', data, error: '' });
    } catch (_) {
      if (myReq !== reqId.current) return;
      setQuote({ status: 'error', data: null, error: 'تعذر جلب السعر حالياً، حاول مرة أخرى.' });
    }
  };

  const { options } = state;
  const q = quote.data;

  return (
    <div className="pr-page">
      <Head>
        <title>الأسعار | مداد</title>
        <meta name="description" content="اعرف سعر باقتك حسب عدد الكورسات وعدد الطلاب وعدد ساعات الكورس." />
      </Head>

      <div className="pr-wrap">
        <header className="pr-header">
          <img src={medaadLogo.src} alt="مداد" className="pr-logo" />
          <h1 className="pr-title">الأسعار</h1>
          <p className="pr-sub">اختر إجمالي عدد الكورسات وباقة الطلاب وباقة الساعات ثم اضغط «عرض السعر».</p>
        </header>

        {state.loading && <div className="pr-card pr-center">جاري التحميل...</div>}

        {!state.loading && state.error && <div className="pr-card pr-center pr-err" role="alert">{state.error}</div>}

        {!state.loading && !state.error && !state.enabled && (
          <div className="pr-card pr-center">صفحة الأسعار غير متاحة حالياً. تواصل معنا لمعرفة التفاصيل.</div>
        )}

        {!state.loading && !state.error && state.enabled && options && (
          <>
            <div className="pr-card pr-form">
              <CustomSelect
                id="pr-courses" step="1" title="اجمالي عدد الكورسات المرفوعة ع المنصة" placeholder="اختر عدد الكورسات"
                value={courses} onChange={pick(setCourses)}
                options={[...options.courseCounts.map((n) => ({ value: String(n), label: String(n) })), OTHER_OPTION]}
              />

              <CustomSelect
                id="pr-students" step="2" title="باقة عدد الطلاب" placeholder="اختر باقة الطلاب"
                value={studentId} onChange={pick(setStudentId)}
                options={[...options.studentTiers.map((t) => ({ value: t.id, label: t.label })), OTHER_OPTION]}
              />

              <CustomSelect
                id="pr-hours" step="3" title="باقة ساعات الكورس" placeholder="اختر باقة الساعات"
                value={hoursId} onChange={pick(setHoursId)}
                options={[...options.hoursOptions.map((h) => ({ value: h.id, label: h.label })), OTHER_OPTION]}
              />

              <button type="button" className="pr-submit" onClick={showPrice} disabled={!canQuote || quote.status === 'loading'}>
                {quote.status === 'loading' ? 'جاري جلب السعر...' : 'عرض السعر'}
              </button>
            </div>

            {/* ── النتيجة ── */}
            <div aria-live="polite">
              {hasOther && (
                <div className="pr-card pr-center pr-support">
                  <p className="pr-support-text">اختيارك «غير ذلك» يحتاج دراسة خاصة لحالتك. تواصل مع الدعم الفني وسنساعدك في تحديد الباقة المناسبة.</p>
                  {state.contactUrl && (
                    <a className="pr-support-btn" href={state.contactUrl} target="_blank" rel="noopener noreferrer">تواصل مع الدعم الفني</a>
                  )}
                </div>
              )}

              {!hasOther && quote.status === 'error' && <div className="pr-card pr-center pr-err" role="alert">{quote.error}</div>}

              {!hasOther && quote.status === 'done' && q && !q.enabled && (
                <div className="pr-card pr-center">صفحة الأسعار غير متاحة حالياً. تواصل معنا لمعرفة التفاصيل.</div>
              )}

              {!hasOther && quote.status === 'done' && q && q.enabled && (
                <div className={`pr-card pr-result ${q.available ? 'ready' : ''}`}>
                  {q.available ? (
                    <>
                      <span className="pr-result-label">السعر</span>
                      <div className="pr-price">{fmtPrice(q.price)}<small>{q.unitLabel}</small></div>
                    </>
                  ) : (
                    <p className="pr-hint">هذه الباقة غير متاحة حالياً. تواصل معنا وسنجد لك الأنسب.</p>
                  )}
                  {q.available && (
                    <p className="pr-scope">السعر المعروض خاص بكورس واحد بنفس مواصفات عدد الطلاب والساعات المختارة.</p>
                  )}
                  {q.note && <p className="pr-note">{q.note}</p>}
                </div>
              )}
            </div>
          </>
        )}
      </div>

      <style jsx global>{`
        .pr-page { min-height: 100vh; background: #0d0d0d; color: #f1f1f1; direction: rtl; font-family: 'Tajawal', -apple-system, 'Segoe UI', Tahoma, sans-serif; padding: 28px 16px 70px; }
        .pr-wrap { max-width: 560px; margin: 0 auto; }
        .pr-header { text-align: center; margin-bottom: 26px; }
        .pr-logo { width: 130px; height: auto; filter: drop-shadow(0 0 10px rgba(220,167,66,.35)); }
        .pr-title { margin: 10px 0 6px; color: #dca742; font-size: 2.2rem; font-weight: 900; }
        .pr-sub { margin: 0; color: #b5b5b5; font-size: 1rem; line-height: 1.7; }

        .pr-card { background: #111; border: 1px solid #2c2c2c; border-radius: 18px; padding: 22px; margin-bottom: 22px; }
        .pr-center { text-align: center; color: #cfcfcf; }
        .pr-err { color: #fca5a5; border-color: rgba(239,68,68,.45); }

        .pr-form { display: flex; flex-direction: column; gap: 20px; }
        .pr-field { display: flex; flex-direction: column; gap: 10px; }
        .pr-group-title { display: flex; align-items: center; gap: 10px; margin: 0; font-size: 1.05rem; font-weight: 800; color: #f1f1f1; }
        .pr-step { width: 26px; height: 26px; border-radius: 50%; background: rgba(220,167,66,.15); border: 1px solid rgba(220,167,66,.5); color: #dca742; display: inline-flex; align-items: center; justify-content: center; font-size: .85rem; }

        .pr-dd { position: relative; }
        .pr-dd-btn { width: 100%; display: flex; align-items: center; justify-content: space-between; gap: 12px; text-align: right; font-family: inherit; background: #1a1a1a; color: #8a8a8a; border: 1px solid #333; border-radius: 12px; padding: 12px 16px; font-size: 1rem; font-weight: 700; min-height: 48px; cursor: pointer; transition: border-color .2s, box-shadow .2s; -webkit-tap-highlight-color: transparent; }
        .pr-dd-btn.has-value { color: #f1f1f1; }
        .pr-dd-btn:hover, .pr-dd.open .pr-dd-btn { border-color: #dca742; }
        .pr-dd.open .pr-dd-btn { box-shadow: 0 0 0 3px rgba(220,167,66,.15); }
        .pr-dd-text { flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
        .pr-dd-chevron { flex: none; width: 8px; height: 8px; border-left: 2px solid #dca742; border-bottom: 2px solid #dca742; transform: rotate(-45deg) translateY(-2px); transition: transform .2s; }
        .pr-dd.open .pr-dd-chevron { transform: rotate(135deg) translateY(-2px); }
        .pr-dd-list { position: absolute; z-index: 30; top: calc(100% + 6px); right: 0; left: 0; margin: 0; padding: 6px; list-style: none; max-height: 260px; overflow-y: auto; overscroll-behavior: contain; -webkit-overflow-scrolling: touch; background: #161616; border: 1px solid #dca742; border-radius: 14px; box-shadow: 0 14px 34px rgba(0,0,0,.6); animation: pr-dd-in .14s ease-out; scrollbar-width: thin; scrollbar-color: #4a3b14 transparent; }
        .pr-dd.up .pr-dd-list { top: auto; bottom: calc(100% + 6px); }
        .pr-dd-opt { display: flex; align-items: center; justify-content: space-between; gap: 10px; padding: 11px 12px; border-radius: 9px; color: #e5e5e5; font-size: 1rem; font-weight: 700; cursor: pointer; font-variant-numeric: tabular-nums; }
        .pr-dd-opt.active { background: rgba(220,167,66,.14); }
        .pr-dd-opt.sel { color: #dca742; }
        .pr-dd-opt.other { margin-top: 6px; border-top: 1px solid #2c2c2c; border-radius: 0 0 9px 9px; color: #b5b5b5; }
        .pr-dd-opt.other.sel { color: #dca742; }
        .pr-dd-check { color: #dca742; font-weight: 900; }
        @keyframes pr-dd-in { from { opacity: 0; transform: translateY(-4px); } to { opacity: 1; transform: translateY(0); } }
        .pr-dd.up .pr-dd-list { animation-name: pr-dd-in-up; }
        @keyframes pr-dd-in-up { from { opacity: 0; transform: translateY(4px); } to { opacity: 1; transform: translateY(0); } }
        .pr-dd-btn:focus-visible, .pr-submit:focus-visible { outline: 2px solid #dca742; outline-offset: 2px; }

        .pr-submit { font-family: inherit; margin-top: 4px; background: linear-gradient(180deg, #fceebb 0%, #dca742 100%); color: #111; border: none; border-radius: 12px; padding: 14px 20px; font-size: 1.1rem; font-weight: 900; cursor: pointer; min-height: 50px; transition: opacity .2s, transform .1s; }
        .pr-submit:active:not(:disabled) { transform: scale(.98); }
        .pr-submit:disabled { opacity: .4; cursor: not-allowed; }

        .pr-result { text-align: center; }
        .pr-result.ready { border: 2px solid #dca742; background: linear-gradient(145deg, #111, #1a1500); box-shadow: 0 0 36px rgba(220,167,66,.15); }
        .pr-result-label { color: #b5b5b5; font-weight: 700; font-size: .95rem; }
        .pr-price { display: flex; align-items: baseline; justify-content: center; flex-wrap: wrap; gap: 10px; color: #dca742; font-size: 3.4rem; font-weight: 900; line-height: 1.2; font-variant-numeric: tabular-nums; }
        .pr-price small { font-size: 1rem; color: #b5b5b5; font-weight: 700; }
        .pr-scope { margin: 12px 0 0; padding-top: 12px; border-top: 1px solid rgba(220,167,66,.25); color: #e5e5e5; font-size: 1rem; font-weight: 700; line-height: 1.8; }
        .pr-support { border: 1px solid rgba(220,167,66,.45); }
        .pr-support-text { margin: 0; color: #e5e5e5; font-size: 1rem; font-weight: 700; line-height: 1.9; }
        .pr-support-btn { display: inline-block; margin-top: 14px; background: linear-gradient(180deg, #fceebb 0%, #dca742 100%); color: #111; font-weight: 900; padding: 12px 24px; border-radius: 12px; font-size: 1.02rem; text-decoration: none; }
        .pr-support-btn:focus-visible { outline: 2px solid #dca742; outline-offset: 2px; }
        .pr-hint { margin: 0; color: #cfcfcf; font-size: 1rem; line-height: 1.8; }
        .pr-note { margin: 14px 0 0; color: #b5b5b5; font-size: .9rem; line-height: 1.8; white-space: pre-line; }

        @media (max-width: 600px) {
          .pr-title { font-size: 1.8rem; }
          .pr-price { font-size: 2.8rem; }
          .pr-card { padding: 16px; }
        }
      `}</style>
    </div>
  );
}
