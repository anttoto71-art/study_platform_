const BOOKMARKS_KEY = 'study_platform_bookmarks_v1';
const RECENT_FILE_KEY = 'study_platform_recent_file_v1';
const DRAFT_PREFIX = 'study_platform_draft_v1_';
const THEME_KEY = 'study_platform_theme_v1';
const PRACTICE_COUNT_KEY = 'study_platform_practice_completed_v1';

export interface SavedBookmark {
  id: string;
  title: string;
  category: string;
  gradeId: number;
  subject: string;
  savedAt: number;
}

export interface RecentFileRef {
  id: string;
  title: string;
  category: string;
  gradeId: number;
  openedAt: number;
}

function safeRead<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function safeWrite(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // ignore storage quota errors
  }
}

export function getBookmarks(): SavedBookmark[] {
  return safeRead<SavedBookmark[]>(BOOKMARKS_KEY, []);
}

export function toggleBookmark(item: Omit<SavedBookmark, 'savedAt'>): SavedBookmark[] {
  const list = getBookmarks();
  const exists = list.some((b) => b.id === item.id);
  const next = exists ? list.filter((b) => b.id !== item.id) : [{...item, savedAt: Date.now()}, ...list].slice(0, 60);
  safeWrite(BOOKMARKS_KEY, next);
  return next;
}

export function getRecentFile(): RecentFileRef | null {
  return safeRead<RecentFileRef | null>(RECENT_FILE_KEY, null);
}

export function setRecentFile(ref: Omit<RecentFileRef, 'openedAt'>): void {
  safeWrite(RECENT_FILE_KEY, {...ref, openedAt: Date.now()});
}

export function getLocalDraft(examId: string): Record<string, string> {
  return safeRead<Record<string, string>>(DRAFT_PREFIX + examId, {});
}

export function setLocalDraft(examId: string, answers: Record<string, string>): void {
  safeWrite(DRAFT_PREFIX + examId, answers);
}

export function clearLocalDraft(examId: string): void {
  try {
    localStorage.removeItem(DRAFT_PREFIX + examId);
  } catch {
    // ignore
  }
}

export function getStoredTheme(): 'light' | 'dark' {
  try {
    const v = localStorage.getItem(THEME_KEY);
    return v === 'dark' ? 'dark' : 'light';
  } catch {
    return 'light';
  }
}

export function setStoredTheme(theme: 'light' | 'dark'): void {
  try {
    localStorage.setItem(THEME_KEY, theme);
  } catch {
    // ignore
  }
}

export function getPracticeCompletedCount(): number {
  return safeRead<number>(PRACTICE_COUNT_KEY, 0);
}

export function incrementPracticeCompleted(delta: number): number {
  const next = getPracticeCompletedCount() + delta;
  safeWrite(PRACTICE_COUNT_KEY, next);
  return next;
}

const SELECTED_SUBJECT_KEY = 'study_platform_selected_subject_v1';

export function getStoredSubject(): string {
  try {
    return localStorage.getItem(SELECTED_SUBJECT_KEY) || 'all';
  } catch {
    return 'all';
  }
}

export function setStoredSubject(subject: string): void {
  try {
    localStorage.setItem(SELECTED_SUBJECT_KEY, subject || 'all');
  } catch {
    // ignore
  }
}
