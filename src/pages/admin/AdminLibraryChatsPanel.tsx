import React, {useEffect, useMemo, useRef, useState} from 'react';
import {Loader2, MessageCircle, Phone, Send} from 'lucide-react';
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
  ADMIN_ROLE_LABELS,
  type AdminRole,
  type LibraryChatMessage,
  type LibraryChatThread,
} from '../../types';
import {formatArabicDate} from '../../utils/arabic';
import {triggerPushForPrintOrder} from '../../utils/browserNotifications';
import {UserAvatar} from '../../components/UserAvatar';

interface Props {
  threads: LibraryChatThread[];
  actorUid: string;
  actorName: string;
  isFullAdmin: boolean;
  canReply: boolean;
  showToast: (text: string, tone?: 'info' | 'success' | 'error') => void;
}

export const AdminLibraryChatsPanel: React.FC<Props> = ({
  threads,
  actorUid,
  actorName,
  isFullAdmin,
  canReply,
  showToast,
}) => {
  const sortedThreads = useMemo(
    () =>
      [...threads].sort(
        (a, b) => (b.updatedAt?.seconds ?? 0) - (a.updatedAt?.seconds ?? 0),
      ),
    [threads],
  );

  const [selectedThreadId, setSelectedThreadId] = useState<string | null>(
    () => sortedThreads[0]?.threadId ?? null,
  );
  const [messages, setMessages] = useState<LibraryChatMessage[]>([]);
  const [loadingMsgs, setLoadingMsgs] = useState(false);
  const [replyText, setReplyText] = useState('');
  const [sending, setSending] = useState(false);
  const bottomRef = useRef<HTMLDivElement | null>(null);

  const selectedThread = useMemo(
    () => sortedThreads.find((t) => t.threadId === selectedThreadId) ?? sortedThreads[0] ?? null,
    [sortedThreads, selectedThreadId],
  );

  useEffect(() => {
    if (!selectedThread) {
      setMessages([]);
      return;
    }
    setLoadingMsgs(true);
    const tId = selectedThread.threadId;
    const unsub = onSnapshot(
      query(collection(db, 'libraryChatThreads', tId, 'messages'), orderBy('createdAt', 'asc'), limit(120)),
      (snap) => {
        setMessages(snap.docs.map((d) => ({id: d.id, ...(d.data() as Omit<LibraryChatMessage, 'id'>)})));
        setLoadingMsgs(false);
        window.setTimeout(() => bottomRef.current?.scrollIntoView({behavior: 'smooth'}), 40);
      },
      () => {
        setMessages([]);
        setLoadingMsgs(false);
      },
    );

    if (canReply && selectedThread.unreadForLibrary > 0) {
      void updateDoc(doc(db, 'libraryChatThreads', tId), {
        unreadForLibrary: 0,
        updatedAt: serverTimestamp(),
      }).catch(() => {});
    }

    return unsub;
  }, [selectedThread?.threadId, canReply]);

  const handleSendReply = async (e: React.FormEvent) => {
    e.preventDefault();
    const clean = replyText.trim().slice(0, 1000);
    if (!clean || !selectedThread || !canReply || sending) return;
    setSending(true);
    try {
      const tId = selectedThread.threadId;
      const safeName = (actorName || (isFullAdmin ? 'الإدارة' : 'المكتبة')).trim().slice(0, 120);
      const role = isFullAdmin ? 'admin' : 'librarian';

      await setDoc(doc(collection(db, 'libraryChatThreads', tId, 'messages')), {
        senderUid: actorUid,
        senderName: safeName,
        senderRole: role,
        text: clean,
        createdAt: serverTimestamp(),
      });

      await updateDoc(doc(db, 'libraryChatThreads', tId), {
        lastMessageText: clean.slice(0, 400),
        lastSenderUid: actorUid,
        lastSenderName: safeName,
        unreadForLibrary: 0,
        unreadForUser: Math.min(9999, (selectedThread.unreadForUser || 0) + 1),
        updatedAt: serverTimestamp(),
      });

      triggerPushForPrintOrder({
        direction: 'to_requester',
        targetUid: selectedThread.userUid,
        title: `رد جديد من ${selectedThread.libraryName}`,
        body: clean.slice(0, 160),
        url: '/print',
        tag: `lib-chat-reply-${tId}`,
      });

      setReplyText('');
      window.setTimeout(() => bottomRef.current?.scrollIntoView({behavior: 'smooth'}), 40);
    } catch (err) {
      console.error('Library chat reply error:', err);
      showToast('تعذر إرسال الرد.', 'error');
    } finally {
      setSending(false);
    }
  };

  if (sortedThreads.length === 0) {
    return (
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-10 text-center space-y-2">
        <MessageCircle className="w-8 h-8 text-slate-300 dark:text-slate-600 mx-auto" />
        <div className="font-bold text-slate-800 dark:text-slate-100">لا توجد محادثات بعد</div>
        <p className="text-xs text-slate-500 dark:text-slate-400">
          عندما يراسل الطلاب أو المعلمون أو الإدارة المكتبة من صفحة «المنتجات والطباعة» ستظهر الرسائل هنا مباشرة.
        </p>
      </div>
    );
  }

  return (
    <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
      {/* Threads list */}
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 divide-y divide-slate-100 dark:divide-slate-800 max-h-[540px] overflow-y-auto">
        {sortedThreads.map((t) => {
          const active = selectedThread?.threadId === t.threadId;
          const roleLabel =
            t.userRole === 'student'
              ? 'طالب'
              : ADMIN_ROLE_LABELS[t.userRole as AdminRole] || 'مستخدم';
          return (
            <button
              key={t.threadId}
              type="button"
              onClick={() => setSelectedThreadId(t.threadId)}
              className={`w-full text-right p-3.5 flex items-start gap-3 transition-colors cursor-pointer ${
                active ? 'bg-blue-50/80 dark:bg-blue-950/30' : 'hover:bg-slate-50 dark:hover:bg-slate-800/50'
              }`}
            >
              <UserAvatar name={t.userName} size="sm" />
              <div className="min-w-0 flex-1 space-y-0.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-bold text-xs text-slate-900 dark:text-white truncate">
                    {t.userName}
                  </span>
                  {t.unreadForLibrary > 0 && (
                    <span className="inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-red-500 px-1.5 text-[10px] font-bold font-mono text-white shrink-0">
                      {t.unreadForLibrary}
                    </span>
                  )}
                </div>
                <div className="text-[10px] font-semibold text-[#0B57D0] dark:text-blue-400">
                  {roleLabel} · {t.libraryName}
                </div>
                <div className="text-xs text-slate-500 dark:text-slate-400 truncate">
                  {t.lastMessageText}
                </div>
              </div>
            </button>
          );
        })}
      </div>

      {/* Active thread messages */}
      <div className="lg:col-span-2 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 flex flex-col h-[540px] overflow-hidden">
        {selectedThread && (
          <>
            <div className="px-4 py-3 border-b border-slate-100 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2 shrink-0">
              <div className="flex items-center gap-2.5 min-w-0">
                <UserAvatar name={selectedThread.userName} size="sm" />
                <div className="min-w-0">
                  <div className="font-bold text-sm text-slate-900 dark:text-white truncate">
                    {selectedThread.userName}
                  </div>
                  <div className="text-[11px] text-slate-500">
                    إلى: {selectedThread.libraryName}
                  </div>
                </div>
              </div>
              {selectedThread.userPhone && (
                <a
                  href={`tel:${selectedThread.userPhone.replace(/\s+/g, '')}`}
                  dir="ltr"
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-200 dark:border-slate-700 px-2.5 py-1 text-xs font-mono font-semibold text-[#0B57D0] dark:text-blue-400"
                >
                  <Phone className="w-3.5 h-3.5" />
                  {selectedThread.userPhone}
                </a>
              )}
            </div>

            <div className="flex-1 overflow-y-auto p-4 space-y-3 bg-slate-50/40 dark:bg-slate-950/30">
              {loadingMsgs ? (
                <div className="flex items-center justify-center py-12 text-xs text-slate-500 gap-2">
                  <Loader2 className="w-4 h-4 animate-spin" />
                  جاري تحميل الرسائل...
                </div>
              ) : (
                messages.map((m) => {
                  const isMine = m.senderUid === actorUid || m.senderRole === 'librarian';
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
                            isMine ? 'text-blue-100' : 'text-slate-500 dark:text-slate-400'
                          }`}
                        >
                          {m.senderName}
                        </div>
                        {m.text}
                      </div>
                      <span className="text-[10px] text-slate-400 mt-0.5 px-1">
                        {formatArabicDate(m.createdAt)}
                      </span>
                    </div>
                  );
                })
              )}
              <div ref={bottomRef} />
            </div>

            {canReply && (
              <form
                onSubmit={(e) => void handleSendReply(e)}
                className="p-3 border-t border-slate-100 dark:border-slate-800 flex items-center gap-2 shrink-0"
              >
                <input
                  type="text"
                  maxLength={1000}
                  value={replyText}
                  onChange={(e) => setReplyText(e.target.value)}
                  placeholder="اكتب رد المكتبة..."
                  className="flex-1 min-w-0 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3.5 py-2 text-sm focus:border-[#0B57D0] focus:outline-none"
                />
                <button
                  type="submit"
                  disabled={sending || !replyText.trim()}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-[#0B57D0] px-4 py-2 text-xs font-bold text-white hover:bg-[#0842A0] disabled:opacity-50 cursor-pointer shrink-0"
                >
                  {sending ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Send className="w-3.5 h-3.5" />}
                  إرسال
                </button>
              </form>
            )}
          </>
        )}
      </div>
    </div>
  );
};
