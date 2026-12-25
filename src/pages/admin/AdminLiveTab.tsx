import React, {useCallback, useEffect, useMemo, useState} from 'react';
import {Link} from 'react-router-dom';
import {
  Activity,
  Bell,
  CheckCircle2,
  Clock,
  Download,
  ExternalLink,
  Paperclip,
  Play,
  Plus,
  Radio,
  Save,
  ShieldCheck,
  Square,
  Trash2,
  Users,
  X,
  XCircle,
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
  where,
} from 'firebase/firestore';
import {authedFetch, db} from '../../lib/firebase';
import {
  DEFAULT_LIVE_PROVIDER_SETTINGS,
  getGradeName,
  getGradeShort,
  GRADES,
  type AdminMember,
  type ContentVisibility,
  type LiveAttendance,
  type LiveProviderPreference,
  type LiveProviderSettings,
  type LiveProviderUsageDoc,
  type LiveSession,
  type StudentProfile,
} from '../../types';
import {downloadCsv, formatArabicDate} from '../../utils/arabic';
import {triggerPushToAdmin, triggerPushToStudents} from '../../utils/browserNotifications';

function getUtcPeriodKeys(): {dayKey: string; monthKey: string} {
  const now = new Date();
  const y = now.getUTCFullYear();
  const m = String(now.getUTCMonth() + 1).padStart(2, '0');
  const d = String(now.getUTCDate()).padStart(2, '0');
  return {dayKey: `day_${y}-${m}-${d}`, monthKey: `month_${y}-${m}`};
}

function getProviderBadgeText(p?: string): string {
  if (p === 'jitsi') return 'Jitsi (احتياطي)';
  return 'LiveKit Cloud';
}

interface AdminLiveTabProps {
  userUid: string;
  adminDisplayName: string;
  isFullAdmin: boolean;
  isTeacher?: boolean;
  allowedSubjects?: string[];
  allowedGrades?: number[];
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
  isTeacher = false,
  allowedSubjects,
  allowedGrades,
  subjects,
  students,
  adminMembers,
  showToast,
  recordAudit,
}) => {
  const canCreate = isFullAdmin || isTeacher;
  const availableSubjects = useMemo(() => {
    if (isTeacher && Array.isArray(allowedSubjects) && allowedSubjects.length > 0) {
      return allowedSubjects;
    }
    return subjects;
  }, [isTeacher, allowedSubjects, subjects]);
  const availableGrades = useMemo(() => {
    if (isTeacher && Array.isArray(allowedGrades) && allowedGrades.length > 0) {
      return GRADES.filter((g) => allowedGrades.includes(g.id));
    }
    return GRADES;
  }, [isTeacher, allowedGrades]);

  const [sessions, setSessions] = useState<LiveSession[]>([]);
  const [loading, setLoading] = useState(true);
  const [creating, setCreating] = useState(false);

  const [title, setTitle] = useState('');
  const [subject, setSubject] = useState(() => availableSubjects[0] || 'عام');
  const [gradeId, setGradeId] = useState<number>(() => (isTeacher ? (availableGrades[0]?.id ?? 0) : 0));
  const [teacherName, setTeacherName] = useState(adminDisplayName || (isTeacher ? 'المعلم' : 'إدارة المنصة'));
  const [selectedHostUid, setSelectedHostUid] = useState<string>(userUid);
  const [scheduledInput, setScheduledInput] = useState(defaultDateTimeInput);
  const [durationMinutes, setDurationMinutes] = useState(60);
  const [description, setDescription] = useState('');
  const [allowStudentMic, setAllowStudentMic] = useState(true);
  const [allowStudentCamera, setAllowStudentCamera] = useState(true);
  const [allowStudentScreenShare, setAllowStudentScreenShare] = useState(false);
  const [visibility, setVisibility] = useState<ContentVisibility>('public');
  const [sessionProvider, setSessionProvider] = useState<LiveProviderPreference>('livekit');
  const [notifyStudents, setNotifyStudents] = useState(true);
  const [startImmediately, setStartImmediately] = useState(false);
  const [attachedResourceType, setAttachedResourceType] = useState<'' | 'library' | 'exam'>('');
  const [attachedResourceTitle, setAttachedResourceTitle] = useState('');
  const [attachedResourceUrl, setAttachedResourceUrl] = useState('');
  const [remindingId, setRemindingId] = useState<string | null>(null);

  const [editingHostSessionId, setEditingHostSessionId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [rosterSession, setRosterSession] = useState<LiveSession | null>(null);
  const [rosterRows, setRosterRows] = useState<LiveAttendance[]>([]);
  const [loadingRoster, setLoadingRoster] = useState(false);

  // LiveKit Cloud monitoring & limits state
  const [livekitConfigured, setLivekitConfigured] = useState<boolean | null>(null);
  const [providerSettings, setProviderSettings] = useState<LiveProviderSettings>(DEFAULT_LIVE_PROVIDER_SETTINGS);
  const [dayUsage, setDayUsage] = useState<LiveProviderUsageDoc | null>(null);
  const [monthUsage, setMonthUsage] = useState<LiveProviderUsageDoc | null>(null);
  const [savingSettings, setSavingSettings] = useState(false);

  const hostOptions = useMemo(() => {
    const map = new Map<string, {uid: string; name: string; label: string}>();
    map.set(userUid, {
      uid: userUid,
      name: (adminDisplayName || (isTeacher ? 'المعلم' : 'إدارة المنصة')).slice(0, 100),
      label: `${adminDisplayName || (isTeacher ? 'المعلم' : 'إدارة المنصة')} (${isTeacher ? 'أنا - معلم' : 'أنا - مدير'})`,
    });
    if (!isFullAdmin) return Array.from(map.values());
    for (const a of adminMembers) {
      if (!a.uid || map.has(a.uid)) continue;
      const name = (a.displayName || a.email || 'مشرف').trim().slice(0, 100);
      map.set(a.uid, {
        uid: a.uid,
        name,
        label: `${name} (${a.role === 'admin' ? 'مدير' : a.role === 'teacher' ? 'معلم' : 'مشرف'})`,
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
  }, [userUid, adminDisplayName, isTeacher, isFullAdmin, adminMembers, students]);

  useEffect(() => {
    setLoading(true);
    const backfilledIds = new Set<string>();
    const q = isFullAdmin
      ? query(collection(db, 'liveSessions'), orderBy('scheduledAt', 'desc'), limit(80))
      : query(collection(db, 'liveSessions'), where('createdBy', '==', userUid), limit(80));
    return onSnapshot(
      q,
      (snap) => {
        const list = snap.docs.map((d) => ({id: d.id, ...(d.data() as Omit<LiveSession, 'id'>)}));
        if (isFullAdmin) {
          for (const s of list) {
            if (!s.approvalStatus && !backfilledIds.has(s.id)) {
              backfilledIds.add(s.id);
              void updateDoc(doc(db, 'liveSessions', s.id), {
                approvalStatus: 'approved',
                updatedAt: serverTimestamp(),
              }).catch(() => {});
            }
          }
        } else {
          list.sort((a, b) => {
            const am = a.scheduledAt && typeof a.scheduledAt.toMillis === 'function' ? a.scheduledAt.toMillis() : ((a.scheduledAt as {seconds?: number} | undefined)?.seconds ?? 0) * 1000;
            const bm = b.scheduledAt && typeof b.scheduledAt.toMillis === 'function' ? b.scheduledAt.toMillis() : ((b.scheduledAt as {seconds?: number} | undefined)?.seconds ?? 0) * 1000;
            return bm - am;
          });
        }
        setSessions(list);
        setLoading(false);
      },
      (err) => {
        console.error('AdminLiveTab sessions error:', err);
        setLoading(false);
      },
    );
  }, [isFullAdmin, userUid]);

  const pendingApprovalCount = useMemo(
    () => sessions.filter((s) => s.approvalStatus === 'pending').length,
    [sessions],
  );

  // Load server env status (LiveKit Cloud connection flag) — STRICTLY Admin only
  useEffect(() => {
    if (!isFullAdmin) return;
    let active = true;
    void (async () => {
      try {
        const res = await authedFetch('/api/live/status');
        if (!res.ok) return;
        const json = (await res.json()) as {livekitConfigured?: boolean};
        if (active) {
          setLivekitConfigured(Boolean(json.livekitConfigured));
        }
      } catch {
        // leave null
      }
    })();
    return () => {
      active = false;
    };
  }, [isFullAdmin]);

  // Live subscribe to LiveKit Cloud quota settings + daily/monthly usage counters — STRICTLY Admin only
  useEffect(() => {
    if (!isFullAdmin) return;
    const {dayKey, monthKey} = getUtcPeriodKeys();
    const unsubCfg = onSnapshot(
      doc(db, 'settings', 'liveProviders'),
      (snap) => {
        if (snap.exists()) {
          const d = snap.data() as Partial<LiveProviderSettings>;
          setProviderSettings({
            livekitMonthlyLimit: Number(d.livekitMonthlyLimit) || DEFAULT_LIVE_PROVIDER_SETTINGS.livekitMonthlyLimit,
            livekitDailyLimit: Number(d.livekitDailyLimit) || DEFAULT_LIVE_PROVIDER_SETTINGS.livekitDailyLimit,
          });
        }
      },
      () => {},
    );
    const unsubDay = onSnapshot(
      doc(db, 'liveProviderUsage', dayKey),
      (snap) => setDayUsage(snap.exists() ? (snap.data() as LiveProviderUsageDoc) : null),
      () => {},
    );
    const unsubMonth = onSnapshot(
      doc(db, 'liveProviderUsage', monthKey),
      (snap) => setMonthUsage(snap.exists() ? (snap.data() as LiveProviderUsageDoc) : null),
      () => {},
    );
    return () => {
      unsubCfg();
      unsubDay();
      unsubMonth();
    };
  }, [isFullAdmin]);

  const handleSaveProviderSettings = async () => {
    if (!isFullAdmin || savingSettings) return;
    setSavingSettings(true);
    try {
      const next: LiveProviderSettings = {
        livekitMonthlyLimit: Math.max(0, Math.min(1000000, Math.floor(Number(providerSettings.livekitMonthlyLimit) || 0))),
        livekitDailyLimit: Math.max(0, Math.min(100000, Math.floor(Number(providerSettings.livekitDailyLimit) || 0))),
      };
      await setDoc(doc(db, 'settings', 'liveProviders'), {
        ...next,
        updatedBy: userUid,
        updatedAt: serverTimestamp(),
      });
      setProviderSettings(next);
      showToast('تم حفظ حدود استهلاك LiveKit Cloud بنجاح', 'success');
    } catch {
      showToast('تعذر حفظ الإعدادات.', 'error');
    } finally {
      setSavingSettings(false);
    }
  };

  const broadcastLiveNotification = useCallback(
    async (session: {id: string; title: string; gradeId: number; subject: string}, isStartingNow: boolean) => {
      const target = session.gradeId === 0 ? 'all' : `grade_${session.gradeId}`;
      const isTeacherOnly = visibility === 'teacher_students';
      const targetTeacherUid = isTeacherOnly ? (selectedHostUid || userUid) : '';
      const notifTitle = isStartingNow
        ? `بث مباشر الآن: ${session.title}`.slice(0, 140)
        : `حصة مباشرة مجدولة: ${session.title}`.slice(0, 140);
      const notifBody = isStartingNow
        ? `بدأت الآن حصة ${session.subject}. اضغط هنا للدخول مباشرة داخل المنصة!`
        : `تم جدولة حصة ${session.subject}. يمكنك متابعة الموعد والانضمام من صفحة الحصص المباشرة.`.slice(0, 500);
      const payload: Record<string, unknown> = {
        target: isTeacherOnly ? `teacher_${targetTeacherUid}` : target,
        ...(isTeacherOnly ? {targetTeacherUid} : {}),
        title: notifTitle,
        body: notifBody,
        type: 'live_session',
        link: '/live',
        createdBy: userUid,
        createdAt: serverTimestamp(),
      };
      if (!isTeacherOnly && session.gradeId > 0) payload.gradeId = session.gradeId;

      const notifRef = doc(collection(db, 'notifications'));
      await setDoc(notifRef, payload);

      if (!isTeacherOnly) {
        triggerPushToStudents({
          target: session.gradeId === 0 ? 'all' : 'grade',
          gradeId: session.gradeId > 0 ? session.gradeId : undefined,
          title: notifTitle,
          body: notifBody,
          url: '/live',
          tag: `live-${session.id}-${isStartingNow ? 'start' : 'sched'}-${Date.now()}`,
        });
      }
    },
    [userUid, visibility, selectedHostUid],
  );

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canCreate || creating) return;
    const cleanTitle = title.trim().slice(0, 140);
    const cleanSubject = (subject.trim() || 'عام').slice(0, 80);
    const cleanTeacher = (teacherName.trim() || (isTeacher ? adminDisplayName || 'المعلم' : 'إدارة المنصة')).slice(0, 100);
    const cleanDesc = description.trim().slice(0, 500);
    if (cleanTitle.length < 2) {
      showToast('أدخل عنوان الحصة المباشرة.', 'error');
      return;
    }

    const effectiveStartNow = isFullAdmin && startImmediately;
    const parsedMs = effectiveStartNow ? Date.now() : new Date(scheduledInput).getTime();
    if (!Number.isFinite(parsedMs)) {
      showToast('اختر موعدًا صحيحًا للحصة.', 'error');
      return;
    }
    const clampedDuration = Math.min(300, Math.max(15, Number(durationMinutes) || 60));
    const chosenHost = isFullAdmin
      ? hostOptions.find((h) => h.uid === selectedHostUid) || hostOptions[0]
      : {uid: userUid, name: (adminDisplayName || 'المعلم').slice(0, 100)};

    setCreating(true);
    try {
      const ref = doc(collection(db, 'liveSessions'));
      const roomName = generateRoomSlug(gradeId);
      const approvalStatus = isFullAdmin ? 'approved' : 'pending';
      const payload: Record<string, unknown> = {
        title: cleanTitle,
        subject: cleanSubject,
        gradeId,
        teacherName: cleanTeacher,
        hostUid: chosenHost.uid,
        hostName: chosenHost.name,
        roomName,
        provider: isFullAdmin ? sessionProvider : 'livekit',
        scheduledAt: Timestamp.fromMillis(parsedMs),
        durationMinutes: clampedDuration,
        status: effectiveStartNow ? 'live' : 'scheduled',
        approvalStatus,
        allowStudentMic,
        allowStudentCamera,
        allowStudentScreenShare,
        isLocked: false,
        visibility,
        createdBy: userUid,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      };
      if (cleanDesc) payload.description = cleanDesc;
      if (attachedResourceType && attachedResourceTitle.trim() && attachedResourceUrl.trim()) {
        payload.attachedResourceType = attachedResourceType;
        payload.attachedResourceTitle = attachedResourceTitle.trim().slice(0, 140);
        payload.attachedResourceUrl = attachedResourceUrl.trim().slice(0, 1000);
      }

      await setDoc(ref, payload);
      if (isFullAdmin && notifyStudents) {
        await broadcastLiveNotification(
          {id: ref.id, title: cleanTitle, gradeId, subject: cleanSubject},
          effectiveStartNow,
        ).catch(() => {});
      }
      if (!isFullAdmin) {
        void triggerPushToAdmin({
          title: `طلب حصة مباشرة جديد من ${cleanTeacher}`.slice(0, 120),
          body: `«${cleanTitle}» — ${cleanSubject} (${gradeId === 0 ? 'جميع الصفوف' : getGradeShort(gradeId)}) بانتظار موافقتك.`.slice(0, 200),
          url: '/admin?tab=live',
          tag: `live-approval-${ref.id}`,
        });
      }
      if (recordAudit) {
        void recordAudit(
          isFullAdmin ? 'create_live_session' : 'request_live_session',
          'liveSessions',
          ref.id,
          isFullAdmin
            ? `إنشاء حصة مباشرة "${cleanTitle}" (المضيف: ${chosenHost.name})`
            : `طلب جدولة حصة مباشرة "${cleanTitle}" بانتظار موافقة الإدارة`,
        );
      }
      setTitle('');
      setDescription('');
      setAttachedResourceType('');
      setAttachedResourceTitle('');
      setAttachedResourceUrl('');
      setStartImmediately(false);
      showToast(
        isFullAdmin
          ? effectiveStartNow
            ? 'تم إنشاء الحصة وبدء البث المباشر!'
            : 'تمت جدولة الحصة المباشرة بنجاح'
          : 'تم إرسال طلب الحصة المباشرة — بانتظار موافقة الإدارة قبل ظهورها للطلاب أو بدئها',
        'success',
      );
    } catch (err) {
      console.error('Create live session error:', err);
      showToast('تعذر إنشاء الحصة المباشرة.', 'error');
    } finally {
      setCreating(false);
    }
  };

  const handleApproveSession = async (session: LiveSession, approve: boolean) => {
    if (!isFullAdmin) return;
    try {
      await updateDoc(doc(db, 'liveSessions', session.id), {
        approvalStatus: approve ? 'approved' : 'rejected',
        updatedAt: serverTimestamp(),
      });
      if (session.createdBy && session.createdBy !== userUid) {
        await setDoc(doc(collection(db, 'notifications')), {
          target: `user_${session.createdBy}`,
          targetUid: session.createdBy,
          title: approve
            ? `تمت الموافقة على حصتك: ${session.title}`.slice(0, 140)
            : `تم رفض طلب الحصة: ${session.title}`.slice(0, 140),
          body: approve
            ? 'اعتمدت الإدارة الحصة المباشرة وأصبحت ظاهرة للطلاب ويمكنك بدؤها في موعدها.'
            : 'تم رفض طلب الحصة المباشرة من قِبل الإدارة. يمكنك التواصل مع الإدارة للتفاصيل.',
          type: 'live_session',
          link: '/live',
          createdBy: userUid,
          createdAt: serverTimestamp(),
        }).catch(() => {});
      }
      if (approve) {
        await broadcastLiveNotification(session, false).catch(() => {});
      }
      if (recordAudit) {
        void recordAudit(
          approve ? 'approve_live_session' : 'reject_live_session',
          'liveSessions',
          session.id,
          `${approve ? 'الموافقة على' : 'رفض'} الحصة المباشرة "${session.title}"`,
        );
      }
      showToast(
        approve ? 'تمت الموافقة على الحصة وتأكيدها وإشعار المعلم والطلاب' : 'تم رفض طلب الحصة وإشعار المعلم',
        approve ? 'success' : 'info',
      );
    } catch {
      showToast('تعذر تحديث حالة اعتماد الحصة.', 'error');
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

  const canEndOrDeleteOwn = useCallback(
    (session: LiveSession) => isFullAdmin || (isTeacher && session.createdBy === userUid),
    [isFullAdmin, isTeacher, userUid],
  );

  const handleStatusChange = async (session: LiveSession, status: 'live' | 'ended') => {
    if (!canEndOrDeleteOwn(session)) return;
    if (status === 'live' && !isFullAdmin && session.approvalStatus !== 'approved') return;
    try {
      await updateDoc(doc(db, 'liveSessions', session.id), {
        status,
        updatedAt: serverTimestamp(),
      });
      if (status === 'live') {
        await broadcastLiveNotification(session, true).catch(() => {});
      }
      showToast(status === 'live' ? 'تم بدء البث وإرسال تنبيه للطلاب' : 'تم إنهاء الحصة', 'success');
    } catch (err) {
      console.error('Update live session status error:', err);
      showToast('تعذر تحديث حالة الحصة — يمكنك حذفها مباشرة من زر الحذف.', 'error');
    }
  };

  const handleSendReminder = async (session: LiveSession) => {
    if (!canEndOrDeleteOwn(session) || remindingId) return;
    setRemindingId(session.id);
    try {
      const isTeacherOnly = session.visibility === 'teacher_students';
      const targetTeacherUid = session.hostUid || session.createdBy;
      const target = isTeacherOnly
        ? `teacher_${targetTeacherUid}`
        : session.gradeId === 0
          ? 'all'
          : `grade_${session.gradeId}`;
      const notifTitle = `تذكير: حصة "${session.title}" تبدأ قريبًا`.slice(0, 140);
      const notifBody = `لا تفوّت حصة ${session.subject} مع ${session.teacherName}. اضغط للدخول من صفحة الحصص المباشرة.`.slice(0, 500);
      const payload: Record<string, unknown> = {
        target,
        ...(isTeacherOnly ? {targetTeacherUid} : {}),
        title: notifTitle,
        body: notifBody,
        type: 'live_session',
        link: '/live',
        createdBy: userUid,
        createdAt: serverTimestamp(),
      };
      if (!isTeacherOnly && session.gradeId > 0) payload.gradeId = session.gradeId;
      await setDoc(doc(collection(db, 'notifications')), payload);
      if (!isTeacherOnly) {
        triggerPushToStudents({
          target: session.gradeId === 0 ? 'all' : 'grade',
          gradeId: session.gradeId > 0 ? session.gradeId : undefined,
          title: notifTitle,
          body: notifBody,
          url: '/live',
          tag: `live-rem-${session.id}-${Date.now()}`,
        });
      }
      showToast(
        isTeacherOnly ? 'تم إرسال تذكير الحصة لطلاب المعلم فقط.' : 'تم إرسال تذكير الحصة للطلاب بنجاح.',
        'success',
      );
    } catch {
      showToast('تعذر إرسال التذكير.', 'error');
    } finally {
      setRemindingId(null);
    }
  };

  const handleDelete = async (id: string) => {
    const target = sessions.find((s) => s.id === id);
    if (!target || !canEndOrDeleteOwn(target)) return;
    try {
      await deleteDoc(doc(db, 'liveSessions', id));
      setConfirmDeleteId(null);
      if (rosterSession?.id === id) setRosterSession(null);
      showToast('تم حذف الحصة المباشرة نهائيًا', 'success');
    } catch (err) {
      console.error('Delete live session error:', err);
      showToast('تعذر حذف الحصة. تأكد من صلاحيات الحساب.', 'error');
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

      {/* LiveKit Cloud Usage Monitor — STRICTLY Admin only (hidden from Teachers) */}
      {isFullAdmin && (() => {
        const lDay = dayUsage?.livekitMinutes ?? 0;
        const lMonth = monthUsage?.livekitMinutes ?? 0;
        const dLim = providerSettings.livekitDailyLimit;
        const mLim = providerSettings.livekitMonthlyLimit;
        const pct = (val: number, lim: number) => (lim > 0 ? Math.min(100, Math.round((val / lim) * 100)) : 0);
        const barColor = (p: number) => (p >= 90 ? 'bg-red-500' : p >= 70 ? 'bg-amber-500' : 'bg-[#0B57D0]');
        const dPct = pct(lDay, dLim);
        const mPct = pct(lMonth, mLim);

        return (
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="space-y-0.5">
                <div className="flex items-center gap-2 font-bold text-sm text-slate-900 dark:text-white">
                  <Activity className="w-4 h-4 text-[#0B57D0]" />
                  <span>مراقبة استهلاك LiveKit Cloud</span>
                </div>
                <p className="text-xs text-slate-500">
                  الحالة:{' '}
                  <strong className="text-slate-900 dark:text-white">
                    {livekitConfigured === null
                      ? 'جاري الفحص...'
                      : livekitConfigured
                        ? 'متصل وجاهز للبث المباشر'
                        : 'بانتظار ربط مفاتيح الخادم (يعمل Jitsi احتياطيًا)'}
                  </strong>
                </p>
              </div>
              <span
                className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-bold ${
                  livekitConfigured
                    ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300'
                    : 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300'
                }`}
              >
                {livekitConfigured && <CheckCircle2 className="w-3.5 h-3.5" />}
                {livekitConfigured ? 'نشط' : 'غير مُعد'}
              </span>
            </div>

            {livekitConfigured === false && (
              <div className="rounded-lg border border-amber-200 bg-amber-50 dark:border-amber-900/70 dark:bg-amber-950/30 px-3.5 py-2.5 text-xs text-amber-900 dark:text-amber-200">
                أضف المتغيرات التالية في إعدادات الخادم (Vercel Environment Variables) لتفعيل البث عبر LiveKit Cloud:{' '}
                <code className="font-mono text-[11px] bg-amber-100/80 dark:bg-amber-900/50 px-1.5 py-0.5 rounded">LIVEKIT_URL</code>{' '}
                ،{' '}
                <code className="font-mono text-[11px] bg-amber-100/80 dark:bg-amber-900/50 px-1.5 py-0.5 rounded">LIVEKIT_API_KEY</code>{' '}
                ،{' '}
                <code className="font-mono text-[11px] bg-amber-100/80 dark:bg-amber-900/50 px-1.5 py-0.5 rounded">LIVEKIT_API_SECRET</code>
              </div>
            )}

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
              <div className="rounded-lg border border-slate-200 dark:border-slate-800 p-3.5 space-y-2">
                <div className="flex justify-between font-semibold text-slate-700 dark:text-slate-200">
                  <span>استهلاك اليوم ({dayUsage?.livekitSessions ?? 0} دخول)</span>
                  <span className="font-mono tabular-nums">{lDay} / {dLim} د ({dPct}%)</span>
                </div>
                <div className="h-2.5 rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden">
                  <div className={`h-full rounded-full transition-all ${barColor(dPct)}`} style={{width: `${dPct}%`}} />
                </div>
              </div>

              <div className="rounded-lg border border-slate-200 dark:border-slate-800 p-3.5 space-y-2">
                <div className="flex justify-between font-semibold text-slate-700 dark:text-slate-200">
                  <span>استهلاك الشهر ({monthUsage?.livekitSessions ?? 0} دخول)</span>
                  <span className="font-mono tabular-nums">{lMonth} / {mLim} د ({mPct}%)</span>
                </div>
                <div className="h-2.5 rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden">
                  <div className={`h-full rounded-full transition-all ${barColor(mPct)}`} style={{width: `${mPct}%`}} />
                </div>
              </div>
            </div>

            {isFullAdmin && (
              <div className="flex flex-wrap items-end gap-3 pt-1 text-xs">
                <label className="space-y-1 font-semibold text-slate-600 dark:text-slate-300">
                  <span>الحد اليومي (دقيقة)</span>
                  <input
                    type="number"
                    min={0}
                    max={100000}
                    value={providerSettings.livekitDailyLimit}
                    onChange={(e) =>
                      setProviderSettings((prev) => ({...prev, livekitDailyLimit: Number(e.target.value)}))
                    }
                    className="block w-36 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-1.5 font-mono"
                  />
                </label>
                <label className="space-y-1 font-semibold text-slate-600 dark:text-slate-300">
                  <span>الحد الشهري (دقيقة)</span>
                  <input
                    type="number"
                    min={0}
                    max={1000000}
                    value={providerSettings.livekitMonthlyLimit}
                    onChange={(e) =>
                      setProviderSettings((prev) => ({...prev, livekitMonthlyLimit: Number(e.target.value)}))
                    }
                    className="block w-36 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-1.5 font-mono"
                  />
                </label>
                <button
                  type="button"
                  disabled={savingSettings}
                  onClick={() => void handleSaveProviderSettings()}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 dark:bg-white text-white dark:text-slate-900 px-4 py-2 text-xs font-bold cursor-pointer disabled:opacity-50"
                >
                  <Save className="w-3.5 h-3.5" />
                  {savingSettings ? 'جاري الحفظ...' : 'حفظ الحدود'}
                </button>
              </div>
            )}
          </div>
        );
      })()}

      {canCreate && (
        <form
          onSubmit={(e) => void handleCreate(e)}
          className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-4"
        >
          <div className="font-bold text-sm text-slate-900 dark:text-white flex items-center gap-2">
            <Plus className="w-4 h-4 text-[#0B57D0]" />
            {isFullAdmin ? 'جدولة أو بدء حصة مباشرة جديدة' : 'طلب جدولة حصة مباشرة جديدة'}
          </div>
          {!isFullAdmin && (
            <div className="rounded-lg border border-amber-200 bg-amber-50 dark:border-amber-900/70 dark:bg-amber-950/30 px-3.5 py-2.5 text-xs font-semibold text-amber-900 dark:text-amber-200">
              ملاحظة: أي حصة مباشرة يطلبها المعلم تظل «بانتظار موافقة الإدارة» ولا تظهر للطلاب ولا يمكن بدؤها إلا بعد تأكيد الإدارة.
            </div>
          )}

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
              {isFullAdmin && <option value={0}>جميع الصفوف</option>}
              {availableGrades.map((g) => (
                <option key={g.id} value={g.id}>{g.name}</option>
              ))}
            </select>

            <select
              value={subject}
              onChange={(e) => setSubject(e.target.value)}
              className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm text-slate-900 dark:text-white"
            >
              {availableSubjects.length > 0 ? (
                availableSubjects.map((subj) => (
                  <option key={subj} value={subj}>{subj}</option>
                ))
              ) : (
                <option value="عام">عام</option>
              )}
              {isFullAdmin && <option value="مراجعة عامة">مراجعة عامة</option>}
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

            {isFullAdmin && (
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
            )}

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

            {!(isFullAdmin && startImmediately) && (
              <input
                type="datetime-local"
                required
                value={scheduledInput}
                onChange={(e) => setScheduledInput(e.target.value)}
                className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm text-slate-900 dark:text-white"
              />
            )}

            {isFullAdmin && (
              <select
                value={sessionProvider}
                onChange={(e) => setSessionProvider(e.target.value as LiveProviderPreference)}
                className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm text-slate-900 dark:text-white"
                title="مزود البث المباشر للحصة"
              >
                <option value="livekit">المزود: LiveKit Cloud</option>
                <option value="jitsi">المزود: Jitsi (احتياطي)</option>
              </select>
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

          <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-950/40 p-3 space-y-2">
            <div className="text-[11px] font-bold text-slate-600 dark:text-slate-300 flex items-center gap-1.5">
              <Paperclip className="w-3.5 h-3.5 text-[#0B57D0]" />
              إرفاق ملزمة أو امتحان بالحصة (اختياري):
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
              <select
                value={attachedResourceType}
                onChange={(e) => setAttachedResourceType(e.target.value as '' | 'library' | 'exam')}
                className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-1.5 text-xs"
              >
                <option value="">بدون مرفق</option>
                <option value="library">ملزمة / كتاب من المكتبة</option>
                <option value="exam">امتحان للتطبيق</option>
              </select>
              {attachedResourceType && (
                <>
                  <input
                    type="text"
                    maxLength={140}
                    value={attachedResourceTitle}
                    onChange={(e) => setAttachedResourceTitle(e.target.value)}
                    placeholder="عنوان المرفق (مثال: ملزمة الوحدة 2)"
                    className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-1.5 text-xs"
                  />
                  <input
                    type="text"
                    maxLength={1000}
                    value={attachedResourceUrl}
                    onChange={(e) => setAttachedResourceUrl(e.target.value)}
                    placeholder="الرابط (مثال: /exams/... أو رابط الملف)"
                    className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-1.5 text-xs"
                  />
                </>
              )}
            </div>
          </div>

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
              <select
                value={visibility}
                onChange={(e) => setVisibility(e.target.value === 'teacher_students' ? 'teacher_students' : 'public')}
                aria-label="الظهور للطلاب"
                className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-1.5 text-xs font-semibold text-slate-900 dark:text-white"
              >
                <option value="public">الظهور: عام لكل الطلاب</option>
                <option value="teacher_students">الظهور: طلابي المنضمون فقط</option>
              </select>
            </div>
          </div>

          {isFullAdmin && (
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
          )}

          <button
            type="submit"
            disabled={creating}
            className={`inline-flex items-center gap-1.5 rounded-lg px-5 py-2.5 text-xs font-bold text-white cursor-pointer disabled:opacity-60 ${
              isFullAdmin && startImmediately ? 'bg-red-600 hover:bg-red-700' : 'bg-[#0B57D0] hover:bg-[#0842A0]'
            }`}
          >
            {isFullAdmin && startImmediately ? <Radio className="w-4 h-4" /> : <Clock className="w-4 h-4" />}
            {creating
              ? 'جاري الحفظ...'
              : isFullAdmin
                ? startImmediately
                  ? 'إنشاء وبدء البث الآن'
                  : 'حفظ وجدولة الحصة'
                : 'إرسال طلب الحصة لموافقة الإدارة'}
          </button>
        </form>
      )}

      {/* Sessions Mobile Cards — End & Delete immediately visible */}
      <div className="md:hidden space-y-3">
        <div className="flex items-center justify-between px-1 font-bold text-sm text-slate-900 dark:text-white">
          <span>{isFullAdmin ? `الحصص المسجلة (${sessions.length})` : `طلبات وحصصي المباشرة (${sessions.length})`}</span>
          {pendingApprovalCount > 0 && (
            <span className="inline-flex items-center gap-1 rounded-full bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300 px-2.5 py-0.5 text-xs font-bold">
              <Clock className="w-3.5 h-3.5" />
              {pendingApprovalCount} بانتظار الموافقة
            </span>
          )}
        </div>
        {loading ? (
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 text-center text-xs text-slate-500">
            جاري التحميل...
          </div>
        ) : sessions.length === 0 ? (
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 text-center text-xs text-slate-500">
            لا توجد حصص مباشرة بعد.
          </div>
        ) : (
          sessions.map((s) => {
            const confirming = confirmDeleteId === s.id;
            const canManage = canEndOrDeleteOwn(s);
            return (
              <div
                key={s.id}
                className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-3 text-xs"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="font-bold text-sm text-slate-900 dark:text-white">{s.title}</div>
                    <div className="text-[11px] text-slate-500 mt-0.5">
                      {s.gradeId === 0 ? 'جميع الصفوف' : getGradeShort(s.gradeId)} · {s.subject} · {s.durationMinutes} د
                    </div>
                  </div>
                  <span
                    className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] font-bold ${
                      s.status === 'live'
                        ? 'bg-red-100 text-red-700 dark:bg-red-950/60 dark:text-red-300'
                        : s.status === 'ended'
                          ? 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300'
                          : 'bg-blue-50 text-[#0B57D0] dark:bg-blue-950/60 dark:text-blue-300'
                    }`}
                  >
                    {s.status === 'live' ? 'مباشر' : s.status === 'ended' ? 'منتهية' : 'مجدولة'}
                  </span>
                </div>
                <div className="text-[11px] text-slate-500 tabular-nums">
                  {formatArabicDate(s.scheduledAt)} · المضيف: {s.hostName || 'الإدارة'}
                </div>
                <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
                  {(!s.approvalStatus || s.approvalStatus === 'approved' || isFullAdmin) && (
                    <Link
                      to="/live"
                      className="rounded-lg border border-blue-200 dark:border-blue-900 px-2.5 py-1.5 font-semibold text-[#0B57D0] dark:text-blue-400"
                    >
                      دخول
                    </Link>
                  )}
                  {isFullAdmin && s.status === 'scheduled' && s.approvalStatus !== 'pending' && s.approvalStatus !== 'rejected' && (
                    <button
                      type="button"
                      onClick={() => void handleStatusChange(s, 'live')}
                      className="inline-flex items-center gap-1 rounded-lg border border-emerald-200 bg-emerald-50 px-2.5 py-1.5 font-bold text-emerald-700 dark:border-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300 cursor-pointer"
                    >
                      <Play className="w-3 h-3" />
                      بدء
                    </button>
                  )}
                  {canManage && s.status !== 'ended' && (
                    <button
                      type="button"
                      onClick={() => void handleStatusChange(s, 'ended')}
                      className="inline-flex items-center gap-1 rounded-lg border border-amber-300 bg-amber-50 px-2.5 py-1.5 font-bold text-amber-800 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-300 cursor-pointer"
                    >
                      <Square className="w-3 h-3" />
                      إنهاء
                    </button>
                  )}
                  {canManage && (confirming ? (
                    <span className="inline-flex items-center gap-1 mr-auto">
                      <button
                        type="button"
                        onClick={() => void handleDelete(s.id)}
                        className="rounded-lg bg-red-600 px-2.5 py-1.5 font-bold text-white cursor-pointer"
                      >
                        تأكيد الحذف
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteId(null)}
                        className="rounded-lg border border-slate-300 dark:border-slate-700 px-2 py-1.5 cursor-pointer"
                      >
                        إلغاء
                      </button>
                    </span>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setConfirmDeleteId(s.id)}
                      className="inline-flex items-center gap-1 rounded-lg border border-red-200 dark:border-red-900/60 px-2.5 py-1.5 font-semibold text-red-700 dark:text-red-400 cursor-pointer mr-auto"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      حذف
                    </button>
                  ))}
                </div>
              </div>
            );
          })
        )}
      </div>

      {/* Sessions Table (Desktop) */}
      <div className="hidden md:block rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
        <div className="p-4 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2 font-bold text-sm">
          <span>{isFullAdmin ? `الحصص المسجلة (${sessions.length})` : `طلبات وحصصي المباشرة (${sessions.length})`}</span>
          {pendingApprovalCount > 0 && (
            <span className="inline-flex items-center gap-1 rounded-full bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300 px-2.5 py-0.5 text-xs font-bold">
              <Clock className="w-3.5 h-3.5" />
              {pendingApprovalCount} بانتظار الموافقة
            </span>
          )}
        </div>
        <div className="overflow-x-auto">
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
                      <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-slate-500">
                        <span>{s.teacherName} · {s.durationMinutes} د</span>
                        {isFullAdmin && (
                          <span className="rounded bg-slate-100 dark:bg-slate-800 px-1.5 py-0.5 text-[10px] font-bold text-slate-600 dark:text-slate-300">
                            {getProviderBadgeText(s.activeProvider || s.provider || 'auto')}
                          </span>
                        )}
                      </div>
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
                      <div className="flex flex-col gap-1 items-start">
                        {s.approvalStatus === 'pending' ? (
                          <span className="inline-flex items-center gap-1 rounded-full bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300 px-2 py-0.5 font-bold">
                            <Clock className="w-3 h-3" />
                            بانتظار موافقة الإدارة
                          </span>
                        ) : s.approvalStatus === 'rejected' ? (
                          <span className="inline-flex items-center gap-1 rounded-full bg-red-100 text-red-700 dark:bg-red-950/60 dark:text-red-300 px-2 py-0.5 font-bold">
                            <XCircle className="w-3 h-3" />
                            مرفوضة
                          </span>
                        ) : s.status === 'live' ? (
                          <span className="inline-flex items-center gap-1 rounded-full bg-red-100 text-red-700 dark:bg-red-950/60 dark:text-red-300 px-2 py-0.5 font-bold">
                            <span className="h-1.5 w-1.5 rounded-full bg-red-500 animate-pulse" />
                            مباشر
                          </span>
                        ) : s.status === 'scheduled' ? (
                          <span className="rounded-full bg-emerald-50 text-emerald-700 dark:bg-emerald-950/50 dark:text-emerald-300 px-2 py-0.5 font-semibold">
                            معتمدة · مجدولة
                          </span>
                        ) : (
                          <span className="rounded-full bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300 px-2 py-0.5 font-semibold">
                            منتهية
                          </span>
                        )}
                        {s.visibility === 'teacher_students' && (
                          <span className="rounded bg-violet-50 dark:bg-violet-950/50 border border-violet-200 dark:border-violet-800 px-1.5 py-0.5 text-[10px] font-bold text-violet-700 dark:text-violet-300">
                            لطلابي فقط
                          </span>
                        )}
                      </div>
                    </td>
                    <td className="py-3 px-4 whitespace-nowrap">
                      <div className="inline-flex items-center gap-2">
                        {isFullAdmin && s.approvalStatus === 'pending' && (
                          <>
                            <button
                              type="button"
                              onClick={() => void handleApproveSession(s, true)}
                              className="inline-flex items-center gap-1 rounded-md bg-emerald-600 px-2.5 py-1 text-[11px] font-bold text-white hover:bg-emerald-700 cursor-pointer"
                            >
                              <CheckCircle2 className="w-3 h-3" />
                              موافقة وتأكيد
                            </button>
                            <button
                              type="button"
                              onClick={() => void handleApproveSession(s, false)}
                              className="inline-flex items-center gap-1 rounded-md border border-red-300 bg-red-50 dark:border-red-800 dark:bg-red-950/40 px-2 py-1 text-[11px] font-bold text-red-700 dark:text-red-300 hover:bg-red-100 cursor-pointer"
                            >
                              <XCircle className="w-3 h-3" />
                              رفض
                            </button>
                          </>
                        )}
                        {(!s.approvalStatus || s.approvalStatus === 'approved' || isFullAdmin) && (
                          <Link
                            to="/live"
                            className="font-semibold text-[#0B57D0] dark:text-blue-400 hover:underline"
                          >
                            دخول
                          </Link>
                        )}
                        {(!s.approvalStatus || s.approvalStatus === 'approved' || isFullAdmin) && (
                          <button
                            type="button"
                            onClick={() => void openRoster(s)}
                            className="inline-flex items-center gap-1 font-semibold text-slate-700 dark:text-slate-200 hover:underline cursor-pointer"
                          >
                            <Users className="w-3.5 h-3.5" />
                            الحضور
                          </button>
                        )}
                        {canEndOrDeleteOwn(s) && s.status === 'scheduled' && (!s.approvalStatus || s.approvalStatus === 'approved') && (
                          <button
                            type="button"
                            disabled={remindingId === s.id}
                            onClick={() => void handleSendReminder(s)}
                            className="inline-flex items-center gap-1 font-semibold text-amber-700 dark:text-amber-400 hover:underline cursor-pointer disabled:opacity-50"
                            title="إرسال تذكير فوري للطلاب"
                          >
                            <Bell className="w-3.5 h-3.5" />
                            تذكير
                          </button>
                        )}
                        {isFullAdmin && s.status === 'scheduled' && s.approvalStatus !== 'pending' && s.approvalStatus !== 'rejected' && (
                          <button
                            type="button"
                            onClick={() => void handleStatusChange(s, 'live')}
                            className="inline-flex items-center gap-1 font-bold text-emerald-700 dark:text-emerald-400 hover:underline cursor-pointer"
                          >
                            <Play className="w-3 h-3" />
                            بدء
                          </button>
                        )}
                        {canEndOrDeleteOwn(s) && s.status !== 'ended' && (
                          <button
                            type="button"
                            onClick={() => void handleStatusChange(s, 'ended')}
                            className="inline-flex items-center gap-1 font-bold text-amber-700 dark:text-amber-400 hover:underline cursor-pointer"
                          >
                            <Square className="w-3 h-3" />
                            إنهاء
                          </button>
                        )}
                        {canEndOrDeleteOwn(s) && (confirming ? (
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
                            className="inline-flex items-center gap-1 rounded border border-red-200 dark:border-red-900/60 px-2 py-0.5 text-[11px] font-semibold text-red-600 hover:bg-red-50 dark:hover:bg-red-950/30 cursor-pointer"
                            aria-label="حذف الحصة"
                            title="حذف الحصة"
                          >
                            <Trash2 className="w-3 h-3" />
                            حذف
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
            <div className="overflow-y-auto overflow-x-auto flex-1">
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
