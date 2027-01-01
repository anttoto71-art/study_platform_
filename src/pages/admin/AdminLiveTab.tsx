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
import {useApp} from '../../contexts/AppContext';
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
  type LiveSessionAudienceType,
  type LiveSessionInvitee,
  type StudentProfile,
  type UserRoleTag,
} from '../../types';
import {downloadCsv, formatArabicDate} from '../../utils/arabic';
import {triggerPushToAdmin, triggerPushToStudents} from '../../utils/browserNotifications';
import {
  getEffectiveAudienceType,
  getLiveSessionAudienceLabel,
  getLiveSessionInvitedSummary,
  getRoleShortLabel,
  MAX_CUSTOM_LIVE_INVITEES,
} from '../../utils/liveAudience';
import {
  deletePublicLiveScheduleItem,
  syncPublicLiveScheduleItem,
} from '../../utils/publicPreviews';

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
  const {isViewAsSandbox} = useApp();
  const blockSandboxWrite = () => {
    if (!isViewAsSandbox) return false;
    showToast('وضع المحاكاة (حساب جديد): لا يتم حفظ أي تغييرات عند الخروج.', 'info');
    return true;
  };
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
  const [audienceType, setAudienceType] = useState<LiveSessionAudienceType>(() => (isTeacher ? 'grade' : 'all'));
  const [selectedInvitees, setSelectedInvitees] = useState<LiveSessionInvitee[]>([]);
  const [mentionQuery, setMentionQuery] = useState('');
  const [mentionDropdownOpen, setMentionDropdownOpen] = useState(false);
  const [mentionHighlightIdx, setMentionHighlightIdx] = useState(0);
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
        label: `${name} (${getRoleShortLabel(a.role)})`,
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

  const mentionableUsers = useMemo(() => {
    if (!isFullAdmin) return [] as Array<{uid: string; name: string; role: UserRoleTag; detail: string; searchKey: string}>;
    const map = new Map<string, {uid: string; name: string; role: UserRoleTag; detail: string; searchKey: string}>();
    for (const a of adminMembers) {
      if (!a.uid || a.isActive === false || map.has(a.uid)) continue;
      const name = (a.displayName || a.email || 'مستخدم').trim().slice(0, 100);
      const roleLabel = getRoleShortLabel(a.role);
      const detail = a.email ? `${roleLabel} · ${a.email}` : roleLabel;
      map.set(a.uid, {
        uid: a.uid,
        name,
        role: a.role,
        detail,
        searchKey: `${name} ${roleLabel} ${a.email || ''}`.toLowerCase(),
      });
    }
    for (const s of students) {
      if (!s.uid || map.has(s.uid)) continue;
      const name = (s.displayName || 'طالب').trim().slice(0, 100);
      const gradeLabel = s.gradeId > 0 ? getGradeShort(s.gradeId) : 'طالب';
      const detail = s.email ? `${gradeLabel} · ${s.email}` : gradeLabel;
      map.set(s.uid, {
        uid: s.uid,
        name,
        role: 'student',
        detail,
        searchKey: `${name} طالب ${gradeLabel} ${s.email || ''}`.toLowerCase(),
      });
    }
    return Array.from(map.values());
  }, [isFullAdmin, adminMembers, students]);

  const filteredMentionOptions = useMemo(() => {
    const selectedSet = new Set(selectedInvitees.map((u) => u.uid));
    const cleaned = mentionQuery.replace(/^@+/, '').trim().toLowerCase();
    const candidates = mentionableUsers.filter((u) => {
      if (selectedSet.has(u.uid)) return false;
      if (!cleaned) return true;
      return u.searchKey.includes(cleaned);
    });
    return candidates.slice(0, 12);
  }, [mentionableUsers, mentionQuery, selectedInvitees]);

  const handleAddInvitee = useCallback(
    (entry: {uid: string; name: string; role: UserRoleTag}) => {
      setSelectedInvitees((prev) => {
        if (prev.some((u) => u.uid === entry.uid)) return prev;
        if (prev.length >= MAX_CUSTOM_LIVE_INVITEES) {
          showToast(`الحد الأقصى للمدعوين هو ${MAX_CUSTOM_LIVE_INVITEES} شخصًا.`, 'info');
          return prev;
        }
        return [...prev, {uid: entry.uid, name: entry.name.slice(0, 100), role: entry.role}];
      });
      setMentionQuery('');
      setMentionHighlightIdx(0);
    },
    [showToast],
  );

  const handleRemoveInvitee = useCallback((uid: string) => {
    setSelectedInvitees((prev) => prev.filter((u) => u.uid !== uid));
  }, []);

  const handleAudienceSelectChange = (rawVal: string) => {
    if (rawVal === 'all') {
      setAudienceType('all');
      setGradeId(0);
      return;
    }
    if (rawVal === 'teachers') {
      setAudienceType('teachers');
      setGradeId(0);
      return;
    }
    if (rawVal === 'libraries') {
      setAudienceType('libraries');
      setGradeId(0);
      return;
    }
    if (rawVal === 'custom') {
      setAudienceType('custom');
      setGradeId(0);
      return;
    }
    if (rawVal.startsWith('grade:')) {
      const gid = Number(rawVal.slice(6));
      if (Number.isFinite(gid) && gid > 0) {
        setAudienceType('grade');
        setGradeId(gid);
      }
      return;
    }
    const gid = Number(rawVal);
    if (Number.isFinite(gid) && gid > 0) {
      setAudienceType('grade');
      setGradeId(gid);
    } else {
      setAudienceType('all');
      setGradeId(0);
    }
  };

  const currentAudienceSelectValue = useMemo(() => {
    if (!isFullAdmin) return String(gradeId);
    if (audienceType === 'teachers') return 'teachers';
    if (audienceType === 'libraries') return 'libraries';
    if (audienceType === 'custom') return 'custom';
    if (audienceType === 'grade' && gradeId > 0) return `grade:${gradeId}`;
    return 'all';
  }, [isFullAdmin, audienceType, gradeId]);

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

  const resolveSpecialAudienceUids = useCallback(
    (session: Pick<LiveSession, 'audienceType' | 'gradeId' | 'invitedUids'>): string[] | null => {
      const eff = getEffectiveAudienceType(session);
      if (eff === 'teachers') {
        return adminMembers
          .filter((m) => m.role === 'teacher' && m.isActive !== false && m.uid && m.uid !== userUid)
          .map((m) => m.uid)
          .slice(0, MAX_CUSTOM_LIVE_INVITEES);
      }
      if (eff === 'libraries') {
        return adminMembers
          .filter((m) => m.role === 'librarian' && m.isActive !== false && m.uid && m.uid !== userUid)
          .map((m) => m.uid)
          .slice(0, MAX_CUSTOM_LIVE_INVITEES);
      }
      if (eff === 'custom') {
        return Array.from(new Set((session.invitedUids || []).filter((id) => Boolean(id) && id !== userUid))).slice(
          0,
          MAX_CUSTOM_LIVE_INVITEES,
        );
      }
      return null;
    },
    [adminMembers, userUid],
  );

  const sendDirectLiveNotifications = useCallback(
    async (
      targetUids: string[],
      notifTitle: string,
      notifBody: string,
      tagPrefix: string,
    ) => {
      const uniqueUids = Array.from(new Set(targetUids.filter((id) => Boolean(id) && id !== userUid))).slice(
        0,
        MAX_CUSTOM_LIVE_INVITEES,
      );
      await Promise.allSettled(
        uniqueUids.map((targetUid) =>
          setDoc(doc(collection(db, 'notifications')), {
            target: `user_${targetUid}`,
            targetUid,
            title: notifTitle,
            body: notifBody,
            type: 'live_session',
            link: '/live',
            createdBy: userUid,
            createdAt: serverTimestamp(),
          }),
        ),
      );
      for (const targetUid of uniqueUids.slice(0, 25)) {
        triggerPushToStudents({
          target: 'student',
          targetUid,
          title: notifTitle,
          body: notifBody,
          url: '/live',
          tag: `${tagPrefix}-${targetUid}-${Date.now()}`,
        });
      }
    },
    [userUid],
  );

  const broadcastLiveNotification = useCallback(
    async (
      session: Pick<
        LiveSession,
        'id' | 'title' | 'gradeId' | 'subject' | 'audienceType' | 'invitedUids' | 'visibility' | 'hostUid' | 'createdBy'
      >,
      isStartingNow: boolean,
    ) => {
      const notifTitle = isStartingNow
        ? `بث مباشر الآن: ${session.title}`.slice(0, 140)
        : `حصة مباشرة مجدولة: ${session.title}`.slice(0, 140);
      const notifBody = isStartingNow
        ? `بدأت الآن جلسة ${session.subject}. اضغط هنا للدخول مباشرة داخل المنصة!`
        : `تم جدولة جلسة ${session.subject}. يمكنك متابعة الموعد والانضمام من صفحة الحصص المباشرة.`.slice(0, 500);

      const specialUids = resolveSpecialAudienceUids(session);
      if (specialUids !== null) {
        if (specialUids.length > 0) {
          await sendDirectLiveNotifications(
            specialUids,
            notifTitle,
            notifBody,
            `live-${session.id}-${isStartingNow ? 'start' : 'sched'}`,
          );
        }
        return;
      }

      const target = session.gradeId === 0 ? 'all' : `grade_${session.gradeId}`;
      const isTeacherOnly = (session.visibility ?? visibility) === 'teacher_students';
      const targetTeacherUid = isTeacherOnly ? (session.hostUid || session.createdBy || selectedHostUid || userUid) : '';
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
    [userUid, visibility, selectedHostUid, resolveSpecialAudienceUids, sendDirectLiveNotifications],
  );

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canCreate || creating || blockSandboxWrite()) return;
    const cleanTitle = title.trim().slice(0, 140);
    const cleanSubject = (subject.trim() || 'عام').slice(0, 80);
    const cleanTeacher = (teacherName.trim() || (isTeacher ? adminDisplayName || 'المعلم' : 'إدارة المنصة')).slice(0, 100);
    const cleanDesc = description.trim().slice(0, 500);
    if (cleanTitle.length < 2) {
      showToast('أدخل عنوان الحصة المباشرة.', 'error');
      return;
    }

    const effectiveAudienceType: LiveSessionAudienceType = isFullAdmin
      ? audienceType
      : gradeId > 0
        ? 'grade'
        : 'all';
    const effectiveGradeId = effectiveAudienceType === 'grade' ? gradeId : 0;
    const isSpecialAudience =
      effectiveAudienceType === 'teachers' ||
      effectiveAudienceType === 'libraries' ||
      effectiveAudienceType === 'custom';
    const effectiveVisibility: ContentVisibility = isSpecialAudience ? 'public' : visibility;

    if (effectiveAudienceType === 'custom' && selectedInvitees.length === 0) {
      showToast('اختر شخصًا واحدًا على الأقل باستخدام علامة @ قبل الحفظ.', 'error');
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
      const roomName = generateRoomSlug(effectiveGradeId);
      const approvalStatus = isFullAdmin ? 'approved' : 'pending';
      const invitedUids =
        effectiveAudienceType === 'custom' ? selectedInvitees.map((u) => u.uid) : undefined;
      const invitedUsers =
        effectiveAudienceType === 'custom'
          ? selectedInvitees.map((u) => ({uid: u.uid, name: u.name.slice(0, 100), role: u.role}))
          : undefined;
      const payload: Record<string, unknown> = {
        title: cleanTitle,
        subject: cleanSubject,
        gradeId: effectiveGradeId,
        audienceType: effectiveAudienceType,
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
        visibility: effectiveVisibility,
        createdBy: userUid,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      };
      if (invitedUids && invitedUsers) {
        payload.invitedUids = invitedUids;
        payload.invitedUsers = invitedUsers;
      }
      if (cleanDesc) payload.description = cleanDesc;
      if (attachedResourceType && attachedResourceTitle.trim() && attachedResourceUrl.trim()) {
        payload.attachedResourceType = attachedResourceType;
        payload.attachedResourceTitle = attachedResourceTitle.trim().slice(0, 140);
        payload.attachedResourceUrl = attachedResourceUrl.trim().slice(0, 1000);
      }

      await setDoc(ref, payload);
      if (isFullAdmin) {
        void syncPublicLiveScheduleItem(ref.id, payload as Partial<LiveSession>);
      }
      if (isFullAdmin && notifyStudents) {
        await broadcastLiveNotification(
          {
            id: ref.id,
            title: cleanTitle,
            gradeId: effectiveGradeId,
            audienceType: effectiveAudienceType,
            invitedUids,
            visibility: effectiveVisibility,
            hostUid: chosenHost.uid,
            createdBy: userUid,
            subject: cleanSubject,
          },
          effectiveStartNow,
        ).catch(() => {});
      }
      if (!isFullAdmin) {
        void triggerPushToAdmin({
          title: `طلب حصة مباشرة جديد من ${cleanTeacher}`.slice(0, 120),
          body: `«${cleanTitle}» — ${cleanSubject} (${effectiveGradeId === 0 ? 'جميع الصفوف' : getGradeShort(effectiveGradeId)}) بانتظار موافقتك.`.slice(0, 200),
          url: '/admin?tab=live',
          tag: `live-approval-${ref.id}`,
        });
      }
      if (recordAudit) {
        const audienceDesc = getLiveSessionAudienceLabel({
          gradeId: effectiveGradeId,
          audienceType: effectiveAudienceType,
          invitedUids,
          invitedUsers,
        });
        void recordAudit(
          isFullAdmin ? 'create_live_session' : 'request_live_session',
          'liveSessions',
          ref.id,
          isFullAdmin
            ? `إنشاء اجتماع/حصة "${cleanTitle}" (${audienceDesc} — المضيف: ${chosenHost.name})`
            : `طلب جدولة حصة مباشرة "${cleanTitle}" بانتظار موافقة الإدارة`,
        );
      }
      setTitle('');
      setDescription('');
      setAttachedResourceType('');
      setAttachedResourceTitle('');
      setAttachedResourceUrl('');
      setStartImmediately(false);
      if (isFullAdmin) {
        setSelectedInvitees([]);
        setMentionQuery('');
        setMentionDropdownOpen(false);
      }
      showToast(
        isFullAdmin
          ? effectiveStartNow
            ? 'تم إنشاء الجلسة وبدء البث المباشر!'
            : 'تمت جدولة الجلسة المباشرة بنجاح'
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
      void syncPublicLiveScheduleItem(session.id, {
        ...session,
        approvalStatus: approve ? 'approved' : 'rejected',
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
    (session: LiveSession) =>
      isFullAdmin ||
      (isTeacher && (session.createdBy === userUid || (Boolean(session.hostUid) && session.hostUid === userUid))),
    [isFullAdmin, isTeacher, userUid],
  );

  const handleStatusChange = async (session: LiveSession, status: 'live' | 'ended') => {
    if (!canEndOrDeleteOwn(session) || blockSandboxWrite()) return;
    if (status === 'live' && !isFullAdmin && session.approvalStatus !== 'approved') return;
    try {
      await updateDoc(doc(db, 'liveSessions', session.id), {
        status,
        updatedAt: serverTimestamp(),
      });
      void syncPublicLiveScheduleItem(session.id, {
        ...session,
        status,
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
    if (!canEndOrDeleteOwn(session) || remindingId || blockSandboxWrite()) return;
    setRemindingId(session.id);
    try {
      const notifTitle = `تذكير: "${session.title}" تبدأ قريبًا`.slice(0, 140);
      const notifBody = `لا تفوّت جلسة ${session.subject} مع ${session.teacherName}. اضغط للدخول من صفحة الحصص المباشرة.`.slice(0, 500);
      const specialUids = resolveSpecialAudienceUids(session);
      if (specialUids !== null) {
        if (specialUids.length === 0) {
          showToast('لا يوجد مستلمون محددون لإرسال التذكير لهم.', 'info');
          return;
        }
        await sendDirectLiveNotifications(specialUids, notifTitle, notifBody, `live-rem-${session.id}`);
        const audLabel = getLiveSessionAudienceLabel(session);
        showToast(`تم إرسال التذكير إلى ${audLabel}.`, 'success');
        return;
      }

      const isTeacherOnly = session.visibility === 'teacher_students';
      const targetTeacherUid = session.hostUid || session.createdBy;
      const target = isTeacherOnly
        ? `teacher_${targetTeacherUid}`
        : session.gradeId === 0
          ? 'all'
          : `grade_${session.gradeId}`;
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
    if (!target || !canEndOrDeleteOwn(target) || blockSandboxWrite()) return;
    try {
      await deleteDoc(doc(db, 'liveSessions', id));
      void deletePublicLiveScheduleItem(id);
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
        <div className="flex flex-wrap items-center gap-2">
          {isFullAdmin && (
            <button
              type="button"
              onClick={async () => {
                try {
                  let count = 0;
                  for (const s of sessions) {
                    await syncPublicLiveScheduleItem(s.id, s);
                    count += 1;
                  }
                  showToast(`تمت مزامنة جدول الحصص العام للزوار (${count} حصة).`, 'success');
                } catch {
                  showToast('تعذر تحديث جدول الحصص العام.', 'error');
                }
              }}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3.5 py-2 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer whitespace-nowrap shrink-0"
            >
              تحديث عرض الزوار
            </button>
          )}
          <Link
            to="/live"
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3.5 py-2 text-xs font-semibold text-[#0B57D0] dark:text-blue-400 hover:bg-blue-50 dark:hover:bg-slate-800 whitespace-nowrap shrink-0"
          >
            <ExternalLink className="w-3.5 h-3.5" />
            فتح صفحة الحصص المباشرة
          </Link>
        </div>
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
              value={currentAudienceSelectValue}
              onChange={(e) => handleAudienceSelectChange(e.target.value)}
              aria-label="الفئة المستهدفة"
              className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm text-slate-900 dark:text-white"
            >
              {isFullAdmin ? (
                <>
                  <optgroup label="الصفوف الدراسية">
                    <option value="all">جميع الصفوف</option>
                    {availableGrades.map((g) => (
                      <option key={g.id} value={`grade:${g.id}`}>{g.name}</option>
                    ))}
                  </optgroup>
                  <optgroup label="فئات خاصة وأشخاص">
                    <option value="teachers">المعلمون</option>
                    <option value="libraries">المكتبات</option>
                    <option value="custom">أخرى (تحديد أشخاص بـ @)</option>
                  </optgroup>
                </>
              ) : (
                availableGrades.map((g) => (
                  <option key={g.id} value={String(g.id)}>{g.name}</option>
                ))
              )}
            </select>

            {isFullAdmin && audienceType === 'custom' && (
              <div className="sm:col-span-2 lg:col-span-3 rounded-xl border border-violet-200 dark:border-violet-800/80 bg-violet-50/40 dark:bg-violet-950/20 p-3 space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] font-bold text-violet-900 dark:text-violet-200">
                  <span>تحديد المدعوين بعلامة @ (أي شخص في المنصة مهما كان دوره)</span>
                  <span className="font-mono tabular-nums text-violet-700 dark:text-violet-300">
                    {selectedInvitees.length} / {MAX_CUSTOM_LIVE_INVITEES}
                  </span>
                </div>

                {selectedInvitees.length > 0 && (
                  <div className="flex flex-wrap gap-1.5">
                    {selectedInvitees.map((u) => (
                      <span
                        key={u.uid}
                        className="inline-flex items-center gap-1.5 rounded-full border border-violet-200 dark:border-violet-700 bg-white dark:bg-slate-900 px-2.5 py-1 text-xs font-semibold text-slate-800 dark:text-slate-100"
                      >
                        <span className="text-violet-600 dark:text-violet-400 font-bold">@</span>
                        <span>{u.name}</span>
                        <span className="text-[10px] text-slate-500 dark:text-slate-400">
                          ({getRoleShortLabel(u.role)})
                        </span>
                        <button
                          type="button"
                          onClick={() => handleRemoveInvitee(u.uid)}
                          className="text-slate-400 hover:text-red-600 cursor-pointer"
                          aria-label={`إزالة ${u.name}`}
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      </span>
                    ))}
                  </div>
                )}

                <div className="relative">
                  <input
                    type="text"
                    value={mentionQuery}
                    onFocus={() => setMentionDropdownOpen(true)}
                    onBlur={() => window.setTimeout(() => setMentionDropdownOpen(false), 150)}
                    onChange={(e) => {
                      setMentionQuery(e.target.value);
                      setMentionDropdownOpen(true);
                      setMentionHighlightIdx(0);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'ArrowDown') {
                        e.preventDefault();
                        setMentionDropdownOpen(true);
                        setMentionHighlightIdx((prev) =>
                          filteredMentionOptions.length > 0 ? (prev + 1) % filteredMentionOptions.length : 0,
                        );
                      } else if (e.key === 'ArrowUp') {
                        e.preventDefault();
                        setMentionHighlightIdx((prev) =>
                          filteredMentionOptions.length > 0
                            ? (prev - 1 + filteredMentionOptions.length) % filteredMentionOptions.length
                            : 0,
                        );
                      } else if (e.key === 'Enter') {
                        if (mentionDropdownOpen && filteredMentionOptions.length > 0) {
                          e.preventDefault();
                          const picked = filteredMentionOptions[mentionHighlightIdx] || filteredMentionOptions[0];
                          if (picked) handleAddInvitee(picked);
                        }
                      } else if (e.key === 'Escape') {
                        setMentionDropdownOpen(false);
                      } else if (e.key === 'Backspace' && !mentionQuery && selectedInvitees.length > 0) {
                        setSelectedInvitees((prev) => prev.slice(0, -1));
                      }
                    }}
                    placeholder="اكتب @ ثم اسم الشخص (طالب، معلم، مكتبة، مشرف، أو مدير)..."
                    className="w-full rounded-lg border border-violet-200 dark:border-violet-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-violet-500/40"
                  />

                  {mentionDropdownOpen && (
                    <div className="absolute right-0 left-0 top-full z-30 mt-1 max-h-60 overflow-y-auto rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 shadow-lg divide-y divide-slate-100 dark:divide-slate-800">
                      {filteredMentionOptions.length === 0 ? (
                        <div className="px-3 py-3 text-center text-xs text-slate-500">
                          لا توجد نتائج مطابقة.
                        </div>
                      ) : (
                        filteredMentionOptions.map((opt, idx) => (
                          <button
                            key={opt.uid}
                            type="button"
                            onMouseDown={(e) => {
                              e.preventDefault();
                              handleAddInvitee(opt);
                            }}
                            onMouseEnter={() => setMentionHighlightIdx(idx)}
                            className={`w-full flex items-center justify-between gap-2 px-3 py-2 text-right text-xs transition-colors cursor-pointer ${
                              idx === mentionHighlightIdx
                                ? 'bg-violet-50 dark:bg-violet-950/40 text-violet-900 dark:text-violet-100'
                                : 'hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-800 dark:text-slate-200'
                            }`}
                          >
                            <span className="font-bold truncate">
                              <span className="text-violet-600 dark:text-violet-400">@</span>
                              {opt.name}
                            </span>
                            <span className="shrink-0 rounded bg-slate-100 dark:bg-slate-800 px-2 py-0.5 text-[10px] font-semibold text-slate-600 dark:text-slate-300">
                              {opt.detail}
                            </span>
                          </button>
                        ))
                      )}
                    </div>
                  )}
                </div>
              </div>
            )}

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
              {!(isFullAdmin && (audienceType === 'teachers' || audienceType === 'libraries' || audienceType === 'custom')) && (
                <select
                  value={visibility}
                  onChange={(e) => setVisibility(e.target.value === 'teacher_students' ? 'teacher_students' : 'public')}
                  aria-label="الظهور للطلاب"
                  className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-1.5 text-xs font-semibold text-slate-900 dark:text-white"
                >
                  <option value="public">الظهور: عام لكل الطلاب</option>
                  <option value="teacher_students">الظهور: طلابي المنضمون فقط</option>
                </select>
              )}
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
                <span>
                  {audienceType === 'teachers'
                    ? 'إرسال إشعار وتنبيه للمعلمين'
                    : audienceType === 'libraries'
                      ? 'إرسال إشعار وتنبيه للمكتبات'
                      : audienceType === 'custom'
                        ? 'إرسال إشعار وتنبيه للأشخاص المدعوين'
                        : 'إرسال إشعار وتنبيه للطلاب المستهدفين'}
                </span>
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

      {(() => {
        const renderSessionStatusBadges = (s: LiveSession) => (
          <>
            {s.approvalStatus === 'pending' ? (
              <span className="inline-flex items-center gap-1 rounded-full bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300 px-2 py-0.5 font-bold">
                <Clock className="w-3 h-3 shrink-0" />
                بانتظار موافقة الإدارة
              </span>
            ) : s.approvalStatus === 'rejected' ? (
              <span className="inline-flex items-center gap-1 rounded-full bg-red-100 text-red-700 dark:bg-red-950/60 dark:text-red-300 px-2 py-0.5 font-bold">
                <XCircle className="w-3 h-3 shrink-0" />
                مرفوضة
              </span>
            ) : s.status === 'live' ? (
              <span className="inline-flex items-center gap-1 rounded-full bg-red-100 text-red-700 dark:bg-red-950/60 dark:text-red-300 px-2 py-0.5 font-bold">
                <span className="h-1.5 w-1.5 rounded-full bg-red-500 animate-pulse shrink-0" />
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
            {(() => {
              const eff = getEffectiveAudienceType(s);
              if (eff === 'teachers') {
                return (
                  <span className="rounded bg-indigo-50 dark:bg-indigo-950/50 border border-indigo-200 dark:border-indigo-800 px-1.5 py-0.5 text-[10px] font-bold text-indigo-700 dark:text-indigo-300">
                    للمعلمين
                  </span>
                );
              }
              if (eff === 'libraries') {
                return (
                  <span className="rounded bg-teal-50 dark:bg-teal-950/50 border border-teal-200 dark:border-teal-800 px-1.5 py-0.5 text-[10px] font-bold text-teal-700 dark:text-teal-300">
                    للمكتبات
                  </span>
                );
              }
              if (eff === 'custom') {
                return (
                  <span
                    className="rounded bg-violet-50 dark:bg-violet-950/50 border border-violet-200 dark:border-violet-800 px-1.5 py-0.5 text-[10px] font-bold text-violet-700 dark:text-violet-300"
                    title={getLiveSessionInvitedSummary(s, 10) || undefined}
                  >
                    {getLiveSessionAudienceLabel(s)}
                  </span>
                );
              }
              return null;
            })()}
            {s.visibility === 'teacher_students' && getEffectiveAudienceType(s) !== 'teachers' && getEffectiveAudienceType(s) !== 'libraries' && getEffectiveAudienceType(s) !== 'custom' && (
              <span className="rounded bg-violet-50 dark:bg-violet-950/50 border border-violet-200 dark:border-violet-800 px-1.5 py-0.5 text-[10px] font-bold text-violet-700 dark:text-violet-300">
                لطلابي فقط
              </span>
            )}
          </>
        );

        const renderSessionHostControl = (s: LiveSession) => {
          const editingHost = editingHostSessionId === s.id;
          if (editingHost && isFullAdmin) {
            return (
              <div className="flex items-center gap-1 flex-wrap">
                <select
                  defaultValue={s.hostUid || userUid}
                  onChange={(e) => void handleReassignHost(s, e.target.value)}
                  className="rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2 py-1 text-[11px] max-w-full"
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
            );
          }
          return (
            <div className="inline-flex items-center gap-1.5 flex-wrap">
              <span className="inline-flex items-center gap-1 font-semibold text-[#0B57D0] dark:text-blue-400">
                <ShieldCheck className="w-3.5 h-3.5 shrink-0" />
                {s.hostName || 'الإدارة'}
              </span>
              {isFullAdmin && s.status !== 'ended' && (
                <button
                  type="button"
                  onClick={() => setEditingHostSessionId(s.id)}
                  className="text-[11px] font-semibold text-slate-500 hover:text-[#0B57D0] hover:underline cursor-pointer"
                >
                  تغيير
                </button>
              )}
            </div>
          );
        };

        const renderSessionActions = (s: LiveSession, layout: 'mobile' | 'desktop') => {
          const isMobile = layout === 'mobile';
          const confirming = confirmDeleteId === s.id;
          const canManage = canEndOrDeleteOwn(s);
          const showApprovedTools = !s.approvalStatus || s.approvalStatus === 'approved' || isFullAdmin;

          return (
            <div className={isMobile ? 'flex flex-wrap items-center gap-2 pt-2 border-t border-slate-100 dark:border-slate-800' : 'inline-flex items-center gap-2'}>
              {isFullAdmin && s.approvalStatus === 'pending' && (
                <>
                  <button
                    type="button"
                    onClick={() => void handleApproveSession(s, true)}
                    className={`inline-flex items-center justify-center gap-1 bg-emerald-600 font-bold text-white hover:bg-emerald-700 cursor-pointer ${
                      isMobile ? 'rounded-lg px-3 py-2 min-h-[36px] text-xs flex-1 sm:flex-initial' : 'rounded-md px-2.5 py-1 text-[11px]'
                    }`}
                  >
                    <CheckCircle2 className={isMobile ? 'w-3.5 h-3.5 shrink-0' : 'w-3 h-3 shrink-0'} />
                    موافقة وتأكيد
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleApproveSession(s, false)}
                    className={`inline-flex items-center justify-center gap-1 border border-red-300 bg-red-50 dark:border-red-800 dark:bg-red-950/40 font-bold text-red-700 dark:text-red-300 hover:bg-red-100 cursor-pointer ${
                      isMobile ? 'rounded-lg px-3 py-2 min-h-[36px] text-xs flex-1 sm:flex-initial' : 'rounded-md px-2 py-1 text-[11px]'
                    }`}
                  >
                    <XCircle className={isMobile ? 'w-3.5 h-3.5 shrink-0' : 'w-3 h-3 shrink-0'} />
                    رفض
                  </button>
                </>
              )}
              {showApprovedTools && (
                <Link
                  to="/live"
                  className={
                    isMobile
                      ? 'inline-flex items-center justify-center rounded-lg border border-blue-200 dark:border-blue-900 px-3 py-1.5 min-h-[36px] font-semibold text-[#0B57D0] dark:text-blue-400'
                      : 'font-semibold text-[#0B57D0] dark:text-blue-400 hover:underline'
                  }
                >
                  دخول
                </Link>
              )}
              {showApprovedTools && (
                <button
                  type="button"
                  onClick={() => void openRoster(s)}
                  className={
                    isMobile
                      ? 'inline-flex items-center justify-center gap-1 rounded-lg border border-slate-200 dark:border-slate-700 px-3 py-1.5 min-h-[36px] font-semibold text-slate-700 dark:text-slate-200 cursor-pointer'
                      : 'inline-flex items-center gap-1 font-semibold text-slate-700 dark:text-slate-200 hover:underline cursor-pointer'
                  }
                >
                  <Users className="w-3.5 h-3.5 shrink-0" />
                  الحضور
                </button>
              )}
              {canManage && s.status === 'scheduled' && (!s.approvalStatus || s.approvalStatus === 'approved') && (
                <button
                  type="button"
                  disabled={remindingId === s.id}
                  onClick={() => void handleSendReminder(s)}
                  className={
                    isMobile
                      ? 'inline-flex items-center justify-center gap-1 rounded-lg border border-amber-200 dark:border-amber-800 px-3 py-1.5 min-h-[36px] font-semibold text-amber-700 dark:text-amber-300 cursor-pointer disabled:opacity-50'
                      : 'inline-flex items-center gap-1 font-semibold text-amber-700 dark:text-amber-400 hover:underline cursor-pointer disabled:opacity-50'
                  }
                  title="إرسال تذكير فوري للطلاب"
                >
                  <Bell className="w-3.5 h-3.5 shrink-0" />
                  تذكير
                </button>
              )}
              {isFullAdmin && s.status === 'scheduled' && s.approvalStatus !== 'pending' && s.approvalStatus !== 'rejected' && (
                <button
                  type="button"
                  onClick={() => void handleStatusChange(s, 'live')}
                  className={
                    isMobile
                      ? 'inline-flex items-center justify-center gap-1 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-1.5 min-h-[36px] font-bold text-emerald-700 dark:border-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300 cursor-pointer'
                      : 'inline-flex items-center gap-1 font-bold text-emerald-700 dark:text-emerald-400 hover:underline cursor-pointer'
                  }
                >
                  <Play className="w-3 h-3 shrink-0" />
                  بدء
                </button>
              )}
              {canManage && s.status !== 'ended' && (
                <button
                  type="button"
                  onClick={() => void handleStatusChange(s, 'ended')}
                  className={
                    isMobile
                      ? 'inline-flex items-center justify-center gap-1 rounded-lg border border-amber-300 bg-amber-50 px-3 py-1.5 min-h-[36px] font-bold text-amber-800 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-300 cursor-pointer'
                      : 'inline-flex items-center gap-1 font-bold text-amber-700 dark:text-amber-400 hover:underline cursor-pointer'
                  }
                >
                  <Square className="w-3 h-3 shrink-0" />
                  إنهاء
                </button>
              )}
              {canManage && (confirming ? (
                <span className={`inline-flex items-center gap-1 ${isMobile ? 'mr-auto' : ''}`}>
                  <button
                    type="button"
                    onClick={() => void handleDelete(s.id)}
                    className={
                      isMobile
                        ? 'rounded-lg bg-red-600 px-3 py-1.5 min-h-[36px] font-bold text-white cursor-pointer'
                        : 'rounded bg-red-600 px-2 py-0.5 text-[11px] font-semibold text-white cursor-pointer'
                    }
                  >
                    {isMobile ? 'تأكيد الحذف' : 'تأكيد'}
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmDeleteId(null)}
                    className={
                      isMobile
                        ? 'rounded-lg border border-slate-300 dark:border-slate-700 px-2.5 py-1.5 min-h-[36px] cursor-pointer'
                        : 'rounded border border-slate-300 dark:border-slate-700 px-1.5 py-0.5 text-[11px] cursor-pointer'
                    }
                  >
                    إلغاء
                  </button>
                </span>
              ) : (
                <button
                  type="button"
                  onClick={() => setConfirmDeleteId(s.id)}
                  className={
                    isMobile
                      ? 'inline-flex items-center justify-center gap-1 rounded-lg border border-red-200 dark:border-red-900/60 px-3 py-1.5 min-h-[36px] font-semibold text-red-700 dark:text-red-400 cursor-pointer mr-auto'
                      : 'inline-flex items-center gap-1 rounded border border-red-200 dark:border-red-900/60 px-2 py-0.5 text-[11px] font-semibold text-red-600 hover:bg-red-50 dark:hover:bg-red-950/30 cursor-pointer'
                  }
                  aria-label="حذف الحصة"
                  title="حذف الحصة"
                >
                  <Trash2 className={isMobile ? 'w-3.5 h-3.5 shrink-0' : 'w-3 h-3 shrink-0'} />
                  حذف
                </button>
              ))}
            </div>
          );
        };

        return (
          <>
            {/* Sessions Mobile Cards — Full parity with desktop table via shared helpers */}
            <div className="md:hidden space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2 px-1 font-bold text-sm text-slate-900 dark:text-white">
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
                sessions.map((s) => (
                  <div
                    key={s.id}
                    className={`rounded-xl border bg-white dark:bg-slate-900 p-4 space-y-3 text-xs ${
                      s.approvalStatus === 'pending' && isFullAdmin
                        ? 'border-amber-300 dark:border-amber-700/80 ring-1 ring-amber-200/70 dark:ring-amber-900/50'
                        : 'border-slate-200 dark:border-slate-800'
                    }`}
                  >
                    <div className="space-y-1.5">
                      <div className="font-bold text-sm text-slate-900 dark:text-white leading-snug">{s.title}</div>
                      <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                        {renderSessionStatusBadges(s)}
                        {isFullAdmin && (
                          <span className="rounded bg-slate-100 dark:bg-slate-800 px-1.5 py-0.5 text-[10px] font-bold text-slate-600 dark:text-slate-300">
                            {getProviderBadgeText(s.activeProvider || s.provider || 'auto')}
                          </span>
                        )}
                      </div>
                      <div className="text-[11px] text-slate-500">
                        {s.teacherName} · {getLiveSessionAudienceLabel(s)} · {s.subject} · {s.durationMinutes} د
                      </div>
                      {getEffectiveAudienceType(s) === 'custom' && getLiveSessionInvitedSummary(s, 4) && (
                        <div className="text-[10px] font-semibold text-violet-700 dark:text-violet-300 truncate">
                          {getLiveSessionInvitedSummary(s, 4)}
                        </div>
                      )}
                    </div>
                    <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500">
                      <span className="tabular-nums">{formatArabicDate(s.scheduledAt)}</span>
                      <div className="inline-flex items-center gap-1.5 flex-wrap">
                        <span>المضيف:</span>
                        {renderSessionHostControl(s)}
                      </div>
                    </div>
                    {renderSessionActions(s, 'mobile')}
                  </div>
                ))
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
                      sessions.map((s) => (
                        <tr
                          key={s.id}
                          className={s.approvalStatus === 'pending' && isFullAdmin ? 'bg-amber-50/40 dark:bg-amber-950/15' : undefined}
                        >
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
                            {renderSessionHostControl(s)}
                          </td>
                          <td className="py-3 px-4 whitespace-nowrap">
                            <div>{getLiveSessionAudienceLabel(s)}</div>
                            {getEffectiveAudienceType(s) === 'custom' && getLiveSessionInvitedSummary(s, 2) ? (
                              <div className="text-[10px] text-violet-700 dark:text-violet-300 max-w-[180px] truncate" title={getLiveSessionInvitedSummary(s, 10)}>
                                {getLiveSessionInvitedSummary(s, 2)}
                              </div>
                            ) : (
                              <div className="text-slate-500">{s.subject}</div>
                            )}
                          </td>
                          <td className="py-3 px-4 whitespace-nowrap text-slate-500 tabular-nums">
                            {formatArabicDate(s.scheduledAt)}
                          </td>
                          <td className="py-3 px-4 whitespace-nowrap">
                            <div className="flex flex-col gap-1 items-start">
                              {renderSessionStatusBadges(s)}
                            </div>
                          </td>
                          <td className="py-3 px-4 whitespace-nowrap">
                            {renderSessionActions(s, 'desktop')}
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </>
        );
      })()}

      {/* Attendance Modal */}
      {rosterSession && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div className="w-full max-w-2xl rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-2xl overflow-hidden max-h-[88dvh] overscroll-contain flex flex-col">
            <div className="p-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-2">
              <div className="min-w-0">
                <div className="font-bold text-sm text-slate-900 dark:text-white truncate">
                  كشف حضور: {rosterSession.title} ({rosterRows.length})
                </div>
                <div className="text-[11px] text-slate-500">
                  {getLiveSessionAudienceLabel(rosterSession)} · {formatArabicDate(rosterSession.scheduledAt)}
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
