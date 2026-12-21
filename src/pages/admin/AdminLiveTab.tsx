import React, {useCallback, useEffect, useMemo, useState} from 'react';
import {Link} from 'react-router-dom';
import {
  CalendarClock,
  Download,
  ExternalLink,
  Play,
  Plus,
  Radio,
  ShieldCheck,
  Square,
  Trash2,
  Users,
  X,
} from 'lucide-react';
import {
  collection,
  deleteDoc,
  doc,
  getDocs,
  limit,
  onSnapshot,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  Timestamp,
  updateDoc,
} from 'firebase/firestore';
import {db} from '../../lib/firebase';
import {
  getGradeName,
  getGradeShort,
  GRADES,
  type AdminMember,
  type LiveAttendance,
  type LiveSession,
  type StudentProfile,
} from '../../types';
import {downloadCsv, formatArabicDate} from '../../utils/arabic';
import {triggerPushToStudents} from '../../utils/browserNotifications';

interface AdminLiveTabProps {
  userUid: string;
  adminDisplayName: string;
  isFullAdmin: boolean;
  subjects: string[];
  students: StudentProfile[];
  adminMembers: AdminMember[];
  showToast: (msg: string, type?: 'success' | 'error' | 'info') => void;
  recordAudit?: (action: string, targetType: string, targetId: string, summary: string) => Promise<void>;
}

function generateRoomSlug(gradeId: number): string {
  const rand = Math.random().toString(36).slice(2, 10);
  const ts = Date.now().toString(36).slice(-5);
  return `manasa-g${gradeId}-${ts}${rand}`;
}

function defaultDateTimeInput(): string {
  const d = new Date(Date.now() + 60 * 60 * 1000);
  d.setMinutes(0, 0, 0);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export const AdminLiveTab: React.FC<AdminLiveTabProps> = ({
  userUid,
  adminDisplayName,
  isFullAdmin,
  subjects,
  students,
  adminMembers,
  showToast,
  recordAudit,
}) => {
  const [sessions, setSessions] = useState<LiveSession[]>([]);
  const [loading, setLoading] = useState(true);
  const [creating, setCreating] = useState(false);

  const [title, setTitle] = useState('');
  const [subject, setSubject] = useState(subjects[0] || 'عام');
  const [gradeId, setGradeId] = useState<number>(0);
  const [teacherName, setTeacherName] = useState(adminDisplayName || 'إدارة المنصة');
  const [selectedHostUid, setSelectedHostUid] = useState<string>(userUid);
  const [scheduledInput, setScheduledInput] = useState(defaultDateTimeInput);
  const [durationMinutes, setDurationMinutes] = useState(60);
  const [description, setDescription] = useState('');
  const [allowStudentMic, setAllowStudentMic] = useState(true);
  const [allowStudentCamera, setAllowStudentCamera] = useState(true);
  const [allowStudentScreenShare, setAllowStudentScreenShare] = useState(false);
  const [notifyStudents, setNotifyStudents] = useState(true);
  const [startImmediately, setStartImmediately] = useState(false);

  const [editingHostSessionId, setEditingHostSessionId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [rosterSession, setRosterSession] = useState<LiveSession | null>(null);
  const [rosterRows, setRosterRows] = useState<LiveAttendance[]>([]);
  const [loadingRoster, setLoadingRoster] = useState(false);

  const hostOptions = useMemo(() => {
    const map = new Map<string, {uid: string; name: string; label: string}>();
    map.set(userUid, {
      uid: userUid,
      name: (adminDisplayName || 'إدارة المنصة').slice(0, 100),
      label: `${adminDisplayName || 'إدارة المنصة'} (أنا - مدير)`,
    });
    for (const a of adminMembers) {
      if (!a.uid || map.has(a.uid)) continue;
      const name = (a.displayName || a.email || 'مشرف').trim().slice(0, 100);
      map.set(a.uid, {
        uid: a.uid,
        name,
        label: `${name} (${a.role === 'admin' ? 'مدير' : 'مشرف'})`,
      });
    }
    for (const s of students) {
      if (!s.uid || map.has(s.uid)) continue;
      const name = (s.displayName || 'طالب').trim().slice(0, 100);
      map.set(s.uid, {
        uid: s.uid,
        name,
        label: `${name} (${getGradeShort(s.gradeId)})`,
      });
    }
    return Array.from(map.values());
  }, [userUid, adminDisplayName, adminMembers, students]);

  useEffect(() => {
    setLoading(true);
    return onSnapshot(
      query(collection(db, 'liveSessions'), orderBy('scheduledAt', 'desc'), limit(80)),
      (snap) => {
        setSessions(snap.docs.map((d) => ({id: d.id, ...(d.data() as Omit<LiveSession, 'id'>)})));
        setLoading(false);
      },
      (err) => {
        console.error('AdminLiveTab sessions error:', err);
        setLoading(false);
      },
    );
  }, []);

  const broadcastLiveNotification = useCallback(
    async (session: {id: string; title: string; gradeId: number; subject: string}, isStartingNow: boolean) => {
      const target = session.gradeId === 0 ? 'all' : `grade_${session.gradeId}`;
      const notifTitle = isStartingNow
        ? `بث مباشر الآن: ${session.title}`.slice(0, 140)
        : `حصة مباشرة مجدولة: ${session.title}`.slice(0, 140);
      const notifBody = isStartingNow
        ? `بدأت الآن حصة ${session.subject}. اضغط هنا للدخول مباشرة داخل المنصة!`
        : `تم جدولة حصة ${session.subject}. يمكنك متابعة الموعد والانضمام من صفحة الحصص المباشرة.`.slice(0, 500);
      const payload: Record<string, unknown> = {
        target,
        title: notifTitle,
        body: notifBody,
        type: 'live_session',
        link: '/live',
        createdBy: userUid,
        createdAt: serverTimestamp(),
      };
      if (session.gradeId > 0) payload.gradeId = session.gradeId;

      const notifRef = doc(collection(db, 'notifications'));
      await setDoc(notifRef, payload);

      triggerPushToStudents({
        target: session.gradeId === 0 ? 'all' : 'grade',
        gradeId: session.gradeId > 0 ? session.gradeId : undefined,
        title: notifTitle,
        body: notifBody,
        url: '/live',
        tag: `live-${session.id}`,
      });
    },
    [userUid],
  );

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isFullAdmin || creating) return;
    const cleanTitle = title.trim().slice(0, 140);
    const cleanSubject = (subject.trim() || 'عام').slice(0, 80);
    const cleanTeacher = (teacherName.trim() || 'إدارة المنصة').slice(0, 100);
    const cleanDesc = description.trim().slice(0, 500);
    if (cleanTitle.length < 2) {
      showToast('أدخل عنوان الحصة المباشرة.', 'error');
      return;
    }

    const parsedMs = startImmediately ? Date.now() : new Date(scheduledInput).getTime();
    if (!Number.isFinite(parsedMs)) {
      showToast('اختر موعدًا صحيحًا للحصة.', 'error');
      return;
    }
    const clampedDuration = Math.min(300, Math.max(15, Number(durationMinutes) || 60));
    const chosenHost = hostOptions.find((h) => h.uid === selectedHostUid) || hostOptions[0];

    setCreating(true);
    try {
      const ref = doc(collection(db, 'liveSessions'));
      const roomName = generateRoomSlug(gradeId);
      const payload: Record<string, unknown> = {
        title: cleanTitle,
        subject: cleanSubject,
        gradeId,
        teacherName: cleanTeacher,
        hostUid: chosenHost.uid,
        hostName: chosenHost.name,
        roomName,
        scheduledAt: Timestamp.fromMillis(parsedMs),
        durationMinutes: clampedDuration,
        status: startImmediately ? 'live' : 'scheduled',
        allowStudentMic,
        allowStudentCamera,
        allowStudentScreenShare,
        isLocked: false,
        createdBy: userUid,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      };
      if (cleanDesc) payload.description = cleanDesc;

      await setDoc(ref, payload);
      if (notifyStudents) {
        await broadcastLiveNotification(
          {id: ref.id, title: cleanTitle, gradeId, subject: cleanSubject},
          startImmediately,
        ).catch(() => {});
      }
      if (recordAudit) {
        void recordAudit(
          'create_live_session',
          'liveSessions',
          ref.id,
          `إنشاء حصة مباشرة "${cleanTitle}" (المضيف: ${chosenHost.name})`,
        );
      }
      setTitle('');
      setDescription('');
      setStartImmediately(false);
      showToast(
        startImmediately ? 'تم إنشاء الحصة وبدء البث المباشر!' : 'تمت جدولة الحصة المباشرة بنجاح',
        'success',
      );
    } catch (err) {
      console.error('Create live session error:', err);
      showToast('تعذر إنشاء الحصة المباشرة.', 'error');
    } finally {
      setCreating(false);
    }
  };

  const handleReassignHost = async (session: LiveSession, newHostUid: string) => {
    if (!isFullAdmin) return;
    const chosen = hostOptions.find((h) => h.uid === newHostUid);
    if (!chosen) return;
    try {
      await updateDoc(doc(db, 'liveSessions', session.id), {
        hostUid: chosen.uid,
        hostName: chosen.name,
        updatedAt: serverTimestamp(),
      });
      if (chosen.uid !== userUid) {
        await setDoc(doc(collection(db, 'notifications')), {
          target: `user_${chosen.uid}`,
          targetUid: chosen.uid,
          title: `تم تعيينك مضيفًا للحصة: ${session.title}`.slice(0, 140),
          body: 'لديك الآن صلاحيات المضيف لإدارة المايك والكاميرا ومشاركة الشاشة والحضور وإخراج الطلاب داخل الحصة.',
          type: 'live_session',
          link: '/live',
          createdBy: userUid,
          createdAt: serverTimestamp(),
        }).catch(() => {});
      }
      setEditingHostSessionId(null);
      showToast(`تم تعيين ${chosen.name} مضيفًا للحصة`, 'success');
    } catch {
      showToast('تعذر تغيير مضيف الحصة.', 'error');
    }
  };

  const handleStatusChange = async (session: LiveSession, status: 'live' | 'ended') => {
    if (!isFullAdmin) return;
    try {
      await updateDoc(doc(db, 'liveSessions', session.id), {
        status,
        updatedAt: serverTimestamp(),
      });
      if (status === 'live') {
        await broadcastLiveNotification(session, true).catch(() => {});
      }
      showToast(status === 'live' ? 'تم بدء البث وإرسال تنبيه للطلاب' : 'تم إنهاء الحصة', 'success');
    } catch {
      showToast('تعذر تحديث حالة الحصة.', 'error');
    }
  };

  const handleDelete = async (id: string) => {
    if (!isFullAdmin) return;
    try {
      await deleteDoc(doc(db, 'liveSessions', id));
      setConfirmDeleteId(null);
      if (rosterSession?.id === id) setRosterSession(null);
      showToast('تم حذف الحصة المباشرة', 'info');
    } catch {
      showToast('تعذر حذف الحصة.', 'error');
    }
  };

  const openRoster = async (session: LiveSession) => {
    setRosterSession(session);
    setLoadingRoster(true);
    try {
      const snap = await getDocs(
        query(collection(db, 'liveSessions', session.id, 'attendance'), limit(300)),
      );
      setRosterRows(snap.docs.map((d) => d.data() as LiveAttendance));
    } catch (err) {
      console.error('Open roster error:', err);
      setRosterRows([]);
    } finally {
      setLoadingRoster(false);
    }
  };

  const exportRosterCsv = () => {
    if (!rosterSession || rosterRows.length === 0) return;
    downloadCsv(
      `attendance_${rosterSession.roomName}.csv`,
      ['اسم الطالب', 'الصف', 'وقت الدخول الأول', 'آخر دخول', 'مرات الدخول'],
      rosterRows.map((a) => [
        a.studentName,
        a.gradeId === 0 ? 'عام' : getGradeName(a.gradeId),
        formatArabicDate(a.joinedAt),
        formatArabicDate(a.lastActiveAt),
        a.joinCount,
      ]),
    );
    showToast('تم تصدير كشف الحضور بصيغة CSV', 'success');
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-xl font-bold text-slate-900 dark:text-white">الحصص المباشرة والصلاحيات</h2>
          <p className="text-xs text-slate-500">
            حدد مضيف الحصة (أدمن، مشرف، أو أي طالب) وتحكّم في صلاحيات المايك والكاميرا ومشاركة الشاشة وقفل الغرفة.
          </p>
        </div>
        <Link
          to="/live"
          className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3.5 py-2 text-xs font-semibold text-[#0B57D0] dark:text-blue-400 hover:bg-blue-50 dark:hover:bg-slate-800"
        >
          <ExternalLink className="w-3.5 h-3.5" />
          فتح صفحة الحصص المباشرة
        </Link>
      </div>

      {isFullAdmin && (
        <form
          onSubmit={(e) => void handleCreate(e)}
          className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-4"
        >
          <div className="font-bold text-sm text-slate-900 dark:text-white flex items-center gap-2">
            <Plus className="w-4 h-4 text-[#0B57D0]" />
            جدولة أو بدء حصة مباشرة جديدة
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
            <input
              type="text"
              required
              maxLength={140}
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="عنوان الحصة (مثال: مراجعة الوحدة الثانية)"
              className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm text-slate-900 dark:text-white sm:col-span-2"
            />
            <select
              value={gradeId}
              onChange={(e) => setGradeId(Number(e.target.value))}
              className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm text-slate-900 dark:text-white"
            >
              <option value={0}>جميع الصفوف</option>
              {GRADES.map((g) => (
                <option key={g.id} value={g.id}>{g.name}</option>
              ))}
            </select>

            <select
              value={subject}
              onChange={(e) => setSubject(e.target.value)}
              className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm text-slate-900 dark:text-white"
            >
              {subjects.length > 0 ? (
                subjects.map((subj) => (
                  <option key={subj} value={subj}>{subj}</option>
                ))
              ) : (
                <option value="عام">عام</option>
              )}
              <option value="مراجعة عامة">مراجعة عامة</option>
            </select>

            <input
              type="text"
              required
              maxLength={100}
              value={teacherName}
              onChange={(e) => setTeacherName(e.target.value)}
              placeholder="اسم المدرس / المحاضر"
              className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm text-slate-900 dark:text-white"
            />

            <select
              value={selectedHostUid}
              onChange={(e) => setSelectedHostUid(e.target.value)}
              className="rounded-lg border border-blue-200 dark:border-blue-800 bg-blue-50/40 dark:bg-blue-950/30 px-3 py-2 text-sm text-slate-900 dark:text-white font-semibold"
              title="تحديد مضيف الحصة"
            >
              {hostOptions.map((h) => (
                <option key={h.uid} value={h.uid}>
                  المضيف: {h.label}
                </option>
              ))}
            </select>

            <input
              type="number"
              min={15}
              max={300}
              step={5}
              value={durationMinutes}
              onChange={(e) => setDurationMinutes(Number(e.target.value))}
              placeholder="المدة بالدقائق"
              className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm text-slate-900 dark:text-white"
            />

            {!startImmediately && (
              <input
                type="datetime-local"
                required
                value={scheduledInput}
                onChange={(e) => setScheduledInput(e.target.value)}
                className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm text-slate-900 dark:text-white sm:col-span-2"
              />
            )}
          </div>

          <textarea
            rows={2}
            maxLength={500}
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="وصف أو ملاحظات للطلاب (اختياري)..."
            className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm text-slate-900 dark:text-white"
          />

          {/* Default student permissions */}
          <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/40 p-3 space-y-2">
            <div className="text-[11px] font-bold text-slate-600 dark:text-slate-300 flex items-center gap-1.5">
              <ShieldCheck className="w-3.5 h-3.5 text-[#0B57D0]" />
              صلاحيات الطلاب الافتراضية داخل الحصة (يمكن تغييرها لحظيًا أثناء البث):
            </div>
            <div className="flex flex-wrap items-center gap-5 text-xs">
              <label className="inline-flex items-center gap-2 cursor-pointer font-semibold text-slate-700 dark:text-slate-200">
                <input type="checkbox" checked={allowStudentMic} onChange={(e) => setAllowStudentMic(e.target.checked)} className="rounded" />
                <span>السماح بفتح المايك</span>
              </label>
              <label className="inline-flex items-center gap-2 cursor-pointer font-semibold text-slate-700 dark:text-slate-200">
                <input type="checkbox" checked={allowStudentCamera} onChange={(e) => setAllowStudentCamera(e.target.checked)} className="rounded" />
                <span>السماح بفتح الكاميرا</span>
              </label>
              <label className="inline-flex items-center gap-2 cursor-pointer font-semibold text-slate-700 dark:text-slate-200">
                <input type="checkbox" checked={allowStudentScreenShare} onChange={(e) => setAllowStudentScreenShare(e.target.checked)} className="rounded" />
                <span>السماح بمشاركة الشاشة</span>
              </label>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-5 text-xs">
            <label className="inline-flex items-center gap-2 cursor-pointer font-semibold text-slate-700 dark:text-slate-200">
              <input
                type="checkbox"
                checked={startImmediately}
                onChange={(e) => setStartImmediately(e.target.checked)}
                className="rounded"
              />
              <span>بدء البث المباشر فورًا</span>
            </label>
            <label className="inline-flex items-center gap-2 cursor-pointer font-semibold text-slate-700 dark:text-slate-200">
              <input
                type="checkbox"
                checked={notifyStudents}
                onChange={(e) => setNotifyStudents(e.target.checked)}
                className="rounded"
              />
              <span>إرسال إشعار وتنبيه للطلاب المستهدفين</span>
            </label>
          </div>

          <button
            type="submit"
            disabled={creating}
            className={`inline-flex items-center gap-1.5 rounded-lg px-5 py-2.5 text-xs font-bold text-white cursor-pointer disabled:opacity-60 ${
              startImmediately ? 'bg-red-600 hover:bg-red-700' : 'bg-[#0B57D0] hover:bg-[#0842A0]'
            }`}
          >
            {startImmediately ? <Radio className="w-4 h-4" /> : <CalendarClock className="w-4 h-4" />}
            {creating
              ? 'جاري الإنشاء...'
              : startImmediately
                ? 'إنشاء وبدء البث الآن'
                : 'حفظ وجدولة الحصة'}
          </button>
        </form>
      )}

      {/* Sessions Table */}
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-x-auto">
        <div className="p-4 border-b border-slate-200 dark:border-slate-800 font-bold text-sm">
          الحصص المسجلة ({sessions.length})
        </div>
        <table className="w-full text-xs text-right">
          <thead>
            <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500">
              <th className="py-3 px-4">الحصة</th>
              <th className="py-3 px-4">المضيف (Host)</th>
              <th className="py-3 px-4">الصف والمادة</th>
              <th className="py-3 px-4">الموعد</th>
              <th className="py-3 px-4">الحالة</th>
              <th className="py-3 px-4">إجراءات</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
            {loading ? (
              <tr>
                <td colSpan={6} className="py-8 text-center text-slate-500">جاري التحميل...</td>
              </tr>
            ) : sessions.length === 0 ? (
              <tr>
                <td colSpan={6} className="py-8 text-center text-slate-500">
                  لا توجد حصص مباشرة بعد. أنشئ أول حصة من النموذج بالأعلى.
                </td>
              </tr>
            ) : (
              sessions.map((s) => {
                const confirming = confirmDeleteId === s.id;
                const editingHost = editingHostSessionId === s.id;
                return (
                  <tr key={s.id}>
                    <td className="py-3 px-4">
                      <div className="font-bold text-slate-900 dark:text-white">{s.title}</div>
                      <div className="text-[11px] text-slate-500">{s.teacherName} · {s.durationMinutes} د</div>
                    </td>
                    <td className="py-3 px-4 whitespace-nowrap">
                      {editingHost && isFullAdmin ? (
                        <div className="flex items-center gap-1">
                          <select
                            defaultValue={s.hostUid || userUid}
                            onChange={(e) => void handleReassignHost(s, e.target.value)}
                            className="rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2 py-1 text-[11px]"
                          >
                            {hostOptions.map((h) => (
                              <option key={h.uid} value={h.uid}>{h.label}</option>
                            ))}
                          </select>
                          <button
                            type="button"
                            onClick={() => setEditingHostSessionId(null)}
                            className="p-1 text-slate-400 hover:text-slate-700 cursor-pointer"
                            aria-label="إلغاء"
                          >
                            <X className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      ) : (
                        <div className="flex items-center gap-1.5">
                          <span className="inline-flex items-center gap-1 font-semibold text-[#0B57D0] dark:text-blue-400">
                            <ShieldCheck className="w-3.5 h-3.5" />
                            {s.hostName || 'الإدارة'}
                          </span>
                          {isFullAdmin && s.status !== 'ended' && (
                            <button
                              type="button"
                              onClick={() => setEditingHostSessionId(s.id)}
                              className="text-[10px] text-slate-500 hover:text-[#0B57D0] hover:underline cursor-pointer"
                            >
                              تغيير
                            </button>
                          )}
                        </div>
                      )}
                    </td>
                    <td className="py-3 px-4 whitespace-nowrap">
                      <div>{s.gradeId === 0 ? 'جميع الصفوف' : getGradeShort(s.gradeId)}</div>
                      <div className="text-slate-500">{s.subject}</div>
                    </td>
                    <td className="py-3 px-4 whitespace-nowrap text-slate-500 tabular-nums">
                      {formatArabicDate(s.scheduledAt)}
                    </td>
                    <td className="py-3 px-4 whitespace-nowrap">
                      {s.status === 'live' ? (
                        <span className="inline-flex items-center gap-1 rounded-full bg-red-100 text-red-700 dark:bg-red-950/60 dark:text-red-300 px-2 py-0.5 font-bold">
                          <span className="h-1.5 w-1.5 rounded-full bg-red-500 animate-pulse" />
                          مباشر
                        </span>
                      ) : s.status === 'scheduled' ? (
                        <span className="rounded-full bg-blue-50 text-[#0B57D0] dark:bg-blue-950/50 dark:text-blue-300 px-2 py-0.5 font-semibold">
                          مجدولة
                        </span>
                      ) : (
                        <span className="rounded-full bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300 px-2 py-0.5 font-semibold">
                          منتهية
                        </span>
                      )}
                    </td>
                    <td className="py-3 px-4 whitespace-nowrap">
                      <div className="inline-flex items-center gap-2">
                        <Link
                          to="/live"
                          className="font-semibold text-[#0B57D0] dark:text-blue-400 hover:underline"
                        >
                          دخول
                        </Link>
                        <button
                          type="button"
                          onClick={() => void openRoster(s)}
                          className="inline-flex items-center gap-1 font-semibold text-slate-700 dark:text-slate-200 hover:underline cursor-pointer"
                        >
                          <Users className="w-3.5 h-3.5" />
                          الحضور
                        </button>
                        {isFullAdmin && s.status === 'scheduled' && (
                          <button
                            type="button"
                            onClick={() => void handleStatusChange(s, 'live')}
                            className="inline-flex items-center gap-1 font-bold text-emerald-700 dark:text-emerald-400 hover:underline cursor-pointer"
                          >
                            <Play className="w-3 h-3" />
                            بدء
                          </button>
                        )}
                        {isFullAdmin && s.status === 'live' && (
                          <button
                            type="button"
                            onClick={() => void handleStatusChange(s, 'ended')}
                            className="inline-flex items-center gap-1 font-bold text-amber-700 dark:text-amber-400 hover:underline cursor-pointer"
                          >
                            <Square className="w-3 h-3" />
                            إنهاء
                          </button>
                        )}
                        {isFullAdmin && (confirming ? (
                          <span className="inline-flex items-center gap-1">
                            <button
                              type="button"
                              onClick={() => void handleDelete(s.id)}
                              className="rounded bg-red-600 px-2 py-0.5 text-[11px] font-semibold text-white cursor-pointer"
                            >
                              تأكيد
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteId(null)}
                              className="rounded border border-slate-300 dark:border-slate-700 px-1.5 py-0.5 text-[11px] cursor-pointer"
                            >
                              إلغاء
                            </button>
                          </span>
                        ) : (
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteId(s.id)}
                            className="p-1 text-red-600 hover:bg-red-50 dark:hover:bg-red-950/30 rounded cursor-pointer"
                            aria-label="حذف الحصة"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        ))}
                      </div>
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>

      {/* Attendance Modal */}
      {rosterSession && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div className="w-full max-w-2xl rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-2xl overflow-hidden max-h-[85vh] flex flex-col">
            <div className="p-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-2">
              <div className="min-w-0">
                <div className="font-bold text-sm text-slate-900 dark:text-white truncate">
                  كشف حضور: {rosterSession.title} ({rosterRows.length})
                </div>
                <div className="text-[11px] text-slate-500">
                  {rosterSession.gradeId === 0 ? 'جميع الصفوف' : getGradeName(rosterSession.gradeId)} · {formatArabicDate(rosterSession.scheduledAt)}
                </div>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  disabled={rosterRows.length === 0}
                  onClick={exportRosterCsv}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-200 dark:border-slate-700 px-3 py-1.5 text-xs font-semibold cursor-pointer disabled:opacity-50"
                >
                  <Download className="w-3.5 h-3.5" />
                  تصدير CSV
                </button>
                <button
                  type="button"
                  onClick={() => setRosterSession(null)}
                  className="p-1.5 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                  aria-label="إغلاق"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>
            <div className="overflow-y-auto flex-1">
              {loadingRoster ? (
                <div className="p-8 text-center text-xs text-slate-500">جاري تحميل كشف الحضور...</div>
              ) : rosterRows.length === 0 ? (
                <div className="p-8 text-center text-xs text-slate-500">لم يسجل أي طالب حضوره في هذه الحصة بعد.</div>
              ) : (
                <table className="w-full text-xs text-right">
                  <thead>
                    <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500">
                      <th className="py-2.5 px-4">الطالب</th>
                      <th className="py-2.5 px-4">الصف</th>
                      <th className="py-2.5 px-4">أول دخول</th>
                      <th className="py-2.5 px-4">آخر دخول</th>
                      <th className="py-2.5 px-4">مرات الدخول</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {rosterRows.map((a) => (
                      <tr key={a.uid}>
                        <td className="py-2.5 px-4 font-bold text-slate-900 dark:text-white">{a.studentName}</td>
                        <td className="py-2.5 px-4">{a.gradeId === 0 ? 'عام' : getGradeShort(a.gradeId)}</td>
                        <td className="py-2.5 px-4 text-slate-500 tabular-nums">{formatArabicDate(a.joinedAt)}</td>
                        <td className="py-2.5 px-4 text-slate-500 tabular-nums">{formatArabicDate(a.lastActiveAt)}</td>
                        <td className="py-2.5 px-4 font-mono tabular-nums">{a.joinCount}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
