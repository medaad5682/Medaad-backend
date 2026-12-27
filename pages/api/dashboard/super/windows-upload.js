// pages/api/dashboard/super/windows-upload.js
// ------------------------------------------------------------------
// ⬆️ رفع نسخة الويندوز على الـ VPS (storage/windows/) — السوبر أدمن فقط.
//
// الرفع على دفعات صغيرة (4MB) عشان:
//   • يعدّي من ورا Bunny/أي proxy من غير ما يتعطّل على حد حجم أو مهلة طلب واحد
//   • لو النت قطع، المتصفح بيسأل السيرفر وصل لفين ويكمل من نفس النقطة
//
// كل الطلبات POST + ?action=
//   init    ?fileName=&size=      → يبدأ جلسة ويرجّع { uploadId, chunkSize, fileName }
//   status  ?id=                  → { received }
//   chunk   ?id=&offset=  (body = بايتات الدفعة) → { received }   (الدفعات لازم بالترتيب)
//   finish  ?id=                  → يتحقق (الحجم + نوع الملف) ويبدّل الملف atomic → { fileName, size, sha256 }
//   abort   ?id=                  → يمسح الجلسة
//
// أمان: الاسم بيتنضّف ويعدّي نفس regex بتاع التحميل، المسارات ثابتة (id هيكس 32 حرف)،
// الملف المؤقت في storage/windows/.uploads ومش بيتقدّم أبداً، وبيتطلب هيدر x-admin-upload
// (يجبر المتصفح يعمل preflight لو الطلب جاي من موقع تاني).
// ------------------------------------------------------------------
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { pipeline } from 'stream/promises';
import { requireSuperAdmin } from '../../../../lib/auth/dashboardHelper';
import { sanitizeWindowsFilename, ensureWindowsReleaseDirs } from '../../../../lib/media/windowsRelease';

export const config = {
  api: { bodyParser: false, responseLimit: false },
};

const CHUNK_SIZE = 4 * 1024 * 1024;
const MAX_BYTES = (Number(process.env.WINDOWS_UPLOAD_MAX_MB) || 1024) * 1024 * 1024; // الافتراضي 1GB
const ID_REGEX = /^[a-f0-9]{32}$/;
const activeChunks = new Set(); // يمنع دفعتين لنفس الجلسة في نفس الوقت

// أول بايتات الملف لازم تطابق نوعه (يمنع رفع ملف غريب بامتداد exe مثلاً)
const MAGIC = {
  zip: [Buffer.from([0x50, 0x4b, 0x03, 0x04])],
  msix: [Buffer.from([0x50, 0x4b, 0x03, 0x04])],
  exe: [Buffer.from([0x4d, 0x5a])],
  msi: [Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])],
};

function fail(res, status, error, extra = {}) {
  return res.status(status).json({ error, ...extra });
}

const partPath = (tmpDir, id) => path.join(tmpDir, `${id}.part`);
const metaPath = (tmpDir, id) => path.join(tmpDir, `${id}.json`);

function loadSession(tmpDir, id) {
  if (typeof id !== 'string' || !ID_REGEX.test(id)) return null;
  try {
    const meta = JSON.parse(fs.readFileSync(metaPath(tmpDir, id), 'utf8'));
    const received = fs.statSync(partPath(tmpDir, id)).size;
    return { meta, received };
  } catch {
    return null;
  }
}

function dropSession(tmpDir, id) {
  for (const f of [partPath(tmpDir, id), metaPath(tmpDir, id)]) {
    try { fs.unlinkSync(f); } catch { /* مش موجود */ }
  }
}

function dropAllSessions(tmpDir) {
  // جلسة رفع واحدة نشطة: أي جلسة قديمة/معلّقة بتتمسح عند البدء من جديد
  for (const f of fs.readdirSync(tmpDir)) {
    if (/^[a-f0-9]{32}\.(part|json)$/.test(f)) {
      try { fs.unlinkSync(path.join(tmpDir, f)); } catch { /* ignore */ }
    }
  }
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');

  if (req.method !== 'POST') {
    res.setHeader('Allow', ['POST']);
    return fail(res, 405, 'Method not allowed');
  }

  const auth = await requireSuperAdmin(req, res);
  if (auth?.error) return; // الرد اتبعت من requireSuperAdmin

  if (req.headers['x-admin-upload'] !== '1') return fail(res, 400, 'طلب غير صالح');

  const action = String(req.query.action || '');

  let dirs;
  try {
    dirs = ensureWindowsReleaseDirs();
  } catch (err) {
    console.error('windows-upload: cannot prepare dirs:', err.message);
    return fail(res, 500, 'تعذر تجهيز مجلد التخزين على السيرفر');
  }
  const { baseDir, tmpDir } = dirs;

  try {
    // ───────────── init ─────────────
    if (action === 'init') {
      const name = sanitizeWindowsFilename(String(req.query.fileName || ''));
      if (!name) {
        return fail(res, 400, 'اسم الملف غير صالح. استخدم حروف إنجليزية/أرقام/نقطة/شرطة فقط، وامتداد zip أو exe أو msi أو msix (غيّر اسم الملف وجرب تاني)');
      }
      const size = Number(req.query.size);
      if (!Number.isSafeInteger(size) || size <= 0) return fail(res, 400, 'حجم الملف غير صالح');
      if (size > MAX_BYTES) {
        return fail(res, 413, `الملف أكبر من الحد المسموح (${Math.floor(MAX_BYTES / 1024 / 1024)}MB). ممكن تزوده من متغير WINDOWS_UPLOAD_MAX_MB`);
      }

      // مساحة فاضية كفاية؟ (لو الدالة مش متاحة في نسخة Node بنكمل)
      try {
        const st = fs.statfsSync(baseDir);
        const free = st.bavail * st.bsize;
        if (free < size + 100 * 1024 * 1024) {
          return fail(res, 507, 'مفيش مساحة كفاية على السيرفر لرفع الملف ده');
        }
      } catch { /* statfs غير متاحة */ }

      dropAllSessions(tmpDir);

      const id = crypto.randomBytes(16).toString('hex');
      fs.writeFileSync(partPath(tmpDir, id), '', { flag: 'wx', mode: 0o600 });
      fs.writeFileSync(metaPath(tmpDir, id), JSON.stringify({ fileName: name, size, createdAt: Date.now() }), { mode: 0o600 });
      return res.status(200).json({ uploadId: id, chunkSize: CHUNK_SIZE, fileName: name });
    }

    // باقي الأوامر محتاجة جلسة
    const id = String(req.query.id || '');
    const session = loadSession(tmpDir, id);
    if (!session) return fail(res, 404, 'جلسة الرفع غير موجودة أو انتهت، ابدأ الرفع من جديد');
    const { meta } = session;

    // ───────────── status ─────────────
    if (action === 'status') {
      return res.status(200).json({ received: session.received, size: meta.size });
    }

    // ───────────── abort ─────────────
    if (action === 'abort') {
      dropSession(tmpDir, id);
      return res.status(200).json({ ok: true });
    }

    // ───────────── chunk ─────────────
    if (action === 'chunk') {
      const offset = Number(req.query.offset);
      const len = Number(req.headers['content-length']);
      if (!Number.isSafeInteger(offset) || offset < 0) return fail(res, 400, 'offset غير صالح');
      if (!Number.isSafeInteger(len) || len <= 0) return fail(res, 411, 'Content-Length مطلوب');
      if (len > CHUNK_SIZE) return fail(res, 413, 'الدفعة أكبر من الحد المسموح');

      // السيرفر عنده أكتر/أقل من اللي العميل فاكره → نرجّعله الموضع الصحيح
      if (offset !== session.received) {
        return fail(res, 409, 'موضع الدفعة غير مطابق', { received: session.received });
      }
      if (offset + len > meta.size) return fail(res, 413, 'البيانات أكبر من حجم الملف المعلن');

      if (activeChunks.has(id)) return fail(res, 409, 'فيه دفعة شغالة لنفس الجلسة', { received: session.received });
      activeChunks.add(id);
      try {
        await pipeline(req, fs.createWriteStream(partPath(tmpDir, id), { flags: 'a' }));
      } catch (err) {
        try { fs.truncateSync(partPath(tmpDir, id), offset); } catch { /* ignore */ }
        return fail(res, 400, 'انقطع رفع الدفعة', { received: offset });
      } finally {
        activeChunks.delete(id);
      }

      const now = fs.statSync(partPath(tmpDir, id)).size;
      if (now !== offset + len) {
        try { fs.truncateSync(partPath(tmpDir, id), offset); } catch { /* ignore */ }
        return fail(res, 400, 'حجم الدفعة المستلمة غير مطابق', { received: offset });
      }
      return res.status(200).json({ received: now });
    }

    // ───────────── finish ─────────────
    if (action === 'finish') {
      if (activeChunks.has(id)) return fail(res, 409, 'فيه دفعة لسه شغالة');
      if (session.received !== meta.size) {
        return fail(res, 400, 'الملف لسه ناقص', { received: session.received, size: meta.size });
      }

      const ext = path.extname(meta.fileName).slice(1).toLowerCase();
      const part = partPath(tmpDir, id);

      const fd = fs.openSync(part, 'r');
      let head;
      try {
        head = Buffer.alloc(8);
        fs.readSync(fd, head, 0, 8, 0);
      } finally {
        fs.closeSync(fd);
      }
      const okMagic = (MAGIC[ext] || []).some((m) => head.subarray(0, m.length).equals(m));
      if (!okMagic) {
        dropSession(tmpDir, id);
        return fail(res, 400, `محتوى الملف مش مطابق للامتداد .${ext} (الملف تالف أو نوعه غلط)`);
      }

      const hash = crypto.createHash('sha256');
      await pipeline(fs.createReadStream(part), hash);
      const sha256 = hash.digest('hex');

      fs.chmodSync(part, 0o644);
      fs.renameSync(part, path.join(baseDir, meta.fileName)); // atomic: التحميلات الجارية بتكمّل على الملف القديم
      try { fs.unlinkSync(metaPath(tmpDir, id)); } catch { /* ignore */ }

      console.log(`windows-upload: ${meta.fileName} (${meta.size} bytes) sha256=${sha256} by admin ${auth.user?.id}`);
      return res.status(200).json({ fileName: meta.fileName, size: meta.size, sha256 });
    }

    return fail(res, 400, 'action غير معروف');
  } catch (err) {
    console.error('windows-upload error:', err.message);
    if (!res.headersSent) return fail(res, 500, 'خطأ داخلي أثناء الرفع');
  }
}
