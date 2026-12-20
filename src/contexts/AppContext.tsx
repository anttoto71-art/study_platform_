import React, {createContext, useCallback, useContext, useEffect, useState} from 'react';
import {
  browserSessionPersistence,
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
  isSupportedGrade,
  type AdminRole,
  type PlatformSettings,
  type StudentProfile,
  type SubjectItem,
} from '../types';
import {getStoredSubject, getStoredTheme, setStoredSubject, setStoredTheme} from '../utils/storage';
import {isValidEgyptianPhone, naturalCompareAr, normalizeArabicSearch} from '../utils/arabic';
import {CompleteProfileModal} from '../components/CompleteProfileModal';

export interface ToastMessage {
  id: string;
  text: string;
  tone: 'info' | 'success' | 'error';
}

interface AppContextValue {
  user: User | null;
  authReady: boolean;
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

  const loadUserRecords = useCallback(async (firebaseUser: User) => {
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
      if (role === 'admin' && firebaseUser.emailVerified) {
        // Silently clean up any legacy stray student/leaderboard records for this admin account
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
      }
    } catch (error) {
      handleFirestoreError(error, OperationType.GET, `students/${firebaseUser.uid}`);
    }
  }, []);

  const refreshUnreadCount = useCallback(async () => {
    const isAdminAccount = adminRole === 'admin' || adminRole === 'viewer';
    if (!user || (!isAdminAccount && !profile)) {
      setUnreadCount(0);
      return;
    }
    try {
      const [notifSnap, readsSnap] = await Promise.all([
        getDocs(query(collection(db, 'notifications'), limit(50))),
        getDocs(query(collection(db, 'notificationReads'), where('uid', '==', user.uid), limit(100))),
      ]);
      const readIds = new Set(readsSnap.docs.map((d) => String(d.data().notifId)));
      const relevant = notifSnap.docs.filter((d) => {
        const data = d.data();
        const isForMe =
          data.target === 'all' ||
          data.targetUid === user.uid ||
          (!isAdminAccount && profile && data.gradeId === profile.gradeId);
        return isForMe && !readIds.has(d.id);
      });
      setUnreadCount(relevant.length);
    } catch {
      // ignore non-critical badge count error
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
      () => {
        // Keep default settings on offline/permission error
      },
    );
    return unsub;
  }, []);

  // Live real-time listener for subjects (updates Home, Library, Exams, Practice & Admin instantly)
  useEffect(() => {
    const unsub = onSnapshot(
      query(collection(db, 'subjects'), limit(100)),
      (snap) => {
        const list = snap.docs
          .map((d) => ({id: d.id, ...(d.data() as Omit<SubjectItem, 'id'>)}))
          .sort((a, b) => a.orderIndex - b.orderIndex || naturalCompareAr(a.name, b.name));
        setSubjects(list);
      },
      () => {
        // Keep fallback DEFAULT_SUBJECT_NAMES on offline error
      },
    );
    return unsub;
  }, []);

  useEffect(() => {
    let unsub: (() => void) | undefined;
    let active = true;

    // Wait for per-tab browserSessionPersistence before listening to auth state
    void authPersistenceReady.then(() => {
      if (!active) return;
      unsub = onAuthStateChanged(auth, async (firebaseUser) => {
        setUser(firebaseUser);
        if (firebaseUser) {
          try {
            await loadUserRecords(firebaseUser);
          } catch (err) {
            console.error(err);
          }
        } else {
          setProfile(null);
          setAdminRole(null);
          setUnreadCount(0);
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
  }, [loadUserRecords]);

  // Live real-time listener for non-admin student profile (reflects admin edits immediately)
  const userUid = user?.uid ?? null;
  const isAdminAccount = adminRole === 'admin' || adminRole === 'viewer';
  const studentGradeForBadge = profile?.gradeId ?? null;
  const hasProfile = Boolean(profile);

  useEffect(() => {
    if (!authReady || !userUid || isAdminAccount) return;
    const unsub = onSnapshot(
      doc(db, 'students', userUid),
      (snap) => {
        if (snap.exists()) {
          const p = snap.data() as StudentProfile;
          setProfile(p);
          if (isSupportedGrade(p.gradeId)) {
            setSelectedGradeId(p.gradeId);
          }
        }
      },
      () => {
        // non-blocking
      },
    );
    return unsub;
  }, [authReady, userUid, isAdminAccount]);

  // Live real-time listener for unread notification count badge
  useEffect(() => {
    if (!authReady || !userUid || (!isAdminAccount && !hasProfile)) {
      setUnreadCount(0);
      return;
    }
    let latestNotifs: Array<{id: string; target?: string; targetUid?: string; gradeId?: number}> = [];
    let latestReadIds = new Set<string>();

    const recomputeUnread = () => {
      const relevant = latestNotifs.filter((n) => {
        const isForMe =
          n.target === 'all' ||
          n.targetUid === userUid ||
          (!isAdminAccount && studentGradeForBadge !== null && n.gradeId === studentGradeForBadge);
        return isForMe && !latestReadIds.has(n.id);
      });
      setUnreadCount(relevant.length);
    };

    const unsubNotifs = onSnapshot(
      query(collection(db, 'notifications'), limit(50)),
      (snap) => {
        latestNotifs = snap.docs.map((d) => {
          const data = d.data();
          return {
            id: d.id,
            target: typeof data.target === 'string' ? data.target : undefined,
            targetUid: typeof data.targetUid === 'string' ? data.targetUid : undefined,
            gradeId: typeof data.gradeId === 'number' ? data.gradeId : undefined,
          };
        });
        recomputeUnread();
      },
      () => {},
    );

    const unsubReads = onSnapshot(
      query(collection(db, 'notificationReads'), where('uid', '==', userUid), limit(100)),
      (snap) => {
        latestReadIds = new Set(snap.docs.map((d) => String(d.data().notifId)));
        recomputeUnread();
      },
      () => {},
    );

    return () => {
      unsubNotifs();
      unsubReads();
    };
  }, [authReady, userUid, isAdminAccount, hasProfile, studentGradeForBadge]);

  const refreshProfile = useCallback(async () => {
    if (!user) return;
    await loadUserRecords(user);
  }, [user, loadUserRecords]);

  const loginWithGoogle = useCallback(async () => {
    try {
      await setPersistence(auth, browserSessionPersistence);
      await signInWithPopup(auth, googleProvider);
      showToast('تم تسجيل الدخول بنجاح في هذه التابة', 'success');
    } catch (error) {
      const msg = error instanceof Error ? error.message : 'تعذر تسجيل الدخول بحساب Google';
      if (!msg.includes('popup-closed-by-user')) {
        showToast('تعذر إتمام تسجيل الدخول، حاول مرة أخرى.', 'error');
      }
    }
  }, [showToast]);

  const logout = useCallback(async () => {
    try {
      await signOut(auth);
      clearDriveAccessToken();
      setDriveConnected(false);
      setProfile(null);
      setAdminRole(null);
      setUnreadCount(0);
      showToast('تم تسجيل الخروج من هذه التابة فقط', 'info');
    } catch {
      showToast('حدث خطأ أثناء تسجيل الخروج', 'error');
    }
  }, [showToast]);

  const disconnectGoogleDrive = useCallback(() => {
    clearDriveAccessToken();
    setDriveConnected(false);
  }, []);

  const connectGoogleDrive = useCallback(async (): Promise<string | null> => {
    try {
      await setPersistence(auth, browserSessionPersistence);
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

  // Require mandatory phone, grade (4-9), and school for all non-admin students
  const needsProfileCompletion = Boolean(
    authReady &&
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
