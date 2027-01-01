import React, {createContext, useCallback, useContext, useEffect, useState} from 'react';
import {
  browserLocalPersistence,
  GoogleAuthProvider,
  onAuthStateChanged,
  reauthenticateWithPopup,
  setPersistence,
  signInWithPopup,
  signOut,
  updateProfile,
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
  fetchPublicSnapshot,
} from '../lib/firebase';
import {
  isQuotaErrorMessage,
  isQuotaExhaustedNow,
  markQuotaExhausted,
  recordFirestoreUsage,
} from '../utils/firestoreUsageTracker';
import {
  BOOTSTRAP_ADMIN_EMAIL,
  DEFAULT_LIBRARY_INFO,
  DEFAULT_SETTINGS,
  DEFAULT_SUBJECT_NAMES,
  getGradeShort,
  isSupportedGrade,
  type AdminMember,
  type AdminRole,
  type LibraryInfoSettings,
  type NotificationActivityItem,
  type PlatformSettings,
  type PublicStaffMember,
  type StaffRequest,
  type StudentProfile,
  type SubjectItem,
  type UserRoleTag,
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
import {propagateAdminDisplayName} from '../utils/adminNameSync';
import {
  buildSimulatedFirebaseUser,
  isViewAsExisting as checkViewAsExisting,
  isViewAsSandbox as checkViewAsSandbox,
  readStoredViewAs,
  writeStoredViewAs,
  type ViewAsTarget,
} from '../types/viewAs';

export interface ToastMessage {
  id: string;
  text: string;
  tone: 'info' | 'success' | 'error';
}

export interface UiUserHint {
  uid: string;
  displayName: string;
  photoURL?: string;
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
      photoURL: typeof parsed.photoURL === 'string' ? parsed.photoURL.slice(0, 500) : '',
      isAdmin: Boolean(parsed.isAdmin),
      role:
        parsed.role === 'admin' ||
        parsed.role === 'viewer' ||
        parsed.role === 'teacher' ||
        parsed.role === 'librarian'
          ? parsed.role
          : null,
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
  adminMember: AdminMember | null;
  adminDisplayName: string;
  adminPhotoURL: string;
  updateAdminDisplayName: (newName: string) => Promise<boolean>;
  isAdmin: boolean;
  isFullAdmin: boolean;
  isTeacher: boolean;
  isLibrarian: boolean;
  isStaff: boolean;
  isStaffSuspended: boolean;
  staffRequest: StaffRequest | null;
  libraryInfo: LibraryInfoSettings;
  libraryLogoUrl: string;
  publicStaff: PublicStaffMember[];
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
  // Admin View-As simulation controls
  realUser: User | null;
  realIsFullAdmin: boolean;
  viewAs: ViewAsTarget | null;
  isViewAsSandbox: boolean;
  isViewAsExisting: boolean;
  viewAsModalOpen: boolean;
  setViewAsModalOpen: (open: boolean) => void;
  startViewAs: (target: ViewAsTarget) => void;
  exitViewAs: () => void;
  notifyImpersonatedChange: (summary: string, link?: string) => Promise<void>;
}

const AppContext = createContext<AppContextValue | null>(null);

export const AppProvider: React.FC<{children: React.ReactNode}> = ({children}) => {
  const [user, setUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [profileReady, setProfileReady] = useState(false);
  const [cachedUiHint, setCachedUiHint] = useState<UiUserHint | null>(() => readUiHint());
  const [profile, setProfile] = useState<StudentProfile | null>(null);
  const [adminRole, setAdminRole] = useState<AdminRole | null>(null);
  const [adminMember, setAdminMember] = useState<AdminMember | null>(null);
  const [adminDisplayName, setAdminDisplayName] = useState('');
  const [adminPhotoURL, setAdminPhotoURL] = useState('');
  const [staffRequest, setStaffRequest] = useState<StaffRequest | null>(null);
  const [libraryInfo, setLibraryInfo] = useState<LibraryInfoSettings>(DEFAULT_LIBRARY_INFO);
  const [libraryLogoUrl, setLibraryLogoUrl] = useState('');
  const [publicStaff, setPublicStaff] = useState<PublicStaffMember[]>([]);
  const [settings, setSettings] = useState<PlatformSettings>(DEFAULT_SETTINGS);
  const [theme, setTheme] = useState<'light' | 'dark'>(() => getStoredTheme());
  const [unreadCount, setUnreadCount] = useState(0);
  const [selectedGradeId, setSelectedGradeId] = useState(4);
  const [subjects, setSubjects] = useState<SubjectItem[]>([]);
  const [selectedSubject, setSelectedSubjectState] = useState<string>(() => getStoredSubject());
  const [driveConnected, setDriveConnected] = useState(() => Boolean(getDriveAccessToken()));
  const [toasts, setToasts] = useState<ToastMessage[]>([]);
  const [viewAs, setViewAsState] = useState<ViewAsTarget | null>(() => readStoredViewAs());
  const [viewAsModalOpen, setViewAsModalOpen] = useState(false);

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
      // 1. Check Admin/Viewer/Teacher/Librarian role
      let role: AdminRole | null = null;
      let loadedMember: AdminMember | null = null;
      let existingAdminName = '';
      let existingAdminPhoto = '';
      if (firebaseUser.emailVerified && firebaseUser.email === BOOTSTRAP_ADMIN_EMAIL) {
        role = 'admin';
      }
      try {
        const adminSnap = await getDoc(doc(db, 'admins', firebaseUser.uid));
        if (adminSnap.exists()) {
          const data = adminSnap.data() as AdminMember;
          loadedMember = {...data, uid: firebaseUser.uid};
          if (
            !role &&
            (data.role === 'admin' ||
              data.role === 'viewer' ||
              data.role === 'teacher' ||
              data.role === 'librarian')
          ) {
            role = data.role;
          }
          existingAdminName = (data.displayName || '').trim().slice(0, 100);
          existingAdminPhoto = (data.photoURL || '').trim().slice(0, 500);
        }
      } catch {
        // non-staff user
      }
      setAdminRole(role);
      setAdminMember(loadedMember);

      // 2. Staff accounts (admin/viewer/teacher/librarian) are NEVER students.
      if (role !== null) {
        setProfile(null);
        const googleProviderName = (
          firebaseUser.providerData?.find((p) => p.providerId === 'google.com')?.displayName || ''
        )
          .trim()
          .slice(0, 100);
        const authDisplayName = (firebaseUser.displayName || '').trim().slice(0, 100);
        const latestGoogleName = googleProviderName || authDisplayName;
        const lastGoogleKey = `study_admin_last_google_name_${firebaseUser.uid}`;
        const customFlagKey = `study_admin_custom_name_${firebaseUser.uid}`;

        let lastGoogleName = '';
        let hasCustomName = false;
        try {
          lastGoogleName = (localStorage.getItem(lastGoogleKey) || '').trim();
          hasCustomName = localStorage.getItem(customFlagKey) === '1';
        } catch {
          // ignore storage errors
        }

        const googleNameChanged =
          Boolean(latestGoogleName) &&
          ((Boolean(lastGoogleName) && latestGoogleName !== lastGoogleName) ||
            (!hasCustomName && Boolean(existingAdminName) && latestGoogleName !== existingAdminName));

        const resolvedName = (
          googleNameChanged
            ? latestGoogleName
            : existingAdminName || latestGoogleName || (role === 'teacher' ? 'المعلم' : role === 'librarian' ? 'المكتبة' : 'الإدارة')
        )
          .trim()
          .slice(0, 100);
        const resolvedPhoto = (firebaseUser.photoURL || existingAdminPhoto || '').trim().slice(0, 500);

        setAdminDisplayName(resolvedName);
        setAdminPhotoURL(resolvedPhoto);
        updateHint({
          uid: firebaseUser.uid,
          displayName: resolvedName,
          photoURL: resolvedPhoto,
          isAdmin: role === 'admin' || role === 'viewer',
          role,
        });

        try {
          if (latestGoogleName) {
            localStorage.setItem(lastGoogleKey, latestGoogleName);
          }
          if (googleNameChanged) {
            localStorage.removeItem(customFlagKey);
          }
        } catch {
          // ignore storage errors
        }

        // Seed or sync admin record displayName/photoURL across Firestore when missing or Google name changed
        if (role === 'admin' && firebaseUser.emailVerified) {
          const adminRef = doc(db, 'admins', firebaseUser.uid);
          if (!existingAdminName) {
            void setDoc(adminRef, {
              uid: firebaseUser.uid,
              email: firebaseUser.email || '',
              displayName: resolvedName,
              ...(resolvedPhoto ? {photoURL: resolvedPhoto} : {}),
              role: 'admin',
              createdBy: firebaseUser.uid,
              createdAt: serverTimestamp(),
            }).catch(() => {});
          } else if (googleNameChanged) {
            const patch: Record<string, unknown> = {displayName: resolvedName};
            if (resolvedPhoto) patch.photoURL = resolvedPhoto;
            void updateDoc(adminRef, patch).catch(() => {});
            void propagateAdminDisplayName({
              uid: firebaseUser.uid,
              newName: resolvedName,
              oldName: existingAdminName,
              photoURL: resolvedPhoto,
            });
          } else if (resolvedPhoto && resolvedPhoto !== existingAdminPhoto) {
            void updateDoc(adminRef, {photoURL: resolvedPhoto}).catch(() => {});
          }
          if (googleNameChanged && authDisplayName !== resolvedName && auth.currentUser) {
            void updateProfile(auth.currentUser, {displayName: resolvedName}).catch(() => {});
          }
          void deleteDoc(doc(db, 'students', firebaseUser.uid)).catch(() => {});
          void deleteDoc(doc(db, 'leaderboardEntries', firebaseUser.uid)).catch(() => {});
        }
        setProfileReady(true);
        return;
      }

      setAdminDisplayName('');
      setAdminPhotoURL('');

      // 3. Load student profile for non-admin accounts (do NOT auto-create silently)
      try {
        const stuRef = doc(db, 'students', firebaseUser.uid);
        const stuSnap = await getDoc(stuRef);
        if (stuSnap.exists()) {
          const p = stuSnap.data() as StudentProfile;
          const freshPhoto = (firebaseUser.photoURL || p.photoURL || '').trim().slice(0, 500);
          setProfile({...p, photoURL: freshPhoto || p.photoURL});
          updateHint({
            uid: firebaseUser.uid,
            displayName: (p.displayName || '').trim().slice(0, 100),
            photoURL: freshPhoto,
            isAdmin: false,
            role: null,
          });
          if (isSupportedGrade(p.gradeId)) {
            setSelectedGradeId(p.gradeId);
          }
          if (firebaseUser.emailVerified) {
            const stuPatch: Record<string, unknown> = {
              lastSeenAt: serverTimestamp(),
              updatedAt: serverTimestamp(),
            };
            if (freshPhoto && freshPhoto !== (p.photoURL || '').trim()) {
              stuPatch.photoURL = freshPhoto;
            }
            void updateDoc(stuRef, stuPatch).catch(() => {});
          }
        } else {
          setProfile(null);
          updateHint({
            uid: firebaseUser.uid,
            displayName: '',
            photoURL: (firebaseUser.photoURL || '').trim().slice(0, 500),
            isAdmin: false,
            role: null,
          });
        }
        // Also fetch any pending/rejected self-service teacher/library request
        if (firebaseUser.emailVerified) {
          try {
            const reqSnap = await getDoc(doc(db, 'staffRequests', firebaseUser.uid));
            setStaffRequest(reqSnap.exists() ? (reqSnap.data() as StaffRequest) : null);
          } catch {
            setStaffRequest(null);
          }
        } else {
          setStaffRequest(null);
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
    const isAnyStaff = adminRole !== null;
    if (!user || isAnyStaff || !profile) {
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

  // Live real-time listener for public library phone/contact info
  useEffect(() => {
    const unsub = onSnapshot(
      doc(db, 'settings', 'libraryInfo'),
      (snap) => {
        if (snap.exists()) {
          setLibraryInfo({...DEFAULT_LIBRARY_INFO, ...(snap.data() as LibraryInfoSettings)});
        }
      },
      () => {},
    );
    return unsub;
  }, []);

  // Live real-time listener for public library logo/photo only when hasImage is true
  useEffect(() => {
    if (!libraryInfo.hasImage) {
      setLibraryLogoUrl('');
      return;
    }
    const unsub = onSnapshot(
      doc(db, 'settings', 'libraryLogo'),
      (snap) => {
        if (snap.exists()) {
          setLibraryLogoUrl(String(snap.data().dataUrl || ''));
        } else {
          setLibraryLogoUrl('');
        }
      },
      () => setLibraryLogoUrl(''),
    );
    return unsub;
  }, [libraryInfo.hasImage]);

  // Hydrate public catalog metadata from CDN-cached /api/public-snapshot first
  // (1,000 concurrent visitors share ~1 Firestore read/30s), with safe Firestore fallback
  useEffect(() => {
    let active = true;
    void fetchPublicSnapshot().then((snap) => {
      if (!active || !snap?.ok) return;
      if (snap.settings) {
        setSettings((prev) => ({
          ...DEFAULT_SETTINGS,
          ...prev,
          ...(snap.settings as unknown as Partial<PlatformSettings>),
        }));
      }
      if (Array.isArray(snap.publicStaff) && snap.publicStaff.length > 0) {
        const list = snap.publicStaff
          .map((d) => ({...(d as unknown as PublicStaffMember), uid: String((d as {uid?: unknown; id?: unknown}).uid || (d as {id?: unknown}).id || '')}))
          .filter((d) => d.uid)
          .sort((a, b) => naturalCompareAr(a.displayName, b.displayName));
        setPublicStaff(list);
      }
      if (Array.isArray(snap.subjects) && snap.subjects.length > 0) {
        const list = snap.subjects
          .map((d) => ({...(d as unknown as SubjectItem), id: String((d as {id?: unknown}).id || '')}))
          .filter((d) => d.id)
          .sort((a, b) => a.orderIndex - b.orderIndex || naturalCompareAr(a.name, b.name));
        setSubjects(list);
      }
    });

    const unsubStaff = onSnapshot(
      query(collection(db, 'publicStaff'), limit(60)),
      (snap) => {
        recordFirestoreUsage('realtime', snap.docChanges().length || 1, 'publicStaff');
        const list = snap.docs
          .map((d) => ({...(d.data() as PublicStaffMember), uid: d.id}))
          .sort((a, b) => naturalCompareAr(a.displayName, b.displayName));
        setPublicStaff(list);
      },
      (err) => {
        if (isQuotaErrorMessage(err)) markQuotaExhausted(err.message);
      },
    );

    const unsubSubjects = onSnapshot(
      query(collection(db, 'subjects'), limit(60)),
      (snap) => {
        recordFirestoreUsage('realtime', snap.docChanges().length || 1, 'subjects');
        const list = snap.docs
          .map((d) => ({id: d.id, ...(d.data() as Omit<SubjectItem, 'id'>)}))
          .sort((a, b) => a.orderIndex - b.orderIndex || naturalCompareAr(a.name, b.name));
        setSubjects(list);
      },
      (err) => {
        if (isQuotaErrorMessage(err)) markQuotaExhausted(err.message);
      },
    );

    return () => {
      active = false;
      unsubStaff();
      unsubSubjects();
    };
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
          setAdminMember(null);
          setAdminDisplayName('');
          setAdminPhotoURL('');
          setStaffRequest(null);
          setUnreadCount(0);
          setProfileReady(true);
          updateHint(null);
          clearDriveAccessToken();
          setDriveConnected(false);
          setViewAsState(null);
          writeStoredViewAs(null);
          setViewAsModalOpen(false);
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
  const isTeacherFlag = adminRole === 'teacher' && adminMember?.isActive !== false;
  const isLibrarianFlag = adminRole === 'librarian' && adminMember?.isActive !== false;
  const isStaffSuspendedFlag =
    (adminRole === 'teacher' || adminRole === 'librarian') && adminMember?.isActive === false;
  const isAnyStaffAccount = adminRole !== null;
  const isActiveStaffAccount = isAdminAccount || isTeacherFlag || isLibrarianFlag;
  const studentGradeForBadge = profile?.gradeId ?? null;
  const hasProfile = Boolean(profile);

  // Only a real full admin may hold an active View-As session
  const activeViewAs: ViewAsTarget | null = isFullAdminFlag ? viewAs : null;
  const activeViewAsSandbox = checkViewAsSandbox(activeViewAs);
  const activeViewAsExisting = checkViewAsExisting(activeViewAs);

  useEffect(() => {
    if (authReady && profileReady && !isFullAdminFlag && viewAs !== null) {
      setViewAsState(null);
      writeStoredViewAs(null);
    }
  }, [authReady, profileReady, isFullAdminFlag, viewAs]);

  // Live listener for non-staff user's pending/approved/rejected teacher or library join request
  useEffect(() => {
    if (!authReady || !userUid || !userEmailVerified || isAnyStaffAccount) {
      if (isAnyStaffAccount) setStaffRequest(null);
      return;
    }
    const unsub = onSnapshot(
      doc(db, 'staffRequests', userUid),
      (snap) => {
        if (snap.exists()) {
          const reqData = snap.data() as StaffRequest;
          setStaffRequest(reqData);
          if (reqData.status === 'approved' && auth.currentUser) {
            void loadUserRecords(auth.currentUser);
          }
        } else {
          setStaffRequest(null);
        }
      },
      () => {},
    );
    return unsub;
  }, [authReady, userUid, userEmailVerified, isAnyStaffAccount, loadUserRecords]);

  // Live real-time listener for non-staff student profile (keeps name, photo & grade synced everywhere)
  useEffect(() => {
    if (!authReady || !userUid || isAnyStaffAccount) return;
    const unsub = onSnapshot(
      doc(db, 'students', userUid),
      (snap) => {
        if (snap.exists()) {
          const p = snap.data() as StudentProfile;
          const freshPhoto = (user?.photoURL || p.photoURL || '').trim().slice(0, 500);
          setProfile(p);
          updateHint({
            uid: userUid,
            displayName: (p.displayName || '').trim().slice(0, 100),
            photoURL: freshPhoto,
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
  }, [authReady, userUid, isAnyStaffAccount, updateHint, user?.photoURL]);

  // Live real-time listener for staff doc (propagates role, specialty, permissions & active status instantly)
  useEffect(() => {
    if (!authReady || !userUid || !isAnyStaffAccount) return;
    const unsub = onSnapshot(
      doc(db, 'admins', userUid),
      (snap) => {
        if (!snap.exists()) return;
        const data = snap.data() as AdminMember;
        setAdminMember({...data, uid: userUid});
        const nextRole: AdminRole =
          data.role === 'admin' ||
          data.role === 'viewer' ||
          data.role === 'teacher' ||
          data.role === 'librarian'
            ? data.role
            : adminRole ?? 'viewer';
        setAdminRole(nextRole);
        const fallbackLabel =
          nextRole === 'teacher' ? 'المعلم' : nextRole === 'librarian' ? 'المكتبة' : 'الإدارة';
        const nextName = (data.displayName || user?.displayName || fallbackLabel).trim().slice(0, 100);
        const nextPhoto = (user?.photoURL || data.photoURL || '').trim().slice(0, 500);
        setAdminDisplayName(nextName);
        setAdminPhotoURL(nextPhoto);
        updateHint({
          uid: userUid,
          displayName: nextName,
          photoURL: nextPhoto,
          isAdmin: nextRole === 'admin' || nextRole === 'viewer',
          role: nextRole,
        });
      },
      () => {},
    );
    return unsub;
  }, [authReady, userUid, isAnyStaffAccount, adminRole, updateHint, user?.displayName, user?.photoURL]);

  const studentDisplayName = profile?.displayName ?? '';
  const studentPhotoForSync = (profile?.photoURL || user?.photoURL || '').trim().slice(0, 500);

  // Sync non-PII classmate directory entry for same-grade @mentions (guarded against no-op writes & paused during View-As)
  useEffect(() => {
    if (activeViewAs) return;
    if (!authReady || !profileReady || !userUid || !userEmailVerified || isAnyStaffAccount || !hasProfile) return;
    const cleanName = studentDisplayName.trim().slice(0, 100);
    if (!cleanName || studentGradeForBadge === null || !isSupportedGrade(studentGradeForBadge)) return;
    const syncKey = `classmate_synced_${userUid}`;
    const signature = `${cleanName}|${studentGradeForBadge}|${studentPhotoForSync}`;
    try {
      if (localStorage.getItem(syncKey) === signature) return;
    } catch {
      // ignore storage errors
    }
    const payload: Record<string, unknown> = {
      uid: userUid,
      displayName: cleanName,
      gradeId: studentGradeForBadge,
      updatedAt: serverTimestamp(),
    };
    if (studentPhotoForSync) payload.photoURL = studentPhotoForSync;
    void setDoc(doc(db, 'classmates', userUid), payload)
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
  }, [activeViewAs, authReady, profileReady, userUid, userEmailVerified, isAnyStaffAccount, hasProfile, studentDisplayName, studentGradeForBadge, studentPhotoForSync]);

  // Live real-time listener for student unread notification count (staff accounts always see 0)
  useEffect(() => {
    if (!authReady || !profileReady || !userUid || isAnyStaffAccount || !hasProfile) {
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

    let unsubNotifs: (() => void) | null = null;
    let currentTeacherKey = '';

    const bindNotifs = (teacherUids: string[]) => {
      const nextKey = teacherUids.join(',');
      if (unsubNotifs && nextKey === currentTeacherKey) return;
      currentTeacherKey = nextKey;
      if (unsubNotifs) unsubNotifs();
      unsubNotifs = subscribeToUserNotifications({
        uid: userUid,
        isAdmin: false,
        gradeId: studentGradeForBadge,
        enrolledTeacherUids: teacherUids,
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
    };

    bindNotifs([]);

    const unsubEnrollments = onSnapshot(
      query(collection(db, 'teacherEnrollments'), where('studentUid', '==', userUid), limit(50)),
      (snap) => {
        const approved = snap.docs
          .filter((d) => d.data().status === 'approved')
          .map((d) => String(d.data().teacherUid || ''))
          .filter(Boolean)
          .sort();
        bindNotifs(approved);
      },
      () => {
        // keep default notifications listener active
      },
    );

    const unsubReads = onSnapshot(
      query(collection(db, 'notificationReads'), where('uid', '==', userUid), limit(300)),
      (snap) => {
        recordFirestoreUsage('realtime', snap.docChanges().length || 1, 'notificationReads');
        latestReadIds = new Set(snap.docs.map((d) => String(d.data().notifId)));
        readsLoaded = true;
        recomputeUnread();
      },
      (err) => {
        if (isQuotaErrorMessage(err)) markQuotaExhausted(err.message);
        console.error('NotificationReads listener error:', err);
        readsLoaded = true;
        recomputeUnread();
      },
    );

    const unsubHidden = onSnapshot(
      query(collection(db, 'notificationHidden'), where('uid', '==', userUid), limit(300)),
      (snap) => {
        recordFirestoreUsage('realtime', snap.docChanges().length || 1, 'notificationHidden');
        latestHiddenIds = new Set(snap.docs.map((d) => String(d.data().notifId)));
        hiddenLoaded = true;
        recomputeUnread();
      },
      (err) => {
        if (isQuotaErrorMessage(err)) markQuotaExhausted(err.message);
        console.error('NotificationHidden listener error:', err);
        hiddenLoaded = true;
        recomputeUnread();
      },
    );

    return () => {
      if (unsubNotifs) unsubNotifs();
      unsubEnrollments();
      unsubReads();
      unsubHidden();
    };
  }, [authReady, profileReady, userUid, isAnyStaffAccount, hasProfile, studentGradeForBadge]);

  // Real-time presence heartbeat (presence/{uid} + presence/admin_status for full admin)
  const presenceDisplayName = (
    isAnyStaffAccount
      ? adminDisplayName || user?.displayName || (isTeacherFlag ? 'المعلم' : isLibrarianFlag ? 'المكتبة' : 'الإدارة')
      : profile?.displayName || (cachedUiHint?.uid === userUid ? cachedUiHint.displayName : '') || 'طالب'
  )
    .trim()
    .slice(0, 100);

  const presencePhotoURL = (
    isAnyStaffAccount
      ? adminPhotoURL || user?.photoURL || ''
      : profile?.photoURL || user?.photoURL || ''
  )
    .trim()
    .slice(0, 500);

  useEffect(() => {
    if (activeViewAs) return;
    if (!authReady || !profileReady || !userUid || !userEmailVerified) return;
    if (!isActiveStaffAccount && !hasProfile) return;
    if (isStaffSuspendedFlag) return;

    const role: UserRoleTag = isFullAdminFlag
      ? 'admin'
      : isAdminAccount
        ? 'viewer'
        : isTeacherFlag
          ? 'teacher'
          : isLibrarianFlag
            ? 'librarian'
            : 'student';

    let hideTimer: number | null = null;
    let lastOnlineWriteAt = 0;
    let isMarkedOnline = false;

    const writePresence = (online: boolean, force = false) => {
      const now = Date.now();
      if (isQuotaExhaustedNow()) return;
      if (online && !force && isMarkedOnline && now - lastOnlineWriteAt < 90_000) return;
      if (!online && !force && !isMarkedOnline) return;
      if (online) {
        lastOnlineWriteAt = now;
        isMarkedOnline = true;
      } else {
        isMarkedOnline = false;
      }

      const payload: Record<string, unknown> = {
        uid: userUid,
        displayName: presenceDisplayName || (role === 'student' ? 'طالب' : 'الإدارة'),
        role,
        isOnline: online,
        lastSeenAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      };
      if (presencePhotoURL) payload.photoURL = presencePhotoURL;
      if (role === 'student' && studentGradeForBadge !== null && isSupportedGrade(studentGradeForBadge)) {
        payload.gradeId = studentGradeForBadge;
      }
      recordFirestoreUsage('writes', 1, 'presence');
      void setDoc(doc(db, 'presence', userUid), payload).catch((err) => {
        if (isQuotaErrorMessage(err)) markQuotaExhausted(err.message);
        console.warn('Presence write failed:', err);
      });

      if (isFullAdminFlag) {
        const statusPayload: Record<string, unknown> = {
          isOnline: online,
          displayName: presenceDisplayName || 'الإدارة',
          adminUid: userUid,
          lastSeenAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        };
        if (presencePhotoURL) statusPayload.photoURL = presencePhotoURL;
        recordFirestoreUsage('writes', 1, 'admin_status');
        void setDoc(doc(db, 'presence', 'admin_status'), statusPayload).catch((err) => {
          if (isQuotaErrorMessage(err)) markQuotaExhausted(err.message);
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

    // Optimized hybrid heartbeat: instant on open/offline, slow in background (3m staff / 5m student)
    const heartbeatMs = isAnyStaffAccount ? 180_000 : 300_000;
    const intervalId = window.setInterval(() => {
      if (!document.hidden && navigator.onLine !== false && !isQuotaExhaustedNow()) {
        writePresence(true, true);
      }
    }, heartbeatMs);

    const handleVisibility = () => {
      if (document.hidden) {
        clearHideTimer();
        // Wait 60s before marking offline to avoid 4 wasted writes on quick tab switches
        hideTimer = window.setTimeout(() => {
          hideTimer = null;
          if (document.hidden) writePresence(false);
        }, 60_000);
      } else {
        clearHideTimer();
        writePresence(true);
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
    activeViewAs,
    authReady,
    profileReady,
    userUid,
    userEmailVerified,
    isActiveStaffAccount,
    isStaffSuspendedFlag,
    isAdminAccount,
    isFullAdminFlag,
    isTeacherFlag,
    isLibrarianFlag,
    hasProfile,
    studentGradeForBadge,
    presenceDisplayName,
    presencePhotoURL,
  ]);

  // Silently ensure Web Push subscription stays synced once user already granted permission (paused during View-As)
  useEffect(() => {
    if (activeViewAs) return;
    if (!authReady || !profileReady || !userUid || !userEmailVerified) return;
    if (!isActiveStaffAccount && !hasProfile) return;
    if (isStaffSuspendedFlag) return;
    if (getNotificationPermission() !== 'granted') return;
    const role: UserRoleTag = isFullAdminFlag
      ? 'admin'
      : isAdminAccount
        ? 'viewer'
        : isTeacherFlag
          ? 'teacher'
          : isLibrarianFlag
            ? 'librarian'
            : 'student';
    const syncPush = () => {
      void subscribeToWebPush({
        uid: userUid,
        role,
        gradeId: studentGradeForBadge ?? undefined,
      });
    };
    syncPush();

    if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
      const onSwMessage = (event: MessageEvent) => {
        if ((event.data as {type?: string})?.type === 'PUSH_SUBSCRIPTION_CHANGED') {
          syncPush();
        }
      };
      navigator.serviceWorker.addEventListener('message', onSwMessage);
      return () => navigator.serviceWorker.removeEventListener('message', onSwMessage);
    }
    return undefined;
  }, [
    activeViewAs,
    authReady,
    profileReady,
    userUid,
    userEmailVerified,
    isActiveStaffAccount,
    isStaffSuspendedFlag,
    isAdminAccount,
    isFullAdminFlag,
    isTeacherFlag,
    isLibrarianFlag,
    hasProfile,
    studentGradeForBadge,
  ]);

  // Real-time admin alert listener for student reactions & comments on notifications (paused during View-As)
  useEffect(() => {
    if (activeViewAs) return;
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
            type: 'reply_mention',
          });
        }
      },
      (err) => {
        console.error('Admin notificationActivity alert listener error:', err);
      },
    );

    return unsub;
  }, [activeViewAs, authReady, profileReady, userUid, isAdminAccount, showToast]);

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

  const startViewAs = useCallback(
    (target: ViewAsTarget) => {
      if (!isFullAdminFlag) return;
      setViewAsState(target);
      writeStoredViewAs(target);
      if (target.kind === 'existing_student' || target.kind === 'new_student') {
        if (isSupportedGrade(target.student.gradeId)) {
          setSelectedGradeId(target.student.gradeId);
        }
      }
      // Deliberately NO Firestore write, presence update, or notification on enter
    },
    [isFullAdminFlag],
  );

  const exitViewAs = useCallback(() => {
    setViewAsState(null);
    writeStoredViewAs(null);
    // Deliberately NO Firestore write or notification on exit
  }, []);

  const notifyImpersonatedChange = useCallback(
    async (summary: string, link?: string) => {
      if (!isFullAdminFlag || !user || !activeViewAs || !checkViewAsExisting(activeViewAs)) return;
      const cleanSummary = summary.trim().slice(0, 320);
      if (!cleanSummary) return;
      if (!('uid' in activeViewAs) || !activeViewAs.uid) return;
      const targetUid = activeViewAs.uid;
      const defaultLink =
        activeViewAs.kind === 'existing_teacher'
          ? '/admin?tab=teacher_home'
          : activeViewAs.kind === 'existing_librarian'
            ? '/admin?tab=print'
            : '/notifications';
      try {
        await setDoc(doc(collection(db, 'notifications')), {
          target: `user_${targetUid}`,
          targetUid,
          title: 'تعديل من إدارة المنصة على حسابك',
          body: `قامت إدارة المنصة بإجراء تعديل: ${cleanSummary}`.slice(0, 500),
          type: 'announcement',
          link: (link || defaultLink).slice(0, 240),
          createdBy: user.uid,
          createdAt: serverTimestamp(),
        });
      } catch {
        // non-blocking
      }
    },
    [isFullAdminFlag, user, activeViewAs],
  );

  const logout = useCallback(async () => {
    if (activeViewAs) {
      exitViewAs();
      showToast('تم الخروج من وضع المعاينة والعودة لحساب الإدارة', 'info');
      return;
    }
    try {
      if (user?.uid && user.emailVerified) {
        const role: UserRoleTag = isFullAdminFlag
          ? 'admin'
          : isAdminAccount
            ? 'viewer'
            : isTeacherFlag
              ? 'teacher'
              : isLibrarianFlag
                ? 'librarian'
                : 'student';
        const offlinePayload: Record<string, unknown> = {
          uid: user.uid,
          displayName: presenceDisplayName || (role === 'student' ? 'طالب' : 'الإدارة'),
          role,
          isOnline: false,
          lastSeenAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        };
        if (presencePhotoURL) offlinePayload.photoURL = presencePhotoURL;
        if (role === 'student' && studentGradeForBadge !== null && isSupportedGrade(studentGradeForBadge)) {
          offlinePayload.gradeId = studentGradeForBadge;
        }
        const adminOfflineStatus: Record<string, unknown> = {
          isOnline: false,
          displayName: presenceDisplayName || 'الإدارة',
          adminUid: user.uid,
          lastSeenAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        };
        if (presencePhotoURL) adminOfflineStatus.photoURL = presencePhotoURL;
        await Promise.allSettled([
          !isStaffSuspendedFlag ? setDoc(doc(db, 'presence', user.uid), offlinePayload) : Promise.resolve(),
          isFullAdminFlag
            ? setDoc(doc(db, 'presence', 'admin_status'), adminOfflineStatus)
            : Promise.resolve(),
          unsubscribeFromWebPush(user.uid),
        ]);
      }
      await signOut(auth);
      clearDriveAccessToken();
      setDriveConnected(false);
      setProfile(null);
      setAdminRole(null);
      setAdminMember(null);
      setAdminDisplayName('');
      setAdminPhotoURL('');
      setUnreadCount(0);
      updateHint(null);
      showToast('تم تسجيل الخروج بنجاح', 'info');
    } catch {
      showToast('حدث خطأ أثناء تسجيل الخروج', 'error');
    }
  }, [
    activeViewAs,
    exitViewAs,
    user,
    isFullAdminFlag,
    isAdminAccount,
    isTeacherFlag,
    isLibrarianFlag,
    isStaffSuspendedFlag,
    presenceDisplayName,
    presencePhotoURL,
    studentGradeForBadge,
    updateHint,
    showToast,
  ]);

  const updateAdminDisplayName = useCallback(
    async (rawName: string): Promise<boolean> => {
      const cleanName = rawName.trim().slice(0, 100);
      if (!user || adminRole !== 'admin') {
        showToast('تعديل اسم الحساب متاح لمدير المنصة فقط.', 'error');
        return false;
      }
      if (cleanName.length < 2) {
        showToast('اكتب اسمًا من حرفين على الأقل.', 'error');
        return false;
      }
      const oldName = adminDisplayName || user.displayName || 'الإدارة';
      const photo = (user.photoURL || adminPhotoURL || '').trim().slice(0, 500);

      try {
        // 1. Update Firebase Auth profile (non-blocking if it fails)
        try {
          if (auth.currentUser) {
            await updateProfile(auth.currentUser, {displayName: cleanName});
          }
        } catch (err) {
          console.warn('Auth updateProfile failed:', err);
        }

        // 2. Persist authoritative name in admins/{uid}
        const adminRef = doc(db, 'admins', user.uid);
        const existingSnap = await getDoc(adminRef);
        if (existingSnap.exists()) {
          const patch: Record<string, unknown> = {displayName: cleanName};
          if (photo) patch.photoURL = photo;
          await updateDoc(adminRef, patch);
        } else {
          await setDoc(adminRef, {
            uid: user.uid,
            email: user.email || '',
            displayName: cleanName,
            ...(photo ? {photoURL: photo} : {}),
            role: 'admin',
            createdBy: user.uid,
            createdAt: serverTimestamp(),
          });
        }

        // 3. Update local UI immediately & mark custom override against current Google name
        try {
          const currentGoogleName = (
            user.providerData?.find((p) => p.providerId === 'google.com')?.displayName ||
            user.displayName ||
            ''
          )
            .trim()
            .slice(0, 100);
          if (currentGoogleName) {
            localStorage.setItem(`study_admin_last_google_name_${user.uid}`, currentGoogleName);
          }
          localStorage.setItem(`study_admin_custom_name_${user.uid}`, '1');
        } catch {
          // ignore storage errors
        }
        setAdminDisplayName(cleanName);
        if (photo) setAdminPhotoURL(photo);
        updateHint({
          uid: user.uid,
          displayName: cleanName,
          photoURL: photo,
          isAdmin: true,
          role: adminRole,
        });

        // 4. Update presence & admin_status immediately so all connected students see the new name
        const presencePatch: Record<string, unknown> = {
          uid: user.uid,
          displayName: cleanName,
          role: 'admin',
          isOnline: !document.hidden,
          lastSeenAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        };
        if (photo) presencePatch.photoURL = photo;
        const adminStatusPatch: Record<string, unknown> = {
          isOnline: !document.hidden,
          displayName: cleanName,
          adminUid: user.uid,
          lastSeenAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        };
        if (photo) adminStatusPatch.photoURL = photo;
        await Promise.allSettled([
          setDoc(doc(db, 'presence', user.uid), presencePatch),
          setDoc(doc(db, 'presence', 'admin_status'), adminStatusPatch),
        ]);

        // 5. Propagate across comments, reactions, support chat messages, and live sessions in background
        void propagateAdminDisplayName({
          uid: user.uid,
          newName: cleanName,
          oldName,
          photoURL: photo,
        });

        showToast(`تم تحديث الاسم إلى «${cleanName}» وجاري تحديثه في كل المنصة.`, 'success');
        return true;
      } catch (err) {
        console.error('updateAdminDisplayName error:', err);
        showToast('تعذر حفظ الاسم الجديد، حاول مرة أخرى.', 'error');
        return false;
      }
    },
    [user, adminRole, adminDisplayName, adminPhotoURL, updateHint, showToast],
  );

  const disconnectGoogleDrive = useCallback(() => {
    clearDriveAccessToken();
    setDriveConnected(false);
  }, []);

  const connectGoogleDrive = useCallback(async (): Promise<string | null> => {
    if (adminRole !== 'admin') {
      showToast('ربط حساب Google Drive متاح لمدير المنصة فقط.', 'error');
      return null;
    }
    const currentUser = auth.currentUser;
    if (!currentUser) {
      showToast('يرجى تسجيل الدخول أولًا.', 'error');
      return null;
    }
    try {
      await setPersistence(auth, browserLocalPersistence);
      driveProvider.setCustomParameters({
        ...(currentUser.email ? {login_hint: currentUser.email} : {}),
        prompt: 'consent',
      });
      const result = await reauthenticateWithPopup(currentUser, driveProvider);
      if (result.user.uid !== currentUser.uid) {
        showToast('يجب اختيار نفس حساب المدير المسجل به حاليًا.', 'error');
        return null;
      }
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
      if (msg.includes('user-mismatch')) {
        showToast('اختر نفس حساب Google الخاص بالمدير المسجل به في المنصة.', 'error');
      } else if (!msg.includes('popup-closed-by-user')) {
        showToast('تعذر ربط Google Drive. تأكد من السماح بالنوافذ المنبثقة.', 'error');
      }
      return null;
    }
  }, [adminRole, showToast]);

  const isAdmin = adminRole === 'admin' || adminRole === 'viewer';
  const isFullAdmin = adminRole === 'admin';
  const isTeacher = isTeacherFlag;
  const isLibrarian = isLibrarianFlag;
  const isStaff = isAdmin || isTeacher || isLibrarian;
  const isStaffSuspended = isStaffSuspendedFlag;

  const hasActiveStaffRequest = Boolean(
    !isAnyStaffAccount &&
      staffRequest &&
      (staffRequest.status === 'pending' || staffRequest.status === 'rejected'),
  );

  const realNeedsProfileCompletion = Boolean(
    authReady &&
      profileReady &&
      user &&
      !isAnyStaffAccount &&
      !hasActiveStaffRequest &&
      (!profile ||
        !profile.phone ||
        !/^01[0-9]{9}$/.test(profile.phone) ||
        !isValidEgyptianPhone(profile.phone) ||
        !profile.school?.trim() ||
        !isSupportedGrade(profile.gradeId)),
  );

  // Derive effective identity exposed to the entire app when View-As is active
  const simulatedUser = React.useMemo(
    () => (activeViewAs && user ? buildSimulatedFirebaseUser(activeViewAs, user) : null),
    [activeViewAs, user],
  );

  const effUser: User | null = activeViewAs ? simulatedUser : user;
  const effProfile: StudentProfile | null = activeViewAs
    ? activeViewAs.kind === 'existing_student' || activeViewAs.kind === 'new_student'
      ? activeViewAs.student
      : null
    : profile;
  const effAdminRole: AdminRole | null = activeViewAs
    ? activeViewAs.kind === 'existing_teacher' || activeViewAs.kind === 'new_teacher'
      ? 'teacher'
      : activeViewAs.kind === 'existing_librarian' || activeViewAs.kind === 'new_librarian'
        ? 'librarian'
        : null
    : adminRole;
  const effAdminMember: AdminMember | null = activeViewAs
    ? activeViewAs.kind === 'existing_teacher' ||
      activeViewAs.kind === 'new_teacher' ||
      activeViewAs.kind === 'existing_librarian' ||
      activeViewAs.kind === 'new_librarian'
      ? activeViewAs.member
      : null
    : adminMember;
  const effAdminDisplayName = activeViewAs ? effAdminMember?.displayName || '' : adminDisplayName;
  const effAdminPhotoURL = activeViewAs ? effAdminMember?.photoURL || '' : adminPhotoURL;
  const effIsAdmin = activeViewAs ? false : isAdmin;
  const effIsFullAdmin = activeViewAs ? false : isFullAdmin;
  const effIsTeacher = activeViewAs
    ? activeViewAs.kind === 'existing_teacher' || activeViewAs.kind === 'new_teacher'
    : isTeacher;
  const effIsLibrarian = activeViewAs
    ? activeViewAs.kind === 'existing_librarian' || activeViewAs.kind === 'new_librarian'
    : isLibrarian;
  const effIsStaff = effIsAdmin || effIsTeacher || effIsLibrarian;
  const effIsStaffSuspended = activeViewAs ? false : isStaffSuspended;
  const effStaffRequest = activeViewAs ? null : staffRequest;
  const effUnreadCount = activeViewAs ? 0 : unreadCount;
  const effNeedsProfileCompletion = activeViewAs ? false : realNeedsProfileCompletion;
  const effCachedUiHint: UiUserHint | null = activeViewAs
    ? activeViewAs.kind === 'guest'
      ? null
      : {
          uid: activeViewAs.uid,
          displayName: effAdminDisplayName || effProfile?.displayName || '',
          photoURL: effAdminPhotoURL || effProfile?.photoURL || '',
          isAdmin: false,
          role: effAdminRole,
        }
    : cachedUiHint;

  return (
    <AppContext.Provider
      value={{
        user: effUser,
        authReady,
        profileReady,
        cachedUiHint: effCachedUiHint,
        profile: effProfile,
        needsProfileCompletion: effNeedsProfileCompletion,
        adminRole: effAdminRole,
        adminMember: effAdminMember,
        adminDisplayName: effAdminDisplayName,
        adminPhotoURL: effAdminPhotoURL,
        updateAdminDisplayName,
        isAdmin: effIsAdmin,
        isFullAdmin: effIsFullAdmin,
        isTeacher: effIsTeacher,
        isLibrarian: effIsLibrarian,
        isStaff: effIsStaff,
        isStaffSuspended: effIsStaffSuspended,
        staffRequest: effStaffRequest,
        libraryInfo,
        libraryLogoUrl,
        publicStaff,
        settings,
        theme,
        unreadCount: effUnreadCount,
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
        realUser: user,
        realIsFullAdmin: isFullAdminFlag,
        viewAs: activeViewAs,
        isViewAsSandbox: activeViewAsSandbox,
        isViewAsExisting: activeViewAsExisting,
        viewAsModalOpen,
        setViewAsModalOpen,
        startViewAs,
        exitViewAs,
        notifyImpersonatedChange,
      }}
    >
      {children}

      {effNeedsProfileCompletion && user && (
        <CompleteProfileModal
          uid={user.uid}
          email={user.email || ''}
          photoURL={user.photoURL || ''}
          initialProfile={profile}
          availableSubjects={activeSubjectNames}
          onCompleted={refreshProfile}
          onLogout={logout}
          showToast={showToast}
        />
      )}

      {/* Minimal Toast Queue */}
      <div className="fixed bottom-[calc(0.75rem+var(--mobile-nav-bottom-offset,0px))] lg:bottom-4 inset-x-3 sm:inset-x-auto sm:left-4 z-50 flex flex-col gap-2 pointer-events-none sm:max-w-sm">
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
