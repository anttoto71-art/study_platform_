import React, {useEffect, useMemo, useRef, useState} from 'react';
import {Check, CheckCheck, Clock, Loader2, MessageCircle, Send, X} from 'lucide-react';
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
  const [loading, setLoading] = useState(false);
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const bottomRef = useRef<HTMLDivElement | null>(null);
  const lastMarkedKeyRef = useRef<string>('');

  const threadId = library && user ? makeSafeId(`${library.uid}__${user.uid}`) : null;

  const senderRole: UserRoleTag =
    adminRole === 'admin'
      ? 'admin'
      : adminRole === 'viewer'
        ? 'viewer'
        : adminRole === 'teacher'
          ? 'teacher'
          : 'student';

  const senderName = (
    adminRole
      ? adminDisplayName || user?.displayName || (senderRole === 'teacher' ? 'المعلم' : 'إدارة المنصة')
      : profile?.displayName || user?.displayName || 'طالب'
  )
    .trim()
    .slice(0, 120);

  // Subscribe to thread metadata first; attach messages listener only once thread exists
  useEffect(() => {
    lastMarkedKeyRef.current = '';
    if (!threadId || !user || !library) {
      setThreadData(null);
      setMessages([]);
      return;
    }
    setLoading(true);
    let active = true;
    let unsubMsgs: (() => void) | null = null;

    const threadRef = doc(db, 'libraryChatThreads', threadId);
    const msgsQuery = query(
      collection(db, 'libraryChatThreads', threadId, 'messages'),
      orderBy('createdAt', 'asc'),
      limit(120),
    );

    const unsubThread = onSnapshot(
      threadRef,
      (snap) => {
        if (!active) return;
        if (!snap.exists()) {
          if (unsubMsgs) {
            unsubMsgs();
            unsubMsgs = null;
          }
          setThreadData(null);
          setMessages([]);
          setLoading(false);
          return;
        }
        const data = snap.data() as LibraryChatThread;
        setThreadData(data);
        if (!unsubMsgs) {
          unsubMsgs = onSnapshot(
            msgsQuery,
            (msgSnap) => {
              if (!active) return;
              setMessages(msgSnap.docs.map((d) => ({id: d.id, ...(d.data() as Omit<LibraryChatMessage, 'id'>)})));
              setLoading(false);
              window.setTimeout(() => bottomRef.current?.scrollIntoView({behavior: 'smooth'}), 40);
            },
            () => {
              if (!active) return;
              setMessages([]);
              setLoading(false);
            },
          );
        }
      },
      () => {
        if (!active) return;
        setThreadData(null);
        setMessages([]);
        setLoading(false);
      },
    );

    return () => {
      active = false;
      unsubThread();
      if (unsubMsgs) unsubMsgs();
    };
  }, [threadId, user, library]);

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
    for (let i = messages.length - 1; i >= 0; i--) {
      if (messages[i].senderUid === user.uid) return messages[i].id;
    }
    return null;
  }, [messages, user]);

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
    setSending(true);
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

      const msgRef = doc(collection(db, 'libraryChatThreads', threadId, 'messages'));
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

      setText('');
      window.setTimeout(() => bottomRef.current?.scrollIntoView({behavior: 'smooth'}), 40);
    } catch (err) {
      console.error('Library chat send error:', err);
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
            <div className="flex-1 overflow-y-auto p-4 space-y-3 bg-slate-50/40 dark:bg-slate-950/30">
              {loading ? (
                <div className="flex items-center justify-center py-12 text-xs text-slate-500 gap-2">
                  <Loader2 className="w-4 h-4 animate-spin" />
                  جاري تحميل المحادثة...
                </div>
              ) : messages.length === 0 ? (
                <div className="text-center py-12 space-y-2">
                  <MessageCircle className="w-8 h-8 text-slate-300 dark:text-slate-700 mx-auto" />
                  <div className="text-xs font-semibold text-slate-600 dark:text-slate-400">
                    ابدأ المحادثة الآن مع {library.name}
                  </div>
                </div>
              ) : (
                messages.map((m) => {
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
                        {!isMine && (
                          <div className="text-[10px] font-bold text-emerald-700 dark:text-emerald-400 mb-0.5">
                            {m.senderName}
                          </div>
                        )}
                        <p>{m.text}</p>
                        <div
                          className={`mt-1 flex items-center gap-1.5 text-[10px] ${
                            isMine ? 'text-blue-100' : 'text-slate-400 dark:text-slate-500'
                          }`}
                        >
                          <span>{formatArabicDate(m.createdAt)}</span>
                          {isMine && renderReceipt(msgMs, seenByLibrary, m.id === lastOutgoingMsgId)}
                        </div>
                      </div>
                    </div>
                  );
                })
              )}
              <div ref={bottomRef} />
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
