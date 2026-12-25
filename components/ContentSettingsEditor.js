import { useState, useEffect, useRef, useMemo } from 'react';
import { IcoPlay, IcoDroplet, IcoFilm, IcoFile } from './Icons';

// ============================================================
// ⚙️ إعدادات المحتوى (لوحة المدرس) — العلامة المائية + منصة التشغيل
// ------------------------------------------------------------
// (كان اسمه WatermarkEditor؛ اتوسّع ليشمل تبويب "الويندوز" فيصبح زر واحد
// مشترك بدل زرين منفصلين في content.js)
//
// - يعمل على مستوى الكورس (level="course") أو المادة (level="subject")
// - تبويب العلامة المائية (فيديو/PDF): لكل نوع إعداد مستقل. في المادة: مفتاح
//   "اتبع الكورس" لكل نوع. التجاوز يكون "بلوك كامل" — لما تقفل "اتبع الكورس"
//   بتعدّل مجموعة حقول كاملة (تبدأ بقيم الكورس الحالية) ولا يتم دمج أي حقل
//   من الكورس بعد ذلك. يحمّل ويحفظ عبر /api/dashboard/teacher/watermark
// - تبويب الويندوز: قيمة واحدة (both / windows_only / mobile_only)، وفي
//   المادة مفتاح "اتبع الكورس" مماثل. له زر حفظ خاص به (مستقل عن حفظ
//   العلامة المائية) — يحمّل ويحفظ عبر /api/dashboard/teacher/platform-access
// - الألوان من متغيرات ثيم الداشبورد فتتبع الوضع الفاتح/الداكن
// ============================================================

const WM_ENDPOINT = '/api/dashboard/teacher/watermark';
const PLATFORM_ENDPOINT = '/api/dashboard/teacher/platform-access';

const CONTENT_OPTIONS = [
  { value: 'phone', label: 'رقم التليفون' },
  { value: 'username', label: 'اسم المستخدم (Username)' },
  { value: 'both', label: 'الاثنان معاً' },
];

const PLATFORM_OPTIONS = [
  { value: 'both', label: 'الموبايل والويندوز معاً' },
  { value: 'windows_only', label: 'الويندوز فقط' },
  { value: 'mobile_only', label: 'الموبايل فقط' },
];

const POSITIONS = [
  ['top_left', 'top_center', 'top_right'],
  ['center_left', 'center', 'center_right'],
  ['bottom_left', 'bottom_center', 'bottom_right'],
];

// نصوص تجريبية للمعاينة
const SAMPLE = { phone: '01012345678', username: 'student_name' };
const previewText = (content) =>
  content === 'username' ? SAMPLE.username : content === 'both' ? `${SAMPLE.username}\n${SAMPLE.phone}` : SAMPLE.phone;

// Alignment(-1..1) كما في Flutter → نسبة مئوية (0..100) داخل صندوق المعاينة
const ALIGN = {
  top_left: [-1, -1], top_center: [0, -1], top_right: [1, -1],
  center_left: [-1, 0], center: [0, 0], center_right: [1, 0],
  bottom_left: [-1, 1], bottom_center: [0, 1], bottom_right: [1, 1],
};
const alignToPct = ([x, y]) => [((x + 1) / 2) * 100, ((y + 1) / 2) * 100];

const stripSource = (b) => {
  if (!b) return b;
  const { source, ...rest } = b;
  return rest;
};

// ─────────────────────────── معاينة الفيديو ───────────────────────────
function VideoPreview({ cfg }) {
  const [pct, setPct] = useState(() => alignToPct(ALIGN[cfg.position] || ALIGN.top_right));

  useEffect(() => {
    if (cfg.motion !== 'jump') {
      setPct(alignToPct(ALIGN[cfg.position] || ALIGN.top_right));
      return undefined;
    }
    // نفس منطق التطبيق: Alignment عشوائي بين -0.8 و 0.8 في كل محور
    const tick = () => {
      const x = Math.random() * 1.6 - 0.8;
      const y = Math.random() * 1.6 - 0.8;
      setPct(alignToPct([x, y]));
    };
    const t = setInterval(tick, Math.max(1, cfg.interval_sec) * 1000);
    return () => clearInterval(t);
  }, [cfg.motion, cfg.interval_sec, cfg.position]);

  return (
    <div className="wme-video">
      <div className="wme-video-hint"><IcoPlay fill="currentColor" style={{ marginInlineEnd: 6 }} /> معاينة الفيديو</div>
      {cfg.enabled ? (
        <div
          className="wme-wm-video"
          style={{
            left: `${pct[0]}%`,
            top: `${pct[1]}%`,
            transform: `translate(-${pct[0]}%, -${pct[1]}%)`,
            transition: cfg.motion === 'jump' ? `left ${cfg.glide_sec}s ease, top ${cfg.glide_sec}s ease, transform ${cfg.glide_sec}s ease` : 'none',
            fontSize: `${cfg.size}px`,
            color: `rgba(255,255,255,${cfg.opacity})`,
            background: cfg.bg ? 'rgba(0,0,0,0.6)' : 'transparent',
          }}
        >
          {previewText(cfg.content)}
        </div>
      ) : (
        <div className="wme-off">العلامة المائية مخفية</div>
      )}
    </div>
  );
}

// ─────────────────────────── معاينة الـ PDF ───────────────────────────
function PdfPreview({ cfg }) {
  const text = previewText(cfg.content);
  const style = {
    fontSize: `${cfg.size * 0.6}px`, // المعاينة أصغر من الشاشة الحقيقية
    opacity: cfg.opacity,
    transform: `rotate(${cfg.angle}deg)`,
  };

  let marks = null;
  if (cfg.enabled) {
    if (cfg.layout === 'tiled') {
      marks = (
        <div className="wme-tiles">
          {Array.from({ length: 12 }).map((_, i) => (
            <div key={i} className="wme-wm-pdf" style={{ ...style, marginInlineStart: Math.floor(i / 3) % 2 ? 20 : 0 }}>{text}</div>
          ))}
        </div>
      );
    } else {
      marks = (
        <div className="wme-center-col">
          {Array.from({ length: cfg.count }).map((_, i) => (
            <div key={i} className="wme-wm-pdf" style={style}>{text}</div>
          ))}
        </div>
      );
    }
  }

  return (
    <div className="wme-page">
      {[0, 1, 2, 3, 4, 5, 6, 7, 8, 9].map((i) => (
        <div key={i} className="wme-line" style={{ width: `${60 + ((i * 17) % 35)}%` }} />
      ))}
      {marks}
      {!cfg.enabled && <div className="wme-off wme-off-pdf">العلامة المائية مخفية</div>}
    </div>
  );
}

// ─────────────────────────── عناصر صغيرة ───────────────────────────
function Slider({ label, value, min, max, step, unit = '', onChange, disabled }) {
  return (
    <div className="wme-field">
      <label>
        {label}
        <span className="wme-val">{value}{unit}</span>
      </label>
      <input type="range" min={min} max={max} step={step} value={value} disabled={disabled}
        onChange={(e) => onChange(Number(e.target.value))} />
    </div>
  );
}

function Toggle({ label, checked, onChange, disabled }) {
  return (
    <label className="wme-toggle">
      <input type="checkbox" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
      <span>{label}</span>
    </label>
  );
}

// ─────────────────────────── تبويب الويندوز ───────────────────────────
function PlatformTab({ level, id }) {
  const isSubject = level === 'subject';
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);
  const [data, setData] = useState(null); // { own, parent, effective }
  const [follow, setFollow] = useState(false);
  const [value, setValue] = useState('both');
  const hadOwn = useRef(false);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      setLoading(true);
      try {
        const res = await fetch(`${PLATFORM_ENDPOINT}?level=${level}&id=${id}`);
        const json = await res.json();
        if (!res.ok) throw new Error(json.error || 'تعذر تحميل إعدادات المنصة');
        if (cancelled) return;
        hadOwn.current = isSubject ? json.own != null : false;
        setData(json);
        setFollow(isSubject ? json.own == null : false);
        setValue(isSubject ? (json.own || json.parent || 'both') : (json.own || 'both'));
      } catch (e) {
        if (!cancelled) setError(e.message);
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [level, id]);

  const handleSave = async () => {
    setSaving(true);
    setError('');
    setSaved(false);
    try {
      const allowed = isSubject && follow ? null : value;
      const res = await fetch(PLATFORM_ENDPOINT, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ level, id, allowed }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'تعذر الحفظ');
      hadOwn.current = isSubject ? json.own != null : false;
      setData(json);
      setSaved(true);
    } catch (e) {
      setError(e.message);
    } finally {
      setSaving(false);
    }
  };

  if (loading) return <div className="wme-body"><p className="wme-muted">جاري التحميل...</p></div>;
  if (error && !data) return <div className="wme-body"><p className="wme-err">{error}</p></div>;

  return (
    <div className="wme-body wme-platform-body">
      <div className="wme-controls" style={{ maxWidth: 420, margin: '0 auto', width: '100%' }}>
        {isSubject && (
          <div className="wme-follow">
            <Toggle
              label={`اتبع إعداد الكورس (${PLATFORM_OPTIONS.find((o) => o.value === (data?.parent || 'both'))?.label})`}
              checked={follow}
              onChange={(v) => setFollow(v)}
            />
            {follow && <small className="wme-muted">القيمة المعروضة للقراءة فقط — الغِ الاتباع لتخصيصها لهذه المادة.</small>}
          </div>
        )}

        <div className="wme-field">
          <label>المسموح بتشغيل هذا {isSubject ? 'المادة' : 'الكورس'} عليه</label>
          <select value={value} disabled={isSubject && follow} onChange={(e) => setValue(e.target.value)}>
            {PLATFORM_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
          </select>
        </div>

        {value === 'windows_only' && !(isSubject && follow) && (
          <small className="wme-muted">⚠️ الطلاب على الموبايل لن يتمكنوا من فتح هذا المحتوى خالصًا.</small>
        )}
        {value === 'mobile_only' && !(isSubject && follow) && (
          <small className="wme-muted">⚠️ الطلاب على نسخة Windows لن يتمكنوا من فتح هذا المحتوى خالصًا.</small>
        )}

        {error && <p className="wme-err">{error}</p>}

        <div className="wme-foot" style={{ border: 'none', padding: '4px 0 0', justifyContent: 'flex-start' }}>
          <button type="button" className="wme-btn primary" onClick={handleSave} disabled={saving}>
            {saving ? 'جاري الحفظ...' : 'حفظ إعداد المنصة'}
          </button>
          {saved && <span className="wme-saved-ok">✓ تم الحفظ</span>}
        </div>
      </div>
    </div>
  );
}

// ─────────────────────────── المحرر ───────────────────────────
export default function ContentSettingsEditor({ level, id, title, onClose, onSaved }) {
  const isSubject = level === 'subject';

  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [data, setData] = useState(null);
  const [tab, setTab] = useState('video');

  // لكل نوع: follow (للمادة فقط) / reset (للكورس) / dirty / form
  const [follow, setFollow] = useState({ video: false, pdf: false });
  const [resetKind, setResetKind] = useState({ video: false, pdf: false });
  const [dirty, setDirty] = useState({ video: false, pdf: false });
  const [form, setForm] = useState({ video: null, pdf: null });

  const hadOwn = useRef({ video: false, pdf: false });

  const applyPayload = (payload) => {
    hadOwn.current = { video: !!payload.own?.video, pdf: !!payload.own?.pdf };
    setData(payload);
    setFollow({
      video: isSubject ? !payload.own?.video : false,
      pdf: isSubject ? !payload.own?.pdf : false,
    });
    setResetKind({ video: false, pdf: false });
    setDirty({ video: false, pdf: false });
    setForm({
      video: stripSource(payload.own?.video || payload.parent.video),
      pdf: stripSource(payload.own?.pdf || payload.parent.pdf),
    });
  };

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch(`${WM_ENDPOINT}?level=${level}&id=${id}`);
        const json = await res.json();
        if (!res.ok) throw new Error(json.error || 'تعذر تحميل الإعدادات');
        if (!cancelled) applyPayload(json);
      } catch (e) {
        if (!cancelled) setError(e.message);
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [level, id]);

  const limits = data?.limits;
  const defaults = data?.defaults;

  // القيم المعروضة فعلياً (لو "اتبع الأب" نعرض قيم الأب للقراءة فقط)
  const view = useMemo(() => {
    if (!data || !form.video) return null;
    const pick = (k) => (follow[k] ? stripSource(data.parent[k]) : resetKind[k] ? defaults[k] : form[k]);
    return { video: pick('video'), pdf: pick('pdf') };
  }, [data, form, follow, resetKind, defaults]);

  const setField = (kind, field, value) => {
    setResetKind((r) => ({ ...r, [kind]: false }));
    setDirty((d) => ({ ...d, [kind]: true }));
    setForm((f) => ({ ...f, [kind]: { ...(resetKind[kind] ? defaults[kind] : f[kind]), [field]: value } }));
  };

  const toggleFollow = (kind, value) => {
    setFollow((f) => ({ ...f, [kind]: value }));
    if (!value) {
      // عند إلغاء "اتبع الكورس": نبدأ بقيم الأب الحالية (بلوك كامل)
      setForm((f) => ({ ...f, [kind]: hadOwn.current[kind] && f[kind] ? f[kind] : stripSource(data.parent[kind]) }));
      setDirty((d) => ({ ...d, [kind]: true }));
    }
  };

  const doReset = (kind) => {
    setResetKind((r) => ({ ...r, [kind]: true }));
    setForm((f) => ({ ...f, [kind]: { ...defaults[kind] } }));
  };

  const handleSave = async () => {
    const settings = {};
    for (const kind of ['video', 'pdf']) {
      if (isSubject) {
        if (follow[kind]) {
          if (hadOwn.current[kind]) settings[kind] = null; // رجوع لاتباع الكورس
        } else {
          settings[kind] = view[kind];
        }
      } else if (resetKind[kind]) {
        if (hadOwn.current[kind]) settings[kind] = null; // رجوع للافتراضي
      } else if (dirty[kind] || hadOwn.current[kind]) {
        settings[kind] = view[kind];
      }
    }

    if (Object.keys(settings).length === 0) {
      onClose();
      return;
    }

    setSaving(true);
    setError('');
    try {
      const res = await fetch(WM_ENDPOINT, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ level, id, settings }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'تعذر الحفظ');
      applyPayload(json);
      if (onSaved) onSaved(json);
      onClose();
    } catch (e) {
      setError(e.message);
    } finally {
      setSaving(false);
    }
  };

  const parentLabel = (kind) => {
    const src = data?.parent?.[kind]?.source;
    return src === 'course' ? 'إعدادات الكورس' : 'الإعدادات الافتراضية';
  };

  // ───────── واجهة النوع الحالي (فيديو/PDF) ─────────
  const renderControls = (kind) => {
    const cfg = view[kind];
    const disabled = isSubject && follow[kind];
    const lim = limits[kind];
    const set = (field) => (value) => setField(kind, field, value);

    return (
      <div className="wme-controls">
        {isSubject ? (
          <div className="wme-follow">
            <Toggle
              label={`اتبع ${parentLabel(kind)}`}
              checked={follow[kind]}
              onChange={(v) => toggleFollow(kind, v)}
            />
            {follow[kind] && <small className="wme-muted">القيم المعروضة للقراءة فقط — الغِ الاتباع لتخصيصها لهذه المادة.</small>}
          </div>
        ) : (
          <div className="wme-follow">
            <button type="button" className="wme-btn" onClick={() => doReset(kind)}>↺ استرجاع الافتراضي</button>
          </div>
        )}

        <Toggle label="إظهار العلامة المائية للطلاب" checked={cfg.enabled} onChange={set('enabled')} disabled={disabled} />

        <div className="wme-field">
          <label>المحتوى المعروض</label>
          <select value={cfg.content} disabled={disabled} onChange={(e) => set('content')(e.target.value)}>
            {CONTENT_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
          </select>
        </div>

        {kind === 'video' && (
          <>
            <div className="wme-field">
              <label>الحركة</label>
              <select value={cfg.motion} disabled={disabled} onChange={(e) => set('motion')(e.target.value)}>
                <option value="jump">متنقلة (تتحرك بشكل عشوائي)</option>
                <option value="static">ثابتة في مكان محدد</option>
              </select>
            </div>
            {cfg.motion === 'jump' && (
              <>
                <Slider label="الانتقال كل" unit=" ث" value={cfg.interval_sec} min={lim.interval_sec[0]} max={lim.interval_sec[1]} step={1} onChange={set('interval_sec')} disabled={disabled} />
                <Slider label="مدة الانزلاق" unit=" ث" value={cfg.glide_sec} min={lim.glide_sec[0]} max={lim.glide_sec[1]} step={0.5} onChange={set('glide_sec')} disabled={disabled} />
              </>
            )}
            <div className="wme-field">
              <label>{cfg.motion === 'jump' ? 'مكان البداية' : 'مكان العلامة'}</label>
              <div className="wme-grid">
                {POSITIONS.flat().map((p) => (
                  <button key={p} type="button" disabled={disabled}
                    className={`wme-cell ${cfg.position === p ? 'on' : ''}`}
                    onClick={() => set('position')(p)} aria-label={p} />
                ))}
              </div>
            </div>
            <Slider label="حجم الخط" value={cfg.size} min={lim.size[0]} max={lim.size[1]} step={1} onChange={set('size')} disabled={disabled} />
            <Slider label="الشفافية" value={cfg.opacity} min={lim.opacity[0]} max={lim.opacity[1]} step={0.05} onChange={set('opacity')} disabled={disabled} />
            <Toggle label="خلفية سوداء خلف النص" checked={cfg.bg} onChange={set('bg')} disabled={disabled} />
          </>
        )}

        {kind === 'pdf' && (
          <>
            <div className="wme-field">
              <label>التخطيط</label>
              <select value={cfg.layout} disabled={disabled} onChange={(e) => set('layout')(e.target.value)}>
                <option value="center">نصوص في منتصف الصفحة</option>
                <option value="tiled">مكررة على كامل الصفحة</option>
              </select>
            </div>
            {cfg.layout === 'center' && (
              <Slider label="عدد النصوص" value={cfg.count} min={lim.count[0]} max={lim.count[1]} step={1} onChange={set('count')} disabled={disabled} />
            )}
            <Slider label="حجم الخط" value={cfg.size} min={lim.size[0]} max={lim.size[1]} step={1} onChange={set('size')} disabled={disabled} />
            <Slider label="الشفافية" value={cfg.opacity} min={lim.opacity[0]} max={lim.opacity[1]} step={0.01} onChange={set('opacity')} disabled={disabled} />
            <Slider label="زاوية الميل" unit="°" value={cfg.angle} min={lim.angle[0]} max={lim.angle[1]} step={1} onChange={set('angle')} disabled={disabled} />
          </>
        )}
      </div>
    );
  };

  return (
    <div className="wme-overlay" onClick={onClose}>
      <div className="wme-box" onClick={(e) => e.stopPropagation()} dir="rtl">
        <div className="wme-head">
          <h3><IcoDroplet /> إعدادات المحتوى — {isSubject ? 'المادة' : 'الكورس'}: {title}</h3>
          <button type="button" className="wme-x" onClick={onClose} aria-label="إغلاق">✕</button>
        </div>

        <div className="wme-tabs">
          <button type="button" className={tab === 'video' ? 'on' : ''} onClick={() => setTab('video')}><IcoFilm /> الفيديو</button>
          <button type="button" className={tab === 'pdf' ? 'on' : ''} onClick={() => setTab('pdf')}><IcoFile /> ملفات PDF</button>
          <button type="button" className={tab === 'platform' ? 'on' : ''} onClick={() => setTab('platform')}>🖥️ الويندوز</button>
        </div>

        {tab === 'platform' ? (
          <PlatformTab level={level} id={id} />
        ) : (
          <>
            {loading && <div className="wme-body"><p className="wme-muted">جاري التحميل...</p></div>}
            {!loading && error && !data && <div className="wme-body"><p className="wme-err">{error}</p></div>}

            {!loading && data && view && (
              <div className="wme-body">
                <div className="wme-preview">
                  {tab === 'video' ? <VideoPreview cfg={view.video} /> : <PdfPreview cfg={view.pdf} />}
                  <small className="wme-muted">المعاينة تقريبية؛ الشكل النهائي يظهر للطالب داخل التطبيق.</small>
                </div>
                {renderControls(tab)}
              </div>
            )}

            {error && <p className="wme-err wme-err-foot">{error}</p>}
            <div className="wme-foot">
              <button type="button" className="wme-btn" onClick={onClose} disabled={saving}>إلغاء</button>
              <button type="button" className="wme-btn primary" onClick={handleSave} disabled={saving}>
                {saving ? 'جاري الحفظ...' : 'حفظ'}
              </button>
            </div>
          </>
        )}
      </div>

      <style jsx global>{`
        .wme-overlay { position: fixed; inset: 0; z-index: 10000; background: rgba(0,0,0,0.6); display: flex; align-items: center; justify-content: center; padding: 14px; }
        .wme-box { width: 100%; max-width: 860px; max-height: 94vh; display: flex; flex-direction: column; background: var(--bg-surface); color: var(--text-primary); border: 1px solid var(--border); border-radius: 16px; box-shadow: var(--shadow); font-family: inherit; overflow: hidden; }
        .wme-head { display: flex; justify-content: space-between; align-items: center; gap: 10px; padding: 14px 18px; border-bottom: 1px solid var(--border); background: var(--bg-elevated); }
        .wme-head h3 { margin: 0; font-size: 1rem; color: var(--gold); }
        .wme-x { background: none; border: none; color: var(--text-secondary); font-size: 1.1rem; cursor: pointer; }
        .wme-tabs { display: flex; gap: 8px; padding: 12px 18px 0; }
        .wme-tabs button { flex: 1; padding: 10px; border-radius: 10px; border: 1px solid var(--border); background: var(--bg-elevated); color: var(--text-secondary); font-family: inherit; font-weight: bold; cursor: pointer; }
        .wme-tabs button.on { background: var(--gold-dim); border-color: var(--gold); color: var(--gold); }
        .wme-body { display: grid; grid-template-columns: 1fr 1fr; gap: 18px; padding: 16px 18px; overflow-y: auto; }
        .wme-platform-body { display: block; }
        @media (max-width: 720px) { .wme-body { grid-template-columns: 1fr; } }
        .wme-preview { display: flex; flex-direction: column; gap: 8px; }
        .wme-controls { display: flex; flex-direction: column; gap: 14px; }
        .wme-follow { display: flex; flex-direction: column; gap: 6px; padding: 10px 12px; border: 1px dashed var(--border-accent, var(--border)); border-radius: 12px; background: var(--gold-dimmer, transparent); }
        .wme-field label { display: flex; justify-content: space-between; margin-bottom: 6px; color: var(--text-secondary); font-size: 0.85rem; font-weight: bold; }
        .wme-val { color: var(--gold); direction: ltr; }
        .wme-field select { width: 100%; padding: 9px 12px; border-radius: 10px; border: 1px solid var(--border); background: var(--bg-elevated); color: var(--text-primary); font-family: inherit; }
        .wme-field input[type=range] { width: 100%; accent-color: var(--gold); }
        .wme-toggle { display: flex; align-items: center; gap: 8px; cursor: pointer; font-size: 0.9rem; font-weight: bold; color: var(--text-primary); }
        .wme-toggle input { accent-color: var(--gold); width: 16px; height: 16px; }
        .wme-grid { display: grid; grid-template-columns: repeat(3, 34px); gap: 6px; direction: ltr; }
        .wme-cell { height: 26px; border-radius: 6px; border: 1px solid var(--border); background: var(--bg-elevated); cursor: pointer; }
        .wme-cell.on { background: var(--gold); border-color: var(--gold); }
        .wme-cell:disabled, .wme-field select:disabled { opacity: 0.55; cursor: not-allowed; }
        .wme-muted { color: var(--text-muted); font-size: 0.78rem; }
        .wme-err { color: #e5534b; font-size: 0.88rem; margin: 0; }
        .wme-err-foot { padding: 0 18px 8px; }
        .wme-saved-ok { color: #2e9e5b; font-weight: bold; font-size: 0.85rem; align-self: center; }
        .wme-foot { display: flex; justify-content: flex-end; gap: 10px; padding: 12px 18px; border-top: 1px solid var(--border); background: var(--bg-elevated); }
        .wme-btn { background: var(--bg-elevated); color: var(--text-secondary); border: 1px solid var(--border); padding: 9px 16px; border-radius: 10px; cursor: pointer; font-family: inherit; font-weight: bold; font-size: 0.88rem; }
        .wme-btn:hover:not(:disabled) { border-color: var(--gold); color: var(--gold); }
        .wme-btn.primary { background: var(--gold); border-color: var(--gold); color: #1a1a1a; }
        .wme-btn:disabled { opacity: 0.6; cursor: not-allowed; }

        .wme-video { position: relative; aspect-ratio: 16 / 9; background: #000; border-radius: 12px; overflow: hidden; direction: ltr; }
        .wme-video-hint { position: absolute; inset: 0; display: flex; align-items: center; justify-content: center; color: rgba(255,255,255,0.18); font-size: 1.1rem; }
        .wme-wm-video { position: absolute; margin: 6px; padding: 2px 10px; border-radius: 8px; font-weight: bold; white-space: pre; text-align: center; line-height: 1.35; }
        .wme-off { position: absolute; inset: 0; display: flex; align-items: center; justify-content: center; color: rgba(255,255,255,0.7); font-size: 0.85rem; }
        .wme-off-pdf { color: #666; }
        .wme-page { position: relative; aspect-ratio: 1 / 1.3; max-height: 340px; margin: 0 auto; width: 100%; background: #fff; border-radius: 6px; padding: 16px; display: flex; flex-direction: column; gap: 10px; overflow: hidden; box-shadow: 0 2px 10px rgba(0,0,0,0.25); direction: ltr; }
        .wme-line { height: 7px; border-radius: 4px; background: #e3e3e3; }
        .wme-center-col, .wme-tiles { position: absolute; inset: 0; pointer-events: none; }
        .wme-center-col { display: flex; flex-direction: column; justify-content: space-evenly; align-items: center; }
        .wme-tiles { display: grid; grid-template-columns: repeat(3, 1fr); align-content: space-evenly; justify-items: center; }
        .wme-wm-pdf { color: #616161; font-weight: 700; white-space: pre; text-align: center; }
      `}</style>
    </div>
  );
}
