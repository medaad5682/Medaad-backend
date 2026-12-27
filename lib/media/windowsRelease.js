// lib/media/windowsRelease.js
// ===================================================================
// 🪟 نسخة الويندوز على الـ VPS نفسه (بديل bunnyStorage)
// ===================================================================
// الملف بيتحط يدوياً (scp / rsync) في:   <مجلد المشروع>/storage/windows/
// واسمه بيتسجّل في app_versions.file_path (صف windows) من لوحة السوبر أدمن.
//
// القاعدة: الـ API ممنوع يقرأ أي حاجة غير ملف واحد جوه المجلد ده.
//   1) مفيش أي مدخل من المستخدم (query / path) بيحدد الملف — الاسم جاي من الداتابيز بس
//   2) الاسم لازم يعدّي regex صارم: اسم مسطّح + امتداد من (zip/exe/msi/msix)
//   3) المسار الحقيقي (realpath) لازم يكون جوه storage/windows، والملف نفسه
//      لازم يكون ملف عادي مش symlink
// أي فشل في أي خطوة = null (نفس النتيجة سواء الملف مش موجود أو الاسم مش آمن).
// ===================================================================

import fs from 'fs';
import path from 'path';

// المسار الثابت العام اللي صفحة /download والتطبيق بيفتحوه
export const WINDOWS_DOWNLOAD_PATH = '/api/windows/public/download';

const RELEASE_DIR = ['storage', 'windows'];

// حرف/رقم في الأول، بعدين حروف/أرقام/نقطة/شرطة/underscore فقط، وامتداد من القائمة البيضاء
const FILENAME_REGEX = /^[A-Za-z0-9][A-Za-z0-9._-]{0,119}\.(zip|exe|msi|msix)$/i;

/** هل الاسم اسم ملف ويندوز مسطّح ومسموح؟ (لا يفحص وجود الملف) */
export function isValidWindowsFilename(name) {
  return typeof name === 'string' && FILENAME_REGEX.test(name) && !name.includes('..');
}

/**
 * ينضّف اسم الملف اللي جاي من جهاز الأدمن: يشيل أي مسار، المسافات → "-"، ويحذف الحروف غير المسموحة.
 * يرجّع null لو الناتج مش اسم صالح (مثلاً اسم عربي بالكامل أو امتداد غير مدعوم).
 */
export function sanitizeWindowsFilename(raw) {
  if (typeof raw !== 'string') return null;
  const n = path.basename(raw.replace(/\\/g, '/'))
    .normalize('NFKD')
    .trim()
    .replace(/\s+/g, '-')
    .replace(/[^A-Za-z0-9._-]/g, '')
    .replace(/\.{2,}/g, '.')
    .replace(/^[^A-Za-z0-9]+/, '');
  return isValidWindowsFilename(n) ? n : null;
}

/**
 * مجلد النسخ + مجلد الرفع المؤقت (بيتعملوا لو مش موجودين). المؤقت جوّه المجلد الأول
 * عشان الـ rename يبقى atomic (نفس الـ filesystem)، ومحدش بيقدّم منه ملفات (الاسم بيبدأ بنقطة + مجلد فرعي).
 */
export function ensureWindowsReleaseDirs() {
  const base = path.join(process.cwd(), ...RELEASE_DIR);
  fs.mkdirSync(base, { recursive: true });
  const baseDir = fs.realpathSync(base);
  const tmpDir = path.join(baseDir, '.uploads');
  fs.mkdirSync(tmpDir, { recursive: true, mode: 0o700 });
  return { baseDir, tmpDir };
}

/**
 * يرجّع بيانات الملف لو آمن وموجود، وإلا null.
 * @returns {{ name: string, filePath: string, size: number, mtimeMs: number, ext: string, contentType: string } | null}
 */
export function resolveWindowsRelease(fileName) {
  if (!isValidWindowsFilename(fileName)) return null;

  try {
    const baseDir = fs.realpathSync(path.join(process.cwd(), ...RELEASE_DIR));
    const candidate = path.join(baseDir, fileName);

    // ممنوع الـ symlink نهائياً (حتى لو بيشاور على ملف جوه المجلد)
    if (fs.lstatSync(candidate).isSymbolicLink()) return null;

    const realFile = fs.realpathSync(candidate);
    if (path.dirname(realFile) !== baseDir) return null; // لازم يكون مباشرة جوه المجلد، مش مجلد فرعي

    const st = fs.statSync(realFile);
    if (!st.isFile() || st.size === 0) return null;

    const ext = path.extname(fileName).slice(1).toLowerCase();
    return {
      name: fileName,
      filePath: realFile,
      size: st.size,
      mtimeMs: st.mtimeMs,
      ext,
      contentType: ext === 'zip' ? 'application/zip' : 'application/octet-stream',
    };
  } catch {
    return null; // غير موجود / لا صلاحية → نفس النتيجة
  }
}

/** 1536000 → "1.5 MB" */
export function formatFileSize(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return null;
  const units = ['B', 'KB', 'MB', 'GB'];
  let i = 0;
  let n = bytes;
  while (n >= 1024 && i < units.length - 1) { n /= 1024; i += 1; }
  return `${n >= 100 || i === 0 ? Math.round(n) : n.toFixed(1)} ${units[i]}`;
}
