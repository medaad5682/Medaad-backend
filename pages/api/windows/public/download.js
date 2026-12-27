// pages/api/windows/public/download.js
// ------------------------------------------------------------------
// 🪟 تحميل نسخة الويندوز — بيقدّم الملف مباشرة من الـ VPS (storage/windows/).
//
// أمان:
//  • ملف واحد بس: اسمه من app_versions.file_path (صف windows)، وبيعدّي على
//    lib/media/windowsRelease.js (regex صارم + مجلد ثابت + منع symlink / traversal).
//  • مفيش أي مدخل من الطلب (query / body / path) بيأثر على اختيار الملف.
//  • مفيش redirect ولا أي رابط مطلق في الرد → مفيش حاجة بتكشف عنوان السيرفر.
//  • بيدعم Range (استكمال التحميل) و HEAD و If-None-Match.
// ------------------------------------------------------------------
import fs from 'fs';
import { pipeline } from 'stream';
import { getAppVersionRow } from '../../../../lib/cache/appVersionCache';
import { resolveWindowsRelease } from '../../../../lib/media/windowsRelease';

// ملفات كبيرة: نلغي حد حجم الرد
export const config = {
  api: { responseLimit: false },
};

function notAvailable(res) {
  res.setHeader('Cache-Control', 'no-store');
  return res.status(404).json({ message: 'No Windows download available' });
}

// يرجّع: null (مفيش Range أو صيغة مش مدعومة → نبعت الملف كامل) | 'invalid' (416) | { start, end }
function parseRange(header, size) {
  if (!header) return null;
  const m = /^bytes=(\d*)-(\d*)$/.exec(String(header).trim()); // range واحد بس
  if (!m) return null;
  const [, s, e] = m;
  if (s === '' && e === '') return null;

  let start;
  let end;
  if (s === '') {                       // bytes=-500 → آخر 500 بايت
    const n = parseInt(e, 10);
    if (!n) return 'invalid';
    start = Math.max(size - n, 0);
    end = size - 1;
  } else {
    start = parseInt(s, 10);
    end = e === '' ? size - 1 : Math.min(parseInt(e, 10), size - 1);
  }
  if (start >= size || start > end) return 'invalid';
  return { start, end };
}

export default async function handler(req, res) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.setHeader('Allow', ['GET', 'HEAD']);
    return res.status(405).json({ message: 'Method not allowed' });
  }

  try {
    const { data, error } = await getAppVersionRow('windows');
    if (error || !data) return notAvailable(res);

    const release = resolveWindowsRelease(data.file_path); // 🔒 الاسم من الداتابيز فقط
    if (!release) return notAvailable(res);

    const etag = `"${release.size.toString(16)}-${Math.floor(release.mtimeMs).toString(16)}"`;
    const lastModified = new Date(release.mtimeMs).toUTCString();

    const baseHeaders = {
      'Content-Type': release.contentType,
      'Content-Disposition': `attachment; filename="${release.name}"`, // الاسم آمن ASCII بحكم الـ regex
      'Accept-Ranges': 'bytes',
      'Content-Encoding': 'identity',
      'ETag': etag,
      'Last-Modified': lastModified,
      'Cache-Control': 'public, max-age=60', // قصير: لما تبدّل الملف يظهر خلال دقيقة
    };

    // 304: المتصفح/الـ CDN عنده نفس النسخة
    if (req.headers['if-none-match'] === etag) {
      res.writeHead(304, { ETag: etag, 'Cache-Control': baseHeaders['Cache-Control'] });
      return res.end();
    }

    // If-Range: لو النسخة اتغيرت نتجاهل Range ونبعت الملف كامل
    const ifRange = req.headers['if-range'];
    const rangeAllowed = !ifRange || ifRange === etag || ifRange === lastModified;
    const range = rangeAllowed ? parseRange(req.headers.range, release.size) : null;

    if (range === 'invalid') {
      res.writeHead(416, { 'Content-Range': `bytes */${release.size}`, 'Cache-Control': 'no-store' });
      return res.end();
    }

    if (range) {
      res.writeHead(206, {
        ...baseHeaders,
        'Content-Range': `bytes ${range.start}-${range.end}/${release.size}`,
        'Content-Length': range.end - range.start + 1,
      });
    } else {
      res.writeHead(200, { ...baseHeaders, 'Content-Length': release.size });
    }

    if (req.method === 'HEAD') return res.end();

    const stream = fs.createReadStream(release.filePath, range ? { start: range.start, end: range.end } : undefined);
    pipeline(stream, res, () => { /* المستخدم قطع التحميل أو خلص — مفيش حاجة نعملها */ });
  } catch (err) {
    console.error('Windows download error:', err.message);
    if (!res.headersSent) {
      res.setHeader('Cache-Control', 'no-store');
      return res.status(500).json({ message: 'Internal server error' });
    }
    res.end();
  }
}
