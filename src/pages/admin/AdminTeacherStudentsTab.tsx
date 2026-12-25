import React, {useMemo, useState} from 'react';
import {
  Bell,
  Check,
  Clock,
  MessageSquare,
  Phone,
  Search,
  Send,
  Trash2,
  UserCheck,
  Users,
  UserX,
  X,
} from 'lucide-react';
import {
  collection,
  deleteDoc,
  doc,
  serverTimestamp,
  setDoc,
  updateDoc,
} from 'firebase/firestore';
import {db} from '../../lib/firebase';
import {
  getGradeShort,
  GRADES,
  type AdminMember,
  type EnrollmentStatus,
  type ExamAttempt,
  type TeacherEnrollment,
} from '../../types';
import {formatArabicDate} from '../../utils/arabic';
import {UserAvatar} from '../../components/UserAvatar';
import {useVoiceCall} from '../../contexts/VoiceCallContext';
import {dispatchOpenTeacherStudentChat} from '../../utils/teacherStudentChat';

interface AdminTeacherStudentsTabProps {
  enrollments: TeacherEnrollment[];
  attempts: ExamAttempt[];
  teachers: AdminMember[];
  isFullAdmin: boolean;
  isTeacher: boolean;
  adminUid: string;
  adminDisplayName: string;
  canBroadcast?: boolean;
  onAudit: (action: string, targetType: string, targetId: string, details: string) => Promise<void>;
  showToast: (message: string, type?: 'success' | 'error' | 'info') => void;
}

const tsMs = (v: unknown): number => {
  if (!v || typeof v !== 'object') return 0;
  const t = v as {toMillis?: () => number; seconds?: number};
  if (typeof t.toMillis === 'function') return t.toMillis();
  return typeof t.seconds === 'number' ? t.seconds * 1000 : 0;
};

export const AdminTeacherStudentsTab: React.FC<AdminTeacherStudentsTabProps> = ({
  enrollments,
  attempts,
  teachers,
  isFullAdmin,
  isTeacher,
  adminUid,
  adminDisplayName,
  canBroadcast = true,
  onAudit,
  showToast,
}) => {
  const [teacherFilter, setTeacherFilter] = useState<string>('all');
  const [statusFilter, setStatusFilter] = useState<'all' | EnrollmentStatus>('all');
  const [gradeFilter, setGradeFilter] = useState<number | 'all'>('all');
  const [search, setSearch] = useState('');
  const [busyId, setBusyId] = useState<string | null>(null);
  const [confirmRemoveId, setConfirmRemoveId] = useState<string | null>(null);
  const {startCall} = useVoiceCall();

  // Scoped notification form (for teacher, or for full admin when a specific teacher is selected)
  const [notifTitle, setNotifTitle] = useState('');
  const [notifBody, setNotifBody] = useState('');
  const [notifLink, setNotifLink] = useState('/exams');
  const [sendingNotif, setSendingNotif] = useState(false);

  const scopedEnrollments = useMemo(() => {
    return enrollments.filter((e) => {
      if (isFullAdmin && teacherFilter !== 'all' && e.teacherUid !== teacherFilter) return false;
      if (gradeFilter !== 'all' && e.gradeId !== gradeFilter) return false;
      if (search.trim()) {
        const q = search.trim().toLowerCase();
        const nameMatch = (e.studentName || '').toLowerCase().includes(q);
        const teacherMatch = (e.teacherName || '').toLowerCase().includes(q);
        if (!nameMatch && !(isFullAdmin && teacherMatch)) return false;
      }
      return true;
    });
  }, [enrollments, isFullAdmin, teacherFilter, gradeFilter, search]);

  const counts = useMemo(() => {
    let pending = 0;
    let approved = 0;
    let rejected = 0;
    for (const e of scopedEnrollments) {
      if (e.status === 'pending') pending += 1;
      else if (e.status === 'approved') approved += 1;
      else if (e.status === 'rejected') rejected += 1;
    }
    return {pending, approved, rejected, total: scopedEnrollments.length};
  }, [scopedEnrollments]);

  const pendingList = useMemo(
    () =>
      scopedEnrollments
        .filter((e) => e.status === 'pending')
        .sort((a, b) => tsMs(b.requestedAt) - tsMs(a.requestedAt)),
    [scopedEnrollments],
  );

  const approvedList = useMemo(
    () =>
      scopedEnrollments
        .filter((e) => e.status === 'approved')
        .sort((a, b) => tsMs(b.decidedAt || b.updatedAt) - tsMs(a.decidedAt || a.updatedAt)),
    [scopedEnrollments],
  );

  const rejectedList = useMemo(
    () =>
      scopedEnrollments
        .filter((e) => e.status === 'rejected')
        .sort((a, b) => tsMs(b.decidedAt || b.updatedAt) - tsMs(a.decidedAt || a.updatedAt)),
    [scopedEnrollments],
  );

  // Per-student exam stats computed strictly from the owning teacher's attempts (zero PII)
  const statsByEnrollmentId = useMemo(() => {
    const map = new Map<string, {count: number; avg: number | null}>();
    for (const e of approvedList) {
      const relevant = attempts.filter((a) => {
        if (a.uid !== e.studentUid) return false;
        if (isFullAdmin) {
          return !a.examCreatedBy || a.examCreatedBy === e.teacherUid;
        }
        return true;
      });
      if (relevant.length === 0) {
        map.set(e.id, {count: 0, avg: null});
      } else {
        const sum = relevant.reduce((acc, a) => acc + (Number(a.percentage) || 0), 0);
        map.set(e.id, {count: relevant.length, avg: Math.round(sum / relevant.length)});
      }
    }
    return map;
  }, [approvedList, attempts, isFullAdmin]);

  const canDecide = isFullAdmin || isTeacher;
  const targetTeacherForNotif = isTeacher
    ? adminUid
    : isFullAdmin && teacherFilter !== 'all'
      ? teacherFilter
      : null;
  const targetTeacherName = useMemo(() => {
    if (isTeacher) return adminDisplayName || 'المعلم';
    if (!targetTeacherForNotif) return '';
    return teachers.find((t) => t.uid === targetTeacherForNotif)?.displayName || 'المعلم';
  }, [isTeacher, adminDisplayName, targetTeacherForNotif, teachers]);
  const showNotifForm = Boolean(targetTeacherForNotif) && (isFullAdmin || (isTeacher && canBroadcast));

  const teacherOptions = useMemo(() => {
    const byUid = new Map<string, string>();
    for (const t of teachers) {
      byUid.set(t.uid, t.displayName || t.uid);
    }
    for (const e of enrollments) {
      if (e.teacherUid && !byUid.has(e.teacherUid)) {
        byUid.set(e.teacherUid, e.teacherName || e.teacherUid);
      }
    }
    return Array.from(byUid.entries())
      .map(([uid, name]) => ({uid, name}))
      .sort((a, b) => a.name.localeCompare(b.name, 'ar'));
  }, [teachers, enrollments]);

  const handleDecision = async (enrollment: TeacherEnrollment, nextStatus: 'approved' | 'rejected') => {
    if (!canDecide || busyId) return;
    setBusyId(enrollment.id);
    try {
      await updateDoc(doc(db, 'teacherEnrollments', enrollment.id), {
        status: nextStatus,
        decidedAt: serverTimestamp(),
        decidedBy: adminUid,
        updatedAt: serverTimestamp(),
      });
      await onAudit(
        nextStatus === 'approved' ? 'approve_student_enrollment' : 'reject_student_enrollment',
        'teacherEnrollments',
        enrollment.id,
        `${nextStatus === 'approved' ? 'الموافقة على' : 'رفض'} انضمام الطالب ${enrollment.studentName} للمعلم ${enrollment.teacherName}`,
      );
      showToast(
        nextStatus === 'approved'
          ? `تمت الموافقة على انضمام ${enrollment.studentName}`
          : `تم رفض طلب ${enrollment.studentName}`,
        nextStatus === 'approved' ? 'success' : 'info',
      );
    } catch (err) {
      console.error('Update enrollment status error:', err);
      showToast('تعذر تحديث حالة الطلب، حاول مرة أخرى.', 'error');
    } finally {
      setBusyId(null);
    }
  };

  const handleRemove = async (enrollment: TeacherEnrollment) => {
    if (!canDecide || busyId) return;
    setBusyId(enrollment.id);
    setConfirmRemoveId(null);
    try {
      await deleteDoc(doc(db, 'teacherEnrollments', enrollment.id));
      await onAudit(
        'remove_student_enrollment',
        'teacherEnrollments',
        enrollment.id,
        `إزالة الطالب ${enrollment.studentName} من قائمة المعلم ${enrollment.teacherName}`,
      );
      showToast(`تمت إزالة ${enrollment.studentName} من القائمة`, 'info');
    } catch (err) {
      console.error('Remove enrollment error:', err);
      showToast('تعذر إزالة الطالب، حاول مرة أخرى.', 'error');
    } finally {
      setBusyId(null);
    }
  };

  const handleSendScopedNotification = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!targetTeacherForNotif || sendingNotif) return;
    const title = notifTitle.trim();
    const body = notifBody.trim();
    const link = notifLink.trim() || `/teachers/${targetTeacherForNotif}`;
    if (title.length < 2 || body.length < 2) {
      showToast('يرجى إدخال عنوان ومحتوى الإشعار.', 'error');
      return;
    }
    if (!(link.startsWith('/') || link.startsWith('http://') || link.startsWith('https://'))) {
      showToast('رابط الإشعار يجب أن يبدأ بـ / أو http(s)://', 'error');
      return;
    }
    setSendingNotif(true);
    try {
      const ref = doc(collection(db, 'notifications'));
      await setDoc(ref, {
        target: `teacher_${targetTeacherForNotif}`,
        targetTeacherUid: targetTeacherForNotif,
        type: 'announcement',
        title: title.slice(0, 140),
        body: body.slice(0, 500),
        link: link.slice(0, 240),
        createdBy: adminUid,
        createdAt: serverTimestamp(),
      });
      await onAudit(
        'send_teacher_students_notification',
        'notifications',
        ref.id,
        `إشعار خاص لطلاب المعلم ${targetTeacherName}: ${title.slice(0, 100)}`,
      );
      setNotifTitle('');
      setNotifBody('');
      showToast('تم إرسال الإشعار للطلاب المنضمين فقط.', 'success');
    } catch (err) {
      console.error('Scoped notification error:', err);
      showToast('تعذر إرسال الإشعار، تأكد من الصلاحية والمحاولة مرة أخرى.', 'error');
    } finally {
      setSendingNotif(false);
    }
  };

  const showPendingSection = statusFilter === 'all' || statusFilter === 'pending';
  const showApprovedSection = statusFilter === 'all' || statusFilter === 'approved';
  const showRejectedSection = statusFilter === 'rejected';

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-extrabold text-slate-900 dark:text-white">
            {isTeacher ? 'طلابي وطلبات الانضمام' : 'طلاب المعلمين وطلبات الانضمام'}
          </h1>
          <p className="text-xs text-slate-500 mt-0.5">
            {isTeacher
              ? 'إدارة الطلاب المنضمين لمتابعة ملازمك وامتحاناتك وحصصك الخاصة (دون عرض بياناتهم الشخصية كالبريد أو الهاتف).'
              : 'متابعة وإدارة ارتباط الطلاب بالمعلمين، والموافقة أو الرفض أو الإزالة لأي معلم.'}
          </p>
        </div>
      </div>

      {/* KPIs */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <div className="rounded-xl border border-amber-200 dark:border-amber-900/60 bg-amber-50/70 dark:bg-amber-950/20 p-4 flex items-center justify-between">
          <div>
            <div className="text-xs font-semibold text-amber-800 dark:text-amber-300">طلبات معلّقة</div>
            <div className="text-2xl font-extrabold font-mono tabular-nums text-amber-900 dark:text-amber-200 mt-1">
              {counts.pending}
            </div>
          </div>
          <Clock className="w-6 h-6 text-amber-600 dark:text-amber-400" />
        </div>
        <div className="rounded-xl border border-emerald-200 dark:border-emerald-900/60 bg-emerald-50/70 dark:bg-emerald-950/20 p-4 flex items-center justify-between">
          <div>
            <div className="text-xs font-semibold text-emerald-800 dark:text-emerald-300">طلاب منضمون</div>
            <div className="text-2xl font-extrabold font-mono tabular-nums text-emerald-900 dark:text-emerald-200 mt-1">
              {counts.approved}
            </div>
          </div>
          <UserCheck className="w-6 h-6 text-emerald-600 dark:text-emerald-400" />
        </div>
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 flex items-center justify-between">
          <div>
            <div className="text-xs font-semibold text-slate-600 dark:text-slate-400">مرفوضة</div>
            <div className="text-2xl font-extrabold font-mono tabular-nums text-slate-900 dark:text-white mt-1">
              {counts.rejected}
            </div>
          </div>
          <UserX className="w-6 h-6 text-slate-500" />
        </div>
      </div>

      {/* Filters */}
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 flex flex-wrap items-center gap-3">
        <div className="relative w-full sm:w-auto sm:flex-1 sm:min-w-[200px] min-w-0">
          <Search className="w-4 h-4 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={isFullAdmin ? 'ابحث باسم الطالب أو المعلم...' : 'ابحث باسم الطالب...'}
            className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 pr-9 pl-3 py-2 text-xs text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-[#0B57D0]/30"
          />
        </div>
        {isFullAdmin && (
          <select
            value={teacherFilter}
            onChange={(e) => setTeacherFilter(e.target.value)}
            className="rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3 py-2 text-xs font-semibold text-slate-800 dark:text-slate-200"
          >
            <option value="all">كل المعلمين</option>
            {teacherOptions.map((t) => (
              <option key={t.uid} value={t.uid}>
                {t.name}
              </option>
            ))}
          </select>
        )}
        <select
          value={gradeFilter}
          onChange={(e) => setGradeFilter(e.target.value === 'all' ? 'all' : Number(e.target.value))}
          className="rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3 py-2 text-xs font-semibold text-slate-800 dark:text-slate-200"
        >
          <option value="all">كل الصفوف</option>
          {GRADES.map((g) => (
            <option key={g.id} value={g.id}>
              {g.shortName}
            </option>
          ))}
        </select>
        <div className="flex items-center gap-1 rounded-lg bg-slate-100 dark:bg-slate-800 p-1">
          {([
            ['all', 'الكل'],
            ['pending', `معلّقة (${counts.pending})`],
            ['approved', `معتمدة (${counts.approved})`],
            ['rejected', `مرفوضة (${counts.rejected})`],
          ] as const).map(([key, label]) => (
            <button
              key={key}
              type="button"
              onClick={() => setStatusFilter(key)}
              className={`rounded-md px-2.5 py-1 text-[11px] font-bold transition-colors cursor-pointer ${
                statusFilter === key
                  ? 'bg-white dark:bg-slate-900 text-[#0B57D0] dark:text-blue-400 shadow-xs'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
              }`}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {/* Scoped notification form */}
      {showNotifForm && (
        <form
          onSubmit={(e) => void handleSendScopedNotification(e)}
          className="rounded-xl border border-violet-200 dark:border-violet-900/60 bg-violet-50/40 dark:bg-violet-950/15 p-4 space-y-3"
        >
          <div className="flex items-center gap-2 text-sm font-bold text-violet-900 dark:text-violet-200">
            <Bell className="w-4 h-4 text-violet-600 dark:text-violet-400" />
            <span>
              إرسال إشعار لطلابي المنضمين فقط
              {isFullAdmin && targetTeacherName ? ` (${targetTeacherName})` : ''}
            </span>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <input
              type="text"
              value={notifTitle}
              onChange={(e) => setNotifTitle(e.target.value)}
              maxLength={140}
              placeholder="عنوان الإشعار (مثال: تم رفع ملزمة مراجعة الوحدة الثانية)"
              className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs text-slate-900 dark:text-white"
            />
            <select
              value={notifLink}
              onChange={(e) => setNotifLink(e.target.value)}
              className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs text-slate-900 dark:text-white"
            >
              <option value={`/teachers/${targetTeacherForNotif}`}>صفحة المعلم</option>
              <option value="/library">المكتبة</option>
              <option value="/exams">الامتحانات</option>
              <option value="/live">الحصص المباشرة</option>
            </select>
          </div>
          <textarea
            value={notifBody}
            onChange={(e) => setNotifBody(e.target.value)}
            maxLength={500}
            rows={2}
            placeholder="نص الإشعار الذي سيصل للطلاب المعتمدين لديك فقط..."
            className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs text-slate-900 dark:text-white"
          />
          <div className="flex justify-end">
            <button
              type="submit"
              disabled={sendingNotif}
              className="inline-flex items-center gap-1.5 rounded-lg bg-violet-600 hover:bg-violet-700 px-4 py-2 text-xs font-bold text-white cursor-pointer disabled:opacity-50"
            >
              <Send className="w-3.5 h-3.5" />
              {sendingNotif ? 'جاري الإرسال...' : 'إرسال للطلاب المنضمين'}
            </button>
          </div>
        </form>
      )}

      {/* Pending requests */}
      {showPendingSection && (
        <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
          <div className="px-4 py-3 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between">
            <h2 className="text-sm font-bold text-slate-900 dark:text-white flex items-center gap-2">
              <Clock className="w-4 h-4 text-amber-500" />
              طلبات الانضمام المعلّقة ({pendingList.length})
            </h2>
          </div>
          {pendingList.length === 0 ? (
            <div className="p-6 text-center text-xs text-slate-500">لا توجد طلبات انضمام معلّقة حاليًا.</div>
          ) : (
            <div className="divide-y divide-slate-100 dark:divide-slate-800">
              {pendingList.map((e) => (
                <div key={e.id} className="p-4 flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-3 min-w-0">
                    <UserAvatar name={e.studentName} photoURL={e.studentPhotoURL} size="sm" />
                    <div className="min-w-0">
                      <div className="text-sm font-bold text-slate-900 dark:text-white truncate">{e.studentName}</div>
                      <div className="text-[11px] text-slate-500 flex flex-wrap items-center gap-2 mt-0.5">
                        <span>{getGradeShort(e.gradeId)}</span>
                        {isFullAdmin && <span>· المعلم: {e.teacherName}</span>}
                        {e.requestedAt && <span>· {formatArabicDate(e.requestedAt)}</span>}
                      </div>
                    </div>
                  </div>
                  {canDecide && (
                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        type="button"
                        disabled={busyId === e.id}
                        onClick={() => void handleDecision(e, 'approved')}
                        className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 hover:bg-emerald-700 px-3 py-1.5 text-xs font-bold text-white cursor-pointer disabled:opacity-50"
                      >
                        <Check className="w-3.5 h-3.5" />
                        موافقة
                      </button>
                      <button
                        type="button"
                        disabled={busyId === e.id}
                        onClick={() => void handleDecision(e, 'rejected')}
                        className="inline-flex items-center gap-1 rounded-lg border border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/30 hover:bg-red-100 px-3 py-1.5 text-xs font-bold text-red-700 dark:text-red-300 cursor-pointer disabled:opacity-50"
                      >
                        <X className="w-3.5 h-3.5" />
                        رفض
                      </button>
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </section>
      )}

      {/* Approved students */}
      {showApprovedSection && (
        <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
          <div className="px-4 py-3 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between">
            <h2 className="text-sm font-bold text-slate-900 dark:text-white flex items-center gap-2">
              <Users className="w-4 h-4 text-emerald-600" />
              الطلاب المعتمدون ({approvedList.length})
            </h2>
          </div>
          {approvedList.length === 0 ? (
            <div className="p-8 text-center text-xs text-slate-500">
              لا يوجد طلاب منضمون بعد. عندما يضغط الطالب «متابعة / انضمام» من صفحة المعلمين وتوافق عليه، سيظهر هنا.
            </div>
          ) : (
            <>
              {/* Mobile Cards (< md) */}
              <div className="md:hidden divide-y divide-slate-100 dark:divide-slate-800">
                {approvedList.map((e) => {
                  const stats = statsByEnrollmentId.get(e.id) || {count: 0, avg: null};
                  const isConfirming = confirmRemoveId === e.id;
                  return (
                    <div key={e.id} className="p-3.5 space-y-2.5">
                      <div className="flex items-center justify-between gap-2.5">
                        <div className="flex items-center gap-2.5 min-w-0">
                          <UserAvatar name={e.studentName} photoURL={e.studentPhotoURL} size="sm" />
                          <div className="min-w-0">
                            <div className="text-sm font-bold text-slate-900 dark:text-white truncate">{e.studentName}</div>
                            <div className="text-[11px] text-slate-500 dark:text-slate-400 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 mt-0.5">
                              <span>{getGradeShort(e.gradeId)}</span>
                              {isFullAdmin && <span>· {e.teacherName}</span>}
                              <span>· {stats.count} امتحان</span>
                              {stats.avg !== null && (
                                <span
                                  className={
                                    stats.avg >= 75
                                      ? 'font-bold text-emerald-600 dark:text-emerald-400'
                                      : stats.avg >= 50
                                        ? 'font-bold text-amber-600 dark:text-amber-400'
                                        : 'font-bold text-red-600 dark:text-red-400'
                                  }
                                >
                                  · {stats.avg}%
                                </span>
                              )}
                            </div>
                          </div>
                        </div>
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          onClick={() =>
                            dispatchOpenTeacherStudentChat({
                              teacherUid: e.teacherUid,
                              teacherName: e.teacherName || adminDisplayName || 'المعلم',
                              studentUid: e.studentUid,
                              studentName: e.studentName,
                              studentPhotoURL: e.studentPhotoURL,
                              studentGradeId: e.gradeId,
                            })
                          }
                          className="flex-1 inline-flex items-center justify-center gap-1.5 rounded-lg bg-[#0B57D0] hover:bg-[#0842A0] px-3 py-2 min-h-[40px] text-xs font-bold text-white cursor-pointer"
                        >
                          <MessageSquare className="w-3.5 h-3.5" />
                          محادثة
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            void startCall({
                              uid: e.studentUid,
                              name: e.studentName,
                              photoURL: e.studentPhotoURL,
                              role: 'student',
                              context: 'teacher_student',
                              threadId: `${e.teacherUid}__${e.studentUid}`,
                            })
                          }
                          className="flex-1 inline-flex items-center justify-center gap-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 px-3 py-2 min-h-[40px] text-xs font-bold text-white cursor-pointer"
                        >
                          <Phone className="w-3.5 h-3.5" />
                          مكالمة
                        </button>
                        {canDecide && (
                          isConfirming ? (
                            <div className="flex items-center gap-1.5 w-full">
                              <button
                                type="button"
                                disabled={busyId === e.id}
                                onClick={() => void handleRemove(e)}
                                className="flex-1 rounded-lg bg-red-600 px-3 py-2 min-h-[38px] text-xs font-bold text-white cursor-pointer disabled:opacity-50"
                              >
                                تأكيد الإزالة
                              </button>
                              <button
                                type="button"
                                onClick={() => setConfirmRemoveId(null)}
                                className="rounded-lg border border-slate-300 dark:border-slate-700 px-3 py-2 min-h-[38px] text-xs font-semibold cursor-pointer"
                              >
                                إلغاء
                              </button>
                            </div>
                          ) : (
                            <button
                              type="button"
                              onClick={() => setConfirmRemoveId(e.id)}
                              aria-label={`إزالة ${e.studentName}`}
                              className="inline-flex h-10 w-10 items-center justify-center rounded-lg border border-slate-200 dark:border-slate-700 text-slate-500 hover:text-red-600 hover:border-red-200 hover:bg-red-50 dark:hover:bg-red-950/30 cursor-pointer shrink-0"
                            >
                              <Trash2 className="w-4 h-4" />
                            </button>
                          )
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>

              {/* Desktop Table (md+) */}
              <div className="hidden md:block overflow-x-auto">
                <table className="w-full text-right text-xs">
                  <thead className="bg-slate-50 dark:bg-slate-800/60 text-slate-500 dark:text-slate-400">
                    <tr>
                      <th className="px-4 py-2.5 font-semibold">الطالب</th>
                      {isFullAdmin && <th className="px-4 py-2.5 font-semibold">المعلم</th>}
                      <th className="px-4 py-2.5 font-semibold">الصف</th>
                      <th className="px-4 py-2.5 font-semibold">تاريخ الانضمام</th>
                      <th className="px-4 py-2.5 font-semibold">امتحانات المعلم</th>
                      <th className="px-4 py-2.5 font-semibold">المتوسط</th>
                      <th className="px-4 py-2.5 font-semibold">تواصل / إجراء</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {approvedList.map((e) => {
                      const stats = statsByEnrollmentId.get(e.id) || {count: 0, avg: null};
                      const isConfirming = confirmRemoveId === e.id;
                      return (
                        <tr key={e.id} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/30">
                          <td className="px-4 py-3">
                            <div className="flex items-center gap-2.5">
                              <UserAvatar name={e.studentName} photoURL={e.studentPhotoURL} size="xs" />
                              <span className="font-bold text-slate-900 dark:text-white">{e.studentName}</span>
                            </div>
                          </td>
                          {isFullAdmin && (
                            <td className="px-4 py-3 text-slate-600 dark:text-slate-300">{e.teacherName}</td>
                          )}
                          <td className="px-4 py-3 text-slate-600 dark:text-slate-300">{getGradeShort(e.gradeId)}</td>
                          <td className="px-4 py-3 text-slate-500">
                            {e.decidedAt ? formatArabicDate(e.decidedAt) : e.requestedAt ? formatArabicDate(e.requestedAt) : '—'}
                          </td>
                          <td className="px-4 py-3 font-mono tabular-nums text-slate-700 dark:text-slate-200">
                            {stats.count}
                          </td>
                          <td className="px-4 py-3 font-mono tabular-nums font-bold">
                            {stats.avg === null ? (
                              <span className="text-slate-400">—</span>
                            ) : (
                              <span
                                className={
                                  stats.avg >= 75
                                    ? 'text-emerald-600 dark:text-emerald-400'
                                    : stats.avg >= 50
                                      ? 'text-amber-600 dark:text-amber-400'
                                      : 'text-red-600 dark:text-red-400'
                                }
                              >
                                {stats.avg}%
                              </span>
                            )}
                          </td>
                          <td className="px-4 py-3">
                            <div className="inline-flex items-center gap-1.5 flex-wrap">
                              <button
                                type="button"
                                onClick={() =>
                                  dispatchOpenTeacherStudentChat({
                                    teacherUid: e.teacherUid,
                                    teacherName: e.teacherName || adminDisplayName || 'المعلم',
                                    studentUid: e.studentUid,
                                    studentName: e.studentName,
                                    studentPhotoURL: e.studentPhotoURL,
                                    studentGradeId: e.gradeId,
                                  })
                                }
                                title="فتح محادثة مع الطالب"
                                className="inline-flex items-center gap-1 rounded-lg bg-[#0B57D0] hover:bg-[#0842A0] px-2.5 py-1.5 text-[11px] font-bold text-white cursor-pointer"
                              >
                                <MessageSquare className="w-3 h-3" />
                                محادثة
                              </button>
                              <button
                                type="button"
                                onClick={() =>
                                  void startCall({
                                    uid: e.studentUid,
                                    name: e.studentName,
                                    photoURL: e.studentPhotoURL,
                                    role: 'student',
                                    context: 'teacher_student',
                                    threadId: `${e.teacherUid}__${e.studentUid}`,
                                  })
                                }
                                title="مكالمة صوتية عبر LiveKit"
                                className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 hover:bg-emerald-700 px-2.5 py-1.5 text-[11px] font-bold text-white cursor-pointer"
                              >
                                <Phone className="w-3 h-3" />
                                مكالمة
                              </button>
                              {canDecide && (
                                isConfirming ? (
                                  <div className="inline-flex items-center gap-1">
                                    <button
                                      type="button"
                                      disabled={busyId === e.id}
                                      onClick={() => void handleRemove(e)}
                                      className="rounded bg-red-600 px-2 py-1 text-[11px] font-bold text-white cursor-pointer disabled:opacity-50"
                                    >
                                      تأكيد الإزالة
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => setConfirmRemoveId(null)}
                                      className="rounded border border-slate-300 dark:border-slate-700 px-1.5 py-1 text-[11px] cursor-pointer"
                                    >
                                      إلغاء
                                    </button>
                                  </div>
                                ) : (
                                  <button
                                    type="button"
                                    onClick={() => setConfirmRemoveId(e.id)}
                                    className="inline-flex items-center gap-1 rounded-lg border border-slate-200 dark:border-slate-700 px-2.5 py-1.5 text-[11px] font-semibold text-slate-600 hover:text-red-600 hover:border-red-200 hover:bg-red-50 dark:text-slate-300 dark:hover:text-red-400 dark:hover:border-red-900 dark:hover:bg-red-950/30 cursor-pointer"
                                  >
                                    <Trash2 className="w-3 h-3" />
                                    إزالة
                                  </button>
                                )
                              )}
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </section>
      )}

      {/* Rejected requests */}
      {showRejectedSection && (
        <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
          <div className="px-4 py-3 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between">
            <h2 className="text-sm font-bold text-slate-900 dark:text-white flex items-center gap-2">
              <UserX className="w-4 h-4 text-slate-500" />
              الطلبات المرفوضة ({rejectedList.length})
            </h2>
          </div>
          {rejectedList.length === 0 ? (
            <div className="p-6 text-center text-xs text-slate-500">لا توجد طلبات مرفوضة.</div>
          ) : (
            <div className="divide-y divide-slate-100 dark:divide-slate-800">
              {rejectedList.map((e) => (
                <div key={e.id} className="p-4 flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-3 min-w-0">
                    <UserAvatar name={e.studentName} photoURL={e.studentPhotoURL} size="sm" />
                    <div>
                      <div className="text-sm font-bold text-slate-900 dark:text-white">{e.studentName}</div>
                      <div className="text-[11px] text-slate-500 mt-0.5">
                        {getGradeShort(e.gradeId)}
                        {isFullAdmin ? ` · المعلم: ${e.teacherName}` : ''}
                      </div>
                    </div>
                  </div>
                  {canDecide && (
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        disabled={busyId === e.id}
                        onClick={() => void handleDecision(e, 'approved')}
                        className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 hover:bg-emerald-700 px-3 py-1.5 text-xs font-bold text-white cursor-pointer disabled:opacity-50"
                      >
                        <Check className="w-3.5 h-3.5" />
                        قبول الآن
                      </button>
                      <button
                        type="button"
                        disabled={busyId === e.id}
                        onClick={() => void handleRemove(e)}
                        className="inline-flex items-center gap-1 rounded-lg border border-slate-200 dark:border-slate-700 px-2.5 py-1.5 text-xs font-semibold text-slate-600 hover:text-red-600 cursor-pointer disabled:opacity-50"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        حذف السجل
                      </button>
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </section>
      )}
    </div>
  );
};
