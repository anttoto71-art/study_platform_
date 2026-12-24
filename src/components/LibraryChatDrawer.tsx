import React, {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {ArrowDown, Check, CheckCheck, Clock, Loader2, MessageCircle, Send, X} from 'lucide-react';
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
import type {LibraryChatMessage, LibraryChatThread, TimestampLike, UserRoleTag} from '../types';
import {formatArabicDate} from '../utils/arabic';
import {triggerPushForPrintOrder} from '../utils/browserNotifications';
import {formatNameWithRole} from '../utils/printFiles';
import {UserAvatar} from './UserAvatar';

export interface ChatTargetLibrary {
  uid: string;
  name: string;
  photoURL?: string;
}

interface Props {
  library: ChatTargetLibrary | null;
  onClose: () => void;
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

export const LibraryChatDrawer: React.FC<Props> = ({library, onClose}) => {
  const {user, profile, adminRole, adminDisplayName, loginWithGoogle, showToast} = useApp();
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

  const threadId = library && user ? makeSafeId(`${library.uid}__${user.uid}`) : null;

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

  // Merge confirmed Firestore messages with any still-pending local optimistic sends
  const displayMessages = useMemo(() => {
    const seenIds = new Set(messages.map((m) => m.id));
    const pending = optimisticMessages.filter((m) => !seenIds.has(m.id));
    return pending.length > 0 ? [...messages, ...pending] : messages;
  }, [messages, optimisticMessages]);

  // Subscribe to thread metadata first; attach messages listener ONLY once thread is committed on server
  useEffect(() => {
    lastMarkedKeyRef.current = '';
    setOptimisticMessages([]);
    setShowJumpToBottom(false);
    isNearBottomRef.current = true;
    initialScrollPendingRef.current = true;
    prevMsgCountRef.current = 0;
    if (!threadId || !user || !library) {
      setThreadData(null);
      setMessages([]);
      return;
    }
    setLoading(true);
    let active = true;
    let unsubMsgs: (() => void) | null = null;
    let retryTimer: number | null = null;

    const threadRef = doc(db, 'libraryChatThreads', threadId);
    const msgsQuery = query(
      collection(db, 'libraryChatThreads', threadId, 'messages'),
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
          // Drop optimistic entries that are now present in the server snapshot
          const confirmedIds = new Set(serverList.map((m) => m.id));
          setOptimisticMessages((prev) =>
            prev.some((m) => confirmedIds.has(m.id)) ? prev.filter((m) => !confirmedIds.has(m.id)) : prev,
          );
          setLoading(false);
        },
        (err) => {
          if (!active) return;
          console.error('[LibraryChatDrawer] messages listener error:', err);
          // Detach broken listener so it can re-attach once thread creation propagates on the server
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
        const data = snap.data() as LibraryChatThread;
        setThreadData(data);
        // Wait until the thread exists on the server before querying subcollection messages
        // (avoids permission-denied race on the very first message when isLibraryChatParticipant checks exists())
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
  }, [threadId, user, library]);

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

  // Mark incoming library messages as read (updates unreadForUser & userLastReadAt only when needed)
  useEffect(() => {
    if (!threadId || !user || !user.emailVerified || !threadData) return;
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

    const markKey = `${threadId}:${latestIncomingMs}:${hasUnread ? 1 : 0}`;
    if (lastMarkedKeyRef.current === markKey) return;
    lastMarkedKeyRef.current = markKey;

    void updateDoc(doc(db, 'libraryChatThreads', threadId), {
      unreadForUser: 0,
      userLastReadAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    }).catch(() => {
      lastMarkedKeyRef.current = '';
    });
  }, [threadId, user, threadData, messages]);

  const lastOutgoingMsgId = useMemo(() => {
    if (!user) return null;
    for (let i = displayMessages.length - 1; i >= 0; i--) {
      if (displayMessages[i].senderUid === user.uid) return displayMessages[i].id;
    }
    return null;
  }, [displayMessages, user]);

  if (!library) return null;

  const libraryReadMs = tsToMs(threadData?.libraryLastReadAt);

  const handleSend = async (e: React.FormEvent) => {
    e.preventDefault();
    const clean = text.trim().slice(0, 1000);
    if (!clean || !user || !threadId || sending) return;
    if (!user.emailVerified) {
      showToast('يرجى توثيق بريدك الإلكتروني أولًا لإرسال رسالة للمكتبة.', 'error');
      return;
    }

    const msgRef = doc(collection(db, 'libraryChatThreads', threadId, 'messages'));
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
      const threadRef = doc(db, 'libraryChatThreads', threadId);
      const snap = await getDoc(threadRef);
      const preview = clean.slice(0, 400);
      const safeLibraryName = (library.name || 'المكتبة').trim().slice(0, 120) || 'المكتبة';

      if (!snap.exists()) {
        await setDoc(threadRef, {
          threadId,
          libraryUid: library.uid,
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
        tag: `lib-chat-${threadId}`,
      });
    } catch (err) {
      console.error('Library chat send error:', err);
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

  return (
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-slate-950/50 backdrop-blur-[2px] p-0 sm:p-4">
      <div className="w-full sm:max-w-lg h-[82vh] sm:h-[600px] rounded-t-2xl sm:rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-2xl flex flex-col overflow-hidden">
        {/* Header */}
        <div className="flex items-center justify-between gap-3 px-4 py-3 border-b border-slate-200 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-950/60 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            {library.photoURL ? (
              <img
                src={library.photoURL}
                alt={library.name}
                className="h-10 w-10 rounded-xl object-cover border border-slate-200 dark:border-slate-700 bg-white shrink-0"
              />
            ) : (
              <UserAvatar name={library.name} size="sm" />
            )}
            <div className="min-w-0">
              <div className="font-extrabold text-sm text-slate-900 dark:text-white truncate">
                محادثة مباشرة: {library.name}
              </div>
              <div className="text-[11px] text-slate-500 dark:text-slate-400">
                استفسر عن المنتجات أو الأسعار أو ملفات الطباعة مباشرة
              </div>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-2 rounded-lg text-slate-500 hover:bg-slate-200/70 dark:hover:bg-slate-800 cursor-pointer shrink-0"
            aria-label="إغلاق المحادثة"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        {!user ? (
          <div className="flex-1 flex flex-col items-center justify-center p-8 text-center space-y-4">
            <MessageCircle className="w-10 h-10 text-[#0B57D0]" />
            <div className="font-bold text-slate-900 dark:text-white">سجّل الدخول للتحدث مع {library.name}</div>
            <p className="text-xs text-slate-500 dark:text-slate-400 max-w-xs">
              المحادثة خاصة بك وتصلك ردود المكتبة فورًا داخل المنصة.
            </p>
            <button
              type="button"
              onClick={() => void loginWithGoogle()}
              className="rounded-lg bg-[#0B57D0] px-5 py-2.5 text-sm font-bold text-white hover:bg-[#0842A0] cursor-pointer"
            >
              تسجيل الدخول بحساب Google
            </button>
          </div>
        ) : (
          <>
            <div className="relative flex-1 min-h-0">
              <div
                ref={scrollContainerRef}
                onScroll={handleMessagesScroll}
                className="h-full overflow-y-auto overscroll-contain p-4 space-y-3 bg-slate-50/40 dark:bg-slate-950/30"
              >
                {loading && displayMessages.length === 0 ? (
                  <div className="flex items-center justify-center py-12 text-xs text-slate-500 gap-2">
                    <Loader2 className="w-4 h-4 animate-spin" />
                    جاري تحميل المحادثة...
                  </div>
                ) : displayMessages.length === 0 ? (
                  <div className="text-center py-12 space-y-2">
                    <MessageCircle className="w-8 h-8 text-slate-300 dark:text-slate-700 mx-auto" />
                    <div className="text-xs font-semibold text-slate-600 dark:text-slate-400">
                      ابدأ المحادثة الآن مع {library.name}
                    </div>
                  </div>
                ) : (
                  displayMessages.map((m) => {
                    const isMine = m.senderUid === user.uid;
                    const msgMs = tsToMs(m.createdAt);
                    const seenByLibrary = isMine && msgMs > 0 && libraryReadMs >= msgMs;
                    return (
                      <div
                        key={m.id}
                        className={`flex flex-col ${isMine ? 'items-start' : 'items-end'}`}
                      >
                        <div
                          className={`max-w-[82%] rounded-2xl px-3.5 py-2 text-sm leading-relaxed whitespace-pre-wrap break-words ${
                            isMine
                              ? 'bg-[#0B57D0] text-white rounded-br-sm'
                              : 'bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 border border-slate-200 dark:border-slate-700 rounded-bl-sm'
                          }`}
                        >
                          <div
                            className={`text-[10px] font-bold mb-0.5 ${
                              isMine ? 'text-blue-100' : 'text-emerald-700 dark:text-emerald-400'
                            }`}
                          >
                            {formatNameWithRole(m.senderName, m.senderRole)}
                          </div>
                          <p>{m.text}</p>
                          <div
                            className={`mt-1 flex items-center gap-1.5 text-[10px] ${
                              isMine ? 'text-blue-100' : 'text-slate-400 dark:text-slate-500'
                            }`}
                          >
                            <span>{m.createdAt ? formatArabicDate(m.createdAt) : 'الآن'}</span>
                            {isMine && renderReceipt(msgMs, seenByLibrary, m.id === lastOutgoingMsgId)}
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
                  className="absolute bottom-3 left-1/2 -translate-x-1/2 inline-flex items-center gap-1.5 rounded-full bg-[#0B57D0] text-white px-3.5 py-1.5 text-xs font-bold shadow-lg hover:bg-[#0842A0] cursor-pointer"
                >
                  <ArrowDown className="w-3.5 h-3.5" />
                  رسائل جديدة
                </button>
              )}
            </div>

            <form
              onSubmit={(e) => void handleSend(e)}
              className="p-3 border-t border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 flex items-center gap-2 shrink-0"
            >
              <input
                type="text"
                maxLength={1000}
                value={text}
                onChange={(e) => setText(e.target.value)}
                placeholder="اكتب رسالتك للمكتبة..."
                className="flex-1 min-w-0 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3.5 py-2.5 text-sm focus:border-[#0B57D0] focus:outline-none"
              />
              <button
                type="submit"
                disabled={sending || !text.trim()}
                className="inline-flex h-10 w-10 items-center justify-center rounded-xl bg-[#0B57D0] text-white hover:bg-[#0842A0] disabled:opacity-50 cursor-pointer shrink-0"
                aria-label="إرسال"
              >
                {sending ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />}
              </button>
            </form>
          </>
        )}
      </div>
    </div>
  );
};
