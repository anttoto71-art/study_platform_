import React, {useEffect, useMemo, useState} from 'react';
import {MessageCircle, X} from 'lucide-react';
import {collection, doc, getDoc, limit, onSnapshot, query, serverTimestamp, setDoc, where} from 'firebase/firestore';
import {db} from '../lib/firebase';
import {useApp} from '../contexts/AppContext';
import type {LibraryChatThread} from '../types';
import {AdminLibraryChatsPanel} from '../pages/admin/AdminLibraryChatsPanel';
import {
  OPEN_LIBRARY_CHAT_EVENT,
  OPEN_LIBRARY_CHAT_INBOX_EVENT,
  type OpenLibraryChatEventDetail,
} from '../utils/printFiles';

export const FloatingLibraryChat: React.FC = () => {
  const {user, isLibrarian, isFullAdmin, adminDisplayName, showToast} = useApp();
  const [open, setOpen] = useState(false);
  const [threads, setThreads] = useState<LibraryChatThread[]>([]);
  const [activeThreadId, setActiveThreadId] = useState<string | null>(null);
  const [mobileViewportStyle, setMobileViewportStyle] = useState<React.CSSProperties | undefined>(undefined);

  useEffect(() => {
    if (!open || typeof window === 'undefined') {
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
  }, [open]);

  useEffect(() => {
    if (!user || !isLibrarian || isFullAdmin) {
      setThreads([]);
      return;
    }
    const q = query(
      collection(db, 'libraryChatThreads'),
      where('libraryUid', 'in', [user.uid, 'main']),
      limit(100),
    );
    const unsub = onSnapshot(
      q,
      (snap) => {
        setThreads(
          snap.docs.map((d) => ({
            threadId: d.id,
            ...(d.data() as Omit<LibraryChatThread, 'threadId'>),
          })),
        );
      },
      (err) => {
        console.error('[FloatingLibraryChat] threads listener error:', err);
        setThreads([]);
      },
    );
    return unsub;
  }, [user, isLibrarian, isFullAdmin]);

  // Open direct chat with a specific sender when triggered from a print order card
  useEffect(() => {
    if (!user || !isLibrarian || isFullAdmin) return;
    const handleOpen = async (ev: Event) => {
      const detail = (ev as CustomEvent<OpenLibraryChatEventDetail>).detail;
      if (!detail || !detail.threadId || !detail.userUid) return;
      setOpen(true);
      setActiveThreadId(detail.threadId);
      try {
        const ref = doc(db, 'libraryChatThreads', detail.threadId);
        const snap = await getDoc(ref);
        if (!snap.exists()) {
          const payload: Record<string, unknown> = {
            threadId: detail.threadId,
            libraryUid: detail.libraryUid || user.uid,
            libraryName: (detail.libraryName || adminDisplayName || user.displayName || 'المكتبة').slice(0, 120),
            userUid: detail.userUid,
            userName: (detail.userName || 'مستخدم').slice(0, 120),
            userRole: detail.userRole || 'student',
            lastMessageText: '',
            lastSenderUid: user.uid,
            lastSenderName: (adminDisplayName || user.displayName || 'المكتبة').slice(0, 120),
            unreadForLibrary: 0,
            unreadForUser: 0,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          };
          if (detail.userPhone) payload.userPhone = detail.userPhone.slice(0, 30);
          await setDoc(ref, payload);
        }
      } catch (err) {
        console.error('Open library chat thread error:', err);
        showToast('تعذر فتح المحادثة المباشرة حاليًا.', 'error');
      }
    };
    const handleOpenInbox = () => {
      setOpen(true);
    };
    window.addEventListener(OPEN_LIBRARY_CHAT_EVENT, handleOpen);
    window.addEventListener(OPEN_LIBRARY_CHAT_INBOX_EVENT, handleOpenInbox);
    return () => {
      window.removeEventListener(OPEN_LIBRARY_CHAT_EVENT, handleOpen);
      window.removeEventListener(OPEN_LIBRARY_CHAT_INBOX_EVENT, handleOpenInbox);
    };
  }, [user, isLibrarian, isFullAdmin, adminDisplayName, showToast]);

  const unreadCount = useMemo(
    () => threads.reduce((sum, t) => sum + (t.unreadForLibrary || 0), 0),
    [threads],
  );

  if (!user || !isLibrarian || isFullAdmin) return null;

  return (
    <>
      {open && (
        <div
          style={mobileViewportStyle}
          className="fixed inset-0 sm:inset-auto sm:bottom-24 sm:left-5 z-50 w-full sm:w-[820px] sm:max-w-[calc(100vw-2.5rem)] flex flex-col bg-white dark:bg-slate-900 sm:rounded-2xl border-0 sm:border border-slate-200 dark:border-slate-800 shadow-2xl overflow-hidden h-[100dvh] sm:h-[min(620px,calc(100dvh-8rem))]"
        >
          {/* Header */}
          <div className="flex items-center justify-between gap-3 px-4 py-3 border-b border-slate-200 dark:border-slate-800 bg-slate-50/90 dark:bg-slate-950/70 shrink-0">
            <div className="flex items-center gap-2.5 min-w-0">
              <span className="inline-flex h-9 w-9 items-center justify-center rounded-xl bg-[#0B57D0] text-white shrink-0">
                <MessageCircle className="h-4 w-4" />
              </span>
              <div className="min-w-0">
                <h2 className="text-sm font-extrabold text-slate-900 dark:text-white truncate">
                  محادثات المكتبة المباشرة
                </h2>
                <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                  {threads.length} محادثة{unreadCount > 0 ? ` · ${unreadCount} غير مقروءة` : ''}
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setOpen(false)}
              className="p-2 rounded-lg text-slate-500 hover:bg-slate-200/70 dark:hover:bg-slate-800 cursor-pointer shrink-0"
              aria-label="إغلاق محادثات المكتبة"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          {/* Body: full-bleed chat inbox with zero nested outer scrollbar */}
          <div className="flex-1 min-h-0 overflow-hidden">
            <AdminLibraryChatsPanel
              threads={threads}
              actorUid={user.uid}
              actorName={adminDisplayName || user.displayName || 'المكتبة'}
              isFullAdmin={false}
              canReply={true}
              initialThreadId={activeThreadId}
              layout="floating"
              showToast={showToast}
            />
          </div>
        </div>
      )}

      {/* Floating Toggle Button */}
      <button
        type="button"
        onClick={() => setOpen((prev) => !prev)}
        className="fixed bottom-[calc(1.25rem+var(--mobile-nav-bottom-offset,0px))] lg:bottom-5 left-14 md:left-5 z-40 inline-flex h-14 w-14 items-center justify-center rounded-full bg-[#0B57D0] text-white shadow-lg hover:bg-[#0842A0] active:scale-95 transition-[bottom,transform,background-color] duration-250 ease-out cursor-pointer"
        aria-label={open ? 'إغلاق المحادثات' : 'فتح محادثات المكتبة'}
        title="محادثات المكتبة"
      >
        {open ? <X className="h-6 w-6" /> : <MessageCircle className="h-6 w-6" />}
        {!open && unreadCount > 0 && (
          <span className="absolute -top-1 -right-1 inline-flex h-6 min-w-6 items-center justify-center rounded-full bg-red-500 px-1.5 text-[11px] font-bold font-mono text-white ring-2 ring-white dark:ring-slate-950">
            {unreadCount > 99 ? '99+' : unreadCount}
          </span>
        )}
      </button>
    </>
  );
};
