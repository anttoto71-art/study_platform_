import React, {useEffect, useMemo, useRef, useState} from 'react';
import {
  ArrowRight,
  CheckCheck,
  GraduationCap,
  MessageSquare,
  Phone,
  Search,
  Send,
  Trash2,
} from 'lucide-react';
import {
  addDoc,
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
  where,
} from 'firebase/firestore';
import {db} from '../lib/firebase';
import {useApp} from '../contexts/AppContext';
import {useVoiceCall} from '../contexts/VoiceCallContext';
import {UserAvatar} from './UserAvatar';
import {deleteChatThreadWithMessages} from '../utils/chatCleanup';
import {timestampToMs} from '../utils/browserNotifications';
import {
  buildTeacherStudentThreadId,
  type TeacherStudentChatTarget,
} from '../utils/teacherStudentChat';
import {
  getGradeShort,
  type TeacherEnrollment,
  type TeacherStudentMessage,
  type TeacherStudentThread,
  type UserRoleTag,
} from '../types';

interface TeacherStudentChatsPanelProps {
  externalTarget?: TeacherStudentChatTarget | null;
  onExternalTargetConsumed?: () => void;
  onUnreadChange?: (count: number) => void;
}

interface ThreadEntry {
  threadId: string;
  teacherUid: string;
  teacherName: string;
  teacherPhotoURL?: string;
  studentUid: string;
  studentName: string;
  studentPhotoURL?: string;
  gradeId: number;
  thread?: TeacherStudentThread;
  enrolledApproved: boolean;
}

function formatMsgTime(ts?: TeacherStudentMessage['createdAt']): string {
  const ms = timestampToMs(ts);
  if (!ms) return '';
  return new Date(ms).toLocaleTimeString('ar-EG', {hour: '2-digit', minute: '2-digit'});
}

function safeGradeId(g?: number): number {
  return typeof g === 'number' && g >= 4 && g <= 9 ? g : 7;
}

export const TeacherStudentChatsPanel: React.FC<TeacherStudentChatsPanelProps> = ({
  externalTarget,
  onExternalTargetConsumed,
  onUnreadChange,
}) => {
  const {
    user,
    profile,
    isAdmin,
    isFullAdmin,
    isTeacher,
    isStaff,
    adminDisplayName,
    adminPhotoURL,
    showToast,
  } = useApp();
  const {startCall} = useVoiceCall();

  const [threads, setThreads] = useState<TeacherStudentThread[]>([]);
  const [enrollments, setEnrollments] = useState<TeacherEnrollment[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [messages, setMessages] = useState<TeacherStudentMessage[]>([]);
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [search, setSearch] = useState('');
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [pendingTarget, setPendingTarget] = useState<TeacherStudentChatTarget | null>(null);

  const listRef = useRef<HTMLDivElement | null>(null);
  const myRole: UserRoleTag = isFullAdmin ? 'admin' : isAdmin ? 'viewer' : isTeacher ? 'teacher' : 'student';
  const myName = useMemo(() => {
    if (isStaff && adminDisplayName) return adminDisplayName.slice(0, 100);
    return (profile?.displayName || user?.displayName || user?.email?.split('@')[0] || 'مستخدم').slice(0, 100);
  }, [adminDisplayName, isStaff, profile?.displayName, user?.displayName, user?.email]);
  const myPhotoURL = ((isStaff ? adminPhotoURL : profile?.photoURL) || user?.photoURL || '').slice(0, 500);

  // Subscribe to threads scoped to role (no composite index needed)
  useEffect(() => {
    if (!user?.uid) {
      setThreads([]);
      return;
    }
    const q = isAdmin
      ? query(collection(db, 'teacherStudentThreads'), limit(80))
      : isTeacher
        ? query(collection(db, 'teacherStudentThreads'), where('teacherUid', '==', user.uid), limit(80))
        : query(collection(db, 'teacherStudentThreads'), where('studentUid', '==', user.uid), limit(60));

    const unsub = onSnapshot(
      q,
      (snap) => {
        const list = snap.docs
          .map((d) => ({...(d.data() as TeacherStudentThread), threadId: (d.data() as TeacherStudentThread).threadId || d.id}))
          .sort((a, b) => timestampToMs(b.updatedAt) - timestampToMs(a.updatedAt));
        setThreads(list);
      },
      (err) => {
        console.warn('teacherStudentThreads listener warning:', err);
      },
    );
    return () => unsub();
  }, [isAdmin, isTeacher, user?.uid]);

  // Subscribe to approved enrollments so teachers/students can start a chat with any approved peer
  useEffect(() => {
    if (!user?.uid || isAdmin) {
      setEnrollments([]);
      return;
    }
    const q = isTeacher
      ? query(collection(db, 'teacherEnrollments'), where('teacherUid', '==', user.uid), limit(120))
      : query(collection(db, 'teacherEnrollments'), where('studentUid', '==', user.uid), limit(60));

    const unsub = onSnapshot(
      q,
      (snap) => {
        const list = snap.docs
          .map((d) => ({...(d.data() as TeacherEnrollment), id: d.id}))
          .filter((e) => e.status === 'approved');
        setEnrollments(list);
      },
      (err) => {
        console.warn('teacherEnrollments listener warning:', err);
      },
    );
    return () => unsub();
  }, [isAdmin, isTeacher, user?.uid]);

  // Merge threads + approved enrollments into a unified list
  const entries = useMemo<ThreadEntry[]>(() => {
    const byId = new Map<string, ThreadEntry>();
    for (const e of enrollments) {
      if (!e.teacherUid || !e.studentUid) continue;
      const tid = buildTeacherStudentThreadId(e.teacherUid, e.studentUid);
      byId.set(tid, {
        threadId: tid,
        teacherUid: e.teacherUid,
        teacherName: e.teacherName || 'معلم',
        teacherPhotoURL: '',
        studentUid: e.studentUid,
        studentName: e.studentName || 'طالب',
        studentPhotoURL: e.studentPhotoURL || '',
        gradeId: safeGradeId(e.gradeId),
        enrolledApproved: true,
      });
    }
    for (const t of threads) {
      const existing = byId.get(t.threadId);
      if (existing) {
        byId.set(t.threadId, {
          ...existing,
          teacherName: t.teacherName || existing.teacherName,
          teacherPhotoURL: t.teacherPhotoURL || existing.teacherPhotoURL,
          studentName: t.studentName || existing.studentName,
          studentPhotoURL: t.studentPhotoURL || existing.studentPhotoURL,
          gradeId: safeGradeId(t.gradeId || existing.gradeId),
          thread: t,
        });
      } else {
        byId.set(t.threadId, {
          threadId: t.threadId,
          teacherUid: t.teacherUid,
          teacherName: t.teacherName || 'معلم',
          teacherPhotoURL: t.teacherPhotoURL || '',
          studentUid: t.studentUid,
          studentName: t.studentName || 'طالب',
          studentPhotoURL: t.studentPhotoURL || '',
          gradeId: safeGradeId(t.gradeId),
          thread: t,
          enrolledApproved: isAdmin,
        });
      }
    }
    if (pendingTarget) {
      const tid = buildTeacherStudentThreadId(pendingTarget.teacherUid, pendingTarget.studentUid);
      if (!byId.has(tid)) {
        byId.set(tid, {
          threadId: tid,
          teacherUid: pendingTarget.teacherUid,
          teacherName: pendingTarget.teacherName || 'معلم',
          teacherPhotoURL: pendingTarget.teacherPhotoURL || '',
          studentUid: pendingTarget.studentUid,
          studentName: pendingTarget.studentName || 'طالب',
          studentPhotoURL: pendingTarget.studentPhotoURL || '',
          gradeId: safeGradeId(pendingTarget.studentGradeId),
          enrolledApproved: true,
        });
      }
    }

    return Array.from(byId.values()).sort((a, b) => {
      const aTime = timestampToMs(a.thread?.updatedAt);
      const bTime = timestampToMs(b.thread?.updatedAt);
      if (aTime !== bTime) return bTime - aTime;
      const aLabel = isTeacher ? a.studentName : a.teacherName;
      const bLabel = isTeacher ? b.studentName : b.teacherName;
      return aLabel.localeCompare(bLabel, 'ar');
    });
  }, [enrollments, isAdmin, isTeacher, pendingTarget, threads]);

  // Report unread count to parent tab badge
  useEffect(() => {
    if (!onUnreadChange) return;
    const total = threads.reduce((sum, t) => {
      if (isTeacher) return sum + (t.unreadForTeacher || 0);
      if (!isStaff) return sum + (t.unreadForStudent || 0);
      return sum;
    }, 0);
    onUnreadChange(total);
  }, [isStaff, isTeacher, onUnreadChange, threads]);

  // Handle external open-chat requests (from AdminTeacherStudentsTab / TeachersPage / VoiceCallHub)
  useEffect(() => {
    if (!externalTarget) return;
    const tid = buildTeacherStudentThreadId(externalTarget.teacherUid, externalTarget.studentUid);
    setPendingTarget(externalTarget);
    setSelectedId(tid);
    onExternalTargetConsumed?.();
  }, [externalTarget, onExternalTargetConsumed]);

  const activeEntry = useMemo(
    () => entries.find((e) => e.threadId === selectedId) || null,
    [entries, selectedId],
  );

  // Subscribe to messages for the active thread (only if thread doc exists in Firestore)
  const activeThreadExists = Boolean(activeEntry?.thread);
  useEffect(() => {
    if (!selectedId || !activeThreadExists) {
      setMessages([]);
      return;
    }
    const q = query(
      collection(db, 'teacherStudentThreads', selectedId, 'messages'),
      orderBy('createdAt', 'asc'),
      limit(120),
    );
    const unsub = onSnapshot(
      q,
      (snap) => {
        setMessages(
          snap.docs.map((d) => ({
            id: d.id,
            ...(d.data() as Omit<TeacherStudentMessage, 'id'>),
          })),
        );
      },
      (err) => {
        console.warn('teacherStudentMessages listener warning:', err);
      },
    );
    return () => unsub();
  }, [activeThreadExists, selectedId]);

  // Scroll container to bottom when new messages arrive
  useEffect(() => {
    const el = listRef.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
  }, [messages.length, selectedId]);

  // Mark thread as read when opened by participant
  useEffect(() => {
    if (!activeEntry?.thread || !user?.uid || isAdmin) return;
    const t = activeEntry.thread;
    if (isTeacher && (t.unreadForTeacher || 0) > 0) {
      void updateDoc(doc(db, 'teacherStudentThreads', t.threadId), {
        unreadForTeacher: 0,
        teacherLastReadAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      }).catch(() => {});
    } else if (!isStaff && (t.unreadForStudent || 0) > 0) {
      void updateDoc(doc(db, 'teacherStudentThreads', t.threadId), {
        unreadForStudent: 0,
        studentLastReadAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      }).catch(() => {});
    }
  }, [activeEntry?.thread, isAdmin, isStaff, isTeacher, user?.uid]);

  const filteredEntries = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return entries;
    return entries.filter((e) => {
      return (
        e.teacherName.toLowerCase().includes(q) ||
        e.studentName.toLowerCase().includes(q) ||
        (e.thread?.lastMessageText || '').toLowerCase().includes(q)
      );
    });
  }, [entries, search]);

  const canReply = Boolean(activeEntry && (isFullAdmin || isTeacher || !isStaff));

  const handleSend = async (e: React.FormEvent) => {
    e.preventDefault();
    const text = draft.trim();
    if (!text || !activeEntry || !user?.uid || sending || !canReply) return;
    setSending(true);
    setDraft('');

    const tid = activeEntry.threadId;
    const preview = text.slice(0, 380);

    try {
      const threadRef = doc(db, 'teacherStudentThreads', tid);
      const existingSnap = await getDoc(threadRef);
      const currentUnreadTeacher = activeEntry.thread?.unreadForTeacher || 0;
      const currentUnreadStudent = activeEntry.thread?.unreadForStudent || 0;

      if (!existingSnap.exists()) {
        const createPayload: Record<string, unknown> = {
          threadId: tid,
          teacherUid: activeEntry.teacherUid,
          teacherName: (isTeacher ? myName : activeEntry.teacherName || 'معلم').slice(0, 120),
          studentUid: activeEntry.studentUid,
          studentName: (!isStaff ? myName : activeEntry.studentName || 'طالب').slice(0, 120),
          gradeId: safeGradeId(!isStaff ? profile?.gradeId || activeEntry.gradeId : activeEntry.gradeId),
          lastMessageText: preview,
          lastSenderUid: user.uid,
          lastSenderName: myName.slice(0, 120),
          unreadForTeacher: isTeacher ? 0 : Math.min(9999, 1),
          unreadForStudent: !isStaff ? 0 : Math.min(9999, 1),
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        };
        const tPhoto = isTeacher ? myPhotoURL : activeEntry.teacherPhotoURL || '';
        const sPhoto = !isStaff ? myPhotoURL : activeEntry.studentPhotoURL || '';
        if (tPhoto) createPayload.teacherPhotoURL = tPhoto.slice(0, 500);
        if (sPhoto) createPayload.studentPhotoURL = sPhoto.slice(0, 500);
        if (isTeacher) createPayload.teacherLastReadAt = serverTimestamp();
        if (!isStaff) createPayload.studentLastReadAt = serverTimestamp();
        await setDoc(threadRef, createPayload);
      } else {
        const updatePayload: Record<string, unknown> = {
          lastMessageText: preview,
          lastSenderUid: user.uid,
          lastSenderName: myName.slice(0, 120),
          unreadForTeacher: isTeacher ? 0 : Math.min(9999, currentUnreadTeacher + 1),
          unreadForStudent: !isStaff ? 0 : Math.min(9999, currentUnreadStudent + 1),
          updatedAt: serverTimestamp(),
        };
        if (isTeacher) {
          updatePayload.teacherName = myName.slice(0, 120);
          if (myPhotoURL) updatePayload.teacherPhotoURL = myPhotoURL.slice(0, 500);
          updatePayload.teacherLastReadAt = serverTimestamp();
        } else if (!isStaff) {
          updatePayload.studentName = myName.slice(0, 120);
          if (myPhotoURL) updatePayload.studentPhotoURL = myPhotoURL.slice(0, 500);
          updatePayload.gradeId = safeGradeId(profile?.gradeId || activeEntry.gradeId);
          updatePayload.studentLastReadAt = serverTimestamp();
        }
        await updateDoc(threadRef, updatePayload);
      }

      await addDoc(collection(db, 'teacherStudentThreads', tid, 'messages'), {
        senderUid: user.uid,
        senderName: myName.slice(0, 120),
        senderRole: myRole,
        text: text.slice(0, 1000),
        createdAt: serverTimestamp(),
      });
    } catch (err) {
      console.error('Send teacher-student message error:', err);
      setDraft(text);
      showToast('تعذر إرسال الرسالة. تأكد من أن الطالب منضم ومعتمد لدى المعلم.', 'error');
    } finally {
      setSending(false);
    }
  };

  const handleDeleteThread = async (threadId: string) => {
    if (!isFullAdmin || deletingId) return;
    setDeletingId(threadId);
    try {
      await deleteChatThreadWithMessages('teacherStudentThreads', threadId);
      if (selectedId === threadId) setSelectedId(null);
      showToast('تم حذف المحادثة بنجاح.', 'info');
    } catch (err) {
      console.error('Delete teacher-student thread error:', err);
      showToast('تعذر حذف المحادثة.', 'error');
    } finally {
      setDeletingId(null);
    }
  };

  const getPeer = (entry: ThreadEntry) => {
    if (isTeacher) {
      return {
        uid: entry.studentUid,
        name: entry.studentName,
        photoURL: entry.studentPhotoURL,
        role: 'student' as UserRoleTag,
        subtitle: getGradeShort(entry.gradeId),
      };
    }
    if (!isStaff) {
      return {
        uid: entry.teacherUid,
        name: entry.teacherName,
        photoURL: entry.teacherPhotoURL,
        role: 'teacher' as UserRoleTag,
        subtitle: 'معلم منضم لديه',
      };
    }
    // Admin sees both names
    return {
      uid: entry.teacherUid,
      name: `${entry.teacherName} ↔ ${entry.studentName}`,
      photoURL: entry.teacherPhotoURL,
      role: 'teacher' as UserRoleTag,
      subtitle: getGradeShort(entry.gradeId),
    };
  };

  // Detail view
  if (activeEntry) {
    const peer = getPeer(activeEntry);
    const callTarget = isTeacher
      ? {
          uid: activeEntry.studentUid,
          name: activeEntry.studentName,
          photoURL: activeEntry.studentPhotoURL,
          role: 'student' as UserRoleTag,
        }
      : {
          uid: activeEntry.teacherUid,
          name: activeEntry.teacherName,
          photoURL: activeEntry.teacherPhotoURL,
          role: 'teacher' as UserRoleTag,
        };

    return (
      <div className="flex flex-1 min-h-0 flex-col bg-slate-50/70 dark:bg-slate-950/60">
        {/* Sub-header with back button, peer name, and Voice Call button on the left side (RTL end) */}
        <div className="flex items-center justify-between gap-2 px-3 py-2.5 bg-white dark:bg-slate-900 border-b border-slate-200 dark:border-slate-800 shrink-0">
          <div className="flex items-center gap-2 min-w-0">
            <button
              type="button"
              onClick={() => setSelectedId(null)}
              aria-label="العودة للقائمة"
              className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer shrink-0"
            >
              <ArrowRight className="w-4 h-4" />
            </button>
            <UserAvatar name={peer.name} photoURL={peer.photoURL} size="xs" />
            <div className="min-w-0">
              <div className="text-xs font-extrabold text-slate-900 dark:text-white truncate">{peer.name}</div>
              <div className="text-[10.5px] text-slate-500 dark:text-slate-400 truncate">{peer.subtitle}</div>
            </div>
          </div>

          <div className="flex items-center gap-1 shrink-0">
            {isFullAdmin && activeEntry.thread && (
              <button
                type="button"
                disabled={deletingId === activeEntry.threadId}
                onClick={() => void handleDeleteThread(activeEntry.threadId)}
                aria-label="حذف المحادثة"
                title="حذف المحادثة"
                className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-slate-500 hover:text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/40 cursor-pointer disabled:opacity-50"
              >
                <Trash2 className="w-4 h-4" />
              </button>
            )}
            <button
              type="button"
              onClick={() =>
                void startCall({
                  ...callTarget,
                  context: 'teacher_student',
                  threadId: activeEntry.threadId,
                })
              }
              aria-label={`مكالمة صوتية مع ${callTarget.name}`}
              title={`مكالمة صوتية مع ${callTarget.name}`}
              className="inline-flex h-8 items-center gap-1 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white px-2.5 text-[11px] font-bold cursor-pointer transition-colors"
            >
              <Phone className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">اتصال</span>
            </button>
          </div>
        </div>

        {/* Messages */}
        <div ref={listRef} className="flex-1 overflow-y-auto px-3 py-3 space-y-2.5 min-h-0">
          {messages.length === 0 ? (
            <div className="h-full flex flex-col items-center justify-center text-center px-4 py-8 text-slate-500 dark:text-slate-400">
              <MessageSquare className="w-8 h-8 mb-2 opacity-40" />
              <p className="text-xs font-bold">ابدأ المحادثة مع {callTarget.name}</p>
              <p className="text-[11px] mt-0.5">يمكنك إرسال رسالة نصية أو إجراء مكالمة صوتية مباشرة.</p>
            </div>
          ) : (
            messages.map((m) => {
              const mine = m.senderUid === user?.uid;
              return (
                <div key={m.id} className={`flex ${mine ? 'justify-start' : 'justify-end'}`}>
                  <div
                    className={`max-w-[82%] rounded-2xl px-3 py-2 text-xs leading-relaxed shadow-xs ${
                      mine
                        ? 'bg-[#0B57D0] text-white rounded-tr-sm'
                        : 'bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 border border-slate-200 dark:border-slate-700 rounded-tl-sm'
                    }`}
                  >
                    {isAdmin && (
                      <div className={`text-[10px] font-bold mb-0.5 ${mine ? 'text-blue-100' : 'text-[#0B57D0] dark:text-blue-400'}`}>
                        {m.senderName}
                      </div>
                    )}
                    <p className="whitespace-pre-wrap break-words">{m.text}</p>
                    <div
                      className={`mt-1 flex items-center justify-end gap-1 text-[10px] ${
                        mine ? 'text-blue-100/90' : 'text-slate-400'
                      }`}
                    >
                      <span>{formatMsgTime(m.createdAt)}</span>
                      {mine && <CheckCheck className="w-3 h-3" />}
                    </div>
                  </div>
                </div>
              );
            })
          )}
        </div>

        {/* Composer */}
        {canReply ? (
          <form
            onSubmit={(e) => void handleSend(e)}
            className="flex items-center gap-2 p-2.5 bg-white dark:bg-slate-900 border-t border-slate-200 dark:border-slate-800 shrink-0"
          >
            <input
              type="text"
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              maxLength={1000}
              placeholder="اكتب رسالتك..."
              className="flex-1 min-w-0 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3 py-2 text-xs text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-[#0B57D0]/30"
            />
            <button
              type="submit"
              disabled={!draft.trim() || sending}
              aria-label="إرسال الرسالة"
              className="inline-flex h-9 w-9 items-center justify-center rounded-xl bg-[#0B57D0] hover:bg-[#0842A0] text-white cursor-pointer disabled:opacity-40 shrink-0"
            >
              <Send className="w-4 h-4 rotate-180" />
            </button>
          </form>
        ) : (
          <div className="px-3 py-2 text-center text-[11px] text-slate-500 bg-white dark:bg-slate-900 border-t border-slate-200 dark:border-slate-800">
            وضع المعاينة فقط — لا يمكنك الرد في هذه المحادثة.
          </div>
        )}
      </div>
    );
  }

  // Master list view
  return (
    <div className="flex flex-1 min-h-0 flex-col bg-slate-50/50 dark:bg-slate-950/40">
      <div className="p-2.5 bg-white dark:bg-slate-900 border-b border-slate-200 dark:border-slate-800 shrink-0">
        <div className="relative">
          <Search className="w-3.5 h-3.5 text-slate-400 absolute right-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={isTeacher ? 'ابحث باسم الطالب المنضم...' : isAdmin ? 'ابحث باسم المعلم أو الطالب...' : 'ابحث باسم المعلم...'}
            className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 pr-8 pl-3 py-1.5 text-xs text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-[#0B57D0]/25"
          />
        </div>
      </div>

      <div className="flex-1 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800/70 min-h-0">
        {filteredEntries.length === 0 ? (
          <div className="flex flex-col items-center justify-center px-5 py-12 text-center text-slate-500 dark:text-slate-400">
            <GraduationCap className="w-9 h-9 mb-2 opacity-35" />
            <p className="text-xs font-bold text-slate-700 dark:text-slate-200">
              {isTeacher ? 'لا يوجد طلاب منضمون حاليًا' : isAdmin ? 'لا توجد محادثات معلم–طالب بعد' : 'لم تنضم لأي معلم بعد'}
            </p>
            <p className="text-[11px] mt-1 leading-relaxed">
              {isTeacher
                ? 'أي طالب توافق على انضمامه سيظهر هنا فورًا لبدء شات أو مكالمة صوتية مباشرة.'
                : 'بعد قبول انضمامك لدى المعلم ستتمكن من مراسلته والاتصال به صوتيًا من هنا.'}
            </p>
          </div>
        ) : (
          filteredEntries.map((entry) => {
            const peer = getPeer(entry);
            const unread = isTeacher
              ? entry.thread?.unreadForTeacher || 0
              : !isStaff
                ? entry.thread?.unreadForStudent || 0
                : 0;
            const callTarget = isTeacher
              ? {
                  uid: entry.studentUid,
                  name: entry.studentName,
                  photoURL: entry.studentPhotoURL,
                  role: 'student' as UserRoleTag,
                }
              : {
                  uid: entry.teacherUid,
                  name: entry.teacherName,
                  photoURL: entry.teacherPhotoURL,
                  role: 'teacher' as UserRoleTag,
                };

            return (
              <div
                key={entry.threadId}
                className="flex items-center gap-2 px-3 py-2.5 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800/60 transition-colors"
              >
                <button
                  type="button"
                  onClick={() => setSelectedId(entry.threadId)}
                  className="flex flex-1 items-center gap-2.5 min-w-0 text-right cursor-pointer"
                >
                  <UserAvatar name={peer.name} photoURL={peer.photoURL} size="sm" />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center justify-between gap-1.5">
                      <span className="text-xs font-bold text-slate-900 dark:text-white truncate">{peer.name}</span>
                      {unread > 0 && (
                        <span className="inline-flex h-4.5 min-w-4.5 items-center justify-center rounded-full bg-[#0B57D0] px-1 text-[10px] font-bold font-mono tabular-nums text-white shrink-0">
                          {unread > 99 ? '99+' : unread}
                        </span>
                      )}
                    </div>
                    <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate mt-0.5">
                      {entry.thread?.lastMessageText || `${peer.subtitle} · اضغط لبدء محادثة`}
                    </div>
                  </div>
                </button>

                <button
                  type="button"
                  onClick={() =>
                    void startCall({
                      ...callTarget,
                      context: 'teacher_student',
                      threadId: entry.threadId,
                    })
                  }
                  aria-label={`اتصال صوتي مع ${callTarget.name}`}
                  title="مكالمة صوتية"
                  className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-emerald-200 dark:border-emerald-900/60 bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-400 hover:bg-emerald-100 dark:hover:bg-emerald-900/60 cursor-pointer shrink-0"
                >
                  <Phone className="w-3.5 h-3.5" />
                </button>
              </div>
            );
          })
        )}
      </div>
    </div>
  );
};
