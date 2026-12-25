import React, {useEffect, useMemo, useState} from 'react';
import {createPortal} from 'react-dom';
import {
  Maximize2,
  MessageSquare,
  Mic,
  MicOff,
  Minimize2,
  Phone,
  PhoneIncoming,
  PhoneOff,
  Search,
  Volume2,
  X,
} from 'lucide-react';
import {collection, doc, getDoc, getDocs, limit, query, where} from 'firebase/firestore';
import {db} from '../lib/firebase';
import {useApp} from '../contexts/AppContext';
import {formatCallDuration, useVoiceCall, type VoiceCallTarget} from '../contexts/VoiceCallContext';
import {UserAvatar} from './UserAvatar';
import {dispatchOpenTeacherStudentChat} from '../utils/teacherStudentChat';
import {getGradeShort, type LibraryChatThread, type SupportChat, type TeacherEnrollment, type UserRoleTag} from '../types';

const ROLE_ARABIC: Record<UserRoleTag, string> = {
  admin: 'إدارة المنصة',
  viewer: 'مشرف المنصة',
  teacher: 'معلم',
  librarian: 'مكتبة / مطبعة',
  student: 'طالب',
};

interface ContactItem extends VoiceCallTarget {
  subtitle?: string;
  canChat?: boolean;
  teacherUid?: string;
  teacherName?: string;
  teacherPhotoURL?: string;
  studentUid?: string;
  studentName?: string;
  studentPhotoURL?: string;
  studentGradeId?: number;
}

export const VoiceCallOverlay: React.FC = () => {
  const {user, isAdmin, isTeacher, isLibrarian, isStaff, profile, adminDisplayName, adminPhotoURL} = useApp();
  const {
    phase,
    activeCall,
    incomingCall,
    muted,
    elapsedSeconds,
    callHubOpen,
    isMinimized,
    remoteConnected,
    statusNote,
    startCall,
    acceptCall,
    rejectCall,
    hangUp,
    toggleMute,
    closeCallHub,
    setMinimized,
  } = useVoiceCall();

  const [contacts, setContacts] = useState<ContactItem[]>([]);
  const [loadingContacts, setLoadingContacts] = useState(false);
  const [search, setSearch] = useState('');

  // Load real callable contacts whenever the Call Hub opens
  useEffect(() => {
    if (!callHubOpen || !user?.uid) return;
    let cancelled = false;
    setLoadingContacts(true);
    setSearch('');

    const loadContacts = async () => {
      const byUid = new Map<string, ContactItem>();
      const pushContact = (item: ContactItem) => {
        if (!item.uid || item.uid === user.uid) return;
        if (!byUid.has(item.uid)) {
          byUid.set(item.uid, item);
        }
      };

      try {
        // 1. Admin Support (available to non-admin users)
        if (!isAdmin) {
          const presenceSnap = await getDoc(doc(db, 'presence', 'admin_status')).catch(() => null);
          if (presenceSnap?.exists()) {
            const p = presenceSnap.data() as {adminUid?: string; displayName?: string; photoURL?: string; isOnline?: boolean};
            if (p.adminUid && p.adminUid !== user.uid) {
              pushContact({
                uid: p.adminUid,
                name: p.displayName || 'إدارة المنصة',
                photoURL: p.photoURL || '',
                role: 'admin',
                context: 'support',
                subtitle: p.isOnline ? 'متصل الآن · الدعم والإدارة' : 'الدعم والإدارة',
              });
            }
          }
        }

        // 2. Teacher -> all approved students
        if (isTeacher) {
          const snap = await getDocs(
            query(collection(db, 'teacherEnrollments'), where('teacherUid', '==', user.uid), limit(80)),
          ).catch(() => null);
          snap?.docs.forEach((d) => {
            const e = d.data() as TeacherEnrollment;
            if (e.status !== 'approved' || !e.studentUid) return;
            pushContact({
              uid: e.studentUid,
              name: e.studentName || 'طالب',
              photoURL: e.studentPhotoURL || '',
              role: 'student',
              context: 'teacher_student',
              threadId: `${user.uid}__${e.studentUid}`,
              subtitle: `طالب منضم · ${getGradeShort(e.gradeId)}`,
              canChat: true,
              teacherUid: user.uid,
              teacherName: adminDisplayName || user.displayName || 'المعلم',
              teacherPhotoURL: adminPhotoURL || user.photoURL || '',
              studentUid: e.studentUid,
              studentName: e.studentName || 'طالب',
              studentPhotoURL: e.studentPhotoURL || '',
              studentGradeId: e.gradeId,
            });
          });
        }

        // 3. Student -> approved teachers + chatted libraries
        if (!isStaff) {
          const [enrollSnap, libSnap] = await Promise.all([
            getDocs(query(collection(db, 'teacherEnrollments'), where('studentUid', '==', user.uid), limit(40))).catch(() => null),
            getDocs(query(collection(db, 'libraryChatThreads'), where('userUid', '==', user.uid), limit(30))).catch(() => null),
          ]);
          enrollSnap?.docs.forEach((d) => {
            const e = d.data() as TeacherEnrollment;
            if (e.status !== 'approved' || !e.teacherUid) return;
            pushContact({
              uid: e.teacherUid,
              name: e.teacherName || 'معلم',
              role: 'teacher',
              context: 'teacher_student',
              threadId: `${e.teacherUid}__${user.uid}`,
              subtitle: 'معلم منضم لديه',
              canChat: true,
              teacherUid: e.teacherUid,
              teacherName: e.teacherName || 'معلم',
              studentUid: user.uid,
              studentName: profile?.displayName || user.displayName || 'طالب',
              studentPhotoURL: profile?.photoURL || user.photoURL || '',
              studentGradeId: profile?.gradeId || e.gradeId || 7,
            });
          });
          libSnap?.docs.forEach((d) => {
            const t = d.data() as LibraryChatThread;
            if (!t.libraryUid || t.libraryUid === 'main') return;
            pushContact({
              uid: t.libraryUid,
              name: t.libraryName || 'مكتبة / مطبعة',
              role: 'librarian',
              context: 'library',
              threadId: t.threadId || d.id,
              subtitle: 'مكتبة / مطبعة',
            });
          });
        }

        // 4. Librarian -> customers from library threads
        if (isLibrarian) {
          const snap = await getDocs(
            query(collection(db, 'libraryChatThreads'), where('libraryUid', '==', user.uid), limit(40)),
          ).catch(() => null);
          snap?.docs.forEach((d) => {
            const t = d.data() as LibraryChatThread;
            if (!t.userUid) return;
            pushContact({
              uid: t.userUid,
              name: t.userName || 'عميل',
              role: t.userRole || 'student',
              context: 'library',
              threadId: t.threadId || d.id,
              subtitle: `عميل · ${ROLE_ARABIC[t.userRole || 'student']}`,
            });
          });
        }

        // 5. Admin / Viewer -> recent support chats + enrollments + library chats
        if (isAdmin) {
          const [supSnap, libSnap, enrollSnap] = await Promise.all([
            getDocs(query(collection(db, 'supportChats'), limit(35))).catch(() => null),
            getDocs(query(collection(db, 'libraryChatThreads'), limit(25))).catch(() => null),
            getDocs(query(collection(db, 'teacherEnrollments'), limit(30))).catch(() => null),
          ]);
          supSnap?.docs.forEach((d) => {
            const s = d.data() as SupportChat;
            const uid = s.studentUid || d.id;
            pushContact({
              uid,
              name: s.studentName || 'طالب',
              photoURL: s.studentPhotoURL || '',
              role: 'student',
              context: 'support',
              threadId: uid,
              subtitle: `دردشة الدعم · ${getGradeShort(s.gradeId)}`,
            });
          });
          libSnap?.docs.forEach((d) => {
            const t = d.data() as LibraryChatThread;
            if (t.libraryUid && t.libraryUid !== 'main') {
              pushContact({
                uid: t.libraryUid,
                name: t.libraryName || 'مكتبة / مطبعة',
                role: 'librarian',
                context: 'library',
                threadId: t.threadId || d.id,
                subtitle: 'مكتبة / مطبعة',
              });
            }
          });
          enrollSnap?.docs.forEach((d) => {
            const e = d.data() as TeacherEnrollment;
            if (e.teacherUid) {
              pushContact({
                uid: e.teacherUid,
                name: e.teacherName || 'معلم',
                role: 'teacher',
                context: 'direct',
                subtitle: 'معلم بالمنصة',
              });
            }
          });
        }
      } finally {
        if (!cancelled) {
          setContacts(Array.from(byUid.values()));
          setLoadingContacts(false);
        }
      }
    };

    void loadContacts();
    return () => {
      cancelled = true;
    };
  }, [adminDisplayName, adminPhotoURL, callHubOpen, isAdmin, isLibrarian, isStaff, isTeacher, profile?.displayName, profile?.gradeId, profile?.photoURL, user]);

  const filteredContacts = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return contacts;
    return contacts.filter(
      (c) =>
        c.name.toLowerCase().includes(q) ||
        (c.subtitle || '').toLowerCase().includes(q) ||
        ROLE_ARABIC[c.role].toLowerCase().includes(q),
    );
  }, [contacts, search]);

  if (typeof document === 'undefined') return null;

  const peer = activeCall
    ? activeCall.callerUid === user?.uid
      ? {name: activeCall.calleeName, photoURL: activeCall.calleePhotoURL, role: activeCall.calleeRole}
      : {name: activeCall.callerName, photoURL: activeCall.callerPhotoURL, role: activeCall.callerRole}
    : null;

  const showIncomingBanner = Boolean(incomingCall) && phase !== 'connected';
  const showActiveBanner = Boolean(activeCall) && (phase === 'calling' || phase === 'connecting' || phase === 'connected');

  return createPortal(
    <>
      {/* 1. Incoming Call Card */}
      {showIncomingBanner && incomingCall && (
        <div
          dir="rtl"
          role="alertdialog"
          aria-modal="true"
          aria-label="مكالمة صوتية واردة"
          className="fixed inset-x-3 top-16 sm:inset-x-auto sm:left-4 sm:top-20 sm:w-88 z-[80] rounded-2xl border border-emerald-200 dark:border-emerald-800/80 bg-white dark:bg-slate-900 shadow-2xl p-4 no-print"
        >
          <div className="flex items-center gap-3">
            <div className="relative shrink-0">
              <span className="absolute -inset-1 rounded-full bg-emerald-500/25 animate-ping" aria-hidden="true" />
              <UserAvatar name={incomingCall.callerName} photoURL={incomingCall.callerPhotoURL} size="md" />
            </div>
            <div className="min-w-0 flex-1">
              <div className="inline-flex items-center gap-1.5 text-[11px] font-bold text-emerald-700 dark:text-emerald-400">
                <PhoneIncoming className="w-3.5 h-3.5 animate-pulse" />
                مكالمة صوتية واردة
              </div>
              <div className="text-base font-extrabold text-slate-900 dark:text-white truncate">
                {incomingCall.callerName}
              </div>
              <div className="text-xs text-slate-500 dark:text-slate-400 truncate">
                {ROLE_ARABIC[incomingCall.callerRole] || 'مستخدم'}
              </div>
            </div>
          </div>

          <div className="mt-4 grid grid-cols-2 gap-2.5">
            <button
              type="button"
              onClick={() => void acceptCall(incomingCall)}
              className="inline-flex items-center justify-center gap-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-sm min-h-[48px] px-3 cursor-pointer transition-colors"
            >
              <Phone className="w-4 h-4" />
              رد
            </button>
            <button
              type="button"
              onClick={() => void rejectCall(incomingCall)}
              className="inline-flex items-center justify-center gap-2 rounded-xl bg-rose-600 hover:bg-rose-700 text-white font-bold text-sm min-h-[48px] px-3 cursor-pointer transition-colors"
            >
              <PhoneOff className="w-4 h-4" />
              رفض
            </button>
          </div>
        </div>
      )}

      {/* 2. Outgoing / Connected Call Floating Card or Minimized Pill */}
      {showActiveBanner && peer && (
        <div
          dir="rtl"
          role="region"
          aria-label="المكالمة الصوتية الحالية"
          className="fixed left-3 sm:left-4 z-[75] no-print"
          style={{bottom: 'calc(var(--mobile-nav-bottom-offset, 0px) + 1rem)'}}
        >
          {isMinimized ? (
            <div className="inline-flex items-center gap-2 rounded-full border border-emerald-500/40 bg-slate-900 text-white shadow-xl pl-2 pr-3 py-1.5">
              <span className="h-2 w-2 rounded-full bg-emerald-400 animate-pulse shrink-0" />
              <span className="text-xs font-bold max-w-[110px] truncate">{peer.name}</span>
              <span className="text-xs font-mono tabular-nums text-emerald-300">
                {phase === 'connected' ? formatCallDuration(elapsedSeconds) : '...'}
              </span>
              <button
                type="button"
                onClick={() => setMinimized(false)}
                aria-label="تكبير شاشة المكالمة"
                className="inline-flex h-8 w-8 items-center justify-center rounded-full bg-white/10 hover:bg-white/20 cursor-pointer"
              >
                <Maximize2 className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={() => void hangUp()}
                aria-label="إنهاء المكالمة"
                className="inline-flex h-8 w-8 items-center justify-center rounded-full bg-rose-600 hover:bg-rose-700 cursor-pointer"
              >
                <PhoneOff className="w-3.5 h-3.5" />
              </button>
            </div>
          ) : (
            <div className="w-[min(calc(100vw-1.5rem),21rem)] rounded-2xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 shadow-2xl p-4">
              <div className="flex items-start justify-between gap-2">
                <div className="flex items-center gap-3 min-w-0">
                  <div className="relative shrink-0">
                    <UserAvatar name={peer.name} photoURL={peer.photoURL} size="md" />
                    <span
                      className={`absolute -bottom-0.5 -left-0.5 h-3.5 w-3.5 rounded-full border-2 border-white dark:border-slate-900 ${
                        phase === 'connected' && remoteConnected
                          ? 'bg-emerald-500'
                          : 'bg-amber-400 animate-pulse'
                      }`}
                    />
                  </div>
                  <div className="min-w-0">
                    <div className="text-sm font-extrabold text-slate-900 dark:text-white truncate">{peer.name}</div>
                    <div className="text-[11px] font-semibold text-slate-500 dark:text-slate-400 truncate">
                      {ROLE_ARABIC[peer.role] || 'مستخدم'} · {statusNote || 'مكالمة صوتية'}
                    </div>
                    <div className="mt-0.5 flex items-center gap-1.5 text-xs font-mono font-bold tabular-nums text-emerald-700 dark:text-emerald-400">
                      <Volume2 className="w-3.5 h-3.5 shrink-0" />
                      {phase === 'connected' ? formatCallDuration(elapsedSeconds) : phase === 'calling' ? 'يرن الآن...' : 'جاري الاتصال...'}
                    </div>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setMinimized(true)}
                  aria-label="تصغير المكالمة"
                  title="تصغير"
                  className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 hover:text-slate-700 dark:hover:text-slate-200 cursor-pointer shrink-0"
                >
                  <Minimize2 className="w-4 h-4" />
                </button>
              </div>

              <div className="mt-4 flex items-center gap-2.5">
                <button
                  type="button"
                  disabled={phase !== 'connected'}
                  onClick={() => void toggleMute()}
                  className={`flex-1 inline-flex items-center justify-center gap-2 rounded-xl min-h-[44px] px-3 text-xs font-bold border transition-colors cursor-pointer disabled:opacity-50 ${
                    muted
                      ? 'bg-amber-50 border-amber-300 text-amber-800 dark:bg-amber-950/40 dark:border-amber-800 dark:text-amber-300'
                      : 'bg-slate-50 border-slate-200 text-slate-800 hover:bg-slate-100 dark:bg-slate-800 dark:border-slate-700 dark:text-slate-100 dark:hover:bg-slate-700'
                  }`}
                >
                  {muted ? <MicOff className="w-4 h-4" /> : <Mic className="w-4 h-4" />}
                  {muted ? 'إلغاء الكتم' : 'كتم المايك'}
                </button>
                <button
                  type="button"
                  onClick={() => void hangUp()}
                  className="flex-1 inline-flex items-center justify-center gap-2 rounded-xl min-h-[44px] px-3 bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold transition-colors cursor-pointer"
                >
                  <PhoneOff className="w-4 h-4" />
                  إنهاء
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {/* 3. Quick Voice Call Hub Modal (opened from Header phone button) */}
      {callHubOpen && user && (
        <div
          dir="rtl"
          className="fixed inset-0 z-[70] flex items-end sm:items-center justify-center p-0 sm:p-4 no-print"
          role="dialog"
          aria-modal="true"
          aria-label="المكالمات الصوتية"
        >
          <div className="absolute inset-0 bg-slate-950/55 backdrop-blur-[2px]" onClick={closeCallHub} aria-hidden="true" />
          <div className="relative w-full sm:max-w-md max-h-[82dvh] flex flex-col rounded-t-3xl sm:rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-2xl overflow-hidden pb-[env(safe-area-inset-bottom,0px)]">
            <div className="flex items-center justify-between px-4 py-3.5 border-b border-slate-100 dark:border-slate-800 shrink-0">
              <div className="flex items-center gap-2.5">
                <span className="inline-flex h-9 w-9 items-center justify-center rounded-xl bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-400">
                  <Phone className="w-4.5 h-4.5" />
                </span>
                <div>
                  <h2 className="text-sm font-extrabold text-slate-900 dark:text-white">المكالمات الصوتية</h2>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400">اتصال صوتي مباشر عبر LiveKit</p>
                </div>
              </div>
              <button
                type="button"
                onClick={closeCallHub}
                aria-label="إغلاق نافذة المكالمات"
                className="inline-flex h-9 w-9 items-center justify-center rounded-xl text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-3 border-b border-slate-100 dark:border-slate-800 shrink-0">
              <div className="relative">
                <Search className="w-4 h-4 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="ابحث بالاسم أو الصفة..."
                  className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 pr-9 pl-3 py-2.5 text-xs text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-emerald-500/30"
                />
              </div>
            </div>

            <div className="flex-1 overflow-y-auto p-3 space-y-2 min-h-[180px]">
              {loadingContacts ? (
                <div className="py-10 text-center text-xs text-slate-500 dark:text-slate-400">
                  جاري تحميل جهات الاتصال المتاحة...
                </div>
              ) : filteredContacts.length === 0 ? (
                <div className="py-10 px-4 text-center space-y-1">
                  <p className="text-sm font-bold text-slate-700 dark:text-slate-200">لا توجد جهات اتصال مطابقة</p>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    {isTeacher
                      ? 'عند انضمام وموافقة طلاب لك ستظهر أسماؤهم هنا للاتصال أو المراسلة مباشرة.'
                      : 'يمكنك الاتصال بالإدارة أو المعلمين المنضم لديهم أو المكتبات من هنا أو من داخل المحادثات.'}
                  </p>
                </div>
              ) : (
                filteredContacts.map((c) => (
                  <div
                    key={c.uid}
                    className="flex items-center justify-between gap-2.5 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-800/40 p-2.5"
                  >
                    <div className="flex items-center gap-2.5 min-w-0 flex-1">
                      <UserAvatar name={c.name} photoURL={c.photoURL} size="sm" />
                      <div className="min-w-0">
                        <div className="text-xs sm:text-sm font-bold text-slate-900 dark:text-white truncate">
                          {c.name}
                        </div>
                        <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                          {c.subtitle || ROLE_ARABIC[c.role]}
                        </div>
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      {c.canChat && c.teacherUid && c.studentUid && (
                        <button
                          type="button"
                          onClick={() => {
                            closeCallHub();
                            dispatchOpenTeacherStudentChat({
                              teacherUid: c.teacherUid!,
                              teacherName: c.teacherName || 'المعلم',
                              teacherPhotoURL: c.teacherPhotoURL,
                              studentUid: c.studentUid!,
                              studentName: c.studentName || 'طالب',
                              studentPhotoURL: c.studentPhotoURL,
                              studentGradeId: c.studentGradeId,
                            });
                          }}
                          aria-label={`مراسلة ${c.name}`}
                          title="فتح المحادثة"
                          className="inline-flex h-10 w-10 items-center justify-center rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-[#0B57D0] dark:text-blue-400 hover:bg-blue-50 dark:hover:bg-blue-950/40 cursor-pointer"
                        >
                          <MessageSquare className="w-4 h-4" />
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => void startCall(c)}
                        aria-label={`اتصال صوتي مع ${c.name}`}
                        title="مكالمة صوتية"
                        className="inline-flex h-10 items-center justify-center gap-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white px-3 text-xs font-bold cursor-pointer transition-colors"
                      >
                        <Phone className="w-4 h-4" />
                        <span>اتصال</span>
                      </button>
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}
    </>,
    document.body,
  );
};
