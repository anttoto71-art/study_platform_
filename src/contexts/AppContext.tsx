import React, {createContext, useCallback, useContext, useEffect, useState} from 'react';
import {
  browserLocalPersistence,
  GoogleAuthProvider,
  onAuthStateChanged,
  setPersistence,
  signInWithPopup,
  signOut,
  type User,
} from 'firebase/auth';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  onSnapshot,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
} from 'firebase/firestore';
import {
  auth,
  authPersistenceReady,
  clearDriveAccessToken,
  db,
  driveProvider,
  getDriveAccessToken,
  googleProvider,
  handleFirestoreError,
  OperationType,
  setDriveAccessToken,
  testConnection,
} from '../lib/firebase';
import {
  BOOTSTRAP_ADMIN_EMAIL,
  DEFAULT_SETTINGS,
  DEFAULT_SUBJECT_NAMES,
  getGradeShort,
  isSupportedGrade,
  type AdminRole,
  type NotificationActivityItem,
  type PlatformSettings,
  type StudentProfile,
  type SubjectItem,
} from '../types';
import {getStoredSubject, getStoredTheme, setStoredSubject, setStoredTheme} from '../utils/storage';
import {isValidEgyptianPhone, naturalCompareAr, normalizeArabicSearch} from '../utils/arabic';
import {CompleteProfileModal} from '../components/CompleteProfileModal';
import {
  getNotificationPermission,
  playAlertChime,
  showAppNotification,
  subscribeToWebPush,
  unsubscribeFromWebPush,
} from '../utils/browserNotifications';
import {
  fetchUserNotifications,
  subscribeToUserNotifications,
} from '../utils/notificationQueries';

export interface ToastMessage {
  id: string;
  text: string;
  tone: 'info' | 'success' | 'error';
}

export interface UiUserHint {
  uid: string;
  displayName: string;
  isAdmin: boolean;
  role: AdminRole | null;
}

const UI_HINT_STORAGE_KEY = 'study_ui_hint';

function readUiHint(): UiUserHint | null {
  try {
    const raw = localStorage.getItem(UI_HINT_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<UiUserHint>;
    if (typeof parsed.uid !== 'string' || !parsed.uid) return null;
    return {
      uid: parsed.uid.slice(0, 128),
      displayName: typeof parsed.displayName === 'string' ? parsed.displayName.slice(0, 100) : '',
      isAdmin: Boolean(parsed.isAdmin),
      role: parsed.role === 'admin' || parsed.role === 'viewer' ? parsed.role : null,
    };
  } catch {
    return null;
  }
}

function writeUiHint(hint: UiUserHint | null): void {
  try {
    if (!hint) {
      localStorage.removeItem(UI_HINT_STORAGE_KEY);
      return;
    }
    localStorage.setItem(UI_HINT_STORAGE_KEY, JSON.stringify(hint));
  } catch {
    // ignore storage quota errors
  }
}

interface AppContextValue {
  user: User | null;
  authReady: boolean;
  profileReady: boolean;
  cachedUiHint: UiUserHint | null;
  profile: StudentProfile | null;
  needsProfileCompletion: boolean;
  adminRole: AdminRole | null;
  isAdmin: boolean;
  isFullAdmin: boolean;
  settings: PlatformSettings;
  theme: 'light' | 'dark';
  unreadCount: number;
  selectedGradeId: number;
  setSelectedGradeId: (gradeId: number) => void;
  subjects: SubjectItem[];
  activeSubjectNames: string[];
  selectedSubject: string;
  setSelectedSubject: (subject: string) => void;
  refreshSubjects: () => Promise<void>;
  addSubjectQuick: (name: string) => Promise<string | null>;
  toggleTheme: () => void;
  loginWithGoogle: () => Promise<void>;
  logout: () => Promise<void>;
  driveConnected: boolean;
  connectGoogleDrive: () => Promise<string | null>;
  disconnectGoogleDrive: () => void;
  refreshProfile: () => Promise<void>;
  refreshSettings: () => Promise<void>;
  refreshUnreadCount: () => Promise<void>;
  showToast: (text: string, tone?: ToastMessage['tone']) => void;
}

const AppContext = createContext<AppContextValue | null>(null);

export const AppProvider: React.FC<{children: React.ReactNode}> = ({children}) => {
  const [user, setUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [profileReady, setProfileReady] = useState(false);
  const [cachedUiHint, setCachedUiHint] = useState<UiUserHint | null>(() => readUiHint());
  const [profile, setProfile] = useState<StudentProfile | null>(null);
  const [adminRole, setAdminRole] = useState<AdminRole | null>(null);
  const [settings, setSettings] = useState<PlatformSettings>(DEFAULT_SETTINGS);
  const [theme, setTheme] = useState<'light' | 'dark'>(() => getStoredTheme());
  const [unreadCount, setUnreadCount] = useState(0);
  const [selectedGradeId, setSelectedGradeId] = useState(4);
  const [subjects, setSubjects] = useState<SubjectItem[]>([]);
  const [selectedSubject, setSelectedSubjectState] = useState<string>(() => getStoredSubject());
  const [driveConnected, setDriveConnected] = useState(() => Boolean(getDriveAccessToken()));
  const [toasts, setToasts] = useState<ToastMessage[]>([]);

  const updateHint = useCallback((hint: UiUserHint | null) => {
    setCachedUiHint(hint);
    writeUiHint(hint);
  }, []);

  const setSelectedSubject = useCallback((name: string) => {
    const clean = (name || 'all').trim() || 'all';
    setSelectedSubjectState(clean);
    setStoredSubject(clean);
  }, []);

  const activeSubjectNames = React.useMemo(() => {
    const active = subjects
      .filter((s) => s.isActive !== false && s.name.trim().length > 0)
      .sort((a, b) => a.orderIndex - b.orderIndex || naturalCompareAr(a.name, b.name))
      .map((s) => s.name.trim());
    return active.length > 0 ? active : DEFAULT_SUBJECT_NAMES;
  }, [subjects]);

  const showToast = useCallback((text: string, tone: ToastMessage['tone'] = 'info') => {
    const id = `${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    setToasts((prev) => [...prev.slice(-3), {id, text, tone}]);
    setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 3800);
  }, []);

  useEffect(() => {
    const root = document.documentElement;
    if (theme === 'dark') root.classList.add('dark');
    else root.classList.remove('dark');
    setStoredTheme(theme);
  }, [theme]);

  const toggleTheme = useCallback(() => {
    setTheme((prev) => (prev === 'dark' ? 'light' : 'dark'));
  }, []);

  useEffect(() => {
    void testConnection();
  }, []);

  const refreshSettings = useCallback(async () => {
    try {
      const snap = await getDoc(doc(db, 'settings', 'platform'));
      if (snap.exists()) {
        setSettings({...DEFAULT_SETTINGS, ...(snap.data() as PlatformSettings)});
      }
    } catch {
      // Keep default settings
    }
  }, []);

  const refreshSubjects = useCallback(async () => {
    try {
      const snap = await getDocs(query(collection(db, 'subjects'), limit(100)));
      const list = snap.docs
        .map((d) => ({id: d.id, ...(d.data() as Omit<SubjectItem, 'id'>)}))
        .sort((a, b) => a.orderIndex - b.orderIndex || naturalCompareAr(a.name, b.name));
      setSubjects(list);
    } catch {
      // keep fallback DEFAULT_SUBJECT_NAMES
    }
  }, []);

  const addSubjectQuick = useCallback(
    async (rawName: string): Promise<string | null> => {
      const cleanName = rawName.replace(/[\\/]+/g, ' ').trim().slice(0, 80);
      if (!cleanName) {
        showToast('أدخل اسم المادة أولًا.', 'error');
        return null;
      }
      if (!user || adminRole !== 'admin') {
        showToast('إضافة المواد متاحة لمدير المنصة فقط.', 'error');
        return null;
      }
      const norm = normalizeArabicSearch(cleanName).replace(/^ال/, '');
      const existing = subjects.find((s) => normalizeArabicSearch(s.name).replace(/^ال/, '') === norm);
      if (existing) {
        showToast(`المادة «${existing.name}» موجودة بالفعل.`, 'info');
        return existing.name;
      }
      try {
        const ref = doc(collection(db, 'subjects'));
        await setDoc(ref, {
          name: cleanName,
          orderIndex: Math.min(1000, subjects.length + 1),
          isActive: true,
          createdBy: user.uid,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
        await refreshSubjects();
        showToast(`تمت إضافة مادة «${cleanName}» بنجاح`, 'success');
        return cleanName;
      } catch (err) {
        console.error('addSubjectQuick error:', err);
        showToast('تعذر إضافة المادة. تأكد من صلاحيات الإدارة.', 'error');
        return null;
      }
    },
    [user, adminRole, subjects, refreshSubjects, showToast],
  );

  const loadUserRecords = useCallback(
    async (firebaseUser: User) => {
      // 1. Check Admin/Viewer role
      let role: AdminRole | null = null;
      if (firebaseUser.emailVerified && firebaseUser.email === BOOTSTRAP_ADMIN_EMAIL) {
        role = 'admin';
      } else {
        try {
          const adminSnap = await getDoc(doc(db, 'admins', firebaseUser.uid));
          if (adminSnap.exists()) {
            const data = adminSnap.data() as {role?: AdminRole};
            if (data.role === 'admin' || data.role === 'viewer') {
              role = data.role;
            }
          }
        } catch {
          // non-admin user
        }
      }
      setAdminRole(role);

      // 2. Admins are NEVER students (no grade, no school, no student profile).
      if (role !== null) {
        setProfile(null);
        updateHint({
          uid: firebaseUser.uid,
          displayName: (firebaseUser.displayName || 'الإدارة').trim().slice(0, 100),
          isAdmin: true,
          role,
        });
        setProfileReady(true);
        if (role === 'admin' && firebaseUser.emailVerified) {
          void deleteDoc(doc(db, 'students', firebaseUser.uid)).catch(() => {});
          void deleteDoc(doc(db, 'leaderboardEntries', firebaseUser.uid)).catch(() => {});
        }
        return;
      }

      // 3. Load student profile for non-admin accounts (do NOT auto-create silently)
      try {
        const stuRef = doc(db, 'students', firebaseUser.uid);
        const stuSnap = await getDoc(stuRef);
        if (stuSnap.exists()) {
          const p = stuSnap.data() as StudentProfile;
          setProfile(p);
          updateHint({
            uid: firebaseUser.uid,
            displayName: (p.displayName || '').trim().slice(0, 100),
            isAdmin: false,
            role: null,
          });
          if (isSupportedGrade(p.gradeId)) {
            setSelectedGradeId(p.gradeId);
          }
          if (firebaseUser.emailVerified) {
            void updateDoc(stuRef, {
              lastSeenAt: serverTimestamp(),
              updatedAt: serverTimestamp(),
            }).catch(() => {});
          }
        } else {
          setProfile(null);
          updateHint({
            uid: firebaseUser.uid,
            displayName: '',
            isAdmin: false,
            role: null,
          });
        }
      } catch (error) {
        handleFirestoreError(error, OperationType.GET, `students/${firebaseUser.uid}`);
      } finally {
        setProfileReady(true);
      }
    },
    [updateHint],
  );

  const refreshUnreadCount = useCallback(async () => {
    const isAdminAccount = adminRole === 'admin' || adminRole === 'viewer';
    // Admins create platform notifications — do not display unread badges for them.
    if (!user || isAdminAccount || !profile) {
      setUnreadCount(0);
      return;
    }
    try {
      const [notifs, readsSnap, hiddenSnap] = await Promise.all([
        fetchUserNotifications({uid: user.uid, isAdmin: false, gradeId: profile.gradeId}),
        getDocs(query(collection(db, 'notificationReads'), where('uid', '==', user.uid), limit(300))),
        getDocs(query(collection(db, 'notificationHidden'), where('uid', '==', user.uid), limit(300))),
      ]);
      const readIds = new Set(readsSnap.docs.map((d) => String(d.data().notifId)));
      const hiddenIds = new Set(hiddenSnap.docs.map((d) => String(d.data().notifId)));
      setUnreadCount(notifs.filter((n) => !readIds.has(n.id) && !hiddenIds.has(n.id)).length);
    } catch (err) {
      console.error('refreshUnreadCount error:', err);
    }
  }, [user, profile, adminRole]);

  // Live real-time listener for platform settings
  useEffect(() => {
    const unsub = onSnapshot(
      doc(db, 'settings', 'platform'),
      (snap) => {
        if (snap.exists()) {
          setSettings({...DEFAULT_SETTINGS, ...(snap.data() as PlatformSettings)});
        }
      },
      () => {},
    );
    return unsub;
  }, []);

  // Live real-time listener for subjects
  useEffect(() => {
    const unsub = onSnapshot(
      query(collection(db, 'subjects'), limit(100)),
      (snap) => {
        const list = snap.docs
          .map((d) => ({id: d.id, ...(d.data() as Omit<SubjectItem, 'id'>)}))
          .sort((a, b) => a.orderIndex - b.orderIndex || naturalCompareAr(a.name, b.name));
        setSubjects(list);
      },
      () => {},
    );
    return unsub;
  }, []);

  useEffect(() => {
    let unsub: (() => void) | undefined;
    let active = true;

    // Wait for browserLocalPersistence before listening to auth state
    void authPersistenceReady.then(() => {
      if (!active) return;
      unsub = onAuthStateChanged(auth, async (firebaseUser) => {
        setUser(firebaseUser);
        if (firebaseUser) {
          setProfileReady(false);
          try {
            await loadUserRecords(firebaseUser);
          } catch (err) {
            console.error(err);
            setProfileReady(true);
          }
        } else {
          setProfile(null);
          setAdminRole(null);
          setUnreadCount(0);
          setProfileReady(true);
          updateHint(null);
          clearDriveAccessToken();
          setDriveConnected(false);
        }
        setAuthReady(true);
      });
    });

    return () => {
      active = false;
      unsub?.();
    };
  }, [loadUserRecords, updateHint]);

  const userUid = user?.uid ?? null;
  const userEmailVerified = Boolean(user?.emailVerified);
  const isAdminAccount = adminRole === 'admin' || adminRole === 'viewer';
  const isFullAdminFlag = adminRole === 'admin';
  const studentGradeForBadge = profile?.gradeId ?? null;
  const hasProfile = Boolean(profile);

  // Live real-time listener for non-admin student profile (keeps name & grade synced everywhere)
  useEffect(() => {
    if (!authReady || !userUid || isAdminAccount) return;
    const unsub = onSnapshot(
      doc(db, 'students', userUid),
      (snap) => {
        if (snap.exists()) {
          const p = snap.data() as StudentProfile;
          setProfile(p);
          updateHint({
            uid: userUid,
            displayName: (p.displayName || '').trim().slice(0, 100),
            isAdmin: false,
            role: null,
          });
          if (isSupportedGrade(p.gradeId)) {
            setSelectedGradeId(p.gradeId);
          }
        }
      },
      () => {},
    );
    return unsub;
  }, [authReady, userUid, isAdminAccount, updateHint]);

  const studentDisplayName = profile?.displayName ?? '';

  // Sync non-PII classmate directory entry for same-grade @mentions (guarded against no-op writes)
  useEffect(() => {
    if (!authReady || !profileReady || !userUid || !userEmailVerified || isAdminAccount || !hasProfile) return;
    const cleanName = studentDisplayName.trim().slice(0, 100);
    if (!cleanName || studentGradeForBadge === null || !isSupportedGrade(studentGradeForBadge)) return;
    const syncKey = `classmate_synced_${userUid}`;
    const signature = `${cleanName}|${studentGradeForBadge}`;
    try {
      if (localStorage.getItem(syncKey) === signature) return;
    } catch {
      // ignore storage errors
    }
    void setDoc(doc(db, 'classmates', userUid), {
      uid: userUid,
      displayName: cleanName,
      gradeId: studentGradeForBadge,
      updatedAt: serverTimestamp(),
    })
      .then(() => {
        try {
          localStorage.setItem(syncKey, signature);
        } catch {
          // ignore storage errors
        }
      })
      .catch((err) => {
        console.warn('Classmate directory sync failed:', err);
      });
  }, [authReady, profileReady, userUid, userEmailVerified, isAdminAccount, hasProfile, studentDisplayName, studentGradeForBadge]);

  // Live real-time listener for student unread notification count (admins always see 0)
  useEffect(() => {
    if (!authReady || !profileReady || !userUid || isAdminAccount || !hasProfile) {
      setUnreadCount(0);
      return;
    }
    let latestNotifIds: string[] = [];
    let latestReadIds = new Set<string>();
    let latestHiddenIds = new Set<string>();
    let notifsLoaded = false;
    let readsLoaded = false;
    let hiddenLoaded = false;

    const recomputeUnread = () => {
      if (!notifsLoaded || !readsLoaded || !hiddenLoaded) return;
      const count = latestNotifIds.filter((id) => !latestReadIds.has(id) && !latestHiddenIds.has(id)).length;
      setUnreadCount(count);
    };

    const unsubNotifs = subscribeToUserNotifications({
      uid: userUid,
      isAdmin: false,
      gradeId: studentGradeForBadge,
      onData: (list) => {
        latestNotifIds = list.map((n) => n.id);
        notifsLoaded = true;
        recomputeUnread();
      },
      onError: () => {
        notifsLoaded = true;
        recomputeUnread();
      },
    });

    const unsubReads = onSnapshot(
      query(collection(db, 'notificationReads'), where('uid', '==', userUid), limit(300)),
      (snap) => {
        latestReadIds = new Set(snap.docs.map((d) => String(d.data().notifId)));
        readsLoaded = true;
        recomputeUnread();
      },
      (err) => {
        console.error('NotificationReads listener error:', err);
        readsLoaded = true;
        recomputeUnread();
      },
    );

    const unsubHidden = onSnapshot(
      query(collection(db, 'notificationHidden'), where('uid', '==', userUid), limit(300)),
      (snap) => {
        latestHiddenIds = new Set(snap.docs.map((d) => String(d.data().notifId)));
        hiddenLoaded = true;
        recomputeUnread();
      },
      (err) => {
        console.error('NotificationHidden listener error:', err);
        hiddenLoaded = true;
        recomputeUnread();
      },
    );

    return () => {
      unsubNotifs();
      unsubReads();
      unsubHidden();
    };
  }, [authReady, profileReady, userUid, isAdminAccount, hasProfile, studentGradeForBadge]);

  // Real-time presence heartbeat (presence/{uid} + presence/admin_status for full admin)
  const presenceDisplayName = (
    isAdminAccount
      ? user?.displayName || 'الإدارة'
      : profile?.displayName || (cachedUiHint?.uid === userUid ? cachedUiHint.displayName : '') || 'طالب'
  )
    .trim()
    .slice(0, 100);

  useEffect(() => {
    if (!authReady || !profileReady || !userUid || !userEmailVerified) return;
    if (!isAdminAccount && !hasProfile) return;

    const role: 'student' | 'admin' | 'viewer' = isFullAdminFlag
      ? 'admin'
      : isAdminAccount
        ? 'viewer'
        : 'student';

    let hideTimer: number | null = null;
    let lastOnlineWriteAt = 0;

    const writePresence = (online: boolean, force = false) => {
      const now = Date.now();
      if (online && !force && now - lastOnlineWriteAt < 8_000) return;
      if (online) lastOnlineWriteAt = now;

      const payload: Record<string, unknown> = {
        uid: userUid,
        displayName: presenceDisplayName || (role === 'student' ? 'طالب' : 'الإدارة'),
        role,
        isOnline: online,
        lastSeenAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      };
      if (role === 'student' && studentGradeForBadge !== null && isSupportedGrade(studentGradeForBadge)) {
        payload.gradeId = studentGradeForBadge;
      }
      void setDoc(doc(db, 'presence', userUid), payload).catch((err) => {
        console.warn('Presence write failed:', err);
      });

      if (isFullAdminFlag) {
        void setDoc(doc(db, 'presence', 'admin_status'), {
          isOnline: online,
          lastSeenAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        }).catch((err) => {
          console.warn('Admin presence status write failed:', err);
        });
      }
    };

    const clearHideTimer = () => {
      if (hideTimer !== null) {
        window.clearTimeout(hideTimer);
        hideTimer = null;
      }
    };

    writePresence(!document.hidden, true);

    const intervalId = window.setInterval(() => {
      if (!document.hidden && navigator.onLine !== false) {
        writePresence(true, true);
      }
    }, 40_000);

    const handleVisibility = () => {
      if (document.hidden) {
        clearHideTimer();
        // Wait 10s before marking offline to avoid flicker during quick tab switches
        hideTimer = window.setTimeout(() => {
          hideTimer = null;
          if (document.hidden) writePresence(false, true);
        }, 10_000);
      } else {
        clearHideTimer();
        writePresence(true, true);
      }
    };

    const handleFocus = () => {
      if (!document.hidden) {
        clearHideTimer();
        writePresence(true);
      }
    };

    const handleOnline = () => {
      if (!document.hidden) {
        clearHideTimer();
        writePresence(true, true);
      }
    };

    const handleOffline = () => {
      clearHideTimer();
      writePresence(false, true);
    };

    const handlePageHide = () => {
      clearHideTimer();
      writePresence(false, true);
    };

    document.addEventListener('visibilitychange', handleVisibility);
    window.addEventListener('focus', handleFocus);
    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    window.addEventListener('pagehide', handlePageHide);

    return () => {
      clearHideTimer();
      window.clearInterval(intervalId);
      document.removeEventListener('visibilitychange', handleVisibility);
      window.removeEventListener('focus', handleFocus);
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
      window.removeEventListener('pagehide', handlePageHide);
    };
  }, [
    authReady,
    profileReady,
    userUid,
    userEmailVerified,
    isAdminAccount,
    isFullAdminFlag,
    hasProfile,
    studentGradeForBadge,
    presenceDisplayName,
  ]);

  // Silently ensure Web Push subscription stays synced once user already granted permission
  useEffect(() => {
    if (!authReady || !profileReady || !userUid || !userEmailVerified) return;
    if (!isAdminAccount && !hasProfile) return;
    if (getNotificationPermission() !== 'granted') return;
    const role: 'student' | 'admin' | 'viewer' = isFullAdminFlag
      ? 'admin'
      : isAdminAccount
        ? 'viewer'
        : 'student';
    void subscribeToWebPush({
      uid: userUid,
      role,
      gradeId: studentGradeForBadge ?? undefined,
    });
  }, [authReady, profileReady, userUid, userEmailVerified, isAdminAccount, isFullAdminFlag, hasProfile, studentGradeForBadge]);

  // Real-time admin alert listener for student reactions & comments on notifications
  useEffect(() => {
    if (!authReady || !profileReady || !userUid || !isAdminAccount) return;
    let initialized = false;
    const seenIds = new Set<string>();

    const unsub = onSnapshot(
      query(collection(db, 'notificationActivity'), orderBy('createdAt', 'desc'), limit(20)),
      (snap) => {
        if (!initialized) {
          for (const d of snap.docs) seenIds.add(d.id);
          initialized = true;
          return;
        }
        for (const change of snap.docChanges()) {
          if (change.type !== 'added' || seenIds.has(change.doc.id)) continue;
          seenIds.add(change.doc.id);
          const act = change.doc.data() as NotificationActivityItem;
          if (act.role !== 'student') continue;
          const gradeLabel = act.gradeId ? ` (${getGradeShort(act.gradeId)})` : '';
          const shortTitle = (act.notifTitle || 'إشعار').slice(0, 50);
          const replyInfo = act.replyToName ? ` (رد على ${act.replyToName})` : '';
          const text =
            act.kind === 'reaction'
              ? `${act.userName}${gradeLabel} تفاعل بـ ${act.emoji || '👍'} على «${shortTitle}»`
              : act.kind === 'comment_reaction'
                ? `${act.userName}${gradeLabel} تفاعل بـ ${act.emoji || '👍'} على تعليق في «${shortTitle}»${act.commentText ? `: ${(act.commentText || '').slice(0, 60)}` : ''}`
                : `${act.userName}${gradeLabel}${replyInfo} علّق على «${shortTitle}»: ${(act.text || '').slice(0, 80)}`;
          playAlertChime();
          showToast(text, 'info');
          void showAppNotification({
            title:
              act.kind === 'reaction'
                ? 'تفاعل جديد على إشعار'
                : act.kind === 'comment_reaction'
                  ? 'تفاعل جديد على تعليق'
                  : 'تعليق جديد على إشعار',
            body: text,
            tag: `notif-act-${change.doc.id}`,
            url: '/admin?tab=notifications',
          });
        }
      },
      (err) => {
        console.error('Admin notificationActivity alert listener error:', err);
      },
    );

    return unsub;
  }, [authReady, profileReady, userUid, isAdminAccount, showToast]);

  const refreshProfile = useCallback(async () => {
    if (!user) return;
    await loadUserRecords(user);
  }, [user, loadUserRecords]);

  const loginWithGoogle = useCallback(async () => {
    try {
      await setPersistence(auth, browserLocalPersistence);
      await signInWithPopup(auth, googleProvider);
      showToast('تم تسجيل الدخول بنجاح', 'success');
    } catch (error) {
      const msg = error instanceof Error ? error.message : 'تعذر تسجيل الدخول بحساب Google';
      if (!msg.includes('popup-closed-by-user')) {
        showToast('تعذر إتمام تسجيل الدخول، حاول مرة أخرى.', 'error');
      }
    }
  }, [showToast]);

  const logout = useCallback(async () => {
    try {
      if (user?.uid && user.emailVerified) {
        const role: 'student' | 'admin' | 'viewer' = isFullAdminFlag
          ? 'admin'
          : isAdminAccount
            ? 'viewer'
            : 'student';
        const offlinePayload: Record<string, unknown> = {
          uid: user.uid,
          displayName: presenceDisplayName || (role === 'student' ? 'طالب' : 'الإدارة'),
          role,
          isOnline: false,
          lastSeenAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        };
        if (role === 'student' && studentGradeForBadge !== null && isSupportedGrade(studentGradeForBadge)) {
          offlinePayload.gradeId = studentGradeForBadge;
        }
        await Promise.allSettled([
          setDoc(doc(db, 'presence', user.uid), offlinePayload),
          isFullAdminFlag
            ? setDoc(doc(db, 'presence', 'admin_status'), {
                isOnline: false,
                lastSeenAt: serverTimestamp(),
                updatedAt: serverTimestamp(),
              })
            : Promise.resolve(),
          unsubscribeFromWebPush(user.uid),
        ]);
      }
      await signOut(auth);
      clearDriveAccessToken();
      setDriveConnected(false);
      setProfile(null);
      setAdminRole(null);
      setUnreadCount(0);
      updateHint(null);
      showToast('تم تسجيل الخروج بنجاح', 'info');
    } catch {
      showToast('حدث خطأ أثناء تسجيل الخروج', 'error');
    }
  }, [user, isFullAdminFlag, isAdminAccount, presenceDisplayName, studentGradeForBadge, updateHint, showToast]);

  const disconnectGoogleDrive = useCallback(() => {
    clearDriveAccessToken();
    setDriveConnected(false);
  }, []);

  const connectGoogleDrive = useCallback(async (): Promise<string | null> => {
    try {
      await setPersistence(auth, browserLocalPersistence);
      if (auth.currentUser?.email) {
        driveProvider.setCustomParameters({
          login_hint: auth.currentUser.email,
          prompt: 'consent',
        });
      } else {
        driveProvider.setCustomParameters({prompt: 'select_account consent'});
      }
      const result = await signInWithPopup(auth, driveProvider);
      const credential = GoogleAuthProvider.credentialFromResult(result);
      const accessToken = credential?.accessToken || null;
      if (!accessToken) {
        showToast('لم يمنح Google صلاحية الوصول إلى Google Drive. حاول مرة أخرى.', 'error');
        return null;
      }
      setDriveAccessToken(accessToken);
      setDriveConnected(true);
      showToast('تم ربط Google Drive بنجاح في هذه الجلسة', 'success');
      return accessToken;
    } catch (error) {
      const msg = error instanceof Error ? error.message : '';
      if (!msg.includes('popup-closed-by-user')) {
        showToast('تعذر ربط Google Drive. تأكد من السماح بالنوافذ المنبثقة.', 'error');
      }
      return null;
    }
  }, [showToast]);

  const isAdmin = adminRole === 'admin' || adminRole === 'viewer';
  const isFullAdmin = adminRole === 'admin';

  const needsProfileCompletion = Boolean(
    authReady &&
      profileReady &&
      user &&
      !isAdmin &&
      (!profile ||
        !profile.phone ||
        !/^01[0-9]{9}$/.test(profile.phone) ||
        !isValidEgyptianPhone(profile.phone) ||
        !profile.school?.trim() ||
        !isSupportedGrade(profile.gradeId)),
  );

  return (
    <AppContext.Provider
      value={{
        user,
        authReady,
        profileReady,
        cachedUiHint,
        profile,
        needsProfileCompletion,
        adminRole,
        isAdmin,
        isFullAdmin,
        settings,
        theme,
        unreadCount,
        selectedGradeId,
        setSelectedGradeId,
        subjects,
        activeSubjectNames,
        selectedSubject,
        setSelectedSubject,
        refreshSubjects,
        addSubjectQuick,
        toggleTheme,
        loginWithGoogle,
        logout,
        driveConnected,
        connectGoogleDrive,
        disconnectGoogleDrive,
        refreshProfile,
        refreshSettings,
        refreshUnreadCount,
        showToast,
      }}
    >
      {children}

      {needsProfileCompletion && user && (
        <CompleteProfileModal
          uid={user.uid}
          email={user.email || ''}
          photoURL={user.photoURL || ''}
          initialProfile={profile}
          onCompleted={refreshProfile}
          onLogout={logout}
          showToast={showToast}
        />
      )}

      {/* Minimal Toast Queue */}
      <div className="fixed bottom-4 left-4 z-50 flex flex-col gap-2 pointer-events-none max-w-sm">
        {toasts.map((t) => (
          <div
            key={t.id}
            role="status"
            className={`pointer-events-auto rounded-lg border px-4 py-2.5 text-sm font-medium shadow-lg transition-all ${
              t.tone === 'success'
                ? 'bg-emerald-900 border-emerald-800 text-white'
                : t.tone === 'error'
                  ? 'bg-red-900 border-red-800 text-white'
                  : 'bg-slate-900 border-slate-800 text-white dark:bg-white dark:text-slate-900 dark:border-slate-200'
            }`}
          >
            {t.text}
          </div>
        ))}
      </div>
    </AppContext.Provider>
  );
};

export function useApp(): AppContextValue {
  const ctx = useContext(AppContext);
  if (!ctx) throw new Error('useApp must be used within AppProvider');
  return ctx;
}
