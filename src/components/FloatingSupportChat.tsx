import React, {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {useLocation} from 'react-router-dom';
import {useVisibleInterval} from '../hooks/useVisibleInterval';
import {UserAvatar} from './UserAvatar';
import {
  collection,
  deleteDoc,
  doc,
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
  ArrowRight,
  Bell,
  BellOff,
  Check,
  CheckCheck,
  CheckCircle2,
  Clock,
  GraduationCap,
  Headphones,
  Loader2,
  MessageCircle,
  Phone,
  Plus,
  Search,
  Send,
  ShieldCheck,
  Sparkles,
  Store,
  Trash2,
  UserRound,
  X,
  Zap,
} from 'lucide-react';
import {
  formatLastSeenArabic,
  getNotificationPermission,
  isUserOnlineNow,
  playAlertChime,
  requestNotificationPermission,
  showAppNotification,
  subscribeToWebPush,
  triggerPushToAdmin,
  triggerPushToStudents,
  type AppNotificationPermission,
} from '../utils/browserNotifications';
import {authedFetch, db} from '../lib/firebase';
import {useApp} from '../contexts/AppContext';
import {useVoiceCall} from '../contexts/VoiceCallContext';
import {
  getCategoryLabel,
  getExamTypeLabel,
  getGradeName,
  getGradeShort,
  isSupportedGrade,
  type AdminPresenceStatusDoc,
  type Exam,
  type LibraryChatThread,
  type LibraryItem,
  type PresenceDoc,
  type QuickReply,
  type SupportChat,
  type SupportChatMessage,
  type SupportChatMessageSender,
  type SupportChatStatus,
  type TimestampLike,
} from '../types';
import {
  OPEN_ADMIN_DIRECT_CHAT_EVENT,
  type DirectChatTarget,
} from '../utils/adminChat';
import {
  OPEN_LIBRARY_CHAT_EVENT,
  OPEN_LIBRARY_CHAT_INBOX_EVENT,
  type OpenLibraryChatEventDetail,
} from '../utils/printFiles';
import {AdminLibraryChatsPanel} from '../pages/admin/AdminLibraryChatsPanel';
import {deleteChatThreadWithMessages} from '../utils/chatCleanup';
import {UserLibraryChatsPanel, type PendingLibraryTarget} from './UserLibraryChatsPanel';
import {
  ADMIN_SUPPORT_THREAD_ID,
  TeacherStudentChatsPanel,
  type AdminSupportSidebarItem,
} from './TeacherStudentChatsPanel';
import {ChatCallLogBubble, mergeMessagesAndCalls} from './ChatCallLogBubble';
import {useChatCallLogs} from '../hooks/useChatCallLogs';
import {
  OPEN_TEACHER_STUDENT_CHAT_EVENT,
  OPEN_TEACHER_STUDENT_INBOX_EVENT,
  type TeacherStudentChatTarget,
} from '../utils/teacherStudentChat';

const STARTER_QUICK_REPLIES: Array<{id: string; label: string; text: string}> = [
  {
    id: 'builtin_welcome',
    label: 'ثواني وأراجع',
    text: 'أهلًا بك! ثواني وأراجع رسالتك وأرد عليك فورًا.',
  },
  {
    id: 'builtin_grade',
    label: 'تم تحديث الدرجة',
    text: 'ممتاز، تم مراجعة إجابتك وتحديث درجتك في صفحة النتائج.',
  },
  {
    id: 'builtin_details',
    label: 'اسم الامتحان/السؤال',
    text: 'ممكن تبعتلي اسم الامتحان أو رقم السؤال بالظبط علشان أراجعه فورًا؟',
  },
  {
    id: 'builtin_solved',
    label: 'تم الحل بالتوفيق',
    text: 'تم حل المشكلة تمامًا، بالتوفيق في مذاكرتك ودايمًا موجودين لمساعدتك!',
  },
];

type AdminFilter = 'all' | 'waiting' | 'active';

const FALLBACK_HANDOFF_TEXT =
  'تم تحويل رسالتك إلى إدارة المنصة. سيتواصل معك أحد المسؤولين ويرد عليك في أسرع وقت ممكن، وستبقى كل محادثتك السابقة محفوظة لديهم.';

function tsToMs(ts?: TimestampLike | null): number {
  if (!ts) return 0;
  if (typeof ts.toMillis === 'function') return ts.toMillis();
  if (typeof ts.seconds === 'number') return ts.seconds * 1000;
  return 0;
}

function formatTimeShort(ts?: TimestampLike | null): string {
  const ms = tsToMs(ts);
  if (!ms) return 'الآن';
  const d = new Date(ms);
  const now = new Date();
  const sameDay =
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate();
  if (sameDay) {
    return d.toLocaleTimeString('ar-EG', {hour: '2-digit', minute: '2-digit'});
  }
  return d.toLocaleDateString('ar-EG', {day: 'numeric', month: 'short'});
}

function statusMeta(status: SupportChatStatus): {label: string; className: string} {
  switch (status) {
    case 'waiting_admin':
      return {
        label: 'بانتظار رد الإدارة',
        className: 'bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300',
      };
    case 'admin_active':
      return {
        label: 'رد الإدارة نشط',
        className: 'bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-300',
      };
    case 'resolved':
      return {
        label: 'تم الحل',
        className: 'bg-slate-200 text-slate-700 dark:bg-slate-800 dark:text-slate-300',
      };
    case 'ai':
    default:
      return {
        label: 'مساعد ذكي',
        className: 'bg-blue-100 text-blue-800 dark:bg-blue-900/40 dark:text-blue-300',
      };
  }
}

export const FloatingSupportChat: React.FC = () => {
  const {
    user,
    authReady,
    profile,
    isAdmin,
    isFullAdmin,
    isTeacher,
    adminRole,
    adminMember,
    adminDisplayName,
    adminPhotoURL,
    activeSubjectNames,
    showToast,
  } = useApp();
  const {startCall} = useVoiceCall();
  const location = useLocation();

  const [isOpen, setIsOpen] = useState(false);
  const [chatSection, setChatSection] = useState<'support' | 'libraries' | 'teacher_student'>('support');
  const [libraryThreads, setLibraryThreads] = useState<LibraryChatThread[]>([]);
  const [activeLibraryThreadId, setActiveLibraryThreadId] = useState<string | null>(null);
  const [pendingLibraryTarget, setPendingLibraryTarget] = useState<PendingLibraryTarget | null>(null);
  const [teacherStudentTarget, setTeacherStudentTarget] = useState<TeacherStudentChatTarget | null>(null);
  const [teacherStudentUnreadCount, setTeacherStudentUnreadCount] = useState(0);
  const [activeUnifiedThreadId, setActiveUnifiedThreadId] = useState<string | null>(() =>
    typeof window !== 'undefined' && window.innerWidth >= 640 ? ADMIN_SUPPORT_THREAD_ID : null,
  );

  // Student state
  const [studentChat, setStudentChat] = useState<SupportChat | null>(null);
  const [studentMessages, setStudentMessages] = useState<SupportChatMessage[]>([]);
  const [catalogSummary, setCatalogSummary] = useState('');
  const catalogLoadedKeyRef = useRef<string | null>(null);

  // Admin state
  const [adminChats, setAdminChats] = useState<SupportChat[]>([]);
  const [selectedStudentUid, setSelectedStudentUid] = useState<string | null>(null);
  const [pendingDirectTarget, setPendingDirectTarget] = useState<DirectChatTarget | null>(null);
  const [adminMessages, setAdminMessages] = useState<SupportChatMessage[]>([]);
  const [adminFilter, setAdminFilter] = useState<AdminFilter>('all');
  const [adminSearch, setAdminSearch] = useState('');
  const [customQuickReplies, setCustomQuickReplies] = useState<QuickReply[]>([]);
  const [showAddQuickReply, setShowAddQuickReply] = useState(false);
  const [newQrText, setNewQrText] = useState('');
  const [savingQr, setSavingQr] = useState(false);

  // Composer & notification state
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [resolving, setResolving] = useState(false);
  const [chatToDelete, setChatToDelete] = useState<{uid: string; name: string} | null>(null);
  const [deletingChat, setDeletingChat] = useState(false);
  const [notifPerm, setNotifPerm] = useState<AppNotificationPermission>(() => getNotificationPermission());
  const [adminPresence, setAdminPresence] = useState<AdminPresenceStatusDoc | null>(null);
  const [presenceMap, setPresenceMap] = useState<Record<string, PresenceDoc>>({});
  const [nowTick, setNowTick] = useState(() => Date.now());
  const [isPageVisible, setIsPageVisible] = useState(() =>
    typeof document !== 'undefined' ? !document.hidden : true,
  );
  const messagesEndRef = useRef<HTMLDivElement | null>(null);
  const adminChatsInitializedRef = useRef(false);
  const prevAdminChatStampRef = useRef<Map<string, {ms: number; unread: number; status: SupportChatStatus}>>(
    new Map(),
  );
  const prevStudentAdminReplyMsRef = useRef<number | null>(null);
  const isOpenRef = useRef(isOpen);
  const selectedStudentUidRef = useRef(selectedStudentUid);
  useEffect(() => {
    isOpenRef.current = isOpen;
  }, [isOpen]);
  useEffect(() => {
    selectedStudentUidRef.current = selectedStudentUid;
  }, [selectedStudentUid]);

  const [mobileViewportStyle, setMobileViewportStyle] = useState<React.CSSProperties | undefined>(undefined);
  useEffect(() => {
    if (!isOpen || typeof window === 'undefined') {
      setMobileViewportStyle(undefined);
      return;
    }
    const update = () => {
      if (window.innerWidth >= 640) {
        setMobileViewportStyle(undefined);
        return;
      }
      const vv = window.visualViewport;
      if (!vv) {
        setMobileViewportStyle(undefined);
        return;
      }
      setMobileViewportStyle({
        height: `${Math.round(vv.height)}px`,
        top: `${Math.round(vv.offsetTop)}px`,
        bottom: 'auto',
      });
    };
    update();
    window.addEventListener('resize', update);
    window.visualViewport?.addEventListener('resize', update);
    window.visualViewport?.addEventListener('scroll', update);
    return () => {
      window.removeEventListener('resize', update);
      window.visualViewport?.removeEventListener('resize', update);
      window.visualViewport?.removeEventListener('scroll', update);
    };
  }, [isOpen]);

  const isOnActiveExam = /^\/exams\/[^/]+$/.test(location.pathname);
  const userUid = user?.uid ?? null;
  const studentGradeId = isSupportedGrade(profile?.gradeId ?? 0) ? profile!.gradeId : 4;
  const studentNameClean = (
    adminRole === 'teacher' || adminRole === 'librarian'
      ? adminDisplayName || user?.displayName || (adminRole === 'teacher' ? 'معلم' : 'مكتبة')
      : profile?.displayName ||
        user?.displayName ||
        user?.email?.split('@')[0] ||
        'طالب'
  )
    .trim()
    .slice(0, 100);
  const studentEmailClean = (user?.email || '').trim().slice(0, 160);
  const studentPhotoClean = (profile?.photoURL || user?.photoURL || '').trim().slice(0, 500);
  const adminNameClean = (adminDisplayName || user?.displayName || 'إدارة المنصة').trim().slice(0, 100);
  const adminPhotoClean = (adminPhotoURL || user?.photoURL || '').trim().slice(0, 500);

  // Track tab visibility so read receipts only fire when user is actively viewing the page
  useEffect(() => {
    const syncVisibility = () => {
      setIsPageVisible(!document.hidden);
    };
    document.addEventListener('visibilitychange', syncVisibility);
    window.addEventListener('focus', syncVisibility);
    return () => {
      document.removeEventListener('visibilitychange', syncVisibility);
      window.removeEventListener('focus', syncVisibility);
    };
  }, []);

  // Periodically refresh online/last-seen calculations every 15s while tab is visible
  useVisibleInterval(() => setNowTick(Date.now()), 15_000);

  // Listen for direct admin chat requests triggered from user rows/cards
  useEffect(() => {
    if (!isAdmin) return;
    const handleOpenDirect = (ev: Event) => {
      const detail = (ev as CustomEvent<DirectChatTarget>).detail;
      if (!detail || !detail.uid) return;
      setIsOpen(true);
      setChatSection('support');
      setSelectedStudentUid(detail.uid);
      setPendingDirectTarget(detail);
      setAdminFilter('all');
    };
    window.addEventListener(OPEN_ADMIN_DIRECT_CHAT_EVENT, handleOpenDirect);
    return () => window.removeEventListener(OPEN_ADMIN_DIRECT_CHAT_EVENT, handleOpenDirect);
  }, [isAdmin]);

  // Subscribe to library chat threads (Admin sees all; Student/Teacher sees their own)
  useEffect(() => {
    if (!authReady || !userUid) {
      setLibraryThreads([]);
      return;
    }
    const q = isAdmin
      ? query(collection(db, 'libraryChatThreads'), limit(100))
      : query(collection(db, 'libraryChatThreads'), where('userUid', '==', userUid), limit(50));
    const unsub = onSnapshot(
      q,
      (snap) => {
        setLibraryThreads(
          snap.docs.map((d) => ({
            threadId: d.id,
            ...(d.data() as Omit<LibraryChatThread, 'threadId'>),
          })),
        );
      },
      (err) => {
        console.error('[FloatingSupportChat] libraryChatThreads listener error:', err);
        setLibraryThreads([]);
      },
    );
    return unsub;
  }, [authReady, userUid, isAdmin]);

  // Listen for library chat open events from PrintCenterPage / AdminPrintTab
  useEffect(() => {
    if (!authReady || !userUid) return;
    const handleOpenLibrary = async (ev: Event) => {
      const detail = (ev as CustomEvent<OpenLibraryChatEventDetail>).detail;
      if (!detail || !detail.threadId || !detail.libraryUid) return;
      setIsOpen(true);
      setChatSection('libraries');
      setActiveLibraryThreadId(detail.threadId);
      setPendingLibraryTarget({
        uid: detail.libraryUid,
        name: detail.libraryName || 'المكتبة',
        photoURL: detail.libraryPhotoURL,
      });

      if (isFullAdmin) {
        try {
          const ref = doc(db, 'libraryChatThreads', detail.threadId);
          const existingSnap = await getDocs(
            query(collection(db, 'libraryChatThreads'), where('threadId', '==', detail.threadId), limit(1)),
          );
          if (existingSnap.empty) {
            const payload: Record<string, unknown> = {
              threadId: detail.threadId,
              libraryUid: detail.libraryUid,
              libraryName: (detail.libraryName || 'المكتبة').slice(0, 120),
              userUid: detail.userUid,
              userName: (detail.userName || 'مستخدم').slice(0, 120),
              userRole: detail.userRole || 'student',
              lastMessageText: '',
              lastSenderUid: userUid,
              lastSenderName: (adminDisplayName || user?.displayName || 'الإدارة').slice(0, 120),
              unreadForLibrary: 0,
              unreadForUser: 0,
              createdAt: serverTimestamp(),
              updatedAt: serverTimestamp(),
            };
            if (detail.userPhone) payload.userPhone = detail.userPhone.slice(0, 30);
            await setDoc(ref, payload);
          }
        } catch (err) {
          console.error('Open admin library chat thread error:', err);
          showToast('تعذر فتح محادثة المكتبة حاليًا.', 'error');
        }
      }
    };

    const handleOpenLibraryInbox = () => {
      setIsOpen(true);
      setChatSection('libraries');
    };

    const handleOpenTeacherStudent = (e: Event) => {
      const detail = (e as CustomEvent<TeacherStudentChatTarget>).detail;
      if (!detail?.teacherUid || !detail?.studentUid) return;
      setIsOpen(true);
      setChatSection(isAdmin ? 'teacher_student' : 'support');
      setTeacherStudentTarget(detail);
    };

    const handleOpenTeacherStudentInbox = () => {
      setIsOpen(true);
      if (isAdmin) {
        setChatSection('teacher_student');
      } else {
        setChatSection('support');
        setActiveUnifiedThreadId(null);
      }
    };

    window.addEventListener(OPEN_LIBRARY_CHAT_EVENT, handleOpenLibrary);
    window.addEventListener(OPEN_LIBRARY_CHAT_INBOX_EVENT, handleOpenLibraryInbox);
    window.addEventListener(OPEN_TEACHER_STUDENT_CHAT_EVENT, handleOpenTeacherStudent);
    window.addEventListener(OPEN_TEACHER_STUDENT_INBOX_EVENT, handleOpenTeacherStudentInbox);
    return () => {
      window.removeEventListener(OPEN_LIBRARY_CHAT_EVENT, handleOpenLibrary);
      window.removeEventListener(OPEN_LIBRARY_CHAT_INBOX_EVENT, handleOpenLibraryInbox);
      window.removeEventListener(OPEN_TEACHER_STUDENT_CHAT_EVENT, handleOpenTeacherStudent);
      window.removeEventListener(OPEN_TEACHER_STUDENT_INBOX_EVENT, handleOpenTeacherStudentInbox);
    };
  }, [authReady, userUid, isAdmin, isFullAdmin, adminDisplayName, user?.displayName, showToast]);

  // Listen to admin aggregate online status for students
  useEffect(() => {
    if (!authReady || !userUid || isAdmin) {
      setAdminPresence(null);
      return;
    }
    return onSnapshot(
      doc(db, 'presence', 'admin_status'),
      (snap) => {
        setAdminPresence(snap.exists() ? (snap.data() as AdminPresenceStatusDoc) : null);
      },
      (err) => {
        console.warn('admin_status listener error:', err);
      },
    );
  }, [authReady, userUid, isAdmin]);

  // Listen to student presence records for admins ONLY while chat drawer is open
  useEffect(() => {
    if (!authReady || !userUid || !isAdmin || !isOpen) {
      return;
    }
    return onSnapshot(
      query(collection(db, 'presence'), limit(150)),
      (snap) => {
        const next: Record<string, PresenceDoc> = {};
        for (const d of snap.docs) {
          if (d.id === 'admin_status') continue;
          next[d.id] = d.data() as PresenceDoc;
        }
        setPresenceMap(next);
      },
      (err) => {
        console.warn('presence listener error:', err);
      },
    );
  }, [authReady, userUid, isAdmin, isOpen]);

  // Listen to admin custom quick replies ONLY while chat drawer is open
  useEffect(() => {
    if (!authReady || !userUid || !isAdmin || !isOpen) {
      return;
    }
    return onSnapshot(
      query(collection(db, 'quickReplies'), limit(40)),
      (snap) => {
        setCustomQuickReplies(
          snap.docs.map((d) => ({id: d.id, ...(d.data() as Omit<QuickReply, 'id'>)})),
        );
      },
      (err) => {
        console.warn('quickReplies listener error:', err);
      },
    );
  }, [authReady, userUid, isAdmin, isOpen]);

  const handleSaveQuickReply = useCallback(async () => {
    if (!user || !isFullAdmin || savingQr) return;
    const text = newQrText.trim().slice(0, 300);
    if (text.length < 2) {
      showToast('أدخل نص الرد السريع.', 'error');
      return;
    }
    setSavingQr(true);
    try {
      const ref = doc(collection(db, 'quickReplies'));
      await setDoc(ref, {
        text,
        createdBy: user.uid,
        createdAt: serverTimestamp(),
      });
      setNewQrText('');
      setShowAddQuickReply(false);
      showToast('تم حفظ الرد السريع بنجاح', 'success');
    } catch {
      showToast('تعذر حفظ الرد السريع.', 'error');
    } finally {
      setSavingQr(false);
    }
  }, [user, isFullAdmin, savingQr, newQrText, showToast]);

  const handleDeleteQuickReply = useCallback(
    async (id: string) => {
      if (!isFullAdmin) return;
      try {
        await deleteDoc(doc(db, 'quickReplies', id));
        showToast('تم حذف الرد السريع', 'info');
      } catch {
        showToast('تعذر حذف الرد السريع.', 'error');
      }
    },
    [isFullAdmin, showToast],
  );

  // Student real-time listeners (thread metadata + full message history)
  useEffect(() => {
    if (!authReady || !userUid || isAdmin) {
      setStudentChat(null);
      setStudentMessages([]);
      return;
    }

    const unsubChat = onSnapshot(
      doc(db, 'supportChats', userUid),
      (snap) => {
        if (snap.exists()) {
          setStudentChat(snap.data() as SupportChat);
        } else {
          setStudentChat(null);
        }
      },
      () => {},
    );

    const unsubMsgs = onSnapshot(
      query(collection(db, 'supportChats', userUid, 'messages'), orderBy('createdAt', 'asc'), limit(150)),
      (snap) => {
        const list = snap.docs.map((d) => ({
          id: d.id,
          ...(d.data() as Omit<SupportChatMessage, 'id'>),
        }));
        setStudentMessages(list);
      },
      () => {},
    );

    return () => {
      unsubChat();
      unsubMsgs();
    };
  }, [authReady, userUid, isAdmin]);

  // Student notification when admin replies live
  useEffect(() => {
    if (isAdmin || !studentChat) return;
    if (studentChat.lastMessageSender !== 'admin') return;
    const ms = tsToMs(studentChat.lastMessageAt);
    if (prevStudentAdminReplyMsRef.current === null) {
      prevStudentAdminReplyMsRef.current = ms;
      return;
    }
    if (ms > prevStudentAdminReplyMsRef.current) {
      prevStudentAdminReplyMsRef.current = ms;
      if (!isOpen || document.hidden) {
        playAlertChime();
        showToast('رد جديد من إدارة المنصة في المحادثة', 'info');
        void showAppNotification({
          title: 'رد جديد من إدارة منصة المذاكرة',
          body: (studentChat.lastMessageText || 'اضغط لفتح المحادثة').slice(0, 140),
          tag: 'student-admin-reply',
          url: '/',
          type: 'reply_mention',
        });
      }
    }
  }, [isAdmin, studentChat, isOpen, showToast]);

  // Admin real-time listener for ALL conversations (+ live notifications on incoming student messages/handoffs)
  useEffect(() => {
    if (!authReady || !userUid || !isAdmin) {
      setAdminChats([]);
      setSelectedStudentUid(null);
      setAdminMessages([]);
      adminChatsInitializedRef.current = false;
      prevAdminChatStampRef.current.clear();
      return;
    }

    const unsub = onSnapshot(
      query(collection(db, 'supportChats'), orderBy('lastMessageAt', 'desc'), limit(100)),
      (snap) => {
        const list = snap.docs.map((d) => {
          const data = d.data() as SupportChat;
          return {...data, studentUid: data.studentUid || d.id};
        });

        const prevMap = prevAdminChatStampRef.current;
        if (!adminChatsInitializedRef.current) {
          list.forEach((c) => {
            prevMap.set(c.studentUid, {
              ms: tsToMs(c.lastMessageAt),
              unread: c.unreadForAdmin || 0,
              status: c.status,
            });
          });
          adminChatsInitializedRef.current = true;
        } else {
          for (const c of list) {
            const ms = tsToMs(c.lastMessageAt);
            const unread = c.unreadForAdmin || 0;
            const prev = prevMap.get(c.studentUid);
            const isNewStudentMsg =
              c.lastMessageSender === 'student' && (!prev || ms > prev.ms || unread > prev.unread);
            const isNewHandoff =
              c.status === 'waiting_admin' && (!prev || prev.status !== 'waiting_admin' || unread > prev.unread);

            if (isNewStudentMsg || isNewHandoff) {
              const title = isNewHandoff
                ? `طلب تواصل مع الإدارة: ${c.studentName}`
                : `رسالة جديدة من: ${c.studentName}`;
              const body = `${getGradeShort(c.gradeId)} · ${(c.lastMessageText || 'رسالة جديدة').slice(0, 120)}`;
              const isViewingSame =
                isOpenRef.current && selectedStudentUidRef.current === c.studentUid && !document.hidden;
              if (!isViewingSame) {
                playAlertChime();
                showToast(title, 'info');
                void showAppNotification({
                  title,
                  body,
                  tag: `admin-chat-${c.studentUid}`,
                  url: '/admin',
                  type: 'reply_mention',
                });
              }
            }
            prevMap.set(c.studentUid, {ms, unread, status: c.status});
          }
        }

        setAdminChats(list);
      },
      () => {},
    );

    return unsub;
  }, [authReady, userUid, isAdmin, showToast]);

  // Admin real-time listener for the selected conversation's FULL history (including earlier AI exchanges)
  useEffect(() => {
    if (!authReady || !userUid || !isAdmin || !selectedStudentUid) {
      setAdminMessages([]);
      return;
    }

    const unsub = onSnapshot(
      query(
        collection(db, 'supportChats', selectedStudentUid, 'messages'),
        orderBy('createdAt', 'asc'),
        limit(200),
      ),
      (snap) => {
        const list = snap.docs.map((d) => ({
          id: d.id,
          ...(d.data() as Omit<SupportChatMessage, 'id'>),
        }));
        setAdminMessages(list);
      },
      () => {},
    );

    return unsub;
  }, [authReady, userUid, isAdmin, selectedStudentUid]);

  const latestAdminMsgForStudentMs = useMemo(() => {
    let maxMs = 0;
    for (const m of studentMessages) {
      if (m.sender === 'admin' || m.sender === 'system') {
        const ms = tsToMs(m.createdAt);
        if (ms > maxMs) maxMs = ms;
      }
    }
    return maxMs;
  }, [studentMessages]);

  // Reset student unread counter AND update studentLastReadAt when student actively views the Admin/Support thread
  const lastStudentReadStampRef = useRef<string>('');
  const isViewingAdminSupportThread =
    !isAdmin && chatSection === 'support' && activeUnifiedThreadId === ADMIN_SUPPORT_THREAD_ID;
  useEffect(() => {
    if (!isOpen || !isPageVisible || !isViewingAdminSupportThread || !userUid || !user?.emailVerified || !studentChat) return;
    const chatLastMs =
      studentChat.lastMessageSender !== 'student' ? tsToMs(studentChat.lastMessageAt) : 0;
    const latestIncomingMs = Math.max(latestAdminMsgForStudentMs, chatLastMs);
    const readMs = tsToMs(studentChat.studentLastReadAt);
    const needsUnreadReset = (studentChat.unreadForStudent || 0) > 0;
    const needsReadReceipt = latestIncomingMs > 0 && latestIncomingMs > readMs;
    if (!needsUnreadReset && !needsReadReceipt) return;
    const key = `${userUid}_${latestIncomingMs}_${studentChat.unreadForStudent || 0}`;
    if (lastStudentReadStampRef.current === key) return;
    lastStudentReadStampRef.current = key;
    void updateDoc(doc(db, 'supportChats', userUid), {
      unreadForStudent: 0,
      studentLastReadAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    }).catch((err) => {
      // Allow retry if update fails transiently
      if (lastStudentReadStampRef.current === key) lastStudentReadStampRef.current = '';
      console.warn('studentLastReadAt update failed:', err);
    });
  }, [
    isOpen,
    isPageVisible,
    isViewingAdminSupportThread,
    userUid,
    user?.emailVerified,
    latestAdminMsgForStudentMs,
    studentChat?.unreadForStudent,
    studentChat?.lastMessageAt,
    studentChat?.lastMessageSender,
    studentChat?.studentLastReadAt,
  ]);

  const selectedAdminChat = useMemo(
    () => adminChats.find((c) => c.studentUid === selectedStudentUid) || null,
    [adminChats, selectedStudentUid],
  );

  // Live voice call logs scoped to the active Support thread (zero extra writes or rule changes)
  const supportThreadIdForCalls = isAdmin ? selectedStudentUid : userUid;
  const supportCalls = useChatCallLogs({
    enabled: Boolean(
      isOpen &&
        userUid &&
        ((isAdmin && chatSection === 'support' && selectedStudentUid) ||
          (!isAdmin && chatSection === 'support' && activeUnifiedThreadId === ADMIN_SUPPORT_THREAD_ID)),
    ),
    userUid,
    isAdminViewer: isAdmin,
    threadId: supportThreadIdForCalls,
    context: 'support',
    peerUid: isAdmin ? selectedStudentUid : adminPresence?.adminUid || null,
  });

  const adminTimeline = useMemo(
    () => mergeMessagesAndCalls(adminMessages, isAdmin ? supportCalls : []),
    [adminMessages, isAdmin, supportCalls],
  );

  const studentTimeline = useMemo(
    () => mergeMessagesAndCalls(studentMessages, !isAdmin ? supportCalls : []),
    [isAdmin, studentMessages, supportCalls],
  );

  const latestStudentMsgForAdminMs = useMemo(() => {
    let maxMs = 0;
    for (const m of adminMessages) {
      if (m.sender === 'student') {
        const ms = tsToMs(m.createdAt);
        if (ms > maxMs) maxMs = ms;
      }
    }
    return maxMs;
  }, [adminMessages]);

  // Reset admin unread counter AND update adminLastReadAt when full admin actively views a thread
  const lastAdminReadStampRef = useRef<string>('');
  useEffect(() => {
    if (!isOpen || !isPageVisible || !isAdmin || !isFullAdmin || !selectedStudentUid || !selectedAdminChat) {
      return;
    }
    const chatLastMs =
      selectedAdminChat.lastMessageSender !== 'admin' ? tsToMs(selectedAdminChat.lastMessageAt) : 0;
    const latestIncomingMs = Math.max(latestStudentMsgForAdminMs, chatLastMs);
    const readMs = tsToMs(selectedAdminChat.adminLastReadAt);
    const needsUnreadReset = (selectedAdminChat.unreadForAdmin || 0) > 0;
    const needsReadReceipt = latestIncomingMs > 0 && latestIncomingMs > readMs;
    if (!needsUnreadReset && !needsReadReceipt) return;
    const key = `${selectedStudentUid}_${latestIncomingMs}_${selectedAdminChat.unreadForAdmin || 0}`;
    if (lastAdminReadStampRef.current === key) return;
    lastAdminReadStampRef.current = key;
    void updateDoc(doc(db, 'supportChats', selectedStudentUid), {
      unreadForAdmin: 0,
      adminLastReadAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    }).catch((err) => {
      if (lastAdminReadStampRef.current === key) lastAdminReadStampRef.current = '';
      console.warn('adminLastReadAt update failed:', err);
    });
  }, [
    isOpen,
    isPageVisible,
    isAdmin,
    isFullAdmin,
    selectedStudentUid,
    latestStudentMsgForAdminMs,
    selectedAdminChat?.unreadForAdmin,
    selectedAdminChat?.lastMessageAt,
    selectedAdminChat?.lastMessageSender,
    selectedAdminChat?.adminLastReadAt,
  ]);

  // Load bounded platform catalog summary scoped strictly to user role (teacher scope vs student grade)
  useEffect(() => {
    if (!isOpen || isAdmin || !userUid) return;
    const teacherScopeKey = isTeacher
      ? `teacher_${(adminMember?.allowedSubjects || []).join(',')}_${(adminMember?.allowedGrades || []).join(',')}`
      : `student_${studentGradeId}`;
    if (catalogLoadedKeyRef.current === teacherScopeKey) return;
    catalogLoadedKeyRef.current = teacherScopeKey;

    void (async () => {
      try {
        const [libSnap, examSnap] = await Promise.all([
          isTeacher
            ? getDocs(query(collection(db, 'libraryItems'), limit(30)))
            : getDocs(
                query(
                  collection(db, 'libraryItems'),
                  where('gradeId', '==', studentGradeId),
                  limit(20),
                ),
              ),
          getDocs(
            query(collection(db, 'exams'), where('isPublished', '==', true), limit(40)),
          ),
        ]);

        const allowedGrades = isTeacher && adminMember?.allowedGrades?.length ? new Set(adminMember.allowedGrades) : null;
        const allowedSubjects = isTeacher && adminMember?.allowedSubjects?.length
          ? adminMember.allowedSubjects.map((s) => s.trim())
          : null;

        const matchesTeacherScope = (itemGrade: number, itemSubj?: string) => {
          if (allowedGrades && !allowedGrades.has(itemGrade)) return false;
          if (allowedSubjects && itemSubj && !allowedSubjects.some((s) => itemSubj.includes(s) || s.includes(itemSubj))) {
            return false;
          }
          return true;
        };

        const libLines = libSnap.docs
          .map((d) => d.data() as LibraryItem)
          .filter((item) => (isTeacher ? matchesTeacherScope(item.gradeId, item.subject) : true))
          .slice(0, 15)
          .map((item) => `- [${getCategoryLabel(item.category)}] ${item.subject || ''} (${getGradeName(item.gradeId)}): ${item.title}`);

        const examLines = examSnap.docs
          .map((d) => d.data() as Exam)
          .filter((e) => (isTeacher ? matchesTeacherScope(e.gradeId, e.subject) : e.gradeId === studentGradeId))
          .slice(0, 15)
          .map((e) => `- [${getExamTypeLabel(e.examType)}] ${e.subject || ''} (${getGradeName(e.gradeId)}): ${e.title} (${e.durationMinutes} دقيقة)`);

        const parts: string[] = [];
        if (libLines.length > 0) {
          parts.push(`ملفات المكتبة:\n${libLines.join('\n')}`);
        }
        if (examLines.length > 0) {
          parts.push(`الامتحانات المنشورة:\n${examLines.join('\n')}`);
        }
        setCatalogSummary(parts.join('\n\n'));
      } catch {
        // Non-blocking: AI still has server-verified role/subjects/grade info
      }
    })();
  }, [isOpen, isAdmin, isTeacher, userUid, studentGradeId, adminMember?.allowedGrades, adminMember?.allowedSubjects]);

  // Auto-scroll to latest message
  const activeMessages = isAdmin ? adminMessages : studentMessages;
  useEffect(() => {
    if (!isOpen) return;
    messagesEndRef.current?.scrollIntoView({behavior: 'smooth'});
  }, [isOpen, activeMessages.length, sending, selectedStudentUid, activeUnifiedThreadId, chatSection]);

  // Compute section unread counts and combined launcher badge count
  const supportUnreadCount = useMemo(() => {
    if (!isAdmin) return studentChat?.unreadForStudent ?? 0;
    const unreadSum = adminChats.reduce((acc, c) => acc + (c.unreadForAdmin || 0), 0);
    if (unreadSum > 0) return unreadSum;
    return adminChats.filter((c) => c.status === 'waiting_admin').length;
  }, [isAdmin, studentChat?.unreadForStudent, adminChats]);

  const libraryUnreadCount = useMemo(() => {
    if (isAdmin) {
      return libraryThreads.reduce(
        (acc, t) => acc + (t.userUid === userUid ? t.unreadForUser || 0 : t.unreadForLibrary || 0),
        0,
      );
    }
    return libraryThreads.reduce((acc, t) => acc + (t.unreadForUser || 0), 0);
  }, [isAdmin, libraryThreads, userUid]);

  const badgeCount = supportUnreadCount + libraryUnreadCount + teacherStudentUnreadCount;

  // Filtered & sorted admin conversation list
  const filteredAdminChats = useMemo(() => {
    const q = adminSearch.trim().toLowerCase();
    return adminChats.filter((c) => {
      if (adminFilter === 'waiting' && c.status !== 'waiting_admin') return false;
      if (adminFilter === 'active' && c.status !== 'admin_active') return false;
      if (q) {
        const hay = `${c.studentName} ${c.studentEmail} ${c.lastMessageText} ${getGradeShort(c.gradeId)}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [adminChats, adminFilter, adminSearch]);

  const adminWaitingCount = useMemo(
    () => adminChats.filter((c) => c.status === 'waiting_admin').length,
    [adminChats],
  );

  // Append a message helper
  const appendMessage = useCallback(
    async (
      chatUid: string,
      sender: SupportChatMessageSender,
      senderName: string,
      text: string,
      opts?: {senderUid?: string; senderPhotoURL?: string},
    ) => {
      const msgRef = doc(collection(db, 'supportChats', chatUid, 'messages'));
      const payload: Record<string, unknown> = {
        sender,
        senderName: senderName.trim().slice(0, 100) || 'مستخدم',
        text: text.trim().slice(0, 2000),
        createdAt: serverTimestamp(),
      };
      if (opts?.senderUid) payload.senderUid = opts.senderUid;
      const cleanPhoto = (opts?.senderPhotoURL || '').trim().slice(0, 500);
      if (cleanPhoto) payload.senderPhotoURL = cleanPhoto;
      await setDoc(msgRef, payload);
    },
    [],
  );

  // Student explicit handoff to administration
  const handleRequestAdminHandoff = useCallback(async () => {
    if (!user || isAdmin || sending) return;
    if (!user.emailVerified) {
      showToast('يرجى توثيق بريدك الإلكتروني أولًا لإرسال رسالة.', 'error');
      return;
    }
    const currentStatus = studentChat?.status;
    if (currentStatus === 'waiting_admin' || currentStatus === 'admin_active') return;

    setSending(true);
    try {
      const chatRef = doc(db, 'supportChats', user.uid);
      if (!studentChat) {
        await setDoc(chatRef, {
          studentUid: user.uid,
          studentName: studentNameClean,
          studentEmail: studentEmailClean,
          ...(studentPhotoClean ? {studentPhotoURL: studentPhotoClean} : {}),
          gradeId: studentGradeId,
          status: 'waiting_admin',
          lastMessageText: FALLBACK_HANDOFF_TEXT.slice(0, 300),
          lastMessageSender: 'system',
          lastMessageAt: serverTimestamp(),
          unreadForAdmin: 1,
          unreadForStudent: 0,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }
      await appendMessage(user.uid, 'system', 'إشعار النظام', FALLBACK_HANDOFF_TEXT);
      await updateDoc(chatRef, {
        studentName: studentNameClean,
        studentEmail: studentEmailClean,
        ...(studentPhotoClean ? {studentPhotoURL: studentPhotoClean} : {}),
        gradeId: studentGradeId,
        status: 'waiting_admin',
        lastMessageText: FALLBACK_HANDOFF_TEXT.slice(0, 300),
        lastMessageSender: 'system',
        lastMessageAt: serverTimestamp(),
        unreadForAdmin: Math.min(10000, (studentChat?.unreadForAdmin || 0) + 1),
        updatedAt: serverTimestamp(),
      });
      triggerPushToAdmin({
        title: `طلب تواصل مع الإدارة: ${studentNameClean}`,
        body: `${getGradeShort(studentGradeId)} — ينتظر رد الإدارة في المحادثة.`,
        tag: `admin-handoff-${user.uid}-${Date.now()}`,
        url: '/admin',
      });
    } catch {
      showToast('تعذر تحويل المحادثة حاليًا. حاول مرة أخرى.', 'error');
    } finally {
      setSending(false);
    }
  }, [
    user,
    isAdmin,
    sending,
    studentChat,
    studentNameClean,
    studentEmailClean,
    studentPhotoClean,
    studentGradeId,
    appendMessage,
    showToast,
  ]);

  // Student send message
  const handleStudentSend = useCallback(async () => {
    const cleanText = draft.trim().slice(0, 1200);
    if (!cleanText || !user || sending) return;
    if (!user.emailVerified) {
      showToast('يرجى توثيق بريدك الإلكتروني أولًا لإرسال رسالة.', 'error');
      return;
    }

    setSending(true);
    setDraft('');
    const chatRef = doc(db, 'supportChats', user.uid);
    const prevStatus: SupportChatStatus = studentChat?.status || 'ai';
    const isHandedOff = prevStatus === 'waiting_admin' || prevStatus === 'admin_active';
    const prevUnreadAdmin = studentChat?.unreadForAdmin || 0;

    try {
      if (!studentChat) {
        await setDoc(chatRef, {
          studentUid: user.uid,
          studentName: studentNameClean,
          studentEmail: studentEmailClean,
          ...(studentPhotoClean ? {studentPhotoURL: studentPhotoClean} : {}),
          gradeId: studentGradeId,
          status: 'ai',
          lastMessageText: cleanText.slice(0, 300),
          lastMessageSender: 'student',
          lastMessageAt: serverTimestamp(),
          unreadForAdmin: 0,
          unreadForStudent: 0,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }

      // 1. Permanently store the student's message
      await appendMessage(user.uid, 'student', studentNameClean, cleanText, {
        senderUid: user.uid,
        senderPhotoURL: studentPhotoClean,
      });

      // Update preview immediately while AI evaluates (preserve admin handoff status if active)
      await updateDoc(chatRef, {
        studentName: studentNameClean,
        studentEmail: studentEmailClean,
        ...(studentPhotoClean ? {studentPhotoURL: studentPhotoClean} : {}),
        gradeId: studentGradeId,
        status: isHandedOff ? prevStatus : 'ai',
        lastMessageText: cleanText.slice(0, 300),
        lastMessageSender: 'student',
        lastMessageAt: serverTimestamp(),
        unreadForStudent: 0,
        studentLastReadAt: serverTimestamp(),
        ...(isHandedOff ? {unreadForAdmin: Math.min(10000, prevUnreadAdmin + 1)} : {}),
        updatedAt: serverTimestamp(),
      });
      if (isHandedOff) {
        triggerPushToAdmin({
          title: `رسالة جديدة من: ${studentNameClean}`,
          body: `${getGradeShort(studentGradeId)} · ${cleanText.slice(0, 120)}`,
          tag: `admin-chat-${user.uid}-${Date.now()}`,
          url: '/admin',
        });
      }

      // 3. Call server-side platform-scoped AI assistant
      const historyPayload = studentMessages.slice(-8).map((m) => ({
        sender: m.sender,
        text: m.text.slice(0, 350),
      }));

      let mode: 'ai' | 'handoff' = 'handoff';
      let replyText = FALLBACK_HANDOFF_TEXT;

      try {
        const res = await authedFetch('/api/chat-assistant', {
          method: 'POST',
          headers: {'Content-Type': 'application/json'},
          body: JSON.stringify({
            message: cleanText,
            ...(isTeacher ? {} : {gradeName: getGradeName(studentGradeId)}),
            subjects: activeSubjectNames,
            history: historyPayload,
            catalogSummary,
          }),
        });
        const data = (await res.json()) as {
          ok?: boolean;
          mode?: string;
          reply?: string;
          error?: string;
        };
        if (res.ok && data.ok) {
          mode = data.mode === 'ai' ? 'ai' : 'handoff';
          replyText = String(data.reply || FALLBACK_HANDOFF_TEXT).trim().slice(0, 1500);
        } else if (data.error) {
          replyText = `${data.error} ${FALLBACK_HANDOFF_TEXT}`;
        }
      } catch {
        mode = 'handoff';
        replyText = FALLBACK_HANDOFF_TEXT;
      }

      if (mode === 'ai') {
        await appendMessage(user.uid, 'ai', 'مساعد المنصة الذكي', replyText);
        await updateDoc(chatRef, {
          status: isHandedOff ? prevStatus : 'ai',
          lastMessageText: replyText.slice(0, 300),
          lastMessageSender: 'ai',
          lastMessageAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      } else {
        await appendMessage(user.uid, 'system', 'إشعار النظام', replyText);
        await updateDoc(chatRef, {
          status: 'waiting_admin',
          lastMessageText: replyText.slice(0, 300),
          lastMessageSender: 'system',
          lastMessageAt: serverTimestamp(),
          unreadForAdmin: Math.min(10000, prevUnreadAdmin + 1),
          updatedAt: serverTimestamp(),
        });
        triggerPushToAdmin({
          title: `طلب تواصل مع الإدارة: ${studentNameClean}`,
          body: `${getGradeShort(studentGradeId)} · ${cleanText.slice(0, 120)}`,
          tag: `admin-handoff-${user.uid}-${Date.now()}`,
          url: '/admin',
        });
      }
    } catch (err) {
      console.error('Support chat send error:', err);
      showToast('تعذر إرسال الرسالة. تأكد من الاتصال بالإنترنت.', 'error');
    } finally {
      setSending(false);
    }
  }, [
    draft,
    user,
    isTeacher,
    sending,
    studentChat,
    studentNameClean,
    studentEmailClean,
    studentPhotoClean,
    studentGradeId,
    studentMessages,
    activeSubjectNames,
    catalogSummary,
    appendMessage,
    showToast,
  ]);

  // Admin send reply (or initiate brand-new direct chat thread)
  const handleAdminSend = useCallback(async () => {
    const cleanText = draft.trim().slice(0, 1800);
    if (!cleanText || !user || !isFullAdmin || !selectedStudentUid || sending) return;

    setSending(true);
    setDraft('');
    const prevUnreadStudent = selectedAdminChat?.unreadForStudent || 0;
    const directInfo =
      pendingDirectTarget?.uid === selectedStudentUid ? pendingDirectTarget : null;

    try {
      if (!selectedAdminChat) {
        const cleanTargetName = (directInfo?.name || 'مستخدم').trim().slice(0, 100) || 'مستخدم';
        const cleanTargetEmail = (directInfo?.email || '').trim().slice(0, 160);
        const cleanTargetPhoto = (directInfo?.photoURL || '').trim().slice(0, 500);
        const safeGradeId = isSupportedGrade(directInfo?.gradeId ?? 0) ? directInfo!.gradeId! : 4;
        await setDoc(doc(db, 'supportChats', selectedStudentUid), {
          studentUid: selectedStudentUid,
          studentName: cleanTargetName,
          studentEmail: cleanTargetEmail,
          ...(cleanTargetPhoto ? {studentPhotoURL: cleanTargetPhoto} : {}),
          gradeId: safeGradeId,
          status: 'admin_active',
          lastMessageText: cleanText.slice(0, 300),
          lastMessageSender: 'admin',
          lastMessageAt: serverTimestamp(),
          unreadForAdmin: 0,
          unreadForStudent: 1,
          adminLastReadAt: serverTimestamp(),
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
        await appendMessage(selectedStudentUid, 'admin', adminNameClean, cleanText, {
          senderUid: user.uid,
          senderPhotoURL: adminPhotoClean,
        });
        setPendingDirectTarget((prev) => (prev?.uid === selectedStudentUid ? null : prev));
      } else {
        await appendMessage(selectedStudentUid, 'admin', adminNameClean, cleanText, {
          senderUid: user.uid,
          senderPhotoURL: adminPhotoClean,
        });
        await updateDoc(doc(db, 'supportChats', selectedStudentUid), {
          status: 'admin_active',
          lastMessageText: cleanText.slice(0, 300),
          lastMessageSender: 'admin',
          lastMessageAt: serverTimestamp(),
          unreadForAdmin: 0,
          unreadForStudent: Math.min(10000, prevUnreadStudent + 1),
          adminLastReadAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }
      triggerPushToStudents({
        target: 'student',
        targetUid: selectedStudentUid,
        title: `رسالة جديدة من ${adminNameClean}`,
        body: cleanText.slice(0, 140),
        tag: `student-admin-reply-${Date.now()}`,
        url: '/',
      });
    } catch {
      setDraft(cleanText);
      showToast('تعذر إرسال الرسالة. تأكد من صلاحيات الإدارة.', 'error');
    } finally {
      setSending(false);
    }
  }, [
    draft,
    user,
    isFullAdmin,
    selectedStudentUid,
    selectedAdminChat,
    pendingDirectTarget,
    sending,
    adminNameClean,
    adminPhotoClean,
    appendMessage,
    showToast,
  ]);

  // Admin resolve & re-enable AI assistant for student
  const handleAdminResolve = useCallback(async () => {
    if (!user || !isFullAdmin || !selectedStudentUid || !selectedAdminChat || resolving) return;
    setResolving(true);
    const resolveNotice =
      'تم حل استفسارك بواسطة الإدارة، ويمكنك الآن سؤال مساعد المنصة الذكي مجددًا في أي وقت.';
    try {
      await appendMessage(selectedStudentUid, 'system', 'إدارة المنصة', resolveNotice);
      await updateDoc(doc(db, 'supportChats', selectedStudentUid), {
        status: 'resolved',
        lastMessageText: resolveNotice.slice(0, 300),
        lastMessageSender: 'system',
        lastMessageAt: serverTimestamp(),
        unreadForAdmin: 0,
        unreadForStudent: Math.min(10000, (selectedAdminChat.unreadForStudent || 0) + 1),
        updatedAt: serverTimestamp(),
      });
      showToast('تم إنهاء الطلب وإعادة تفعيل المساعد الذكي للطالب', 'success');
    } catch {
      showToast('تعذر تحديث حالة المحادثة.', 'error');
    } finally {
      setResolving(false);
    }
  }, [user, isFullAdmin, selectedStudentUid, selectedAdminChat, resolving, appendMessage, showToast]);

  // Admin permanent delete of a support chat thread + all its messages
  const handleConfirmDeleteChat = useCallback(async () => {
    if (!user || !isFullAdmin || !chatToDelete || deletingChat) return;
    setDeletingChat(true);
    const target = chatToDelete;
    try {
      await deleteChatThreadWithMessages('supportChats', target.uid);
      if (selectedStudentUid === target.uid) {
        setSelectedStudentUid(null);
        setPendingDirectTarget(null);
        setAdminMessages([]);
      }
      setAdminChats((prev) => prev.filter((c) => c.studentUid !== target.uid));
      setChatToDelete(null);
      showToast(`تم حذف المحادثة مع ${target.name} نهائيًا`, 'success');
    } catch (err) {
      console.error('Delete support chat error:', err);
      showToast('تعذر حذف المحادثة. تأكد من صلاحيات الإدارة.', 'error');
    } finally {
      setDeletingChat(false);
    }
  }, [user, isFullAdmin, chatToDelete, deletingChat, selectedStudentUid, showToast]);

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      if (isAdmin) void handleAdminSend();
      else void handleStudentSend();
    }
  };

  const lastOutgoingStudentMsgId = useMemo(() => {
    for (let i = studentMessages.length - 1; i >= 0; i--) {
      if (studentMessages[i].sender === 'student') return studentMessages[i].id;
    }
    return null;
  }, [studentMessages]);

  const lastOutgoingAdminMsgId = useMemo(() => {
    for (let i = adminMessages.length - 1; i >= 0; i--) {
      if (adminMessages[i].sender === 'admin') return adminMessages[i].id;
    }
    return null;
  }, [adminMessages]);

  // Never render for logged-out guests or during an active timed exam
  if (!authReady || !user || isOnActiveExam) {
    return null;
  }

  // Locate where admin first joined so admin clearly sees the preserved student↔AI history above it
  const firstAdminMsgIndex = isAdmin ? adminMessages.findIndex((m) => m.sender === 'admin') : -1;

  const renderReceiptStatus = (
    msgMs: number,
    seen: boolean,
    variant: 'blue' | 'emerald',
    isLatestOutgoing: boolean,
  ) => {
    if (!msgMs) {
      return (
        <span className="inline-flex items-center gap-0.5 text-white/65" title="جاري الإرسال">
          <Clock className="h-3 w-3" />
          {isLatestOutgoing && <span className="text-[10px]">جاري الإرسال</span>}
        </span>
      );
    }
    if (seen) {
      return (
        <span
          className={`inline-flex items-center gap-0.5 font-semibold ${
            variant === 'blue' ? 'text-[#7DD3FC]' : 'text-[#67E8F9]'
          }`}
          title="تمت القراءة"
        >
          <CheckCheck className="h-4 w-4" strokeWidth={2.5} />
          {isLatestOutgoing && <span className="text-[10px]">تمت القراءة</span>}
        </span>
      );
    }
    return (
      <span className="inline-flex items-center gap-0.5 text-white/75" title="تم الإرسال">
        <Check className="h-3.5 w-3.5" strokeWidth={2.25} />
        {isLatestOutgoing && <span className="text-[10px]">تم الإرسال</span>}
      </span>
    );
  };

  const renderMessageBubble = (msg: SupportChatMessage, idx: number, perspective: 'student' | 'admin') => {
    const showHandoffDivider =
      perspective === 'admin' && idx === firstAdminMsgIndex && firstAdminMsgIndex > 0;

    let bubbleContent: React.ReactNode;
    if (msg.sender === 'system') {
      bubbleContent = (
        <div className="my-2 flex justify-center">
          <div className="max-w-[92%] rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-center text-xs leading-relaxed text-amber-900 dark:border-amber-800/60 dark:bg-amber-950/50 dark:text-amber-200">
            <p className="whitespace-pre-wrap">{msg.text}</p>
            <span className="mt-1 block text-[10px] opacity-70">{formatTimeShort(msg.createdAt)}</span>
          </div>
        </div>
      );
    } else {
      const isMine =
        (perspective === 'student' && msg.sender === 'student') ||
        (perspective === 'admin' && msg.sender === 'admin');

      if (msg.sender === 'student') {
        const msgMs = tsToMs(msg.createdAt);
        const adminReadMs = tsToMs(studentChat?.adminLastReadAt);
        const seenByAdmin = isMine && msgMs > 0 && adminReadMs >= msgMs;
        bubbleContent = (
          <div className={`flex ${isMine ? 'justify-start' : 'justify-end'}`}>
            <div
              className={`max-w-[82%] rounded-2xl px-3.5 py-2.5 text-sm leading-relaxed shadow-xs ${
                isMine
                  ? 'rounded-tr-sm bg-[#0B57D0] text-white'
                  : 'rounded-tl-sm border border-slate-200 bg-white text-slate-900 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100'
              }`}
            >
              {!isMine && (
                <div className="mb-1 flex items-center gap-1.5 text-[11px] font-semibold text-blue-700 dark:text-blue-400">
                  <UserAvatar
                    name={msg.senderName}
                    photoURL={msg.senderPhotoURL || selectedAdminChat?.studentPhotoURL || presenceMap[selectedAdminChat?.studentUid || '']?.photoURL}
                    size="xs"
                  />
                  <span>{msg.senderName}</span>
                </div>
              )}
              <p className="whitespace-pre-wrap break-words">{msg.text}</p>
              <span
                className={`mt-1 flex items-center gap-1.5 text-[10px] ${
                  isMine ? 'text-blue-100' : 'text-slate-400 dark:text-slate-500'
                }`}
              >
                <span>{formatTimeShort(msg.createdAt)}</span>
                {isMine &&
                  renderReceiptStatus(msgMs, seenByAdmin, 'blue', msg.id === lastOutgoingStudentMsgId)}
              </span>
            </div>
          </div>
        );
      } else if (msg.sender === 'ai') {
        bubbleContent = (
          <div className="flex justify-end">
            <div className="max-w-[85%] rounded-2xl rounded-tl-sm border border-blue-200/80 bg-blue-50/70 px-3.5 py-2.5 text-sm leading-relaxed text-slate-900 dark:border-blue-800/60 dark:bg-blue-950/35 dark:text-slate-100">
              <div className="mb-1 flex items-center gap-1 text-[11px] font-semibold text-[#0B57D0] dark:text-blue-400">
                <Sparkles className="h-3 w-3" />
                <span>مساعد المنصة الذكي (AI)</span>
              </div>
              <p className="whitespace-pre-wrap break-words">{msg.text}</p>
              <span className="mt-1 block text-[10px] text-slate-500 dark:text-slate-400">
                {formatTimeShort(msg.createdAt)}
              </span>
            </div>
          </div>
        );
      } else {
        // admin
        const msgMs = tsToMs(msg.createdAt);
        const studentReadMs = tsToMs(selectedAdminChat?.studentLastReadAt);
        const seenByStudent = isMine && msgMs > 0 && studentReadMs >= msgMs;
        const resolvedAdminName = isMine
          ? `${adminNameClean} (أنت)`
          : adminPresence?.displayName && (!msg.senderUid || msg.senderUid === adminPresence.adminUid)
            ? adminPresence.displayName
            : msg.senderName || 'إدارة المنصة';
        const resolvedAdminPhoto = isMine
          ? adminPhotoClean
          : msg.senderPhotoURL ||
            (adminPresence?.photoURL && (!msg.senderUid || msg.senderUid === adminPresence.adminUid)
              ? adminPresence.photoURL
              : '');
        bubbleContent = (
          <div className={`flex ${isMine ? 'justify-start' : 'justify-end'}`}>
            <div
              className={`max-w-[85%] rounded-2xl px-3.5 py-2.5 text-sm leading-relaxed shadow-xs ${
                isMine
                  ? 'rounded-tr-sm bg-emerald-700 text-white'
                  : 'rounded-tl-sm border border-emerald-200 bg-emerald-50 text-slate-900 dark:border-emerald-800/70 dark:bg-emerald-950/40 dark:text-slate-100'
              }`}
            >
              <div
                className={`mb-1 flex items-center gap-1.5 text-[11px] font-semibold ${
                  isMine ? 'text-emerald-100' : 'text-emerald-700 dark:text-emerald-400'
                }`}
              >
                <UserAvatar name={isMine ? adminNameClean : resolvedAdminName} photoURL={resolvedAdminPhoto} size="xs" />
                <span>{resolvedAdminName}</span>
              </div>
              <p className="whitespace-pre-wrap break-words">{msg.text}</p>
              <span
                className={`mt-1 flex items-center gap-1.5 text-[10px] ${
                  isMine ? 'text-emerald-100' : 'text-slate-500 dark:text-slate-400'
                }`}
              >
                <span>{formatTimeShort(msg.createdAt)}</span>
                {isMine &&
                  renderReceiptStatus(msgMs, seenByStudent, 'emerald', msg.id === lastOutgoingAdminMsgId)}
              </span>
            </div>
          </div>
        );
      }
    }

    return (
      <React.Fragment key={msg.id}>
        {showHandoffDivider && (
          <div className="my-3 flex items-center gap-2 text-[11px] font-medium text-emerald-700 dark:text-emerald-400">
            <span className="h-px flex-1 bg-emerald-200 dark:bg-emerald-900" />
            <span>بداية رد الإدارة (المحادثة السابقة مع AI محفوظة أعلاه)</span>
            <span className="h-px flex-1 bg-emerald-200 dark:bg-emerald-900" />
          </div>
        )}
        {bubbleContent}
      </React.Fragment>
    );
  };

  return (
    <div
      className={`fixed z-40 flex flex-col items-end gap-3 transition-[bottom] duration-250 ease-out ${
        isOpen
          ? 'inset-0 z-50 sm:inset-auto sm:bottom-4 lg:bottom-5 sm:right-5 sm:max-w-[calc(100vw-1.5rem)]'
          : 'bottom-[calc(1rem+var(--mobile-nav-bottom-offset,0px))] lg:bottom-5 right-3 sm:right-5 max-w-[calc(100vw-1.5rem)]'
      }`}
      dir="rtl"
    >
      {isOpen && (
        <div
          style={mobileViewportStyle}
          className="fixed inset-0 z-50 flex flex-col overflow-hidden bg-white shadow-2xl dark:bg-slate-900 h-[100dvh] w-full rounded-none border-0 sm:static sm:z-auto sm:rounded-2xl sm:border sm:border-slate-200 dark:sm:border-slate-800 sm:max-w-[calc(100vw-1.5rem)] sm:h-[590px] sm:max-h-[82vh] sm:w-[760px]"
        >
          {/* Header */}
          <div className="flex items-center justify-between gap-3 border-b border-slate-200 bg-[#0B57D0] px-4 py-3 text-white dark:border-slate-800">
            <div className="flex min-w-0 items-center gap-2.5">
              {isAdmin ? (
                <UserAvatar name={adminNameClean} photoURL={adminPhotoClean} size="md" ringClassName="ring-2 ring-white/30" />
              ) : adminPresence?.photoURL || adminPresence?.displayName ? (
                <UserAvatar
                  name={adminPresence.displayName || 'الإدارة'}
                  photoURL={adminPresence.photoURL}
                  size="md"
                  ringClassName="ring-2 ring-white/30"
                />
              ) : (
                <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-white/15">
                  <Sparkles className="h-5 w-5" />
                </div>
              )}
              <div className="min-w-0">
                <h2 className="truncate text-sm font-bold">
                  {isAdmin
                    ? 'مركز محادثات الطلاب والإدارة'
                    : isTeacher
                      ? 'مركز المحادثات (الإدارة والطلاب)'
                      : 'مركز المحادثات (الإدارة والمعلمون)'}
                </h2>
                <p className="truncate text-[11px] text-blue-100 flex items-center gap-1.5">
                  {isAdmin ? (
                    `${adminChats.length} محادثة محفوظة${adminWaitingCount > 0 ? ` • ${adminWaitingCount} بانتظار الرد` : ''}`
                  ) : (
                    <>
                      <span
                        className={`inline-block h-2 w-2 shrink-0 rounded-full ${
                          isUserOnlineNow(adminPresence?.isOnline, adminPresence?.lastSeenAt, nowTick)
                            ? 'bg-emerald-300 animate-pulse'
                            : 'bg-slate-300/80'
                        }`}
                      />
                      <span className="truncate">
                        {(() => {
                          const labelName = adminPresence?.displayName || 'الإدارة';
                          if (isUserOnlineNow(adminPresence?.isOnline, adminPresence?.lastSeenAt, nowTick)) {
                            return `${labelName} متاح الآن`;
                          }
                          if (adminPresence?.lastSeenAt) {
                            return `${labelName}: ${formatLastSeenArabic(adminPresence.lastSeenAt, nowTick)}`;
                          }
                          return `${labelName} غير متصل حاليًا`;
                        })()}
                      </span>
                    </>
                  )}
                </p>
              </div>
            </div>

            <div className="flex shrink-0 items-center gap-1">
              {notifPerm !== 'unsupported' && (
                <button
                  type="button"
                  onClick={() => {
                    void (async () => {
                      const next = await requestNotificationPermission();
                      setNotifPerm(next);
                      if (next === 'granted') {
                        const role: 'student' | 'admin' | 'viewer' = isFullAdmin
                          ? 'admin'
                          : isAdmin
                            ? 'viewer'
                            : 'student';
                        const pushRes = await subscribeToWebPush({
                          uid: user.uid,
                          role,
                          gradeId: role === 'student' ? studentGradeId : undefined,
                        });
                        if (pushRes.ok) {
                          showToast('تم تفعيل إشعارات الخلفية والجهاز بنجاح', 'success');
                        } else if (pushRes.reason === 'not_configured') {
                          showToast('تم تفعيل الإشعارات الفورية (مفاتيح Web Push للخلفية غير مضافة على الخادم بعد).', 'info');
                        } else {
                          showToast('تم تفعيل إشعارات الجهاز بنجاح', 'success');
                        }
                        void showAppNotification({
                          title: 'منصة المذاكرة',
                          body: isAdmin
                            ? 'ستصلك تنبيهات فورية عند رسائل الطلاب ومواعيد الامتحانات.'
                            : 'ستصلك تنبيهات فورية عند رد الإدارة أو بدء الامتحانات المؤقتة.',
                          tag: 'notif-test',
                        });
                      } else if (next === 'denied') {
                        showToast('الإشعارات محظورة من إعدادات المتصفح — يمكنك تفعيلها من إعدادات الموقع.', 'error');
                      }
                    })();
                  }}
                  className="rounded-lg p-1.5 text-white/85 transition hover:bg-white/15 hover:text-white"
                  title={
                    notifPerm === 'granted'
                      ? 'إشعارات الجهاز مفعّلة'
                      : notifPerm === 'denied'
                        ? 'الإشعارات محظورة من المتصفح'
                        : 'تفعيل إشعارات الجهاز'
                  }
                  aria-label="تفعيل إشعارات الجهاز"
                >
                  {notifPerm === 'granted' ? (
                    <Bell className="h-4.5 w-4.5 text-emerald-200" />
                  ) : (
                    <BellOff className="h-4.5 w-4.5" />
                  )}
                </button>
              )}

              <button
                type="button"
                onClick={() => setIsOpen(false)}
                className="rounded-lg p-1.5 text-white/85 transition hover:bg-white/15 hover:text-white"
                aria-label="إغلاق المحادثة"
              >
                <X className="h-5 w-5" />
              </button>
            </div>
          </div>

          {/* Unified Chat Category Switcher: 3 tabs for Admin, 2 merged tabs for Teacher & Student */}
          {isAdmin ? (
            <div className="grid grid-cols-3 border-b border-slate-200 bg-slate-50 dark:border-slate-800 dark:bg-slate-950/70 shrink-0">
              <button
                type="button"
                onClick={() => setChatSection('support')}
                className={`flex items-center justify-center gap-1 py-2.5 px-1.5 text-[11px] sm:text-xs font-bold border-b-2 transition cursor-pointer ${
                  chatSection === 'support'
                    ? 'border-[#0B57D0] text-[#0B57D0] bg-white dark:bg-slate-900 dark:text-blue-400'
                    : 'border-transparent text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                }`}
              >
                <MessageCircle className="h-3.5 w-3.5 shrink-0" />
                <span className="truncate">الدعم</span>
                {supportUnreadCount > 0 && (
                  <span className="inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-red-500 px-1 text-[9.5px] font-bold font-mono text-white shrink-0">
                    {supportUnreadCount > 99 ? '99+' : supportUnreadCount}
                  </span>
                )}
              </button>
              <button
                type="button"
                onClick={() => setChatSection('teacher_student')}
                className={`flex items-center justify-center gap-1 py-2.5 px-1.5 text-[11px] sm:text-xs font-bold border-b-2 transition cursor-pointer ${
                  chatSection === 'teacher_student'
                    ? 'border-[#0B57D0] text-[#0B57D0] bg-white dark:bg-slate-900 dark:text-blue-400'
                    : 'border-transparent text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                }`}
              >
                <GraduationCap className="h-3.5 w-3.5 shrink-0" />
                <span className="truncate">المعلم/الطالب</span>
                {teacherStudentUnreadCount > 0 && (
                  <span className="inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-red-500 px-1 text-[9.5px] font-bold font-mono text-white shrink-0">
                    {teacherStudentUnreadCount > 99 ? '99+' : teacherStudentUnreadCount}
                  </span>
                )}
              </button>
              <button
                type="button"
                onClick={() => setChatSection('libraries')}
                className={`flex items-center justify-center gap-1 py-2.5 px-1.5 text-[11px] sm:text-xs font-bold border-b-2 transition cursor-pointer ${
                  chatSection === 'libraries'
                    ? 'border-[#0B57D0] text-[#0B57D0] bg-white dark:bg-slate-900 dark:text-blue-400'
                    : 'border-transparent text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                }`}
              >
                <Store className="h-3.5 w-3.5 shrink-0" />
                <span className="truncate">المكتبات</span>
                {libraryUnreadCount > 0 && (
                  <span className="inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-red-500 px-1 text-[9.5px] font-bold font-mono text-white shrink-0">
                    {libraryUnreadCount > 99 ? '99+' : libraryUnreadCount}
                  </span>
                )}
              </button>
            </div>
          ) : (
            <div className="grid grid-cols-2 border-b border-slate-200 bg-slate-50 dark:border-slate-800 dark:bg-slate-950/70 shrink-0">
              <button
                type="button"
                onClick={() => setChatSection('support')}
                className={`flex items-center justify-center gap-1.5 py-2.5 px-2 text-xs font-bold border-b-2 transition cursor-pointer ${
                  chatSection !== 'libraries'
                    ? 'border-[#0B57D0] text-[#0B57D0] bg-white dark:bg-slate-900 dark:text-blue-400'
                    : 'border-transparent text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                }`}
              >
                <MessageCircle className="h-3.5 w-3.5 shrink-0" />
                <span className="truncate">{isTeacher ? 'الإدارة والطلاب' : 'الإدارة والمعلمون'}</span>
                {supportUnreadCount + teacherStudentUnreadCount > 0 && (
                  <span className="inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-red-500 px-1 text-[9.5px] font-bold font-mono text-white shrink-0">
                    {supportUnreadCount + teacherStudentUnreadCount > 99
                      ? '99+'
                      : supportUnreadCount + teacherStudentUnreadCount}
                  </span>
                )}
              </button>
              <button
                type="button"
                onClick={() => setChatSection('libraries')}
                className={`flex items-center justify-center gap-1.5 py-2.5 px-2 text-xs font-bold border-b-2 transition cursor-pointer ${
                  chatSection === 'libraries'
                    ? 'border-[#0B57D0] text-[#0B57D0] bg-white dark:bg-slate-900 dark:text-blue-400'
                    : 'border-transparent text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                }`}
              >
                <Store className="h-3.5 w-3.5 shrink-0" />
                <span className="truncate">المكتبات</span>
                {libraryUnreadCount > 0 && (
                  <span className="inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-red-500 px-1 text-[9.5px] font-bold font-mono text-white shrink-0">
                    {libraryUnreadCount > 99 ? '99+' : libraryUnreadCount}
                  </span>
                )}
              </button>
            </div>
          )}

          {/* Body: Libraries unified inbox, Teacher-Student direct chat (Admin), OR Admin/Unified Student-Teacher view */}
          {isAdmin && chatSection === 'teacher_student' ? (
            <div className="flex min-h-0 flex-1 overflow-hidden">
              <TeacherStudentChatsPanel
                externalTarget={teacherStudentTarget}
                onExternalTargetConsumed={() => setTeacherStudentTarget(null)}
                onUnreadChange={setTeacherStudentUnreadCount}
              />
            </div>
          ) : chatSection === 'libraries' ? (
            <div className="flex min-h-0 flex-1 overflow-hidden">
              {isAdmin ? (
                <AdminLibraryChatsPanel
                  threads={libraryThreads}
                  actorUid={user.uid}
                  actorName={adminNameClean}
                  isFullAdmin={isFullAdmin}
                  canReply={isFullAdmin}
                  initialThreadId={activeLibraryThreadId}
                  layout="floating"
                  showToast={showToast}
                />
              ) : (
                <UserLibraryChatsPanel
                  threads={libraryThreads}
                  selectedThreadId={activeLibraryThreadId}
                  pendingLibrary={pendingLibraryTarget}
                  onSelectThreadId={setActiveLibraryThreadId}
                  onClearPendingLibrary={() => setPendingLibraryTarget(null)}
                />
              )}
            </div>
          ) : isAdmin ? (
            <div className="flex min-h-0 flex-1 overflow-hidden">
              {/* Conversations list pane */}
              <aside
                className={`flex flex-col border-l border-slate-200 bg-slate-50 dark:border-slate-800 dark:bg-slate-950/60 ${
                  selectedStudentUid ? 'hidden sm:flex sm:w-[275px] sm:shrink-0' : 'flex w-full sm:w-[275px] sm:shrink-0'
                }`}
              >
                <div className="border-b border-slate-200 p-2.5 dark:border-slate-800">
                  <div className="relative">
                    <Search className="pointer-events-none absolute right-2.5 top-2.5 h-3.5 w-3.5 text-slate-400" />
                    <input
                      type="text"
                      value={adminSearch}
                      onChange={(e) => setAdminSearch(e.target.value)}
                      placeholder="ابحث باسم الطالب أو نص الرسالة..."
                      className="w-full rounded-lg border border-slate-200 bg-white py-2 pr-8 pl-2.5 text-xs text-slate-900 placeholder:text-slate-400 focus:border-[#0B57D0] focus:outline-none dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
                    />
                  </div>
                  <div className="mt-2 grid grid-cols-3 gap-1">
                    {(
                      [
                        {id: 'all', label: 'الكل'},
                        {id: 'waiting', label: `انتظار (${adminWaitingCount})`},
                        {id: 'active', label: 'نشطة'},
                      ] as const
                    ).map((tab) => (
                      <button
                        key={tab.id}
                        type="button"
                        onClick={() => setAdminFilter(tab.id)}
                        className={`rounded-md px-1.5 py-1 text-[11px] font-medium transition ${
                          adminFilter === tab.id
                            ? 'bg-[#0B57D0] text-white'
                            : 'bg-white text-slate-600 hover:bg-slate-100 dark:bg-slate-900 dark:text-slate-300 dark:hover:bg-slate-800'
                        }`}
                      >
                        {tab.label}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="flex-1 overflow-y-auto divide-y divide-slate-200/70 dark:divide-slate-800">
                  {filteredAdminChats.length === 0 ? (
                    <div className="flex h-full flex-col items-center justify-center px-4 text-center text-xs text-slate-500 dark:text-slate-400">
                      <MessageCircle className="mb-2 h-7 w-7 opacity-40" />
                      <p>لا توجد محادثات مطابقة حاليًا</p>
                    </div>
                  ) : (
                    filteredAdminChats.map((chat) => {
                      const active = chat.studentUid === selectedStudentUid;
                      const meta = statusMeta(chat.status);
                      const stuPresence = presenceMap[chat.studentUid];
                      const stuOnline = isUserOnlineNow(stuPresence?.isOnline, stuPresence?.lastSeenAt, nowTick);
                      const lastMsgMs = tsToMs(chat.lastMessageAt);
                      const stuReadMs = tsToMs(chat.studentLastReadAt);
                      const lastAdminReadByStu =
                        chat.lastMessageSender === 'admin' && lastMsgMs > 0 && stuReadMs >= lastMsgMs;
                      return (
                        <div
                          key={chat.studentUid}
                          className={`group relative flex items-stretch transition ${
                            active
                              ? 'bg-blue-50/90 dark:bg-blue-950/40'
                              : 'hover:bg-white dark:hover:bg-slate-900'
                          }`}
                        >
                          <button
                            type="button"
                            onClick={() => {
                              setSelectedStudentUid(chat.studentUid);
                              setPendingDirectTarget(null);
                            }}
                            className="min-w-0 flex-1 px-3 py-2.5 text-right cursor-pointer"
                          >
                            <div className="flex items-start justify-between gap-2">
                              <div className="flex min-w-0 flex-1 items-start gap-2">
                                <div className="relative shrink-0 mt-0.5">
                                  <UserAvatar
                                    name={chat.studentName}
                                    photoURL={chat.studentPhotoURL || stuPresence?.photoURL}
                                    size="sm"
                                  />
                                  <span
                                    className={`absolute -bottom-0.5 -left-0.5 inline-block h-2.5 w-2.5 rounded-full border-2 border-white dark:border-slate-900 ${
                                      stuOnline ? 'bg-emerald-500' : 'bg-slate-300 dark:bg-slate-600'
                                    }`}
                                  />
                                </div>
                                <div className="min-w-0 flex-1">
                                  <div className="flex items-center gap-1.5">
                                    <span className="truncate text-xs font-bold text-slate-900 dark:text-slate-100">
                                      {chat.studentName}
                                    </span>
                                    <span className="shrink-0 text-[10px] text-slate-500 dark:text-slate-400">
                                      {getGradeShort(chat.gradeId)}
                                    </span>
                                  </div>
                                  <div
                                    className={`mt-0.5 truncate text-[10px] ${
                                      stuOnline
                                        ? 'font-semibold text-emerald-700 dark:text-emerald-400'
                                        : 'text-slate-400 dark:text-slate-500'
                                    }`}
                                  >
                                    {stuOnline
                                      ? 'متصل الآن'
                                      : stuPresence?.lastSeenAt
                                        ? formatLastSeenArabic(stuPresence.lastSeenAt, nowTick)
                                        : 'غير متصل'}
                                  </div>
                                </div>
                              </div>
                              <span className="shrink-0 text-[10px] text-slate-400">
                                {formatTimeShort(chat.lastMessageAt)}
                              </span>
                            </div>
                            <p className="mt-1 flex items-center gap-1 truncate text-[11px] text-slate-600 dark:text-slate-400">
                              {chat.lastMessageSender === 'admin' &&
                                (lastAdminReadByStu ? (
                                  <CheckCheck
                                    className="h-3.5 w-3.5 shrink-0 text-[#0B57D0] dark:text-sky-400"
                                    strokeWidth={2.5}
                                    aria-label="تمت القراءة"
                                  />
                                ) : (
                                  <Check
                                    className="h-3.5 w-3.5 shrink-0 text-slate-400 dark:text-slate-500"
                                    strokeWidth={2.25}
                                    aria-label="تم الإرسال"
                                  />
                                ))}
                              <span className="truncate">{chat.lastMessageText || '—'}</span>
                            </p>
                            <div className="mt-1.5 flex items-center justify-between gap-2">
                              <span className={`rounded px-1.5 py-0.5 text-[10px] font-medium ${meta.className}`}>
                                {meta.label}
                              </span>
                              {chat.unreadForAdmin > 0 && (
                                <span className="flex h-5 min-w-5 items-center justify-center rounded-full bg-red-600 px-1 text-[10px] font-bold text-white">
                                  {chat.unreadForAdmin > 99 ? '99+' : chat.unreadForAdmin}
                                </span>
                              )}
                            </div>
                          </button>

                          {isFullAdmin && (
                            <div className="flex items-start pl-1.5 pt-2 shrink-0">
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setChatToDelete({
                                    uid: chat.studentUid,
                                    name: chat.studentName || 'هذا المستخدم',
                                  });
                                }}
                                aria-label={`حذف محادثة ${chat.studentName || ''}`}
                                title="حذف المحادثة"
                                className="inline-flex h-7 w-7 items-center justify-center rounded-lg text-slate-400 opacity-85 sm:opacity-0 sm:group-hover:opacity-100 focus:opacity-100 transition hover:bg-red-50 hover:text-red-600 dark:hover:bg-red-950/50 dark:hover:text-red-400 cursor-pointer"
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </button>
                            </div>
                          )}
                        </div>
                      );
                    })
                  )}
                </div>
              </aside>

              {/* Selected thread pane */}
              <section
                className={`min-w-0 flex-1 flex-col bg-slate-50/40 dark:bg-slate-900 ${
                  selectedStudentUid ? 'flex' : 'hidden sm:flex'
                }`}
              >
                {!selectedAdminChat && !(selectedStudentUid && pendingDirectTarget?.uid === selectedStudentUid) ? (
                  <div className="flex h-full flex-col items-center justify-center px-6 text-center text-slate-500 dark:text-slate-400">
                    <MessageCircle className="mb-3 h-10 w-10 opacity-30" />
                    <p className="text-sm font-semibold text-slate-700 dark:text-slate-300">
                      اختر محادثة من القائمة لعرضها
                    </p>
                    <p className="mt-1 text-xs">
                      ستظهر لك كل الرسائل السابقة كاملة بما في ذلك المحادثة بين المستخدم والمساعد الذكي قبل ردك.
                    </p>
                  </div>
                ) : (() => {
                  const targetUid = selectedAdminChat?.studentUid || selectedStudentUid || '';
                  const targetName =
                    selectedAdminChat?.studentName || pendingDirectTarget?.name || 'مستخدم';
                  const targetPhoto =
                    selectedAdminChat?.studentPhotoURL ||
                    pendingDirectTarget?.photoURL ||
                    presenceMap[targetUid]?.photoURL;
                  const targetGradeId = selectedAdminChat?.gradeId ?? pendingDirectTarget?.gradeId;
                  const targetRoleLabel = pendingDirectTarget?.roleLabel;
                  const stuPresence = presenceMap[targetUid];
                  const stuOnline = isUserOnlineNow(
                    stuPresence?.isOnline,
                    stuPresence?.lastSeenAt,
                    nowTick,
                  );

                  return (
                  <>
                    {/* Thread sub-header */}
                    <div className="flex items-center justify-between gap-2 border-b border-slate-200 bg-white px-3 py-2 dark:border-slate-800 dark:bg-slate-900">
                      <div className="flex min-w-0 items-center gap-2">
                        <button
                          type="button"
                          onClick={() => {
                            setSelectedStudentUid(null);
                            setPendingDirectTarget(null);
                          }}
                          className="rounded-md p-1 text-slate-600 hover:bg-slate-100 sm:hidden dark:text-slate-300 dark:hover:bg-slate-800"
                          aria-label="العودة للقائمة"
                        >
                          <ArrowRight className="h-4 w-4" />
                        </button>
                        <UserAvatar
                          name={targetName}
                          photoURL={targetPhoto}
                          size="sm"
                        />
                        <div className="min-w-0">
                          <div className="flex items-center gap-2">
                            <p className="truncate text-xs font-bold text-slate-900 dark:text-slate-100">
                              {targetName}
                            </p>
                            {selectedAdminChat ? (
                              <span
                                className={`shrink-0 rounded px-1.5 py-0.5 text-[10px] font-medium ${statusMeta(selectedAdminChat.status).className}`}
                              >
                                {statusMeta(selectedAdminChat.status).label}
                              </span>
                            ) : (
                              <span className="shrink-0 rounded bg-blue-50 px-1.5 py-0.5 text-[10px] font-medium text-[#0B57D0] dark:bg-blue-950/60 dark:text-blue-300">
                                محادثة جديدة
                              </span>
                            )}
                          </div>
                          <p className="truncate text-[10px] text-slate-500 dark:text-slate-400 flex items-center gap-1.5">
                            <span
                              className={`inline-block h-1.5 w-1.5 shrink-0 rounded-full ${
                                stuOnline ? 'bg-emerald-500 animate-pulse' : 'bg-slate-400'
                              }`}
                            />
                            <span
                              className={
                                stuOnline
                                  ? 'font-semibold text-emerald-700 dark:text-emerald-400'
                                  : 'text-slate-500 dark:text-slate-400'
                              }
                            >
                              {stuOnline
                                ? 'متصل الآن'
                                : stuPresence?.lastSeenAt
                                  ? formatLastSeenArabic(stuPresence.lastSeenAt, nowTick)
                                  : 'غير متصل'}
                            </span>
                            {targetRoleLabel ? (
                              <>
                                <span>•</span>
                                <span>{targetRoleLabel}</span>
                              </>
                            ) : targetGradeId && isSupportedGrade(targetGradeId) ? (
                              <>
                                <span>•</span>
                                <span>{getGradeShort(targetGradeId)}</span>
                              </>
                            ) : null}
                          </p>
                        </div>
                      </div>

                      <div className="flex shrink-0 items-center gap-1.5">
                        {targetUid && targetUid !== user.uid && (
                          <button
                            type="button"
                            onClick={() =>
                              void startCall({
                                uid: targetUid,
                                name: targetName,
                                photoURL: targetPhoto || undefined,
                                role: targetRoleLabel?.includes('معلم')
                                  ? 'teacher'
                                  : targetRoleLabel?.includes('مكتبة')
                                    ? 'librarian'
                                    : 'student',
                                context: 'support',
                                threadId: targetUid,
                              })
                            }
                            aria-label={`مكالمة صوتية مع ${targetName}`}
                            title="مكالمة صوتية عبر LiveKit"
                            className="inline-flex h-8 shrink-0 items-center gap-1 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white px-2.5 text-[11px] font-bold transition cursor-pointer"
                          >
                            <Phone className="h-3.5 w-3.5" />
                            <span className="hidden sm:inline">اتصال</span>
                          </button>
                        )}
                        {isFullAdmin && selectedAdminChat && (
                          <>
                            {selectedAdminChat.status !== 'resolved' && (
                              <button
                                type="button"
                                onClick={() => void handleAdminResolve()}
                                disabled={resolving}
                                className="flex shrink-0 items-center gap-1 rounded-lg border border-emerald-200 bg-emerald-50 px-2.5 py-1.5 text-[11px] font-semibold text-emerald-800 transition hover:bg-emerald-100 disabled:opacity-60 dark:border-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-300 dark:hover:bg-emerald-900/50 cursor-pointer"
                              >
                                {resolving ? (
                                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                ) : (
                                  <CheckCircle2 className="h-3.5 w-3.5" />
                                )}
                                <span className="hidden sm:inline">إنهاء وتفعيل AI</span>
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() =>
                                setChatToDelete({
                                  uid: selectedAdminChat.studentUid,
                                  name: targetName,
                                })
                              }
                              aria-label="حذف المحادثة"
                              title="حذف المحادثة نهائيًا"
                              className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-red-200/80 bg-red-50/70 text-red-600 transition hover:bg-red-100 dark:border-red-900/60 dark:bg-red-950/35 dark:text-red-400 dark:hover:bg-red-950/60 cursor-pointer"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </>
                        )}
                      </div>
                    </div>

                    {/* Messages + Call logs */}
                    <div className="flex-1 space-y-2.5 overflow-y-auto px-3.5 py-3">
                      {adminTimeline.length === 0 ? (
                        <div className="flex h-full flex-col items-center justify-center gap-1 text-center text-xs text-slate-400 px-4">
                          <MessageCircle className="h-7 w-7 opacity-40 mb-1" />
                          <span className="font-semibold text-slate-600 dark:text-slate-300">
                            {selectedAdminChat
                              ? 'لا توجد رسائل بعد في هذه المحادثة.'
                              : `ابدأ مراسلة مباشرة مع ${targetName}`}
                          </span>
                          {!selectedAdminChat && (
                            <span className="text-[11px]">
                              اكتب رسالتك بالأسفل وستصل فورًا مع إشعار للمستخدم.
                            </span>
                          )}
                        </div>
                      ) : (
                        adminTimeline.map((item, idx) =>
                          item.kind === 'call' ? (
                            <ChatCallLogBubble
                              key={item.id}
                              call={item.call}
                              viewerUid={user.uid}
                              align={item.call.callerUid === targetUid ? 'other' : 'mine'}
                              onCallback={
                                targetUid && targetUid !== user.uid
                                  ? () =>
                                      void startCall({
                                        uid: targetUid,
                                        name: targetName,
                                        photoURL: targetPhoto || undefined,
                                        role: targetRoleLabel?.includes('معلم')
                                          ? 'teacher'
                                          : targetRoleLabel?.includes('مكتبة')
                                            ? 'librarian'
                                            : 'student',
                                        context: 'support',
                                        threadId: targetUid,
                                      })
                                  : undefined
                              }
                            />
                          ) : (
                            renderMessageBubble(item.message, adminMessages.indexOf(item.message), 'admin')
                          ),
                        )
                      )}
                      <div ref={messagesEndRef} />
                    </div>

                    {/* Admin Composer */}
                    {isFullAdmin ? (
                      <div className="border-t border-slate-200 bg-white p-2.5 dark:border-slate-800 dark:bg-slate-900 space-y-2">
                        {/* Quick Replies Strip */}
                        <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5">
                          <span className="shrink-0 inline-flex items-center gap-1 text-[10px] font-bold text-slate-400">
                            <Zap className="h-3 w-3 text-amber-500" />
                            ردود:
                          </span>
                          {STARTER_QUICK_REPLIES.map((qr) => (
                            <button
                              key={qr.id}
                              type="button"
                              onClick={() => setDraft((prev) => (prev.trim() ? `${prev.trim()} ${qr.text}` : qr.text))}
                              className="shrink-0 rounded-md border border-slate-200 bg-slate-50 px-2 py-1 text-[10px] font-semibold text-slate-700 hover:bg-blue-50 hover:border-blue-200 hover:text-[#0B57D0] dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-blue-950/40 cursor-pointer"
                              title={qr.text}
                            >
                              {qr.label}
                            </button>
                          ))}
                          {customQuickReplies.map((qr) => (
                            <span
                              key={qr.id}
                              className="shrink-0 inline-flex items-center rounded-md border border-emerald-200 bg-emerald-50 dark:border-emerald-800 dark:bg-emerald-950/40 overflow-hidden"
                            >
                              <button
                                type="button"
                                onClick={() => setDraft((prev) => (prev.trim() ? `${prev.trim()} ${qr.text}` : qr.text))}
                                className="px-2 py-1 text-[10px] font-semibold text-emerald-800 dark:text-emerald-300 hover:bg-emerald-100 dark:hover:bg-emerald-900/40 cursor-pointer max-w-[140px] truncate"
                                title={qr.text}
                              >
                                {qr.text.length > 22 ? `${qr.text.slice(0, 22)}…` : qr.text}
                              </button>
                              <button
                                type="button"
                                onClick={() => void handleDeleteQuickReply(qr.id)}
                                className="px-1 py-1 text-emerald-600/70 hover:text-red-600 cursor-pointer"
                                aria-label="حذف الرد السريع"
                              >
                                <Trash2 className="h-2.5 w-2.5" />
                              </button>
                            </span>
                          ))}
                          <button
                            type="button"
                            onClick={() => setShowAddQuickReply((v) => !v)}
                            className="shrink-0 inline-flex items-center gap-0.5 rounded-md border border-dashed border-slate-300 px-1.5 py-1 text-[10px] font-semibold text-slate-500 hover:text-[#0B57D0] hover:border-[#0B57D0] dark:border-slate-600 cursor-pointer"
                            title="إضافة رد سريع جديد"
                          >
                            <Plus className="h-3 w-3" />
                            <span>جديد</span>
                          </button>
                        </div>

                        {showAddQuickReply && (
                          <div className="rounded-lg border border-slate-200 bg-slate-50 p-2 dark:border-slate-700 dark:bg-slate-800/70 space-y-1.5">
                            <input
                              type="text"
                              value={newQrText}
                              onChange={(e) => setNewQrText(e.target.value)}
                              maxLength={300}
                              placeholder="اكتب نص الرد السريع (حد أقصى 300 حرف)..."
                              className="w-full rounded border border-slate-200 bg-white px-2 py-1 text-[11px] dark:border-slate-700 dark:bg-slate-900 dark:text-white"
                            />
                            <div className="flex items-center justify-end gap-1.5">
                              <button
                                type="button"
                                onClick={() => setShowAddQuickReply(false)}
                                className="rounded border border-slate-300 px-2 py-0.5 text-[10px] dark:border-slate-600 cursor-pointer"
                              >
                                إلغاء
                              </button>
                              <button
                                type="button"
                                disabled={savingQr}
                                onClick={() => void handleSaveQuickReply()}
                                className="rounded bg-[#0B57D0] px-2.5 py-0.5 text-[10px] font-semibold text-white disabled:opacity-50 cursor-pointer"
                              >
                                {savingQr ? 'حفظ...' : 'حفظ'}
                              </button>
                            </div>
                          </div>
                        )}

                        <div className="flex items-end gap-2 pb-[env(safe-area-inset-bottom)]">
                          <textarea
                            rows={1}
                            enterKeyHint="send"
                            value={draft}
                            onChange={(e) => setDraft(e.target.value)}
                            onKeyDown={handleKeyDown}
                            placeholder="اكتب رسالتك هنا..."
                            className="max-h-24 min-h-[40px] min-w-0 flex-1 resize-none rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-base sm:text-sm text-slate-900 placeholder:text-slate-400 focus:border-[#0B57D0] focus:bg-white focus:outline-none dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100 dark:focus:bg-slate-900"
                          />
                          <button
                            type="button"
                            onClick={() => void handleAdminSend()}
                            disabled={sending || !draft.trim()}
                            className="flex h-[40px] w-[40px] shrink-0 items-center justify-center rounded-xl bg-emerald-700 text-white transition hover:bg-emerald-800 disabled:opacity-50"
                            aria-label="إرسال الرد"
                          >
                            {sending ? (
                              <Loader2 className="h-4 w-4 animate-spin" />
                            ) : (
                              <Send className="h-4 w-4 rotate-180" />
                            )}
                          </button>
                        </div>
                      </div>
                    ) : (
                      <div className="border-t border-slate-200 bg-slate-50 px-3 py-2 text-center text-[11px] text-slate-500 dark:border-slate-800 dark:bg-slate-950 dark:text-slate-400">
                        حسابك بصلاحية عرض فقط — يمكنك قراءة كامل المحادثات بدون إرسال ردود.
                      </div>
                    )}
                  </>
                  );
                })()}
              </section>
            </div>
          ) : (() => {
            /* Unified Student/Teacher view: Admin/Support + Peers inside one Admin-style sidebar */
            const adminLabelName = adminPresence?.displayName || 'إدارة المنصة';
            const adminOnline = isUserOnlineNow(adminPresence?.isOnline, adminPresence?.lastSeenAt, nowTick);
            const adminStatusText = adminOnline
              ? 'متصل الآن'
              : adminPresence?.lastSeenAt
                ? formatLastSeenArabic(adminPresence.lastSeenAt, nowTick)
                : 'غير متصل حاليًا';
            const adminCallTarget =
              adminPresence?.adminUid && adminPresence.adminUid !== user.uid
                ? {
                    uid: adminPresence.adminUid,
                    name: adminLabelName,
                    photoURL: adminPresence.photoURL || undefined,
                    role: 'admin' as const,
                    threadId: user.uid,
                  }
                : undefined;

            const adminSupportItem: AdminSupportSidebarItem = {
              name: adminLabelName,
              roleLabel: 'الإدارة',
              photoURL: adminPresence?.photoURL || undefined,
              preview: studentChat?.lastMessageText || 'المساعد الذكي والتواصل المباشر مع الإدارة',
              timeLabel: studentChat?.lastMessageAt ? formatTimeShort(studentChat.lastMessageAt) : '',
              unreadCount: studentChat?.unreadForStudent ?? 0,
              online: adminOnline,
              statusLabel: adminStatusText,
              callTarget: adminCallTarget,
            };

            const adminSupportContent = (
              <div className="flex min-h-0 flex-1 flex-col bg-slate-50/40 dark:bg-slate-900">
                {/* Thread sub-header matching Admin chat & peer chats */}
                <div className="flex items-center justify-between gap-2 border-b border-slate-200 bg-white px-3 py-2 dark:border-slate-800 dark:bg-slate-900 shrink-0">
                  <div className="flex min-w-0 items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setActiveUnifiedThreadId(null)}
                      className="rounded-lg p-1.5 text-slate-600 hover:bg-slate-100 sm:hidden dark:text-slate-300 dark:hover:bg-slate-800 cursor-pointer shrink-0"
                      aria-label="العودة للقائمة"
                    >
                      <ArrowRight className="h-4 w-4" />
                    </button>
                    <UserAvatar name={adminLabelName} photoURL={adminPresence?.photoURL} size="sm" />
                    <div className="min-w-0">
                      <div className="flex min-w-0 items-center gap-1 text-xs font-extrabold text-slate-900 dark:text-slate-100">
                        <span className="truncate">{adminLabelName}</span>
                        <span className="shrink-0 text-[10.5px] font-bold text-[#0B57D0] dark:text-blue-400">
                          (الإدارة)
                        </span>
                      </div>
                      <p className="truncate text-[10.5px] text-slate-500 dark:text-slate-400 flex items-center gap-1.5">
                        <span
                          className={`inline-block h-1.5 w-1.5 shrink-0 rounded-full ${
                            adminOnline ? 'bg-emerald-500 animate-pulse' : 'bg-slate-400'
                          }`}
                        />
                        <span
                          className={
                            adminOnline
                              ? 'font-semibold text-emerald-700 dark:text-emerald-400'
                              : 'text-slate-500 dark:text-slate-400'
                          }
                        >
                          {adminStatusText}
                        </span>
                      </p>
                    </div>
                  </div>
                  {adminCallTarget && (
                    <button
                      type="button"
                      onClick={() =>
                        void startCall({
                          ...adminCallTarget,
                          context: 'support',
                        })
                      }
                      aria-label={`مكالمة صوتية مع ${adminLabelName}`}
                      title={`مكالمة صوتية مع ${adminLabelName}`}
                      className="inline-flex h-8 shrink-0 items-center gap-1 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white px-2.5 text-[11px] font-bold transition cursor-pointer"
                    >
                      <Phone className="h-3.5 w-3.5" />
                      <span className="hidden sm:inline">اتصال</span>
                    </button>
                  )}
                </div>

                {/* Quick escalation banner */}
                <div className="flex items-center justify-between gap-2 border-b border-slate-200 bg-slate-50 px-3 py-1.5 text-[11px] dark:border-slate-800 dark:bg-slate-950/60 shrink-0">
                  {studentChat?.status === 'waiting_admin' ? (
                    <span className="flex items-center gap-1.5 font-medium text-amber-700 dark:text-amber-300">
                      <Clock className="h-3.5 w-3.5 shrink-0" />
                      تم إبلاغ الإدارة • والمساعد الذكي متاح لأسئلة المنصة
                    </span>
                  ) : studentChat?.status === 'admin_active' ? (
                    <span className="flex items-center gap-1.5 font-medium text-emerald-700 dark:text-emerald-300">
                      <ShieldCheck className="h-3.5 w-3.5 shrink-0" />
                      الإدارة تتابع المحادثة • والمساعد الذكي متاح لأسئلة المنصة
                    </span>
                  ) : (
                    <>
                      <span className="truncate text-slate-600 dark:text-slate-400">
                        أسئلة المنصة ومحتوياتها فقط
                      </span>
                      <button
                        type="button"
                        onClick={() => void handleRequestAdminHandoff()}
                        disabled={sending}
                        className="shrink-0 font-semibold text-[#0B57D0] hover:underline disabled:opacity-50 dark:text-blue-400 cursor-pointer"
                      >
                        تحدث مع الإدارة
                      </button>
                    </>
                  )}
                </div>

                {/* Messages + Call logs area */}
                <div className="flex-1 space-y-2.5 overflow-y-auto bg-slate-50/40 px-3.5 py-3 dark:bg-slate-900 min-h-0">
                  {studentTimeline.length === 0 ? (
                    <div className="flex h-full flex-col items-center justify-center px-4 text-center">
                      <div className="mb-3 flex h-12 w-12 items-center justify-center rounded-2xl bg-blue-100 text-[#0B57D0] dark:bg-blue-950 dark:text-blue-400">
                        <Sparkles className="h-6 w-6" />
                      </div>
                      <p className="text-sm font-bold text-slate-900 dark:text-slate-100">
                        {isTeacher
                          ? `أهلًا بك يا أ/ ${studentNameClean.split(' ')[0]}!`
                          : `أهلًا بك يا ${studentNameClean.split(' ')[0]}!`}
                      </p>
                      <p className="mt-1 text-xs leading-relaxed text-slate-600 dark:text-slate-400">
                        {isTeacher
                          ? `أساعدك ضمن نطاقك كمعلم${adminMember?.allowedSubjects?.length ? ` (${adminMember.allowedSubjects.join('، ')})` : ''}: إنشاء ومعاينة الامتحانات، بنك الأسئلة، المكتبة، الحصص المباشرة، ومتابعة طلابك.`
                          : `أساعدك ضمن نطاق ${getGradeName(studentGradeId)}: الكتب والملازم والامتحانات المنشورة، أو أي استفسار يخص المنصة. وإذا طلبت الإدارة سأحوّل رسالتك لهم فورًا مع حفظ المحادثة.`}
                      </p>
                      <div className="mt-4 flex flex-wrap justify-center gap-1.5">
                        {(isTeacher
                          ? ['كيف أضيف امتحانًا؟', 'كيف أتحكم في إظهار الإجابات للمعلمين؟', 'أين أجد طلابي المنضمين؟']
                          : ['ما المواد المتاحة لصفي؟', 'كيف أحل الامتحان؟', 'أريد التحدث مع الإدارة']
                        ).map((suggestion) => (
                          <button
                            key={suggestion}
                            type="button"
                            onClick={() => setDraft(suggestion)}
                            className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-[11px] font-medium text-slate-700 transition hover:border-[#0B57D0] hover:text-[#0B57D0] dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 cursor-pointer"
                          >
                            {suggestion}
                          </button>
                        ))}
                      </div>
                    </div>
                  ) : (
                    studentTimeline.map((item, idx) =>
                      item.kind === 'call' ? (
                        <ChatCallLogBubble
                          key={item.id}
                          call={item.call}
                          viewerUid={user.uid}
                          onCallback={
                            adminCallTarget
                              ? () =>
                                  void startCall({
                                    ...adminCallTarget,
                                    context: 'support',
                                  })
                              : undefined
                          }
                        />
                      ) : (
                        renderMessageBubble(item.message, idx, 'student')
                      ),
                    )
                  )}
                  {sending && (
                    <div className="flex justify-end">
                      <div className="flex items-center gap-2 rounded-2xl rounded-tl-sm border border-blue-200/80 bg-blue-50/70 px-3.5 py-2 text-xs text-slate-600 dark:border-blue-800/60 dark:bg-blue-950/35 dark:text-slate-300">
                        <Loader2 className="h-3.5 w-3.5 animate-spin text-[#0B57D0]" />
                        <span>جاري الرد...</span>
                      </div>
                    </div>
                  )}
                  <div ref={messagesEndRef} />
                </div>

                {/* Composer */}
                <div className="border-t border-slate-200 bg-white px-2.5 pt-2.5 pb-[max(0.625rem,env(safe-area-inset-bottom))] dark:border-slate-800 dark:bg-slate-900 shrink-0">
                  <div className="flex items-end gap-2">
                    <textarea
                      rows={1}
                      enterKeyHint="send"
                      value={draft}
                      onChange={(e) => setDraft(e.target.value)}
                      onKeyDown={handleKeyDown}
                      placeholder="اكتب سؤالك عن المنصة أو رسالة للإدارة..."
                      className="max-h-24 min-h-[40px] min-w-0 flex-1 resize-none rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-base sm:text-sm text-slate-900 placeholder:text-slate-400 focus:border-[#0B57D0] focus:bg-white focus:outline-none dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100 dark:focus:bg-slate-900"
                    />
                    <button
                      type="button"
                      onClick={() => void handleStudentSend()}
                      disabled={sending || !draft.trim()}
                      className="flex h-[40px] w-[40px] shrink-0 items-center justify-center rounded-xl bg-[#0B57D0] text-white transition hover:bg-[#0846ab] disabled:opacity-50 cursor-pointer"
                      aria-label="إرسال الرسالة"
                    >
                      {sending ? (
                        <Loader2 className="h-4 w-4 animate-spin" />
                      ) : (
                        <Send className="h-4 w-4 rotate-180" />
                      )}
                    </button>
                  </div>
                </div>
              </div>
            );

            return (
              <div className="flex min-h-0 flex-1 overflow-hidden">
                <TeacherStudentChatsPanel
                  externalTarget={teacherStudentTarget}
                  onExternalTargetConsumed={() => setTeacherStudentTarget(null)}
                  onUnreadChange={setTeacherStudentUnreadCount}
                  activeThreadId={activeUnifiedThreadId}
                  onActiveThreadIdChange={setActiveUnifiedThreadId}
                  adminSupportItem={adminSupportItem}
                  adminSupportContent={adminSupportContent}
                />
              </div>
            );
          })()}
        </div>
      )}

      {/* Floating Launcher Button */}
      <button
        type="button"
        onClick={() => setIsOpen((prev) => !prev)}
        className={`relative h-14 w-14 items-center justify-center rounded-full bg-[#0B57D0] text-white shadow-xl transition hover:scale-105 hover:bg-[#0846ab] active:scale-95 ${
          isOpen ? 'hidden sm:flex' : 'flex'
        }`}
        aria-label={isOpen ? 'إغلاق المحادثة' : isAdmin ? 'فتح محادثات الطلاب' : 'فتح مساعد المنصة'}
      >
        {isOpen ? <X className="h-6 w-6" /> : <MessageCircle className="h-6 w-6" />}
        {!isOpen && badgeCount > 0 && (
          <span className="absolute -top-1 -left-1 flex h-6 min-w-6 items-center justify-center rounded-full border-2 border-white bg-red-600 px-1 text-[11px] font-bold text-white dark:border-slate-950">
            {badgeCount > 99 ? '99+' : badgeCount}
          </span>
        )}
      </button>
      {/* Delete Support Chat Confirmation Modal */}
      {chatToDelete && (
        <div
          className="fixed inset-0 z-[70] flex items-center justify-center bg-slate-950/55 p-4 backdrop-blur-[1px]"
          dir="rtl"
          role="dialog"
          aria-modal="true"
          aria-labelledby="delete-support-chat-title"
          onClick={() => {
            if (!deletingChat) setChatToDelete(null);
          }}
        >
          <div
            className="w-full max-w-sm rounded-2xl border border-slate-200 bg-white p-5 shadow-2xl dark:border-slate-700 dark:bg-slate-900 space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start gap-3">
              <span className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-red-50 text-red-600 dark:bg-red-950/50 dark:text-red-400">
                <Trash2 className="h-5 w-5" />
              </span>
              <div className="min-w-0 space-y-1">
                <h3
                  id="delete-support-chat-title"
                  className="text-sm font-extrabold text-slate-900 dark:text-white"
                >
                  حذف المحادثة نهائيًا؟
                </h3>
                <p className="text-xs leading-relaxed text-slate-600 dark:text-slate-300">
                  سيتم حذف المحادثة مع{' '}
                  <span className="font-bold text-slate-900 dark:text-white">{chatToDelete.name}</span>{' '}
                  وجميع الرسائل بداخلها نهائيًا ولا يمكن التراجع عن ذلك.
                </p>
              </div>
            </div>

            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                disabled={deletingChat}
                onClick={() => setChatToDelete(null)}
                className="rounded-xl border border-slate-200 bg-white px-4 py-2 text-xs font-bold text-slate-700 transition hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700 cursor-pointer"
              >
                إلغاء
              </button>
              <button
                type="button"
                disabled={deletingChat}
                onClick={() => void handleConfirmDeleteChat()}
                className="inline-flex items-center gap-1.5 rounded-xl bg-red-600 px-4 py-2 text-xs font-bold text-white transition hover:bg-red-700 disabled:opacity-60 cursor-pointer"
              >
                {deletingChat ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Trash2 className="h-3.5 w-3.5" />
                )}
                <span>حذف نهائي</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
