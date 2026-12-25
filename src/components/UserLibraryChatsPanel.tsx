import React, {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {
  ArrowDown,
  ArrowRight,
  Check,
  CheckCheck,
  Clock,
  Loader2,
  MessageCircle,
  Phone,
  Search,
  Send,
  Store,
} from 'lucide-react';
import {
  collection,
  doc,
  getDoc,
  limit,
  onSnapshot,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
} from 'firebase/firestore';
import {db, makeSafeId} from '../lib/firebase';
import {useApp} from '../contexts/AppContext';
import {useVoiceCall} from '../contexts/VoiceCallContext';
import type {LibraryChatMessage, LibraryChatThread, TimestampLike, UserRoleTag} from '../types';
import {formatArabicDate} from '../utils/arabic';
import {triggerPushForPrintOrder} from '../utils/browserNotifications';
import {formatNameWithRole} from '../utils/printFiles';
import {UserAvatar} from './UserAvatar';
import {ChatCallLogBubble, mergeMessagesAndCalls} from './ChatCallLogBubble';
import {useChatCallLogs} from '../hooks/useChatCallLogs';

export interface PendingLibraryTarget {
  uid: string;
  name: string;
  photoURL?: string;
}

interface Props {
  threads: LibraryChatThread[];
  selectedThreadId: string | null;
  pendingLibrary: PendingLibraryTarget | null;
  onSelectThreadId: (threadId: string | null) => void;
  onClearPendingLibrary: () => void;
}

function tsToMs(ts?: TimestampLike | null): number {
  if (!ts) return 0;
  if (typeof (ts as {toMillis?: () => number}).toMillis === 'function') {
    return (ts as {toMillis: () => number}).toMillis();
  }
  if (typeof ts.seconds === 'number') {
    const nanos = (ts as {nanoseconds?: number}).nanoseconds || 0;
    return ts.seconds * 1000 + Math.floor(nanos / 1e6);
  }
  return 0;
}

export const UserLibraryChatsPanel: React.FC<Props> = ({
  threads,
  selectedThreadId,
  pendingLibrary,
  onSelectThreadId,
  onClearPendingLibrary,
}) => {
  const {user, profile, adminRole, adminDisplayName, showToast} = useApp();
  const {startCall} = useVoiceCall();
  const [search, setSearch] = useState('');
  const [threadData, setThreadData] = useState<LibraryChatThread | null>(null);
  const [messages, setMessages] = useState<LibraryChatMessage[]>([]);
  const [optimisticMessages, setOptimisticMessages] = useState<LibraryChatMessage[]>([]);
  const [loading, setLoading] = useState(false);
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const [showJumpToBottom, setShowJumpToBottom] = useState(false);
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const lastMarkedKeyRef = useRef<string>('');
  const isNearBottomRef = useRef<boolean>(true);
  const initialScrollPendingRef = useRef<boolean>(true);
  const prevMsgCountRef = useRef<number>(0);

  const sortedThreads = useMemo(
    () => [...threads].sort((a, b) => tsToMs(b.updatedAt) - tsToMs(a.updatedAt)),
    [threads],
  );

  const activeThread = useMemo(
    () => sortedThreads.find((t) => t.threadId === selectedThreadId) || null,
    [sortedThreads, selectedThreadId],
  );

  const pendingThreadId =
    pendingLibrary && user ? makeSafeId(`${pendingLibrary.uid}__${user.uid}`) : null;

  const activeTarget = useMemo<PendingLibraryTarget | null>(() => {
    if (activeThread) {
      return {
        uid: activeThread.libraryUid,
        name: activeThread.libraryName || 'المكتبة',
        photoURL:
          pendingLibrary && pendingLibrary.uid === activeThread.libraryUid
            ? pendingLibrary.photoURL
            : undefined,
      };
    }
    if (pendingLibrary && pendingThreadId === selectedThreadId) {
      return pendingLibrary;
    }
    return null;
  }, [activeThread, pendingLibrary, pendingThreadId, selectedThreadId]);

  const filteredThreads = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return sortedThreads;
    return sortedThreads.filter((t) =>
      `${t.libraryName || ''} ${t.lastMessageText || ''}`.toLowerCase().includes(q),
    );
  }, [sortedThreads, search]);

  const scrollMessagesToBottom = useCallback((behavior: ScrollBehavior = 'smooth') => {
    const el = scrollContainerRef.current;
    if (!el) return;
    el.scrollTo({top: el.scrollHeight, behavior});
    setShowJumpToBottom(false);
    isNearBottomRef.current = true;
  }, []);

  const handleMessagesScroll = useCallback(() => {
    const el = scrollContainerRef.current;
    if (!el) return;
    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    const nearBottom = distanceFromBottom < 120;
    isNearBottomRef.current = nearBottom;
    if (nearBottom) setShowJumpToBottom(false);
  }, []);

  const senderRole: UserRoleTag =
    adminRole === 'admin'
      ? 'admin'
      : adminRole === 'viewer'
        ? 'viewer'
        : adminRole === 'teacher'
          ? 'teacher'
          : adminRole === 'librarian'
            ? 'librarian'
            : 'student';

  const senderName = (
    adminRole
      ? adminDisplayName || user?.displayName || (senderRole === 'teacher' ? 'المعلم' : 'إدارة المنصة')
      : profile?.displayName || user?.displayName || 'طالب'
  )
    .trim()
    .slice(0, 120);

  const displayMessages = useMemo(() => {
    const seenIds = new Set(messages.map((m) => m.id));
    const pending = optimisticMessages.filter((m) => !seenIds.has(m.id));
    return pending.length > 0 ? [...messages, ...pending] : messages;
  }, [messages, optimisticMessages]);

  const threadCalls = useChatCallLogs({
    enabled: Boolean(user?.uid && activeTarget),
    userUid: user?.uid,
    isAdminViewer: adminRole === 'admin' || adminRole === 'viewer',
    threadId: selectedThreadId,
    context: 'library',
    peerUid: activeTarget?.uid || null,
  });

  const timeline = useMemo(
    () => mergeMessagesAndCalls(displayMessages, threadCalls),
    [displayMessages, threadCalls],
  );

  useEffect(() => {
    lastMarkedKeyRef.current = '';
    setOptimisticMessages([]);
    setShowJumpToBottom(false);
    isNearBottomRef.current = true;
    initialScrollPendingRef.current = true;
    prevMsgCountRef.current = 0;

    if (!selectedThreadId || !user || !activeTarget) {
      setThreadData(null);
      setMessages([]);
      setLoading(false);
      return;
    }

    setLoading(true);
    let active = true;
    let unsubMsgs: (() => void) | null = null;
    let retryTimer: number | null = null;

    const threadRef = doc(db, 'libraryChatThreads', selectedThreadId);
    const msgsQuery = query(
      collection(db, 'libraryChatThreads', selectedThreadId, 'messages'),
      orderBy('createdAt', 'desc'),
      limit(120),
    );

    const detachMsgs = () => {
      if (unsubMsgs) {
        unsubMsgs();
        unsubMsgs = null;
      }
      if (retryTimer !== null) {
        window.clearTimeout(retryTimer);
        retryTimer = null;
      }
    };

    const attachMsgs = (attempt = 0) => {
      if (!active || unsubMsgs) return;
      unsubMsgs = onSnapshot(
        msgsQuery,
        (msgSnap) => {
          if (!active) return;
          const serverList = msgSnap.docs
            .map((d) => ({
              id: d.id,
              ...(d.data() as Omit<LibraryChatMessage, 'id'>),
            }))
            .sort((a, b) => {
              const am = tsToMs(a.createdAt) || Number.MAX_SAFE_INTEGER;
              const bm = tsToMs(b.createdAt) || Number.MAX_SAFE_INTEGER;
              return am - bm;
            });
          setMessages(serverList);
          const confirmedIds = new Set(serverList.map((m) => m.id));
          setOptimisticMessages((prev) =>
            prev.some((m) => confirmedIds.has(m.id)) ? prev.filter((m) => !confirmedIds.has(m.id)) : prev,
          );
          setLoading(false);
        },
        (err) => {
          if (!active) return;
          console.error('[UserLibraryChatsPanel] messages listener error:', err);
          if (unsubMsgs) {
            unsubMsgs();
            unsubMsgs = null;
          }
          setLoading(false);
          if (attempt < 6) {
            retryTimer = window.setTimeout(() => {
              retryTimer = null;
              attachMsgs(attempt + 1);
            }, 450 * (attempt + 1));
          }
        },
      );
    };

    const unsubThread = onSnapshot(
      threadRef,
      {includeMetadataChanges: true},
      (snap) => {
        if (!active) return;
        if (!snap.exists()) {
          detachMsgs();
          setThreadData(null);
          setMessages([]);
          setLoading(false);
          return;
        }
        setThreadData(snap.data() as LibraryChatThread);
        if (!snap.metadata.hasPendingWrites && !unsubMsgs) {
          attachMsgs(0);
        } else if (!unsubMsgs) {
          setLoading(false);
        }
      },
      () => {
        if (!active) return;
        detachMsgs();
        setThreadData(null);
        setLoading(false);
      },
    );

    return () => {
      active = false;
      unsubThread();
      detachMsgs();
    };
  }, [selectedThreadId, user, activeTarget?.uid]);

  useEffect(() => {
    if (loading) return;
    const count = displayMessages.length;

    if (initialScrollPendingRef.current) {
      if (count > 0) {
        const raf = window.requestAnimationFrame(() => {
          scrollMessagesToBottom('auto');
          initialScrollPendingRef.current = false;
        });
        prevMsgCountRef.current = count;
        return () => window.cancelAnimationFrame(raf);
      }
      prevMsgCountRef.current = 0;
      return;
    }

    if (count > prevMsgCountRef.current) {
      const latest = displayMessages[count - 1];
      const sentByMe = latest && user && latest.senderUid === user.uid;
      if (sentByMe || isNearBottomRef.current) {
        const raf = window.requestAnimationFrame(() => scrollMessagesToBottom('smooth'));
        prevMsgCountRef.current = count;
        return () => window.cancelAnimationFrame(raf);
      }
      setShowJumpToBottom(true);
    }
    prevMsgCountRef.current = count;
  }, [displayMessages, loading, user, scrollMessagesToBottom]);

  useEffect(() => {
    if (!selectedThreadId || !user || !user.emailVerified || !threadData) return;
    let latestIncomingMs = 0;
    for (let i = messages.length - 1; i >= 0; i--) {
      if (messages[i].senderUid !== user.uid) {
        latestIncomingMs = tsToMs(messages[i].createdAt);
        break;
      }
    }
    const userReadMs = tsToMs(threadData.userLastReadAt);
    const hasUnread = (threadData.unreadForUser || 0) > 0;
    const needsReadReceipt = latestIncomingMs > 0 && userReadMs < latestIncomingMs;
    if (!hasUnread && !needsReadReceipt) return;

    const markKey = `${selectedThreadId}:${latestIncomingMs}:${hasUnread ? 1 : 0}`;
    if (lastMarkedKeyRef.current === markKey) return;
    lastMarkedKeyRef.current = markKey;

    void updateDoc(doc(db, 'libraryChatThreads', selectedThreadId), {
      unreadForUser: 0,
      userLastReadAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    }).catch(() => {
      lastMarkedKeyRef.current = '';
    });
  }, [selectedThreadId, user, threadData, messages]);

  const lastOutgoingMsgId = useMemo(() => {
    if (!user) return null;
    for (let i = displayMessages.length - 1; i >= 0; i--) {
      if (displayMessages[i].senderUid === user.uid) return displayMessages[i].id;
    }
    return null;
  }, [displayMessages, user]);

  const libraryReadMs = tsToMs(threadData?.libraryLastReadAt);

  const handleSend = async (e: React.FormEvent) => {
    e.preventDefault();
    const clean = text.trim().slice(0, 1000);
    if (!clean || !user || !selectedThreadId || !activeTarget || sending) return;
    if (!user.emailVerified) {
      showToast('يرجى توثيق بريدك الإلكتروني أولًا لإرسال رسالة للمكتبة.', 'error');
      return;
    }

    const msgRef = doc(collection(db, 'libraryChatThreads', selectedThreadId, 'messages'));
    const optimisticMsg: LibraryChatMessage = {
      id: msgRef.id,
      senderUid: user.uid,
      senderName: senderName || 'مستخدم',
      senderRole,
      text: clean,
      createdAt: null,
    };

    setSending(true);
    setText('');
    setOptimisticMessages((prev) => [...prev, optimisticMsg]);

    try {
      const threadRef = doc(db, 'libraryChatThreads', selectedThreadId);
      const snap = await getDoc(threadRef);
      const preview = clean.slice(0, 400);
      const safeLibraryName = (activeTarget.name || 'المكتبة').trim().slice(0, 120) || 'المكتبة';

      if (!snap.exists()) {
        await setDoc(threadRef, {
          threadId: selectedThreadId,
          libraryUid: activeTarget.uid,
          libraryName: safeLibraryName,
          userUid: user.uid,
          userName: senderName || 'مستخدم',
          userRole: senderRole,
          ...(profile?.phone ? {userPhone: profile.phone.slice(0, 30)} : {}),
          lastMessageText: preview,
          lastSenderUid: user.uid,
          lastSenderName: senderName || 'مستخدم',
          unreadForLibrary: 1,
          unreadForUser: 0,
          userLastReadAt: serverTimestamp(),
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      } else {
        const curr = snap.data() as LibraryChatThread;
        await updateDoc(threadRef, {
          lastMessageText: preview,
          lastSenderUid: user.uid,
          lastSenderName: senderName || 'مستخدم',
          unreadForLibrary: Math.min(9999, (curr.unreadForLibrary || 0) + 1),
          unreadForUser: 0,
          userLastReadAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }

      await setDoc(msgRef, {
        senderUid: user.uid,
        senderName: senderName || 'مستخدم',
        senderRole,
        text: clean,
        createdAt: serverTimestamp(),
      });

      triggerPushForPrintOrder({
        direction: 'to_library',
        title: `رسالة جديدة من ${senderName || 'مستخدم'} للمكتبة`,
        body: clean.slice(0, 160),
        url: '/admin?tab=print',
        tag: `lib-chat-${selectedThreadId}`,
      });
    } catch (err) {
      console.error('User library chat send error:', err);
      setOptimisticMessages((prev) => prev.filter((m) => m.id !== msgRef.id));
      setText(clean);
      showToast('تعذر إرسال الرسالة للمكتبة. حاول مرة أخرى.', 'error');
    } finally {
      setSending(false);
    }
  };

  const renderReceipt = (msgMs: number, seen: boolean, isLatest: boolean) => {
    if (!msgMs) {
      return (
        <span className="inline-flex items-center gap-0.5 text-white/65" title="جاري الإرسال">
          <Clock className="h-3 w-3" />
          {isLatest && <span className="text-[10px]">جاري الإرسال</span>}
        </span>
      );
    }
    if (seen) {
      return (
        <span className="inline-flex items-center gap-0.5 text-[#7DD3FC] font-semibold" title="تمت القراءة">
          <CheckCheck className="h-3.5 w-3.5" strokeWidth={2.5} />
          {isLatest && <span className="text-[10px]">تمت القراءة</span>}
        </span>
      );
    }
    return (
      <span className="inline-flex items-center gap-0.5 text-white/80" title="تم الإرسال">
        <Check className="h-3.5 w-3.5" strokeWidth={2.25} />
        {isLatest && <span className="text-[10px]">تم الإرسال</span>}
      </span>
    );
  };

  const showPendingDraftItem =
    pendingLibrary && pendingThreadId && !sortedThreads.some((t) => t.threadId === pendingThreadId);

  return (
    <div className="flex min-h-0 flex-1 overflow-hidden">
      {/* Sidebar: library threads list */}
      <aside
        className={`flex flex-col border-l border-slate-200 bg-slate-50 dark:border-slate-800 dark:bg-slate-950/60 ${
          activeTarget ? 'hidden sm:flex sm:w-[275px] sm:shrink-0' : 'flex w-full sm:w-[275px] sm:shrink-0'
        }`}
      >
        <div className="border-b border-slate-200 p-2.5 dark:border-slate-800">
          <div className="relative">
            <Search className="pointer-events-none absolute right-2.5 top-2.5 h-3.5 w-3.5 text-slate-400" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="ابحث باسم المكتبة..."
              className="w-full rounded-lg border border-slate-200 bg-white py-2 pr-8 pl-2.5 text-xs text-slate-900 placeholder:text-slate-400 focus:border-[#0B57D0] focus:outline-none dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
            />
          </div>
        </div>

        <div className="flex-1 overflow-y-auto divide-y divide-slate-200/70 dark:divide-slate-800">
          {showPendingDraftItem && pendingLibrary && pendingThreadId && (
            <button
              type="button"
              onClick={() => onSelectThreadId(pendingThreadId)}
              className={`w-full px-3 py-2.5 text-right transition cursor-pointer ${
                selectedThreadId === pendingThreadId
                  ? 'bg-blue-50/90 dark:bg-blue-950/40'
                  : 'hover:bg-white dark:hover:bg-slate-900'
              }`}
            >
              <div className="flex items-center gap-2.5">
                {pendingLibrary.photoURL ? (
                  <img
                    src={pendingLibrary.photoURL}
                    alt={pendingLibrary.name}
                    className="h-9 w-9 rounded-full object-cover border border-slate-200 dark:border-slate-700 shrink-0"
                  />
                ) : (
                  <UserAvatar name={pendingLibrary.name} size="sm" />
                )}
                <div className="min-w-0 flex-1">
                  <div className="text-xs font-bold text-slate-900 dark:text-white truncate">
                    {pendingLibrary.name}
                  </div>
                  <div className="text-[11px] text-[#0B57D0] dark:text-blue-400 truncate">
                    محادثة جديدة — اكتب رسالتك
                  </div>
                </div>
              </div>
            </button>
          )}

          {filteredThreads.length === 0 && !showPendingDraftItem ? (
            <div className="flex h-full flex-col items-center justify-center px-4 text-center text-xs text-slate-500 dark:text-slate-400 gap-2">
              <Store className="h-7 w-7 opacity-40" />
              <p>لا توجد محادثات مع المكتبات بعد.</p>
              <p className="text-[11px] opacity-80">افتح صفحة «المكتبات» واضغط مراسلة أي مكتبة للبدء هنا مباشرة.</p>
            </div>
          ) : (
            filteredThreads.map((t) => {
              const isSelected = t.threadId === selectedThreadId;
              const unread = t.unreadForUser || 0;
              return (
                <button
                  key={t.threadId}
                  type="button"
                  onClick={() => {
                    onClearPendingLibrary();
                    onSelectThreadId(t.threadId);
                  }}
                  className={`w-full px-3 py-2.5 text-right transition cursor-pointer ${
                    isSelected
                      ? 'bg-blue-50/90 dark:bg-blue-950/40'
                      : 'hover:bg-white dark:hover:bg-slate-900'
                  }`}
                >
                  <div className="flex items-start gap-2.5">
                    <UserAvatar name={t.libraryName || 'المكتبة'} size="sm" />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center justify-between gap-2">
                        <span className="truncate text-xs font-bold text-slate-900 dark:text-white">
                          {t.libraryName || 'المكتبة'}
                        </span>
                        {unread > 0 && (
                          <span className="inline-flex h-5 min-w-5 shrink-0 items-center justify-center rounded-full bg-red-500 px-1 text-[10px] font-bold font-mono text-white">
                            {unread > 99 ? '99+' : unread}
                          </span>
                        )}
                      </div>
                      <p className="mt-0.5 truncate text-[11px] text-slate-500 dark:text-slate-400">
                        {t.lastMessageText || 'بدون رسائل بعد'}
                      </p>
                      {t.updatedAt && (
                        <div className="mt-0.5 text-[10px] text-slate-400">
                          {formatArabicDate(t.updatedAt)}
                        </div>
                      )}
                    </div>
                  </div>
                </button>
              );
            })
          )}
        </div>
      </aside>

      {/* Active library conversation pane */}
      <div className={`min-h-0 flex-1 flex-col bg-white dark:bg-slate-900 ${activeTarget ? 'flex' : 'hidden sm:flex'}`}>
        {!activeTarget ? (
          <div className="flex h-full flex-col items-center justify-center px-6 text-center text-xs text-slate-500 dark:text-slate-400 gap-2">
            <MessageCircle className="h-8 w-8 opacity-35" />
            <p className="font-semibold text-slate-700 dark:text-slate-300">اختر مكتبة من القائمة لعرض المحادثة</p>
            <p className="text-[11px] opacity-80">أو ابدأ محادثة جديدة مع أي مكتبة من صفحة «المكتبات».</p>
          </div>
        ) : (
          <>
            {/* Thread Sub-header */}
            <div className="flex items-center gap-2.5 border-b border-slate-200 dark:border-slate-800 px-3 py-2.5 shrink-0 bg-slate-50/70 dark:bg-slate-950/40">
              <button
                type="button"
                onClick={() => onSelectThreadId(null)}
                className="sm:hidden p-1.5 rounded-lg text-slate-600 dark:text-slate-300 hover:bg-slate-200/70 dark:hover:bg-slate-800 cursor-pointer"
                aria-label="العودة لقائمة المكتبات"
              >
                <ArrowRight className="w-4 h-4" />
              </button>
              {activeTarget.photoURL ? (
                <img
                  src={activeTarget.photoURL}
                  alt={activeTarget.name}
                  className="h-8 w-8 rounded-full object-cover border border-slate-200 dark:border-slate-700 shrink-0"
                />
              ) : (
                <UserAvatar name={activeTarget.name} size="sm" />
              )}
              <div className="min-w-0 flex-1">
                <div className="truncate text-xs font-extrabold text-slate-900 dark:text-white">
                  {activeTarget.name}
                </div>
                <div className="text-[10px] text-slate-500 dark:text-slate-400 truncate">
                  {formatNameWithRole(senderName, senderRole)}
                </div>
              </div>
              {activeTarget.uid && activeTarget.uid !== 'main' && (
                <button
                  type="button"
                  onClick={() =>
                    void startCall({
                      uid: activeTarget.uid,
                      name: activeTarget.name || 'المكتبة',
                      photoURL: activeTarget.photoURL,
                      role: 'librarian',
                      context: 'library',
                      threadId: selectedThreadId || undefined,
                    })
                  }
                  aria-label={`مكالمة صوتية مع ${activeTarget.name}`}
                  title={`مكالمة صوتية مع ${activeTarget.name}`}
                  className="inline-flex h-8 shrink-0 items-center gap-1 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white px-2.5 text-[11px] font-bold cursor-pointer transition-colors"
                >
                  <Phone className="w-3.5 h-3.5" />
                  <span className="hidden sm:inline">اتصال</span>
                </button>
              )}
            </div>

            {/* Messages Area */}
            <div className="relative flex-1 min-h-0">
              <div
                ref={scrollContainerRef}
                onScroll={handleMessagesScroll}
                className="h-full overflow-y-auto px-3.5 py-3 space-y-2.5 bg-slate-50/50 dark:bg-slate-950/30"
              >
                {loading && timeline.length === 0 ? (
                  <div className="flex h-full items-center justify-center gap-2 text-xs text-slate-500">
                    <Loader2 className="h-4 w-4 animate-spin" />
                    جاري تحميل المحادثة...
                  </div>
                ) : timeline.length === 0 ? (
                  <div className="flex h-full flex-col items-center justify-center text-center text-xs text-slate-500 dark:text-slate-400 gap-1.5">
                    <MessageCircle className="h-7 w-7 opacity-35" />
                    <p>ابدأ محادثتك مع {activeTarget.name} الآن</p>
                  </div>
                ) : (
                  timeline.map((item) => {
                    if (item.kind === 'call') {
                      return (
                        <ChatCallLogBubble
                          key={item.id}
                          call={item.call}
                          viewerUid={user?.uid || ''}
                          onCallback={
                            activeTarget.uid && activeTarget.uid !== 'main'
                              ? () =>
                                  void startCall({
                                    uid: activeTarget.uid,
                                    name: activeTarget.name || 'المكتبة',
                                    photoURL: activeTarget.photoURL,
                                    role: 'librarian',
                                    context: 'library',
                                    threadId: selectedThreadId || undefined,
                                  })
                              : undefined
                          }
                        />
                      );
                    }
                    const msg = item.message;
                    const isMine = Boolean(user && msg.senderUid === user.uid);
                    const msgMs = tsToMs(msg.createdAt);
                    const isSeen = isMine && msgMs > 0 && libraryReadMs >= msgMs;
                    const isLatestMine = isMine && msg.id === lastOutgoingMsgId;

                    return (
                      <div key={item.id} className={`flex ${isMine ? 'justify-start' : 'justify-end'}`}>
                        <div
                          className={`max-w-[82%] rounded-2xl px-3.5 py-2 text-xs leading-relaxed shadow-xs ${
                            isMine
                              ? 'bg-[#0B57D0] text-white rounded-br-md'
                              : 'bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 border border-slate-200 dark:border-slate-700 rounded-bl-md'
                          }`}
                        >
                          {!isMine && (
                            <div className="mb-0.5 text-[10px] font-bold text-[#0B57D0] dark:text-blue-300">
                              {formatNameWithRole(msg.senderName, msg.senderRole)}
                            </div>
                          )}
                          <p className="whitespace-pre-wrap break-words">{msg.text}</p>
                          <div
                            className={`mt-1 flex items-center justify-end gap-1.5 text-[10px] ${
                              isMine ? 'text-white/75' : 'text-slate-400'
                            }`}
                          >
                            <span>{msg.createdAt ? formatArabicDate(msg.createdAt) : 'الآن'}</span>
                            {isMine && renderReceipt(msgMs, isSeen, isLatestMine)}
                          </div>
                        </div>
                      </div>
                    );
                  })
                )}
              </div>

              {showJumpToBottom && (
                <button
                  type="button"
                  onClick={() => scrollMessagesToBottom('smooth')}
                  className="absolute bottom-3 left-3 inline-flex items-center gap-1 rounded-full bg-[#0B57D0] px-3 py-1.5 text-[11px] font-bold text-white shadow-lg cursor-pointer"
                >
                  <ArrowDown className="h-3.5 w-3.5" />
                  رسائل جديدة
                </button>
              )}
            </div>

            {/* Composer */}
            <form
              onSubmit={(e) => void handleSend(e)}
              className="border-t border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 px-2.5 pt-2.5 pb-[max(0.625rem,env(safe-area-inset-bottom))] flex items-end gap-2 shrink-0"
            >
              <textarea
                rows={1}
                enterKeyHint="send"
                value={text}
                onChange={(e) => setText(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey) {
                    const isTouch =
                      typeof window !== 'undefined' &&
                      window.matchMedia?.('(pointer: coarse)').matches;
                    if (!isTouch) {
                      e.preventDefault();
                      void handleSend(e);
                    }
                  }
                }}
                placeholder={`اكتب رسالة إلى ${activeTarget.name}...`}
                maxLength={1000}
                className="flex-1 min-w-0 max-h-[108px] min-h-[40px] resize-none rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3.5 py-2 text-base sm:text-sm leading-5 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:border-[#0B57D0] focus:bg-white dark:focus:bg-slate-900 focus:outline-none overflow-y-auto"
              />
              <button
                type="submit"
                disabled={sending || !text.trim()}
                className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[#0B57D0] text-white hover:bg-[#0842A0] disabled:opacity-50 cursor-pointer"
                aria-label="إرسال الرسالة"
              >
                {sending ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Send className="h-4 w-4 rotate-180" />
                )}
              </button>
            </form>
          </>
        )}
      </div>
    </div>
  );
};
