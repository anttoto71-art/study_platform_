import React, {useCallback, useEffect, useMemo, useState} from 'react';
import {Link} from 'react-router-dom';
import {
  CalendarClock,
  CheckCircle2,
  Clock,
  Download,
  Play,
  Radio,
  Square,
  Users,
  Video,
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
import {db} from '../lib/firebase';
import {useApp} from '../contexts/AppContext';
import {
  getGradeName,
  getGradeShort,
  GRADES,
  type LiveAttendance,
  type LiveSession,
  type TimestampLike,
} from '../types';
import {downloadCsv, formatArabicDate, formatCountdown} from '../utils/arabic';
import {useSEO} from '../utils/seo';
import {JitsiMeetRoom} from '../components/JitsiMeetRoom';

function tsToMs(ts?: TimestampLike | null): number {
  if (!ts) return 0;
  if (typeof ts.toMillis === 'function') return ts.toMillis();
  if (typeof ts.seconds === 'number') return ts.seconds * 1000;
  return 0;
}

export const LiveClassesPage: React.FC = () => {
  const {user, authReady, profileReady, profile, isAdmin, isFullAdmin, loginWithGoogle, showToast} = useApp();

  const [sessions, setSessions] = useState<LiveSession[]>([]);
  const [loading, setLoading] = useState(true);
  const [gradeFilter, setGradeFilter] = useState<number | 'all'>('all');
  const [activeSessionId, setActiveSessionId] = useState<string | null>(null);
  const [attendanceList, setAttendanceList] = useState<LiveAttendance[]>([]);
  const [joiningId, setJoiningId] = useState<string | null>(null);
  const [updatingStatusId, setUpdatingStatusId] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());

  useSEO({
    title: 'الحصص المباشرة',
    description: 'انضم للحصص والبث المباشر بالصوت والفيديو ومشاركة الشاشة مباشرة داخل منصة المذاكرة.',
    path: '/live',
  });

  const userUid = user?.uid ?? null;
  const studentGradeId = !isAdmin && profile ? profile.gradeId : null;

  useEffect(() => {
    const id = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, []);

  useEffect(() => {
    if (!authReady) return;
    if (!userUid) {
      setSessions([]);
      setLoading(false);
      return;
    }
    setLoading(true);
    const q = query(collection(db, 'liveSessions'), orderBy('scheduledAt', 'desc'), limit(80));
    return onSnapshot(
      q,
      (snap) => {
        setSessions(snap.docs.map((d) => ({id: d.id, ...(d.data() as Omit<LiveSession, 'id'>)})));
        setLoading(false);
      },
      (err) => {
        console.error('LiveClassesPage sessions error:', err);
        setSessions([]);
        setLoading(false);
      },
    );
  }, [authReady, userUid]);

  // Listen to live attendance roster for admin while inside a session
  useEffect(() => {
    if (!authReady || !userUid || !isAdmin || !activeSessionId) {
      setAttendanceList([]);
      return;
    }
    return onSnapshot(
      query(collection(db, 'liveSessions', activeSessionId, 'attendance'), limit(300)),
      (snap) => {
        const list = snap.docs
          .map((d) => d.data() as LiveAttendance)
          .sort((a, b) => tsToMs(b.lastActiveAt) - tsToMs(a.lastActiveAt));
        setAttendanceList(list);
      },
      (err) => {
        console.error('LiveClassesPage attendance error:', err);
      },
    );
  }, [authReady, userUid, isAdmin, activeSessionId]);

  const visibleSessions = useMemo(() => {
    return sessions.filter((s) => {
      if (isAdmin) {
        return gradeFilter === 'all' ? true : s.gradeId === gradeFilter;
      }
      return s.gradeId === 0 || (studentGradeId !== null && s.gradeId === studentGradeId);
    });
  }, [sessions, isAdmin, gradeFilter, studentGradeId]);

  const liveNow = useMemo(
    () => visibleSessions.filter((s) => s.status === 'live'),
    [visibleSessions],
  );
  const upcoming = useMemo(
    () =>
      visibleSessions
        .filter((s) => s.status === 'scheduled')
        .sort((a, b) => tsToMs(a.scheduledAt) - tsToMs(b.scheduledAt)),
    [visibleSessions],
  );
  const ended = useMemo(
    () => visibleSessions.filter((s) => s.status === 'ended').slice(0, 12),
    [visibleSessions],
  );

  const activeSession = useMemo(
    () => (activeSessionId ? sessions.find((s) => s.id === activeSessionId) ?? null : null),
    [sessions, activeSessionId],
  );

  const recordAttendance = useCallback(
    async (session: LiveSession) => {
      if (!user || isAdmin || !user.emailVerified) return;
      const attRef = doc(db, 'liveSessions', session.id, 'attendance', user.uid);
      const studentName = (profile?.displayName || user.displayName || 'طالب').trim().slice(0, 100);
      const gradeId = profile?.gradeId ?? 0;
      try {
        const existingSnap = await getDoc(attRef);
        if (existingSnap.exists()) {
          const prev = existingSnap.data() as LiveAttendance;
          await updateDoc(attRef, {
            studentName,
            gradeId,
            lastActiveAt: serverTimestamp(),
            joinCount: Math.min(500, (Number(prev.joinCount) || 1) + 1),
          });
        } else {
          await setDoc(attRef, {
            uid: user.uid,
            studentName,
            gradeId,
            joinedAt: serverTimestamp(),
            lastActiveAt: serverTimestamp(),
            joinCount: 1,
          });
        }
      } catch (err) {
        console.warn('Attendance record error:', err);
      }
    },
    [user, isAdmin, profile],
  );

  const handleJoinSession = useCallback(
    async (session: LiveSession) => {
      if (!user) return;
      setJoiningId(session.id);
      try {
        if (!isAdmin) {
          await recordAttendance(session);
        }
        setActiveSessionId(session.id);
        window.scrollTo({top: 0, behavior: 'smooth'});
      } finally {
        setJoiningId(null);
      }
    },
    [user, isAdmin, recordAttendance],
  );

  const handleToggleSessionStatus = useCallback(
    async (session: LiveSession, status: 'live' | 'ended') => {
      if (!isFullAdmin || updatingStatusId) return;
      setUpdatingStatusId(session.id);
      try {
        await updateDoc(doc(db, 'liveSessions', session.id), {
          status,
          updatedAt: serverTimestamp(),
        });
        showToast(status === 'live' ? 'تم بدء البث المباشر للحصة!' : 'تم إنهاء الحصة', 'success');
      } catch {
        showToast('تعذر تحديث حالة الحصة.', 'error');
      } finally {
        setUpdatingStatusId(null);
      }
    },
    [isFullAdmin, updatingStatusId, showToast],
  );

  const exportAttendance = useCallback(() => {
    if (!activeSession || attendanceList.length === 0) return;
    downloadCsv(
      `attendance_${activeSession.roomName}.csv`,
      ['اسم الطالب', 'الصف', 'وقت الدخول الأول', 'آخر دخول', 'عدد مرات الدخول'],
      attendanceList.map((a) => [
        a.studentName,
        a.gradeId === 0 ? 'عام' : getGradeName(a.gradeId),
        formatArabicDate(a.joinedAt),
        formatArabicDate(a.lastActiveAt),
        a.joinCount,
      ]),
    );
    showToast('تم تصدير كشف الحضور بصيغة CSV', 'success');
  }, [activeSession, attendanceList, showToast]);

  const displayName = isAdmin
    ? user?.displayName || 'المعلم / الإدارة'
    : profile?.displayName || user?.displayName || 'طالب';

  if (!authReady || (user && !profileReady && !isAdmin)) {
    return (
      <main className="mx-auto max-w-6xl px-4 sm:px-6 py-10 space-y-4">
        <div className="h-10 w-56 rounded-lg bg-slate-200 dark:bg-slate-800 animate-pulse" />
        <div className="h-48 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 animate-pulse" />
      </main>
    );
  }

  if (!user) {
    return (
      <main className="mx-auto max-w-2xl px-4 py-16 text-center space-y-4">
        <Video className="w-10 h-10 text-[#0B57D0] mx-auto" />
        <h1 className="text-2xl font-extrabold text-slate-900 dark:text-white">الحصص المباشرة</h1>
        <p className="text-sm text-slate-600 dark:text-slate-300">
          سجّل الدخول بحسابك لحضور الحصص المباشرة بالصوت والفيديو ومشاركة الشاشة مباشرة داخل المنصة.
        </p>
        <button
          onClick={() => void loginWithGoogle()}
          className="rounded-lg bg-[#0B57D0] px-6 py-2.5 text-sm font-semibold text-white cursor-pointer"
        >
          تسجيل الدخول بحساب Google
        </button>
      </main>
    );
  }

  const renderSessionCard = (s: LiveSession) => {
    const schedMs = tsToMs(s.scheduledAt);
    const diffSec = Math.max(0, Math.floor((schedMs - nowMs) / 1000));
    const isLive = s.status === 'live';
    const isEnded = s.status === 'ended';
    const isStartingSoon = s.status === 'scheduled' && schedMs > nowMs && diffSec <= 15 * 60;
    const canJoin = isLive || isAdmin || (s.status === 'scheduled' && schedMs - nowMs <= 15 * 60 * 1000);

    return (
      <div
        key={s.id}
        className={`rounded-2xl border p-5 space-y-3 bg-white dark:bg-slate-900 transition-colors ${
          isLive
            ? 'border-red-300 dark:border-red-800/80 shadow-sm'
            : 'border-slate-200 dark:border-slate-800'
        }`}
      >
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="space-y-1 min-w-0">
            <div className="flex flex-wrap items-center gap-2 text-xs">
              {isLive ? (
                <span className="inline-flex items-center gap-1.5 rounded-full bg-red-100 text-red-700 dark:bg-red-950/60 dark:text-red-300 px-2.5 py-0.5 font-bold">
                  <span className="h-2 w-2 rounded-full bg-red-500 animate-pulse" />
                  مباشر الآن
                </span>
              ) : isEnded ? (
                <span className="rounded-full bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300 px-2.5 py-0.5 font-semibold">
                  منتهية
                </span>
              ) : (
                <span className="rounded-full bg-blue-50 text-[#0B57D0] dark:bg-blue-950/50 dark:text-blue-300 px-2.5 py-0.5 font-semibold">
                  مجدولة
                </span>
              )}
              <span className="font-semibold text-slate-600 dark:text-slate-300">{s.subject}</span>
              <span className="text-slate-400">·</span>
              <span className="text-slate-500">{s.gradeId === 0 ? 'جميع الصفوف' : getGradeShort(s.gradeId)}</span>
            </div>
            <h3 className="text-base font-extrabold text-slate-900 dark:text-white">{s.title}</h3>
            {s.description && (
              <p className="text-xs text-slate-600 dark:text-slate-400 line-clamp-2">{s.description}</p>
            )}
          </div>
          <span className="text-xs font-mono tabular-nums text-slate-500 shrink-0">
            {s.durationMinutes} دقيقة
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-500 dark:text-slate-400">
          <span className="inline-flex items-center gap-1">
            <CalendarClock className="w-3.5 h-3.5" />
            {formatArabicDate(s.scheduledAt)}
          </span>
          <span>بواسطة: {s.teacherName}</span>
          {s.status === 'scheduled' && schedMs > nowMs && (
            <span className={`inline-flex items-center gap-1 font-mono tabular-nums font-bold ${isStartingSoon ? 'text-amber-600 dark:text-amber-400' : 'text-[#0B57D0] dark:text-blue-400'}`}>
              <Clock className="w-3.5 h-3.5" />
              تبدأ خلال {diffSec >= 86400 ? `${Math.floor(diffSec / 86400)} يوم` : formatCountdown(diffSec)}
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2 pt-1">
          {!isEnded ? (
            <button
              type="button"
              disabled={!canJoin || joiningId === s.id}
              onClick={() => void handleJoinSession(s)}
              className={`inline-flex items-center gap-1.5 rounded-lg px-4 py-2 text-xs font-bold transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed ${
                isLive
                  ? 'bg-red-600 text-white hover:bg-red-700'
                  : 'bg-[#0B57D0] text-white hover:bg-[#0842A0]'
              }`}
            >
              <Video className="w-4 h-4" />
              {joiningId === s.id
                ? 'جاري الدخول...'
                : isAdmin
                  ? 'دخول كمعلم / مضيف'
                  : isLive
                    ? 'انضمام للحصة الآن'
                    : canJoin
                      ? 'دخول غرفة الانتظار'
                      : 'يُفتح قبل الموعد بـ 15 دقيقة'}
            </button>
          ) : isAdmin ? (
            <button
              type="button"
              onClick={() => void handleJoinSession(s)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 px-3 py-1.5 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
            >
              <Users className="w-3.5 h-3.5" />
              عرض كشف الحضور
            </button>
          ) : null}

          {isFullAdmin && s.status === 'scheduled' && (
            <button
              type="button"
              disabled={updatingStatusId === s.id}
              onClick={() => void handleToggleSessionStatus(s, 'live')}
              className="inline-flex items-center gap-1 rounded-lg border border-emerald-300 bg-emerald-50 dark:border-emerald-800 dark:bg-emerald-950/40 px-3 py-2 text-xs font-bold text-emerald-800 dark:text-emerald-300 cursor-pointer"
            >
              <Play className="w-3.5 h-3.5" />
              بدء البث المباشر
            </button>
          )}
          {isFullAdmin && s.status === 'live' && (
            <button
              type="button"
              disabled={updatingStatusId === s.id}
              onClick={() => void handleToggleSessionStatus(s, 'ended')}
              className="inline-flex items-center gap-1 rounded-lg border border-slate-300 dark:border-slate-700 px-3 py-2 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
            >
              <Square className="w-3 h-3" />
              إنهاء الحصة
            </button>
          )}
        </div>
      </div>
    );
  };

  return (
    <main className="mx-auto max-w-6xl px-4 sm:px-6 py-8 sm:py-10 space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <div className="flex items-center gap-2.5">
            <h1 className="text-3xl font-extrabold text-slate-900 dark:text-white">الحصص المباشرة</h1>
            {liveNow.length > 0 && (
              <span className="inline-flex items-center gap-1 rounded-full bg-red-600 px-2.5 py-0.5 text-xs font-bold text-white">
                <Radio className="w-3 h-3 animate-pulse" />
                {liveNow.length} مباشر
              </span>
            )}
          </div>
          <p className="text-sm text-slate-600 dark:text-slate-400 mt-1">
            {isAdmin
              ? 'ابدأ الحصة مباشرة داخل المنصة مع تسجيل حضور تلقائي للطلاب ومشاركة الشاشة.'
              : 'احضر حصصك المباشرة بالصوت والفيديو ومشاركة الشاشة داخل المنصة مع تسجيل حضورك تلقائيًا.'}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {isAdmin && (
            <>
              <select
                value={gradeFilter}
                onChange={(e) => setGradeFilter(e.target.value === 'all' ? 'all' : Number(e.target.value))}
                className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs font-semibold"
              >
                <option value="all">كل الصفوف</option>
                <option value={0}>جميع الصفوف (عام)</option>
                {GRADES.map((g) => (
                  <option key={g.id} value={g.id}>{g.name}</option>
                ))}
              </select>
              <Link
                to="/admin?tab=live"
                className="inline-flex items-center gap-1.5 rounded-lg bg-[#0B57D0] px-4 py-2 text-xs font-semibold text-white hover:bg-[#0842A0]"
              >
                إدارة وجدولة الحصص
              </Link>
            </>
          )}
        </div>
      </div>

      {/* Embedded Active Jitsi Room */}
      {activeSession && (
        <section className="space-y-4">
          {activeSession.status !== 'ended' && (
            <JitsiMeetRoom
              roomName={activeSession.roomName}
              title={activeSession.title}
              displayName={displayName}
              isHost={isAdmin}
              onLeave={() => setActiveSessionId(null)}
            />
          )}

          {/* Attendance Roster Panel (Admin) or Confirmed Badge (Student) */}
          {isAdmin ? (
            <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
              <div className="p-4 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Users className="w-4 h-4 text-[#0B57D0] dark:text-blue-400" />
                  <span className="font-bold text-sm text-slate-900 dark:text-white">
                    حضور الطلاب في «{activeSession.title}» ({attendanceList.length})
                  </span>
                </div>
                <div className="flex items-center gap-2">
                  {isFullAdmin && activeSession.status === 'live' && (
                    <button
                      type="button"
                      onClick={() => void handleToggleSessionStatus(activeSession, 'ended')}
                      className="rounded-lg border border-red-200 bg-red-50 dark:border-red-800 dark:bg-red-950/40 px-3 py-1.5 text-xs font-semibold text-red-700 dark:text-red-300 cursor-pointer"
                    >
                      إنهاء الحصة
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={attendanceList.length === 0}
                    onClick={exportAttendance}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 px-3 py-1.5 text-xs font-semibold cursor-pointer disabled:opacity-50"
                  >
                    <Download className="w-3.5 h-3.5" />
                    تصدير CSV
                  </button>
                  {activeSession.status === 'ended' && (
                    <button
                      type="button"
                      onClick={() => setActiveSessionId(null)}
                      className="rounded-lg border border-slate-200 dark:border-slate-700 px-3 py-1.5 text-xs font-semibold cursor-pointer"
                    >
                      إغلاق
                    </button>
                  )}
                </div>
              </div>
              {attendanceList.length === 0 ? (
                <div className="p-6 text-center text-xs text-slate-500">
                  لم ينضم أي طالب بعد. يظهر اسم كل طالب هنا لحظيًا فور دخوله.
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-xs text-right">
                    <thead>
                      <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500">
                        <th className="py-2.5 px-4">الطالب</th>
                        <th className="py-2.5 px-4">الصف</th>
                        <th className="py-2.5 px-4">أول دخول</th>
                        <th className="py-2.5 px-4">مرات الدخول</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                      {attendanceList.map((a) => (
                        <tr key={a.uid}>
                          <td className="py-2.5 px-4 font-bold text-slate-900 dark:text-white">{a.studentName}</td>
                          <td className="py-2.5 px-4">{a.gradeId === 0 ? 'عام' : getGradeShort(a.gradeId)}</td>
                          <td className="py-2.5 px-4 text-slate-500 tabular-nums">{formatArabicDate(a.joinedAt)}</td>
                          <td className="py-2.5 px-4 font-mono tabular-nums">{a.joinCount}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          ) : (
            <div className="flex items-center gap-2 rounded-xl border border-emerald-200 bg-emerald-50 dark:border-emerald-800 dark:bg-emerald-950/30 px-4 py-2.5 text-xs font-semibold text-emerald-800 dark:text-emerald-300">
              <CheckCircle2 className="w-4 h-4 shrink-0" />
              <span>تم تسجيل حضورك تلقائيًا في هذه الحصة. بالتوفيق!</span>
            </div>
          )}
        </section>
      )}

      {loading ? (
        <div className="h-44 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 animate-pulse" />
      ) : visibleSessions.length === 0 ? (
        <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-12 text-center space-y-2">
          <Video className="w-9 h-9 text-slate-400 mx-auto" />
          <h2 className="text-base font-bold text-slate-900 dark:text-white">لا توجد حصص مباشرة مجدولة حاليًا</h2>
          <p className="text-xs text-slate-500">سيصلك إشعار فوري فور جدولة أو بدء أي حصة جديدة لصفك.</p>
        </div>
      ) : (
        <div className="space-y-8">
          {liveNow.length > 0 && (
            <section className="space-y-3">
              <h2 className="text-sm font-extrabold text-red-700 dark:text-red-400 flex items-center gap-2">
                <Radio className="w-4 h-4 animate-pulse" />
                حصص جارية الآن ({liveNow.length})
              </h2>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {liveNow.map(renderSessionCard)}
              </div>
            </section>
          )}

          {upcoming.length > 0 && (
            <section className="space-y-3">
              <h2 className="text-sm font-extrabold text-slate-900 dark:text-white">
                الحصص القادمة ({upcoming.length})
              </h2>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {upcoming.map(renderSessionCard)}
              </div>
            </section>
          )}

          {ended.length > 0 && (
            <section className="space-y-3">
              <h2 className="text-sm font-bold text-slate-500">
                حصص سابقة ({ended.length})
              </h2>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4 opacity-85">
                {ended.map(renderSessionCard)}
              </div>
            </section>
          )}
        </div>
      )}
    </main>
  );
};
