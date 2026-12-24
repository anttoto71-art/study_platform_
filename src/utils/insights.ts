import type {TimestampLike} from '../types';

export function tsToMs(val?: TimestampLike | null): number {
  if (!val) return 0;
  if (typeof val.toMillis === 'function') return val.toMillis();
  if (typeof val.seconds === 'number') return val.seconds * 1000;
  return 0;
}

export function localDayKey(ms: number): string {
  const d = new Date(ms);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function computeStudyStreak(timestampsMs: number[]): {current: number; activeToday: boolean} {
  if (timestampsMs.length === 0) return {current: 0, activeToday: false};
  const daysSet = new Set(timestampsMs.filter((t) => t > 0).map(localDayKey));
  if (daysSet.size === 0) return {current: 0, activeToday: false};

  const today = new Date();
  today.setHours(12, 0, 0, 0);
  const todayKey = localDayKey(today.getTime());
  const activeToday = daysSet.has(todayKey);

  let streak = 0;
  const cursor = new Date(today);
  if (!activeToday) {
    cursor.setDate(cursor.getDate() - 1);
  }
  while (daysSet.has(localDayKey(cursor.getTime()))) {
    streak += 1;
    cursor.setDate(cursor.getDate() - 1);
  }
  return {current: streak, activeToday};
}

function hashSeed(str: string): number {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

export function seededShuffle<T>(items: T[], seedKey: string): T[] {
  const arr = [...items];
  let seed = hashSeed(seedKey) || 1;
  const rand = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}
