import {normalizeArabicSearch} from './arabic';

export interface TeacherMatchCandidate {
  uid: string;
  displayName: string;
  driveFolderName?: string;
  driveFolderId?: string;
}

const HONORIFIC_PREFIXES = [
  'الاستاذ',
  'استاذ',
  'الاستاذه',
  'استاذه',
  'الأستاذ',
  'أستاذ',
  'الأستاذة',
  'أستاذة',
  'الدكتور',
  'دكتور',
  'الدكتوره',
  'دكتوره',
  'الدكتورة',
  'دكتورة',
  'المهندس',
  'مهندس',
  'المهندسه',
  'مهندسه',
  'المعلم',
  'معلم',
  'المعلمه',
  'معلمه',
  'الشيخ',
  'شيخ',
  'مستر',
  'ميس',
  'مس',
  'ابله',
  'أبلة',
  'أبله',
  'ابلة',
  'mr',
  'mrs',
  'ms',
  'miss',
  'dr',
  'eng',
  'prof',
  'teacher',
];

/**
 * Normalizes an Arabic/Latin teacher name or Drive folder name for resilient matching:
 * - Removes tashkeel/tatweel, unifies alef/taa marbuta/yaa via normalizeArabicSearch
 * - Strips common separators (`_`, `-`, `/`, `.`) and leading honorifics (`أ/`, `مستر`, `أستاذ`, `د/`, etc.)
 */
export function normalizeTeacherMatchKey(raw?: string | null): string {
  if (!raw) return '';
  let text = String(raw).trim();
  if (!text) return '';

  // Remove short slash/dot prefixes like "أ/", "أ.", "م/", "د/", "م."
  text = text.replace(/^(?:[أإآادم]|mr|mrs|ms|dr|eng)\s*[/.\-\\:_]+\s*/iu, '');

  // Replace common folder separators with spaces
  text = text.replace(/[_\-\\/.:()[\]{}]+/g, ' ');

  let normalized = normalizeArabicSearch(text);
  if (!normalized) return '';

  // Iteratively strip leading honorific words (e.g. "أستاذ محمد", "مستر أحمد", "أ محمد")
  let changed = true;
  let guard = 0;
  while (changed && guard < 4) {
    changed = false;
    guard += 1;
    const parts = normalized.split(' ').filter(Boolean);
    if (parts.length <= 1) break;
    const first = parts[0];
    if (
      first === 'ا' ||
      first === 'م' ||
      first === 'د' ||
      HONORIFIC_PREFIXES.some((p) => normalizeArabicSearch(p) === first)
    ) {
      parts.shift();
      normalized = parts.join(' ');
      changed = true;
    }
  }

  return normalized.trim();
}

export type TeacherMatchMethod = 'folder_id' | 'folder_name' | 'display_name' | 'none';

export interface TeacherMatchResult<T extends TeacherMatchCandidate> {
  teacher: T | null;
  method: TeacherMatchMethod;
}

/**
 * Matches a Drive folder (by folder ID and/or folder name) against platform teacher accounts.
 * Priority:
 *   1. Exact `driveFolderId` match
 *   2. Normalized `driveFolderName` match
 *   3. Normalized `displayName` match (stripping Arabic honorifics & spelling differences)
 */
export function matchTeacherFromFolder<T extends TeacherMatchCandidate>(
  candidates: T[],
  folderName?: string | null,
  folderId?: string | null,
): TeacherMatchResult<T> {
  if (!Array.isArray(candidates) || candidates.length === 0) {
    return {teacher: null, method: 'none'};
  }

  const cleanFolderId = (folderId || '').trim();
  if (cleanFolderId) {
    const byId = candidates.find((c) => (c.driveFolderId || '').trim() === cleanFolderId);
    if (byId) return {teacher: byId, method: 'folder_id'};
  }

  const rawFolderName = (folderName || '').trim();
  if (!rawFolderName) {
    return {teacher: null, method: 'none'};
  }

  // Exact trimmed match on configured driveFolderName first
  const exactFolderName = candidates.find(
    (c) => (c.driveFolderName || '').trim() && c.driveFolderName!.trim() === rawFolderName,
  );
  if (exactFolderName) return {teacher: exactFolderName, method: 'folder_name'};

  // Exact trimmed match on displayName
  const exactDisplay = candidates.find((c) => c.displayName.trim() === rawFolderName);
  if (exactDisplay) return {teacher: exactDisplay, method: 'display_name'};

  const targetKey = normalizeTeacherMatchKey(rawFolderName);
  if (!targetKey) return {teacher: null, method: 'none'};

  // Normalized match on configured driveFolderName
  const normFolderMatches = candidates.filter((c) => {
    if (!c.driveFolderName?.trim()) return false;
    return normalizeTeacherMatchKey(c.driveFolderName) === targetKey;
  });
  if (normFolderMatches.length === 1) {
    return {teacher: normFolderMatches[0], method: 'folder_name'};
  }

  // Normalized match on displayName
  const normDisplayMatches = candidates.filter(
    (c) => normalizeTeacherMatchKey(c.displayName) === targetKey,
  );
  if (normDisplayMatches.length === 1) {
    return {teacher: normDisplayMatches[0], method: 'display_name'};
  }

  return {teacher: null, method: 'none'};
}
