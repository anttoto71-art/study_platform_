import React, {useEffect, useMemo, useState} from 'react';
import {MessageCircle, X} from 'lucide-react';
import {collection, limit, onSnapshot, query, where} from 'firebase/firestore';
import {db} from '../lib/firebase';
import {useApp} from '../contexts/AppContext';
import type {LibraryChatThread} from '../types';
import {AdminLibraryChatsPanel} from '../pages/admin/AdminLibraryChatsPanel';

export const FloatingLibraryChat: React.FC = () => {
  const {user, isLibrarian, isFullAdmin, adminDisplayName, showToast} = useApp();
  const [open, setOpen] = useState(false);
  const [threads, setThreads] = useState<LibraryChatThread[]>([]);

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
        setThreads(snap.docs.map((d) => d.data() as LibraryChatThread));
      },
      () => setThreads([]),
    );
    return unsub;
  }, [user, isLibrarian, isFullAdmin]);

  const unreadCount = useMemo(
    () => threads.reduce((sum, t) => sum + (t.unreadForLibrary || 0), 0),
    [threads],
  );

  if (!user || !isLibrarian || isFullAdmin) return null;

  return (
    <>
      {open && (
        <div className="fixed inset-0 sm:inset-auto sm:bottom-24 sm:left-5 z-50 sm:w-[760px] sm:max-w-[calc(100vw-2.5rem)] flex flex-col bg-white dark:bg-slate-900 sm:rounded-2xl border border-slate-200 dark:border-slate-800 shadow-2xl overflow-hidden h-[100dvh] sm:h-[600px] sm:max-h-[calc(100vh-8rem)]">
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

          {/* Body */}
          <div className="flex-1 min-h-0 overflow-y-auto p-3 sm:p-4 bg-slate-50/50 dark:bg-slate-950/30">
            <AdminLibraryChatsPanel
              threads={threads}
              actorUid={user.uid}
              actorName={adminDisplayName || user.displayName || 'المكتبة'}
              isFullAdmin={false}
              canReply={true}
              showToast={showToast}
            />
          </div>
        </div>
      )}

      {/* Floating Toggle Button */}
      <button
        type="button"
        onClick={() => setOpen((prev) => !prev)}
        className="fixed bottom-5 left-5 z-40 inline-flex h-14 w-14 items-center justify-center rounded-full bg-[#0B57D0] text-white shadow-lg hover:bg-[#0842A0] active:scale-95 transition cursor-pointer"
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
