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
  Trash2,
} from 'lucide-react';
import {
  collection,
  doc,
  limit,
  onSnapshot,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
} from 'firebase/firestore';
import {db} from '../../lib/firebase';
import {
  type LibraryChatMessage,
  type LibraryChatThread,
  type TimestampLike,
} from '../../types';
import {formatArabicDate} from '../../utils/arabic';
import {triggerPushForPrintOrder} from '../../utils/browserNotifications';
import {formatNameWithRole} from '../../utils/printFiles';
import {UserAvatar} from '../../components/UserAvatar';
import {deleteChatThreadWithMessages} from '../../utils/chatCleanup';
import {useVoiceCall} from '../../contexts/VoiceCallContext';
import {useApp} from '../../contexts/AppContext';
import {ChatCallLogBubble, mergeMessagesAndCalls} from '../../components/ChatCallLogBubble';
import {useChatCallLogs} from '../../hooks/useChatCallLogs';

interface Props {
  threads: LibraryChatThread[];
  actorUid: string;
  actorName: string;
  isFullAdmin: boolean;
  canReply: boolean;
  initialThreadId?: string | null;
  layout?: 'page' | 'floating';
  showToast: (text: string, tone?: 'info' | 'success' | 'error') => void;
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

function formatThreadTime(ts?: TimestampLike | null): string {
  const ms = tsToMs(ts);
  if (!ms) return '';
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

export const AdminLibraryChatsPanel: React.FC<Props> = ({
  threads,
  actorUid,
  actorName,
  isFullAdmin,
  canReply,
  initialThreadId,
  layout = 'page',
  showToast,
}) => {
  const isFloating = layout === 'floating';

  const sortedThreads = useMemo(
    () => [...threads].sort((a, b) => tsToMs(b.updatedAt) - tsToMs(a.updatedAt)),
    [threads],
  );

  const [selectedThreadId, setSelectedThreadId] = useState<string | null>(
    () => initialThreadId ?? sortedThreads[0]?.threadId ?? null,
  );
  // On small screens, toggle between thread list and active conversation (WhatsApp-style master/detail)
  const [mobileShowChat, setMobileShowChat] = useState<boolean>(() => Boolean(initialThreadId));
  const [searchQuery, setSearchQuery] = useState('');

  useEffect(() => {
    if (initialThreadId) {
      setSelectedThreadId(initialThreadId);
      setMobileShowChat(true);
    }
  }, [initialThreadId]);

  const isSelfCustomer = useCallback(
    (t: LibraryChatThread) => t.userUid === actorUid,
    [actorUid],
  );

  const filteredThreads = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return sortedThreads;
    return sortedThreads.filter(
      (t) =>
        (t.userName || '').toLowerCase().includes(q) ||
        (t.libraryName || '').toLowerCase().includes(q) ||
        (t.lastMessageText || '').toLowerCase().includes(q),
    );
  }, [sortedThreads, searchQuery]);

  const [messages, setMessages] = useState<LibraryChatMessage[]>([]);
  const [optimisticMessages, setOptimisticMessages] = useState<LibraryChatMessage[]>([]);
  const [loadingMsgs, setLoadingMsgs] = useState(false);
  const [replyText, setReplyText] = useState('');
  const [sending, setSending] = useState(false);
  const {startCall} = useVoiceCall();
  const [showJumpToBottom, setShowJumpToBottom] = useState(false);
  const [threadToDelete, setThreadToDelete] = useState<{id: string; name: string} | null>(null);
  const [deletingThread, setDeletingThread] = useState(false);

  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const lastMarkedKeyRef = useRef<string>('');
  const isNearBottomRef = useRef<boolean>(true);
  const initialScrollPendingRef = useRef<boolean>(true);
  const prevMsgCountRef = useRef<number>(0);

  const selectedThread = useMemo(
    () => sortedThreads.find((t) => t.threadId === selectedThreadId) ?? sortedThreads[0] ?? null,
    [sortedThreads, selectedThreadId],
  );

  // Scroll ONLY the internal messages container (never calls scrollIntoView so the outer page never jumps)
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

  // Merge confirmed Firestore messages with still-pending local optimistic replies
  const {isAdmin} = useApp();
  const displayMessages = useMemo(() => {
    const seenIds = new Set(messages.map((m) => m.id));
    const pending = optimisticMessages.filter((m) => !seenIds.has(m.id));
    return pending.length > 0 ? [...messages, ...pending] : messages;
  }, [messages, optimisticMessages]);

  const selectedCallPeerUid = selectedThread
    ? isSelfCustomer(selectedThread)
      ? selectedThread.libraryUid
      : selectedThread.userUid
    : null;
  const threadCalls = useChatCallLogs({
    enabled: Boolean(actorUid && selectedThread),
    userUid: actorUid,
    isAdminViewer: isAdmin,
    threadId: selectedThread?.threadId || null,
    context: 'library',
    peerUid: selectedCallPeerUid,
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

    if (!selectedThread) {
      setMessages([]);
      return;
    }
    setLoadingMsgs(true);
    let active = true;
    let unsubMsgs: (() => void) | null = null;
    let retryTimer: number | null = null;
    const tId = selectedThread.threadId;

    const msgsQuery = query(
      collection(db, 'libraryChatThreads', tId, 'messages'),
      orderBy('createdAt', 'desc'),
      limit(120),
    );

    const attachMsgs = (attempt = 0) => {
      if (!active || unsubMsgs) return;
      unsubMsgs = onSnapshot(
        msgsQuery,
        (snap) => {
          if (!active) return;
          const serverList = snap.docs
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
          setLoadingMsgs(false);
        },
        (err) => {
          if (!active) return;
          console.error('[AdminLibraryChatsPanel] messages listener error:', err);
          if (unsubMsgs) {
            unsubMsgs();
            unsubMsgs = null;
          }
          setLoadingMsgs(false);
          if (attempt < 6) {
            retryTimer = window.setTimeout(() => {
              retryTimer = null;
              attachMsgs(attempt + 1);
            }, 450 * (attempt + 1));
          }
        },
      );
    };

    attachMsgs(0);

    return () => {
      active = false;
      if (unsubMsgs) unsubMsgs();
      if (retryTimer !== null) window.clearTimeout(retryTimer);
    };
  }, [selectedThread?.threadId]);

  // Container-only auto-scroll on thread open or new incoming/outgoing messages
  useEffect(() => {
    if (loadingMsgs) return;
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
      const sentByMe =
        latest &&
        selectedThread &&
        (isSelfCustomer(selectedThread)
          ? latest.senderUid === actorUid
          : latest.senderUid !== selectedThread.userUid);
      if (sentByMe || isNearBottomRef.current) {
        const raf = window.requestAnimationFrame(() => scrollMessagesToBottom('smooth'));
        prevMsgCountRef.current = count;
        return () => window.cancelAnimationFrame(raf);
      }
      setShowJumpToBottom(true);
    }
    prevMsgCountRef.current = count;
  }, [displayMessages, loadingMsgs, selectedThread, actorUid, isSelfCustomer, scrollMessagesToBottom]);

  // Auto-grow reply textarea cleanly up to 4 lines
  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 108)}px`;
  }, [replyText]);

  // Mark incoming messages as read for the side the current actor represents
  useEffect(() => {
    if (!selectedThread || !canReply) return;
    const asCustomer = isSelfCustomer(selectedThread);
    let latestIncomingMs = 0;
    for (let i = messages.length - 1; i >= 0; i--) {
      const isIncoming = asCustomer
        ? messages[i].senderUid !== actorUid
        : messages[i].senderUid === selectedThread.userUid;
      if (isIncoming) {
        latestIncomingMs = tsToMs(messages[i].createdAt);
        break;
      }
    }
    const myReadMs = asCustomer
      ? tsToMs(selectedThread.userLastReadAt)
      : tsToMs(selectedThread.libraryLastReadAt);
    const hasUnread = asCustomer
      ? (selectedThread.unreadForUser || 0) > 0
      : (selectedThread.unreadForLibrary || 0) > 0;
    const needsReadReceipt = latestIncomingMs > 0 && myReadMs < latestIncomingMs;
    if (!hasUnread && !needsReadReceipt) return;

    const markKey = `${selectedThread.threadId}:${asCustomer ? 'u' : 'l'}:${latestIncomingMs}:${hasUnread ? 1 : 0}`;
    if (lastMarkedKeyRef.current === markKey) return;
    lastMarkedKeyRef.current = markKey;

    void updateDoc(
      doc(db, 'libraryChatThreads', selectedThread.threadId),
      asCustomer
        ? {
            unreadForUser: 0,
            userLastReadAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          }
        : {
            unreadForLibrary: 0,
            libraryLastReadAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          },
    ).catch(() => {
      lastMarkedKeyRef.current = '';
    });
  }, [selectedThread, messages, canReply, actorUid, isSelfCustomer]);

  const lastOutgoingMsgId = useMemo(() => {
    if (!selectedThread) return null;
    const asCustomer = isSelfCustomer(selectedThread);
    for (let i = displayMessages.length - 1; i >= 0; i--) {
      const isMine = asCustomer
        ? displayMessages[i].senderUid === actorUid
        : displayMessages[i].senderUid !== selectedThread.userUid;
      if (isMine) return displayMessages[i].id;
    }
    return null;
  }, [displayMessages, selectedThread, actorUid, isSelfCustomer]);

  const submitReply = async () => {
    const clean = replyText.trim().slice(0, 1000);
    if (!clean || !selectedThread || !canReply || sending) return;

    const asCustomer = isSelfCustomer(selectedThread);
    const tId = selectedThread.threadId;
    const safeName = (actorName || (isFullAdmin ? 'الإدارة' : 'المكتبة')).trim().slice(0, 120);
    const role = isFullAdmin ? 'admin' : 'librarian';
    const msgRef = doc(collection(db, 'libraryChatThreads', tId, 'messages'));

    const optimisticMsg: LibraryChatMessage = {
      id: msgRef.id,
      senderUid: actorUid,
      senderName: safeName,
      senderRole: role,
      text: clean,
      createdAt: null,
    };

    setSending(true);
    setReplyText('');
    setOptimisticMessages((prev) => [...prev, optimisticMsg]);
    if (textareaRef.current) {
      textareaRef.current.style.height = 'auto';
      textareaRef.current.focus({preventScroll: true});
    }

    try {
      await setDoc(msgRef, {
        senderUid: actorUid,
        senderName: safeName,
        senderRole: role,
        text: clean,
        createdAt: serverTimestamp(),
      });

      if (asCustomer) {
        await updateDoc(doc(db, 'libraryChatThreads', tId), {
          lastMessageText: clean.slice(0, 400),
          lastSenderUid: actorUid,
          lastSenderName: safeName,
          unreadForLibrary: Math.min(9999, (selectedThread.unreadForLibrary || 0) + 1),
          unreadForUser: 0,
          userLastReadAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });

        triggerPushForPrintOrder({
          direction: 'to_library',
          title: `رسالة جديدة من ${safeName} للمكتبة`,
          body: clean.slice(0, 160),
          url: '/admin?tab=print',
          tag: `lib-chat-${tId}`,
        });
      } else {
        await updateDoc(doc(db, 'libraryChatThreads', tId), {
          lastMessageText: clean.slice(0, 400),
          lastSenderUid: actorUid,
          lastSenderName: safeName,
          unreadForLibrary: 0,
          unreadForUser: Math.min(9999, (selectedThread.unreadForUser || 0) + 1),
          libraryLastReadAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });

        triggerPushForPrintOrder({
          direction: 'to_requester',
          targetUid: selectedThread.userUid,
          title: `رد جديد من ${selectedThread.libraryName}`,
          body: clean.slice(0, 160),
          url: `/print/${encodeURIComponent(selectedThread.libraryUid)}`,
          tag: `lib-chat-reply-${tId}`,
        });
      }
    } catch (err) {
      console.error('Library chat reply error:', err);
      setOptimisticMessages((prev) => prev.filter((m) => m.id !== msgRef.id));
      setReplyText(clean);
      showToast('تعذر إرسال الرد.', 'error');
    } finally {
      setSending(false);
    }
  };

  const handleSendReply = (e: React.FormEvent) => {
    e.preventDefault();
    void submitReply();
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      void submitReply();
    }
  };

  const handleSelectThread = (threadId: string) => {
    setSelectedThreadId(threadId);
    setMobileShowChat(true);
  };

  const handleConfirmDeleteThread = async () => {
    if (!isFullAdmin || !threadToDelete || deletingThread) return;
    setDeletingThread(true);
    const target = threadToDelete;
    try {
      await deleteChatThreadWithMessages('libraryChatThreads', target.id);
      if (selectedThreadId === target.id) {
        setSelectedThreadId(null);
        setMessages([]);
        setMobileShowChat(false);
      }
      setThreadToDelete(null);
      showToast(`تم حذف محادثة ${target.name} نهائيًا`, 'success');
    } catch (err) {
      console.error('Delete library chat thread error:', err);
      showToast('تعذر حذف المحادثة. تأكد من صلاحيات الإدارة.', 'error');
    } finally {
      setDeletingThread(false);
    }
  };

  const renderReceipt = (msgMs: number, seen: boolean, isLatest: boolean) => {
    if (!msgMs) {
      return (
        <span className="inline-flex items-center gap-0.5 text-white/70" title="جاري الإرسال">
          <Clock className="h-3 w-3" />
          {isLatest && <span className="text-[10px]">جاري الإرسال</span>}
        </span>
      );
    }
    if (seen) {
      return (
        <span className="inline-flex items-center gap-0.5 text-sky-200 font-semibold" title="تمت القراءة">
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

  if (sortedThreads.length === 0) {
    return (
      <div
        className={`flex flex-col items-center justify-center p-10 text-center space-y-2 ${
          isFloating
            ? 'h-full bg-white dark:bg-slate-900'
            : 'rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 min-h-[320px]'
        }`}
      >
        <span className="inline-flex h-12 w-12 items-center justify-center rounded-2xl bg-slate-100 dark:bg-slate-800 text-slate-400">
          <MessageCircle className="w-6 h-6" />
        </span>
        <div className="font-bold text-sm text-slate-800 dark:text-slate-100">لا توجد محادثات بعد</div>
        <p className="text-xs text-slate-500 dark:text-slate-400 max-w-xs leading-relaxed">
          عندما يراسل الطلاب أو المعلمون أو الإدارة المكتبة من صفحة «المنتجات والطباعة» ستظهر الرسائل هنا مباشرة.
        </p>
      </div>
    );
  }

  const selectedAsCustomer = selectedThread ? isSelfCustomer(selectedThread) : false;
  const otherPartyReadMs = selectedThread
    ? selectedAsCustomer
      ? tsToMs(selectedThread.libraryLastReadAt)
      : tsToMs(selectedThread.userLastReadAt)
    : 0;

  const shellClass = isFloating
    ? 'h-full w-full flex overflow-hidden bg-white dark:bg-slate-900'
    : 'h-[min(660px,calc(100dvh-11rem))] min-h-[360px] sm:min-h-[500px] w-full flex overflow-hidden rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-xs';

  const sidebarVisibilityClass = isFloating
    ? `${mobileShowChat ? 'hidden sm:flex' : 'flex'} w-full sm:w-[250px] shrink-0`
    : `${mobileShowChat ? 'hidden md:flex' : 'flex'} w-full md:w-[300px] shrink-0`;

  const chatVisibilityClass = isFloating
    ? `${mobileShowChat ? 'flex' : 'hidden sm:flex'} flex-1 min-w-0`
    : `${mobileShowChat ? 'flex' : 'hidden md:flex'} flex-1 min-w-0`;

  const backBtnVisibility = isFloating ? 'sm:hidden' : 'md:hidden';

  return (
    <div className={shellClass}>
      {/* Sidebar: Threads List */}
      <aside
        className={`${sidebarVisibilityClass} flex-col h-full min-h-0 border-l border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900`}
      >
        {/* Search header */}
        <div className="p-2.5 border-b border-slate-100 dark:border-slate-800 shrink-0 space-y-2">
          {!isFloating && (
            <div className="flex items-center justify-between px-1">
              <span className="text-xs font-extrabold text-slate-800 dark:text-slate-100">
                المحادثات ({sortedThreads.length})
              </span>
            </div>
          )}
          <div className="relative">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="بحث في المحادثات..."
              className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 pr-8 pl-2.5 py-1.5 text-xs text-slate-900 dark:text-white focus:border-[#0B57D0] focus:outline-none"
            />
          </div>
        </div>

        {/* Scrollable thread items */}
        <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain divide-y divide-slate-100 dark:divide-slate-800/70">
          {filteredThreads.length === 0 ? (
            <div className="p-6 text-center text-xs text-slate-400">لا توجد نتائج مطابقة</div>
          ) : (
            filteredThreads.map((t) => {
              const active = selectedThread?.threadId === t.threadId;
              const asCustomer = isSelfCustomer(t);
              const displayTitle = asCustomer
                ? `${t.libraryName || 'المكتبة'} (المكتبة)`
                : formatNameWithRole(t.userName, t.userRole);
              const avatarName = asCustomer ? t.libraryName || 'المكتبة' : t.userName;
              const unreadForMe = asCustomer ? t.unreadForUser || 0 : t.unreadForLibrary || 0;
              const lastFromMe = asCustomer
                ? t.lastSenderUid === actorUid
                : t.lastSenderUid !== t.userUid;
              const lastReadByOther = lastFromMe && (asCustomer ? (t.unreadForLibrary || 0) === 0 : (t.unreadForUser || 0) === 0);
              const timeStr = formatThreadTime(t.updatedAt);
              return (
                <div
                  key={t.threadId}
                  className={`group relative flex items-stretch transition-colors ${
                    active
                      ? 'bg-blue-50/90 dark:bg-blue-950/40'
                      : 'hover:bg-slate-50 dark:hover:bg-slate-800/50'
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => handleSelectThread(t.threadId)}
                    className="min-w-0 flex-1 text-right px-3 py-2.5 flex items-center gap-2.5 cursor-pointer"
                  >
                    <div className="relative shrink-0">
                      <UserAvatar name={avatarName} size="md" />
                      {unreadForMe > 0 && (
                        <span className="absolute -top-0.5 -left-0.5 h-2.5 w-2.5 rounded-full bg-red-500 ring-2 ring-white dark:ring-slate-900" />
                      )}
                    </div>
                    <div className="min-w-0 flex-1 space-y-0.5">
                      <div className="flex items-center justify-between gap-2">
                        <span
                          className={`text-xs truncate ${
                            unreadForMe > 0
                              ? 'font-extrabold text-slate-950 dark:text-white'
                              : 'font-bold text-slate-800 dark:text-slate-100'
                          }`}
                        >
                          {displayTitle}
                        </span>
                        {timeStr && (
                          <span
                            className={`text-[10px] shrink-0 tabular-nums ${
                              unreadForMe > 0
                                ? 'font-bold text-[#0B57D0] dark:text-blue-400'
                                : 'text-slate-400'
                            }`}
                          >
                            {timeStr}
                          </span>
                        )}
                      </div>
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-1 text-[11px] text-slate-500 dark:text-slate-400 min-w-0 flex-1">
                          {lastFromMe &&
                            (lastReadByOther ? (
                              <CheckCheck className="h-3 w-3 shrink-0 text-[#0B57D0] dark:text-sky-400" strokeWidth={2.5} />
                            ) : (
                              <Check className="h-3 w-3 shrink-0 text-slate-400" strokeWidth={2.25} />
                            ))}
                          <span className="truncate">{t.lastMessageText || 'محادثة جديدة'}</span>
                        </div>
                        {unreadForMe > 0 && (
                          <span className="inline-flex h-4.5 min-w-4.5 items-center justify-center rounded-full bg-[#0B57D0] px-1 text-[10px] font-bold font-mono text-white shrink-0">
                            {unreadForMe > 99 ? '99+' : unreadForMe}
                          </span>
                        )}
                      </div>
                      {isFullAdmin && (
                        <div className="text-[10px] font-medium text-slate-400 truncate">
                          {asCustomer ? 'محادثتك المباشرة مع المكتبة' : `المكتبة: ${t.libraryName}`}
                        </div>
                      )}
                    </div>
                  </button>

                  {isFullAdmin && (
                    <div className="flex items-center pl-1.5 shrink-0">
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          setThreadToDelete({
                            id: t.threadId,
                            name: displayTitle,
                          });
                        }}
                        aria-label={`حذف محادثة ${displayTitle}`}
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

      {/* Main Pane: Active Conversation */}
      <section className={`${chatVisibilityClass} flex-col h-full min-h-0 bg-slate-50/60 dark:bg-slate-950/40`}>
        {selectedThread ? (
          <>
            {/* Conversation Header */}
            <header className="px-3.5 py-2.5 border-b border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 flex items-center justify-between gap-2 shrink-0">
              <div className="flex items-center gap-2.5 min-w-0">
                <button
                  type="button"
                  onClick={() => setMobileShowChat(false)}
                  className={`${backBtnVisibility} inline-flex h-8 w-8 items-center justify-center rounded-lg text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer shrink-0`}
                  aria-label="العودة للمحادثات"
                >
                  <ArrowRight className="w-4 h-4" />
                </button>
                <UserAvatar
                  name={selectedAsCustomer ? selectedThread.libraryName : selectedThread.userName}
                  size="sm"
                />
                <div className="min-w-0">
                  <div className="font-bold text-sm text-slate-900 dark:text-white truncate leading-tight">
                    {selectedAsCustomer
                      ? `${selectedThread.libraryName || 'المكتبة'} (المكتبة)`
                      : formatNameWithRole(selectedThread.userName, selectedThread.userRole)}
                  </div>
                  {isFullAdmin && (
                    <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate leading-tight mt-0.5">
                      {selectedAsCustomer
                        ? 'أنت تراسل المكتبة مباشرة'
                        : `المكتبة: ${selectedThread.libraryName}`}
                    </div>
                  )}
                </div>
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                {(() => {
                  const peerUid = selectedAsCustomer ? selectedThread.libraryUid : selectedThread.userUid;
                  const peerName = selectedAsCustomer
                    ? selectedThread.libraryName || 'المكتبة'
                    : selectedThread.userName || 'عميل';
                  const peerRole = selectedAsCustomer ? 'librarian' : selectedThread.userRole || 'student';
                  if (!peerUid || peerUid === 'main' || peerUid === actorUid) return null;
                  return (
                    <button
                      type="button"
                      onClick={() =>
                        void startCall({
                          uid: peerUid,
                          name: peerName,
                          role: peerRole,
                          context: 'library',
                          threadId: selectedThread.threadId,
                        })
                      }
                      aria-label={`مكالمة صوتية مع ${peerName}`}
                      title={`مكالمة صوتية عبر LiveKit`}
                      className="inline-flex h-8 shrink-0 items-center gap-1 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white px-2.5 text-[11px] font-bold cursor-pointer transition-colors"
                    >
                      <Phone className="w-3.5 h-3.5" />
                      <span className="hidden sm:inline">اتصال</span>
                    </button>
                  );
                })()}
                {!selectedAsCustomer && selectedThread.userPhone && (
                  <a
                    href={`tel:${selectedThread.userPhone.replace(/\s+/g, '')}`}
                    dir="ltr"
                    className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 hover:bg-blue-50 dark:hover:bg-blue-950/40 px-2.5 py-1.5 text-[11px] font-mono font-semibold text-[#0B57D0] dark:text-blue-400 transition-colors shrink-0"
                  >
                    <Phone className="w-3.5 h-3.5" />
                    <span className="hidden sm:inline">{selectedThread.userPhone}</span>
                  </a>
                )}
                {isFullAdmin && (
                  <button
                    type="button"
                    onClick={() =>
                      setThreadToDelete({
                        id: selectedThread.threadId,
                        name: selectedAsCustomer
                          ? `${selectedThread.libraryName || 'المكتبة'} (المكتبة)`
                          : formatNameWithRole(selectedThread.userName, selectedThread.userRole),
                      })
                    }
                    aria-label="حذف المحادثة"
                    title="حذف المحادثة نهائيًا"
                    className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-red-200/80 bg-red-50/70 text-red-600 transition hover:bg-red-100 dark:border-red-900/60 dark:bg-red-950/35 dark:text-red-400 dark:hover:bg-red-950/60 cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
            </header>

            {/* Messages Scroll Area */}
            <div className="relative flex-1 min-h-0">
              <div
                ref={scrollContainerRef}
                onScroll={handleMessagesScroll}
                className="h-full overflow-y-auto overscroll-contain px-3.5 py-3 space-y-1.5"
              >
                {loadingMsgs && timeline.length === 0 ? (
                  <div className="flex h-full items-center justify-center text-xs text-slate-500 gap-2">
                    <Loader2 className="w-4 h-4 animate-spin" />
                    جاري تحميل الرسائل...
                  </div>
                ) : timeline.length === 0 ? (
                  <div className="flex h-full flex-col items-center justify-center text-center space-y-2 px-4">
                    <MessageCircle className="w-8 h-8 text-slate-300 dark:text-slate-700" />
                    <div className="text-xs font-semibold text-slate-500">
                      ابدأ المحادثة مع{' '}
                      {selectedAsCustomer ? selectedThread.libraryName : selectedThread.userName}
                    </div>
                  </div>
                ) : (
                  timeline.map((item, idx) => {
                    if (item.kind === 'call') {
                      const peerUid = selectedAsCustomer
                        ? selectedThread.libraryUid
                        : selectedThread.userUid;
                      const peerName = selectedAsCustomer
                        ? selectedThread.libraryName || 'المكتبة'
                        : selectedThread.userName || 'عميل';
                      const peerRole = selectedAsCustomer
                        ? 'librarian'
                        : selectedThread.userRole || 'student';
                      const canRedial = Boolean(peerUid && peerUid !== 'main' && peerUid !== actorUid);
                      return (
                        <ChatCallLogBubble
                          key={item.id}
                          call={item.call}
                          viewerUid={actorUid}
                          isObserver={isAdmin}
                          align={
                            selectedAsCustomer
                              ? item.call.callerUid === actorUid
                                ? 'mine'
                                : 'other'
                              : item.call.callerUid === selectedThread.userUid
                                ? 'other'
                                : 'mine'
                          }
                          onCallback={
                            canRedial
                              ? () =>
                                  void startCall({
                                    uid: peerUid,
                                    name: peerName,
                                    role: peerRole,
                                    context: 'library',
                                    threadId: selectedThread.threadId,
                                  })
                              : undefined
                          }
                        />
                      );
                    }
                    const m = item.message;
                    const isMine = selectedAsCustomer
                      ? m.senderUid === actorUid
                      : m.senderUid !== selectedThread.userUid;
                    const msgMs = tsToMs(m.createdAt);
                    const seenByOther = isMine && msgMs > 0 && otherPartyReadMs >= msgMs;
                    const prevItem = idx > 0 ? timeline[idx - 1] : null;
                    const sameSenderAsPrev =
                      prevItem?.kind === 'message' && prevItem.message.senderUid === m.senderUid;
                    return (
                      <div
                        key={item.id}
                        className={`flex flex-col ${isMine ? 'items-start' : 'items-end'} ${
                          sameSenderAsPrev ? 'pt-0.5' : 'pt-2'
                        }`}
                      >
                        <div
                          className={`max-w-[80%] rounded-2xl px-3.5 py-2 text-[13px] leading-relaxed whitespace-pre-wrap break-words ${
                            isMine
                              ? `bg-[#0B57D0] text-white ${sameSenderAsPrev ? 'rounded-tr-md' : 'rounded-br-sm'}`
                              : `bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 border border-slate-200/80 dark:border-slate-700 ${
                                  sameSenderAsPrev ? 'rounded-tl-md' : 'rounded-bl-sm'
                                }`
                          }`}
                        >
                          {!sameSenderAsPrev && (
                            <div
                              className={`text-[10px] font-bold mb-0.5 ${
                                isMine ? 'text-blue-100' : 'text-[#0B57D0] dark:text-blue-400'
                              }`}
                            >
                              {formatNameWithRole(m.senderName, m.senderRole)}
                            </div>
                          )}
                          <p>{m.text}</p>
                          <div
                            className={`mt-1 flex items-center justify-end gap-1 text-[10px] ${
                              isMine ? 'text-blue-100/90' : 'text-slate-400 dark:text-slate-500'
                            }`}
                          >
                            <span>{m.createdAt ? formatArabicDate(m.createdAt) : 'الآن'}</span>
                            {isMine && renderReceipt(msgMs, seenByOther, m.id === lastOutgoingMsgId)}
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
                  className="absolute bottom-3 left-1/2 -translate-x-1/2 inline-flex items-center gap-1 rounded-full bg-[#0B57D0] text-white px-3 py-1.5 text-[11px] font-bold shadow-lg hover:bg-[#0842A0] cursor-pointer"
                >
                  <ArrowDown className="w-3.5 h-3.5" />
                  رسائل جديدة
                </button>
              )}
            </div>

            {/* Pinned Bottom Composer */}
            {canReply && (
              <form
                onSubmit={handleSendReply}
                className="px-2.5 sm:px-3 pt-2.5 pb-[max(0.625rem,env(safe-area-inset-bottom))] border-t border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 flex items-end gap-2 shrink-0"
              >
                <textarea
                  ref={textareaRef}
                  rows={1}
                  enterKeyHint="send"
                  maxLength={1000}
                  value={replyText}
                  onChange={(e) => setReplyText(e.target.value)}
                  onKeyDown={handleKeyDown}
                  placeholder="اكتب رسالتك..."
                  className="flex-1 min-w-0 min-h-[40px] resize-none rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3.5 py-2 text-base sm:text-sm leading-5 text-slate-900 dark:text-white focus:border-[#0B57D0] focus:ring-2 focus:ring-[#0B57D0]/15 focus:outline-none max-h-[108px] overflow-y-auto"
                />
                <button
                  type="submit"
                  disabled={sending || !replyText.trim()}
                  className="inline-flex h-10 w-10 sm:w-auto sm:px-4 items-center justify-center gap-1.5 rounded-xl bg-[#0B57D0] text-xs font-bold text-white hover:bg-[#0842A0] disabled:opacity-45 cursor-pointer shrink-0 transition-colors"
                  aria-label="إرسال"
                >
                  {sending ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4 rotate-180 sm:rotate-0" />}
                  <span className="hidden sm:inline">إرسال</span>
                </button>
              </form>
            )}
          </>
        ) : (
          <div className="flex-1 flex flex-col items-center justify-center text-center p-6 space-y-2">
            <MessageCircle className="w-9 h-9 text-slate-300 dark:text-slate-700" />
            <div className="text-xs font-semibold text-slate-500">اختر محادثة من القائمة لبدء الرد</div>
          </div>
        )}
      </section>

      {/* Delete Library Chat Confirmation Modal */}
      {threadToDelete && (
        <div
          className="fixed inset-0 z-[70] flex items-center justify-center bg-slate-950/55 p-4 backdrop-blur-[1px]"
          dir="rtl"
          role="dialog"
          aria-modal="true"
          aria-labelledby="delete-library-chat-title"
          onClick={() => {
            if (!deletingThread) setThreadToDelete(null);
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
                  id="delete-library-chat-title"
                  className="text-sm font-extrabold text-slate-900 dark:text-white"
                >
                  حذف المحادثة نهائيًا؟
                </h3>
                <p className="text-xs leading-relaxed text-slate-600 dark:text-slate-300">
                  سيتم حذف محادثة{' '}
                  <span className="font-bold text-slate-900 dark:text-white">{threadToDelete.name}</span>{' '}
                  وجميع الرسائل بداخلها نهائيًا ولا يمكن التراجع عن ذلك.
                </p>
              </div>
            </div>

            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                disabled={deletingThread}
                onClick={() => setThreadToDelete(null)}
                className="rounded-xl border border-slate-200 bg-white px-4 py-2 text-xs font-bold text-slate-700 transition hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700 cursor-pointer"
              >
                إلغاء
              </button>
              <button
                type="button"
                disabled={deletingThread}
                onClick={() => void handleConfirmDeleteThread()}
                className="inline-flex items-center gap-1.5 rounded-xl bg-red-600 px-4 py-2 text-xs font-bold text-white transition hover:bg-red-700 disabled:opacity-60 cursor-pointer"
              >
                {deletingThread ? (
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
