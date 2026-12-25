import React, {createContext, useCallback, useContext, useEffect, useMemo, useRef, useState} from 'react';
import {useLocation} from 'react-router-dom';
import {collection, limit, onSnapshot, orderBy, query, where} from 'firebase/firestore';
import {db} from '../lib/firebase';
import {useApp} from './AppContext';
import {canStudentViewItem, useStudentEnrollments} from '../hooks/useStudentEnrollments';
import {
  isSupportedGrade,
  type Exam,
  type LibraryItem,
  type LibraryProduct,
  type LiveSession,
  type PublicStaffMember,
} from '../types';
import {getTimestampMs} from '../utils/arabic';
import {isQuotaErrorMessage, markQuotaExhausted, recordSnapshotUsage} from '../utils/firestoreUsageTracker';

export type TrackedSection = 'library' | 'exams' | 'live' | 'teachers' | 'print';
export type AlertSection = TrackedSection | 'home';

export interface NewItemPreview {
  id: string;
  label: string;
  isLive?: boolean;
  meta?: string;
}

export interface SectionUpdateAlertData {
  section: AlertSection;
  title: string;
  subtitle: string;
  count: number;
  hasLiveNow?: boolean;
  items: NewItemPreview[];
  actionTo?: string;
  actionLabel?: string;
}

interface StoredSectionState {
  seenAtMs: number;
  seenIds: string[];
}

type StoredUpdatesMap = Partial<Record<TrackedSection, StoredSectionState>>;

interface SectionUpdatesContextValue {
  counts: {
    home: number;
    library: number;
    exams: number;
    live: number;
    teachers: number;
    print: number;
    more: number;
  };
  hasLiveNow: boolean;
  activeAlert: SectionUpdateAlertData | null;
  dismissAlert: () => void;
  sharedExams: Exam[];
  sharedExamsLoaded: boolean;
  sharedLiveSessions: LiveSession[];
  sharedLibraryItems: LibraryItem[];
  sharedExamOpenIds: Set<string>;
  sharedAttemptByExam: Map<string, string>;
}

const DEFAULT_VALUE: SectionUpdatesContextValue = {
  counts: {home: 0, library: 0, exams: 0, live: 0, teachers: 0, print: 0, more: 0},
  hasLiveNow: false,
  activeAlert: null,
  dismissAlert: () => {},
  sharedExams: [],
  sharedExamsLoaded: false,
  sharedLiveSessions: [],
  sharedLibraryItems: [],
  sharedExamOpenIds: new Set(),
  sharedAttemptByExam: new Map(),
};

const SectionUpdatesContext = createContext<SectionUpdatesContextValue>(DEFAULT_VALUE);

const LOOKBACK_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_SEEN_IDS = 160;
const TRACKED_SECTIONS: TrackedSection[] = ['library', 'exams', 'live', 'teachers', 'print'];

function storageKeyFor(uid: string | null): string {
  return `sp_section_seen_v1_${uid || 'guest'}`;
}

function getDefaultBaseline(): StoredUpdatesMap {
  const baseline = Date.now() - LOOKBACK_MS;
  const map: StoredUpdatesMap = {};
  for (const key of TRACKED_SECTIONS) {
    map[key] = {seenAtMs: baseline, seenIds: []};
  }
  return map;
}

function readStoredMap(uid: string | null): StoredUpdatesMap {
  try {
    const raw = window.localStorage.getItem(storageKeyFor(uid));
    if (!raw) return getDefaultBaseline();
    const parsed = JSON.parse(raw) as Record<string, Partial<StoredSectionState>>;
    const baseline = Date.now() - LOOKBACK_MS;
    const out: StoredUpdatesMap = {};
    for (const key of TRACKED_SECTIONS) {
      const entry = parsed[key];
      out[key] = {
        seenAtMs: typeof entry?.seenAtMs === 'number' && Number.isFinite(entry.seenAtMs) ? entry.seenAtMs : baseline,
        seenIds: Array.isArray(entry?.seenIds) ? entry.seenIds.filter((x): x is string => typeof x === 'string').slice(-MAX_SEEN_IDS) : [],
      };
    }
    return out;
  } catch {
    return getDefaultBaseline();
  }
}

function writeStoredMap(uid: string | null, map: StoredUpdatesMap): void {
  try {
    window.localStorage.setItem(storageKeyFor(uid), JSON.stringify(map));
  } catch {
    // Ignore storage quota/private-mode restrictions
  }
}

function mergeSeenIds(existing: string[], addIds: string[]): string[] {
  const set = new Set<string>(existing);
  for (const id of addIds) {
    if (id) set.add(id);
  }
  return Array.from(set).slice(-MAX_SEEN_IDS);
}

function getSectionFromPath(pathname: string): AlertSection | null {
  if (pathname === '/') return 'home';
  if (pathname.startsWith('/library')) return 'library';
  if (pathname === '/exams') return 'exams';
  if (pathname.startsWith('/live')) return 'live';
  if (pathname.startsWith('/teachers')) return 'teachers';
  if (pathname.startsWith('/print')) return 'print';
  return null;
}

function itemCreatedMs(item: {createdAt?: unknown; updatedAt?: unknown}): number {
  const created = getTimestampMs(item.createdAt as Parameters<typeof getTimestampMs>[0]);
  if (created > 0) return created;
  return getTimestampMs(item.updatedAt as Parameters<typeof getTimestampMs>[0]);
}

function formatArabicCount(n: number, singular: string, dual: string, plural: string): string {
  if (n === 1) return singular;
  if (n === 2) return dual;
  return `${n} ${plural}`;
}

export const SectionUpdatesProvider: React.FC<{children: React.ReactNode}> = ({children}) => {
  const {user, authReady, profile, isStaff, isLibrarian, unreadCount, publicStaff} = useApp();
  const {approvedTeacherUids} = useStudentEnrollments();
  const location = useLocation();

  const userUid = user?.uid ?? null;
  const studentGradeId = !isStaff && user && profile && isSupportedGrade(profile.gradeId) ? profile.gradeId : null;

  const [seenMap, setSeenMap] = useState<StoredUpdatesMap>(() => getDefaultBaseline());
  const [libraryItems, setLibraryItems] = useState<LibraryItem[]>([]);
  const [exams, setExams] = useState<Exam[]>([]);
  const [liveSessions, setLiveSessions] = useState<LiveSession[]>([]);
  const [printProducts, setPrintProducts] = useState<LibraryProduct[]>([]);
  const [sharedExamOpenIds, setSharedExamOpenIds] = useState<Set<string>>(() => new Set());
  const [sharedAttemptByExam, setSharedAttemptByExam] = useState<Map<string, string>>(() => new Map());
  const [loaded, setLoaded] = useState<Record<TrackedSection, boolean>>({
    library: false,
    exams: false,
    live: false,
    teachers: true,
    print: false,
  });

  // Reuse publicStaff from AppContext — zero duplicate Firestore listener
  const teachers = useMemo(
    () => publicStaff.filter((m) => m.role === 'teacher' && m.isActive !== false),
    [publicStaff],
  );

  const [activeAlert, setActiveAlert] = useState<SectionUpdateAlertData | null>(null);
  const alertedVisitRef = useRef<string | null>(null);
  const homeAlertDismissedRef = useRef(false);
  const lastSectionRef = useRef<AlertSection | null>(null);

  // Tab sleep: pause non-critical listeners after 3 minutes hidden; resume immediately on return
  const [tabSleeping, setTabSleeping] = useState(false);
  useEffect(() => {
    let sleepTimer: number | null = null;
    const onVisibility = () => {
      if (document.hidden) {
        if (sleepTimer !== null) window.clearTimeout(sleepTimer);
        sleepTimer = window.setTimeout(() => {
          sleepTimer = null;
          if (document.hidden) setTabSleeping(true);
        }, 3 * 60_000);
      } else {
        if (sleepTimer !== null) {
          window.clearTimeout(sleepTimer);
          sleepTimer = null;
        }
        setTabSleeping(false);
      }
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      if (sleepTimer !== null) window.clearTimeout(sleepTimer);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, []);

  // Sync per-user seen state when user changes
  useEffect(() => {
    if (!authReady) return;
    setSeenMap(readStoredMap(userUid));
    alertedVisitRef.current = null;
    homeAlertDismissedRef.current = false;
  }, [authReady, userUid]);

  // Bounded live listeners (shared source of truth for badges, TimedExamBanner & HomePage)
  // Paused on /admin to avoid duplicating AdminPage's own collection listeners
  const isOnAdminRoute = location.pathname.startsWith('/admin');
  useEffect(() => {
    if (!authReady || tabSleeping || isOnAdminRoute) return;

    const unsubs: Array<() => void> = [];

    unsubs.push(
      onSnapshot(
        query(collection(db, 'libraryItems'), orderBy('createdAt', 'desc'), limit(40)),
        (snap) => {
          recordSnapshotUsage(snap, 'libraryItems_feed');
          setLibraryItems(snap.docs.map((d) => ({id: d.id, ...(d.data() as Omit<LibraryItem, 'id'>)})));
          setLoaded((prev) => (prev.library ? prev : {...prev, library: true}));
        },
        (err) => {
          if (isQuotaErrorMessage(err)) markQuotaExhausted(err.message);
          setLoaded((prev) => (prev.library ? prev : {...prev, library: true}));
        },
      ),
    );

    unsubs.push(
      onSnapshot(
        query(collection(db, 'exams'), where('isPublished', '==', true), limit(60)),
        (snap) => {
          recordSnapshotUsage(snap, 'exams_feed');
          setExams(snap.docs.map((d) => ({id: d.id, ...(d.data() as Omit<Exam, 'id'>)})));
          setLoaded((prev) => (prev.exams ? prev : {...prev, exams: true}));
        },
        (err) => {
          if (isQuotaErrorMessage(err)) markQuotaExhausted(err.message);
          setLoaded((prev) => (prev.exams ? prev : {...prev, exams: true}));
        },
      ),
    );

    unsubs.push(
      onSnapshot(
        query(collection(db, 'libraryProducts'), limit(40)),
        (snap) => {
          recordSnapshotUsage(snap, 'libraryProducts_feed');
          setPrintProducts(snap.docs.map((d) => ({id: d.id, ...(d.data() as Omit<LibraryProduct, 'id'>)})));
          setLoaded((prev) => (prev.print ? prev : {...prev, print: true}));
        },
        (err) => {
          if (isQuotaErrorMessage(err)) markQuotaExhausted(err.message);
          setLoaded((prev) => (prev.print ? prev : {...prev, print: true}));
        },
      ),
    );

    if (userUid) {
      unsubs.push(
        onSnapshot(
          query(collection(db, 'liveSessions'), where('approvalStatus', '==', 'approved'), limit(40)),
          (snap) => {
            recordSnapshotUsage(snap, 'liveSessions_feed');
            setLiveSessions(
              snap.docs
                .map((d) => ({id: d.id, ...(d.data() as Omit<LiveSession, 'id'>)}))
                .filter((s) => s.status !== 'ended'),
            );
            setLoaded((prev) => (prev.live ? prev : {...prev, live: true}));
          },
          (err) => {
            if (isQuotaErrorMessage(err)) markQuotaExhausted(err.message);
            setLiveSessions([]);
            setLoaded((prev) => (prev.live ? prev : {...prev, live: true}));
          },
        ),
      );
    } else {
      setLiveSessions([]);
      setLoaded((prev) => (prev.live ? prev : {...prev, live: true}));
    }

    if (userUid && !isStaff) {
      unsubs.push(
        onSnapshot(
          query(collection(db, 'examOpens'), where('uid', '==', userUid), limit(100)),
          (snap) => {
            recordSnapshotUsage(snap, 'examOpens_shared');
            setSharedExamOpenIds(
              new Set(snap.docs.map((d) => String(d.data().examId || '')).filter(Boolean)),
            );
          },
          (err) => {
            if (isQuotaErrorMessage(err)) markQuotaExhausted(err.message);
          },
        ),
      );

      unsubs.push(
        onSnapshot(
          query(collection(db, 'attempts'), where('uid', '==', userUid), limit(100)),
          (snap) => {
            recordSnapshotUsage(snap, 'attempts_shared');
            const map = new Map<string, string>();
            for (const d of snap.docs) {
              const eid = String(d.data().examId || '');
              if (eid && !map.has(eid)) map.set(eid, d.id);
            }
            setSharedAttemptByExam(map);
          },
          (err) => {
            if (isQuotaErrorMessage(err)) markQuotaExhausted(err.message);
          },
        ),
      );
    } else {
      setSharedExamOpenIds((prev) => (prev.size === 0 ? prev : new Set()));
      setSharedAttemptByExam((prev) => (prev.size === 0 ? prev : new Map()));
    }

    return () => {
      for (const unsub of unsubs) unsub();
    };
  }, [authReady, userUid, isStaff, tabSleeping, isOnAdminRoute]);

  // Compute unseen items per section filtered to what this user can actually access
  const unseenData = useMemo(() => {
    const nowMs = Date.now();
    const isUnseen = (section: TrackedSection, id: string, tsMs: number) => {
      const state = seenMap[section];
      if (!state) return false;
      if (state.seenIds.includes(id)) return false;
      return tsMs > state.seenAtMs;
    };

    const newLibrary = libraryItems
      .filter((item) => {
        if (studentGradeId !== null && Number(item.gradeId) !== studentGradeId) return false;
        if (
          !canStudentViewItem(
            {visibility: item.visibility, teacherUid: item.teacherUid, createdBy: item.createdBy},
            approvedTeacherUids,
            isStaff,
          )
        ) {
          return false;
        }
        return isUnseen('library', item.id, itemCreatedMs(item));
      })
      .sort((a, b) => itemCreatedMs(b) - itemCreatedMs(a));

    const newExams = exams
      .filter((ex) => {
        if (studentGradeId !== null && Number(ex.gradeId) !== studentGradeId) return false;
        if (
          !canStudentViewItem(
            {visibility: ex.visibility, teacherUid: ex.teacherUid, createdBy: ex.createdBy},
            approvedTeacherUids,
            isStaff,
          )
        ) {
          return false;
        }
        const tsMs = Math.max(itemCreatedMs(ex), typeof ex.publishAtMs === 'number' && ex.publishAtMs <= nowMs ? ex.publishAtMs : 0);
        return isUnseen('exams', ex.id, tsMs);
      })
      .sort((a, b) => itemCreatedMs(b) - itemCreatedMs(a));

    const relevantSessions = liveSessions.filter((s) => {
      if (studentGradeId !== null && Number(s.gradeId) !== 0 && Number(s.gradeId) !== studentGradeId) {
        return false;
      }
      if (userUid && s.hostUid === userUid) return true;
      return canStudentViewItem(
        {visibility: s.visibility, teacherUid: s.hostUid, createdBy: s.createdBy},
        approvedTeacherUids,
        isStaff,
      );
    });

    const liveNowSessions = relevantSessions.filter((s) => s.status === 'live');
    const newScheduledSessions = relevantSessions.filter((s) => {
      if (s.status === 'live' || s.status === 'ended') return false;
      const schedMs = getTimestampMs(s.scheduledAt);
      const durMs = Math.max(15, Number(s.durationMinutes) || 60) * 60 * 1000;
      if (schedMs > 0 && schedMs + durMs < nowMs) return false;
      return isUnseen('live', s.id, itemCreatedMs(s));
    });

    const newTeachers = teachers
      .filter((t) => t.uid !== userUid && isUnseen('teachers', t.uid, getTimestampMs(t.updatedAt)))
      .sort((a, b) => getTimestampMs(b.updatedAt) - getTimestampMs(a.updatedAt));

    const newPrint = printProducts
      .filter((p) => p.isAvailable !== false && isUnseen('print', p.id, itemCreatedMs(p)))
      .sort((a, b) => itemCreatedMs(b) - itemCreatedMs(a));

    return {
      newLibrary,
      newExams,
      liveNowSessions,
      newScheduledSessions,
      newTeachers,
      newPrint,
    };
  }, [libraryItems, exams, liveSessions, teachers, printProducts, seenMap, studentGradeId, approvedTeacherUids, isStaff, userUid]);

  const markSectionSeen = useCallback(
    (section: TrackedSection, ids: string[], maxTsMs: number) => {
      setSeenMap((prev) => {
        const cur = prev[section] ?? {seenAtMs: Date.now() - LOOKBACK_MS, seenIds: []};
        const next: StoredUpdatesMap = {
          ...prev,
          [section]: {
            seenAtMs: Math.max(cur.seenAtMs, Date.now(), maxTsMs),
            seenIds: mergeSeenIds(cur.seenIds, ids),
          },
        };
        writeStoredMap(userUid, next);
        return next;
      });
    },
    [userUid],
  );

  const currentSection = getSectionFromPath(location.pathname);

  // Clear stale alert immediately when switching to another section
  useEffect(() => {
    if (lastSectionRef.current !== currentSection) {
      lastSectionRef.current = currentSection;
      alertedVisitRef.current = null;
      setActiveAlert(null);
    }
  }, [currentSection]);

  // Show friendly welcome alert on entering a section with unseen updates & mark as seen
  useEffect(() => {
    if (!authReady || isLibrarian || !currentSection) return;
    if (alertedVisitRef.current === currentSection) return;

    if (currentSection === 'home') {
      if (user && !isStaff && unreadCount > 0 && !homeAlertDismissedRef.current) {
        alertedVisitRef.current = 'home';
        setActiveAlert({
          section: 'home',
          title: `لديك ${formatArabicCount(unreadCount, 'إشعار جديد', 'إشعاران جديدان', 'إشعارات جديدة')}`,
          subtitle: 'يمكنك مراجعة آخر التنبيهات والرسائل الموجهة إليك من صفحة الإشعارات.',
          count: unreadCount,
          items: [],
          actionTo: '/notifications',
          actionLabel: 'عرض الإشعارات',
        });
      }
      return;
    }

    if (!loaded[currentSection]) return;

    if (currentSection === 'library' && unseenData.newLibrary.length > 0) {
      const list = unseenData.newLibrary;
      alertedVisitRef.current = 'library';
      setActiveAlert({
        section: 'library',
        title: `يوجد ${formatArabicCount(list.length, 'ملف جديد', 'ملفان جديدان', 'ملفات جديدة')} في المكتبة`,
        subtitle: 'تمت إضافة محتوى مذاكرة جديد لم تطّلع عليه بعد:',
        count: list.length,
        items: list.slice(0, 3).map((item) => ({
          id: item.id,
          label: item.title,
          meta: item.subject || undefined,
        })),
      });
      const maxTs = Math.max(...list.map(itemCreatedMs));
      markSectionSeen(
        'library',
        list.map((i) => i.id),
        maxTs,
      );
      return;
    }

    if (currentSection === 'exams' && unseenData.newExams.length > 0) {
      const list = unseenData.newExams;
      alertedVisitRef.current = 'exams';
      setActiveAlert({
        section: 'exams',
        title: `يوجد ${formatArabicCount(list.length, 'امتحان جديد', 'امتحانان جديدان', 'امتحانات جديدة')} متاح لك`,
        subtitle: 'أُضيفت امتحانات جديدة يمكنك التدريب عليها أو دخولها الآن:',
        count: list.length,
        items: list.slice(0, 3).map((ex) => ({
          id: ex.id,
          label: ex.title,
          meta: ex.subject || undefined,
        })),
      });
      const maxTs = Math.max(...list.map(itemCreatedMs));
      markSectionSeen(
        'exams',
        list.map((e) => e.id),
        maxTs,
      );
      return;
    }

    if (currentSection === 'live') {
      const liveNow = unseenData.liveNowSessions;
      const newSched = unseenData.newScheduledSessions;
      if (liveNow.length > 0 || newSched.length > 0) {
        alertedVisitRef.current = 'live';
        const combined: NewItemPreview[] = [
          ...liveNow.map((s) => ({id: s.id, label: s.title, isLive: true, meta: s.subject || undefined})),
          ...newSched.map((s) => ({id: s.id, label: s.title, meta: s.subject || undefined})),
        ];
        const title =
          liveNow.length > 0
            ? newSched.length > 0
              ? `توجد ${formatArabicCount(liveNow.length, 'حصة مباشرة الآن', 'حصتان مباشرتان الآن', 'حصص مباشرة الآن')} و${formatArabicCount(newSched.length, 'حصة جديدة مجدولة', 'حصتان جديدتان مجدولتان', 'حصص جديدة مجدولة')}`
              : `توجد ${formatArabicCount(liveNow.length, 'حصة مباشرة جارية الآن', 'حصتان مباشرتان جاريتان الآن', 'حصص مباشرة جارية الآن')}`
            : `توجد ${formatArabicCount(newSched.length, 'حصة جديدة مجدولة', 'حصتان جديدتان مجدولتان', 'حصص جديدة مجدولة')}`;
        setActiveAlert({
          section: 'live',
          title,
          subtitle:
            liveNow.length > 0
              ? 'اضغط «انضمام للحصة الآن» بالأسفل للدخول فورًا قبل انتهائها.'
              : 'تمت جدولة حصص جديدة لك — يمكنك متابعة موعدها والدخول قبلها بـ 15 دقيقة.',
          count: combined.length,
          hasLiveNow: liveNow.length > 0,
          items: combined.slice(0, 3),
        });
        if (newSched.length > 0) {
          const maxTs = Math.max(...newSched.map(itemCreatedMs));
          markSectionSeen(
            'live',
            newSched.map((s) => s.id),
            maxTs,
          );
        }
      }
      return;
    }

    if (currentSection === 'teachers' && unseenData.newTeachers.length > 0) {
      const list = unseenData.newTeachers;
      alertedVisitRef.current = 'teachers';
      setActiveAlert({
        section: 'teachers',
        title:
          list.length === 1
            ? 'انضم معلم جديد إلى المنصة'
            : `انضم ${formatArabicCount(list.length, 'معلم جديد', 'معلمان جديدان', 'معلمون جدد')} إلى المنصة`,
        subtitle: 'يمكنك تصفح صفحاتهم وطلب الانضمام لحصصهم وملازمهم:',
        count: list.length,
        items: list.slice(0, 3).map((t) => ({
          id: t.uid,
          label: t.displayName,
          meta: t.specialty || undefined,
        })),
      });
      const maxTs = Math.max(...list.map((t) => getTimestampMs(t.updatedAt)));
      markSectionSeen(
        'teachers',
        list.map((t) => t.uid),
        maxTs,
      );
      return;
    }

    if (currentSection === 'print' && unseenData.newPrint.length > 0) {
      const list = unseenData.newPrint;
      alertedVisitRef.current = 'print';
      setActiveAlert({
        section: 'print',
        title: `توجد ${formatArabicCount(list.length, 'إضافة جديدة', 'إضافتان جديدتان', 'إضافات جديدة')} في مركز الطباعة`,
        subtitle: 'منتجات أو مذكرات جديدة جاهزة للطلب الآن:',
        count: list.length,
        items: list.slice(0, 3).map((p) => ({
          id: p.id,
          label: p.title,
        })),
      });
      const maxTs = Math.max(...list.map(itemCreatedMs));
      markSectionSeen(
        'print',
        list.map((p) => p.id),
        maxTs,
      );
    }
  }, [authReady, isLibrarian, isStaff, user, unreadCount, currentSection, loaded, unseenData, markSectionSeen]);

  const dismissAlert = useCallback(() => {
    if (activeAlert?.section === 'home') {
      homeAlertDismissedRef.current = true;
    }
    setActiveAlert(null);
  }, [activeAlert]);

  const value = useMemo<SectionUpdatesContextValue>(() => {
    const library = unseenData.newLibrary.length;
    const examsCount = unseenData.newExams.length;
    const live = unseenData.liveNowSessions.length + unseenData.newScheduledSessions.length;
    const teachersCount = unseenData.newTeachers.length;
    const print = unseenData.newPrint.length;
    const home = user && !isStaff && !isLibrarian ? unreadCount : 0;
    return {
      counts: {
        home,
        library,
        exams: examsCount,
        live,
        teachers: teachersCount,
        print,
        more: teachersCount + print,
      },
      hasLiveNow: unseenData.liveNowSessions.length > 0,
      activeAlert,
      dismissAlert,
      sharedExams: exams,
      sharedExamsLoaded: loaded.exams,
      sharedLiveSessions: liveSessions,
      sharedLibraryItems: libraryItems,
      sharedExamOpenIds,
      sharedAttemptByExam,
    };
  }, [
    unseenData,
    user,
    isStaff,
    isLibrarian,
    unreadCount,
    activeAlert,
    dismissAlert,
    exams,
    loaded.exams,
    liveSessions,
    libraryItems,
    sharedExamOpenIds,
    sharedAttemptByExam,
  ]);

  return <SectionUpdatesContext.Provider value={value}>{children}</SectionUpdatesContext.Provider>;
};

export function useSectionUpdates(): SectionUpdatesContextValue {
  return useContext(SectionUpdatesContext);
}
