const OFFLINE_CACHE_NAME = 'study-offline-files-v1';
const OFFLINE_META_KEY = 'study_offline_files_meta_v1';

export interface OfflineFileMeta {
  id: string;
  url: string;
  title: string;
  savedAt: number;
  sizeBytes?: number;
}

export function getOfflineFilesMeta(): OfflineFileMeta[] {
  try {
    const raw = localStorage.getItem(OFFLINE_META_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? (parsed as OfflineFileMeta[]) : [];
  } catch {
    return [];
  }
}

function saveOfflineFilesMeta(list: OfflineFileMeta[]): void {
  try {
    localStorage.setItem(OFFLINE_META_KEY, JSON.stringify(list));
  } catch {
    // ignore storage quota errors
  }
}

export function isOfflineSupported(): boolean {
  return typeof window !== 'undefined' && 'caches' in window;
}

export function isFileCachedLocally(id: string): boolean {
  return getOfflineFilesMeta().some((m) => m.id === id);
}

export function getCachedFileIdsSet(): Set<string> {
  return new Set(getOfflineFilesMeta().map((m) => m.id));
}

export function canAttemptOfflineCache(url: string): boolean {
  if (!url) return false;
  // Google Drive preview links cannot be fetched via CORS into Cache API
  if (/drive\.google\.com|docs\.google\.com/i.test(url)) return false;
  return true;
}

export async function cacheFileOffline(params: {
  id: string;
  url: string;
  title: string;
}): Promise<{ok: boolean; reason?: 'unsupported' | 'external_drive' | 'cors' | 'error'}> {
  if (!isOfflineSupported()) return {ok: false, reason: 'unsupported'};
  if (!canAttemptOfflineCache(params.url)) return {ok: false, reason: 'external_drive'};

  try {
    const cache = await caches.open(OFFLINE_CACHE_NAME);
    const response = await fetch(params.url, {mode: 'cors', credentials: 'same-origin'});
    if (!response.ok) {
      return {ok: false, reason: 'error'};
    }
    const clone = response.clone();
    const blob = await response.blob();
    await cache.put(params.url, clone);

    const existing = getOfflineFilesMeta().filter((m) => m.id !== params.id);
    saveOfflineFilesMeta([
      {
        id: params.id,
        url: params.url,
        title: params.title,
        savedAt: Date.now(),
        sizeBytes: blob.size,
      },
      ...existing,
    ]);
    return {ok: true};
  } catch (err) {
    console.warn('Offline cache failed:', err);
    return {ok: false, reason: 'cors'};
  }
}

export async function removeOfflineFile(id: string, url?: string): Promise<void> {
  const list = getOfflineFilesMeta();
  const target = list.find((m) => m.id === id);
  const targetUrl = url || target?.url;
  saveOfflineFilesMeta(list.filter((m) => m.id !== id));

  if (!isOfflineSupported() || !targetUrl) return;
  try {
    const cache = await caches.open(OFFLINE_CACHE_NAME);
    await cache.delete(targetUrl);
  } catch {
    // ignore cache deletion error
  }
}

export async function getOfflineFileBlobUrl(url: string): Promise<string | null> {
  if (!isOfflineSupported() || !url) return null;
  try {
    const cache = await caches.open(OFFLINE_CACHE_NAME);
    const match = await cache.match(url);
    if (!match) return null;
    const blob = await match.blob();
    return URL.createObjectURL(blob);
  } catch {
    return null;
  }
}
