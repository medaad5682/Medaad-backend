// 🪟 نسخة Windows من flashcardAccess.js — نفس منطق الموبايل بالحرف، الفرق
// الوحيد إنها بتنادي checkUserAccessWindows بدل checkUserAccess (الموبايل).
// isCourseOwnerUser معاد استخدامها من النسخة الأصلية مباشرة (عامة تمامًا،
// لا تعتمد على authHelper خالص).
import { supabase } from '../core/supabaseClient';
import { checkUserAccessWindows } from '../auth/authHelperWindows';
import { isCourseOwnerUser } from './flashcardAccess';

const SAFE_FILENAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,199}$/;
const MAX_DECKS_CHECKED = 20;

export async function checkFlashcardImageAccessWindows(req, filename) {
  if (typeof filename !== 'string' || !SAFE_FILENAME.test(filename)) {
    return { referenced: false, allowed: false };
  }

  const { data: rows, error } = await supabase
    .from('flashcards')
    .select('deck_id, flashcard_decks!inner(id, is_active, subjects!inner(courses!inner(teacher_id)))')
    .or(`front_image_file_id.eq.${filename},back_image_file_id.eq.${filename}`)
    .limit(200);

  if (error) {
    console.error('⚠️ [flashcardAccessWindows] image lookup failed:', error.message);
    return { referenced: true, allowed: false };
  }
  if (!rows || rows.length === 0) return { referenced: false, allowed: false };

  const decks = new Map();
  for (const r of rows) {
    const d = r.flashcard_decks;
    if (d && !decks.has(d.id)) {
      decks.set(d.id, { id: d.id, is_active: d.is_active !== false, teacherId: d.subjects?.courses?.teacher_id ?? null });
    }
  }
  const list = [...decks.values()].slice(0, MAX_DECKS_CHECKED);

  let identityChecked = false;
  for (const deck of list) {
    if (!deck.is_active) {
      if (!identityChecked) {
        identityChecked = true;
        if (!(await checkUserAccessWindows(req))) return { referenced: true, allowed: false };
      }
      const owner = await isCourseOwnerUser(req.headers['x-user-id'], deck.teacherId);
      if (!owner) continue;
    }
    if (await checkUserAccessWindows(req, deck.id, 'flashcard_deck')) {
      return { referenced: true, allowed: true };
    }
  }
  return { referenced: true, allowed: false };
}
