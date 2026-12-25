export type UsageOpKind = 'reads' | 'writes' | 'realtime' | 'errors' | 'cacheHits';

export interface HourlyBucket {
  hour: number; // 0-23 in America/Los_Angeles (Firestore billing timezone)
  reads: number;
  writes: number;
  realtime: number;
  errors: number;
  cacheHits: number;
}

export interface DailyUsageRecord {
  dateKey: string; // YYYY-MM-DD in America/Los_Angeles
  hours: Record<number, HourlyBucket>;
  totals: {
    reads: number;
    writes: number;
    realtime: number;
    errors: number;
    cacheHits: number;
  };
  bySource: Record<string, number>;
}

interface StoredUsageState {
  version: number;
  days: Record<string, DailyUsageRecord>;
  quotaExhaustedAtMs: number;
  lastErrorMessage: string;
}

const STORAGE_KEY = 'manasa_firestore_usage_v1';
const STORAGE_VERSION = 1;
const MAX_DAYS_KEPT = 7;
const QUOTA_COOLDOWN_MS = 3 * 60 * 1000; // Pause auto-retries for 3 min after a 429 error
const PT_TIMEZONE = 'America/Los_Angeles';

export const FREE_TIER_LIMITS = {
  reads: 50_000,
  writes: 40_000,
  realtime: 50_000,
} as const;

export const QUOTA_EVENT_NAME = 'manasa:firestore-quota-change';

function getPacificParts(date: Date = new Date()): {
  dateKey: string;
  hour: number;
  minute: number;
  second: number;
} {
  try {
    const formatter = new Intl.DateTimeFormat('en-US', {
      timeZone: PT_TIMEZONE,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    });
    const parts = formatter.formatToParts(date);
    const map: Record<string, string> = {};
    for (const part of parts) {
      map[part.type] = part.value;
    }
    const year = map.year || String(date.getUTCFullYear());
    const month = map.month || String(date.getUTCMonth() + 1).padStart(2, '0');
    const day = map.day || String(date.getUTCDate()).padStart(2, '0');
    const hour = Math.min(23, Math.max(0, Number(map.hour ?? date.getUTCHours()) % 24));
    const minute = Math.min(59, Math.max(0, Number(map.minute ?? date.getUTCMinutes())));
    const second = Math.min(59, Math.max(0, Number(map.second ?? date.getUTCSeconds())));
    return {dateKey: `${year}-${month}-${day}`, hour, minute, second};
  } catch {
    // Fallback to fixed UTC-8 (PST) if Intl timezone is unsupported on an old WebView
    const pst = new Date(date.getTime() - 8 * 3600 * 1000);
    const y = pst.getUTCFullYear();
    const m = String(pst.getUTCMonth() + 1).padStart(2, '0');
    const d = String(pst.getUTCDate()).padStart(2, '0');
    return {
      dateKey: `${y}-${m}-${d}`,
      hour: pst.getUTCHours(),
      minute: pst.getUTCMinutes(),
      second: pst.getUTCSeconds(),
    };
  }
}

export function getPacificDateKey(date: Date = new Date()): string {
  return getPacificParts(date).dateKey;
}

export function getPacificHour(date: Date = new Date()): number {
  return getPacificParts(date).hour;
}

export function getMsUntilNextPacificMidnight(now: Date = new Date()): number {
  const {hour, minute, second} = getPacificParts(now);
  const elapsedSec = hour * 3600 + minute * 60 + second;
  const remainingSec = Math.max(0, 86_400 - elapsedSec);
  return remainingSec * 1000;
}

export function formatPacificClock(date: Date = new Date()): string {
  try {
    return new Intl.DateTimeFormat('ar-EG', {
      timeZone: PT_TIMEZONE,
      weekday: 'short',
      day: 'numeric',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    }).format(date);
  } catch {
    const p = getPacificParts(date);
    return `${p.dateKey} ${String(p.hour).padStart(2, '0')}:${String(p.minute).padStart(2, '0')}`;
  }
}

export function formatEgyptClock(date: Date = new Date()): string {
  try {
    return new Intl.DateTimeFormat('ar-EG', {
      timeZone: 'Africa/Cairo',
      weekday: 'short',
      day: 'numeric',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    }).format(date);
  } catch {
    return date.toLocaleTimeString('ar-EG');
  }
}

export function formatPacificHourLabel(hour: number): string {
  const h = ((hour % 24) + 24) % 24;
  if (h === 0) return '12ص';
  if (h < 12) return `${h}ص`;
  if (h === 12) return '12م';
  return `${h - 12}م`;
}

function emptyDay(dateKey: string): DailyUsageRecord {
  return {
    dateKey,
    hours: {},
    totals: {reads: 0, writes: 0, realtime: 0, errors: 0, cacheHits: 0},
    bySource: {},
  };
}

let memoryState: StoredUsageState | null = null;
let saveTimer: number | null = null;
const listeners = new Set<() => void>();

function loadState(): StoredUsageState {
  if (memoryState) return memoryState;
  const fallback: StoredUsageState = {
    version: STORAGE_VERSION,
    days: {},
    quotaExhaustedAtMs: 0,
    lastErrorMessage: '',
  };
  if (typeof window === 'undefined') {
    memoryState = fallback;
    return fallback;
  }
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) {
      memoryState = fallback;
      return fallback;
    }
    const parsed = JSON.parse(raw) as Partial<StoredUsageState>;
    if (parsed.version !== STORAGE_VERSION || !parsed.days || typeof parsed.days !== 'object') {
      memoryState = fallback;
      return fallback;
    }
    memoryState = {
      version: STORAGE_VERSION,
      days: parsed.days,
      quotaExhaustedAtMs: typeof parsed.quotaExhaustedAtMs === 'number' ? parsed.quotaExhaustedAtMs : 0,
      lastErrorMessage: typeof parsed.lastErrorMessage === 'string' ? parsed.lastErrorMessage : '',
    };
  } catch {
    memoryState = fallback;
  }
  return memoryState;
}

function pruneOldDays(state: StoredUsageState): void {
  const keys = Object.keys(state.days).sort();
  if (keys.length <= MAX_DAYS_KEPT) return;
  const toDelete = keys.slice(0, keys.length - MAX_DAYS_KEPT);
  for (const k of toDelete) {
    delete state.days[k];
  }
}

function notifyListeners(): void {
  for (const cb of listeners) {
    try {
      cb();
    } catch {
      // ignore listener errors
    }
  }
}

function persistNow(state: StoredUsageState): void {
  if (typeof window === 'undefined') return;
  try {
    pruneOldDays(state);
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    // ignore storage quota errors on restricted devices
  }
}

function scheduleSave(): void {
  if (typeof window === 'undefined') return;
  if (saveTimer !== null) return;
  saveTimer = window.setTimeout(() => {
    saveTimer = null;
    persistNow(loadState());
    notifyListeners();
  }, 1500);
}

let storageListenerAttached = false;
function ensureStorageListener(): void {
  if (storageListenerAttached || typeof window === 'undefined') return;
  storageListenerAttached = true;
  window.addEventListener('storage', (event) => {
    if (event.key !== STORAGE_KEY) return;
    memoryState = null;
    loadState();
    notifyListeners();
  });
}

export function recordFirestoreUsage(
  kind: UsageOpKind,
  count: number,
  source?: string,
): void {
  const safeCount = Math.max(0, Math.round(Number(count) || 0));
  if (safeCount <= 0) return;

  const state = loadState();
  const {dateKey, hour} = getPacificParts();
  let day = state.days[dateKey];
  if (!day) {
    day = emptyDay(dateKey);
    state.days[dateKey] = day;
  }
  let bucket = day.hours[hour];
  if (!bucket) {
    bucket = {hour, reads: 0, writes: 0, realtime: 0, errors: 0, cacheHits: 0};
    day.hours[hour] = bucket;
  }
  bucket[kind] += safeCount;
  day.totals[kind] += safeCount;
  if (source && kind !== 'cacheHits') {
    const cleanSource = source.slice(0, 48);
    day.bySource[cleanSource] = (day.bySource[cleanSource] || 0) + safeCount;
  }
  scheduleSave();
}

export function recordSnapshotUsage(
  snap: {metadata?: {fromCache?: boolean}; docChanges: () => unknown[]},
  source: string,
): void {
  const changes = snap.docChanges().length;
  if (snap.metadata?.fromCache) {
    recordFirestoreUsage('cacheHits', changes || 1, source);
  } else {
    // Only bill real server updates (empty confirmation costs 1 min read in Firestore)
    recordFirestoreUsage('realtime', changes > 0 ? changes : 1, source);
  }
}

export function isQuotaErrorMessage(err: unknown): boolean {
  const text = err instanceof Error ? err.message : String(err || '');
  const lower = text.toLowerCase();
  return (
    lower.includes('resource-exhausted') ||
    lower.includes('resource_exhausted') ||
    lower.includes('quota exceeded') ||
    lower.includes('quota limit exceeded') ||
    lower.includes('429')
  );
}

export function markQuotaExhausted(message?: string): void {
  const state = loadState();
  state.quotaExhaustedAtMs = Date.now();
  state.lastErrorMessage = String(message || 'Quota limit exceeded (429 RESOURCE_EXHAUSTED)').slice(0, 240);
  recordFirestoreUsage('errors', 1, 'quota_429');
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
      window.dispatchEvent(
        new CustomEvent(QUOTA_EVENT_NAME, {
          detail: {exhausted: true, message: state.lastErrorMessage, at: state.quotaExhaustedAtMs},
        }),
      );
    } catch {
      // ignore
    }
  }
  notifyListeners();
}

export function clearQuotaExhausted(): void {
  const state = loadState();
  if (!state.quotaExhaustedAtMs && !state.lastErrorMessage) return;
  state.quotaExhaustedAtMs = 0;
  state.lastErrorMessage = '';
  scheduleSave();
  if (typeof window !== 'undefined') {
    try {
      window.dispatchEvent(new CustomEvent(QUOTA_EVENT_NAME, {detail: {exhausted: false}}));
    } catch {
      // ignore
    }
  }
}

export function isQuotaExhaustedNow(): boolean {
  const state = loadState();
  if (!state.quotaExhaustedAtMs) return false;
  return Date.now() - state.quotaExhaustedAtMs < QUOTA_COOLDOWN_MS;
}

export function getUsageSnapshot(): {
  todayKey: string;
  availableDays: string[];
  days: Record<string, DailyUsageRecord>;
  quotaExhausted: boolean;
  quotaExhaustedAtMs: number;
  lastErrorMessage: string;
} {
  const state = loadState();
  const todayKey = getPacificDateKey();
  const keySet = new Set(Object.keys(state.days));
  keySet.add(todayKey);
  const availableDays = Array.from(keySet).sort().reverse();
  return {
    todayKey,
    availableDays,
    days: state.days,
    quotaExhausted: isQuotaExhaustedNow(),
    quotaExhaustedAtMs: state.quotaExhaustedAtMs,
    lastErrorMessage: state.lastErrorMessage,
  };
}

export function getDayHourlySeries(dateKey: string): HourlyBucket[] {
  const state = loadState();
  const day = state.days[dateKey];
  const rows: HourlyBucket[] = [];
  for (let h = 0; h < 24; h++) {
    const existing = day?.hours?.[h];
    rows.push(
      existing
        ? {...existing}
        : {hour: h, reads: 0, writes: 0, realtime: 0, errors: 0, cacheHits: 0},
    );
  }
  return rows;
}

export function subscribeUsageUpdates(cb: () => void): () => void {
  ensureStorageListener();
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
  };
}

export function refreshUsageFromStorage(): ReturnType<typeof getUsageSnapshot> {
  if (typeof window !== 'undefined') {
    if (saveTimer !== null) {
      window.clearTimeout(saveTimer);
      saveTimer = null;
      if (memoryState) {
        persistNow(memoryState);
      }
    } else if (memoryState) {
      // Merge any newer cross-tab writes safely without dropping local in-flight counts
      try {
        const raw = window.localStorage.getItem(STORAGE_KEY);
        if (raw) {
          const parsed = JSON.parse(raw) as Partial<StoredUsageState>;
          if (parsed.version === STORAGE_VERSION && parsed.days && typeof parsed.days === 'object') {
            for (const [dayKey, remoteDay] of Object.entries(parsed.days)) {
              const localDay = memoryState.days[dayKey];
              if (!localDay) {
                memoryState.days[dayKey] = remoteDay;
                continue;
              }
              const rTotal =
                (remoteDay.totals?.reads || 0) +
                (remoteDay.totals?.writes || 0) +
                (remoteDay.totals?.realtime || 0) +
                (remoteDay.totals?.errors || 0);
              const lTotal =
                (localDay.totals?.reads || 0) +
                (localDay.totals?.writes || 0) +
                (localDay.totals?.realtime || 0) +
                (localDay.totals?.errors || 0);
              if (rTotal > lTotal) {
                memoryState.days[dayKey] = remoteDay;
              }
            }
            if ((parsed.quotaExhaustedAtMs || 0) > memoryState.quotaExhaustedAtMs) {
              memoryState.quotaExhaustedAtMs = parsed.quotaExhaustedAtMs || 0;
              memoryState.lastErrorMessage = parsed.lastErrorMessage || '';
            }
          }
        }
      } catch {
        // keep current memoryState on parse error
      }
    } else {
      loadState();
    }
  }
  notifyListeners();
  return getUsageSnapshot();
}

export function clearUsageHistory(): void {
  if (saveTimer !== null && typeof window !== 'undefined') {
    window.clearTimeout(saveTimer);
    saveTimer = null;
  }
  memoryState = {
    version: STORAGE_VERSION,
    days: {},
    quotaExhaustedAtMs: 0,
    lastErrorMessage: '',
  };
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.removeItem(STORAGE_KEY);
    } catch {
      // ignore
    }
  }
  notifyListeners();
}
