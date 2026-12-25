import {
  collection,
  getDocs,
  limit,
  onSnapshot,
  query,
  where,
  type QueryConstraint,
  type Unsubscribe,
} from 'firebase/firestore';
import {db} from '../lib/firebase';
import type {NotificationItem} from '../types';
import {isQuotaErrorMessage, markQuotaExhausted, recordFirestoreUsage} from './firestoreUsageTracker';

function sortNotifsDesc(list: NotificationItem[]): NotificationItem[] {
  return [...list].sort((a, b) => {
    const am = typeof a.createdAt?.toMillis === 'function' ? a.createdAt.toMillis() : (a.createdAt?.seconds ?? 0) * 1000;
    const bm = typeof b.createdAt?.toMillis === 'function' ? b.createdAt.toMillis() : (b.createdAt?.seconds ?? 0) * 1000;
    return bm - am;
  });
}

function buildStudentQueries(uid: string, gradeId: number | null, enrolledTeacherUids?: string[]) {
  const queries: Array<{key: string; constraints: QueryConstraint[]}> = [
    {key: 'all', constraints: [where('target', '==', 'all'), limit(40)]},
    {key: 'user', constraints: [where('targetUid', '==', uid), limit(40)]},
  ];
  if (typeof gradeId === 'number' && gradeId >= 4 && gradeId <= 9) {
    queries.push({key: 'grade', constraints: [where('gradeId', '==', gradeId), limit(40)]});
  }
  const uniqueTeachers = Array.from(new Set((enrolledTeacherUids || []).filter(Boolean))).slice(0, 8);
  for (const tUid of uniqueTeachers) {
    queries.push({
      key: `teacher_${tUid}`,
      constraints: [
        where('target', '==', `teacher_${tUid}`),
        where('targetTeacherUid', '==', tUid),
        limit(25),
      ],
    });
  }
  return queries;
}

/**
 * Subscribe to notifications using rules-provable queries so Firestore never
 * rejects a student's list query when private notifications exist for other students.
 */
export function subscribeToUserNotifications(params: {
  uid: string;
  isAdmin: boolean;
  gradeId: number | null;
  enrolledTeacherUids?: string[];
  onData: (items: NotificationItem[]) => void;
  onError?: (err: unknown) => void;
}): Unsubscribe {
  const {uid, isAdmin, gradeId, enrolledTeacherUids, onData, onError} = params;
  const notifsRef = collection(db, 'notifications');

  if (isAdmin) {
    return onSnapshot(
      query(notifsRef, limit(80)),
      (snap) => {
        recordFirestoreUsage('realtime', snap.docChanges().length || 1, 'notifications_admin');
        const list = snap.docs.map((d) => ({id: d.id, ...(d.data() as Omit<NotificationItem, 'id'>)}));
        onData(sortNotifsDesc(list));
      },
      (err) => {
        if (isQuotaErrorMessage(err)) markQuotaExhausted(err.message);
        console.error('Admin notifications listener error:', err);
        onError?.(err);
      },
    );
  }

  const buckets = new Map<string, NotificationItem[]>();
  const queryDefs = buildStudentQueries(uid, gradeId, enrolledTeacherUids);
  const settled = new Set<string>();

  const emitMerged = () => {
    const merged = new Map<string, NotificationItem>();
    for (const items of buckets.values()) {
      for (const item of items) {
        merged.set(item.id, item);
      }
    }
    onData(sortNotifsDesc(Array.from(merged.values())));
  };

  const unsubs = queryDefs.map((def) =>
    onSnapshot(
      query(notifsRef, ...def.constraints),
      (snap) => {
        recordFirestoreUsage('realtime', snap.docChanges().length || 1, `notifs_${def.key}`);
        buckets.set(
          def.key,
          snap.docs.map((d) => ({id: d.id, ...(d.data() as Omit<NotificationItem, 'id'>)})),
        );
        settled.add(def.key);
        emitMerged();
      },
      (err) => {
        if (isQuotaErrorMessage(err)) markQuotaExhausted(err.message);
        console.error(`Notifications listener (${def.key}) error:`, err);
        settled.add(def.key);
        if (settled.size === queryDefs.length && buckets.size === 0) {
          onError?.(err);
        } else {
          emitMerged();
        }
      },
    ),
  );

  return () => {
    for (const unsub of unsubs) unsub();
  };
}

/**
 * One-shot fetch of all notifications visible to a user using rules-provable queries.
 */
export async function fetchUserNotifications(params: {
  uid: string;
  isAdmin: boolean;
  gradeId: number | null;
  enrolledTeacherUids?: string[];
}): Promise<NotificationItem[]> {
  const {uid, isAdmin, gradeId, enrolledTeacherUids} = params;
  const notifsRef = collection(db, 'notifications');

  if (isAdmin) {
    const snap = await getDocs(query(notifsRef, limit(80)));
    recordFirestoreUsage('reads', snap.size || 1, 'notifications_fetch_admin');
    return sortNotifsDesc(snap.docs.map((d) => ({id: d.id, ...(d.data() as Omit<NotificationItem, 'id'>)})));
  }

  const queryDefs = buildStudentQueries(uid, gradeId, enrolledTeacherUids);
  const results = await Promise.allSettled(
    queryDefs.map((def) => getDocs(query(notifsRef, ...def.constraints))),
  );

  const merged = new Map<string, NotificationItem>();
  for (const res of results) {
    if (res.status === 'fulfilled') {
      for (const d of res.value.docs) {
        merged.set(d.id, {id: d.id, ...(d.data() as Omit<NotificationItem, 'id'>)});
      }
    } else {
      console.error('Notifications fetch error:', res.reason);
    }
  }
  return sortNotifsDesc(Array.from(merged.values()));
}
