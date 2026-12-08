import { useState, useRef, useEffect } from 'react';
import { resizeImage } from '../hooks/useImageResizeUpload';

// ============================================================
// 📥 استيراد أسئلة الامتحان من ملف JSON (لوحة المعلم)
// ------------------------------------------------------------
// - المعلم ينسخ "البرومت الجاهز" ويبعته لأي AI (ChatGPT / Gemini / Claude ...) مع محتواه،
//   فيرجّع له JSON قابل للاستيراد هنا مباشرة (اختياري + مقالي + شرح + إجابة نموذجية).
// - الصور اختيارية وبصيغة Base64 (data:image/...;base64,...) داخل حقل image لكل سؤال.
//   بتتصغّر في المتصفح وتترفع بنفس نقطة رفع صور الامتحانات (type=exam_image)، والمخزَّن هو اسم الملف فقط.
// - لا يحفظ شيئاً في قاعدة البيانات: الأسئلة تُضاف لمحرر الامتحان وما زالت تحتاج «حفظ وإنهاء».
// - الـ parser متسامح: يقبل ```json fences، وأسماء حقول بديلة، وحرف الإجابة (A/ب)، وخيارات ككائنات.
// ============================================================

const MAX_QUESTIONS = 1000;
const MAX_OPTIONS = 10;
const MAX_IMAGE_DECODED_BYTES = 20 * 1024 * 1024; // قبل التصغير
const SERVER_MAX_BYTES = 10 * 1024 * 1024;        // حد السيرفر بعد التصغير
const MAX_EXPLANATION_LENGTH = 2000;
const UPLOAD_URL = '/api/dashboard/teacher/upload';

// 1×1 PNG شفاف — لملف المثال فقط
const TINY_PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

export const EXAMPLE_JSON = {
  questions: [
    {
      type: 'mcq',
      text: 'ما هي عاصمة مصر؟',
      options: ['القاهرة', 'الإسكندرية', 'أسوان', 'الأقصر'],
      correct_index: 0,
      explanation: 'القاهرة هي العاصمة السياسية والإدارية لمصر.',
      image: null,
    },
    {
      type: 'mcq',
      text: 'سؤال بصورة (Base64): ماذا ترى في الصورة؟',
      options: ['نقطة', 'دائرة', 'مثلث'],
      correct_index: 0,
      explanation: null,
      image: TINY_PNG,
    },
    {
      type: 'essay',
      text: 'اشرح بإيجاز دورة الماء في الطبيعة.',
      max_score: 5,
      model_answer: 'يتبخر الماء من البحار بفعل الشمس، ثم يتكاثف في السحب، ثم يسقط مطراً أو ثلجاً، ويعود للأنهار والبحار.',
      image: null,
    },
  ],
};

export const AI_PROMPT = [
  'أنت مساعد متخصص في إعداد الامتحانات. مهمتك تحويل المحتوى الذي سأرسله لك (نص / ملف / صور / ملاحظات) إلى أسئلة امتحان، وإخراجها بصيغة JSON فقط وفق المواصفات التالية بدقة.',
  '',
  '## قواعد الإخراج',
  '1. أخرج JSON صالحاً فقط داخل code block واحد (```json) بدون أي شرح قبله أو بعده.',
  '2. الشكل العام: { "questions": [ ... ] }',
  '3. كل عنصر داخل questions يكون واحداً من نوعين:',
  '',
  'أ) سؤال اختياري (MCQ):',
  '{',
  '  "type": "mcq",',
  '  "text": "نص السؤال",',
  '  "options": ["الاختيار الأول", "الاختيار الثاني", "الاختيار الثالث", "الاختيار الرابع"],',
  '  "correct_index": 0,',
  '  "explanation": "شرح مختصر للإجابة الصحيحة (اختياري، أو null)",',
  '  "image": null',
  '}',
  '- options: من 2 إلى 6 اختيارات (نصوص فقط، بدون ترقيم أو حروف مثل "أ)" أو "1.").',
  '- correct_index: رقم موضع الإجابة الصحيحة داخل options ويبدأ العد من 0 (الاختيار الأول = 0، الثاني = 1 ...).',
  '',
  'ب) سؤال مقالي:',
  '{',
  '  "type": "essay",',
  '  "text": "نص السؤال",',
  '  "max_score": 5,',
  '  "model_answer": "الإجابة النموذجية الكاملة التي ستظهر للطالب",',
  '  "image": null',
  '}',
  '- max_score: الدرجة العظمى للسؤال (رقم أكبر من 0).',
  '',
  '## ملاحظات مهمة',
  '- اكتب الأسئلة بنفس لغة المحتوى الأصلي، ولا تخترع معلومات من خارج المحتوى ولا تغيّر المعنى.',
  '- وزّع موضع الإجابة الصحيحة بين الاختيارات (لا تضعها دائماً في أول اختيار).',
  '- اترك "image" بقيمة null دائماً، إلا إذا أرسلت لك صورة بصيغة Base64 وطلبت وضعها في سؤال معيّن، فضعها كاملة كما هي: "data:image/png;base64,....".',
  '- استخدم علامات الاقتباس المزدوجة " فقط، واهرب أي " داخل النص بـ \\" ، ولا تترك فاصلة زائدة قبل } أو ].',
  '- اكتب المعادلات والرموز كنص عادي مقروء (مثل x^2 أو H2O).',
  '',
  'عدد الأسئلة المطلوب: [اكتب العدد]',
  'نسبة الاختياري إلى المقالي: [مثال: 80% اختياري و20% مقالي]',
  '',
  'المحتوى المطلوب تحويله إلى أسئلة:',
  '[الصق المحتوى هنا أو أرفق الملف]',
].join('\n');

// ============================================================
// 🔧 Parser
// ============================================================

function extractJsonText(text) {
  let t = String(text || '').replace(/^\uFEFF/, '').trim();
  const fence = t.match(/```(?:json|JSON)?\s*([\s\S]*?)```/);
  if (fence) t = fence[1].trim();
  const firstObj = t.indexOf('{');
  const firstArr = t.indexOf('[');
  let start;
  if (firstObj === -1) start = firstArr;
  else if (firstArr === -1) start = firstObj;
  else start = Math.min(firstObj, firstArr);
  if (start === -1) throw new Error('لم يتم العثور على JSON في المحتوى. تأكد أنك لصقت ناتج الـ AI كاملاً.');
  const closeCh = t[start] === '{' ? '}' : ']';
  const end = t.lastIndexOf(closeCh);
  if (end <= start) throw new Error('الـ JSON غير مكتمل (قوس الإغلاق ناقص). ربما انقطع رد الـ AI — اطلب منه إكمال الباقي.');
  return t.slice(start, end + 1);
}

function parseLoose(jsonText) {
  try {
    return JSON.parse(jsonText);
  } catch (firstErr) {
    // محاولة تسامح: فواصل زائدة قبل } أو ] (خطأ شائع في ردود الـ AI)
    try {
      return JSON.parse(jsonText.replace(/,(\s*[}\]])/g, '$1'));
    } catch (e) {
      throw new Error(`JSON غير صالح: ${firstErr.message}`);
    }
  }
}

function pickStr(obj, keys) {
  for (const k of keys) {
    const v = obj[k];
    if (typeof v === 'string' && v.trim()) return v.trim();
    if (typeof v === 'number') return String(v);
  }
  return '';
}

const OPTION_PREFIX = /^\s*(?:[A-Za-z]|[أ-ي]|\d{1,2})\s*[).\-:：]\s+/;
const AR_LETTERS = ['أ', 'ب', 'ج', 'د', 'هـ', 'و', 'ز', 'ح', 'ط', 'ي'];

function sniffBase64Image(str) {
  const clean = str.replace(/\s/g, '');
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(clean) || clean.length < 60) return null;
  if (clean.startsWith('iVBOR')) return `data:image/png;base64,${clean}`;
  if (clean.startsWith('/9j/')) return `data:image/jpeg;base64,${clean}`;
  if (clean.startsWith('UklGR')) return `data:image/webp;base64,${clean}`;
  if (clean.startsWith('R0lGOD')) return `data:image/gif;base64,${clean}`;
  return null;
}

let rowSeq = 0;

function normalizeQuestion(raw) {
  const warnings = [];
  if (!raw || typeof raw !== 'object') {
    return { key: `q${rowSeq++}`, type: 'mcq', text: '', options: [], correctIndex: -1, maxScore: 1, modelAnswer: '', explanation: '', imageSrc: null, warnings: ['عنصر غير صالح'] };
  }

  const typeStr = String(raw.type ?? raw.question_type ?? raw.questionType ?? '').toLowerCase();
  const hasOptionsArr = Array.isArray(raw.options ?? raw.choices ?? raw.answers);
  const isEssay = /essay|مقال|written|open/.test(typeStr) || (!typeStr && !hasOptionsArr && (raw.model_answer || raw.modelAnswer));
  const type = isEssay ? 'essay' : 'mcq';

  const text = pickStr(raw, ['text', 'question', 'question_text', 'questionText', 'title']);

  // ---- الاختيارات (للـ MCQ) ----
  let options = [];
  let correctIndex = -1;
  if (type === 'mcq') {
    const rawOpts = raw.options ?? raw.choices ?? raw.answers;
    const idxMap = {}; // الموضع الأصلي ← الموضع بعد حذف الفارغ
    let flagged = -1;
    if (Array.isArray(rawOpts)) {
      rawOpts.forEach((o, origIdx) => {
        let txt = '';
        let isC = false;
        if (o && typeof o === 'object') {
          txt = pickStr(o, ['text', 'option_text', 'label', 'value']);
          isC = o.is_correct === true || o.correct === true;
        } else if (o !== null && o !== undefined) {
          txt = String(o).trim();
        }
        if (!txt) return;
        idxMap[origIdx] = options.length;
        if (isC && flagged === -1) flagged = options.length;
        options.push(txt);
      });
    }

    // لو كل الاختيارات بادئة بترقيم/حرف ("أ) ...", "B. ...") نشيله
    if (options.length >= 2 && options.every((o) => OPTION_PREFIX.test(o))) {
      options = options.map((o) => o.replace(OPTION_PREFIX, '').trim());
    }

    correctIndex = flagged;
    if (correctIndex < 0 && raw.correct_index !== undefined && raw.correct_index !== null && raw.correct_index !== '') {
      const n = Number(raw.correct_index);
      if (Number.isInteger(n) && idxMap[n] !== undefined) correctIndex = idxMap[n];
    }
    if (correctIndex < 0) {
      const c = raw.correct ?? raw.correct_answer ?? raw.correctAnswer ?? raw.answer;
      if (typeof c === 'string' && c.trim()) {
        const t = c.trim();
        if (/^[A-Ja-j]$/.test(t)) correctIndex = t.toUpperCase().charCodeAt(0) - 65;
        else if (AR_LETTERS.includes(t) || t === 'ه') correctIndex = t === 'ه' ? 4 : AR_LETTERS.indexOf(t);
        else {
          const found = options.findIndex((o) => o.toLowerCase() === t.toLowerCase());
          if (found >= 0) correctIndex = found;
        }
      }
    }
    if (correctIndex >= options.length) correctIndex = -1;
  }

  // ---- الدرجة (للمقالي) ----
  let maxScore = 1;
  if (type === 'essay') {
    const rawScore = raw.max_score ?? raw.maxScore ?? raw.score ?? raw.points;
    if (rawScore !== undefined && rawScore !== null && rawScore !== '') {
      const n = Number(rawScore);
      if (Number.isFinite(n) && n > 0) maxScore = n;
      else warnings.push('الدرجة العظمى غير صالحة — تم ضبطها على 1');
    }
  }

  const modelAnswer = type === 'essay' ? pickStr(raw, ['model_answer', 'modelAnswer', 'answer_key', 'sample_answer']) : '';
  const explanation = type === 'mcq' ? pickStr(raw, ['explanation', 'rationale']).slice(0, MAX_EXPLANATION_LENGTH) : '';

  // ---- الصورة (Base64) ----
  let imageSrc = null;
  const img = raw.image ?? raw.image_base64 ?? raw.imageBase64 ?? raw.image_data;
  if (typeof img === 'string' && img.trim()) {
    const v = img.trim();
    if (/^data:image\/(png|jpe?g|webp|gif);base64,/i.test(v)) imageSrc = v.replace(/\s/g, '');
    else if (/^https?:\/\//i.test(v)) warnings.push('روابط الصور غير مدعومة — استخدم Base64 (تم تجاهل الصورة)');
    else {
      imageSrc = sniffBase64Image(v);
      if (!imageSrc) warnings.push('صيغة الصورة غير مفهومة — لازم تكون data:image/...;base64,... (تم تجاهل الصورة)');
    }
    if (imageSrc) {
      const decoded = Math.floor((imageSrc.length - imageSrc.indexOf(',') - 1) * 0.75);
      if (decoded > MAX_IMAGE_DECODED_BYTES) {
        imageSrc = null;
        warnings.push('الصورة أكبر من 20 ميجا (تم تجاهلها)');
      }
    }
  }

  return { key: `q${rowSeq++}`, type, text, options, correctIndex, maxScore, modelAnswer, explanation, imageSrc, warnings };
}

/** يحوّل نص الـ AI/الملف إلى صفوف أسئلة (يرمي Error بعبارة عربية لو الشكل غير صالح) */
export function parseExamJson(text) {
  const data = parseLoose(extractJsonText(text));
  let list = null;
  if (Array.isArray(data)) list = data;
  else if (data && typeof data === 'object') list = data.questions ?? data.items ?? data.exam?.questions ?? null;
  if (!Array.isArray(list)) throw new Error('الشكل غير صحيح: لازم يحتوي على مصفوفة باسم "questions".');
  if (list.length === 0) throw new Error('مصفوفة الأسئلة فاضية.');
  if (list.length > MAX_QUESTIONS) throw new Error(`عدد الأسئلة (${list.length}) أكبر من الحد المسموح (${MAX_QUESTIONS}) في الاستيراد الواحد.`);
  return list.map(normalizeQuestion);
}

export function rowProblem(r) {
  if (!r.text) return 'نص السؤال فارغ';
  if (r.type === 'mcq') {
    if (r.options.length < 2) return 'يلزم اختيارين على الأقل';
    if (r.options.length > MAX_OPTIONS) return `أكثر من ${MAX_OPTIONS} اختيارات`;
    if (r.correctIndex < 0 || r.correctIndex >= r.options.length) return 'لم تُحدَّد الإجابة الصحيحة — اضغط على الاختيار الصحيح';
  } else if (!(Number(r.maxScore) > 0)) {
    return 'الدرجة العظمى غير صالحة';
  }
  return null;
}

// ============================================================
// 🖼️ Base64 → File → رفع
// ============================================================

function dataUriToFile(uri, baseName) {
  const m = uri.match(/^data:(image\/[a-z+.-]+);base64,(.*)$/i);
  if (!m) throw new Error('صيغة الصورة غير صالحة');
  const mime = m[1].toLowerCase();
  const bin = atob(m[2]);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  // السيرفر بيحدد مجلد الصور بالامتداد (png/jpg فقط) — الصيغ الأخرى بتتحوّل لـ JPEG في resizeImage
  const ext = mime === 'image/jpeg' || mime === 'image/jpg' ? 'jpg' : 'png';
  return new File([bytes], `${baseName}.${ext}`, { type: mime });
}

function uploadExamImage(file) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', UPLOAD_URL);
    xhr.onload = () => {
      let data = {};
      try { data = JSON.parse(xhr.responseText); } catch (e) { /* ردّ غير JSON */ }
      if (xhr.status >= 200 && xhr.status < 300 && data.fileName) resolve(data.fileName);
      else reject(new Error(data.error || data.message || `فشل رفع الصورة (${xhr.status})`));
    };
    xhr.onerror = () => reject(new Error('خطأ في الاتصال أثناء رفع الصورة'));
    xhr.ontimeout = () => reject(new Error('انتهت مهلة الرفع'));
    const fd = new FormData();
    fd.append('file', file);
    fd.append('type', 'exam_image'); // صلاحية can_create_exam
    xhr.send(fd);
  });
}

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch (e) {
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand('copy');
      document.body.removeChild(ta);
      return ok;
    } catch (e2) {
      return false;
    }
  }
}

const SCHEMA_PREVIEW = `{
  "questions": [
    {
      "type": "mcq",
      "text": "نص السؤال",
      "options": ["اختيار 1", "اختيار 2", "اختيار 3", "اختيار 4"],
      "correct_index": 0,
      "explanation": "شرح اختياري (أو null)",
      "image": null
    },
    {
      "type": "essay",
      "text": "نص السؤال المقالي",
      "max_score": 5,
      "model_answer": "الإجابة النموذجية",
      "image": "data:image/png;base64,...."
    }
  ]
}`;

// ============================================================
// 🧩 المكوّن
// ============================================================
export default function ExamJsonImport({ existingCount = 0, onImport, onClose }) {
  const [tab, setTab] = useState('guide');         // 'guide' | 'file'
  const [step, setStep] = useState('input');       // 'input' | 'preview' | 'uploading'
  const [text, setText] = useState('');
  const [fileName, setFileName] = useState('');
  const [error, setError] = useState('');
  const [rows, setRows] = useState([]);
  const [mode, setMode] = useState('append');      // 'append' | 'replace'
  const [copied, setCopied] = useState('');
  const [up, setUp] = useState({ done: 0, total: 0, failed: [] });

  const rowsRef = useRef([]);
  const modeRef = useRef('append');
  const uploadedRef = useRef({});
  const mountedRef = useRef(true);
  rowsRef.current = rows;
  modeRef.current = mode;

  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

  const flashCopied = (label) => {
    setCopied(label);
    setTimeout(() => { if (mountedRef.current) setCopied(''); }, 1800);
  };

  const onCopyPrompt = async () => { if (await copyText(AI_PROMPT)) flashCopied('prompt'); };
  const onCopySchema = async () => { if (await copyText(SCHEMA_PREVIEW)) flashCopied('schema'); };

  const downloadExample = () => {
    const blob = new Blob([JSON.stringify(EXAMPLE_JSON, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'exam-questions-example.json';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const onPickFile = (e) => {
    const f = e.target.files && e.target.files[0];
    if (!f) return;
    if (f.size > 60 * 1024 * 1024) { setError('حجم الملف أكبر من 60 ميجا.'); return; }
    const reader = new FileReader();
    reader.onload = () => { setText(String(reader.result || '')); setFileName(f.name); setError(''); };
    reader.onerror = () => setError('تعذر قراءة الملف.');
    reader.readAsText(f, 'utf-8');
    e.target.value = '';
  };

  const analyze = () => {
    setError('');
    try {
      const parsed = parseExamJson(text);
      setRows(parsed);
      setStep('preview');
    } catch (e) {
      setError(e.message || 'تعذر قراءة الـ JSON');
    }
  };

  const updateRow = (key, patch) => setRows((rs) => rs.map((r) => (r.key === key ? { ...r, ...patch } : r)));
  const updateOption = (key, i, val) => setRows((rs) => rs.map((r) => (r.key === key ? { ...r, options: r.options.map((o, j) => (j === i ? val : o)) } : r)));
  const removeRow = (key) => setRows((rs) => rs.filter((r) => r.key !== key));
  const removeInvalid = () => setRows((rs) => rs.filter((r) => !rowProblem(r)));

  const validRows = rows.filter((r) => !rowProblem(r));
  const invalidCount = rows.length - validRows.length;
  const imagesCount = validRows.filter((r) => r.imageSrc).length;

  const finish = () => {
    const out = rowsRef.current
      .filter((r) => !rowProblem(r))
      .map((r) => ({
        id: null,
        text: r.text.trim(),
        image: (r.imageSrc && uploadedRef.current[r.key]) || null,
        questionType: r.type,
        maxScore: r.type === 'essay' ? Number(r.maxScore) : 1,
        modelAnswer: r.type === 'essay' ? (r.modelAnswer || '') : '',
        explanation: r.type === 'mcq' ? (r.explanation || '') : '',
        options: r.type === 'mcq' ? r.options.map((o) => String(o).trim()) : [],
        correctIndex: r.type === 'mcq' ? r.correctIndex : 0,
      }));
    onImport(out, modeRef.current);
  };

  const uploadAll = async (list) => {
    setStep('uploading');
    setUp({ done: 0, total: list.length, failed: [] });
    let next = 0;
    let done = 0;
    const failed = [];

    const worker = async () => {
      while (next < list.length) {
        const r = list[next++];
        try {
          const file = dataUriToFile(r.imageSrc, `import_${r.key}`);
          const ready = await resizeImage(file);
          if (ready.size > SERVER_MAX_BYTES) throw new Error('الصورة ما زالت أكبر من 10 ميجا بعد التصغير');
          uploadedRef.current[r.key] = await uploadExamImage(ready);
        } catch (e) {
          failed.push({ key: r.key, label: (r.text || '').slice(0, 40), error: e.message || 'فشل الرفع' });
        }
        done += 1;
        if (mountedRef.current) setUp((u) => ({ ...u, done }));
      }
    };

    await Promise.all(Array.from({ length: Math.min(3, list.length) }, worker));
    if (!mountedRef.current) return;
    if (failed.length === 0) finish();
    else setUp({ done: list.length, total: list.length, failed });
  };

  const confirm = () => {
    if (validRows.length === 0) return;
    const needUpload = validRows.filter((r) => r.imageSrc && !uploadedRef.current[r.key]);
    if (needUpload.length === 0) finish();
    else uploadAll(needUpload);
  };

  const retryFailed = () => {
    const keys = new Set(up.failed.map((f) => f.key));
    uploadAll(rowsRef.current.filter((r) => keys.has(r.key)));
  };

  const busy = step === 'uploading' && up.done < up.total;
  const total = (mode === 'append' ? existingCount : 0) + validRows.length;

  return (
    <div className="ei-overlay" onClick={busy ? undefined : onClose}>
      <div className="ei-box" onClick={(e) => e.stopPropagation()}>
        <div className="ei-head">
          <h3>استيراد أسئلة من JSON</h3>
          <button type="button" className="ei-x" onClick={onClose} disabled={busy} aria-label="إغلاق">×</button>
        </div>

        {/* ───────────── الإدخال ───────────── */}
        {step === 'input' && (
          <>
            <div className="ei-tabs">
              <button type="button" className={`ei-tab ${tab === 'guide' ? 'on' : ''}`} onClick={() => setTab('guide')}>1) التعليمات والبرومبت</button>
              <button type="button" className={`ei-tab ${tab === 'file' ? 'on' : ''}`} onClick={() => setTab('file')}>2) رفع الملف / لصق JSON</button>
            </div>

            {tab === 'guide' && (
              <div className="ei-guide">
                <ol className="ei-steps">
                  <li>انسخ <b>البرومبت الجاهز</b> بالأسفل.</li>
                  <li>الصقه في أي AI (ChatGPT / Gemini / Claude ...) وأرفق معاه المحتوى أو الملف اللي عايز تعمل منه أسئلة.</li>
                  <li>الـ AI هيرجّع JSON — انسخه كما هو (أو احفظه كملف <code>.json</code>).</li>
                  <li>ارجع هنا للتبويب <b>«رفع الملف / لصق JSON»</b> وارفعه، وراجع المعاينة قبل الإضافة.</li>
                </ol>

                <div className="ei-block-title">
                  <span>البرومبت الجاهز للـ AI</span>
                  <button type="button" className="ei-btn small" onClick={onCopyPrompt}>{copied === 'prompt' ? 'تم النسخ' : 'نسخ البرومبت'}</button>
                </div>
                <textarea className="ei-prompt" readOnly value={AI_PROMPT} rows={9} onFocus={(e) => e.target.select()} />

                <div className="ei-block-title">
                  <span>شكل ملف الـ JSON</span>
                  <span className="ei-row-btns">
                    <button type="button" className="ei-btn small" onClick={onCopySchema}>{copied === 'schema' ? 'تم النسخ' : 'نسخ الشكل'}</button>
                    <button type="button" className="ei-btn small" onClick={downloadExample}>تحميل ملف مثال</button>
                  </span>
                </div>
                <pre className="ei-schema" dir="ltr">{SCHEMA_PREVIEW}</pre>

                <ul className="ei-notes">
                  <li><b>type</b>: <code>mcq</code> (اختياري) أو <code>essay</code> (مقالي).</li>
                  <li><b>correct_index</b>: موضع الإجابة الصحيحة داخل <code>options</code> ويبدأ من <b>0</b>.</li>
                  <li><b>essay</b>: <code>max_score</code> = الدرجة العظمى، و<code>model_answer</code> = الإجابة النموذجية اللي بتظهر للطالب.</li>
                  <li><b>image</b> (اختياري): صورة <b>Base64</b> بالشكل <code>data:image/png;base64,...</code> (PNG / JPG / WEBP). بتتصغّر وتترفع تلقائياً. لتحويل صورة لـ Base64 استخدم أي موقع «Image to Base64». الروابط (http) غير مدعومة.</li>
                  <li>الأسئلة بتتضاف للمحرر فقط للمراجعة — لازم تضغط <b>«حفظ وإنهاء»</b> بعدها.</li>
                </ul>

                <div className="ei-actions end">
                  <button type="button" className="ei-btn primary" onClick={() => setTab('file')}>عندي الملف جاهز ←</button>
                </div>
              </div>
            )}

            {tab === 'file' && (
              <div className="ei-file">
                <label className="ei-drop">
                  <input type="file" accept=".json,.txt,application/json,text/plain" onChange={onPickFile} hidden />
                  <span>اختر ملف JSON{fileName ? ` — ${fileName}` : ''}</span>
                </label>
                <p className="ei-hint">أو الصق ناتج الـ AI مباشرة (حتى لو فيه ```json في أوله):</p>
                <textarea
                  className="ei-text"
                  rows={12}
                  dir="ltr"
                  value={text}
                  onChange={(e) => { setText(e.target.value); setFileName(''); }}
                  placeholder='{ "questions": [ ... ] }'
                />
                {error && <div className="ei-error">{error}</div>}
                <div className="ei-actions">
                  <button type="button" className="ei-btn" onClick={() => setTab('guide')}>→ التعليمات</button>
                  <button type="button" className="ei-btn primary" onClick={analyze} disabled={!text.trim()}>معاينة ←</button>
                </div>
              </div>
            )}
          </>
        )}

        {/* ───────────── المعاينة ───────────── */}
        {step === 'preview' && (
          <>
            <div className="ei-summary">
              <span className="ok">{validRows.length} سؤال صالح</span>
              {imagesCount > 0 && <span className="img">{imagesCount} صورة</span>}
              {invalidCount > 0 && (
                <span className="bad">
                  {invalidCount} ناقص
                  <button type="button" className="ei-link" onClick={removeInvalid}>حذف الناقص</button>
                </span>
              )}
            </div>

            <div className="ei-list">
              {rows.length === 0 && <div className="ei-empty">لا توجد أسئلة.</div>}
              {rows.map((r, i) => {
                const problem = rowProblem(r);
                return (
                  <div key={r.key} className={`ei-card ${problem ? 'invalid' : ''}`}>
                    <div className="ei-card-head">
                      <span className="num">{i + 1}</span>
                      <span className={`badge ${r.type}`}>{r.type === 'essay' ? 'مقالي' : 'اختياري'}</span>
                      <button type="button" className="ei-del" title="حذف السؤال" onClick={() => removeRow(r.key)} aria-label="حذف السؤال"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><polyline points="3 6 5 6 21 6" /><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" /></svg></button>
                    </div>

                    <textarea className="ei-q" rows={2} value={r.text} onChange={(e) => updateRow(r.key, { text: e.target.value })} placeholder="نص السؤال" />

                    {r.imageSrc && (
                      <div className="ei-thumb">
                        <img src={r.imageSrc} alt="" loading="lazy" />
                        <button type="button" onClick={() => updateRow(r.key, { imageSrc: null })}>إزالة الصورة</button>
                      </div>
                    )}

                    {r.type === 'mcq' ? (
                      <div className="ei-opts">
                        {r.options.map((o, j) => (
                          <label key={j} className={`ei-opt ${r.correctIndex === j ? 'correct' : ''}`}>
                            <input type="radio" name={`c-${r.key}`} checked={r.correctIndex === j} onChange={() => updateRow(r.key, { correctIndex: j })} />
                            <input className="ei-opt-text" value={o} onChange={(e) => updateOption(r.key, j, e.target.value)} />
                          </label>
                        ))}
                        {r.explanation && <div className="ei-expl">الشرح: {r.explanation}</div>}
                      </div>
                    ) : (
                      <div className="ei-essay">
                        <label>الدرجة العظمى
                          <input type="number" min="0" step="0.5" value={r.maxScore} onChange={(e) => updateRow(r.key, { maxScore: e.target.value })} />
                        </label>
                        <textarea rows={2} value={r.modelAnswer} onChange={(e) => updateRow(r.key, { modelAnswer: e.target.value })} placeholder="الإجابة النموذجية (تظهر للطالب)" />
                      </div>
                    )}

                    {problem && <div className="ei-problem">{problem}</div>}
                    {r.warnings.map((w, k) => <div key={k} className="ei-warnline">{w}</div>)}
                  </div>
                );
              })}
            </div>

            <div className="ei-mode">
              <label><input type="radio" name="ei-mode" checked={mode === 'append'} onChange={() => setMode('append')} /> إضافة إلى الأسئلة الحالية ({existingCount})</label>
              <label><input type="radio" name="ei-mode" checked={mode === 'replace'} onChange={() => setMode('replace')} /> استبدال كل الأسئلة الحالية</label>
              {mode === 'replace' && existingCount > 0 && <div className="ei-warn">الأسئلة الحالية ({existingCount}) هتتشال من المحرر وتتحذف عند الحفظ.</div>}
              <div className="ei-hint">إجمالي الأسئلة في الامتحان بعد الإضافة: <b>{total}</b></div>
            </div>

            <div className="ei-actions">
              <button type="button" className="ei-btn" onClick={() => setStep('input')}>→ رجوع</button>
              <button type="button" className="ei-btn primary" onClick={confirm} disabled={validRows.length === 0}>
                {imagesCount > 0 ? `رفع الصور وإضافة ${validRows.length} سؤال` : `إضافة ${validRows.length} سؤال للمحرر`}
              </button>
            </div>
            <p className="ei-hint small">الأسئلة تُضاف للمحرر فقط — اضغط «حفظ وإنهاء» في المحرر لتثبيتها.</p>
          </>
        )}

        {/* ───────────── رفع الصور ───────────── */}
        {step === 'uploading' && (
          <div className="ei-upload">
            <p className="ei-hint">جاري تصغير ورفع الصور… ({up.done}/{up.total})</p>
            <div className="ei-bar"><div className="ei-fill" style={{ width: `${up.total ? Math.round((up.done / up.total) * 100) : 0}%` }} /></div>

            {!busy && up.failed.length > 0 && (
              <>
                <div className="ei-error">فشل رفع {up.failed.length} صورة:</div>
                <ul className="ei-failed">
                  {up.failed.map((f) => <li key={f.key}><b>{f.label || 'سؤال'}…</b> — {f.error}</li>)}
                </ul>
                <div className="ei-actions">
                  <button type="button" className="ei-btn" onClick={() => finish()}>إضافة الأسئلة بدون الصور الفاشلة</button>
                  <button type="button" className="ei-btn primary" onClick={retryFailed}>إعادة محاولة الفاشل</button>
                </div>
              </>
            )}
          </div>
        )}
      </div>

      <style jsx>{`
        .ei-overlay { position: fixed; inset: 0; z-index: 10001; background: rgba(0,0,0,0.75); display: flex; justify-content: center; align-items: center; backdrop-filter: blur(4px); }
        .ei-box { background: var(--bg-surface); width: 96%; max-width: 860px; max-height: 94vh; overflow-y: auto; border-radius: 16px; border: 1px solid var(--border-accent); padding: 18px 22px; box-sizing: border-box; }
        .ei-head { display: flex; justify-content: space-between; align-items: center; border-bottom: 1px solid var(--border); padding-bottom: 12px; margin-bottom: 12px; }
        .ei-head h3 { margin: 0; color: var(--gold); font-size: 1.1rem; }
        .ei-x { background: var(--bg-elevated); border: 1px solid var(--border); color: var(--text-secondary); width: 30px; height: 30px; border-radius: 8px; cursor: pointer; }
        .ei-tabs { display: flex; gap: 8px; margin-bottom: 14px; flex-wrap: wrap; }
        .ei-tab { flex: 1; min-width: 160px; background: var(--bg-elevated); border: 1px solid var(--border); color: var(--text-secondary); padding: 9px 12px; border-radius: 10px; cursor: pointer; font-family: inherit; font-weight: bold; }
        .ei-tab.on { border-color: var(--gold); color: var(--gold); background: rgba(212,175,55,0.08); }
        .ei-steps { margin: 0 0 14px; padding-inline-start: 22px; color: var(--text-secondary); line-height: 1.9; font-size: 0.92rem; }
        .ei-block-title { display: flex; justify-content: space-between; align-items: center; gap: 8px; flex-wrap: wrap; margin: 12px 0 6px; color: var(--text-primary); font-weight: bold; font-size: 0.92rem; }
        .ei-row-btns { display: flex; gap: 6px; flex-wrap: wrap; }
        .ei-prompt, .ei-text { width: 100%; box-sizing: border-box; background: var(--bg-base); border: 1px solid var(--border); color: var(--text-primary); padding: 10px 12px; border-radius: 10px; font-family: inherit; font-size: 0.82rem; line-height: 1.6; resize: vertical; }
        .ei-text:focus, .ei-prompt:focus { border-color: var(--gold); outline: none; }
        .ei-schema { background: var(--bg-base); border: 1px solid var(--border); border-radius: 10px; padding: 10px 12px; margin: 0; color: var(--text-secondary); font-size: 0.78rem; white-space: pre-wrap; text-align: left; overflow-x: auto; }
        .ei-notes { margin: 12px 0 0; padding-inline-start: 20px; color: var(--text-secondary); font-size: 0.85rem; line-height: 1.8; }
        .ei-notes code, .ei-steps code { background: var(--bg-elevated); padding: 1px 6px; border-radius: 5px; font-size: 0.8rem; color: var(--gold); }
        .ei-drop { display: block; border: 2px dashed var(--border-accent); border-radius: 12px; padding: 18px; text-align: center; color: var(--gold); cursor: pointer; font-weight: bold; background: var(--bg-elevated); }
        .ei-drop:hover { background: rgba(212,175,55,0.08); }
        .ei-hint { color: var(--text-secondary); font-size: 0.88rem; margin: 10px 0 6px; line-height: 1.7; }
        .ei-hint.small { font-size: 0.78rem; color: var(--text-muted); margin-top: 8px; }
        .ei-error { background: rgba(239,68,68,0.1); border: 1px solid rgba(239,68,68,0.35); color: #ef4444; padding: 9px 12px; border-radius: 8px; margin-top: 10px; font-size: 0.86rem; line-height: 1.6; }
        .ei-actions { display: flex; justify-content: space-between; gap: 10px; margin-top: 14px; flex-wrap: wrap; }
        .ei-actions.end { justify-content: flex-end; }
        .ei-btn { background: var(--bg-elevated); color: var(--text-secondary); border: 1px solid var(--border); padding: 9px 16px; border-radius: 8px; cursor: pointer; font-family: inherit; font-weight: bold; }
        .ei-btn.small { padding: 5px 10px; font-size: 0.78rem; }
        .ei-btn.primary { background: var(--gold); border-color: var(--gold); color: #1a1a1a; }
        .ei-btn:disabled, .ei-x:disabled { opacity: 0.5; cursor: not-allowed; }
        .ei-summary { display: flex; gap: 16px; align-items: center; margin-bottom: 10px; font-weight: bold; flex-wrap: wrap; }
        .ei-summary .ok { color: #22c55e; }
        .ei-summary .img { color: var(--text-secondary); }
        .ei-summary .bad { color: #ef4444; display: flex; gap: 10px; align-items: center; }
        .ei-link { background: none; border: none; color: #ef4444; text-decoration: underline; cursor: pointer; font-family: inherit; font-size: 0.85rem; }
        .ei-list { max-height: 50vh; overflow-y: auto; display: flex; flex-direction: column; gap: 10px; padding: 2px; }
        .ei-empty { text-align: center; color: var(--text-muted); padding: 20px; }
        .ei-card { border: 1px solid var(--border); border-radius: 12px; padding: 10px 12px; background: var(--bg-base); }
        .ei-card.invalid { border-color: rgba(239,68,68,0.55); background: rgba(239,68,68,0.06); }
        .ei-card-head { display: flex; align-items: center; gap: 8px; margin-bottom: 6px; }
        .num { color: var(--text-muted); font-size: 0.8rem; font-weight: bold; min-width: 24px; }
        .badge { font-size: 0.7rem; padding: 2px 8px; border-radius: 6px; font-weight: bold; }
        .badge.mcq { background: rgba(59,130,246,0.15); color: #60a5fa; }
        .badge.essay { background: rgba(245,158,11,0.15); color: #f59e0b; }
        .ei-del { margin-inline-start: auto; background: none; border: none; cursor: pointer; color: var(--text-muted); padding: 4px 6px; border-radius: 6px; }
        .ei-del:hover { color: #ef4444; background: rgba(239,68,68,0.12); }
        .ei-q, .ei-essay textarea { width: 100%; box-sizing: border-box; background: var(--bg-elevated); border: 1px solid var(--border); color: var(--text-primary); padding: 8px 10px; border-radius: 8px; font-family: inherit; resize: vertical; }
        .ei-q:focus, .ei-essay textarea:focus, .ei-opt-text:focus { border-color: var(--gold); outline: none; }
        .ei-thumb { display: flex; align-items: center; gap: 10px; margin: 8px 0; }
        .ei-thumb img { max-height: 70px; max-width: 120px; border-radius: 8px; border: 1px solid var(--border); background: #fff; object-fit: contain; }
        .ei-thumb button { background: none; border: none; color: #ef4444; cursor: pointer; font-family: inherit; font-size: 0.78rem; }
        .ei-opts { display: flex; flex-direction: column; gap: 6px; margin-top: 8px; }
        .ei-opt { display: flex; align-items: center; gap: 8px; padding: 4px 8px; border: 1px solid var(--border); border-radius: 8px; cursor: pointer; }
        .ei-opt.correct { border-color: rgba(34,197,94,0.6); background: rgba(34,197,94,0.08); }
        .ei-opt-text { flex: 1; background: transparent; border: 1px solid transparent; color: var(--text-primary); padding: 5px 6px; border-radius: 6px; font-family: inherit; }
        .ei-expl { color: var(--text-muted); font-size: 0.78rem; margin-top: 2px; }
        .ei-essay { display: flex; flex-direction: column; gap: 8px; margin-top: 8px; color: var(--text-secondary); font-size: 0.85rem; }
        .ei-essay label { display: flex; align-items: center; gap: 8px; }
        .ei-essay input[type=number] { width: 80px; background: var(--bg-elevated); border: 1px solid var(--border); color: var(--text-primary); padding: 5px 8px; border-radius: 6px; font-family: inherit; }
        .ei-problem { color: #ef4444; font-size: 0.8rem; margin-top: 6px; }
        .ei-warnline { color: #f59e0b; font-size: 0.76rem; margin-top: 4px; }
        .ei-mode { margin-top: 14px; display: flex; flex-direction: column; gap: 8px; color: var(--text-secondary); }
        .ei-mode label { display: flex; gap: 8px; align-items: center; cursor: pointer; }
        .ei-warn { background: rgba(245,158,11,0.12); border: 1px solid rgba(245,158,11,0.35); color: #f59e0b; padding: 8px 12px; border-radius: 8px; font-size: 0.85rem; }
        .ei-bar { height: 10px; background: var(--bg-elevated); border-radius: 8px; overflow: hidden; border: 1px solid var(--border); }
        .ei-fill { height: 100%; background: var(--gold); transition: width 0.2s; }
        .ei-failed { margin: 8px 0 0; padding-inline-start: 20px; color: var(--text-secondary); font-size: 0.82rem; line-height: 1.7; max-height: 30vh; overflow: auto; }
      `}</style>
    </div>
  );
}
