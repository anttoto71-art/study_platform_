import {useEffect, useMemo, useState} from 'react';
import {collection, limit, onSnapshot, query, where} from 'firebase/firestore';
import {db} from '../lib/firebase';
import {timestampToMs} from '../utils/browserNotifications';
import {isQuotaExhaustedNow, recordSnapshotUsage} from '../utils/firestoreUsageTracker';
import type {VoiceCall, VoiceCallContextKind} from '../types';

/**
 * Shared ref-counted subscription store for non-admin users so switching
 * between Support, Teacher-Student, and Library chats reuses the exact same
 * two bounded listeners (callerUid + calleeUid) with zero duplicate reads.
 */
interface UserCallStore {
  uid: string;
  refCount: number;
  callerDocs: Map<string, VoiceCall>;
  calleeDocs: Map<string, VoiceCall>;
  listeners: Set<() => void>;
  unsubCaller: (() => void) | null;
  unsubCallee: (() => void) | null;
  cleanupTimer: number | null;
}

let activeStore: UserCallStore | null = null;

function notifyStore(store: UserCallStore) {
  store.listeners.forEach((cb) => {
    try {
      cb();
    } catch {
      // ignore listener errors
    }
  });
}

function detachStore(store: UserCallStore) {
  if (store.cleanupTimer !== null) {
    window.clearTimeout(store.cleanupTimer);
    store.cleanupTimer = null;
  }
  store.unsubCaller?.();
  store.unsubCallee?.();
  store.unsubCaller = null;
  store.unsubCallee = null;
  if (activeStore === store) {
    activeStore = null;
  }
}

function acquireUserCallStore(uid: string): UserCallStore {
  if (activeStore && activeStore.uid === uid) {
    if (activeStore.cleanupTimer !== null) {
      window.clearTimeout(activeStore.cleanupTimer);
      activeStore.cleanupTimer = null;
    }
    activeStore.refCount += 1;
    return activeStore;
  }

  if (activeStore) {
    detachStore(activeStore);
  }

  const store: UserCallStore = {
    uid,
    refCount: 1,
    callerDocs: new Map(),
    calleeDocs: new Map(),
    listeners: new Set(),
    unsubCaller: null,
    unsubCallee: null,
    cleanupTimer: null,
  };

  if (!isQuotaExhaustedNow()) {
    const qCaller = query(
      collection(db, 'voiceCalls'),
      where('callerUid', '==', uid),
      limit(60),
    );
    const qCallee = query(
      collection(db, 'voiceCalls'),
      where('calleeUid', '==', uid),
      limit(60),
    );

    store.unsubCaller = onSnapshot(
      qCaller,
      (snap) => {
        recordSnapshotUsage(snap, 'voiceCalls_out');
        const next = new Map<string, VoiceCall>();
        snap.docs.forEach((d) => {
          const data = d.data() as VoiceCall;
          const id = data.callId || d.id;
          next.set(id, {...data, callId: id});
        });
        store.callerDocs = next;
        notifyStore(store);
      },
      (err) => {
        console.warn('voiceCalls outgoing listener warning:', err);
      },
    );

    store.unsubCallee = onSnapshot(
      qCallee,
      (snap) => {
        recordSnapshotUsage(snap, 'voiceCalls_in');
        const next = new Map<string, VoiceCall>();
        snap.docs.forEach((d) => {
          const data = d.data() as VoiceCall;
          const id = data.callId || d.id;
          next.set(id, {...data, callId: id});
        });
        store.calleeDocs = next;
        notifyStore(store);
      },
      (err) => {
        console.warn('voiceCalls incoming listener warning:', err);
      },
    );
  }

  activeStore = store;
  return store;
}

function releaseUserCallStore(store: UserCallStore) {
  store.refCount = Math.max(0, store.refCount - 1);
  if (store.refCount > 0) return;
  // Delay cleanup briefly so switching between chat tabs reuses cached calls immediately
  if (store.cleanupTimer === null) {
    store.cleanupTimer = window.setTimeout(() => {
      if (store.refCount === 0) {
        detachStore(store);
      }
    }, 10_000);
  }
}

export interface UseChatCallLogsOptions {
  enabled: boolean;
  userUid?: string | null;
  isAdminViewer?: boolean;
  threadId?: string | null;
  context?: VoiceCallContextKind;
  peerUid?: string | null;
}

export function useChatCallLogs({
  enabled,
  userUid,
  isAdminViewer = false,
  threadId,
  context,
  peerUid,
}: UseChatCallLogsOptions): VoiceCall[] {
  const [userCallsVersion, setUserCallsVersion] = useState(0);
  const [adminThreadCalls, setAdminThreadCalls] = useState<VoiceCall[]>([]);

  // Non-admin path: reuse shared callerUid + calleeUid store
  useEffect(() => {
    if (!enabled || !userUid || isAdminViewer) return;
    const store = acquireUserCallStore(userUid);
    const cb = () => setUserCallsVersion((v) => v + 1);
    store.listeners.add(cb);
    // Emit immediately in case store already holds cached docs
    cb();
    return () => {
      store.listeners.delete(cb);
      releaseUserCallStore(store);
    };
  }, [enabled, isAdminViewer, userUid]);

  // Admin/viewer path: query only the currently open threadId (zero composite index needed)
  useEffect(() => {
    if (!enabled || !userUid || !isAdminViewer || !threadId || isQuotaExhaustedNow()) {
      setAdminThreadCalls([]);
      return;
    }
    const q = query(
      collection(db, 'voiceCalls'),
      where('threadId', '==', threadId),
      limit(50),
    );
    const unsub = onSnapshot(
      q,
      (snap) => {
        recordSnapshotUsage(snap, 'voiceCalls_thread');
        const list = snap.docs
          .map((d) => {
            const data = d.data() as VoiceCall;
            return {...data, callId: data.callId || d.id};
          })
          .sort((a, b) => timestampToMs(a.createdAt) - timestampToMs(b.createdAt));
        setAdminThreadCalls(list);
      },
      (err) => {
        console.warn('voiceCalls thread listener warning:', err);
        setAdminThreadCalls([]);
      },
    );
    return () => unsub();
  }, [enabled, isAdminViewer, threadId, userUid]);

  return useMemo<VoiceCall[]>(() => {
    if (!enabled || !userUid) return [];

    if (isAdminViewer) {
      if (!threadId) return [];
      return adminThreadCalls.filter((c) => {
        if (context && c.context !== context) {
          // Support thread might also include direct calls with the same threadId
          return c.threadId === threadId;
        }
        return true;
      });
    }

    // Pull merged caller + callee maps from activeStore
    const store = activeStore && activeStore.uid === userUid ? activeStore : null;
    if (!store) return [];
    // Dependency usage keeps memo fresh when store notifies
    void userCallsVersion;

    const merged = new Map<string, VoiceCall>();
    store.callerDocs.forEach((c, id) => merged.set(id, c));
    store.calleeDocs.forEach((c, id) => merged.set(id, c));

    const filtered: VoiceCall[] = [];
    merged.forEach((c) => {
      const matchesThread = Boolean(threadId && c.threadId && c.threadId === threadId);
      const matchesPeer = Boolean(
        peerUid &&
          ((c.callerUid === userUid && c.calleeUid === peerUid) ||
            (c.calleeUid === userUid && c.callerUid === peerUid)),
      );

      if (threadId && context === 'support') {
        if (matchesThread || (c.context === 'support' && (c.callerUid === userUid || c.calleeUid === userUid))) {
          filtered.push(c);
        }
        return;
      }

      if (matchesThread) {
        filtered.push(c);
        return;
      }

      if (matchesPeer && (!context || c.context === context || c.context === 'direct')) {
        filtered.push(c);
      }
    });

    filtered.sort((a, b) => timestampToMs(a.createdAt) - timestampToMs(b.createdAt));
    return filtered;
  }, [adminThreadCalls, context, enabled, isAdminViewer, peerUid, threadId, userCallsVersion, userUid]);
}
