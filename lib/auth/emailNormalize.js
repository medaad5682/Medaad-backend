// lib/auth/emailNormalize.js
// تنضيف الإيميل من الحروف المخفية (RLM/LRM/bidi/zero-width) اللي بتيجي من كيبورد عربي أو copy-paste،
// وهي اللي كانت بتحوّل gmail.com إلى دومين punycode غلط (xn--com-...) فيرفضه سيرفر الإيميل.

// حروف تحكم/مخفية: ZWSP..RLM (200B-200F)، bidi (202A-202E, 2066-2069)، 2060-2064، BOM، soft-hyphen، ALM
const INVISIBLE_RE = /[\u00AD\u061C\u180E\u200B-\u200F\u202A-\u202E\u2060-\u2064\u2066-\u2069\uFEFF]/g;

export const EMAIL_REGEX = /^[A-Za-z0-9._%+\-]+@[A-Za-z0-9\-]+(\.[A-Za-z0-9\-]+)*\.[A-Za-z]{2,}$/;

export function normalizeEmail(value) {
  return String(value ?? '')
    .normalize('NFKC')            // ＠ العريضة -> @ ... إلخ
    .replace(INVISIBLE_RE, '')
    .replace(/\s+/g, '')
    .replace(/[^\x00-\x7F]/g, '') // أي حرف غير ASCII متبقي (زي ğ) يتشال
    .toLowerCase();
}
