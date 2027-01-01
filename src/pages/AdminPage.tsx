import React, {lazy, Suspense, useCallback, useEffect, useMemo, useState} from 'react';
import {Link, useSearchParams} from 'react-router-dom';
import {useVisibleInterval} from '../hooks/useVisibleInterval';
import {scrollPageToTop} from '../utils/scroll';
import {
  Activity,
  AlertCircle,
  Ban,
  Bell,
  Bookmark,
  BookMarked,
  BookOpen,
  ChevronLeft,
  ChevronRight,
  ClipboardList,
  Database,
  Download,
  Eye,
  FileBarChart,
  Flag,
  GraduationCap,
  LayoutDashboard,
  MessageSquare,
  Pencil,
  Plus,
  Printer,
  Radio,
  RefreshCw,
  Search,
  Send,
  Settings,
  Shield,
  ShieldCheck,
  Smartphone,
  Sparkles,
  Store,
  Trash2,
  Users,
  Video,
  X,
} from 'lucide-react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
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
import {authedFetch, db, makeSafeId} from '../lib/firebase';
import {useApp} from '../contexts/AppContext';
import {TeacherWorkspaceHome} from '../components/TeacherWorkspaceHome';
import {
  ADMIN_ROLE_LABELS,
  BOOTSTRAP_ADMIN_EMAIL,
  DEFAULT_SETTINGS,
  getGradeName,
  getGradeShort,
  GRADES,
  type AdminAudit,
  type AdminMember,
  type AdminRole,
  type AiUsageLog,
  type Exam,
  type ExamAttempt,
  type LibraryChatThread,
  type LibraryItem,
  type LibraryProduct,
  type LibraryProfileDoc,
  type LiveSession,
  type PendingLibraryUpload,
  type NotificationActivityItem,
  type NotificationBlock,
  type NotificationItem,
  type NotificationTemplate,
  type PlatformSettings,
  type PresenceDoc,
  type PrintOrder,
  type PwaDeviceDoc,
  type PwaInstallStatus,
  type QuestionReport,
  type StaffRequest,
  type StudentProfile,
  type SupportRequest,
  type SystemAlert,
  type TeacherEnrollment,
} from '../types';

import {
  downloadCsv,
  formatArabicDate,
  isValidEgyptianPhone,
  normalizeDigits,
} from '../utils/arabic';
import {
  formatLastSeenArabic,
  isUserOnlineNow,
  triggerPushToStudents,
} from '../utils/browserNotifications';
import {seedStarterContent} from '../utils/seedData';
import {useSEO} from '../utils/seo';
import {AdminActionCenter} from './admin/AdminActionCenter';
import {AdminAiControlPanel} from './admin/AdminAiControlPanel';
import {AdminAnalyticsPanel} from './admin/AdminAnalyticsPanel';
import {AdminMaintenancePanel} from './admin/AdminMaintenancePanel';
import {AdminStaffRequestsPanel} from './admin/AdminStaffRequestsPanel';
import {UserAvatar} from '../components/UserAvatar';
import {PushNotificationsPanel} from '../components/PushNotificationsPanel';
import {AdminMessageButton} from '../components/AdminMessageButton';
import {SuggestionsPanel, type SuggestionItem} from '../components/SuggestionsPanel';
import {isQuotaErrorMessage, markQuotaExhausted, recordSnapshotUsage} from '../utils/firestoreUsageTracker';

const AdminFirestoreUsageTab = lazy(() =>
  import('./admin/AdminFirestoreUsageTab').then((m) => ({default: m.AdminFirestoreUsageTab})),
);

const AdminExamsTab = lazy(() => import('./admin/AdminExamsTab').then((m) => ({default: m.AdminExamsTab})));
const AdminResultsTab = lazy(() => import('./admin/AdminResultsTab').then((m) => ({default: m.AdminResultsTab})));
const AdminContentTab = lazy(() => import('./admin/AdminContentTab').then((m) => ({default: m.AdminContentTab})));
const AdminSubjectsTab = lazy(() => import('./admin/AdminSubjectsTab').then((m) => ({default: m.AdminSubjectsTab})));
const AdminMonitorTab = lazy(() => import('./admin/AdminMonitorTab').then((m) => ({default: m.AdminMonitorTab})));
const AdminLiveTab = lazy(() => import('./admin/AdminLiveTab').then((m) => ({default: m.AdminLiveTab})));
const AdminPrintTab = lazy(() => import('./admin/AdminPrintTab').then((m) => ({default: m.AdminPrintTab})));
const AdminTeachersLibrariesTab = lazy(() =>
  import('./admin/AdminTeachersLibrariesTab').then((m) => ({default: m.AdminTeachersLibrariesTab})),
);
const AdminQuestionBankTab = lazy(() =>
  import('./admin/AdminQuestionBankTab').then((m) => ({default: m.AdminQuestionBankTab})),
);
const AdminTeacherStudentsTab = lazy(() =>
  import('./admin/AdminTeacherStudentsTab').then((m) => ({default: m.AdminTeacherStudentsTab})),
);

const AdminTabFallback: React.FC = () => (
  <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-10 text-center text-sm text-slate-500">
    جاري تحميل القسم...
  </div>
);

const STARTER_NOTIF_TEMPLATES: Array<{id: string; label: string; title: string; body: string; link: string}> = [
  {
    id: 'tpl_exam',
    label: 'موعد امتحان',
    title: 'تنبيه: امتحان جديد متاح الآن',
    body: 'تم نشر امتحان جديد على المنصة. ادخل الآن وابدأ الحل في الوقت المحدد وبالتوفيق!',
    link: '/exams',
  },
  {
    id: 'tpl_review',
    label: 'مراجعة مهمة',
    title: 'موعد مراجعة الوحدة',
    body: 'لا تنسَ مراجعة الملخصات وحل أسئلة التدريب قبل موعد المراجعة القادمة.',
    link: '/library',
  },
  {
    id: 'tpl_graded',
    label: 'ظهور النتائج',
    title: 'تم إعلان النتائج والتصحيح',
    body: 'يمكنك الآن الدخول إلى صفحة النتائج للاطلاع على درجتك وملاحظات التصحيح بالتفصيل.',
    link: '/results',
  },
  {
    id: 'tpl_encourage',
    label: 'تشجيع للطلاب',
    title: 'استمر في التفوق!',
    body: 'مجهود رائع هذا الأسبوع! حافظ على سلسلة المذاكرة اليومية وراجع أخطاءك السابقة لنتيجة أعلى.',
    link: '/results',
  },
];

type AdminTab =
  | 'overview'
  | 'teacher_home'
  | 'students'
  | 'my_students'
  | 'teachers_libraries'
  | 'results'
  | 'exams'
  | 'question_bank'
  | 'monitor'
  | 'live'
  | 'content'
  | 'print'
  | 'subjects'
  | 'notifications'
  | 'ai'
  | 'alerts'
  | 'support'
  | 'settings'
  | 'usage'
  | 'admins';

const VALID_TABS: AdminTab[] = [
  'overview',
  'teacher_home',
  'students',
  'my_students',
  'teachers_libraries',
  'results',
  'exams',
  'question_bank',
  'monitor',
  'live',
  'content',
  'print',
  'subjects',
  'notifications',
  'ai',
  'alerts',
  'support',
  'settings',
  'usage',
  'admins',
];

const ADMIN_NAV_GROUPS: Array<{title: string; ids: AdminTab[]}> = [
  {title: 'المتابعة اليومية', ids: ['overview', 'students', 'my_students', 'teachers_libraries', 'support']},
  {title: 'التعليم والمحتوى', ids: ['subjects', 'content', 'exams', 'question_bank', 'results', 'monitor', 'live']},
  {title: 'المطبعة والمنتجات', ids: ['print']},
  {title: 'النظام والإدارة', ids: ['notifications', 'ai', 'usage', 'alerts', 'admins', 'settings']},
];

export const AdminPage: React.FC = () => {
  const {
    user,
    authReady,
    isAdmin,
    isFullAdmin,
    isTeacher,
    isLibrarian,
    isStaff,
    isStaffSuspended,
    adminRole,
    adminMember,
    adminDisplayName,
    adminPhotoURL,
    updateAdminDisplayName,
    settings,
    refreshSettings,
    loginWithGoogle,
    showToast,
    activeSubjectNames,
    realUser,
    realIsFullAdmin,
    isViewAsSandbox,
    isViewAsExisting,
    setViewAsModalOpen,
    notifyImpersonatedChange,
  } = useApp();
  const [searchParams, setSearchParams] = useSearchParams();
  const tabParam = searchParams.get('tab') as AdminTab | null;

  const allowedTabIds = useMemo<AdminTab[]>(() => {
    if (isAdmin) return VALID_TABS.filter((id) => id !== 'teacher_home');
    if (isTeacher) {
      const list: AdminTab[] = ['teacher_home', 'my_students', 'exams', 'question_bank', 'content', 'results'];
      if (adminMember?.canLive !== false) list.push('live');
      list.push('support');
      return list;
    }
    if (isLibrarian) return ['print'];
    return [];
  }, [isAdmin, isTeacher, isLibrarian, adminMember?.canLive]);

  const defaultTab: AdminTab = allowedTabIds[0] || 'overview';

  const [tab, setTabState] = useState<AdminTab>(
    tabParam && VALID_TABS.includes(tabParam) ? tabParam : defaultTab,
  );
  const setTab = useCallback(
    (next: AdminTab) => {
      setTabState(next);
      const sp = new URLSearchParams(searchParams);
      if (next === defaultTab) sp.delete('tab');
      else sp.set('tab', next);
      setSearchParams(sp, {replace: true});
      scrollPageToTop(true);
    },
    [searchParams, setSearchParams, defaultTab],
  );
  useEffect(() => {
    if (tabParam && VALID_TABS.includes(tabParam) && allowedTabIds.includes(tabParam)) {
      if (tabParam !== tab) setTabState(tabParam);
    } else if (allowedTabIds.length > 0 && !allowedTabIds.includes(tab)) {
      setTabState(defaultTab);
    }
  }, [tabParam, tab, allowedTabIds, defaultTab]);
  const [loading, setLoading] = useState(true);
  const [reloadKey, setReloadKey] = useState(0);
  const [navSearch, setNavSearch] = useState('');
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  useEffect(() => {
    if (!mobileNavOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMobileNavOpen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [mobileNavOpen]);
  const [rawStudents, setRawStudents] = useState<StudentProfile[]>([]);
  const [attempts, setAttempts] = useState<ExamAttempt[]>([]);
  const [exams, setExams] = useState<Exam[]>([]);
  const [libraryItems, setLibraryItems] = useState<LibraryItem[]>([]);
  const [pendingLibraryUploads, setPendingLibraryUploads] = useState<PendingLibraryUpload[]>([]);
  const [notifications, setNotifications] = useState<NotificationItem[]>([]);
  const [notifActivity, setNotifActivity] = useState<NotificationActivityItem[]>([]);
  const [notifBlocks, setNotifBlocks] = useState<NotificationBlock[]>([]);
  const [alerts, setAlerts] = useState<SystemAlert[]>([]);
  const [aiLogs, setAiLogs] = useState<AiUsageLog[]>([]);
  const [auditLogs, setAuditLogs] = useState<AdminAudit[]>([]);
  const [supportRequests, setSupportRequests] = useState<SupportRequest[]>([]);
  const [staffRequests, setStaffRequests] = useState<StaffRequest[]>([]);
  const [adminMembers, setAdminMembers] = useState<AdminMember[]>([]);
  const [liveSessionsAdmin, setLiveSessionsAdmin] = useState<LiveSession[]>([]);
  const [libraryProfilesAdmin, setLibraryProfilesAdmin] = useState<LibraryProfileDoc[]>([]);
  const [libraryProductsAdmin, setLibraryProductsAdmin] = useState<LibraryProduct[]>([]);
  const [printOrdersAdmin, setPrintOrdersAdmin] = useState<PrintOrder[]>([]);
  const [libraryThreadsAdmin, setLibraryThreadsAdmin] = useState<LibraryChatThread[]>([]);
  const [teacherEnrollments, setTeacherEnrollments] = useState<TeacherEnrollment[]>([]);
  const [presenceMap, setPresenceMap] = useState<Record<string, PresenceDoc>>({});
  const [pwaDevices, setPwaDevices] = useState<PwaDeviceDoc[]>([]);
  const [pwaFilter, setPwaFilter] = useState<'all' | PwaInstallStatus>('all');
  const [showPwaTable, setShowPwaTable] = useState(false);
  const [editingSelfName, setEditingSelfName] = useState(false);
  const [selfNameDraft, setSelfNameDraft] = useState('');
  const [savingSelfName, setSavingSelfName] = useState(false);
  const [nowTick, setNowTick] = useState(() => Date.now());

  // Students filters & edit modal
  const [studentSearch, setStudentSearch] = useState('');
  const [studentGradeFilter, setStudentGradeFilter] = useState<number | 'all'>('all');
  const [confirmDeleteStudentId, setConfirmDeleteStudentId] = useState<string | null>(null);
  const [editingStudent, setEditingStudent] = useState<StudentProfile | null>(null);
  const [editStuName, setEditStuName] = useState('');
  const [editStuPhone, setEditStuPhone] = useState('');
  const [editStuGrade, setEditStuGrade] = useState(4);
  const [editStuSchool, setEditStuSchool] = useState('');
  const [editStuHideLb, setEditStuHideLb] = useState(false);
  const [savingStudent, setSavingStudent] = useState(false);

  // Broadcast notifications form
  const [notifTargetMode, setNotifTargetMode] = useState<'all' | 'grade' | 'student'>('all');
  const [notifGradeId, setNotifGradeId] = useState(4);
  const [notifStudentUid, setNotifStudentUid] = useState('');
  const [notifTitle, setNotifTitle] = useState('');
  const [notifBody, setNotifBody] = useState('');
  const [notifLink, setNotifLink] = useState('/notifications');
  const [sendingNotif, setSendingNotif] = useState(false);
  const [confirmDeleteNotifId, setConfirmDeleteNotifId] = useState<string | null>(null);
  const [blockStudentUid, setBlockStudentUid] = useState('');
  const [blockReason, setBlockReason] = useState('');
  const [savingBlock, setSavingBlock] = useState(false);
  const [notifTemplates, setNotifTemplates] = useState<NotificationTemplate[]>([]);
  const [showSaveTemplate, setShowSaveTemplate] = useState(false);
  const [templateLabel, setTemplateLabel] = useState('');
  const [savingTemplate, setSavingTemplate] = useState(false);
  const [notifReadCounts, setNotifReadCounts] = useState<Record<string, number>>({});
  const [loadingReadCounts, setLoadingReadCounts] = useState(false);
  const [activityGradeFilter, setActivityGradeFilter] = useState<number | 'all'>('all');
  const [activityKindFilter, setActivityKindFilter] = useState<'all' | 'reaction' | 'comment' | 'comment_reaction'>('all');
  const [questionReports, setQuestionReports] = useState<QuestionReport[]>([]);
  const [confirmDeleteReportId, setConfirmDeleteReportId] = useState<string | null>(null);

  // Alerts creation
  const [alertTitle, setAlertTitle] = useState('');
  const [alertMessage, setAlertMessage] = useState('');
  const [alertSeverity, setAlertSeverity] = useState<'info' | 'warning' | 'critical'>('info');
  const [alertCategory, setAlertCategory] = useState('عام');
  const [creatingAlert, setCreatingAlert] = useState(false);

  // Support delete confirm
  const [confirmDeleteSupportId, setConfirmDeleteSupportId] = useState<string | null>(null);

  // Settings & AI
  const [draftSettings, setDraftSettings] = useState<PlatformSettings>(settings);
  const [aiHealthResult, setAiHealthResult] = useState<{ok: boolean; latencyMs: number; message: string} | null>(null);
  const [seeding, setSeeding] = useState(false);

  // Add / manage staff & admin form
  const [newAdminUid, setNewAdminUid] = useState('');
  const [newAdminEmail, setNewAdminEmail] = useState('');
  const [newAdminName, setNewAdminName] = useState('');
  const [newAdminRole, setNewAdminRole] = useState<AdminRole>('teacher');
  const [newAdminSpecialty, setNewAdminSpecialty] = useState('');
  const [newAdminSubjects, setNewAdminSubjects] = useState<string[]>([]);
  const [newAdminGrades, setNewAdminGrades] = useState<number[]>([]);
  const [newAdminRequireApproval, setNewAdminRequireApproval] = useState(false);
  const [newAdminCanBroadcast, setNewAdminCanBroadcast] = useState(true);
  const [newAdminCanLive, setNewAdminCanLive] = useState(true);
  const [newAdminCanDeleteOwn, setNewAdminCanDeleteOwn] = useState(true);
  const [newAdminDriveFolderName, setNewAdminDriveFolderName] = useState('');
  const [newAdminDriveFolderId, setNewAdminDriveFolderId] = useState('');
  const [editingStaff, setEditingStaff] = useState<AdminMember | null>(null);
  const [editStaffRole, setEditStaffRole] = useState<AdminRole>('teacher');
  const [editStaffName, setEditStaffName] = useState('');
  const [editStaffSpecialty, setEditStaffSpecialty] = useState('');
  const [editStaffSubjects, setEditStaffSubjects] = useState<string[]>([]);
  const [editStaffGrades, setEditStaffGrades] = useState<number[]>([]);
  const [editStaffActive, setEditStaffActive] = useState(true);
  const [editStaffRequireApproval, setEditStaffRequireApproval] = useState(false);
  const [editStaffCanBroadcast, setEditStaffCanBroadcast] = useState(true);
  const [editStaffCanLive, setEditStaffCanLive] = useState(true);
  const [editStaffCanDeleteOwn, setEditStaffCanDeleteOwn] = useState(true);
  const [editStaffDriveFolderName, setEditStaffDriveFolderName] = useState('');
  const [editStaffDriveFolderId, setEditStaffDriveFolderId] = useState('');
  const [savingStaff, setSavingStaff] = useState(false);
  const [confirmDeleteAdminId, setConfirmDeleteAdminId] = useState<string | null>(null);
  const [auditSearch, setAuditSearch] = useState('');

  useSEO({
    title: 'لوحة الإدارة',
    description: 'إدارة الطلاب والنتائج والامتحانات والمحتوى والذكاء الاصطناعي وإعدادات منصة المذاكرة.',
    path: '/admin',
  });

  useEffect(() => {
    setDraftSettings(settings);
  }, [settings]);

  const userUid = user?.uid ?? null;

  // Derive pure students (admins are NEVER students)
  const students = useMemo(() => {
    const adminUids = new Set(adminMembers.map((a) => a.uid));
    const adminEmails = new Set(adminMembers.map((a) => a.email.trim().toLowerCase()));
    if (userUid) adminUids.add(userUid);
    adminEmails.add(BOOTSTRAP_ADMIN_EMAIL.toLowerCase());
    return rawStudents.filter(
      (s) => !adminUids.has(s.uid) && !adminEmails.has((s.email || '').trim().toLowerCase()),
    );
  }, [rawStudents, adminMembers, userUid]);

  const teacherOptions = useMemo(
    () =>
      adminMembers
        .filter((m) => m.role === 'teacher' && m.isActive !== false)
        .map((m) => ({
          uid: m.uid,
          displayName: m.displayName,
          ...(m.driveFolderName ? {driveFolderName: m.driveFolderName} : {}),
          ...(m.driveFolderId ? {driveFolderId: m.driveFolderId} : {}),
        })),
    [adminMembers],
  );

  // Live real-time listeners scoped strictly per role to prevent PII exposure & permission errors
  useEffect(() => {
    if (!authReady) return;
    if (!userUid || !isStaff || isViewAsSandbox) {
      setRawStudents([]);
      setAttempts([]);
      setExams([]);
      setLibraryItems([]);
      setPendingLibraryUploads([]);
      setNotifications([]);
      setNotifActivity([]);
      setNotifBlocks([]);
      setNotifTemplates([]);
      setQuestionReports([]);
      setAlerts([]);
      setAiLogs([]);
      setAuditLogs([]);
      setSupportRequests([]);
      setAdminMembers([]);
      setTeacherEnrollments([]);
      setPresenceMap({});
      setLoading(false);
      return;
    }

    setLoading(true);
    let settled = false;
    const markReady = () => {
      if (!settled) {
        settled = true;
        setLoading(false);
      }
    };

    const unsubs: Array<() => void> = [];

    // Keep only lightweight core collections subscribed globally inside /admin;
    // heavy collections (libraryItems, printOrders, presence, attempts, enrollments, etc.) load per active tab below.
    if (isAdmin) {
      unsubs.push(
        onSnapshot(
          query(collection(db, 'students'), limit(150)),
          (snap) => {
            recordSnapshotUsage(snap, 'admin_students');
            setRawStudents(snap.docs.map((d) => d.data() as StudentProfile));
            markReady();
          },
          (err) => {
            if (isQuotaErrorMessage(err)) markQuotaExhausted(err.message);
            console.error('Admin live students error:', err);
            markReady();
          },
        ),
        onSnapshot(
          query(collection(db, 'notifications'), orderBy('createdAt', 'desc'), limit(40)),
          (snap) => {
            recordSnapshotUsage(snap, 'admin_notifications');
            setNotifications(snap.docs.map((d) => ({id: d.id, ...(d.data() as Omit<NotificationItem, 'id'>)})));
          },
          (err) => {
            if (isQuotaErrorMessage(err)) markQuotaExhausted(err.message);
            console.error('Admin live notifications error:', err);
          },
        ),
        onSnapshot(
          query(collection(db, 'admins'), limit(40)),
          (snap) => {
            recordSnapshotUsage(snap, 'admin_members');
            setAdminMembers(snap.docs.map((d) => d.data() as AdminMember));
          },
          (err) => {
            if (isQuotaErrorMessage(err)) markQuotaExhausted(err.message);
            console.error('Admin live admins error:', err);
          },
        ),
        onSnapshot(
          query(collection(db, 'staffRequests'), limit(40)),
          (snap) => {
            recordSnapshotUsage(snap, 'admin_staffRequests');
            setStaffRequests(snap.docs.map((d) => ({uid: d.id, ...(d.data() as Omit<StaffRequest, 'uid'>)})));
          },
          (err) => {
            if (isQuotaErrorMessage(err)) markQuotaExhausted(err.message);
            console.error('Admin live staffRequests error:', err);
          },
        ),
        onSnapshot(
          query(collection(db, 'exams'), limit(100)),
          (snap) => {
            recordSnapshotUsage(snap, 'admin_exams');
            setExams(snap.docs.map((d) => ({id: d.id, ...(d.data() as Omit<Exam, 'id'>)})));
            markReady();
          },
          (err) => {
            if (isQuotaErrorMessage(err)) markQuotaExhausted(err.message);
            console.error('Admin live exams error:', err);
          },
        ),
      );
      markReady();
    } else if (isTeacher) {
      const tsMs = (v: unknown): number => {
        if (!v || typeof v !== 'object') return 0;
        const t = v as {toMillis?: () => number; seconds?: number};
        if (typeof t.toMillis === 'function') return t.toMillis();
        return typeof t.seconds === 'number' ? t.seconds * 1000 : 0;
      };
      unsubs.push(
        onSnapshot(
          query(collection(db, 'attempts'), where('examCreatedBy', '==', userUid), limit(200)),
          (snap) => {
            const list = snap.docs
              .map((d) => ({id: d.id, ...(d.data() as Omit<ExamAttempt, 'id'>)}))
              .sort((a, b) => tsMs(b.submittedAt) - tsMs(a.submittedAt));
            setAttempts(list);
            markReady();
          },
          (err) => {
            console.error('Teacher live attempts error:', err);
            markReady();
          },
        ),
        (() => {
          const byCreated = new Map<string, Exam>();
          const byAttributed = new Map<string, Exam>();
          let createdReady = false;
          let attributedReady = false;
          const emit = () => {
            const merged = new Map<string, Exam>();
            for (const [id, item] of byAttributed.entries()) merged.set(id, item);
            for (const [id, item] of byCreated.entries()) merged.set(id, item);
            setExams(Array.from(merged.values()));
            if (createdReady && attributedReady) markReady();
          };
          const u1 = onSnapshot(
            query(collection(db, 'exams'), where('createdBy', '==', userUid), limit(150)),
            (snap) => {
              byCreated.clear();
              for (const d of snap.docs) {
                byCreated.set(d.id, {id: d.id, ...(d.data() as Omit<Exam, 'id'>)});
              }
              createdReady = true;
              emit();
            },
            (err) => {
              console.error('Teacher live exams (createdBy) error:', err);
              createdReady = true;
              emit();
            },
          );
          const u2 = onSnapshot(
            query(collection(db, 'exams'), where('teacherUid', '==', userUid), limit(150)),
            (snap) => {
              byAttributed.clear();
              for (const d of snap.docs) {
                byAttributed.set(d.id, {id: d.id, ...(d.data() as Omit<Exam, 'id'>)});
              }
              attributedReady = true;
              emit();
            },
            (err) => {
              console.error('Teacher live exams (teacherUid) error:', err);
              attributedReady = true;
              emit();
            },
          );
          return () => {
            u1();
            u2();
          };
        })(),
        onSnapshot(
          query(collection(db, 'questionReports'), where('examCreatedBy', '==', userUid), limit(100)),
          (snap) => {
            const list = snap.docs
              .map((d) => ({id: d.id, ...(d.data() as Omit<QuestionReport, 'id'>)}))
              .sort((a, b) => tsMs(b.createdAt) - tsMs(a.createdAt));
            setQuestionReports(list);
          },
          (err) => console.error('Teacher live questionReports error:', err),
        ),
        (() => {
          const byCreated = new Map<string, LibraryItem>();
          const byAttributed = new Map<string, LibraryItem>();
          let createdReady = false;
          let attributedReady = false;
          const emit = () => {
            const merged = new Map<string, LibraryItem>();
            for (const [id, item] of byAttributed.entries()) merged.set(id, item);
            for (const [id, item] of byCreated.entries()) merged.set(id, item);
            setLibraryItems(Array.from(merged.values()));
            if (createdReady && attributedReady) markReady();
          };
          const u1 = onSnapshot(
            query(collection(db, 'libraryItems'), where('createdBy', '==', userUid), limit(200)),
            (snap) => {
              byCreated.clear();
              for (const d of snap.docs) {
                byCreated.set(d.id, {id: d.id, ...(d.data() as Omit<LibraryItem, 'id'>)});
              }
              createdReady = true;
              emit();
            },
            (err) => {
              console.error('Teacher live library (createdBy) error:', err);
              createdReady = true;
              emit();
            },
          );
          const u2 = onSnapshot(
            query(collection(db, 'libraryItems'), where('teacherUid', '==', userUid), limit(200)),
            (snap) => {
              byAttributed.clear();
              for (const d of snap.docs) {
                byAttributed.set(d.id, {id: d.id, ...(d.data() as Omit<LibraryItem, 'id'>)});
              }
              attributedReady = true;
              emit();
            },
            (err) => {
              console.error('Teacher live library (teacherUid) error:', err);
              attributedReady = true;
              emit();
            },
          );
          return () => {
            u1();
            u2();
          };
        })(),
        (() => {
          const byCreated = new Map<string, PendingLibraryUpload>();
          const byAttributed = new Map<string, PendingLibraryUpload>();
          const emit = () => {
            const merged = new Map<string, PendingLibraryUpload>();
            for (const [id, item] of byAttributed.entries()) merged.set(id, item);
            for (const [id, item] of byCreated.entries()) merged.set(id, item);
            setPendingLibraryUploads(Array.from(merged.values()));
          };
          const u1 = onSnapshot(
            query(collection(db, 'pendingLibraryUploads'), where('createdBy', '==', userUid), limit(100)),
            (snap) => {
              byCreated.clear();
              for (const d of snap.docs) {
                byCreated.set(d.id, {id: d.id, ...(d.data() as Omit<PendingLibraryUpload, 'id'>)});
              }
              emit();
            },
            (err) => console.error('Teacher live pendingLibraryUploads (createdBy) error:', err),
          );
          const u2 = onSnapshot(
            query(collection(db, 'pendingLibraryUploads'), where('teacherUid', '==', userUid), limit(100)),
            (snap) => {
              byAttributed.clear();
              for (const d of snap.docs) {
                byAttributed.set(d.id, {id: d.id, ...(d.data() as Omit<PendingLibraryUpload, 'id'>)});
              }
              emit();
            },
            (err) => console.error('Teacher live pendingLibraryUploads (teacherUid) error:', err),
          );
          return () => {
            u1();
            u2();
          };
        })(),
        onSnapshot(
          query(collection(db, 'teacherEnrollments'), where('teacherUid', '==', userUid), limit(150)),
          (snap) => {
            setTeacherEnrollments(
              snap.docs.map((d) => ({id: d.id, ...(d.data() as Omit<TeacherEnrollment, 'id'>)})),
            );
          },
          (err) => console.error('Teacher live teacherEnrollments error:', err),
        ),
      );
    }

    return () => {
      for (const unsub of unsubs) unsub();
    };
  }, [authReady, userUid, isStaff, isAdmin, isTeacher, isLibrarian, isViewAsSandbox, reloadKey]);

  // Tab-scoped listeners for heavy collections to reduce Firestore read quota
  useEffect(() => {
    if (!authReady || !userUid || !isAdmin) return;
    const unsubs: Array<() => void> = [];
    if (tab === 'notifications') {
      unsubs.push(
        onSnapshot(
          query(collection(db, 'notificationActivity'), orderBy('createdAt', 'desc'), limit(100)),
          (snap) => {
            setNotifActivity(
              snap.docs.map((d) => ({id: d.id, ...(d.data() as Omit<NotificationActivityItem, 'id'>)})),
            );
          },
          (err) => console.error('Admin live notificationActivity error:', err),
        ),
        onSnapshot(
          query(collection(db, 'notificationBlocks'), limit(200)),
          (snap) => {
            setNotifBlocks(snap.docs.map((d) => d.data() as NotificationBlock));
          },
          (err) => console.error('Admin live notificationBlocks error:', err),
        ),
        onSnapshot(
          query(collection(db, 'notificationTemplates'), limit(50)),
          (snap) => {
            setNotifTemplates(
              snap.docs.map((d) => ({id: d.id, ...(d.data() as Omit<NotificationTemplate, 'id'>)})),
            );
          },
          (err) => console.error('Admin live notificationTemplates error:', err),
        ),
      );
    }
    if (tab === 'ai' || tab === 'overview') {
      unsubs.push(
        onSnapshot(
          query(collection(db, 'aiUsageLog'), orderBy('createdAt', 'desc'), limit(100)),
          (snap) => {
            setAiLogs(snap.docs.map((d) => ({id: d.id, ...(d.data() as Omit<AiUsageLog, 'id'>)})));
          },
          (err) => console.error('Admin live aiLogs error:', err),
        ),
      );
    }
    if (tab === 'alerts' || tab === 'settings') {
      unsubs.push(
        onSnapshot(
          query(collection(db, 'adminAudit'), orderBy('createdAt', 'desc'), limit(100)),
          (snap) => {
            setAuditLogs(snap.docs.map((d) => ({id: d.id, ...(d.data() as Omit<AdminAudit, 'id'>)})));
          },
          (err) => console.error('Admin live audit error:', err),
        ),
      );
    }
    if (tab === 'students' || tab === 'overview') {
      unsubs.push(
        onSnapshot(
          query(collection(db, 'pwaDevices'), orderBy('lastSeenAt', 'desc'), limit(150)),
          (snap) => {
            recordSnapshotUsage(snap, 'admin_pwaDevices');
            setPwaDevices(snap.docs.map((d) => d.data() as PwaDeviceDoc));
          },
          (err) => console.error('Admin live pwaDevices error:', err),
        ),
      );
    }
    if (tab === 'students' || tab === 'overview' || tab === 'teachers_libraries' || tab === 'support') {
      unsubs.push(
        onSnapshot(
          query(collection(db, 'presence'), limit(150)),
          (snap) => {
            recordSnapshotUsage(snap, 'admin_presence');
            const next: Record<string, PresenceDoc> = {};
            for (const d of snap.docs) {
              if (d.id === 'admin_status') continue;
              next[d.id] = d.data() as PresenceDoc;
            }
            setPresenceMap(next);
          },
          (err) => console.error('Admin live presence error:', err),
        ),
      );
    }
    if (tab === 'overview' || tab === 'results' || tab === 'my_students' || tab === 'students') {
      unsubs.push(
        onSnapshot(
          query(collection(db, 'attempts'), orderBy('submittedAt', 'desc'), limit(120)),
          (snap) => {
            recordSnapshotUsage(snap, 'admin_attempts');
            setAttempts(snap.docs.map((d) => ({id: d.id, ...(d.data() as Omit<ExamAttempt, 'id'>)})));
          },
          (err) => console.error('Admin live attempts error:', err),
        ),
      );
    }
    if (tab === 'overview' || tab === 'alerts' || tab === 'support') {
      unsubs.push(
        onSnapshot(
          query(collection(db, 'alerts'), limit(60)),
          (snap) => {
            recordSnapshotUsage(snap, 'admin_alerts');
            setAlerts(snap.docs.map((d) => ({id: d.id, ...(d.data() as Omit<SystemAlert, 'id'>)})));
          },
          (err) => console.error('Admin live alerts error:', err),
        ),
        onSnapshot(
          query(collection(db, 'supportRequests'), limit(60)),
          (snap) => {
            recordSnapshotUsage(snap, 'admin_supportRequests');
            setSupportRequests(snap.docs.map((d) => ({id: d.id, ...(d.data() as Omit<SupportRequest, 'id'>)})));
          },
          (err) => console.error('Admin live support error:', err),
        ),
        onSnapshot(
          query(collection(db, 'questionReports'), orderBy('createdAt', 'desc'), limit(60)),
          (snap) => {
            recordSnapshotUsage(snap, 'admin_questionReports');
            setQuestionReports(
              snap.docs.map((d) => ({id: d.id, ...(d.data() as Omit<QuestionReport, 'id'>)})),
            );
          },
          (err) => console.error('Admin live questionReports error:', err),
        ),
      );
    }
    if (tab === 'content' || tab === 'overview' || tab === 'teachers_libraries' || tab === 'subjects') {
      unsubs.push(
        onSnapshot(
          query(collection(db, 'libraryItems'), limit(150)),
          (snap) => {
            recordSnapshotUsage(snap, 'admin_libraryItems');
            setLibraryItems(snap.docs.map((d) => ({id: d.id, ...(d.data() as Omit<LibraryItem, 'id'>)})));
          },
          (err) => console.error('Admin live library error:', err),
        ),
        onSnapshot(
          query(collection(db, 'pendingLibraryUploads'), limit(80)),
          (snap) => {
            recordSnapshotUsage(snap, 'admin_pendingUploads');
            setPendingLibraryUploads(
              snap.docs.map((d) => ({id: d.id, ...(d.data() as Omit<PendingLibraryUpload, 'id'>)})),
            );
          },
          (err) => console.error('Admin live pendingLibraryUploads error:', err),
        ),
      );
    }
    if (tab === 'live' || tab === 'overview' || tab === 'teachers_libraries') {
      unsubs.push(
        onSnapshot(
          query(collection(db, 'liveSessions'), limit(80)),
          (snap) => {
            recordSnapshotUsage(snap, 'admin_liveSessions');
            setLiveSessionsAdmin(snap.docs.map((d) => ({id: d.id, ...(d.data() as Omit<LiveSession, 'id'>)})));
          },
          (err) => console.error('Admin live sessions error:', err),
        ),
      );
    }
    if (tab === 'teachers_libraries' || tab === 'print' || tab === 'overview') {
      unsubs.push(
        onSnapshot(
          query(collection(db, 'libraryProfiles'), limit(60)),
          (snap) => {
            recordSnapshotUsage(snap, 'admin_libraryProfiles');
            setLibraryProfilesAdmin(snap.docs.map((d) => d.data() as LibraryProfileDoc));
          },
          (err) => console.error('Admin live libraryProfiles error:', err),
        ),
      );
    }
    if (tab === 'teachers_libraries' || tab === 'print') {
      unsubs.push(
        onSnapshot(
          query(collection(db, 'libraryChatThreads'), limit(80)),
          (snap) => {
            recordSnapshotUsage(snap, 'admin_libraryThreads');
            setLibraryThreadsAdmin(
              snap.docs.map((d) => ({threadId: d.id, ...(d.data() as Omit<LibraryChatThread, 'threadId'>)})),
            );
          },
          (err) => console.error('Admin live libraryChatThreads error:', err),
        ),
        onSnapshot(
          query(collection(db, 'libraryProducts'), limit(100)),
          (snap) => {
            recordSnapshotUsage(snap, 'admin_libraryProducts');
            setLibraryProductsAdmin(snap.docs.map((d) => ({id: d.id, ...(d.data() as Omit<LibraryProduct, 'id'>)})));
          },
          (err) => console.error('Admin live libraryProducts error:', err),
        ),
        onSnapshot(
          query(collection(db, 'printOrders'), orderBy('createdAt', 'desc'), limit(100)),
          (snap) => {
            recordSnapshotUsage(snap, 'admin_printOrders');
            setPrintOrdersAdmin(snap.docs.map((d) => ({id: d.id, ...(d.data() as Omit<PrintOrder, 'id'>)})));
          },
          (err) => console.error('Admin live printOrders error:', err),
        ),
      );
    }
    if (tab === 'my_students' || tab === 'teachers_libraries' || tab === 'students') {
      unsubs.push(
        onSnapshot(
          query(collection(db, 'teacherEnrollments'), limit(200)),
          (snap) => {
            recordSnapshotUsage(snap, 'admin_teacherEnrollments');
            setTeacherEnrollments(
              snap.docs.map((d) => ({id: d.id, ...(d.data() as Omit<TeacherEnrollment, 'id'>)})),
            );
          },
          (err) => console.error('Admin live teacherEnrollments error:', err),
        ),
      );
    }
    return () => {
      for (const unsub of unsubs) unsub();
    };
  }, [authReady, userUid, isAdmin, tab, reloadKey]);

  const loadNotificationReadCounts = useCallback(async () => {
    if (!userUid || !isAdmin) return;
    setLoadingReadCounts(true);
    try {
      const snap = await getDocs(query(collection(db, 'notificationReads'), limit(500)));
      const counts: Record<string, number> = {};
      for (const d of snap.docs) {
        const nid = String(d.data().notifId || '');
        if (!nid) continue;
        counts[nid] = (counts[nid] || 0) + 1;
      }
      setNotifReadCounts(counts);
    } catch (err) {
      console.error('Admin notificationReads error:', err);
    } finally {
      setLoadingReadCounts(false);
    }
  }, [userUid, isAdmin]);

  useEffect(() => {
    if (tab === 'notifications' && userUid && isAdmin) {
      void loadNotificationReadCounts();
    }
  }, [tab, userUid, isAdmin, reloadKey, loadNotificationReadCounts]);

  const filteredNotifActivity = useMemo(
    () =>
      notifActivity.filter((act) => {
        if (activityKindFilter !== 'all' && act.kind !== activityKindFilter) return false;
        if (activityGradeFilter !== 'all' && act.gradeId !== activityGradeFilter) return false;
        return true;
      }),
    [notifActivity, activityKindFilter, activityGradeFilter],
  );

  const openQuestionReports = useMemo(
    () => questionReports.filter((r) => r.status === 'open'),
    [questionReports],
  );

  // Re-evaluate live online status every 15s while tab is visible
  useVisibleInterval(() => setNowTick(Date.now()), 15_000);

  const loadAll = useCallback(async () => {
    setReloadKey((k) => k + 1);
  }, []);

  const recordAudit = useCallback(
    async (action: string, targetType: string, targetId: string, details: string) => {
      if (!user || !isStaff || isViewAsSandbox) return;
      const auditUid = realUser?.uid || user.uid;
      const auditEmail = realUser?.email || user.email || '';
      try {
        await setDoc(doc(collection(db, 'adminAudit')), {
          adminUid: auditUid,
          adminEmail: auditEmail.slice(0, 160),
          action: action.slice(0, 80),
          targetType: targetType.slice(0, 60),
          targetId: targetId.slice(0, 128),
          details: details.slice(0, 400),
          createdAt: serverTimestamp(),
        });
      } catch {
        // non-blocking
      }
      if (isViewAsExisting) {
        await notifyImpersonatedChange(details);
      }
    },
    [user, realUser, isStaff, isViewAsSandbox, isViewAsExisting, notifyImpersonatedChange],
  );

  // KPI calculations (live real-time presence)
  const onlineStudents = useMemo(() => {
    return students.filter((s) => {
      const p = presenceMap[s.uid];
      return isUserOnlineNow(p?.isOnline, p?.lastSeenAt, nowTick);
    });
  }, [students, presenceMap, nowTick]);

  const pendingAttempts = useMemo(
    () => attempts.filter((a) => a.hasPendingEssay || a.gradingStatus === 'pending'),
    [attempts],
  );

  const openAlerts = useMemo(() => alerts.filter((a) => a.status === 'open'), [alerts]);
  const pendingSupport = useMemo(() => supportRequests.filter((r) => r.status === 'pending'), [supportRequests]);
  const pendingStaffReqCount = useMemo(
    () => staffRequests.filter((r) => r.status === 'pending').length,
    [staffRequests],
  );

  const gradeChartData = useMemo(
    () =>
      GRADES.map((g) => ({
        name: getGradeShort(g.id),
        طلاب: students.filter((s) => s.gradeId === g.id).length,
        امتحانات: exams.filter((e) => e.gradeId === g.id).length,
        محاولات: attempts.filter((a) => a.gradeId === g.id).length,
      })),
    [students, exams, attempts],
  );

  const aiStats = useMemo(() => {
    const total = aiLogs.length;
    const ok = aiLogs.filter((l) => l.success).length;
    const avgLatency = total ? Math.round(aiLogs.reduce((s, l) => s + l.latencyMs, 0) / total) : 0;
    return {total, ok, failed: total - ok, avgLatency};
  }, [aiLogs]);

  const filteredStudents = useMemo(() => {
    const q = studentSearch.trim().toLowerCase();
    return students.filter((s) => {
      if (studentGradeFilter !== 'all' && s.gradeId !== studentGradeFilter) return false;
      if (q && !`${s.displayName} ${s.email} ${s.phone || ''} ${s.school}`.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [students, studentSearch, studentGradeFilter]);

  const filteredAudits = useMemo(() => {
    const q = auditSearch.trim().toLowerCase();
    if (!q) return auditLogs;
    return auditLogs.filter((a) =>
      `${a.adminEmail} ${a.action} ${a.details} ${a.targetType}`.toLowerCase().includes(q),
    );
  }, [auditLogs, auditSearch]);

  const handleSeedContent = async () => {
    if (!user || !isFullAdmin) return;
    setSeeding(true);
    try {
      const res = await seedStarterContent(user.uid);
      await recordAudit('seed_starter_content', 'system', 'starter', `إضافة ${res.libraryCount} ملف و${res.examCount} امتحانات نموذجية`);
      showToast(`تم تحميل ${res.libraryCount} ملفات مكتبة و${res.examCount} امتحانات نموذجية`, 'success');
      await refreshSettings();
      await loadAll();
    } catch {
      showToast('تعذر تحميل المحتوى النموذجي.', 'error');
    } finally {
      setSeeding(false);
    }
  };

  const handleTestAi = async () => {
    setAiHealthResult(null);
    try {
      const res = await authedFetch('/api/ai-health');
      const data = (await res.json()) as {
        ok: boolean;
        model?: string;
        latencyMs: number;
        keyIndex?: number;
        totalTokens?: number;
        reply?: string;
        error?: string;
      };
      const modelLabel = data.model ? ` (${data.model})` : '';
      const keyLabel = data.keyIndex ? ` · مفتاح #${data.keyIndex}` : '';
      const tokLabel = typeof data.totalTokens === 'number' ? ` · ${data.totalTokens} توكن` : '';
      setAiHealthResult({
        ok: data.ok,
        latencyMs: data.latencyMs,
        message: data.ok ? `متصل وجاهز${modelLabel}${keyLabel}${tokLabel} — الرد: ${data.reply}` : data.error || 'فشل الاتصال',
      });
    } catch {
      setAiHealthResult({ok: false, latencyMs: 0, message: 'تعذر الوصول لنقطة فحص الذكاء الاصطناعي'});
    }
  };

  const handleExportFullBackup = () => {
    const backup = {
      exportedAt: new Date().toISOString(),
      platform: 'منصة المذاكرة',
      counts: {
        students: students.length,
        exams: exams.length,
        libraryItems: libraryItems.length,
        attempts: attempts.length,
        notifications: notifications.length,
        alerts: alerts.length,
        supportRequests: supportRequests.length,
      },
      settings,
      students,
      exams,
      libraryItems,
      attempts,
      notifications,
      alerts,
      supportRequests,
      adminMembers,
    };
    const blob = new Blob([JSON.stringify(backup, null, 2)], {type: 'application/json;charset=utf-8;'});
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `study-platform-backup-${new Date().toISOString().slice(0, 10)}.json`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    void recordAudit('export_backup', 'system', 'backup', 'تصدير نسخة احتياطية كاملة JSON');
    showToast('تم تحميل النسخة الاحتياطية الكاملة بنجاح', 'success');
  };

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user || !isFullAdmin) return;
    try {
      await setDoc(doc(db, 'settings', 'platform'), {
        showModelAnswers: Boolean(draftSettings.showModelAnswers),
        aiGradingEnabled: Boolean(draftSettings.aiGradingEnabled),
        aiDailyLimit: Math.max(0, Math.min(100000, Math.round(Number(draftSettings.aiDailyLimit) || 250))),
        aiPerStudentDailyLimit: Math.max(0, Math.min(1000, Math.round(Number(draftSettings.aiPerStudentDailyLimit ?? 10)))),
        pdfProtection: Boolean(draftSettings.pdfProtection),
        activityRetentionDays: Math.max(7, Math.min(3650, Math.round(Number(draftSettings.activityRetentionDays) || 90))),
        alertPendingThreshold: Math.max(1, Math.min(100, Math.round(Number(draftSettings.alertPendingThreshold) || 25))),
        updatedBy: user.uid,
        updatedAt: serverTimestamp(),
      });
      await recordAudit('update_settings', 'settings', 'platform', 'تحديث إعدادات المنصة');
      await refreshSettings();
      showToast('تم حفظ إعدادات المنصة', 'success');
    } catch {
      showToast('تعذر حفظ الإعدادات.', 'error');
    }
  };

  const exportStudentsCsv = () => {
    downloadCsv(
      'طلاب_منصة_المذاكرة.csv',
      ['الاسم', 'البريد الإلكتروني', 'رقم التليفون', 'الصف الدراسي', 'المدرسة', 'إخفاء في لوحة الشرف', 'آخر ظهور'],
      filteredStudents.map((s) => [
        s.displayName,
        s.email,
        s.phone || '',
        getGradeName(s.gradeId),
        s.school || '',
        s.hideInLeaderboard ? 'نعم' : 'لا',
        formatArabicDate(s.lastSeenAt),
      ]),
    );
    showToast('تم تصدير قائمة الطلاب بصيغة CSV', 'success');
  };

  const openEditStudent = (s: StudentProfile) => {
    setEditingStudent(s);
    setEditStuName(s.displayName);
    setEditStuPhone(s.phone || '');
    setEditStuGrade(s.gradeId);
    setEditStuSchool(s.school || '');
    setEditStuHideLb(Boolean(s.hideInLeaderboard));
  };

  const handleSaveStudent = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingStudent || !isFullAdmin) return;
    const cleanName = editStuName.trim().slice(0, 100);
    const cleanPhone = normalizeDigits(editStuPhone.trim());
    const cleanSchool = editStuSchool.trim().slice(0, 120);
    if (cleanName.length < 2) {
      showToast('الاسم يجب أن يكون حرفين على الأقل.', 'error');
      return;
    }
    if (cleanPhone && !isValidEgyptianPhone(cleanPhone)) {
      showToast('أدخل رقم تليفون مصري صحيح (11 رقمًا يبدأ بـ 01).', 'error');
      return;
    }
    setSavingStudent(true);
    try {
      await updateDoc(doc(db, 'students', editingStudent.uid), {
        displayName: cleanName,
        phone: cleanPhone,
        gradeId: editStuGrade,
        school: cleanSchool,
        hideInLeaderboard: editStuHideLb,
        updatedAt: serverTimestamp(),
      });

      // Keep leaderboard entry synced while preserving scores
      const lbRef = doc(db, 'leaderboardEntries', editingStudent.uid);
      const lbSnap = await getDoc(lbRef);
      if (lbSnap.exists()) {
        await updateDoc(lbRef, {
          displayName: cleanName,
          gradeId: editStuGrade,
          hideInLeaderboard: editStuHideLb,
          updatedAt: serverTimestamp(),
        });
      }

      // Keep classmates directory entry synced
      const cmRef = doc(db, 'classmates', editingStudent.uid);
      const cmSnap = await getDoc(cmRef);
      if (cmSnap.exists()) {
        await updateDoc(cmRef, {
          displayName: cleanName,
          gradeId: editStuGrade,
          updatedAt: serverTimestamp(),
        });
      }

      await recordAudit(
        'update_student',
        'student',
        editingStudent.uid,
        `تعديل بيانات الطالب "${cleanName}" (${getGradeName(editStuGrade)})`,
      );
      showToast('تم حفظ بيانات الطالب بنجاح', 'success');
      setEditingStudent(null);
      await loadAll();
    } catch {
      showToast('تعذر تحديث بيانات الطالب.', 'error');
    } finally {
      setSavingStudent(false);
    }
  };

  const handleDeleteStudent = async (stu: StudentProfile) => {
    if (!isFullAdmin) return;
    try {
      await deleteDoc(doc(db, 'students', stu.uid));
      await deleteDoc(doc(db, 'leaderboardEntries', stu.uid)).catch(() => {});
      await deleteDoc(doc(db, 'classmates', stu.uid)).catch(() => {});
      setConfirmDeleteStudentId(null);
      await recordAudit('delete_student', 'student', stu.uid, `حذف الطالب ${stu.displayName}`);
      showToast('تم حذف الطالب بنجاح', 'info');
      await loadAll();
    } catch {
      showToast('تعذر حذف الطالب.', 'error');
    }
  };

  const handleSendNotification = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user || !isFullAdmin) return;
    const cleanTitle = notifTitle.trim().slice(0, 140);
    const cleanBody = notifBody.trim().slice(0, 500);
    const cleanLink = (notifLink.trim() || '/notifications').slice(0, 240);
    if (cleanTitle.length < 2 || cleanBody.length < 2) {
      showToast('أدخل عنوان ونص الإشعار.', 'error');
      return;
    }
    if (notifTargetMode === 'student' && !notifStudentUid) {
      showToast('اختر الطالب المستهدف.', 'error');
      return;
    }

    setSendingNotif(true);
    try {
      const payload: Record<string, unknown> = {
        target:
          notifTargetMode === 'all'
            ? 'all'
            : notifTargetMode === 'grade'
              ? `grade_${notifGradeId}`
              : `user_${notifStudentUid}`,
        title: cleanTitle,
        body: cleanBody,
        type: 'announcement',
        link: cleanLink,
        createdBy: user.uid,
        createdAt: serverTimestamp(),
      };
      if (notifTargetMode === 'grade') payload.gradeId = notifGradeId;
      if (notifTargetMode === 'student') payload.targetUid = notifStudentUid;

      const ref = doc(collection(db, 'notifications'));
      await setDoc(ref, payload);
      await recordAudit(
        'send_notification',
        'notification',
        ref.id,
        `إرسال إشعار "${cleanTitle}" إلى ${payload.target}`,
      );
      triggerPushToStudents({
        target: notifTargetMode,
        gradeId: notifTargetMode === 'grade' ? notifGradeId : undefined,
        targetUid: notifTargetMode === 'student' ? notifStudentUid : undefined,
        title: cleanTitle,
        body: cleanBody,
        url: cleanLink,
        tag: `notif-${ref.id}`,
      });
      setNotifTitle('');
      setNotifBody('');
      setNotifLink('/notifications');
      showToast('تم إرسال الإشعار بنجاح', 'success');
      await loadAll();
    } catch {
      showToast('تعذر إرسال الإشعار.', 'error');
    } finally {
      setSendingNotif(false);
    }
  };

  const handleSaveNotifTemplate = async () => {
    if (!user || !isFullAdmin || savingTemplate) return;
    const label = templateLabel.trim().slice(0, 60);
    const title = notifTitle.trim().slice(0, 140);
    const body = notifBody.trim().slice(0, 500);
    const link = (notifLink.trim() || '/notifications').slice(0, 240);
    if (label.length < 2 || title.length < 2 || body.length < 2) {
      showToast('اكتب اسم القالب وعنوان ونص الإشعار أولًا.', 'error');
      return;
    }
    setSavingTemplate(true);
    try {
      const ref = doc(collection(db, 'notificationTemplates'));
      await setDoc(ref, {
        label,
        title,
        body,
        link,
        createdBy: user.uid,
        createdAt: serverTimestamp(),
      });
      setTemplateLabel('');
      setShowSaveTemplate(false);
      showToast('تم حفظ قالب الإشعار بنجاح', 'success');
    } catch {
      showToast('تعذر حفظ القالب.', 'error');
    } finally {
      setSavingTemplate(false);
    }
  };

  const handleDeleteNotifTemplate = async (id: string) => {
    if (!isFullAdmin) return;
    try {
      await deleteDoc(doc(db, 'notificationTemplates', id));
      showToast('تم حذف القالب', 'info');
    } catch {
      showToast('تعذر حذف القالب.', 'error');
    }
  };

  const handleQuestionReportStatus = async (r: QuestionReport, status: 'resolved' | 'ignored') => {
    if (!isFullAdmin && !isTeacher) return;
    try {
      await updateDoc(doc(db, 'questionReports', r.id), {
        status,
        updatedAt: serverTimestamp(),
      });
      showToast(status === 'resolved' ? 'تم تحديد البلاغ كمحلول' : 'تم تجاهل البلاغ', 'success');
    } catch {
      showToast('تعذر تحديث حالة البلاغ.', 'error');
    }
  };

  const handleDeleteQuestionReport = async (id: string) => {
    if (!isFullAdmin) return;
    try {
      await deleteDoc(doc(db, 'questionReports', id));
      setConfirmDeleteReportId(null);
      showToast('تم حذف البلاغ', 'info');
    } catch {
      showToast('تعذر حذف البلاغ.', 'error');
    }
  };

  const exportQuestionReportsCsv = () => {
    const reasonMap: Record<string, string> = {
      typo: 'خطأ إملائي',
      wrong_answer: 'إجابة خاطئة',
      unclear: 'سؤال غير واضح',
      other: 'سبب آخر',
    };
    const statusMap: Record<string, string> = {
      open: 'مفتوح',
      resolved: 'تم الحل',
      ignored: 'متجاهل',
    };
    downloadCsv(
      'question_reports.csv',
      ['الامتحان', 'السؤال', 'الطالب', 'الصف', 'السبب', 'ملاحظة', 'الحالة', 'التاريخ'],
      questionReports.map((r) => [
        r.examTitle,
        r.questionPrompt,
        r.studentName,
        getGradeName(r.gradeId),
        reasonMap[r.reason] || r.reason,
        r.note || '',
        statusMap[r.status] || r.status,
        formatArabicDate(r.createdAt),
      ]),
    );
    showToast('تم تصدير بلاغات الأسئلة بصيغة CSV', 'success');
  };

  const handleDeleteNotification = async (id: string) => {
    if (!isFullAdmin) return;
    try {
      await deleteDoc(doc(db, 'notifications', id));
      setConfirmDeleteNotifId(null);
      await recordAudit('delete_notification', 'notification', id, 'حذف إشعار');
      showToast('تم حذف الإشعار', 'info');
      await loadAll();
    } catch {
      showToast('تعذر حذف الإشعار.', 'error');
    }
  };

  const syncPublicStaffDoc = async (payload: {
    uid: string;
    displayName: string;
    photoURL?: string;
    role: AdminRole;
    specialty: string;
    allowedSubjects: string[];
    allowedGrades: number[];
    isActive: boolean;
  }) => {
    if (payload.role === 'teacher' || payload.role === 'librarian') {
      const pubPayload: Record<string, unknown> = {
        uid: payload.uid,
        displayName: payload.displayName.slice(0, 120),
        role: payload.role,
        specialty: (payload.specialty || (payload.role === 'librarian' ? 'إدارة المكتبة والطباعة' : 'معلم بالمنصة')).slice(0, 120),
        isActive: payload.isActive,
        updatedAt: serverTimestamp(),
      };
      if (payload.photoURL) pubPayload.photoURL = payload.photoURL.slice(0, 500);
      if (payload.allowedSubjects.length > 0) pubPayload.allowedSubjects = payload.allowedSubjects.slice(0, 30);
      if (payload.allowedGrades.length > 0) pubPayload.allowedGrades = payload.allowedGrades.slice(0, 10);
      await setDoc(doc(db, 'publicStaff', payload.uid), pubPayload);
    } else {
      await deleteDoc(doc(db, 'publicStaff', payload.uid)).catch(() => {});
    }
  };

  const handleAddAdmin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user || !isFullAdmin) return;
    const safeUid = makeSafeId(newAdminUid.trim());
    if (!safeUid || !newAdminEmail.trim() || !newAdminName.trim()) {
      showToast('أكمل بيانات الحساب أولًا.', 'error');
      return;
    }
    const cleanSpecialty = newAdminSpecialty.trim().slice(0, 120);
    if (newAdminRole === 'teacher' && cleanSpecialty.length < 2) {
      showToast('اكتب تخصص المعلم (سيظهر للجميع).', 'error');
      return;
    }
    try {
      const docPayload: Record<string, unknown> = {
        uid: safeUid,
        email: newAdminEmail.trim().slice(0, 160),
        displayName: newAdminName.trim().slice(0, 120),
        role: newAdminRole,
        isActive: true,
        requireApproval: newAdminRole === 'teacher' ? newAdminRequireApproval : false,
        canBroadcast: newAdminCanBroadcast,
        canLive: newAdminCanLive,
        canDeleteOwn: newAdminCanDeleteOwn,
        createdBy: user.uid,
        createdAt: serverTimestamp(),
      };
      if (cleanSpecialty) docPayload.specialty = cleanSpecialty;
      if (newAdminRole === 'teacher' && newAdminSubjects.length > 0) docPayload.allowedSubjects = newAdminSubjects;
      if (newAdminRole === 'teacher' && newAdminGrades.length > 0) docPayload.allowedGrades = newAdminGrades;
      if (newAdminRole === 'teacher' && newAdminDriveFolderName.trim()) {
        docPayload.driveFolderName = newAdminDriveFolderName.trim().slice(0, 120);
      }
      if (newAdminRole === 'teacher' && /^[a-zA-Z0-9_-]{1,128}$/.test(newAdminDriveFolderId.trim())) {
        docPayload.driveFolderId = newAdminDriveFolderId.trim();
      }

      await setDoc(doc(db, 'admins', safeUid), docPayload);
      await syncPublicStaffDoc({
        uid: safeUid,
        displayName: newAdminName.trim(),
        role: newAdminRole,
        specialty: cleanSpecialty,
        allowedSubjects: newAdminRole === 'teacher' ? newAdminSubjects : [],
        allowedGrades: newAdminRole === 'teacher' ? newAdminGrades : [],
        isActive: true,
      });

      await deleteDoc(doc(db, 'students', safeUid)).catch(() => {});
      await deleteDoc(doc(db, 'leaderboardEntries', safeUid)).catch(() => {});
      await recordAudit(
        'add_staff',
        'admin',
        safeUid,
        `إضافة ${ADMIN_ROLE_LABELS[newAdminRole]} ${newAdminEmail}${cleanSpecialty ? ` (${cleanSpecialty})` : ''}`,
      );
      setNewAdminUid('');
      setNewAdminEmail('');
      setNewAdminName('');
      setNewAdminSpecialty('');
      setNewAdminSubjects([]);
      setNewAdminGrades([]);
      setNewAdminRequireApproval(false);
      setNewAdminCanBroadcast(true);
      setNewAdminCanLive(true);
      setNewAdminCanDeleteOwn(true);
      setNewAdminDriveFolderName('');
      setNewAdminDriveFolderId('');
      showToast(`تمت إضافة حساب ${ADMIN_ROLE_LABELS[newAdminRole]} بنجاح`, 'success');
      await loadAll();
    } catch {
      showToast('تعذر إضافة الحساب.', 'error');
    }
  };

  const openEditStaff = (m: AdminMember) => {
    setEditingStaff(m);
    setEditStaffName(m.displayName || '');
    setEditStaffRole(m.role);
    setEditStaffSpecialty(m.specialty || '');
    setEditStaffSubjects(Array.isArray(m.allowedSubjects) ? m.allowedSubjects : []);
    setEditStaffGrades(Array.isArray(m.allowedGrades) ? m.allowedGrades : []);
    setEditStaffActive(m.isActive !== false);
    setEditStaffRequireApproval(Boolean(m.requireApproval));
    setEditStaffCanBroadcast(m.canBroadcast !== false);
    setEditStaffCanLive(m.canLive !== false);
    setEditStaffCanDeleteOwn(m.canDeleteOwn !== false);
    setEditStaffDriveFolderName(m.driveFolderName || '');
    setEditStaffDriveFolderId(m.driveFolderId || '');
  };

  const handleSaveStaffEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isFullAdmin || !editingStaff) return;
    if (editStaffName.trim().length < 2) {
      showToast('اكتب اسمًا صالحًا.', 'error');
      return;
    }
    if (editStaffRole === 'teacher' && editStaffSpecialty.trim().length < 2) {
      showToast('اكتب تخصص المعلم (سيظهر للجميع).', 'error');
      return;
    }
    setSavingStaff(true);
    try {
      const cleanSpecialty = editStaffSpecialty.trim().slice(0, 120);
      await updateDoc(doc(db, 'admins', editingStaff.uid), {
        displayName: editStaffName.trim().slice(0, 120),
        role: editStaffRole,
        specialty: cleanSpecialty,
        allowedSubjects: editStaffRole === 'teacher' ? editStaffSubjects : [],
        allowedGrades: editStaffRole === 'teacher' ? editStaffGrades : [],
        isActive: editStaffActive,
        requireApproval: editStaffRole === 'teacher' ? editStaffRequireApproval : false,
        canBroadcast: editStaffCanBroadcast,
        canLive: editStaffCanLive,
        canDeleteOwn: editStaffCanDeleteOwn,
        driveFolderName: editStaffRole === 'teacher' ? editStaffDriveFolderName.trim().slice(0, 120) : '',
        driveFolderId:
          editStaffRole === 'teacher' && /^[a-zA-Z0-9_-]{1,128}$/.test(editStaffDriveFolderId.trim())
            ? editStaffDriveFolderId.trim()
            : '',
      });
      await syncPublicStaffDoc({
        uid: editingStaff.uid,
        displayName: editStaffName.trim(),
        photoURL: editingStaff.photoURL,
        role: editStaffRole,
        specialty: cleanSpecialty,
        allowedSubjects: editStaffRole === 'teacher' ? editStaffSubjects : [],
        allowedGrades: editStaffRole === 'teacher' ? editStaffGrades : [],
        isActive: editStaffActive,
      });
      await recordAudit(
        'update_staff',
        'admin',
        editingStaff.uid,
        `تعديل ${editingStaff.email}: ${ADMIN_ROLE_LABELS[editStaffRole]} · ${editStaffActive ? 'مفعل' : 'مجمد'}`,
      );
      setEditingStaff(null);
      showToast('تم تحديث صلاحيات وبيانات العضو بنجاح.', 'success');
      await loadAll();
    } catch {
      showToast('تعذر حفظ تعديلات العضو.', 'error');
    } finally {
      setSavingStaff(false);
    }
  };

  const handleToggleStaffActive = async (m: AdminMember) => {
    if (!isFullAdmin || m.uid === user?.uid) return;
    const nextActive = m.isActive === false;
    try {
      await updateDoc(doc(db, 'admins', m.uid), {isActive: nextActive});
      await syncPublicStaffDoc({
        uid: m.uid,
        displayName: m.displayName,
        photoURL: m.photoURL,
        role: m.role,
        specialty: m.specialty || '',
        allowedSubjects: m.allowedSubjects || [],
        allowedGrades: m.allowedGrades || [],
        isActive: nextActive,
      });
      await recordAudit(
        nextActive ? 'activate_staff' : 'freeze_staff',
        'admin',
        m.uid,
        `${nextActive ? 'تفعيل' : 'تجميد'} حساب ${m.email}`,
      );
      showToast(nextActive ? 'تم تفعيل الحساب.' : 'تم تجميد الحساب مؤقتًا.', 'info');
    } catch {
      showToast('تعذر تغيير حالة الحساب.', 'error');
    }
  };

  const handleDeleteAdmin = async (m: AdminMember) => {
    if (!isFullAdmin || m.uid === user?.uid) return;
    try {
      await deleteDoc(doc(db, 'admins', m.uid));
      await deleteDoc(doc(db, 'publicStaff', m.uid)).catch(() => {});
      if (m.role === 'librarian') {
        await deleteDoc(doc(db, 'libraryProfiles', m.uid)).catch(() => {});
      }
      setConfirmDeleteAdminId(null);
      await recordAudit('delete_admin', 'admin', m.uid, `إزالة ${ADMIN_ROLE_LABELS[m.role]} ${m.email}`);
      showToast('تم حذف الحساب بنجاح', 'info');
      await loadAll();
    } catch {
      showToast('تعذر حذف الحساب.', 'error');
    }
  };

  const handleDeleteLibraryProfile = async (libraryUid: string, libraryName: string) => {
    if (!isFullAdmin) return;
    try {
      await deleteDoc(doc(db, 'libraryProfiles', libraryUid));
      await deleteDoc(doc(db, 'publicStaff', libraryUid)).catch(() => {});
      await recordAudit('delete_library_profile', 'libraryProfile', libraryUid, `حذف ملف مكتبة ${libraryName}`);
      showToast('تم حذف ملف المكتبة بنجاح', 'info');
    } catch {
      showToast('تعذر حذف ملف المكتبة.', 'error');
    }
  };

  const handleCreateAlert = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isFullAdmin) return;
    if (alertTitle.trim().length < 2 || alertMessage.trim().length < 2) {
      showToast('أدخل عنوان ونص التنبيه.', 'error');
      return;
    }
    setCreatingAlert(true);
    try {
      const ref = doc(collection(db, 'alerts'));
      await setDoc(ref, {
        title: alertTitle.trim().slice(0, 140),
        message: alertMessage.trim().slice(0, 500),
        severity: alertSeverity,
        category: (alertCategory.trim() || 'عام').slice(0, 60),
        status: 'open',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      await recordAudit('create_alert', 'alert', ref.id, `إضافة تنبيه "${alertTitle.trim()}"`);
      setAlertTitle('');
      setAlertMessage('');
      showToast('تم تسجيل التنبيه بنجاح', 'success');
      await loadAll();
    } catch {
      showToast('تعذر إنشاء التنبيه.', 'error');
    } finally {
      setCreatingAlert(false);
    }
  };

  const handleAlertStatus = async (alert: SystemAlert, status: SystemAlert['status']) => {
    if (!isFullAdmin) return;
    try {
      await updateDoc(doc(db, 'alerts', alert.id), {status, updatedAt: serverTimestamp()});
      await recordAudit('update_alert', 'alert', alert.id, `تغيير حالة التنبيه إلى ${status}`);
      await loadAll();
    } catch {
      showToast('تعذر تحديث التنبيه.', 'error');
    }
  };

  const handleDeleteAlert = async (alertId: string) => {
    if (!isFullAdmin) return;
    try {
      await deleteDoc(doc(db, 'alerts', alertId));
      await recordAudit('delete_alert', 'alert', alertId, 'حذف تنبيه');
      showToast('تم حذف التنبيه', 'info');
      await loadAll();
    } catch {
      showToast('تعذر حذف التنبيه.', 'error');
    }
  };

  const handleSupportStatus = async (req: SupportRequest, status: SupportRequest['status']) => {
    if (!isFullAdmin) return;
    try {
      await updateDoc(doc(db, 'supportRequests', req.id), {status, updatedAt: serverTimestamp()});
      await recordAudit('update_support', 'supportRequest', req.id, `تحديث طلب ${req.studentName} إلى ${status}`);
      await loadAll();
    } catch {
      showToast('تعذر تحديث الطلب.', 'error');
    }
  };

  const handleDeleteSupport = async (req: SupportRequest) => {
    if (!isFullAdmin) return;
    try {
      await deleteDoc(doc(db, 'supportRequests', req.id));
      setConfirmDeleteSupportId(null);
      await recordAudit('delete_support', 'supportRequest', req.id, `حذف طلب ${req.studentName}`);
      showToast('تم حذف الطلب', 'info');
      await loadAll();
    } catch {
      showToast('تعذر حذف الطلب.', 'error');
    }
  };

  const pwaStats = useMemo(() => {
    let installed = 0;
    let uninstalled = 0;
    let notInstalled = 0;
    for (const d of pwaDevices) {
      if (d.status === 'installed') installed++;
      else if (d.status === 'uninstalled') uninstalled++;
      else notInstalled++;
    }
    return {installed, uninstalled, notInstalled, total: pwaDevices.length};
  }, [pwaDevices]);

  const filteredPwaDevices = useMemo(
    () => (pwaFilter === 'all' ? pwaDevices : pwaDevices.filter((d) => d.status === pwaFilter)),
    [pwaDevices, pwaFilter],
  );

  if (!authReady) {
    return (
      <main className="mx-auto max-w-7xl px-4 py-12">
        <div className="h-64 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 animate-pulse" />
      </main>
    );
  }

  if (!user) {
    return (
      <main className="mx-auto max-w-xl px-4 py-20 text-center space-y-5">
        <Shield className="w-10 h-10 text-[#0B57D0] mx-auto" />
        <h1 className="text-2xl font-extrabold text-slate-900 dark:text-white">لوحة إدارة منصة المذاكرة</h1>
        <p className="text-sm text-slate-600 dark:text-slate-300">سجّل الدخول بحساب Google المصرّح له للوصول إلى لوحة التحكم.</p>
        <button onClick={() => void loginWithGoogle()} className="rounded-lg bg-[#0B57D0] px-6 py-3 text-sm font-semibold text-white cursor-pointer">
          تسجيل الدخول بحساب Google
        </button>
      </main>
    );
  }

  if (isStaffSuspended) {
    return (
      <main className="mx-auto max-w-xl px-4 py-20 text-center space-y-4">
        <Ban className="w-10 h-10 text-amber-600 mx-auto" />
        <h1 className="text-2xl font-extrabold text-slate-900 dark:text-white">تم تجميد حسابك مؤقتًا</h1>
        <p className="text-sm text-slate-600 dark:text-slate-300">
          تم إيقاف صلاحيات هذا الحساب ({user.email}) مؤقتًا من قِبل مدير المنصة. يرجى التواصل مع الإدارة.
        </p>
      </main>
    );
  }

  if (!isStaff) {
    return (
      <main className="mx-auto max-w-xl px-4 py-20 text-center space-y-4">
        <Shield className="w-10 h-10 text-red-600 mx-auto" />
        <h1 className="text-2xl font-extrabold text-slate-900 dark:text-white">غير مصرّح بالدخول</h1>
        <p className="text-sm text-slate-600 dark:text-slate-300">
          هذا الحساب ({user.email}) ليس لديه صلاحية إدارة أو معلم أو مكتبة.
        </p>
      </main>
    );
  }

  const pendingEnrollmentsCount = teacherEnrollments.filter((e) => e.status === 'pending').length;
  const supportBadgeCount = (isAdmin ? pendingSupport.length : 0) + openQuestionReports.length;
  const hasPendingUploadsAdmin = isAdmin && pendingLibraryUploads.length > 0;

  const allNavItems: Array<{
    id: AdminTab;
    label: string;
    icon: React.ReactNode;
    badge?: number;
    badgeUrgent?: boolean;
  }> = [
    {id: 'overview', label: 'ملخص المنصة', icon: <LayoutDashboard className="w-4 h-4" />},
    {id: 'teacher_home', label: 'ملخصي', icon: <LayoutDashboard className="w-4 h-4" />},
    {id: 'students', label: 'الطلاب', icon: <Users className="w-4 h-4" />, badge: students.length},
    {
      id: 'my_students',
      label: isTeacher ? 'طلابي' : 'طلاب المعلمين',
      icon: <Users className="w-4 h-4" />,
      badge: pendingEnrollmentsCount || undefined,
      badgeUrgent: pendingEnrollmentsCount > 0,
    },
    {
      id: 'teachers_libraries',
      label: 'المعلمون والمكتبات',
      icon: <GraduationCap className="w-4 h-4" />,
      badge:
        adminMembers.filter((m) => m.role === 'teacher').length +
          new Set([
            ...adminMembers.filter((m) => m.role === 'librarian').map((m) => m.uid),
            ...libraryProfilesAdmin.map((lp) => lp.libraryUid),
          ]).size || undefined,
    },
    {
      id: 'results',
      label: isTeacher ? 'نتائج طلابي' : 'النتائج والتصحيح',
      icon: <ClipboardList className="w-4 h-4" />,
      badge: pendingAttempts.length || undefined,
      badgeUrgent: pendingAttempts.length > 0,
    },
    {id: 'exams', label: isTeacher ? 'امتحاناتي' : 'الامتحانات', icon: <FileBarChart className="w-4 h-4" />, badge: exams.length},
    {id: 'question_bank', label: 'بنك الأسئلة', icon: <Database className="w-4 h-4" />},
    {id: 'monitor', label: 'مراقبة المؤقت', icon: <Radio className="w-4 h-4" />, badge: exams.filter((e) => e.examType === 'timed').length || undefined},
    {id: 'live', label: isTeacher ? 'حصصي المباشرة' : 'الحصص المباشرة', icon: <Video className="w-4 h-4" />},
    {id: 'print', label: 'طلبات الطباعة والمنتجات', icon: <Printer className="w-4 h-4" />},
    {
      id: 'content',
      label: isTeacher ? 'ملفاتي وملازمي' : 'المناهج والملازم',
      icon: <BookOpen className="w-4 h-4" />,
      badge: (hasPendingUploadsAdmin ? pendingLibraryUploads.length : libraryItems.length) || undefined,
      badgeUrgent: hasPendingUploadsAdmin,
    },
    {id: 'subjects', label: 'المواد الدراسية', icon: <BookMarked className="w-4 h-4" />, badge: activeSubjectNames.length || undefined},
    {id: 'notifications', label: 'الإشعارات', icon: <Bell className="w-4 h-4" />, badge: notifications.length || undefined},
    {id: 'ai', label: 'الذكاء الاصطناعي', icon: <Sparkles className="w-4 h-4" />},
    {id: 'usage', label: 'استهلاك Firestore', icon: <Database className="w-4 h-4" />},
    {
      id: 'alerts',
      label: 'التنبيهات والتدقيق',
      icon: <AlertCircle className="w-4 h-4" />,
      badge: openAlerts.length || undefined,
      badgeUrgent: openAlerts.length > 0,
    },
    {
      id: 'support',
      label: isTeacher ? 'بلاغات الأسئلة' : 'طلبات الدعم والبلاغات',
      icon: <MessageSquare className="w-4 h-4" />,
      badge: supportBadgeCount || undefined,
      badgeUrgent: supportBadgeCount > 0,
    },
    {id: 'settings', label: 'الإعدادات', icon: <Settings className="w-4 h-4" />},
    {
      id: 'admins',
      label: 'الفريق والصلاحيات',
      icon: <Shield className="w-4 h-4" />,
      badge: pendingStaffReqCount || undefined,
      badgeUrgent: pendingStaffReqCount > 0,
    },
  ];
  const navItems = allNavItems.filter((item) => allowedTabIds.includes(item.id));
  const navItemById = new Map(navItems.map((item) => [item.id, item]));

  const panelTitle = isTeacher ? 'لوحة المعلم' : isLibrarian ? 'لوحة المطبعة والمنتجات' : 'لوحة الإدارة';

  const normalizedNavSearch = navSearch.trim().toLowerCase();
  const matchesNavSearch = (label: string) =>
    !normalizedNavSearch || label.toLowerCase().includes(normalizedNavSearch);
  const activeTabInfo = navItemById.get(tab);

  const renderNavButton = (item: {
    id: AdminTab;
    label: string;
    icon: React.ReactNode;
    badge?: number;
    badgeUrgent?: boolean;
  }) => (
    <button
      key={item.id}
      onClick={() => {
        setTab(item.id);
        setMobileNavOpen(false);
      }}
      className={`flex items-center justify-between gap-2 rounded-lg px-3 py-2 min-h-[38px] text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
        tab === item.id
          ? 'bg-blue-50 text-[#0B57D0] dark:bg-blue-950/40 dark:text-blue-400 font-bold'
          : item.badgeUrgent
            ? 'bg-amber-50/80 text-amber-900 dark:bg-amber-950/25 dark:text-amber-200 hover:bg-amber-100/80 dark:hover:bg-amber-950/40 ring-1 ring-amber-200/80 dark:ring-amber-900/60'
            : 'text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800'
      }`}
    >
      <span className="flex items-center gap-2 min-w-0">
        <span className="shrink-0">{item.icon}</span>
        <span className="truncate">{item.label}</span>
      </span>
      {item.badge !== undefined && item.badge > 0 && (
        item.badgeUrgent ? (
          <span className="inline-flex items-center justify-center rounded-full bg-red-600 px-2 py-0.5 text-[10px] font-extrabold font-mono tabular-nums text-white shrink-0">
            {item.badge}
          </span>
        ) : (
          <span className="font-mono tabular-nums text-[11px] opacity-80 shrink-0">{item.badge}</span>
        )
      )}
    </button>
  );

  const renderRailIconButton = (item: {
    id: AdminTab;
    label: string;
    icon: React.ReactNode;
    badge?: number;
    badgeUrgent?: boolean;
  }) => {
    const badgeText =
      item.badge !== undefined && item.badge > 0
        ? item.badge > 99
          ? '99+'
          : String(item.badge)
        : null;
    return (
      <button
        key={item.id}
        type="button"
        onClick={() => {
          setTab(item.id);
          setMobileNavOpen(false);
        }}
        title={item.label}
        aria-label={badgeText ? `${item.label} (${badgeText})` : item.label}
        aria-current={tab === item.id ? 'page' : undefined}
        className={`pointer-events-auto relative w-9 h-9 rounded-lg flex items-center justify-center shrink-0 backdrop-blur-sm shadow-sm transition-colors cursor-pointer ${
          tab === item.id
            ? 'bg-blue-50/90 text-[#0B57D0] dark:bg-blue-950/85 dark:text-blue-300 ring-1 ring-[#0B57D0]/45'
            : item.badgeUrgent
              ? 'bg-amber-50/90 text-amber-800 dark:bg-amber-950/85 dark:text-amber-300 ring-1 ring-amber-400/80 dark:ring-amber-700/80'
              : 'bg-white/75 dark:bg-slate-900/75 text-slate-700 dark:text-slate-200 ring-1 ring-slate-200/75 dark:ring-slate-700/70 hover:bg-white/95 dark:hover:bg-slate-800/95'
        }`}
      >
        {item.icon}
        {badgeText && (
          <span
            className={`absolute -top-0.5 -right-0.5 min-w-[16px] h-[16px] px-1 rounded-full text-[9px] font-extrabold font-mono tabular-nums flex items-center justify-center ring-2 ring-white/90 dark:ring-slate-900/90 pointer-events-none leading-none ${
              item.badgeUrgent
                ? 'bg-red-600 text-white'
                : 'bg-slate-600 dark:bg-slate-500 text-white'
            }`}
          >
            {badgeText}
          </span>
        )}
      </button>
    );
  };

  return (
    <div className="mx-auto max-w-7xl w-full min-w-0 flex flex-col md:flex-row gap-4 md:gap-6 pr-3 pl-12 md:px-6 py-4 md:py-6">
      {/* Phone-only fixed left-side ultra-transparent collapsible icon rail */}
      <aside
        aria-label="شريط أقسام لوحة الإدارة"
        className="fixed left-0 top-14 sm:top-16 bottom-[var(--mobile-nav-bottom-offset,0px)] w-11 z-[35] md:hidden bg-white/15 dark:bg-slate-900/15 flex flex-col items-center py-2 gap-1.5 pointer-events-none"
      >
        <button
          type="button"
          onClick={() => setMobileNavOpen(true)}
          aria-expanded={mobileNavOpen}
          aria-label="توسيع قائمة الأقسام"
          title="عرض أسماء الأقسام"
          className="pointer-events-auto w-9 h-9 rounded-lg bg-white/80 dark:bg-slate-900/80 backdrop-blur-sm text-slate-800 dark:text-slate-100 ring-1 ring-slate-300/70 dark:ring-slate-700/70 shadow-sm hover:bg-blue-50 hover:text-[#0B57D0] dark:hover:bg-blue-950/60 dark:hover:text-blue-400 flex items-center justify-center shrink-0 transition-colors cursor-pointer"
        >
          <ChevronRight className="w-4 h-4" />
        </button>

        <nav className="flex-1 min-h-0 w-full overflow-y-auto overflow-x-hidden flex flex-col items-center gap-1.5 px-1.5 py-0.5 pointer-events-auto">
          {isAdmin
            ? ADMIN_NAV_GROUPS.map((group, groupIdx) => {
                const groupItems = group.ids
                  .map((id) => navItemById.get(id))
                  .filter((it): it is NonNullable<typeof it> => Boolean(it));
                if (groupItems.length === 0) return null;
                return (
                  <React.Fragment key={group.title}>
                    {groupIdx > 0 && (
                      <div className="w-6 h-px bg-slate-400/35 dark:bg-slate-600/35 my-0.5 shrink-0" />
                    )}
                    {groupItems.map(renderRailIconButton)}
                  </React.Fragment>
                );
              })
            : navItems.map(renderRailIconButton)}
          {(isTeacher || isLibrarian) && (
            <Link
              to="/print"
              title={isLibrarian ? 'صفحة المكتبات والطباعة' : 'طلباتي للمطبعة'}
              aria-label={isLibrarian ? 'صفحة المكتبات والطباعة' : 'طلباتي للمطبعة'}
              className="pointer-events-auto w-9 h-9 rounded-lg bg-white/75 dark:bg-slate-900/75 backdrop-blur-sm shadow-sm ring-1 ring-slate-200/75 dark:ring-slate-700/70 flex items-center justify-center shrink-0 text-slate-700 dark:text-slate-200 hover:bg-white/95 dark:hover:bg-slate-800/95 transition-colors mt-1"
            >
              <Printer className="w-4 h-4" />
            </Link>
          )}
        </nav>

        <button
          type="button"
          onClick={() => void loadAll()}
          aria-label="تحديث البيانات"
          title="تحديث البيانات"
          className="pointer-events-auto w-9 h-9 rounded-lg bg-white/80 dark:bg-slate-900/80 backdrop-blur-sm shadow-sm ring-1 ring-slate-300/70 dark:ring-slate-700/70 text-slate-700 dark:text-slate-200 hover:bg-white dark:hover:bg-slate-800 flex items-center justify-center shrink-0 cursor-pointer"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
        </button>
      </aside>

      {mobileNavOpen && (
        <>
          <div
            onClick={() => setMobileNavOpen(false)}
            aria-hidden="true"
            className="fixed inset-0 z-40 bg-slate-950/40 backdrop-blur-[1px] md:hidden"
          />
          <div
            role="dialog"
            aria-modal="true"
            aria-label="قائمة أقسام لوحة الإدارة"
            className="fixed inset-y-0 left-0 z-50 w-64 max-w-[82vw] md:hidden bg-white/95 dark:bg-slate-900/95 backdrop-blur-md border-r border-slate-200 dark:border-slate-800 shadow-2xl flex flex-col pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)]"
          >
            <div className="flex items-center justify-between gap-2 px-4 py-3 border-b border-slate-200/70 dark:border-slate-800/70 shrink-0">
              <div className="min-w-0">
                <div className="text-sm font-bold text-slate-900 dark:text-white truncate">{panelTitle}</div>
                <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 truncate">
                  الدور: {adminRole ? ADMIN_ROLE_LABELS[adminRole] : 'مستخدم'}
                  {adminMember?.specialty ? ` · ${adminMember.specialty}` : ''}
                </div>
              </div>
              <button
                type="button"
                onClick={() => setMobileNavOpen(false)}
                aria-label="طي القائمة إلى أيقونات فقط"
                title="رجوع للأيقونات"
                className="w-9 h-9 rounded-lg bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 hover:bg-blue-50 hover:text-[#0B57D0] flex items-center justify-center shrink-0 cursor-pointer"
              >
                <ChevronLeft className="w-4 h-4" />
              </button>
            </div>

            {isAdmin && (
              <div className="px-3 pt-3 shrink-0">
                <div className="relative">
                  <Search className="w-3.5 h-3.5 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="search"
                    value={navSearch}
                    onChange={(e) => setNavSearch(e.target.value)}
                    placeholder="انتقل بسرعة إلى قسم..."
                    aria-label="بحث في أقسام لوحة الإدارة"
                    className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 pr-8 pl-3 py-2 text-xs text-slate-900 dark:text-white placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-[#0B57D0]"
                  />
                </div>
              </div>
            )}

            <div className="flex-1 min-h-0 overflow-y-auto px-3 py-3">
              {isAdmin ? (
                <nav className="flex flex-col gap-3">
                  {ADMIN_NAV_GROUPS.map((group) => {
                    const groupItems = group.ids
                      .map((id) => navItemById.get(id))
                      .filter((it): it is NonNullable<typeof it> => Boolean(it && matchesNavSearch(it.label)));
                    if (groupItems.length === 0) return null;
                    return (
                      <div key={group.title} className="space-y-1">
                        <div className="px-3 text-[11px] font-bold text-slate-400 dark:text-slate-500">
                          {group.title}
                        </div>
                        <div className="flex flex-col gap-0.5">
                          {groupItems.map(renderNavButton)}
                        </div>
                      </div>
                    );
                  })}
                </nav>
              ) : (
                <nav className="flex flex-col gap-1">
                  {navItems.map(renderNavButton)}
                  {(isTeacher || isLibrarian) && (
                    <Link
                      to="/print"
                      onClick={() => setMobileNavOpen(false)}
                      className="flex items-center gap-2 rounded-lg px-3 py-2 min-h-[38px] text-xs font-semibold text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 mt-2 pt-3 border-t border-slate-100 dark:border-slate-800 rounded-t-none"
                    >
                      <Printer className="w-4 h-4" />
                      {isLibrarian ? 'صفحة المكتبات والطباعة' : 'طلباتي للمطبعة'}
                    </Link>
                  )}
                </nav>
              )}
            </div>

            <div className="p-3 border-t border-slate-200/70 dark:border-slate-800/70 shrink-0">
              <button
                type="button"
                onClick={() => {
                  void loadAll();
                  setMobileNavOpen(false);
                }}
                className="w-full inline-flex items-center justify-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 py-2 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700 cursor-pointer"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
                تحديث البيانات
              </button>
            </div>
          </div>
        </>
      )}

      {/* Tablet & Desktop Sidebar (unchanged layout on md+ / lg+) */}
      {!isLibrarian && (
        <aside className="hidden md:block md:w-52 lg:w-64 max-w-full min-w-0 shrink-0 space-y-4">
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-3">
            <div className="px-1 pb-3 border-b border-slate-100 dark:border-slate-800 space-y-2.5">
              <div>
                <div className="text-sm font-bold text-slate-900 dark:text-white">{panelTitle}</div>
                <div className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 truncate">
                  الدور: {adminRole ? ADMIN_ROLE_LABELS[adminRole] : 'مستخدم'}
                  {adminMember?.specialty ? ` · ${adminMember.specialty}` : ''}
                </div>
              </div>
              {realIsFullAdmin && (
                <button
                  type="button"
                  onClick={() => setViewAsModalOpen(true)}
                  className="w-full inline-flex items-center justify-center gap-1.5 rounded-lg border border-blue-200 dark:border-blue-800/80 bg-blue-50/70 dark:bg-blue-950/35 hover:bg-blue-100 dark:hover:bg-blue-950/60 px-3 py-2 text-xs font-bold text-[#0B57D0] dark:text-blue-300 cursor-pointer transition-colors"
                >
                  <Eye className="w-3.5 h-3.5" />
                  <span>الدخول كـ (معاينة دور)</span>
                </button>
              )}
            </div>

            {isAdmin ? (
              <div className="flex flex-col gap-3">
                <div className="relative">
                  <Search className="w-3.5 h-3.5 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="search"
                    value={navSearch}
                    onChange={(e) => setNavSearch(e.target.value)}
                    placeholder="انتقل بسرعة إلى قسم..."
                    aria-label="بحث في أقسام لوحة الإدارة"
                    className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 pr-8 pl-3 py-1.5 text-xs text-slate-900 dark:text-white placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-[#0B57D0]"
                  />
                </div>
                <nav className="flex flex-col gap-3">
                  {ADMIN_NAV_GROUPS.map((group) => {
                    const groupItems = group.ids
                      .map((id) => navItemById.get(id))
                      .filter((it): it is NonNullable<typeof it> => Boolean(it && matchesNavSearch(it.label)));
                    if (groupItems.length === 0) return null;
                    return (
                      <div key={group.title} className="space-y-1">
                        <div className="px-3 text-[11px] font-bold text-slate-400 dark:text-slate-500">
                          {group.title}
                        </div>
                        <div className="flex flex-col gap-0.5">
                          {groupItems.map(renderNavButton)}
                        </div>
                      </div>
                    );
                  })}
                </nav>
              </div>
            ) : (
              <nav className="flex flex-col gap-1">
                {navItems.map(renderNavButton)}
                {isTeacher && (
                  <Link
                    to="/print"
                    className="flex items-center justify-between gap-2 rounded-lg px-3 py-2 text-xs font-semibold text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap shrink-0 mt-2 pt-3 border-t border-slate-100 dark:border-slate-800 rounded-t-none"
                  >
                    <span className="flex items-center gap-2">
                      <Printer className="w-4 h-4" />
                      طلباتي للمطبعة
                    </span>
                  </Link>
                )}
              </nav>
            )}
          </div>

          <button
            onClick={() => void loadAll()}
            className="w-full inline-flex items-center justify-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 py-2 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            تحديث البيانات
          </button>
        </aside>
      )}

      {/* Main Content */}
      <main className="flex-1 min-w-0 space-y-5 md:space-y-6">
        {!isLibrarian && (
          <div className="md:hidden flex items-center justify-between gap-2 pb-2.5 border-b border-slate-200/80 dark:border-slate-800">
            <div className="min-w-0 flex items-center gap-1.5 text-xs">
              <span className="font-semibold text-slate-500 dark:text-slate-400 shrink-0">{panelTitle}</span>
              <span className="text-slate-300 dark:text-slate-700">·</span>
              <span className="font-extrabold text-slate-900 dark:text-white truncate">
                {activeTabInfo?.label || 'الأقسام'}
              </span>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              {realIsFullAdmin && (
                <button
                  type="button"
                  onClick={() => setViewAsModalOpen(true)}
                  className="inline-flex items-center gap-1 rounded-md border border-blue-200 dark:border-blue-800 bg-blue-50 dark:bg-blue-950/40 px-2 py-1 text-[11px] font-bold text-[#0B57D0] dark:text-blue-300 cursor-pointer"
                >
                  <Eye className="w-3 h-3" />
                  <span>الدخول كـ</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => setMobileNavOpen(true)}
                className="text-[11px] font-bold text-[#0B57D0] dark:text-blue-400 shrink-0 cursor-pointer"
              >
                الأقسام
              </button>
            </div>
          </div>
        )}
        {isViewAsSandbox && (
          <div className="flex flex-wrap items-center gap-2 rounded-xl border border-sky-200 dark:border-sky-900/70 bg-sky-50 dark:bg-sky-950/30 px-4 py-2.5 text-xs font-semibold text-sky-900 dark:text-sky-200">
            <Eye className="w-4 h-4 shrink-0" />
            وضع محاكاة لدور جديد: جميع الشاشات مفتوحة للتجربة بدون أي حفظ على قاعدة البيانات — عند الخروج يُحذف كل شيء تلقائيًا.
          </div>
        )}
        {adminRole === 'viewer' && (
          <div className="flex flex-wrap items-center gap-2 rounded-xl border border-amber-200 dark:border-amber-900/70 bg-amber-50 dark:bg-amber-950/30 px-4 py-2.5 text-xs font-semibold text-amber-800 dark:text-amber-300">
            <Eye className="w-4 h-4 shrink-0" />
            أنت تتصفح لوحة الإدارة بوضع <span className="font-extrabold">عرض فقط (مشاهد)</span> — جميع أزرار التعديل والحذف معطّلة.
          </div>
        )}
        {isLibrarian && (
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 dark:border-slate-800 pb-4">
            <div>
              <h1 className="text-2xl font-extrabold text-slate-900 dark:text-white">{panelTitle}</h1>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                إدارة طلبات الطباعة، المنتجات والأسعار، رسائل العملاء، وبيانات مكتبة الطباعة.
              </p>
            </div>
            <Link
              to="/print"
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3.5 py-2 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800"
            >
              <Printer className="w-4 h-4" />
              معاينة صفحة مركز الطباعة
            </Link>
          </div>
        )}
        {/* Global Attention Banner for Pending Requests (Teachers & Admins) */}
        {(isTeacher || isAdmin) &&
          ((pendingEnrollmentsCount > 0 && tab !== 'my_students' && tab !== 'teacher_home') ||
            (isAdmin && pendingStaffReqCount > 0 && tab !== 'admins') ||
            (isAdmin && pendingLibraryUploads.length > 0 && tab !== 'content')) && (
            <div className="rounded-xl border border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/35 px-4 py-3 flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2.5 text-xs font-bold text-amber-950 dark:text-amber-100">
                <span className="relative flex h-2.5 w-2.5 shrink-0">
                  <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-red-400 opacity-85" />
                  <span className="relative inline-flex rounded-full h-2.5 w-2.5 bg-red-600" />
                </span>
                <span>توجد طلبات جديدة بانتظار المراجعة والاعتماد:</span>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {pendingEnrollmentsCount > 0 && tab !== 'my_students' && tab !== 'teacher_home' && (
                  <button
                    type="button"
                    onClick={() => setTab('my_students')}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-amber-600 hover:bg-amber-700 px-3 py-1.5 text-xs font-bold text-white cursor-pointer"
                  >
                    <Users className="w-3.5 h-3.5" />
                    طلبات انضمام طلاب ({pendingEnrollmentsCount})
                  </button>
                )}
                {isAdmin && pendingStaffReqCount > 0 && tab !== 'admins' && (
                  <button
                    type="button"
                    onClick={() => setTab('admins')}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-[#0B57D0] hover:bg-[#0842A0] px-3 py-1.5 text-xs font-bold text-white cursor-pointer"
                  >
                    <Shield className="w-3.5 h-3.5" />
                    طلبات انضمام فريق ({pendingStaffReqCount})
                  </button>
                )}
                {isAdmin && pendingLibraryUploads.length > 0 && tab !== 'content' && (
                  <button
                    type="button"
                    onClick={() => setTab('content')}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-violet-600 hover:bg-violet-700 px-3 py-1.5 text-xs font-bold text-white cursor-pointer"
                  >
                    <BookOpen className="w-3.5 h-3.5" />
                    ملفات بانتظار الموافقة ({pendingLibraryUploads.length})
                  </button>
                )}
              </div>
            </div>
          )}

        {tab === 'teacher_home' && isTeacher && (
          <TeacherWorkspaceHome
            displayName={adminDisplayName || adminMember?.displayName || 'المعلم'}
            adminMember={adminMember}
            exams={exams}
            libraryItems={libraryItems}
            pendingAttempts={pendingAttempts}
            openQuestionReports={openQuestionReports}
            pendingEnrollmentsCount={pendingEnrollmentsCount}
            onNavigateTab={setTab}
            loading={loading}
          />
        )}
        {tab === 'overview' && (
          <div className="space-y-6">
            <div className="flex flex-wrap items-center justify-between gap-4">
              <div>
                <h1 className="text-2xl font-extrabold text-slate-900 dark:text-white">نظرة عامة على المنصة</h1>
                <p className="text-xs text-slate-500 mt-0.5">بيانات لحظية من Cloud Firestore للصفوف من الرابع الابتدائي حتى الثالث الإعدادي.</p>
              </div>
              {isFullAdmin && libraryItems.length === 0 && exams.length === 0 && (
                <button
                  onClick={() => void handleSeedContent()}
                  disabled={seeding}
                  className="inline-flex items-center gap-2 rounded-lg bg-[#0B57D0] px-4 py-2 text-xs font-semibold text-white hover:bg-[#0842A0] cursor-pointer"
                >
                  <Database className="w-4 h-4" />
                  {seeding ? 'جاري التحميل...' : 'إضافة محتوى وامتحانات نموذجية للبداية'}
                </button>
              )}
            </div>

            {/* Quick Actions */}
            <div className="flex flex-wrap gap-2">
              <button
                onClick={() => setTab('exams')}
                className="inline-flex items-center gap-1.5 rounded-lg bg-[#0B57D0] px-3.5 py-2 text-xs font-semibold text-white hover:bg-[#0842A0] cursor-pointer"
              >
                <FileBarChart className="w-3.5 h-3.5" />
                إدارة الامتحانات
              </button>
              <button
                onClick={() => setTab('content')}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3.5 py-2 text-xs font-semibold text-slate-800 dark:text-slate-100 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
              >
                <BookOpen className="w-3.5 h-3.5" />
                المناهج والملازم
              </button>
              <button
                onClick={() => setTab('notifications')}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3.5 py-2 text-xs font-semibold text-slate-800 dark:text-slate-100 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
              >
                <Bell className="w-3.5 h-3.5" />
                إرسال إشعار
              </button>
              <button
                onClick={() => setTab('results')}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3.5 py-2 text-xs font-semibold text-slate-800 dark:text-slate-100 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
              >
                <ClipboardList className="w-3.5 h-3.5" />
                مراجعة النتائج {pendingAttempts.length > 0 ? `(${pendingAttempts.length})` : ''}
              </button>
            </div>

            {/* 5 KPI Stats */}
            <div className="grid grid-cols-2 sm:grid-cols-3 xl:grid-cols-5 gap-3 sm:gap-4">
              <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
                <div className="text-xs text-slate-500 dark:text-slate-400">إجمالي المسجلين</div>
                <div className="mt-1 text-2xl font-extrabold font-mono tabular-nums text-slate-900 dark:text-white">
                  {students.length}
                </div>
              </div>
              <div className="rounded-xl border border-emerald-200 dark:border-emerald-900/60 bg-emerald-50/40 dark:bg-emerald-950/20 p-4">
                <div className="flex items-center gap-1.5 text-xs font-semibold text-emerald-700 dark:text-emerald-400">
                  <span className="h-2 w-2 rounded-full bg-emerald-500 animate-pulse" />
                  متصلون الآن
                </div>
                <div className="mt-1 text-2xl font-extrabold font-mono tabular-nums text-emerald-800 dark:text-emerald-300">
                  {onlineStudents.length}
                </div>
              </div>
              {[
                {label: 'المحاولات', val: attempts.length},
                {label: 'معلّق للتصحيح', val: pendingAttempts.length},
                {label: 'تنبيهات مفتوحة', val: openAlerts.length},
              ].map((kpi) => (
                <div key={kpi.label} className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
                  <div className="text-xs text-slate-500 dark:text-slate-400">{kpi.label}</div>
                  <div className="mt-1 text-2xl font-extrabold font-mono tabular-nums text-slate-900 dark:text-white">{kpi.val}</div>
                </div>
              ))}
            </div>

            <AdminActionCenter
              staffRequests={staffRequests}
              exams={exams}
              attempts={attempts}
              questionReports={questionReports}
              alerts={alerts}
              supportRequests={supportRequests}
              liveSessions={liveSessionsAdmin}
              onNavigateTab={(t) => setTab(t as AdminTab)}
            />

            <AdminAnalyticsPanel
              attempts={attempts}
              exams={exams}
              libraryItems={libraryItems}
              adminMembers={adminMembers}
            />

            {/* Actionable Admin Suggestions */}
            {(() => {
              const adminSuggestions: SuggestionItem[] = [];
              if (pendingStaffReqCount > 0) {
                adminSuggestions.push({
                  id: 'staff-reqs',
                  title: `راجع ${pendingStaffReqCount} طلب انضمام معلّق`,
                  description: 'معلمون أو مكتبات بانتظار موافقة الإدارة لتفعيل حساباتهم.',
                  ctaLabel: 'مراجعة الطلبات',
                  onClick: () => setTab('admins'),
                  tone: 'amber',
                });
              }
              if (pendingAttempts.length > 0) {
                adminSuggestions.push({
                  id: 'pending-attempts',
                  title: `توجد ${pendingAttempts.length} محاولة بانتظار التصحيح`,
                  description: 'راجع إجابات الأسئلة المقالية لاعتماد درجات الطلاب.',
                  ctaLabel: 'فتح النتائج',
                  onClick: () => setTab('results'),
                  tone: 'amber',
                });
              }
              if (openAlerts.length > 0) {
                adminSuggestions.push({
                  id: 'open-alerts',
                  title: `أغلق ${openAlerts.length} تنبيه نظام مفتوح`,
                  description: 'متابعة التنبيهات وسجل التدقيق تحافظ على استقرار المنصة.',
                  ctaLabel: 'عرض التنبيهات',
                  onClick: () => setTab('alerts'),
                  tone: 'amber',
                });
              }
              const supportTotal = (isAdmin ? pendingSupport.length : 0) + openQuestionReports.length;
              if (supportTotal > 0) {
                adminSuggestions.push({
                  id: 'support-total',
                  title: `تعامل مع ${supportTotal} طلب دعم أو بلاغ`,
                  description: 'ملاحظات الطلاب وبلاغات أخطاء الأسئلة بانتظار المراجعة.',
                  ctaLabel: 'فتح الدعم والبلاغات',
                  onClick: () => setTab('support'),
                  tone: 'primary',
                });
              }
              const activeSessionsCount = liveSessionsAdmin.filter((s) => s.status !== 'ended').length;
              if (activeSessionsCount > 0) {
                adminSuggestions.push({
                  id: 'active-live',
                  title: `${activeSessionsCount} حصة مباشرة جارية أو مجدولة`,
                  description: 'يمكنك متابعة الحصص أو إنهاء وحذف أي حصة عالقة مباشرة.',
                  ctaLabel: 'إدارة الحصص',
                  onClick: () => setTab('live'),
                  tone: 'primary',
                });
              }
              const pendingPrintCount = printOrdersAdmin.filter((o) => o.status === 'pending').length;
              if (pendingPrintCount > 0) {
                adminSuggestions.push({
                  id: 'pending-print',
                  title: `${pendingPrintCount} طلب طباعة قيد الانتظار`,
                  description: 'تابع تنفيذ طلبات الطباعة وتواصل مع المكتبات أو الطلاب.',
                  ctaLabel: 'فتح المطبعة',
                  onClick: () => setTab('print'),
                  tone: 'primary',
                });
              }
              if (adminSuggestions.length === 0) {
                adminSuggestions.push(
                  {
                    id: 'notify-students',
                    title: 'أرسل إشعارًا تحفيزيًا للطلاب',
                    description: 'تذكير الطلاب بموعد المراجعة أو امتحان جديد يرفع التفاعل.',
                    ctaLabel: 'إرسال إشعار',
                    onClick: () => setTab('notifications'),
                    tone: 'emerald',
                  },
                  {
                    id: 'review-staff',
                    title: 'راجع نشاط المعلمين والمكتبات',
                    description: 'تأكد من تحديث بيانات المكتبات واستمرار إضافة الملازم.',
                    ctaLabel: 'المعلمون والمكتبات',
                    onClick: () => setTab('teachers_libraries'),
                    tone: 'primary',
                  },
                );
              }
              return (
                <SuggestionsPanel
                  title="اقتراحات الإدارة اليوم"
                  subtitle="أهم الإجراءات المقترحة بناءً على الحالة الفعلية للمنصة الآن."
                  items={adminSuggestions.slice(0, 3)}
                />
              );
            })()}

            {/* Teachers & Libraries Overview Card */}
            {(() => {
              const teacherMembers = adminMembers.filter((m) => m.role === 'teacher');
              const librarianMembers = adminMembers.filter((m) => m.role === 'librarian');
              const profileMap = new Map(libraryProfilesAdmin.map((p) => [p.libraryUid, p]));
              const libUids = Array.from(
                new Set([
                  ...librarianMembers.map((m) => m.uid),
                  ...libraryProfilesAdmin.map((p) => p.libraryUid),
                ]),
              );
              const pendingOrdersCount = printOrdersAdmin.filter((o) => o.status === 'pending').length;

              return (
                <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="flex items-center gap-2">
                      <GraduationCap className="w-5 h-5 text-[#0B57D0]" />
                      <div>
                        <h2 className="text-base font-bold text-slate-900 dark:text-white">المعلمون والمكتبات</h2>
                        <p className="text-xs text-slate-500 dark:text-slate-400">
                          ملخص سريع لنشاط المعلمين والمكتبات مع إمكانية التعديل والحذف من الإدارة الكاملة.
                        </p>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => setTab('teachers_libraries')}
                      className="rounded-lg bg-[#0B57D0] px-3.5 py-2 text-xs font-bold text-white hover:bg-[#0842A0] cursor-pointer"
                    >
                      متابعة النشاط الكامل
                    </button>
                  </div>

                  <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                    {/* Teachers Mini Summary */}
                    <div className="rounded-xl border border-slate-200/80 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/50 p-4 space-y-3">
                      <div className="flex items-center justify-between">
                        <div className="text-sm font-extrabold text-slate-900 dark:text-white flex items-center gap-1.5">
                          <GraduationCap className="w-4 h-4 text-[#0B57D0]" />
                          المعلمون ({teacherMembers.length})
                        </div>
                        <span className="text-[11px] text-slate-500 tabular-nums">
                          {libraryItems.length} ملف · {exams.length} امتحان · {liveSessionsAdmin.length} حصة
                        </span>
                      </div>
                      {teacherMembers.length === 0 ? (
                        <p className="text-xs text-slate-500">لا يوجد معلمون مسجّلون حاليًا.</p>
                      ) : (
                        <div className="space-y-2">
                          {teacherMembers.slice(0, 4).map((m) => {
                            const filesCount = libraryItems.filter(
                              (i) => i.teacherUid === m.uid || i.createdBy === m.uid,
                            ).length;
                            const examsCount = exams.filter(
                              (ex) => ex.teacherUid === m.uid || ex.createdBy === m.uid,
                            ).length;
                            return (
                              <div
                                key={m.uid}
                                className="flex items-center justify-between gap-2 rounded-lg bg-white dark:bg-slate-900 border border-slate-200/70 dark:border-slate-800 px-3 py-2 text-xs"
                              >
                                <div className="flex items-center gap-2 min-w-0">
                                  <UserAvatar name={m.displayName} photoURL={m.photoURL} size="xs" />
                                  <div className="min-w-0">
                                    <div className="font-bold text-slate-900 dark:text-white truncate">{m.displayName}</div>
                                    <div className="text-[11px] text-slate-500 truncate">{m.specialty || 'معلم'}</div>
                                  </div>
                                </div>
                                <div className="flex items-center gap-2 shrink-0">
                                  <span className="text-[11px] text-slate-500 tabular-nums">
                                    {filesCount} ملف · {examsCount} امتحان
                                  </span>
                                  {isFullAdmin && m.uid !== user.uid && (
                                    <AdminMessageButton
                                      target={{
                                        uid: m.uid,
                                        name: m.displayName || m.email,
                                        email: m.email,
                                        photoURL: m.photoURL,
                                        roleLabel: 'معلم',
                                      }}
                                    />
                                  )}
                                  <span
                                    className={`h-2 w-2 rounded-full ${
                                      m.isActive !== false ? 'bg-emerald-500' : 'bg-red-500'
                                    }`}
                                    title={m.isActive !== false ? 'مفعّل' : 'مجمّد'}
                                  />
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </div>

                    {/* Libraries Mini Summary */}
                    <div className="rounded-xl border border-slate-200/80 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/50 p-4 space-y-3">
                      <div className="flex items-center justify-between">
                        <div className="text-sm font-extrabold text-slate-900 dark:text-white flex items-center gap-1.5">
                          <Store className="w-4 h-4 text-indigo-600" />
                          المكتبات ({libUids.length})
                        </div>
                        <span className="text-[11px] text-slate-500 tabular-nums">
                          {libraryProductsAdmin.length} منتج · {printOrdersAdmin.length} طلب ({pendingOrdersCount} معلّق)
                        </span>
                      </div>
                      {libUids.length === 0 ? (
                        <p className="text-xs text-slate-500">لا توجد مكتبات مسجّلة حاليًا.</p>
                      ) : (
                        <div className="space-y-2">
                          {libUids.slice(0, 4).map((uid) => {
                            const prof = profileMap.get(uid);
                            const libMember = librarianMembers.find((m) => m.uid === uid);
                            const libName = prof?.libraryName || libMember?.specialty || libMember?.displayName || 'مكتبة';
                            const ordersCount = printOrdersAdmin.filter(
                              (o) => (o.libraryUid ? o.libraryUid === uid : uid === 'main' || libUids.length <= 1),
                            ).length;
                            const enabled = prof ? prof.printEnabled : true;
                            return (
                              <div
                                key={uid}
                                className="flex items-center justify-between gap-2 rounded-lg bg-white dark:bg-slate-900 border border-slate-200/70 dark:border-slate-800 px-3 py-2 text-xs"
                              >
                                <div className="flex items-center gap-2 min-w-0">
                                  <div className="w-6 h-6 rounded-md bg-indigo-50 dark:bg-indigo-950/50 flex items-center justify-center text-indigo-600 dark:text-indigo-400 shrink-0">
                                    <Store className="w-3.5 h-3.5" />
                                  </div>
                                  <div className="min-w-0">
                                    <div className="font-bold text-slate-900 dark:text-white truncate">{libName}</div>
                                    <div className="text-[11px] text-slate-500 truncate" dir="ltr">
                                      {prof?.phone || libMember?.email || '—'}
                                    </div>
                                  </div>
                                </div>
                                <div className="flex items-center gap-2 shrink-0">
                                  <span className="text-[11px] text-slate-500 tabular-nums">{ordersCount} طلب</span>
                                  {isFullAdmin && libMember && libMember.uid !== user.uid && (
                                    <AdminMessageButton
                                      target={{
                                        uid: libMember.uid,
                                        name: libName,
                                        email: libMember.email,
                                        photoURL: libMember.photoURL,
                                        roleLabel: 'مكتبة',
                                      }}
                                    />
                                  )}
                                  <span
                                    className={`h-2 w-2 rounded-full ${enabled ? 'bg-emerald-500' : 'bg-amber-500'}`}
                                    title={enabled ? 'متاح للطباعة' : 'متوقف مؤقتًا'}
                                  />
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              );
            })()}

            {/* PWA Install Analytics Card */}
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-2">
                  <Smartphone className="w-5 h-5 text-[#0B57D0]" />
                  <div>
                    <h2 className="text-base font-bold text-slate-900 dark:text-white">حالة تثبيت التطبيق (PWA)</h2>
                    <p className="text-xs text-slate-500 dark:text-slate-400">
                      إحصائية الأجهزة المسجّلة ({pwaStats.total} جهاز)
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setShowPwaTable((prev) => !prev)}
                  className="rounded-lg border border-slate-200 dark:border-slate-700 px-3 py-1.5 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
                >
                  {showPwaTable ? 'إخفاء تفاصيل الأجهزة' : 'عرض تفاصيل الأجهزة'}
                </button>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <button
                  type="button"
                  onClick={() => {
                    setPwaFilter('installed');
                    setShowPwaTable(true);
                  }}
                  className="rounded-xl border border-emerald-200 dark:border-emerald-900/60 bg-emerald-50/50 dark:bg-emerald-950/20 p-4 text-right hover:bg-emerald-50 dark:hover:bg-emerald-950/40 transition-colors cursor-pointer"
                >
                  <div className="text-xs font-semibold text-emerald-700 dark:text-emerald-400">مثبّت الآن</div>
                  <div className="mt-1 text-2xl font-extrabold font-mono tabular-nums text-emerald-800 dark:text-emerald-300">
                    {pwaStats.installed}
                  </div>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setPwaFilter('uninstalled');
                    setShowPwaTable(true);
                  }}
                  className="rounded-xl border border-amber-200 dark:border-amber-900/60 bg-amber-50/50 dark:bg-amber-950/20 p-4 text-right hover:bg-amber-50 dark:hover:bg-amber-950/40 transition-colors cursor-pointer"
                >
                  <div className="text-xs font-semibold text-amber-700 dark:text-amber-400">ثبّته وحذفه</div>
                  <div className="mt-1 text-2xl font-extrabold font-mono tabular-nums text-amber-800 dark:text-amber-300">
                    {pwaStats.uninstalled}
                  </div>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setPwaFilter('not_installed');
                    setShowPwaTable(true);
                  }}
                  className="rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/80 dark:bg-slate-800/40 p-4 text-right hover:bg-slate-100 dark:hover:bg-slate-800/70 transition-colors cursor-pointer"
                >
                  <div className="text-xs font-semibold text-slate-600 dark:text-slate-300">لم يثبّته بعد</div>
                  <div className="mt-1 text-2xl font-extrabold font-mono tabular-nums text-slate-900 dark:text-white">
                    {pwaStats.notInstalled}
                  </div>
                </button>
              </div>

              {showPwaTable && (
                <div className="space-y-3 pt-2 border-t border-slate-100 dark:border-slate-800">
                  <div className="flex flex-wrap gap-1.5">
                    {(
                      [
                        {id: 'all', label: `الكل (${pwaStats.total})`},
                        {id: 'installed', label: `مثبّت (${pwaStats.installed})`},
                        {id: 'uninstalled', label: `ثبّته وحذفه (${pwaStats.uninstalled})`},
                        {id: 'not_installed', label: `لم يثبّته (${pwaStats.notInstalled})`},
                      ] as const
                    ).map((f) => (
                      <button
                        key={f.id}
                        type="button"
                        onClick={() => setPwaFilter(f.id)}
                        className={`rounded-lg px-2.5 py-1 text-xs font-semibold cursor-pointer ${
                          pwaFilter === f.id
                            ? 'bg-[#0B57D0] text-white'
                            : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700'
                        }`}
                      >
                        {f.label}
                      </button>
                    ))}
                  </div>

                  {filteredPwaDevices.length === 0 ? (
                    <p className="text-xs text-slate-500 py-4 text-center">لا توجد أجهزة في هذا التصنيف حاليًا.</p>
                  ) : (
                    <div className="overflow-x-auto">
                      <table className="w-full text-right text-xs">
                        <thead>
                          <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500">
                            <th className="py-2 px-3 font-semibold">المستخدم</th>
                            <th className="py-2 px-3 font-semibold">المنصة</th>
                            <th className="py-2 px-3 font-semibold">الحالة</th>
                            <th className="py-2 px-3 font-semibold">الزيارات</th>
                            <th className="py-2 px-3 font-semibold">آخر ظهور</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                          {filteredPwaDevices.slice(0, 100).map((d) => {
                            const statusLabel =
                              d.status === 'installed'
                                ? 'مثبّت الآن'
                                : d.status === 'uninstalled'
                                  ? 'ثبّته وحذفه'
                                  : 'لم يثبّته';
                            const statusCls =
                              d.status === 'installed'
                                ? 'text-emerald-700 bg-emerald-50 dark:text-emerald-300 dark:bg-emerald-950/50'
                                : d.status === 'uninstalled'
                                  ? 'text-amber-700 bg-amber-50 dark:text-amber-300 dark:bg-amber-950/50'
                                  : 'text-slate-600 bg-slate-100 dark:text-slate-300 dark:bg-slate-800';
                            const platLabel =
                              d.platform === 'android'
                                ? 'أندرويد'
                                : d.platform === 'ios'
                                  ? 'آيفون / iOS'
                                  : d.platform === 'desktop'
                                    ? 'كمبيوتر'
                                    : 'أخرى';
                            return (
                              <tr key={d.deviceId} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                                <td className="py-2 px-3 font-semibold text-slate-900 dark:text-white whitespace-nowrap">
                                    <span className="inline-flex items-center gap-2">
                                      <UserAvatar name={d.displayName} photoURL={presenceMap[d.uid]?.photoURL} size="xs" />
                                      <span>{d.displayName}</span>
                                      {d.gradeId ? (
                                        <span className="text-[10px] font-normal text-slate-500">({getGradeShort(d.gradeId)})</span>
                                      ) : null}
                                      {isFullAdmin && d.uid !== user.uid && (
                                        <AdminMessageButton
                                          target={{
                                            uid: d.uid,
                                            name: d.displayName,
                                            photoURL: presenceMap[d.uid]?.photoURL,
                                            gradeId: d.gradeId,
                                            roleLabel: ADMIN_ROLE_LABELS[d.role as AdminRole] || (d.role === 'student' ? 'طالب' : undefined),
                                          }}
                                        />
                                      )}
                                    </span>
                                </td>
                                <td className="py-2 px-3 text-slate-600 dark:text-slate-300 whitespace-nowrap">{platLabel}</td>
                                <td className="py-2 px-3 whitespace-nowrap">
                                  <span className={`inline-block rounded px-2 py-0.5 font-semibold ${statusCls}`}>
                                    {statusLabel}
                                  </span>
                                </td>
                                <td className="py-2 px-3 font-mono tabular-nums">{d.visitCount}</td>
                                <td className="py-2 px-3 text-slate-500 whitespace-nowrap">
                                  {formatLastSeenArabic(d.lastSeenAt, nowTick)}
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* Grade Distribution Chart */}
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-3">
              <div className="flex items-center justify-between">
                <h2 className="text-base font-bold text-slate-900 dark:text-white">توزيع الطلاب والامتحانات والمحاولات حسب الصف</h2>
              </div>
              <div className="h-64 w-full" dir="ltr">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={gradeChartData} margin={{top: 8, right: 12, left: 0, bottom: 4}}>
                    <CartesianGrid strokeDasharray="3 3" strokeOpacity={0.25} />
                    <XAxis dataKey="name" tick={{fontSize: 12}} />
                    <YAxis allowDecimals={false} tick={{fontSize: 12}} />
                    <Tooltip />
                    <Legend />
                    <Bar dataKey="طلاب" fill="#0B57D0" radius={[4, 4, 0, 0]} />
                    <Bar dataKey="امتحانات" fill="#10B981" radius={[4, 4, 0, 0]} />
                    <Bar dataKey="محاولات" fill="#F59E0B" radius={[4, 4, 0, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </div>

            {/* Recent Attempts & Online Students */}
            <div className="grid grid-cols-1 xl:grid-cols-2 gap-6">
              <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-3">
                <h2 className="text-base font-bold text-slate-900 dark:text-white flex items-center gap-2">
                  <Activity className="w-4 h-4 text-emerald-600" />
                  الطلاب المتصلون الآن ({onlineStudents.length})
                </h2>
                {onlineStudents.length === 0 ? (
                  <p className="text-xs text-slate-500">لا يوجد طلاب متصلون في هذه اللحظة.</p>
                ) : (
                  <div className="divide-y divide-slate-100 dark:divide-slate-800">
                    {onlineStudents.slice(0, 8).map((s) => (
                      <div key={s.uid} className="py-2.5 flex items-center justify-between gap-2 text-xs">
                        <span className="flex items-center gap-2 font-semibold text-slate-900 dark:text-white min-w-0">
                          <span className="relative shrink-0">
                            <UserAvatar name={s.displayName} photoURL={s.photoURL || presenceMap[s.uid]?.photoURL} size="sm" />
                            <span className="absolute -bottom-0.5 -left-0.5 h-2.5 w-2.5 rounded-full border-2 border-white dark:border-slate-900 bg-emerald-500" />
                          </span>
                          <span className="truncate">{s.displayName}</span>
                        </span>
                        <span className="flex items-center gap-2 shrink-0">
                          <span className="text-slate-500">{getGradeName(s.gradeId)}</span>
                          {isFullAdmin && (
                            <AdminMessageButton
                              target={{
                                uid: s.uid,
                                name: s.displayName,
                                email: s.email,
                                photoURL: s.photoURL || presenceMap[s.uid]?.photoURL,
                                gradeId: s.gradeId,
                                roleLabel: 'طالب',
                              }}
                            />
                          )}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-3">
                <h2 className="text-base font-bold text-slate-900 dark:text-white">أحدث النتائج</h2>
                {attempts.length === 0 ? (
                  <p className="text-xs text-slate-500">لا توجد محاولات مسجّلة حتى الآن.</p>
                ) : (
                  <div className="divide-y divide-slate-100 dark:divide-slate-800">
                    {attempts.slice(0, 6).map((a) => (
                      <div key={a.id} className="py-2.5 flex items-center justify-between gap-2 text-xs">
                        <div className="min-w-0">
                          <div className="font-semibold text-slate-900 dark:text-white truncate">{a.studentName}</div>
                          <div className="text-slate-500 truncate">{a.examTitle}</div>
                        </div>
                        <div className="flex items-center gap-2 shrink-0">
                          {isFullAdmin && (
                            <AdminMessageButton
                              target={{
                                uid: a.uid,
                                name: a.studentName,
                                gradeId: a.gradeId,
                                photoURL: presenceMap[a.uid]?.photoURL,
                                roleLabel: 'طالب',
                              }}
                            />
                          )}
                          <span className="font-mono tabular-nums font-bold text-[#0B57D0]">{Math.round(a.percentage)}%</span>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </div>
        )}

        {tab === 'students' && (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto sm:flex-1 min-w-0">
                <div className="relative flex-1 min-w-[160px]">
                  <Search className="w-4 h-4 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="search"
                    value={studentSearch}
                    onChange={(e) => setStudentSearch(e.target.value)}
                    placeholder="بحث بالاسم أو البريد أو التليفون أو المدرسة..."
                    className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 pr-9 pl-3 py-2 text-sm text-slate-900 dark:text-white"
                  />
                </div>
                <select
                  value={studentGradeFilter}
                  onChange={(e) => setStudentGradeFilter(e.target.value === 'all' ? 'all' : Number(e.target.value))}
                  className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs font-semibold"
                >
                  <option value="all">كل الصفوف</option>
                  {GRADES.map((g) => (
                    <option key={g.id} value={g.id}>{g.name}</option>
                  ))}
                </select>
              </div>
              <button
                type="button"
                onClick={exportStudentsCsv}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3.5 py-2 text-xs font-semibold hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
              >
                <Download className="w-4 h-4" />
                تصدير الطلاب CSV
              </button>
            </div>

            {/* Mobile Student Cards — Edit, Message, Notify & Delete immediately visible */}
            <div className="md:hidden space-y-3">
              {filteredStudents.length === 0 ? (
                <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 py-8 text-center text-sm text-slate-500">
                  لا يوجد طلاب مطابقون للبحث.
                </div>
              ) : (
                filteredStudents.map((s) => {
                  const stuAttCount = attempts.filter((a) => a.uid === s.uid).length;
                  const confirming = confirmDeleteStudentId === s.uid;
                  const p = presenceMap[s.uid];
                  const online = isUserOnlineNow(p?.isOnline, p?.lastSeenAt, nowTick);
                  const last = p?.lastSeenAt || s.lastSeenAt;
                  return (
                    <div
                      key={s.uid}
                      className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-3"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex items-center gap-2.5 min-w-0">
                          <UserAvatar name={s.displayName} photoURL={s.photoURL || p?.photoURL} size="sm" />
                          <div className="min-w-0">
                            <div className="font-bold text-slate-900 dark:text-white truncate">{s.displayName}</div>
                            <div className="text-[11px] text-slate-500 truncate">{s.email}</div>
                          </div>
                        </div>
                        {online ? (
                          <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-emerald-700 dark:text-emerald-400 shrink-0">
                            <span className="h-2 w-2 rounded-full bg-emerald-500 animate-pulse" />
                            متصل
                          </span>
                        ) : (
                          <span className="text-[11px] text-slate-400 shrink-0">
                            {last ? formatLastSeenArabic(last, nowTick) : '—'}
                          </span>
                        )}
                      </div>

                      <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-slate-600 dark:text-slate-300">
                        <span>{getGradeName(s.gradeId)}</span>
                        {s.phone && <span className="font-mono" dir="ltr">{s.phone}</span>}
                        {s.school && <span>{s.school}</span>}
                        <span className="tabular-nums">{stuAttCount} محاولة</span>
                      </div>

                      {isFullAdmin && (
                        <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
                          <button
                            type="button"
                            onClick={() => openEditStudent(s)}
                            className="inline-flex items-center gap-1 rounded-lg border border-slate-200 dark:border-slate-700 px-2.5 py-1.5 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
                          >
                            <Pencil className="w-3.5 h-3.5" />
                            تعديل
                          </button>
                          <AdminMessageButton
                            target={{
                              uid: s.uid,
                              name: s.displayName,
                              email: s.email,
                              photoURL: s.photoURL || p?.photoURL,
                              gradeId: s.gradeId,
                              roleLabel: 'طالب',
                            }}
                            label="مراسلة"
                            className="inline-flex items-center gap-1 rounded-lg border border-emerald-200 dark:border-emerald-900/60 px-2.5 py-1.5 text-xs font-semibold text-emerald-700 dark:text-emerald-400 hover:bg-emerald-50 dark:hover:bg-emerald-950/30 cursor-pointer"
                          />
                          <button
                            type="button"
                            onClick={() => {
                              setNotifTargetMode('student');
                              setNotifStudentUid(s.uid);
                              setTab('notifications');
                            }}
                            className="inline-flex items-center gap-1 rounded-lg border border-blue-200 dark:border-blue-900/60 px-2.5 py-1.5 text-xs font-semibold text-[#0B57D0] dark:text-blue-400 hover:bg-blue-50 dark:hover:bg-blue-950/30 cursor-pointer"
                          >
                            <Bell className="w-3.5 h-3.5" />
                            إشعار
                          </button>
                          {confirming ? (
                            <span className="inline-flex items-center gap-1 mr-auto">
                              <button
                                type="button"
                                onClick={() => void handleDeleteStudent(s)}
                                className="rounded-lg bg-red-600 px-2.5 py-1.5 text-xs font-bold text-white cursor-pointer"
                              >
                                تأكيد الحذف
                              </button>
                              <button
                                type="button"
                                onClick={() => setConfirmDeleteStudentId(null)}
                                className="rounded-lg border border-slate-300 dark:border-slate-700 px-2 py-1.5 text-xs cursor-pointer"
                              >
                                إلغاء
                              </button>
                            </span>
                          ) : (
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteStudentId(s.uid)}
                              className="inline-flex items-center gap-1 rounded-lg border border-red-200 dark:border-red-900/60 px-2.5 py-1.5 text-xs font-semibold text-red-700 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/30 cursor-pointer mr-auto"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                              حذف
                            </button>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })
              )}
            </div>

            {/* Desktop Student Table */}
            <div className="hidden md:block rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-x-auto">
              <table className="w-full text-sm text-right">
                <thead>
                  <tr className="border-b border-slate-200 dark:border-slate-800 text-xs text-slate-500">
                    <th className="py-3 px-4">الاسم</th>
                    <th className="py-3 px-4">الصف</th>
                    <th className="py-3 px-4">التليفون</th>
                    <th className="py-3 px-4">المدرسة</th>
                    <th className="py-3 px-4">المحاولات</th>
                    <th className="py-3 px-4">آخر ظهور</th>
                    {isFullAdmin && <th className="py-3 px-4">إجراءات</th>}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {filteredStudents.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="py-8 text-center text-sm text-slate-500">
                        لا يوجد طلاب مطابقون للبحث.
                      </td>
                    </tr>
                  ) : (
                    filteredStudents.map((s) => {
                      const stuAttCount = attempts.filter((a) => a.uid === s.uid).length;
                      const confirming = confirmDeleteStudentId === s.uid;
                      return (
                        <tr key={s.uid} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                          <td className="py-3 px-4">
                            <div className="flex items-center gap-2.5">
                              <UserAvatar name={s.displayName} photoURL={s.photoURL || presenceMap[s.uid]?.photoURL} size="sm" />
                              <div className="min-w-0">
                                <div className="font-semibold text-slate-900 dark:text-white truncate">{s.displayName}</div>
                                <div className="text-xs text-slate-500 truncate">{s.email}</div>
                              </div>
                            </div>
                          </td>
                          <td className="py-3 px-4 text-xs whitespace-nowrap">{getGradeName(s.gradeId)}</td>
                          <td className="py-3 px-4 text-xs font-mono whitespace-nowrap">{s.phone || '—'}</td>
                          <td className="py-3 px-4 text-xs">{s.school || '—'}</td>
                          <td className="py-3 px-4 text-xs font-mono tabular-nums">{stuAttCount}</td>
                          <td className="py-3 px-4 text-xs whitespace-nowrap">
                            {(() => {
                              const p = presenceMap[s.uid];
                              const online = isUserOnlineNow(p?.isOnline, p?.lastSeenAt, nowTick);
                              if (online) {
                                return (
                                  <span className="inline-flex items-center gap-1.5 font-semibold text-emerald-700 dark:text-emerald-400">
                                    <span className="h-2 w-2 rounded-full bg-emerald-500 animate-pulse" />
                                    متصل الآن
                                  </span>
                                );
                              }
                              const last = p?.lastSeenAt || s.lastSeenAt;
                              return (
                                <span className="text-slate-500 tabular-nums">
                                  {last ? formatLastSeenArabic(last, nowTick) : formatArabicDate(s.lastSeenAt)}
                                </span>
                              );
                            })()}
                          </td>
                          {isFullAdmin && (
                            <td className="py-3 px-4 text-left whitespace-nowrap">
                              <div className="inline-flex items-center gap-1.5">
                                <AdminMessageButton
                                  target={{
                                    uid: s.uid,
                                    name: s.displayName,
                                    email: s.email,
                                    photoURL: s.photoURL || presenceMap[s.uid]?.photoURL,
                                    gradeId: s.gradeId,
                                    roleLabel: 'طالب',
                                  }}
                                />
                                <button
                                  type="button"
                                  onClick={() => openEditStudent(s)}
                                  className="inline-flex items-center gap-1 rounded-md border border-slate-200 dark:border-slate-700 px-2 py-1 text-[11px] font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                                  title="تعديل بيانات الطالب"
                                  aria-label="تعديل بيانات الطالب"
                                >
                                  <Pencil className="w-3 h-3" />
                                  تعديل
                                </button>
                                <button
                                  type="button"
                                  onClick={() => {
                                    setNotifTargetMode('student');
                                    setNotifStudentUid(s.uid);
                                    setTab('notifications');
                                  }}
                                  className="p-1.5 text-[#0B57D0] dark:text-blue-400 hover:bg-blue-50 dark:hover:bg-blue-950/30 rounded cursor-pointer"
                                  title="إرسال إشعار للطالب"
                                  aria-label="إرسال إشعار للطالب"
                                >
                                  <Bell className="w-3.5 h-3.5" />
                                </button>
                                {confirming ? (
                                  <span className="inline-flex items-center gap-1">
                                    <button
                                      type="button"
                                      onClick={() => void handleDeleteStudent(s)}
                                      className="rounded bg-red-600 px-2 py-1 text-[11px] font-semibold text-white cursor-pointer"
                                    >
                                      تأكيد
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => setConfirmDeleteStudentId(null)}
                                      className="rounded border border-slate-300 dark:border-slate-700 px-1.5 py-1 text-[11px] cursor-pointer"
                                    >
                                      إلغاء
                                    </button>
                                  </span>
                                ) : (
                                  <button
                                    type="button"
                                    onClick={() => setConfirmDeleteStudentId(s.uid)}
                                    className="inline-flex items-center gap-1 rounded-md border border-red-200 dark:border-red-900/60 px-2 py-1 text-[11px] font-semibold text-red-600 hover:bg-red-50 dark:hover:bg-red-950/30 cursor-pointer"
                                    title="حذف الطالب"
                                    aria-label="حذف الطالب"
                                  >
                                    <Trash2 className="w-3 h-3" />
                                    حذف
                                  </button>
                                )}
                              </div>
                            </td>
                          )}
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {tab === 'results' && (
          <Suspense fallback={<AdminTabFallback />}>
            <AdminResultsTab
              attempts={attempts}
              isFullAdmin={isFullAdmin || isTeacher}
              showAdminChat={isFullAdmin}
              adminUid={user.uid}
              onRefresh={loadAll}
              onAudit={recordAudit}
              showToast={showToast}
            />
          </Suspense>
        )}

        {tab === 'exams' && (
          <Suspense fallback={<AdminTabFallback />}>
            <AdminExamsTab
              exams={exams}
              attempts={attempts}
              isFullAdmin={isFullAdmin}
              isTeacher={isTeacher}
              teacherName={adminDisplayName || user.displayName || ''}
              allowedSubjects={adminMember?.allowedSubjects}
              allowedGrades={adminMember?.allowedGrades}
              teachers={isAdmin ? teacherOptions : []}
              adminUid={user.uid}
              onRefresh={loadAll}
              onAudit={recordAudit}
              showToast={showToast}
            />
          </Suspense>
        )}

        {tab === 'question_bank' && (isAdmin || isTeacher) && (
          <Suspense fallback={<AdminTabFallback />}>
            <AdminQuestionBankTab
              exams={exams}
              subjects={activeSubjectNames}
              isFullAdmin={isFullAdmin}
              isTeacher={isTeacher}
              actorUid={user.uid}
              actorName={adminDisplayName || user.displayName || ''}
              allowedSubjects={adminMember?.allowedSubjects}
              allowedGrades={adminMember?.allowedGrades}
              onAudit={recordAudit}
              showToast={showToast}
            />
          </Suspense>
        )}

        {tab === 'live' && (
          <Suspense fallback={<AdminTabFallback />}>
            <AdminLiveTab
              userUid={user.uid}
              adminDisplayName={adminDisplayName || user.displayName || 'إدارة المنصة'}
              isFullAdmin={isFullAdmin}
              isTeacher={isTeacher && adminMember?.canLive !== false}
              allowedSubjects={adminMember?.allowedSubjects}
              allowedGrades={adminMember?.allowedGrades}
              subjects={activeSubjectNames}
              students={isAdmin ? students : []}
              adminMembers={isAdmin ? adminMembers : []}
              showToast={showToast}
              recordAudit={recordAudit}
            />
          </Suspense>
        )}

        {tab === 'monitor' && (
          <Suspense fallback={<AdminTabFallback />}>
            <AdminMonitorTab
              exams={exams}
              students={students}
              isFullAdmin={isFullAdmin}
              isTeacher={isTeacher}
              userUid={user.uid}
              onAudit={recordAudit}
              onRefresh={loadAll}
              showToast={showToast}
            />
          </Suspense>
        )}

        {tab === 'print' && (
          <Suspense fallback={<AdminTabFallback />}>
            <AdminPrintTab
              canEdit={isViewAsSandbox ? false : isFullAdmin || isLibrarian}
              actorUid={user.uid}
              actorName={adminDisplayName || user.displayName || 'المكتبة'}
              onAudit={recordAudit}
              showToast={showToast}
            />
          </Suspense>
        )}

        {tab === 'content' && (
          <Suspense fallback={<AdminTabFallback />}>
            <AdminContentTab
              items={libraryItems}
              pendingUploads={pendingLibraryUploads}
              isFullAdmin={isFullAdmin}
              isTeacher={isTeacher}
              teacherName={adminDisplayName || user.displayName || ''}
              allowedSubjects={adminMember?.allowedSubjects}
              allowedGrades={adminMember?.allowedGrades}
              teachers={isAdmin ? teacherOptions : []}
              adminUid={user.uid}
              onRefresh={loadAll}
              onAudit={recordAudit}
              showToast={showToast}
            />
          </Suspense>
        )}

        {tab === 'subjects' && (
          <Suspense fallback={<AdminTabFallback />}>
            <AdminSubjectsTab
              libraryItems={libraryItems}
              exams={exams}
            isFullAdmin={isFullAdmin}
            adminUid={user.uid}
            onAudit={recordAudit}
            showToast={showToast}
          />
          </Suspense>
        )}

        {tab === 'notifications' && (
          <div className="space-y-6">
            <div>
              <h2 className="text-xl font-bold text-slate-900 dark:text-white">إرسال إشعارات وتنويهات للطلاب</h2>
              <p className="text-xs text-slate-500">أرسل إشعارًا فوريًا لجميع الطلاب، أو لصف دراسي معين، أو لطالب محدد.</p>
            </div>

            <PushNotificationsPanel />

            {isFullAdmin && (
              <form
                onSubmit={(e) => void handleSendNotification(e)}
                className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-4"
              >
                {/* Reusable notification templates strip */}
                <div className="space-y-2 pb-3 border-b border-slate-100 dark:border-slate-800">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5 text-xs font-bold text-slate-700 dark:text-slate-200">
                      <Bookmark className="w-3.5 h-3.5 text-[#0B57D0] dark:text-blue-400" />
                      قوالب جاهزة للإرسال السريع
                    </span>
                    <button
                      type="button"
                      onClick={() => setShowSaveTemplate((v) => !v)}
                      className="inline-flex items-center gap-1 rounded-lg border border-dashed border-slate-300 dark:border-slate-600 px-2.5 py-1 text-[11px] font-semibold text-slate-600 dark:text-slate-300 hover:border-[#0B57D0] hover:text-[#0B57D0] cursor-pointer"
                    >
                      <Plus className="w-3 h-3" />
                      حفظ النص الحالي كقالب
                    </button>
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {STARTER_NOTIF_TEMPLATES.map((tpl) => (
                      <button
                        key={tpl.id}
                        type="button"
                        onClick={() => {
                          setNotifTitle(tpl.title);
                          setNotifBody(tpl.body);
                          setNotifLink(tpl.link);
                        }}
                        className="rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1 text-[11px] font-semibold text-slate-700 hover:border-blue-300 hover:bg-blue-50 hover:text-[#0B57D0] dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 cursor-pointer"
                      >
                        {tpl.label}
                      </button>
                    ))}
                    {notifTemplates.map((tpl) => (
                      <span
                        key={tpl.id}
                        className="inline-flex items-center rounded-lg border border-emerald-200 bg-emerald-50 dark:border-emerald-800 dark:bg-emerald-950/40 overflow-hidden"
                      >
                        <button
                          type="button"
                          onClick={() => {
                            setNotifTitle(tpl.title);
                            setNotifBody(tpl.body);
                            setNotifLink(tpl.link || '/notifications');
                          }}
                          className="px-2.5 py-1 text-[11px] font-semibold text-emerald-800 dark:text-emerald-300 hover:bg-emerald-100 dark:hover:bg-emerald-900/40 cursor-pointer"
                        >
                          {tpl.label}
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleDeleteNotifTemplate(tpl.id)}
                          className="px-1.5 py-1 text-emerald-600/70 hover:text-red-600 cursor-pointer"
                          aria-label="حذف القالب"
                        >
                          <Trash2 className="w-3 h-3" />
                        </button>
                      </span>
                    ))}
                  </div>
                  {showSaveTemplate && (
                    <div className="flex flex-wrap items-center gap-2 pt-1">
                      <input
                        type="text"
                        value={templateLabel}
                        onChange={(e) => setTemplateLabel(e.target.value)}
                        maxLength={60}
                        placeholder="اسم مختصر للقالب (مثال: تذكير واجب الجمعة)"
                        className="w-full sm:w-auto sm:flex-1 sm:min-w-[200px] min-w-0 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs text-slate-900 dark:text-white"
                      />
                      <button
                        type="button"
                        disabled={savingTemplate}
                        onClick={() => void handleSaveNotifTemplate()}
                        className="rounded-lg bg-[#0B57D0] px-3 py-1.5 text-xs font-semibold text-white disabled:opacity-50 cursor-pointer"
                      >
                        {savingTemplate ? 'جاري الحفظ...' : 'حفظ القالب'}
                      </button>
                      <button
                        type="button"
                        onClick={() => setShowSaveTemplate(false)}
                        className="rounded-lg border border-slate-200 dark:border-slate-700 px-2.5 py-1.5 text-xs cursor-pointer"
                      >
                        إلغاء
                      </button>
                    </div>
                  )}
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                  <select
                    value={notifTargetMode}
                    onChange={(e) => setNotifTargetMode(e.target.value as 'all' | 'grade' | 'student')}
                    className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm text-slate-900 dark:text-white"
                  >
                    <option value="all">جميع الطلاب</option>
                    <option value="grade">صف دراسي محدد</option>
                    <option value="student">طالب محدد</option>
                  </select>

                  {notifTargetMode === 'grade' && (
                    <select
                      value={notifGradeId}
                      onChange={(e) => setNotifGradeId(Number(e.target.value))}
                      className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm text-slate-900 dark:text-white"
                    >
                      {GRADES.map((g) => (
                        <option key={g.id} value={g.id}>{g.name}</option>
                      ))}
                    </select>
                  )}

                  {notifTargetMode === 'student' && (
                    <select
                      value={notifStudentUid}
                      onChange={(e) => setNotifStudentUid(e.target.value)}
                      required
                      className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm text-slate-900 dark:text-white"
                    >
                      <option value="">اختر الطالب...</option>
                      {students.map((s) => (
                        <option key={s.uid} value={s.uid}>
                          {s.displayName} ({getGradeShort(s.gradeId)})
                        </option>
                      ))}
                    </select>
                  )}

                  <input
                    type="text"
                    value={notifLink}
                    onChange={(e) => setNotifLink(e.target.value)}
                    placeholder="رابط داخلي (مثال: /exams)"
                    dir="ltr"
                    className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm text-right text-slate-900 dark:text-white"
                  />
                </div>

                <input
                  type="text"
                  required
                  value={notifTitle}
                  onChange={(e) => setNotifTitle(e.target.value)}
                  placeholder="عنوان الإشعار (مثال: موعد مراجعة الوحدة الثانية)"
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm text-slate-900 dark:text-white"
                />
                <textarea
                  rows={3}
                  required
                  value={notifBody}
                  onChange={(e) => setNotifBody(e.target.value)}
                  placeholder="نص الرسالة أو التنويه للطالب..."
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm text-slate-900 dark:text-white"
                />

                <button
                  type="submit"
                  disabled={sendingNotif}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-[#0B57D0] px-5 py-2.5 text-xs font-semibold text-white hover:bg-[#0842A0] disabled:opacity-60 cursor-pointer"
                >
                  <Send className="w-4 h-4" />
                  {sendingNotif ? 'جاري الإرسال...' : 'إرسال الإشعار الآن'}
                </button>
              </form>
            )}

            {/* Real-time student reactions & comments feed */}
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
              <div className="p-4 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2">
                <div>
                  <div className="font-bold text-sm text-slate-900 dark:text-white">
                    أحدث التفاعلات والتعليقات على الإشعارات ({filteredNotifActivity.length})
                  </div>
                  <p className="text-[11px] text-slate-500 mt-0.5">
                    يظهر هنا كل تفاعل أو تعليق من الطلاب لحظيًا مع اسم الطالب والصف والتفاصيل الكاملة.
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <select
                    value={activityGradeFilter}
                    onChange={(e) => setActivityGradeFilter(e.target.value === 'all' ? 'all' : Number(e.target.value))}
                    className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 text-[11px] font-semibold"
                  >
                    <option value="all">كل الصفوف</option>
                    {GRADES.map((g) => (
                      <option key={g.id} value={g.id}>{g.name}</option>
                    ))}
                  </select>
                  <select
                    value={activityKindFilter}
                    onChange={(e) => setActivityKindFilter(e.target.value as 'all' | 'reaction' | 'comment' | 'comment_reaction')}
                    className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 text-[11px] font-semibold"
                  >
                    <option value="all">كل الأنشطة</option>
                    <option value="reaction">تفاعل على إشعار</option>
                    <option value="comment">تعليق / رد</option>
                    <option value="comment_reaction">تفاعل على تعليق</option>
                  </select>
                  <Link
                    to="/notifications"
                    className="text-xs font-semibold text-[#0B57D0] dark:text-blue-400 hover:underline whitespace-nowrap"
                  >
                    عرض الكل
                  </Link>
                </div>
              </div>
              {filteredNotifActivity.length === 0 ? (
                <div className="p-8 text-center text-xs text-slate-500">
                  لا توجد تفاعلات أو تعليقات مطابقة للتصفية الحالية.
                </div>
              ) : (
                <div className="divide-y divide-slate-100 dark:divide-slate-800 max-h-96 overflow-y-auto">
                  {filteredNotifActivity.map((act) => (
                    <div
                      key={act.id}
                      className="p-4 flex items-start justify-between gap-3 hover:bg-slate-50/70 dark:hover:bg-slate-800/30 transition-colors"
                    >
                      <div className="space-y-1 min-w-0">
                        <div className="flex flex-wrap items-center gap-1.5 text-xs">
                          <span className="text-base leading-none">
                            {act.kind === 'reaction' || act.kind === 'comment_reaction' ? act.emoji || '👍' : '💬'}
                          </span>
                          <span className="font-bold text-slate-900 dark:text-white">
                            {act.userName}
                          </span>
                          {act.gradeId && (
                            <span className="rounded bg-slate-100 dark:bg-slate-800 px-1.5 py-0.5 text-[10px] font-medium text-slate-600 dark:text-slate-300">
                              {getGradeShort(act.gradeId)}
                            </span>
                          )}
                          <span className="text-slate-500">
                            {act.kind === 'reaction'
                              ? 'تفاعل مع'
                              : act.kind === 'comment_reaction'
                                ? 'تفاعل على تعليق في'
                                : act.replyToName
                                  ? `ردّ على ${act.replyToName} في`
                                  : 'علّق على'}
                          </span>
                          <span className="font-semibold text-slate-800 dark:text-slate-200 truncate max-w-xs">
                            «{act.notifTitle}»
                          </span>
                        </div>
                        {act.kind === 'comment' && act.text && (
                          <p className="text-xs text-slate-700 dark:text-slate-200 bg-slate-50 dark:bg-slate-950/60 border border-slate-200/80 dark:border-slate-800 rounded-lg px-3 py-2 whitespace-pre-wrap break-words">
                            {act.text}
                          </p>
                        )}
                        {act.kind === 'comment_reaction' && act.commentText && (
                          <p className="text-xs text-slate-600 dark:text-slate-300 bg-slate-50 dark:bg-slate-950/60 border border-slate-200/80 dark:border-slate-800 rounded-lg px-3 py-1.5 truncate">
                            على التعليق: «{act.commentText}»
                          </p>
                        )}
                        <div className="flex flex-wrap items-center gap-3 text-[10px] text-slate-400">
                          <span className="tabular-nums">{formatArabicDate(act.createdAt)}</span>
                          <Link
                            to={`/notifications?notif=${encodeURIComponent(act.notifId)}`}
                            className="font-semibold text-[#0B57D0] dark:text-blue-400 hover:underline"
                          >
                            فتح الإشعار والرد
                          </Link>
                        </div>
                      </div>
                      {isFullAdmin && (
                        <button
                          type="button"
                          onClick={() => {
                            void deleteDoc(doc(db, 'notificationActivity', act.id))
                              .then(() => showToast('تم حذف السجل', 'info'))
                              .catch(() => showToast('تعذر حذف السجل', 'error'));
                          }}
                          className="p-1.5 text-slate-400 hover:text-red-600 dark:hover:text-red-400 rounded cursor-pointer shrink-0"
                          aria-label="حذف السجل"
                          title="حذف من السجل"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Blocked students management (reactions & comments moderation) */}
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
              <div className="p-4 border-b border-slate-200 dark:border-slate-800">
                <div className="font-bold text-sm text-slate-900 dark:text-white flex items-center gap-2">
                  <Ban className="w-4 h-4 text-red-600 dark:text-red-400" />
                  <span>الطلاب المحجوبون من التفاعل والتعليق ({notifBlocks.length})</span>
                </div>
                <p className="text-[11px] text-slate-500 mt-0.5">
                  الطالب المحجوب لا يستطيع التفاعل أو التعليق أو الرد على الإشعارات حتى تقوم بإلغاء الحجب.
                </p>
              </div>

              {isFullAdmin && (
                <div className="p-4 border-b border-slate-100 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-950/40 flex flex-col sm:flex-row gap-2">
                  <select
                    value={blockStudentUid}
                    onChange={(e) => setBlockStudentUid(e.target.value)}
                    className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs text-slate-900 dark:text-white sm:w-64"
                  >
                    <option value="">اختر طالبًا لحجبه...</option>
                    {students
                      .filter((s) => !notifBlocks.some((b) => b.uid === s.uid))
                      .map((s) => (
                        <option key={s.uid} value={s.uid}>
                          {s.displayName} ({getGradeShort(s.gradeId)})
                        </option>
                      ))}
                  </select>
                  <input
                    type="text"
                    value={blockReason}
                    onChange={(e) => setBlockReason(e.target.value)}
                    maxLength={240}
                    placeholder="سبب الحجب (اختياري)..."
                    className="flex-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs text-slate-900 dark:text-white"
                  />
                  <button
                    type="button"
                    disabled={!blockStudentUid || savingBlock}
                    onClick={() => {
                      const target = students.find((s) => s.uid === blockStudentUid);
                      if (!target || !user) return;
                      setSavingBlock(true);
                      void setDoc(doc(db, 'notificationBlocks', target.uid), {
                        uid: target.uid,
                        studentName: target.displayName.slice(0, 100),
                        gradeId: target.gradeId,
                        ...(blockReason.trim() ? {reason: blockReason.trim().slice(0, 240)} : {}),
                        blockedBy: user.uid,
                        createdAt: serverTimestamp(),
                      })
                        .then(() => {
                          showToast(`تم حجب ${target.displayName} بنجاح`, 'success');
                          void recordAudit('BLOCK_STUDENT_NOTIF', 'notificationBlocks', target.uid, `حجب ${target.displayName} من التفاعل والتعليق`);
                          setBlockStudentUid('');
                          setBlockReason('');
                        })
                        .catch(() => showToast('تعذر حجب الطالب، حاول مرة أخرى.', 'error'))
                        .finally(() => setSavingBlock(false));
                    }}
                    className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-red-600 px-4 py-2 text-xs font-semibold text-white hover:bg-red-700 disabled:opacity-50 cursor-pointer shrink-0"
                  >
                    <Ban className="w-3.5 h-3.5" />
                    <span>{savingBlock ? 'جاري الحجب...' : 'حجب الطالب'}</span>
                  </button>
                </div>
              )}

              {notifBlocks.length === 0 ? (
                <div className="p-6 text-center text-xs text-slate-500">
                  لا يوجد طلاب محجوبون حاليًا.
                </div>
              ) : (
                <div className="divide-y divide-slate-100 dark:divide-slate-800">
                  {notifBlocks.map((b) => (
                    <div key={b.uid} className="p-3.5 flex items-center justify-between gap-3 text-xs">
                      <div className="space-y-0.5 min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-bold text-slate-900 dark:text-white">{b.studentName}</span>
                          {b.gradeId && (
                            <span className="rounded bg-slate-100 dark:bg-slate-800 px-1.5 py-0.5 text-[10px] text-slate-600 dark:text-slate-300">
                              {getGradeShort(b.gradeId)}
                            </span>
                          )}
                          <span className="text-[10px] text-slate-400 tabular-nums">
                            {formatArabicDate(b.createdAt)}
                          </span>
                        </div>
                        {b.reason && (
                          <p className="text-[11px] text-slate-500 truncate">{b.reason}</p>
                        )}
                      </div>
                      {isFullAdmin && (
                        <button
                          type="button"
                          onClick={() => {
                            void deleteDoc(doc(db, 'notificationBlocks', b.uid))
                              .then(() => {
                                showToast(`تم إلغاء حجب ${b.studentName}`, 'success');
                                void recordAudit('UNBLOCK_STUDENT_NOTIF', 'notificationBlocks', b.uid, `إلغاء حجب ${b.studentName}`);
                              })
                              .catch(() => showToast('تعذر إلغاء الحجب', 'error'));
                          }}
                          className="inline-flex items-center gap-1 rounded-lg border border-emerald-200 bg-emerald-50 px-2.5 py-1.5 text-[11px] font-semibold text-emerald-800 hover:bg-emerald-100 dark:border-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300 cursor-pointer shrink-0"
                        >
                          <ShieldCheck className="w-3.5 h-3.5" />
                          <span>إلغاء الحجب</span>
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
              <div className="p-4 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2">
                <span className="font-bold text-sm">آخر الإشعارات المرسلة ({notifications.length})</span>
                <div className="flex flex-wrap items-center gap-3">
                  <button
                    type="button"
                    disabled={loadingReadCounts}
                    onClick={() => void loadNotificationReadCounts()}
                    className="inline-flex items-center gap-1 text-[11px] font-semibold text-slate-600 dark:text-slate-300 hover:text-[#0B57D0] cursor-pointer disabled:opacity-50"
                  >
                    <Eye className="w-3.5 h-3.5" />
                    {loadingReadCounts ? 'جاري التحديث...' : 'تحديث عداد القراءات'}
                  </button>
                  <Link
                    to="/notifications"
                    className="text-xs font-semibold text-[#0B57D0] dark:text-blue-400 hover:underline"
                  >
                    عرض التفاعلات والتعليقات
                  </Link>
                </div>
              </div>
              <div className="overflow-x-auto">
              <table className="w-full text-xs text-right">
                <thead>
                  <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500">
                    <th className="py-3 px-4">العنوان والرسالة</th>
                    <th className="py-3 px-4">المستهدف</th>
                    <th className="py-3 px-4">النوع</th>
                    <th className="py-3 px-4">القراءات</th>
                    <th className="py-3 px-4">التاريخ</th>
                    {isFullAdmin && <th className="py-3 px-4"></th>}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {notifications.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="py-8 text-center text-slate-500">لا توجد إشعارات مرسلة حتى الآن.</td>
                    </tr>
                  ) : (
                    notifications.map((n) => {
                      const confirming = confirmDeleteNotifId === n.id;
                      const readTotal = notifReadCounts[n.id] || 0;
                      const targetLabel =
                        n.target === 'all'
                          ? 'جميع الطلاب'
                          : n.gradeId
                            ? getGradeName(n.gradeId)
                            : n.targetUid
                              ? students.find((s) => s.uid === n.targetUid)?.displayName || 'طالب محدد'
                              : n.target;
                      return (
                        <tr key={n.id}>
                          <td className="py-3 px-4">
                            <div className="font-semibold text-slate-900 dark:text-white">{n.title}</div>
                            <div className="text-slate-500 max-w-md truncate">{n.body}</div>
                          </td>
                          <td className="py-3 px-4 whitespace-nowrap">{targetLabel}</td>
                          <td className="py-3 px-4 whitespace-nowrap">
                            {n.type === 'new_exam'
                              ? 'امتحان جديد'
                              : n.type === 'manual_grade'
                                ? 'مراجعة يدوية'
                                : n.type === 'ai_graded'
                                  ? 'تصحيح ذكي'
                                  : n.type === 'reply_mention'
                                    ? 'رد / إشارة'
                                    : n.type === 'live_session'
                                      ? 'حصة مباشرة'
                                      : 'إعلان'}
                          </td>
                          <td className="py-3 px-4 whitespace-nowrap font-mono tabular-nums text-slate-700 dark:text-slate-200">
                            <span className="inline-flex items-center gap-1 rounded bg-blue-50 dark:bg-blue-950/40 px-2 py-0.5 text-[11px] font-bold text-[#0B57D0] dark:text-blue-300">
                              <Eye className="w-3 h-3" />
                              {readTotal}
                            </span>
                          </td>
                          <td className="py-3 px-4 text-slate-500 tabular-nums whitespace-nowrap">{formatArabicDate(n.createdAt)}</td>
                          {isFullAdmin && (
                            <td className="py-3 px-4 text-left whitespace-nowrap">
                              {confirming ? (
                                <span className="inline-flex items-center gap-1">
                                  <button
                                    type="button"
                                    onClick={() => void handleDeleteNotification(n.id)}
                                    className="rounded bg-red-600 px-2 py-1 text-[11px] font-semibold text-white cursor-pointer"
                                  >
                                    تأكيد
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => setConfirmDeleteNotifId(null)}
                                    className="rounded border border-slate-300 dark:border-slate-700 px-1.5 py-1 text-[11px] cursor-pointer"
                                  >
                                    إلغاء
                                  </button>
                                </span>
                              ) : (
                                <button
                                  type="button"
                                  onClick={() => setConfirmDeleteNotifId(n.id)}
                                  className="p-1.5 text-red-600 hover:bg-red-50 dark:hover:bg-red-950/30 rounded cursor-pointer"
                                  aria-label="حذف الإشعار"
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                </button>
                              )}
                            </td>
                          )}
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
              </div>
            </div>
          </div>
        )}

        {tab === 'ai' && (
          <AdminAiControlPanel
            settings={settings}
            userUid={user?.uid || null}
            isFullAdmin={isFullAdmin}
            aiLogs={aiLogs}
            aiStats={aiStats}
            onRefreshSettings={refreshSettings}
            onRecordAudit={recordAudit}
            showToast={showToast}
          />
        )}

        {tab === 'alerts' && (
          <div className="space-y-6">
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-3">
              <h2 className="text-lg font-bold text-slate-900 dark:text-white">التقرير الملخّص للمنصة</h2>
              <p className="text-sm text-slate-600 dark:text-slate-300 leading-relaxed tabular-nums">
                إجمالي الطلاب المسجّلين: <strong>{students.length}</strong> · إجمالي المحاولات: <strong>{attempts.length}</strong> ·
                الأسئلة المقالية المعلّقة: <strong>{pendingAttempts.length}</strong> · الامتحانات المنشورة: <strong>{exams.filter((e) => e.isPublished).length}</strong> ·
                ملفات المكتبة: <strong>{libraryItems.length}</strong>.
              </p>
              <button
                onClick={() => {
                  const summary = `تقرير منصة المذاكرة: ${students.length} طالب، ${attempts.length} محاولة، ${pendingAttempts.length} معلّق، ${exams.filter((e) => e.isPublished).length} امتحان منشور، ${libraryItems.length} ملف مكتبة.`;
                  void navigator.clipboard?.writeText(summary);
                  showToast('تم نسخ ملخص التقرير', 'success');
                }}
                className="rounded-lg border border-slate-200 dark:border-slate-700 px-4 py-1.5 text-xs font-semibold cursor-pointer"
              >
                نسخ التقرير
              </button>
            </div>

            {isFullAdmin && (
              <form
                onSubmit={(e) => void handleCreateAlert(e)}
                className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-3"
              >
                <h3 className="text-sm font-bold text-slate-900 dark:text-white">إضافة تنبيه إداري داخلي</h3>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <input
                    type="text"
                    required
                    value={alertTitle}
                    onChange={(e) => setAlertTitle(e.target.value)}
                    placeholder="عنوان التنبيه"
                    className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs text-slate-900 dark:text-white"
                  />
                  <select
                    value={alertSeverity}
                    onChange={(e) => setAlertSeverity(e.target.value as 'info' | 'warning' | 'critical')}
                    className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs text-slate-900 dark:text-white"
                  >
                    <option value="info">معلومة</option>
                    <option value="warning">تحذير</option>
                    <option value="critical">مهم جدًا</option>
                  </select>
                  <input
                    type="text"
                    value={alertCategory}
                    onChange={(e) => setAlertCategory(e.target.value)}
                    placeholder="التصنيف (مثال: محتوى / امتحانات)"
                    className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs text-slate-900 dark:text-white"
                  />
                </div>
                <div className="flex flex-wrap gap-2">
                  <input
                    type="text"
                    required
                    value={alertMessage}
                    onChange={(e) => setAlertMessage(e.target.value)}
                    placeholder="تفاصيل التنبيه..."
                    className="w-full sm:flex-1 sm:min-w-[220px] min-w-0 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs text-slate-900 dark:text-white"
                  />
                  <button
                    type="submit"
                    disabled={creatingAlert}
                    className="rounded-lg bg-[#0B57D0] px-4 py-2 text-xs font-semibold text-white cursor-pointer"
                  >
                    تسجيل التنبيه
                  </button>
                </div>
              </form>
            )}

            <div className="space-y-3">
              <h3 className="text-base font-bold text-slate-900 dark:text-white">التنبيهات ({alerts.length})</h3>
              {alerts.length === 0 ? (
                <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 text-sm text-slate-500">
                  لا توجد تنبيهات مسجّلة حاليًا — المنصة تعمل بسلاسة.
                </div>
              ) : (
                alerts.map((al) => (
                  <div key={al.id} className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <div className="text-sm font-bold text-slate-900 dark:text-white">
                        {al.title}{' '}
                        <span className="text-[11px] font-normal text-slate-500">
                          · {al.status === 'open' ? 'مفتوح' : al.status === 'acknowledged' ? 'تم الاطلاع' : 'متجاهَل'}
                        </span>
                      </div>
                      <div className="text-xs text-slate-500">{al.message}</div>
                    </div>
                    {isFullAdmin && (
                      <div className="flex items-center gap-2 text-xs">
                        {al.status === 'open' && (
                          <>
                            <button onClick={() => void handleAlertStatus(al, 'acknowledged')} className="px-2.5 py-1 rounded border border-slate-300 dark:border-slate-700 cursor-pointer">تم الاطلاع</button>
                            <button onClick={() => void handleAlertStatus(al, 'ignored')} className="px-2.5 py-1 rounded border border-slate-300 dark:border-slate-700 text-slate-500 cursor-pointer">تجاهل</button>
                          </>
                        )}
                        <button
                          onClick={() => void handleDeleteAlert(al.id)}
                          className="p-1.5 text-red-600 hover:bg-red-50 dark:hover:bg-red-950/30 rounded cursor-pointer"
                          aria-label="حذف التنبيه"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    )}
                  </div>
                ))
              )}
            </div>
          </div>
        )}

        {tab === 'support' && (
          <div className="space-y-6">
            {/* Question Error Reports */}
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
              <div className="p-4 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <Flag className="w-4 h-4 text-amber-600 dark:text-amber-400" />
                  <span className="font-bold text-sm text-slate-900 dark:text-white">
                    بلاغات أخطاء الأسئلة ({questionReports.length})
                  </span>
                  {openQuestionReports.length > 0 && (
                    <span className="rounded-full bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300 px-2 py-0.5 text-[11px] font-bold font-mono tabular-nums">
                      {openQuestionReports.length} مفتوح
                    </span>
                  )}
                </div>
                <button
                  type="button"
                  onClick={exportQuestionReportsCsv}
                  disabled={questionReports.length === 0}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-1.5 text-xs font-semibold hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer disabled:opacity-50"
                >
                  <Download className="w-3.5 h-3.5" />
                  تصدير البلاغات CSV
                </button>
              </div>
              <div className="overflow-x-auto">
              <table className="w-full text-xs text-right">
                <thead>
                  <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500">
                    <th className="py-3 px-4">الامتحان والسؤال</th>
                    <th className="py-3 px-4">الطالب</th>
                    <th className="py-3 px-4">السبب والملاحظة</th>
                    <th className="py-3 px-4">الحالة</th>
                    {(isFullAdmin || isTeacher) && <th className="py-3 px-4">إجراء</th>}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {questionReports.length === 0 ? (
                    <tr>
                      <td colSpan={5} className="py-8 text-center text-slate-500">
                        لا توجد بلاغات عن الأسئلة حتى الآن.
                      </td>
                    </tr>
                  ) : (
                    questionReports.map((rep) => {
                      const reasonLabel =
                        rep.reason === 'typo'
                          ? 'خطأ إملائي'
                          : rep.reason === 'wrong_answer'
                            ? 'إجابة خاطئة'
                            : rep.reason === 'unclear'
                              ? 'سؤال غير واضح'
                              : 'سبب آخر';
                      const confirming = confirmDeleteReportId === rep.id;
                      return (
                        <tr key={rep.id}>
                          <td className="py-3 px-4 max-w-xs">
                            <div className="font-bold text-slate-900 dark:text-white truncate">{rep.examTitle}</div>
                            <div className="text-slate-600 dark:text-slate-300 line-clamp-2 mt-0.5">{rep.questionPrompt}</div>
                          </td>
                          <td className="py-3 px-4 whitespace-nowrap">
                            <div className="flex items-center gap-1.5">
                              <span className="font-semibold text-slate-900 dark:text-white">{rep.studentName}</span>
                              {isFullAdmin && (
                                <AdminMessageButton
                                  target={{
                                    uid: rep.uid,
                                    name: rep.studentName,
                                    gradeId: rep.gradeId,
                                    photoURL: presenceMap[rep.uid]?.photoURL,
                                    roleLabel: 'طالب',
                                  }}
                                />
                              )}
                            </div>
                            <div className="text-slate-500">{getGradeShort(rep.gradeId)} · {formatArabicDate(rep.createdAt)}</div>
                          </td>
                          <td className="py-3 px-4 max-w-xs">
                            <span className="inline-block rounded bg-amber-50 dark:bg-amber-950/40 px-2 py-0.5 text-[10px] font-bold text-amber-800 dark:text-amber-300">
                              {reasonLabel}
                            </span>
                            {rep.note && (
                              <div className="text-slate-600 dark:text-slate-300 mt-1 break-words">{rep.note}</div>
                            )}
                          </td>
                          <td className="py-3 px-4 font-semibold whitespace-nowrap">
                            <span
                              className={
                                rep.status === 'open'
                                  ? 'text-amber-700 dark:text-amber-400'
                                  : rep.status === 'resolved'
                                    ? 'text-emerald-700 dark:text-emerald-400'
                                    : 'text-slate-500'
                              }
                            >
                              {rep.status === 'open' ? 'مفتوح' : rep.status === 'resolved' ? 'تم الحل' : 'متجاهَل'}
                            </span>
                          </td>
                          {(isFullAdmin || isTeacher) && (
                            <td className="py-3 px-4 whitespace-nowrap">
                              <div className="inline-flex items-center gap-2">
                                {rep.status !== 'resolved' && (
                                  <button
                                    type="button"
                                    onClick={() => void handleQuestionReportStatus(rep, 'resolved')}
                                    className="text-emerald-700 dark:text-emerald-400 font-semibold hover:underline cursor-pointer"
                                  >
                                    تم الحل
                                  </button>
                                )}
                                {rep.status !== 'ignored' && (
                                  <button
                                    type="button"
                                    onClick={() => void handleQuestionReportStatus(rep, 'ignored')}
                                    className="text-slate-500 hover:underline cursor-pointer"
                                  >
                                    تجاهل
                                  </button>
                                )}
                                {confirming ? (
                                  <span className="inline-flex items-center gap-1">
                                    <button
                                      type="button"
                                      onClick={() => void handleDeleteQuestionReport(rep.id)}
                                      className="rounded bg-red-600 px-2 py-0.5 text-[11px] font-semibold text-white cursor-pointer"
                                    >
                                      تأكيد
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => setConfirmDeleteReportId(null)}
                                      className="rounded border border-slate-300 dark:border-slate-700 px-1.5 py-0.5 text-[11px] cursor-pointer"
                                    >
                                      إلغاء
                                    </button>
                                  </span>
                                ) : (
                                  <button
                                    type="button"
                                    onClick={() => setConfirmDeleteReportId(rep.id)}
                                    className="p-1 text-red-600 hover:bg-red-50 dark:hover:bg-red-950/30 rounded cursor-pointer"
                                    aria-label="حذف البلاغ"
                                  >
                                    <Trash2 className="w-3.5 h-3.5" />
                                  </button>
                                )}
                              </div>
                            </td>
                          )}
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
              </div>
            </div>

            {/* Support Requests (admin/viewer only — hidden from teachers for student phone privacy) */}
            {isAdmin && (
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
              <div className="p-4 border-b border-slate-200 dark:border-slate-800 font-bold text-sm text-slate-900 dark:text-white">
                طلبات الطلاب ({supportRequests.length})
              </div>
              <div className="overflow-x-auto">
              <table className="w-full text-sm text-right">
                <thead>
                  <tr className="border-b border-slate-200 dark:border-slate-800 text-xs text-slate-500">
                    <th className="py-3 px-4">الطالب</th>
                    <th className="py-3 px-4">الصف</th>
                    <th className="py-3 px-4">الطلب</th>
                    <th className="py-3 px-4">الحالة</th>
                    {isFullAdmin && <th className="py-3 px-4">إجراء</th>}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {supportRequests.length === 0 ? (
                    <tr>
                      <td colSpan={5} className="py-8 text-center text-slate-500">لا توجد طلبات حالية.</td>
                    </tr>
                  ) : (
                    supportRequests.map((r) => {
                      const confirming = confirmDeleteSupportId === r.id;
                      return (
                        <tr key={r.id}>
                          <td className="py-3 px-4">
                            <div className="flex items-center gap-1.5">
                              <span className="font-semibold text-slate-900 dark:text-white">{r.studentName}</span>
                              {isFullAdmin && (
                                <AdminMessageButton
                                  target={{
                                    uid: r.uid,
                                    name: r.studentName,
                                    gradeId: r.gradeId,
                                    photoURL: presenceMap[r.uid]?.photoURL,
                                    roleLabel: 'طالب',
                                  }}
                                />
                              )}
                            </div>
                            <div className="text-xs font-mono text-slate-500">{r.phone || '—'}</div>
                          </td>
                          <td className="py-3 px-4 text-xs whitespace-nowrap">{getGradeName(r.gradeId)}</td>
                          <td className="py-3 px-4 text-xs max-w-sm">{r.note}</td>
                          <td className="py-3 px-4 text-xs font-semibold whitespace-nowrap">
                            {r.status === 'pending' ? 'قيد الانتظار' : r.status === 'resolved' ? 'تم الحل' : 'متجاهَل'}
                          </td>
                          {isFullAdmin && (
                            <td className="py-3 px-4 whitespace-nowrap">
                              <div className="inline-flex items-center gap-2">
                                <button onClick={() => void handleSupportStatus(r, 'resolved')} className="text-xs text-emerald-700 font-semibold hover:underline cursor-pointer">تم الحل</button>
                                <button onClick={() => void handleSupportStatus(r, 'ignored')} className="text-xs text-slate-500 hover:underline cursor-pointer">تجاهل</button>
                                {confirming ? (
                                  <span className="inline-flex items-center gap-1">
                                    <button
                                      type="button"
                                      onClick={() => void handleDeleteSupport(r)}
                                      className="rounded bg-red-600 px-2 py-0.5 text-[11px] font-semibold text-white cursor-pointer"
                                    >
                                      تأكيد
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => setConfirmDeleteSupportId(null)}
                                      className="rounded border border-slate-300 dark:border-slate-700 px-1.5 py-0.5 text-[11px] cursor-pointer"
                                    >
                                      إلغاء
                                    </button>
                                  </span>
                                ) : (
                                  <button
                                    type="button"
                                    onClick={() => setConfirmDeleteSupportId(r.id)}
                                    className="p-1 text-red-600 hover:bg-red-50 dark:hover:bg-red-950/30 rounded cursor-pointer"
                                    aria-label="حذف الطلب"
                                  >
                                    <Trash2 className="w-3.5 h-3.5" />
                                  </button>
                                )}
                              </div>
                            </td>
                          )}
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
              </div>
            </div>
            )}
          </div>
        )}

        {tab === 'settings' && (
          <form onSubmit={(e) => void handleSaveSettings(e)} className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-5">
            <h2 className="text-xl font-bold text-slate-900 dark:text-white">إعدادات المنصة</h2>
            <div className="space-y-4">
              <label className="flex items-center gap-3 cursor-pointer">
                <input
                  type="checkbox"
                  disabled={!isFullAdmin}
                  checked={draftSettings.showModelAnswers}
                  onChange={(e) => setDraftSettings((p) => ({...p, showModelAnswers: e.target.checked}))}
                  className="w-4 h-4 accent-[#0B57D0]"
                />
                <span className="text-sm text-slate-800 dark:text-slate-200">إظهار الإجابات النموذجية للطالب بعد التسليم</span>
              </label>
              <label className="flex items-center gap-3 cursor-pointer">
                <input
                  type="checkbox"
                  disabled={!isFullAdmin}
                  checked={draftSettings.aiGradingEnabled}
                  onChange={(e) => setDraftSettings((p) => ({...p, aiGradingEnabled: e.target.checked}))}
                  className="w-4 h-4 accent-[#0B57D0]"
                />
                <span className="text-sm text-slate-800 dark:text-slate-200">تشغيل تصحيح الأسئلة المقالية بالذكاء الاصطناعي تلقائيًا</span>
              </label>
              <label className="flex items-center gap-3 cursor-pointer">
                <input
                  type="checkbox"
                  disabled={!isFullAdmin}
                  checked={draftSettings.pdfProtection}
                  onChange={(e) => setDraftSettings((p) => ({...p, pdfProtection: e.target.checked}))}
                  className="w-4 h-4 accent-[#0B57D0]"
                />
                <span className="text-sm text-slate-800 dark:text-slate-200">تفعيل حماية ملفات PDF بعلامة مائية باسم الطالب ومنع التحميل المباشر</span>
              </label>

              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 pt-2">
                <div className="space-y-1">
                  <label className="text-xs font-semibold text-slate-600 dark:text-slate-300">الحد اليومي الكلي لـ AI</label>
                  <input
                    type="number"
                    disabled={!isFullAdmin}
                    value={draftSettings.aiDailyLimit}
                    onChange={(e) => setDraftSettings((p) => ({...p, aiDailyLimit: Number(e.target.value)}))}
                    className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm font-mono"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-xs font-semibold text-slate-600 dark:text-slate-300">حد AI لكل طالب يوميًا</label>
                  <input
                    type="number"
                    min={0}
                    max={1000}
                    disabled={!isFullAdmin}
                    value={draftSettings.aiPerStudentDailyLimit ?? 10}
                    onChange={(e) => setDraftSettings((p) => ({...p, aiPerStudentDailyLimit: Number(e.target.value)}))}
                    className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm font-mono"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-xs font-semibold text-slate-600 dark:text-slate-300">مدة حفظ سجل النشاط (يوم)</label>
                  <input
                    type="number"
                    disabled={!isFullAdmin}
                    value={draftSettings.activityRetentionDays}
                    onChange={(e) => setDraftSettings((p) => ({...p, activityRetentionDays: Number(e.target.value)}))}
                    className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm font-mono"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-xs font-semibold text-slate-600 dark:text-slate-300">حد تنبيه نسبة المعلّق (%)</label>
                  <input
                    type="number"
                    disabled={!isFullAdmin}
                    value={draftSettings.alertPendingThreshold}
                    onChange={(e) => setDraftSettings((p) => ({...p, alertPendingThreshold: Number(e.target.value)}))}
                    className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm font-mono"
                  />
                </div>
              </div>
            </div>

            {isFullAdmin && (
              <div className="flex flex-wrap items-center justify-between gap-3 pt-2">
                <div className="flex flex-wrap items-center gap-3">
                  <button type="submit" className="rounded-lg bg-[#0B57D0] px-6 py-2.5 text-sm font-semibold text-white hover:bg-[#0842A0] cursor-pointer">
                    حفظ الإعدادات
                  </button>
                  <button
                    type="button"
                    onClick={() => setDraftSettings(DEFAULT_SETTINGS)}
                    className="rounded-lg border border-slate-300 dark:border-slate-700 px-4 py-2.5 text-xs font-semibold cursor-pointer"
                  >
                    استعادة الافتراضي
                  </button>
                </div>
                <button
                  type="button"
                  onClick={handleExportFullBackup}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 dark:border-slate-700 px-4 py-2.5 text-xs font-semibold text-slate-800 dark:text-slate-100 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
                >
                  <Download className="w-4 h-4" />
                  تصدير نسخة احتياطية كاملة (JSON)
                </button>
              </div>
            )}
          </form>
        )}

        {tab === 'settings' && isFullAdmin && (
          <div className="mt-6">
            <AdminMaintenancePanel
              retentionDays={draftSettings.activityRetentionDays}
              isFullAdmin={isFullAdmin}
              onAudit={recordAudit}
              showToast={showToast}
            />
          </div>
        )}

        {tab === 'usage' && isAdmin && (
          <Suspense fallback={<AdminTabFallback />}>
            <AdminFirestoreUsageTab />
          </Suspense>
        )}

        {tab === 'my_students' && (isAdmin || isTeacher) && (
          <Suspense fallback={<AdminTabFallback />}>
            <AdminTeacherStudentsTab
              enrollments={teacherEnrollments}
              attempts={attempts}
              teachers={adminMembers.filter((m) => m.role === 'teacher')}
              isFullAdmin={isFullAdmin}
              isTeacher={isTeacher}
              adminUid={user.uid}
              adminDisplayName={adminDisplayName || adminMember?.displayName || 'المعلم'}
              canBroadcast={adminMember?.canBroadcast !== false}
              onAudit={recordAudit}
              showToast={showToast}
            />
          </Suspense>
        )}

        {tab === 'teachers_libraries' && isAdmin && (
          <Suspense fallback={<AdminTabFallback />}>
          <AdminTeachersLibrariesTab
            adminMembers={adminMembers}
            libraryItems={libraryItems}
            exams={exams}
            liveSessions={liveSessionsAdmin}
            libraryProfiles={libraryProfilesAdmin}
            libraryProducts={libraryProductsAdmin}
            printOrders={printOrdersAdmin}
            libraryThreads={libraryThreadsAdmin}
            presenceMap={presenceMap}
            nowTick={nowTick}
            isFullAdmin={isFullAdmin}
            currentUserUid={user.uid}
            onEditStaff={openEditStaff}
            onToggleActive={handleToggleStaffActive}
            onDeleteStaff={handleDeleteAdmin}
            onDeleteLibraryProfile={handleDeleteLibraryProfile}
            onJumpToTab={(target) => setTab(target)}
            showToast={showToast}
            onAudit={recordAudit}
          />
          </Suspense>
        )}

        {tab === 'admins' && (
          <div className="space-y-6">
            {isAdmin && (
              <AdminStaffRequestsPanel
                requests={staffRequests}
                isFullAdmin={isFullAdmin}
                adminUid={user.uid}
                onAudit={recordAudit}
                showToast={showToast}
              />
            )}
            {isFullAdmin && (
              <form onSubmit={(e) => void handleAddAdmin(e)} className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-4">
                <div>
                  <h2 className="text-base font-bold text-slate-900 dark:text-white">إضافة معلم أو مكتبة أو مدير</h2>
                  <p className="text-xs text-slate-500 mt-0.5">اختر نوع الحساب وحدد التخصص (يظهر للجميع للمعلم) والصلاحيات.</p>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                  <input
                    type="text"
                    required
                    value={newAdminUid}
                    onChange={(e) => setNewAdminUid(e.target.value)}
                    placeholder="Firebase UID"
                    dir="ltr"
                    className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm font-mono"
                  />
                  <input
                    type="email"
                    required
                    value={newAdminEmail}
                    onChange={(e) => setNewAdminEmail(e.target.value)}
                    placeholder="البريد الإلكتروني"
                    dir="ltr"
                    className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
                  />
                  <input
                    type="text"
                    required
                    value={newAdminName}
                    onChange={(e) => setNewAdminName(e.target.value)}
                    placeholder="الاسم"
                    className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
                  />
                  <select
                    value={newAdminRole}
                    onChange={(e) => setNewAdminRole(e.target.value as AdminRole)}
                    className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
                  >
                    <option value="teacher">معلم</option>
                    <option value="librarian">مكتبة (محتوى ومنتجات وطباعة)</option>
                    <option value="viewer">مشاهد (قراءة فقط)</option>
                    <option value="admin">مدير (صلاحيات كاملة)</option>
                  </select>
                </div>

                {(newAdminRole === 'teacher' || newAdminRole === 'librarian') && (
                  <div className="space-y-3 rounded-lg border border-slate-200/80 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/40 p-4">
                    <div>
                      <label className="block text-xs font-bold text-slate-700 dark:text-slate-200 mb-1">
                        {newAdminRole === 'teacher' ? 'تخصص المعلم (ظاهر للجميع)' : 'وصف/تخصص المكتبة (اختياري)'}
                      </label>
                      <input
                        type="text"
                        required={newAdminRole === 'teacher'}
                        maxLength={120}
                        value={newAdminSpecialty}
                        onChange={(e) => setNewAdminSpecialty(e.target.value)}
                        placeholder={newAdminRole === 'teacher' ? 'مثال: معلم علوم للصف الأول الإعدادي' : 'مثال: طباعة وملازم وأدوات مدرسية'}
                        className="w-full max-w-md rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-sm"
                      />
                    </div>

                    {newAdminRole === 'teacher' && (
                      <>
                        <div>
                          <div className="text-xs font-semibold text-slate-600 dark:text-slate-300 mb-1.5">المواد المسموح بها (اختياري — اتركه فارغًا للكل)</div>
                          <div className="flex flex-wrap gap-2">
                            {activeSubjectNames.map((sub) => {
                              const checked = newAdminSubjects.includes(sub);
                              return (
                                <label key={sub} className="inline-flex items-center gap-1.5 text-xs cursor-pointer rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1">
                                  <input
                                    type="checkbox"
                                    checked={checked}
                                    onChange={() =>
                                      setNewAdminSubjects((prev) =>
                                        checked ? prev.filter((x) => x !== sub) : [...prev, sub],
                                      )
                                    }
                                    className="accent-[#0B57D0]"
                                  />
                                  {sub}
                                </label>
                              );
                            })}
                          </div>
                        </div>
                        <div>
                          <div className="text-xs font-semibold text-slate-600 dark:text-slate-300 mb-1.5">الصفوف المسموح بها (اختياري — اتركه فارغًا للكل)</div>
                          <div className="flex flex-wrap gap-2">
                            {GRADES.map((g) => {
                              const checked = newAdminGrades.includes(g.id);
                              return (
                                <label key={g.id} className="inline-flex items-center gap-1.5 text-xs cursor-pointer rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1">
                                  <input
                                    type="checkbox"
                                    checked={checked}
                                    onChange={() =>
                                      setNewAdminGrades((prev) =>
                                        checked ? prev.filter((x) => x !== g.id) : [...prev, g.id],
                                      )
                                    }
                                    className="accent-[#0B57D0]"
                                  />
                                  {g.shortName}
                                </label>
                              );
                            })}
                          </div>
                        </div>
                        {isFullAdmin && (
                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
                            <div>
                              <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300 mb-1">
                                اسم مجلد المعلم في Drive (للإدارة فقط — اختياري)
                              </label>
                              <input
                                type="text"
                                maxLength={120}
                                value={newAdminDriveFolderName}
                                onChange={(e) => setNewAdminDriveFolderName(e.target.value)}
                                placeholder="يُستخدم للمطابقة الدقيقة عند المزامنة"
                                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-1.5 text-xs"
                              />
                            </div>
                            <div>
                              <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300 mb-1">
                                معرّف مجلد المعلم في Drive (اختياري)
                              </label>
                              <input
                                type="text"
                                maxLength={128}
                                dir="ltr"
                                value={newAdminDriveFolderId}
                                onChange={(e) => setNewAdminDriveFolderId(e.target.value)}
                                placeholder="مثال: 1AbCdEf..."
                                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-1.5 text-xs font-mono"
                              />
                            </div>
                          </div>
                        )}
                      </>
                    )}

                    <div className="flex flex-wrap gap-4 pt-1 text-xs">
                      {newAdminRole === 'teacher' && (
                        <>
                          <label className="inline-flex items-center gap-1.5 cursor-pointer">
                            <input
                              type="checkbox"
                              checked={newAdminRequireApproval}
                              onChange={(e) => setNewAdminRequireApproval(e.target.checked)}
                              className="accent-[#0B57D0]"
                            />
                            يتطلب موافقة الأدمن قبل نشر الامتحان
                          </label>
                          <label className="inline-flex items-center gap-1.5 cursor-pointer">
                            <input
                              type="checkbox"
                              checked={newAdminCanLive}
                              onChange={(e) => setNewAdminCanLive(e.target.checked)}
                              className="accent-[#0B57D0]"
                            />
                            السماح بإنشاء حصص مباشرة
                          </label>
                          <label className="inline-flex items-center gap-1.5 cursor-pointer">
                            <input
                              type="checkbox"
                              checked={newAdminCanBroadcast}
                              onChange={(e) => setNewAdminCanBroadcast(e.target.checked)}
                              className="accent-[#0B57D0]"
                            />
                            السماح بإرسال إشعارات
                          </label>
                        </>
                      )}
                      <label className="inline-flex items-center gap-1.5 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={newAdminCanDeleteOwn}
                          onChange={(e) => setNewAdminCanDeleteOwn(e.target.checked)}
                          className="accent-[#0B57D0]"
                        />
                        السماح بحذف محتواه فقط
                      </label>
                    </div>
                  </div>
                )}

                <button type="submit" className="rounded-lg bg-[#0B57D0] px-5 py-2 text-xs font-semibold text-white cursor-pointer">
                  إضافة الحساب
                </button>
              </form>
            )}

            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-3">
              <h3 className="text-base font-bold text-slate-900 dark:text-white">أعضاء الإدارة والمعلمون والمكتبة</h3>
              <div className="divide-y divide-slate-100 dark:divide-slate-800 text-sm">
                <div className="py-3 flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <UserAvatar
                      name={adminDisplayName || 'مالك المنصة الأساسي'}
                      photoURL={user.email === BOOTSTRAP_ADMIN_EMAIL ? adminPhotoURL || user.photoURL : undefined}
                      size="sm"
                    />
                    <div className="min-w-0">
                      <div className="font-semibold text-slate-900 dark:text-white truncate">
                        {user.email === BOOTSTRAP_ADMIN_EMAIL
                          ? adminDisplayName || 'مالك المنصة الأساسي'
                          : 'مالك المنصة الأساسي'}
                      </div>
                      <div className="text-xs text-slate-500 truncate">anttoto71@gmail.com</div>
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    {isFullAdmin && user.email === BOOTSTRAP_ADMIN_EMAIL && !editingSelfName && (
                      <button
                        type="button"
                        onClick={() => {
                          setSelfNameDraft(adminDisplayName || user.displayName || '');
                          setEditingSelfName(true);
                        }}
                        className="inline-flex items-center gap-1 rounded-md border border-slate-300 dark:border-slate-700 px-2.5 py-1 text-xs font-semibold hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
                      >
                        <Pencil className="w-3 h-3" />
                        تعديل الاسم
                      </button>
                    )}
                    <span className="text-xs font-semibold text-[#0B57D0]">مدير رئيسي</span>
                  </div>
                </div>
                {isFullAdmin && editingSelfName && (
                  <div className="py-3 flex flex-wrap items-center gap-2 bg-slate-50 dark:bg-slate-950/50 px-3 rounded-lg">
                    <input
                      type="text"
                      value={selfNameDraft}
                      onChange={(e) => setSelfNameDraft(e.target.value)}
                      maxLength={100}
                      placeholder="اكتب الاسم الجديد..."
                      className="w-full sm:w-auto sm:flex-1 sm:min-w-[200px] min-w-0 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs text-slate-900 dark:text-white"
                    />
                    <button
                      type="button"
                      disabled={savingSelfName || selfNameDraft.trim().length < 2}
                      onClick={() => {
                        setSavingSelfName(true);
                        void updateAdminDisplayName(selfNameDraft).finally(() => {
                          setSavingSelfName(false);
                          setEditingSelfName(false);
                        });
                      }}
                      className="rounded-lg bg-[#0B57D0] px-3 py-1.5 text-xs font-semibold text-white cursor-pointer disabled:opacity-60"
                    >
                      {savingSelfName ? 'جاري التحديث...' : 'حفظ وتحديث للجميع'}
                    </button>
                    <button
                      type="button"
                      onClick={() => setEditingSelfName(false)}
                      className="rounded-lg border border-slate-300 dark:border-slate-700 px-3 py-1.5 text-xs cursor-pointer"
                    >
                      إلغاء
                    </button>
                  </div>
                )}
                {adminMembers
                  .filter((m) => m.email !== BOOTSTRAP_ADMIN_EMAIL)
                  .map((m) => {
                  const isSelf = m.uid === user.uid;
                  const confirming = confirmDeleteAdminId === m.uid;
                  const activeFlag = m.isActive !== false;
                  return (
                    <div key={m.uid} className="py-3 flex flex-wrap items-center justify-between gap-3">
                      <div className="flex items-center gap-2.5 min-w-0">
                        <UserAvatar
                          name={isSelf ? adminDisplayName || m.displayName : m.displayName}
                          photoURL={isSelf ? adminPhotoURL || m.photoURL : m.photoURL}
                          size="sm"
                        />
                        <div className="min-w-0 space-y-0.5">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-semibold text-slate-900 dark:text-white truncate">
                              {isSelf ? adminDisplayName || m.displayName : m.displayName}
                            </span>
                            <span className="rounded bg-blue-50 dark:bg-blue-950/50 px-1.5 py-0.5 text-[10px] font-bold text-[#0B57D0] dark:text-blue-300">
                              {ADMIN_ROLE_LABELS[m.role] || m.role}
                            </span>
                            {!activeFlag && (
                              <span className="rounded bg-red-50 dark:bg-red-950/50 px-1.5 py-0.5 text-[10px] font-bold text-red-600 dark:text-red-300">
                                مجمد مؤقتًا
                              </span>
                            )}
                          </div>
                          <div className="text-xs text-slate-500 truncate">{m.email}</div>
                          {m.specialty && (
                            <div className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                              التخصص: {m.specialty}
                            </div>
                          )}
                        </div>
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        {isFullAdmin && isSelf && !editingSelfName && (
                          <button
                            type="button"
                            onClick={() => {
                              setSelfNameDraft(adminDisplayName || m.displayName || '');
                              setEditingSelfName(true);
                            }}
                            className="inline-flex items-center gap-1 rounded-md border border-slate-300 dark:border-slate-700 px-2.5 py-1 text-xs font-semibold hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
                          >
                            <Pencil className="w-3 h-3" />
                            تعديل الاسم
                          </button>
                        )}
                        {isFullAdmin && !isSelf && (
                          <>
                            <AdminMessageButton
                              target={{
                                uid: m.uid,
                                name: m.displayName || m.email,
                                email: m.email,
                                photoURL: m.photoURL,
                                roleLabel: ADMIN_ROLE_LABELS[m.role] || m.role,
                              }}
                            />
                            <button
                              type="button"
                              onClick={() => openEditStaff(m)}
                              className="inline-flex items-center gap-1 rounded-md border border-slate-300 dark:border-slate-700 px-2.5 py-1 text-xs font-semibold hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
                            >
                              <Pencil className="w-3 h-3" />
                              تعديل الصلاحيات
                            </button>
                            <button
                              type="button"
                              onClick={() => void handleToggleStaffActive(m)}
                              className={`rounded-md border px-2.5 py-1 text-xs font-semibold cursor-pointer ${
                                activeFlag
                                  ? 'border-amber-300 text-amber-700 hover:bg-amber-50 dark:border-amber-800 dark:text-amber-300'
                                  : 'border-emerald-300 text-emerald-700 hover:bg-emerald-50 dark:border-emerald-800 dark:text-emerald-300'
                              }`}
                            >
                              {activeFlag ? 'تجميد' : 'تفعيل'}
                            </button>
                            {confirming ? (
                              <span className="inline-flex items-center gap-1">
                                <button
                                  type="button"
                                  onClick={() => void handleDeleteAdmin(m)}
                                  className="rounded bg-red-600 px-2 py-1 text-[11px] font-semibold text-white cursor-pointer"
                                >
                                  تأكيد
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setConfirmDeleteAdminId(null)}
                                  className="rounded border border-slate-300 dark:border-slate-700 px-1.5 py-1 text-[11px] cursor-pointer"
                                >
                                  إلغاء
                                </button>
                              </span>
                            ) : (
                              <button
                                type="button"
                                onClick={() => setConfirmDeleteAdminId(m.uid)}
                                className="p-1.5 text-red-600 hover:bg-red-50 dark:hover:bg-red-950/30 rounded cursor-pointer"
                                aria-label="إزالة الحساب"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            )}
                          </>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>

            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
              <div className="p-4 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3">
                <div className="font-bold text-sm">سجل المراجعة الإداري ({filteredAudits.length})</div>
                <input
                  type="search"
                  value={auditSearch}
                  onChange={(e) => setAuditSearch(e.target.value)}
                  placeholder="بحث في السجل..."
                  className="w-full sm:w-auto rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-1.5 text-xs"
                />
              </div>
              <div className="overflow-x-auto">
              <table className="w-full text-xs text-right">
                <thead>
                  <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500">
                    <th className="py-2.5 px-4">المسؤول</th>
                    <th className="py-2.5 px-4">العملية</th>
                    <th className="py-2.5 px-4">التفاصيل</th>
                    <th className="py-2.5 px-4">الوقت</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {filteredAudits.length === 0 ? (
                    <tr>
                      <td colSpan={4} className="py-6 text-center text-slate-500">لا توجد سجلات مطابقة.</td>
                    </tr>
                  ) : (
                    filteredAudits.map((aud) => (
                      <tr key={aud.id}>
                        <td className="py-2.5 px-4 font-mono whitespace-nowrap">{aud.adminEmail}</td>
                        <td className="py-2.5 px-4 font-semibold whitespace-nowrap">{aud.action}</td>
                        <td className="py-2.5 px-4 text-slate-600 dark:text-slate-300">{aud.details}</td>
                        <td className="py-2.5 px-4 text-slate-500 tabular-nums whitespace-nowrap">{formatArabicDate(aud.createdAt)}</td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
              </div>
            </div>
          </div>
        )}
      </main>

      {/* Edit Student Modal */}
      {editingStudent && (
        <div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4">
          <form
            onSubmit={(e) => void handleSaveStudent(e)}
            className="w-full max-w-md rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 p-6 space-y-4"
          >
            <div className="flex items-center justify-between border-b border-slate-100 dark:border-slate-800 pb-3">
              <div>
                <h3 className="text-base font-bold text-slate-900 dark:text-white">تعديل بيانات الطالب</h3>
                <p className="text-xs text-slate-500">{editingStudent.email}</p>
              </div>
              <button
                type="button"
                onClick={() => setEditingStudent(null)}
                className="p-1 text-slate-500 cursor-pointer"
                aria-label="إغلاق"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="space-y-3">
              <div>
                <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300 mb-1">الاسم الكامل</label>
                <input
                  type="text"
                  required
                  value={editStuName}
                  onChange={(e) => setEditStuName(e.target.value)}
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm text-slate-900 dark:text-white"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300 mb-1">رقم التليفون</label>
                <input
                  type="tel"
                  dir="ltr"
                  value={editStuPhone}
                  onChange={(e) => setEditStuPhone(e.target.value)}
                  placeholder="01012345678"
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm text-right font-mono text-slate-900 dark:text-white"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300 mb-1">الصف الدراسي</label>
                <select
                  value={editStuGrade}
                  onChange={(e) => setEditStuGrade(Number(e.target.value))}
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm text-slate-900 dark:text-white"
                >
                  {GRADES.map((g) => (
                    <option key={g.id} value={g.id}>{g.name}</option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300 mb-1">المدرسة</label>
                <input
                  type="text"
                  value={editStuSchool}
                  onChange={(e) => setEditStuSchool(e.target.value)}
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm text-slate-900 dark:text-white"
                />
              </div>
              <label className="flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300 cursor-pointer pt-1">
                <input
                  type="checkbox"
                  checked={editStuHideLb}
                  onChange={(e) => setEditStuHideLb(e.target.checked)}
                  className="w-4 h-4 accent-[#0B57D0]"
                />
                إخفاء اسم الطالب في لوحة الشرف
              </label>
            </div>

            <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
              <button
                type="button"
                onClick={() => setEditingStudent(null)}
                className="rounded-lg border border-slate-300 dark:border-slate-700 px-4 py-2 text-xs font-semibold cursor-pointer"
              >
                إلغاء
              </button>
              <button
                type="submit"
                disabled={savingStudent}
                className="rounded-lg bg-[#0B57D0] px-5 py-2 text-xs font-semibold text-white hover:bg-[#0842A0] disabled:opacity-60 cursor-pointer"
              >
                {savingStudent ? 'جاري الحفظ...' : 'حفظ البيانات'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Edit Staff / Permissions Modal */}
      {editingStaff && (
        <div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4">
          <form
            onSubmit={(e) => void handleSaveStaffEdit(e)}
            className="w-full max-w-lg max-h-[90dvh] overscroll-contain overflow-y-auto rounded-2xl sm:rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 p-4 sm:p-6 space-y-4"
          >
            <div className="flex items-center justify-between border-b border-slate-100 dark:border-slate-800 pb-3">
              <div>
                <h3 className="text-base font-bold text-slate-900 dark:text-white">تعديل صلاحيات الحساب</h3>
                <p className="text-xs text-slate-500">{editingStaff.email}</p>
              </div>
              <button
                type="button"
                onClick={() => setEditingStaff(null)}
                className="p-1 text-slate-500 cursor-pointer"
                aria-label="إغلاق"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="space-y-3">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold mb-1">الاسم</label>
                  <input
                    type="text"
                    required
                    value={editStaffName}
                    onChange={(e) => setEditStaffName(e.target.value)}
                    className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold mb-1">الدور</label>
                  <select
                    value={editStaffRole}
                    onChange={(e) => setEditStaffRole(e.target.value as AdminRole)}
                    className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
                  >
                    <option value="teacher">معلم</option>
                    <option value="librarian">مكتبة</option>
                    <option value="viewer">مشاهد (قراءة فقط)</option>
                    <option value="admin">مدير (كامل)</option>
                  </select>
                </div>
              </div>

              {(editStaffRole === 'teacher' || editStaffRole === 'librarian') && (
                <div>
                  <label className="block text-xs font-semibold mb-1">
                    {editStaffRole === 'teacher' ? 'تخصص المعلم (ظاهر للجميع)' : 'وصف المكتبة'}
                  </label>
                  <input
                    type="text"
                    required={editStaffRole === 'teacher'}
                    maxLength={120}
                    value={editStaffSpecialty}
                    onChange={(e) => setEditStaffSpecialty(e.target.value)}
                    className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
                  />
                </div>
              )}

              {editStaffRole === 'teacher' && (
                <>
                  <div>
                    <div className="text-xs font-semibold mb-1.5">المواد المسموح بها</div>
                    <div className="flex flex-wrap gap-2">
                      {activeSubjectNames.map((sub) => {
                        const checked = editStaffSubjects.includes(sub);
                        return (
                          <label key={sub} className="inline-flex items-center gap-1.5 text-xs cursor-pointer rounded border border-slate-200 dark:border-slate-700 px-2.5 py-1">
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() =>
                                setEditStaffSubjects((prev) =>
                                  checked ? prev.filter((x) => x !== sub) : [...prev, sub],
                                )
                              }
                              className="accent-[#0B57D0]"
                            />
                            {sub}
                          </label>
                        );
                      })}
                    </div>
                  </div>
                  <div>
                    <div className="text-xs font-semibold mb-1.5">الصفوف المسموح بها</div>
                    <div className="flex flex-wrap gap-2">
                      {GRADES.map((g) => {
                        const checked = editStaffGrades.includes(g.id);
                        return (
                          <label key={g.id} className="inline-flex items-center gap-1.5 text-xs cursor-pointer rounded border border-slate-200 dark:border-slate-700 px-2.5 py-1">
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() =>
                                setEditStaffGrades((prev) =>
                                  checked ? prev.filter((x) => x !== g.id) : [...prev, g.id],
                                )
                              }
                              className="accent-[#0B57D0]"
                            />
                            {g.shortName}
                          </label>
                        );
                      })}
                    </div>
                  </div>
                  {isFullAdmin && (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
                      <div>
                        <label className="block text-xs font-semibold mb-1">
                          اسم مجلد المعلم في Drive (للإدارة فقط)
                        </label>
                        <input
                          type="text"
                          maxLength={120}
                          value={editStaffDriveFolderName}
                          onChange={(e) => setEditStaffDriveFolderName(e.target.value)}
                          placeholder="اختياري — لربط المزامنة بالمدرس"
                          className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs"
                        />
                      </div>
                      <div>
                        <label className="block text-xs font-semibold mb-1">
                          معرّف مجلد المعلم في Drive (اختياري)
                        </label>
                        <input
                          type="text"
                          maxLength={128}
                          dir="ltr"
                          value={editStaffDriveFolderId}
                          onChange={(e) => setEditStaffDriveFolderId(e.target.value)}
                          placeholder="مثال: 1AbCdEf..."
                          className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs font-mono"
                        />
                      </div>
                    </div>
                  )}
                </>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-2 text-xs">
                <label className="inline-flex items-center gap-2 cursor-pointer">
                  <input type="checkbox" checked={editStaffActive} onChange={(e) => setEditStaffActive(e.target.checked)} className="accent-[#0B57D0]" />
                  الحساب مفعّل (إلغاء = تجميد مؤقت)
                </label>
                {editStaffRole === 'teacher' && (
                  <>
                    <label className="inline-flex items-center gap-2 cursor-pointer">
                      <input type="checkbox" checked={editStaffRequireApproval} onChange={(e) => setEditStaffRequireApproval(e.target.checked)} className="accent-[#0B57D0]" />
                      يتطلب موافقة قبل نشر الامتحان
                    </label>
                    <label className="inline-flex items-center gap-2 cursor-pointer">
                      <input type="checkbox" checked={editStaffCanLive} onChange={(e) => setEditStaffCanLive(e.target.checked)} className="accent-[#0B57D0]" />
                      السماح بالحصص المباشرة
                    </label>
                    <label className="inline-flex items-center gap-2 cursor-pointer">
                      <input type="checkbox" checked={editStaffCanBroadcast} onChange={(e) => setEditStaffCanBroadcast(e.target.checked)} className="accent-[#0B57D0]" />
                      السماح بإرسال إشعارات
                    </label>
                  </>
                )}
                {(editStaffRole === 'teacher' || editStaffRole === 'librarian') && (
                  <label className="inline-flex items-center gap-2 cursor-pointer">
                    <input type="checkbox" checked={editStaffCanDeleteOwn} onChange={(e) => setEditStaffCanDeleteOwn(e.target.checked)} className="accent-[#0B57D0]" />
                    السماح بحذف محتواه فقط
                  </label>
                )}
              </div>
            </div>

            <div className="flex items-center justify-end gap-2 pt-3 border-t border-slate-100 dark:border-slate-800">
              <button type="button" onClick={() => setEditingStaff(null)} className="rounded-lg border border-slate-300 dark:border-slate-700 px-4 py-2 text-xs font-semibold cursor-pointer">
                إلغاء
              </button>
              <button type="submit" disabled={savingStaff} className="rounded-lg bg-[#0B57D0] px-5 py-2 text-xs font-semibold text-white cursor-pointer disabled:opacity-60">
                {savingStaff ? 'جاري الحفظ...' : 'حفظ التعديلات'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
