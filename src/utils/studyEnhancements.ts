import {normalizeArabicSearch} from './arabic';

// ---------------------------------------------------------------------------
// 1. Daily Study Plan (persisted per calendar day)
// ---------------------------------------------------------------------------
const DAILY_PLAN_KEY = 'study_platform_daily_plan_v1';

export interface DailyPlanState {
  date: string;
  customDone: Record<string, boolean>;
}

function getTodayKey(): string {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function getDailyPlanState(): DailyPlanState {
  const today = getTodayKey();
  try {
    const raw = localStorage.getItem(DAILY_PLAN_KEY);
    if (!raw) return {date: today, customDone: {}};
    const parsed = JSON.parse(raw) as Partial<DailyPlanState>;
    if (parsed.date !== today) return {date: today, customDone: {}};
    return {
      date: today,
      customDone: parsed.customDone && typeof parsed.customDone === 'object' ? parsed.customDone : {},
    };
  } catch {
    return {date: today, customDone: {}};
  }
}

export function toggleDailyPlanTask(taskId: string): DailyPlanState {
  const cur = getDailyPlanState();
  const next: DailyPlanState = {
    date: cur.date,
    customDone: {...cur.customDone, [taskId]: !cur.customDone[taskId]},
  };
  try {
    localStorage.setItem(DAILY_PLAN_KEY, JSON.stringify(next));
  } catch {
    // ignore quota
  }
  return next;
}

// ---------------------------------------------------------------------------
// 2. Spaced Repetition Schedule (SM-2 lite) for Practice Mistake Logs
// ---------------------------------------------------------------------------
const SR_KEY = 'study_platform_sr_schedule_v1';

export interface SpacedRepetitionEntry {
  mistakeId: string;
  intervalDays: number;
  reps: number;
  nextReviewAtMs: number;
  lastReviewedAtMs: number;
}

function readSrMap(): Record<string, SpacedRepetitionEntry> {
  try {
    const raw = localStorage.getItem(SR_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, SpacedRepetitionEntry>;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function writeSrMap(map: Record<string, SpacedRepetitionEntry>): void {
  try {
    localStorage.setItem(SR_KEY, JSON.stringify(map));
  } catch {
    // ignore
  }
}

export function getSrEntry(mistakeId: string): SpacedRepetitionEntry | null {
  const map = readSrMap();
  return map[mistakeId] || null;
}

export function recordSrReview(mistakeId: string, passed: boolean): SpacedRepetitionEntry {
  const map = readSrMap();
  const prev = map[mistakeId];
  const now = Date.now();
  const dayMs = 24 * 60 * 60 * 1000;

  let reps = prev ? prev.reps : 0;
  let intervalDays = 1;
  if (passed) {
    reps += 1;
    if (reps === 1) intervalDays = 1;
    else if (reps === 2) intervalDays = 3;
    else if (reps === 3) intervalDays = 7;
    else intervalDays = 14;
  } else {
    reps = 0;
    intervalDays = 1;
  }

  const entry: SpacedRepetitionEntry = {
    mistakeId,
    intervalDays,
    reps,
    nextReviewAtMs: now + intervalDays * dayMs,
    lastReviewedAtMs: now,
  };
  map[mistakeId] = entry;
  writeSrMap(map);
  return entry;
}

export function isSrDueToday(mistakeId: string, nowMs = Date.now()): boolean {
  const entry = getSrEntry(mistakeId);
  if (!entry) return true;
  return entry.nextReviewAtMs <= nowMs;
}

export function getSrStageLabel(mistakeId: string): {label: string; tone: 'new' | 'due' | 'scheduled'} {
  const entry = getSrEntry(mistakeId);
  if (!entry) return {label: 'جديد للمراجعة', tone: 'new'};
  if (entry.nextReviewAtMs <= Date.now()) return {label: 'مستحق اليوم', tone: 'due'};
  const daysLeft = Math.max(1, Math.ceil((entry.nextReviewAtMs - Date.now()) / (24 * 60 * 60 * 1000)));
  return {label: `المراجعة القادمة خلال ${daysLeft} يوم`, tone: 'scheduled'};
}

// ---------------------------------------------------------------------------
// 3. Bookmark Collections (Custom Folders for Saved Library Files)
// ---------------------------------------------------------------------------
const COLLECTIONS_KEY = 'study_platform_bookmark_collections_v1';

export interface BookmarkCollection {
  id: string;
  name: string;
  itemIds: string[];
  createdAt: number;
}

export function getBookmarkCollections(): BookmarkCollection[] {
  try {
    const raw = localStorage.getItem(COLLECTIONS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as BookmarkCollection[];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function saveBookmarkCollections(list: BookmarkCollection[]): void {
  try {
    localStorage.setItem(COLLECTIONS_KEY, JSON.stringify(list.slice(0, 20)));
  } catch {
    // ignore
  }
}

export function createBookmarkCollection(name: string): BookmarkCollection[] {
  const clean = name.trim().slice(0, 40);
  if (!clean) return getBookmarkCollections();
  const list = getBookmarkCollections();
  const next: BookmarkCollection[] = [
    ...list,
    {id: `col_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`, name: clean, itemIds: [], createdAt: Date.now()},
  ];
  saveBookmarkCollections(next);
  return next;
}

export function deleteBookmarkCollection(collectionId: string): BookmarkCollection[] {
  const next = getBookmarkCollections().filter((c) => c.id !== collectionId);
  saveBookmarkCollections(next);
  return next;
}

export function toggleItemInCollection(collectionId: string, itemId: string): BookmarkCollection[] {
  const next = getBookmarkCollections().map((c) => {
    if (c.id !== collectionId) return c;
    const exists = c.itemIds.includes(itemId);
    return {
      ...c,
      itemIds: exists ? c.itemIds.filter((id) => id !== itemId) : [itemId, ...c.itemIds].slice(0, 120),
    };
  });
  saveBookmarkCollections(next);
  return next;
}

// ---------------------------------------------------------------------------
// 4. Notification Preferences & Quiet Hours
// ---------------------------------------------------------------------------
const NOTIF_PREFS_KEY = 'study_platform_notif_prefs_v1';

export interface NotificationPrefs {
  new_exam: boolean;
  live_session: boolean;
  reply_mention: boolean;
  print_order: boolean;
  announcement: boolean;
  manual_grade: boolean;
  ai_graded: boolean;
  quietHoursEnabled: boolean;
  quietStartHour: number; // 0-23
  quietEndHour: number; // 0-23
}

export const DEFAULT_NOTIF_PREFS: NotificationPrefs = {
  new_exam: true,
  live_session: true,
  reply_mention: true,
  print_order: true,
  announcement: true,
  manual_grade: true,
  ai_graded: true,
  quietHoursEnabled: false,
  quietStartHour: 22,
  quietEndHour: 7,
};

export function getNotificationPrefs(): NotificationPrefs {
  try {
    const raw = localStorage.getItem(NOTIF_PREFS_KEY);
    if (!raw) return {...DEFAULT_NOTIF_PREFS};
    const parsed = JSON.parse(raw) as Partial<NotificationPrefs>;
    return {...DEFAULT_NOTIF_PREFS, ...parsed};
  } catch {
    return {...DEFAULT_NOTIF_PREFS};
  }
}

export function saveNotificationPrefs(prefs: NotificationPrefs): void {
  try {
    localStorage.setItem(NOTIF_PREFS_KEY, JSON.stringify(prefs));
  } catch {
    // ignore
  }
}

export function isQuietHoursNow(date = new Date()): boolean {
  const prefs = getNotificationPrefs();
  if (!prefs.quietHoursEnabled) return false;
  const h = date.getHours();
  const start = prefs.quietStartHour;
  const end = prefs.quietEndHour;
  if (start === end) return false;
  return start < end ? h >= start && h < end : h >= start || h < end;
}

export function isNotificationTypeEnabled(type?: string): boolean {
  if (!type) return true;
  const prefs = getNotificationPrefs();
  if (type in prefs && typeof prefs[type as keyof NotificationPrefs] === 'boolean') {
    return Boolean(prefs[type as keyof NotificationPrefs]);
  }
  return true;
}

// ---------------------------------------------------------------------------
// 5. Duplicate Question Detector (Arabic-normalized)
// ---------------------------------------------------------------------------
export interface DuplicateGroup<T extends {id: string; prompt: string}> {
  key: string;
  items: T[];
}

export function findDuplicateQuestions<T extends {id: string; prompt: string}>(
  items: T[],
): DuplicateGroup<T>[] {
  const buckets = new Map<string, T[]>();
  for (const item of items) {
    const key = normalizeArabicSearch(item.prompt).replace(/[^\p{L}\p{N}\s]/gu, '').replace(/\s+/g, ' ').trim();
    if (key.length < 8) continue;
    const arr = buckets.get(key) || [];
    arr.push(item);
    buckets.set(key, arr);
  }
  const dupes: DuplicateGroup<T>[] = [];
  for (const [key, list] of buckets.entries()) {
    if (list.length > 1) {
      dupes.push({key, items: list});
    }
  }
  return dupes;
}

// ---------------------------------------------------------------------------
// 6. Real Milestone Badges Calculator
// ---------------------------------------------------------------------------
export interface StudentBadge {
  id: string;
  title: string;
  description: string;
  unlocked: boolean;
  progressLabel: string;
  tone: 'blue' | 'emerald' | 'amber' | 'violet' | 'rose';
}

export function computeStudentBadges(stats: {
  attemptsCount: number;
  avgScore: number;
  bestScore: number;
  masteredMistakesCount: number;
  bookmarksCount: number;
  streakDays: number;
}): StudentBadge[] {
  return [
    {
      id: 'first_exam',
      title: 'أول خطوة',
      description: 'أكمل أول امتحان إلكتروني على المنصة.',
      unlocked: stats.attemptsCount >= 1,
      progressLabel: `${Math.min(1, stats.attemptsCount)}/1 امتحان`,
      tone: 'blue',
    },
    {
      id: 'exam_marathon',
      title: 'مثابر الامتحانات',
      description: 'أكمل 10 امتحانات إلكترونية بنجاح.',
      unlocked: stats.attemptsCount >= 10,
      progressLabel: `${Math.min(10, stats.attemptsCount)}/10 امتحانات`,
      tone: 'violet',
    },
    {
      id: 'excellence',
      title: 'درجة التفوق',
      description: 'احصل على 90% أو أكثر في أحد الامتحانات.',
      unlocked: stats.bestScore >= 90,
      progressLabel: stats.bestScore > 0 ? `أعلى درجة: ${Math.round(stats.bestScore)}%` : 'لم تُسجل درجة بعد',
      tone: 'amber',
    },
    {
      id: 'consistent_high',
      title: 'مستوى ثابت ومميز',
      description: 'حافظ على متوسط عام 80%+ عبر 3 محاولات على الأقل.',
      unlocked: stats.attemptsCount >= 3 && stats.avgScore >= 80,
      progressLabel: `${Math.round(stats.avgScore)}% (${stats.attemptsCount} محاولات)`,
      tone: 'emerald',
    },
    {
      id: 'mistake_master',
      title: 'متقن الأخطاء',
      description: 'تدرّب وأتقن 5 أسئلة من قائمة أخطائك.',
      unlocked: stats.masteredMistakesCount >= 5,
      progressLabel: `${Math.min(5, stats.masteredMistakesCount)}/5 أسئلة`,
      tone: 'rose',
    },
    {
      id: 'streak_7',
      title: 'أسبوع التزام كامل',
      description: 'حافظ على سلسلة مذاكرة لمدة 7 أيام متواصلة.',
      unlocked: stats.streakDays >= 7,
      progressLabel: `${Math.min(7, stats.streakDays)}/7 أيام`,
      tone: 'amber',
    },
    {
      id: 'collector',
      title: 'مكتبتي الخاصة',
      description: 'احفظ 5 ملفات وملازم للمراجعة السريعة.',
      unlocked: stats.bookmarksCount >= 5,
      progressLabel: `${Math.min(5, stats.bookmarksCount)}/5 ملفات`,
      tone: 'blue',
    },
  ];
}
