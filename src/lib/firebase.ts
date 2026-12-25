import {initializeApp} from 'firebase/app';
import {
  browserLocalPersistence,
  getAuth,
  GoogleAuthProvider,
  setPersistence,
} from 'firebase/auth';
import {
  doc,
  getDocFromServer,
  getFirestore,
  initializeFirestore,
  memoryLocalCache,
  persistentLocalCache,
  persistentMultipleTabManager,
  type Firestore,
} from 'firebase/firestore';
import {getStorage} from 'firebase/storage';
import firebaseConfig from '../../firebase-applet-config.json';
import {
  clearQuotaExhausted,
  isQuotaErrorMessage,
  markQuotaExhausted,
  recordFirestoreUsage,
} from '../utils/firestoreUsageTracker';

const customAuthDomain =
  typeof import.meta.env.VITE_AUTH_DOMAIN === 'string'
    ? import.meta.env.VITE_AUTH_DOMAIN.trim()
    : '';
const app = initializeApp(
  customAuthDomain
    ? {...firebaseConfig, authDomain: customAuthDomain}
    : firebaseConfig,
);

// Adaptive local cache: IndexedDB persistent multi-tab cache when supported, safe memory fallback for old WebViews
function initAdaptiveFirestore(): Firestore {
  const dbId = firebaseConfig.firestoreDatabaseId;
  if (typeof window !== 'undefined' && typeof indexedDB !== 'undefined') {
    try {
      return initializeFirestore(
        app,
        {
          localCache: persistentLocalCache({
            tabManager: persistentMultipleTabManager(),
          }),
        },
        dbId,
      );
    } catch (err) {
      console.warn('Persistent Firestore cache unavailable, falling back to memory cache:', err);
    }
  }
  try {
    return initializeFirestore(app, {localCache: memoryLocalCache()}, dbId);
  } catch {
    return getFirestore(app, dbId);
  }
}

// CRITICAL: pass explicit firestoreDatabaseId for Enterprise database instance
export const db = initAdaptiveFirestore();
export const auth = getAuth(app);
export const storage = getStorage(app);

// Persist auth session across tabs and installed PWA restarts until explicit manual logout.
export const authPersistenceReady: Promise<void> = setPersistence(
  auth,
  browserLocalPersistence,
).catch((err) => {
  console.error('Failed to enable local persistence:', err);
});

export const googleProvider = new GoogleAuthProvider();
googleProvider.setCustomParameters({prompt: 'select_account'});

// Google Drive Workspace integration (Admin only, least-privilege separate prompt)
export const GOOGLE_DRIVE_SCOPES = ['https://www.googleapis.com/auth/drive'];

export const driveProvider = new GoogleAuthProvider();
for (const scope of GOOGLE_DRIVE_SCOPES) {
  driveProvider.addScope(scope);
}

// Strict in-memory cache ONLY (never stored in localStorage/sessionStorage)
let cachedDriveAccessToken: string | null = null;

export function getDriveAccessToken(): string | null {
  return cachedDriveAccessToken;
}

export function clearDriveAccessToken(): void {
  cachedDriveAccessToken = null;
}

export function setDriveAccessToken(token: string | null): void {
  cachedDriveAccessToken = token;
}

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: Array<{
      providerId?: string | null;
      email?: string | null;
    }>;
  };
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null,
): never {
  if (isQuotaErrorMessage(error)) {
    markQuotaExhausted(error instanceof Error ? error.message : String(error));
  } else {
    recordFirestoreUsage('errors', 1, path || operationType);
  }
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo:
        auth.currentUser?.providerData?.map((p) => ({
          providerId: p.providerId,
          email: p.email,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

export async function testConnection(): Promise<void> {
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
    recordFirestoreUsage('reads', 1, 'startup_ping');
    clearQuotaExhausted();
  } catch (error) {
    if (isQuotaErrorMessage(error)) {
      markQuotaExhausted(error instanceof Error ? error.message : String(error));
      return;
    }
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.error('Please check your Firebase configuration.');
    }
  }
}

export interface PublicSnapshotPayload {
  ok: boolean;
  stale?: boolean;
  fetchedAtMs?: number;
  settings?: Record<string, unknown> | null;
  subjects?: Array<Record<string, unknown>>;
  publicStaff?: Array<Record<string, unknown>>;
  quotaExhausted?: boolean;
}

let cachedSnapshotPromise: Promise<PublicSnapshotPayload | null> | null = null;
let cachedSnapshotAtMs = 0;

/**
 * Fetches public platform catalog metadata from the CDN-cached backend route
 * (/api/public-snapshot) so 1,000 simultaneous visitors share ~1 Firestore read/30s.
 */
export async function fetchPublicSnapshot(forceRefresh = false): Promise<PublicSnapshotPayload | null> {
  const now = Date.now();
  if (!forceRefresh && cachedSnapshotPromise && now - cachedSnapshotAtMs < 30_000) {
    recordFirestoreUsage('cacheHits', 1, 'public_snapshot');
    return cachedSnapshotPromise;
  }
  cachedSnapshotAtMs = now;
  cachedSnapshotPromise = fetch('/api/public-snapshot', {credentials: 'same-origin'})
    .then(async (res) => {
      if (!res.ok) return null;
      const data = (await res.json()) as PublicSnapshotPayload;
      if (data?.quotaExhausted) {
        markQuotaExhausted('Quota limit exceeded (429 RESOURCE_EXHAUSTED)');
      } else if (data?.ok && !data.stale) {
        clearQuotaExhausted();
      }
      return data;
    })
    .catch(() => null);
  return cachedSnapshotPromise;
}

export function makeSafeId(raw: string): string {
  return raw.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 120) || 'id';
}

/**
 * Fetches internal /api/* endpoints with the current user's Firebase ID Token.
 */
export async function authedFetch(url: string, init: RequestInit = {}): Promise<Response> {
  const token = await auth.currentUser?.getIdToken().catch(() => undefined);
  const headers = new Headers(init.headers);
  if (token) {
    headers.set('Authorization', `Bearer ${token}`);
  }
  if (init.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  return fetch(url, {...init, headers});
}
