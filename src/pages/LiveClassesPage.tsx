import React, {useCallback, useEffect, useMemo, useState} from 'react';
import {Link} from 'react-router-dom';
import {
  CalendarClock,
  CheckCircle2,
  Clock,
  Download,
  ExternalLink,
  Hand,
  Lock,
  MessageSquare,
  Mic,
  MicOff,
  Monitor,
  MonitorOff,
  Paperclip,
  Play,
  Radio,
  Send,
  ShieldCheck,
  Square,
  Trash2,
  Unlock,
  UserCheck,
  UserMinus,
  Users,
  Video,
  VideoOff,
} from 'lucide-react';
import {
  addDoc,
  collection,
  deleteDoc,
  doc,
  getDoc,
  limit,
  onSnapshot,
  orderBy,
  query,
  runTransaction,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
} from 'firebase/firestore';
import {authedFetch, db} from '../lib/firebase';
import {useApp} from '../contexts/AppContext';
import {canStudentViewItem, useStudentEnrollments} from '../hooks/useStudentEnrollments';
import {
  getGradeName,
  getGradeShort,
  GRADES,
  type LiveActiveProvider,
  type LiveAttendance,
  type LiveChatMessage,
  type LiveKick,
  type LiveRaisedHand,
  type LiveSession,
  type TimestampLike,
} from '../types';
import {downloadCsv, formatArabicDate, formatCountdown} from '../utils/arabic';
import {useSEO} from '../utils/seo';
import {JitsiMeetRoom} from '../components/JitsiMeetRoom';
import {LiveKitRoomView} from '../components/LiveKitRoomView';

interface ActiveLiveConnection {
  sessionId: string;
  provider: LiveActiveProvider;
  roomName: string;
  url?: string;
  token?: string;
  isHost: boolean;
}

function getUtcPeriodKeys(): {dayKey: string; monthKey: string} {
  const now = new Date();
  const y = now.getUTCFullYear();
  const m = String(now.getUTCMonth() + 1).padStart(2, '0');
  const d = String(now.getUTCDate()).padStart(2, '0');
  return {dayKey: `day_${y}-${m}-${d}`, monthKey: `month_${y}-${m}`};
}

function getProviderLabel(p?: string): string {
  if (p === 'livekit') return 'LiveKit Cloud';
  if (p === 'jitsi') return 'Jitsi (احتياطي)';
  return 'LiveKit Cloud';
}

function tsToMs(ts?: TimestampLike | null): number {
  if (!ts) return 0;
  if (typeof ts.toMillis === 'function') return ts.toMillis();
  if (typeof ts.seconds === 'number') return ts.seconds * 1000;
  return 0;
}

export const LiveClassesPage: React.FC = () => {
  const {user, authReady, profileReady, profile, isAdmin, isFullAdmin, isTeacher, isStaff, adminDisplayName, adminMember, loginWithGoogle, showToast} = useApp();
  const canManageLiveNav = isAdmin || (isTeacher && adminMember?.canLive !== false);

  const [sessions, setSessions] = useState<LiveSession[]>([]);
  const [loading, setLoading] = useState(true);
  const [gradeFilter, setGradeFilter] = useState<number | 'all'>('all');
  const [activeSessionId, setActiveSessionId] = useState<string | null>(null);
  const [activeConnection, setActiveConnection] = useState<ActiveLiveConnection | null>(null);
  const [attendanceList, setAttendanceList] = useState<LiveAttendance[]>([]);
  const [kickedList, setKickedList] = useState<LiveKick[]>([]);
  const [raisedHands, setRaisedHands] = useState<LiveRaisedHand[]>([]);
  const [chatMessages, setChatMessages] = useState<LiveChatMessage[]>([]);
  const [chatInput, setChatInput] = useState('');
  const [sendingChat, setSendingChat] = useState(false);
  const [togglingHand, setTogglingHand] = useState(false);
  const [isKickedFromActive, setIsKickedFromActive] = useState(false);
  const chatScrollRef = React.useRef<HTMLDivElement | null>(null);
  const [joiningId, setJoiningId] = useState<string | null>(null);
  const [updatingStatusId, setUpdatingStatusId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [updatingPermKey, setUpdatingPermKey] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());

  useSEO({
    title: 'الحصص المباشرة',
    description: 'انضم للحصص والبث المباشر بالصوت والفيديو ومشاركة الشاشة مباشرة داخل منصة المذاكرة.',
    path: '/live',
  });

  const userUid = user?.uid ?? null;
  const studentGradeId = !isStaff && profile ? profile.gradeId : null;
  const {approvedTeacherUids} = useStudentEnrollments();

  const activeSession = useMemo(
    () => (activeSessionId ? sessions.find((s) => s.id === activeSessionId) ?? null : null),
    [sessions, activeSessionId],
  );

  const isHostForSession = useCallback(
    (s: LiveSession) => isFullAdmin || Boolean(userUid && s.hostUid && s.hostUid === userUid),
    [isFullAdmin, userUid],
  );

  const canManageActive = useMemo(
    () => Boolean(activeSession && (isAdmin || (userUid && activeSession.hostUid === userUid))),
    [activeSession, isAdmin, userUid],
  );

  const canControlActive = useMemo(
    () => Boolean(activeSession && isHostForSession(activeSession)),
    [activeSession, isHostForSession],
  );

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
    if (isAdmin) {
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
    }

    const approvedMap = new Map<string, LiveSession>();
    const hostedMap = new Map<string, LiveSession>();
    const createdMap = new Map<string, LiveSession>();
    let doneCount = 0;
    const markDone = () => {
      doneCount += 1;
      if (doneCount >= 1) setLoading(false);
    };
    const emit = () => {
      const merged = new Map<string, LiveSession>();
      approvedMap.forEach((v, k) => merged.set(k, v));
      hostedMap.forEach((v, k) => merged.set(k, v));
      createdMap.forEach((v, k) => merged.set(k, v));
      const list = Array.from(merged.values()).sort((a, b) => tsToMs(b.scheduledAt) - tsToMs(a.scheduledAt));
      setSessions(list);
      markDone();
    };

    const unsubs = [
      onSnapshot(
        query(collection(db, 'liveSessions'), where('approvalStatus', '==', 'approved'), limit(80)),
        (snap) => {
          approvedMap.clear();
          snap.docs.forEach((d) => approvedMap.set(d.id, {id: d.id, ...(d.data() as Omit<LiveSession, 'id'>)}));
          emit();
        },
        (err) => {
          console.error('LiveClassesPage approved sessions error:', err);
          markDone();
        },
      ),
      onSnapshot(
        query(collection(db, 'liveSessions'), where('hostUid', '==', userUid), limit(40)),
        (snap) => {
          hostedMap.clear();
          snap.docs.forEach((d) => hostedMap.set(d.id, {id: d.id, ...(d.data() as Omit<LiveSession, 'id'>)}));
          emit();
        },
        () => {},
      ),
      onSnapshot(
        query(collection(db, 'liveSessions'), where('createdBy', '==', userUid), limit(40)),
        (snap) => {
          createdMap.clear();
          snap.docs.forEach((d) => createdMap.set(d.id, {id: d.id, ...(d.data() as Omit<LiveSession, 'id'>)}));
          emit();
        },
        () => {},
      ),
    ];
    return () => {
      for (const unsub of unsubs) unsub();
    };
  }, [authReady, userUid, isAdmin]);

  // Listen to live attendance & kicked rosters for admins and assigned hosts
  useEffect(() => {
    if (!authReady || !userUid || !activeSessionId || !canManageActive) {
      setAttendanceList([]);
      setKickedList([]);
      return;
    }
    const unsubAtt = onSnapshot(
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
    const unsubKick = onSnapshot(
      query(collection(db, 'liveSessions', activeSessionId, 'kicked'), limit(200)),
      (snap) => {
        setKickedList(snap.docs.map((d) => d.data() as LiveKick));
      },
      (err) => {
        console.error('LiveClassesPage kicked error:', err);
      },
    );
    return () => {
      unsubAtt();
      unsubKick();
    };
  }, [authReady, userUid, activeSessionId, canManageActive]);

  // Listen to raised hands queue for anyone inside an active session
  useEffect(() => {
    if (!authReady || !userUid || !activeSessionId) {
      setRaisedHands([]);
      return;
    }
    return onSnapshot(
      query(collection(db, 'liveSessions', activeSessionId, 'raisedHands'), limit(100)),
      (snap) => {
        const list = snap.docs
          .map((d) => d.data() as LiveRaisedHand)
          .sort((a, b) => tsToMs(a.raisedAt) - tsToMs(b.raisedAt));
        setRaisedHands(list);
      },
      (err) => {
        console.warn('raisedHands listener error:', err);
        setRaisedHands([]);
      },
    );
  }, [authReady, userUid, activeSessionId]);

  // Listen to shared meeting chat messages for everyone inside an active session
  useEffect(() => {
    if (!authReady || !userUid || !activeSessionId) {
      setChatMessages([]);
      return;
    }
    return onSnapshot(
      query(
        collection(db, 'liveSessions', activeSessionId, 'messages'),
        orderBy('createdAt', 'desc'),
        limit(100),
      ),
      (snap) => {
        const list = snap.docs
          .map((d) => ({id: d.id, ...(d.data() as Omit<LiveChatMessage, 'id'>)}))
          .reverse();
        setChatMessages(list);
      },
      (err) => {
        console.warn('live chat listener error:', err);
        setChatMessages([]);
      },
    );
  }, [authReady, userUid, activeSessionId]);

  useEffect(() => {
    const el = chatScrollRef.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
  }, [chatMessages.length]);

  // Real-time kick enforcement for regular participants (non-host, non-admin)
  useEffect(() => {
    if (!authReady || !userUid || !activeSessionId || canManageActive) {
      setIsKickedFromActive(false);
      return;
    }
    return onSnapshot(
      doc(db, 'liveSessions', activeSessionId, 'kicked', userUid),
      (snap) => {
        if (snap.exists()) {
          setIsKickedFromActive(true);
          setActiveSessionId(null);
          setActiveConnection(null);
          showToast('تم إخراجك من هذه الحصة بواسطة مضيف الحصة.', 'error');
        } else {
          setIsKickedFromActive(false);
        }
      },
      () => {
        setIsKickedFromActive(false);
      },
    );
  }, [authReady, userUid, activeSessionId, canManageActive, showToast]);

  const recordProviderUsageTick = useCallback(
    async (addSession: boolean) => {
      if (!user?.emailVerified) return;
      const {dayKey, monthKey} = getUtcPeriodKeys();
      const bump = async (periodId: string, kind: 'day' | 'month') => {
        const ref = doc(db, 'liveProviderUsage', periodId);
        await runTransaction(db, async (tx) => {
          const snap = await tx.get(ref);
          if (!snap.exists()) {
            tx.set(ref, {
              periodId,
              kind,
              livekitMinutes: 1,
              livekitSessions: addSession ? 1 : 0,
              updatedAt: serverTimestamp(),
            });
          } else {
            const d = snap.data() as Record<string, number>;
            tx.set(ref, {
              periodId,
              kind,
              livekitMinutes: (Number(d.livekitMinutes) || 0) + 1,
              livekitSessions: (Number(d.livekitSessions) || 0) + (addSession ? 1 : 0),
              updatedAt: serverTimestamp(),
            });
          }
        });
      };
      await Promise.all([bump(dayKey, 'day'), bump(monthKey, 'month')]).catch(() => {});
    },
    [user?.emailVerified],
  );

  // Track participant-minutes every 60 seconds while inside a LiveKit Cloud session
  useEffect(() => {
    if (!activeConnection || activeConnection.provider !== 'livekit' || !activeSession || activeSession.status === 'ended') {
      return;
    }
    const intervalId = window.setInterval(() => {
      void recordProviderUsageTick(false);
    }, 60_000);
    return () => window.clearInterval(intervalId);
  }, [activeConnection, activeSession, recordProviderUsageTick]);

  const visibleSessions = useMemo(() => {
    return sessions.filter((s) => {
      const isPendingOrRejected = s.approvalStatus === 'pending' || s.approvalStatus === 'rejected';
      const isOwn = Boolean(userUid && (s.createdBy === userUid || s.hostUid === userUid));
      if (isPendingOrRejected && !isAdmin && !isOwn) return false;
      if (isAdmin || isTeacher) {
        return gradeFilter === 'all' ? true : s.gradeId === gradeFilter;
      }
      // Assigned host always sees their hosted session even if another grade
      if (userUid && s.hostUid === userUid) return true;
      if (
        !canStudentViewItem(
          {visibility: s.visibility, teacherUid: s.hostUid, createdBy: s.createdBy},
          approvedTeacherUids,
          isStaff,
        )
      ) {
        return false;
      }
      return s.gradeId === 0 || (studentGradeId !== null && s.gradeId === studentGradeId);
    });
  }, [sessions, isAdmin, isTeacher, isStaff, gradeFilter, studentGradeId, userUid, approvedTeacherUids]);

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

  const recordAttendance = useCallback(
    async (session: LiveSession) => {
      if (!user || isAdmin || !user.emailVerified) return true;
      // Check if kicked before allowing entry
      const kickSnap = await getDoc(doc(db, 'liveSessions', session.id, 'kicked', user.uid)).catch(() => null);
      if (kickSnap && kickSnap.exists()) {
        showToast('لا يمكنك دخول هذه الحصة لأن المضيف قام بإخراجك منها.', 'error');
        return false;
      }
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
        return true;
      } catch (err) {
        console.warn('Attendance record error:', err);
        return true;
      }
    },
    [user, isAdmin, profile, showToast],
  );

  const handleLeaveRoom = useCallback(() => {
    setActiveConnection(null);
    setActiveSessionId(null);
  }, []);

  const handleJoinSession = useCallback(
    async (session: LiveSession) => {
      if (!user) return;
      const isHostOrAdmin = isAdmin || session.hostUid === user.uid;
      if (!isHostOrAdmin && session.isLocked) {
        showToast('الغرفة مقفولة حاليًا من قِبل مضيف الحصة.', 'error');
        return;
      }

      // Ended sessions open attendance panel only (no live video call)
      if (session.status === 'ended') {
        setActiveConnection(null);
        setActiveSessionId(session.id);
        window.scrollTo({top: 0, behavior: 'smooth'});
        return;
      }

      setJoiningId(session.id);
      try {
        if (!isAdmin && session.hostUid !== user.uid) {
          const allowed = await recordAttendance(session);
          if (!allowed) return;
        }

        const joinName = (
          isStaff
            ? adminDisplayName || user.displayName || (isTeacher ? 'المعلم' : 'إدارة المنصة')
            : profile?.displayName || user.displayName || 'طالب'
        )
          .trim()
          .slice(0, 80);

        const resp = await authedFetch('/api/live/token', {
          method: 'POST',
          headers: {'Content-Type': 'application/json'},
          body: JSON.stringify({sessionId: session.id, displayName: joinName}),
        });
        const data = (await resp.json().catch(() => null)) as {
          ok?: boolean;
          error?: string;
          provider?: LiveActiveProvider;
          url?: string;
          token?: string;
          roomName?: string;
          isHost?: boolean;
          failovered?: boolean;
          failoverReason?: string;
        } | null;

        if (!resp.ok || !data?.ok || !data.provider) {
          showToast(data?.error || 'تعذر تجهيز غرفة البث المباشر.', 'error');
          return;
        }

        const chosenProvider: LiveActiveProvider = data.provider;
        setActiveConnection({
          sessionId: session.id,
          provider: chosenProvider,
          roomName: data.roomName || session.roomName,
          url: data.url,
          token: data.token,
          isHost: Boolean(data.isHost ?? isHostOrAdmin),
        });
        setActiveSessionId(session.id);

        // Persist the active room provider when host/admin joins so every student enters the same room
        if ((isFullAdmin || session.hostUid === user.uid) && session.activeProvider !== chosenProvider) {
          void updateDoc(doc(db, 'liveSessions', session.id), {
            activeProvider: chosenProvider,
            updatedAt: serverTimestamp(),
          }).catch(() => {});
        }

        if (chosenProvider === 'livekit') {
          void recordProviderUsageTick(true);
        }

        window.scrollTo({top: 0, behavior: 'smooth'});
      } catch {
        showToast('تعذر الاتصال بالخادم لتجهيز الحصة المباشرة.', 'error');
      } finally {
        setJoiningId(null);
      }
    },
    [user, isAdmin, isFullAdmin, isStaff, isTeacher, adminDisplayName, profile, recordAttendance, recordProviderUsageTick, showToast],
  );

  const canDeleteSession = useCallback(
    (s: LiveSession) =>
      isFullAdmin ||
      Boolean(isTeacher && userUid && s.createdBy === userUid && adminMember?.canDeleteOwn !== false),
    [isFullAdmin, isTeacher, userUid, adminMember?.canDeleteOwn],
  );

  const handleToggleSessionStatus = useCallback(
    async (session: LiveSession, status: 'live' | 'ended') => {
      if (!isHostForSession(session) || updatingStatusId) return;
      setUpdatingStatusId(session.id);
      try {
        await updateDoc(doc(db, 'liveSessions', session.id), {
          status,
          updatedAt: serverTimestamp(),
        });
        if (status === 'ended' && activeSessionId === session.id) {
          setActiveConnection(null);
        }
        showToast(status === 'live' ? 'تم بدء البث المباشر للحصة!' : 'تم إنهاء الحصة', 'success');
      } catch (err) {
        const msg = err instanceof Error ? err.message : '';
        showToast(
          msg.includes('permission') ? 'تعذر إنهاء الحصة — يمكنك حذفها مباشرة من زر الحذف.' : 'تعذر تحديث حالة الحصة.',
          'error',
        );
      } finally {
        setUpdatingStatusId(null);
      }
    },
    [isHostForSession, updatingStatusId, activeSessionId, showToast],
  );

  const handleDeleteSession = useCallback(
    async (session: LiveSession) => {
      if (!canDeleteSession(session) || deletingId) return;
      setDeletingId(session.id);
      try {
        await deleteDoc(doc(db, 'liveSessions', session.id));
        setConfirmDeleteId(null);
        if (activeSessionId === session.id) {
          setActiveConnection(null);
          setActiveSessionId(null);
        }
        showToast('تم حذف الحصة المباشرة نهائيًا', 'success');
      } catch {
        showToast('تعذر حذف الحصة. تأكد من صلاحيات الحساب.', 'error');
      } finally {
        setDeletingId(null);
      }
    },
    [canDeleteSession, deletingId, activeSessionId, showToast],
  );

  const handleTogglePermission = useCallback(
    async (
      key: 'allowStudentMic' | 'allowStudentCamera' | 'allowStudentScreenShare' | 'isLocked',
      nextValue: boolean,
    ) => {
      if (!activeSession || !canControlActive || updatingPermKey) return;
      setUpdatingPermKey(key);
      try {
        await updateDoc(doc(db, 'liveSessions', activeSession.id), {
          [key]: nextValue,
          updatedAt: serverTimestamp(),
        });
        const msgs: Record<typeof key, string> = {
          allowStudentMic: nextValue ? 'تم السماح للطلاب بفتح المايك' : 'تم كتم مايك الطلاب',
          allowStudentCamera: nextValue ? 'تم السماح للطلاب بفتح الكاميرا' : 'تم إغلاق كاميرا الطلاب',
          allowStudentScreenShare: nextValue ? 'تم السماح للطلاب بمشاركة الشاشة' : 'مشاركة الشاشة للمضيف فقط الآن',
          isLocked: nextValue ? 'تم قفل الغرفة ومنع دخول جدد' : 'تم فتح الغرفة للدخول',
        };
        showToast(msgs[key], 'info');
      } catch {
        showToast('تعذر تحديث صلاحيات الحصة.', 'error');
      } finally {
        setUpdatingPermKey(null);
      }
    },
    [activeSession, canControlActive, updatingPermKey, showToast],
  );

  const handleKickStudent = useCallback(
    async (att: LiveAttendance) => {
      if (!activeSession || !user || !canControlActive || att.uid === user.uid) return;
      try {
        await setDoc(doc(db, 'liveSessions', activeSession.id, 'kicked', att.uid), {
          uid: att.uid,
          studentName: att.studentName.slice(0, 100),
          kickedBy: user.uid,
          createdAt: serverTimestamp(),
        });
        void authedFetch('/api/live/kick', {
          method: 'POST',
          headers: {'Content-Type': 'application/json'},
          body: JSON.stringify({sessionId: activeSession.id, targetUid: att.uid}),
        }).catch(() => {});
        showToast(`تم إخراج ${att.studentName} من الحصة`, 'info');
      } catch {
        showToast('تعذر إخراج الطالب.', 'error');
      }
    },
    [activeSession, user, canControlActive, showToast],
  );

  const handleRestoreStudent = useCallback(
    async (k: LiveKick) => {
      if (!activeSession || !canControlActive) return;
      try {
        await deleteDoc(doc(db, 'liveSessions', activeSession.id, 'kicked', k.uid));
        showToast(`تم السماح لـ ${k.studentName} بالدخول مجددًا`, 'success');
      } catch {
        showToast('تعذر إعادة السماح للطالب.', 'error');
      }
    },
    [activeSession, canControlActive, showToast],
  );

  const myHandRaised = useMemo(
    () => Boolean(userUid && raisedHands.some((h) => h.uid === userUid)),
    [raisedHands, userUid],
  );

  const handleToggleRaiseHand = useCallback(async () => {
    if (!activeSession || !user || togglingHand) return;
    setTogglingHand(true);
    const ref = doc(db, 'liveSessions', activeSession.id, 'raisedHands', user.uid);
    try {
      if (myHandRaised) {
        await deleteDoc(ref);
        showToast('تم خفض يدك.', 'info');
      } else {
        const name = (
          isStaff
            ? adminDisplayName || user.displayName || (isTeacher ? 'المعلم' : 'إدارة المنصة')
            : profile?.displayName || user.displayName || 'طالب'
        )
          .trim()
          .slice(0, 100);
        await setDoc(ref, {
          uid: user.uid,
          studentName: name,
          gradeId: isStaff ? 0 : profile?.gradeId ?? 0,
          raisedAt: serverTimestamp(),
        });
        showToast('تم رفع يدك وسيظهر للجميع في الحصة.', 'success');
      }
    } catch (err) {
      console.warn('toggle raise hand error:', err);
      showToast('تعذر تحديث حالة رفع اليد. تأكد من صلاحيات الحساب.', 'error');
    } finally {
      setTogglingHand(false);
    }
  }, [activeSession, user, togglingHand, myHandRaised, isStaff, isTeacher, adminDisplayName, profile, showToast]);

  const handleLowerHand = useCallback(
    async (targetUid: string) => {
      if (!activeSession || (!canControlActive && targetUid !== userUid)) return;
      try {
        await deleteDoc(doc(db, 'liveSessions', activeSession.id, 'raisedHands', targetUid));
      } catch {
        showToast('تعذر خفض اليد.', 'error');
      }
    },
    [activeSession, canControlActive, userUid, showToast],
  );

  const handleSendChatMessage = useCallback(
    async (e?: React.FormEvent) => {
      if (e) e.preventDefault();
      if (!activeSession || !user || sendingChat) return;
      const text = chatInput.trim().slice(0, 500);
      if (!text) return;
      setSendingChat(true);
      try {
        const senderName = (
          isStaff
            ? adminDisplayName || user.displayName || (isTeacher ? 'المعلم' : 'إدارة المنصة')
            : profile?.displayName || user.displayName || 'طالب'
        )
          .trim()
          .slice(0, 100);
        const senderRole: 'host' | 'student' = canControlActive ? 'host' : 'student';
        await addDoc(collection(db, 'liveSessions', activeSession.id, 'messages'), {
          senderUid: user.uid,
          senderName,
          senderRole,
          text,
          createdAt: serverTimestamp(),
        });
        setChatInput('');
      } catch (err) {
        console.warn('send live chat error:', err);
        showToast('تعذر إرسال الرسالة في شات الحصة.', 'error');
      } finally {
        setSendingChat(false);
      }
    },
    [activeSession, user, sendingChat, chatInput, isStaff, isTeacher, adminDisplayName, profile, canControlActive, showToast],
  );

  const handleDeleteChatMessage = useCallback(
    async (msg: LiveChatMessage) => {
      if (!activeSession || !userUid) return;
      if (!canControlActive && msg.senderUid !== userUid) return;
      try {
        await deleteDoc(doc(db, 'liveSessions', activeSession.id, 'messages', msg.id));
      } catch {
        showToast('تعذر حذف الرسالة.', 'error');
      }
    },
    [activeSession, userUid, canControlActive, showToast],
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

  const kickedUidSet = useMemo(() => new Set(kickedList.map((k) => k.uid)), [kickedList]);

  const displayName = isStaff
    ? adminDisplayName || user?.displayName || (isTeacher ? 'المعلم' : 'إدارة المنصة')
    : profile?.displayName || user?.displayName || 'طالب';

  if (!authReady || (user && !profileReady && !isStaff)) {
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
    const isAssignedHost = Boolean(userUid && s.hostUid && s.hostUid === userUid);
    const hasHostPower = isFullAdmin || isAssignedHost;
    const isPending = s.approvalStatus === 'pending';
    const isRejected = s.approvalStatus === 'rejected';
    const blockedForApproval = (isPending || isRejected) && !isAdmin;
    const isStartingSoon = s.status === 'scheduled' && schedMs > nowMs && diffSec <= 15 * 60;
    const lockedForUser = Boolean(s.isLocked && !isAdmin && !isAssignedHost);
    const canJoin =
      !blockedForApproval &&
      !lockedForUser &&
      (isLive || isAdmin || isAssignedHost || (s.status === 'scheduled' && schedMs - nowMs <= 15 * 60 * 1000));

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
              {isPending ? (
                <span className="inline-flex items-center gap-1 rounded-full bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300 px-2.5 py-0.5 font-bold">
                  <Clock className="w-3 h-3" />
                  بانتظار موافقة الإدارة
                </span>
              ) : isRejected ? (
                <span className="rounded-full bg-red-100 text-red-700 dark:bg-red-950/60 dark:text-red-300 px-2.5 py-0.5 font-bold">
                  مرفوضة
                </span>
              ) : isLive ? (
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
              {s.isLocked && !isEnded && (
                <span className="inline-flex items-center gap-1 rounded-full bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300 px-2 py-0.5 font-bold">
                  <Lock className="w-3 h-3" />
                  مقفولة
                </span>
              )}
              {isAssignedHost && !isAdmin && (
                <span className="inline-flex items-center gap-1 rounded-full bg-blue-100 text-[#0B57D0] dark:bg-blue-950/60 dark:text-blue-300 px-2 py-0.5 font-bold">
                  <ShieldCheck className="w-3 h-3" />
                  أنت المضيف
                </span>
              )}
              <span className="font-semibold text-slate-600 dark:text-slate-300">{s.subject}</span>
              <span className="text-slate-400">·</span>
              <span className="text-slate-500">{s.gradeId === 0 ? 'جميع الصفوف' : getGradeShort(s.gradeId)}</span>
              {s.activeProvider && (
                <span className="rounded bg-slate-100 dark:bg-slate-800 px-1.5 py-0.5 text-[10px] font-bold text-slate-600 dark:text-slate-300">
                  {getProviderLabel(s.activeProvider)}
                </span>
              )}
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
          {s.hostName && (
            <span className="inline-flex items-center gap-1 text-[#0B57D0] dark:text-blue-400 font-semibold">
              <ShieldCheck className="w-3.5 h-3.5" />
              المضيف: {s.hostName}
            </span>
          )}
          {s.status === 'scheduled' && schedMs > nowMs && (
            <span className={`inline-flex items-center gap-1 font-mono tabular-nums font-bold ${isStartingSoon ? 'text-amber-600 dark:text-amber-400' : 'text-[#0B57D0] dark:text-blue-400'}`}>
              <Clock className="w-3.5 h-3.5" />
              تبدأ خلال {diffSec >= 86400 ? `${Math.floor(diffSec / 86400)} يوم` : formatCountdown(diffSec)}
            </span>
          )}
        </div>

        {isStartingSoon && (
          <div className="rounded-lg border border-amber-200 bg-amber-50 dark:border-amber-800/70 dark:bg-amber-950/40 px-3 py-1.5 text-[11px] font-bold text-amber-800 dark:text-amber-300">
            تنبيه: تبدأ هذه الحصة خلال أقل من 15 دقيقة — يمكنك الدخول لغرفة الانتظار الآن.
          </div>
        )}

        {s.attachedResourceTitle && s.attachedResourceUrl && (
          <div className="rounded-lg border border-blue-100 bg-blue-50/50 dark:border-blue-900/50 dark:bg-blue-950/20 px-3 py-2 text-xs flex items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1.5 font-semibold text-slate-800 dark:text-slate-200 truncate">
              <Paperclip className="w-3.5 h-3.5 text-[#0B57D0] shrink-0" />
              {s.attachedResourceType === 'exam' ? 'امتحان مرفق: ' : 'ملزمة مرفقة: '}
              {s.attachedResourceTitle}
            </span>
            {s.attachedResourceUrl.startsWith('/') ? (
              <Link
                to={s.attachedResourceUrl}
                className="shrink-0 font-bold text-[#0B57D0] dark:text-blue-400 hover:underline"
              >
                فتح
              </Link>
            ) : (
              <a
                href={s.attachedResourceUrl}
                target="_blank"
                rel="noreferrer"
                className="shrink-0 inline-flex items-center gap-1 font-bold text-[#0B57D0] dark:text-blue-400 hover:underline"
              >
                فتح
                <ExternalLink className="w-3 h-3" />
              </a>
            )}
          </div>
        )}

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
                : isPending && !isAdmin
                  ? 'بانتظار موافقة الإدارة'
                  : isRejected && !isAdmin
                    ? 'تم رفض الطلب'
                    : lockedForUser
                      ? 'الغرفة مقفولة من المضيف'
                      : hasHostPower
                        ? 'دخول كمضيف'
                        : isLive
                          ? 'انضمام للحصة الآن'
                          : canJoin
                            ? 'دخول غرفة الانتظار'
                            : 'يُفتح قبل الموعد بـ 15 دقيقة'}
            </button>
          ) : (isAdmin || isAssignedHost) ? (
            <button
              type="button"
              onClick={() => void handleJoinSession(s)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 px-3 py-1.5 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
            >
              <Users className="w-3.5 h-3.5" />
              عرض كشف الحضور
            </button>
          ) : null}

          {hasHostPower && !blockedForApproval && s.status === 'scheduled' && (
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
          {hasHostPower && !isEnded && (
            <button
              type="button"
              disabled={updatingStatusId === s.id}
              onClick={() => void handleToggleSessionStatus(s, 'ended')}
              className="inline-flex items-center gap-1 rounded-lg border border-amber-300 bg-amber-50 dark:border-amber-800 dark:bg-amber-950/40 px-3 py-2 text-xs font-semibold text-amber-800 dark:text-amber-300 hover:bg-amber-100 dark:hover:bg-amber-950/60 cursor-pointer disabled:opacity-50"
            >
              <Square className="w-3 h-3" />
              إنهاء الحصة
            </button>
          )}
          {canDeleteSession(s) && (confirmDeleteId === s.id ? (
            <span className="inline-flex items-center gap-1.5">
              <button
                type="button"
                disabled={deletingId === s.id}
                onClick={() => void handleDeleteSession(s)}
                className="inline-flex items-center gap-1 rounded-lg bg-red-600 px-3 py-2 text-xs font-bold text-white hover:bg-red-700 cursor-pointer disabled:opacity-60"
              >
                <Trash2 className="w-3.5 h-3.5" />
                {deletingId === s.id ? 'جاري الحذف...' : 'تأكيد الحذف'}
              </button>
              <button
                type="button"
                onClick={() => setConfirmDeleteId(null)}
                className="rounded-lg border border-slate-300 dark:border-slate-700 px-2.5 py-2 text-xs font-semibold cursor-pointer"
              >
                إلغاء
              </button>
            </span>
          ) : (
            <button
              type="button"
              onClick={() => setConfirmDeleteId(s.id)}
              className="inline-flex items-center gap-1 rounded-lg border border-red-200 dark:border-red-900/60 px-3 py-2 text-xs font-semibold text-red-700 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/30 cursor-pointer"
            >
              <Trash2 className="w-3.5 h-3.5" />
              حذف
            </button>
          ))}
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
              ? 'أنت تملك صلاحيات المضيف الكاملة، ويمكنك تحديد أي مشرف أو طالب كمضيف للحصة من لوحة الإدارة.'
              : 'احضر حصصك المباشرة بالصوت والفيديو ومشاركة الشاشة، مع إدارة كاملة من مضيف الحصة.'}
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
          {!isAdmin && canManageLiveNav && (
            <Link
              to="/admin?tab=live"
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#0B57D0] px-4 py-2 text-xs font-semibold text-white hover:bg-[#0842A0]"
            >
              إدارة وجدولة حصصي
            </Link>
          )}
        </div>
      </div>

      {isKickedFromActive && (
        <div className="rounded-xl border border-red-200 bg-red-50 dark:border-red-900 dark:bg-red-950/40 px-4 py-3 text-xs font-bold text-red-800 dark:text-red-300">
          تم إخراجك من الحصة بواسطة المضيف. لا يمكنك العودة إلا إذا سمح لك المضيف مرة أخرى.
        </div>
      )}

      {/* Embedded Active Jitsi Room */}
      {activeSession && (
        <section className="space-y-4">
          {/* Host Control Bar */}
          {canControlActive && activeSession.status !== 'ended' && (
            <div className="rounded-xl border border-blue-200 dark:border-blue-900/70 bg-blue-50/70 dark:bg-blue-950/30 p-3.5 flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2 text-xs font-extrabold text-[#0B57D0] dark:text-blue-300">
                <ShieldCheck className="w-4 h-4" />
                <span>صلاحيات المضيف (فورية للجميع):</span>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={updatingPermKey === 'allowStudentMic'}
                  onClick={() => void handleTogglePermission('allowStudentMic', !(activeSession.allowStudentMic ?? true))}
                  className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-[11px] font-bold cursor-pointer disabled:opacity-50 ${
                    (activeSession.allowStudentMic ?? true)
                      ? 'border-emerald-300 bg-emerald-50 text-emerald-800 dark:border-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-300'
                      : 'border-red-300 bg-red-50 text-red-700 dark:border-red-800 dark:bg-red-950/50 dark:text-red-300'
                  }`}
                >
                  {(activeSession.allowStudentMic ?? true) ? <Mic className="w-3.5 h-3.5" /> : <MicOff className="w-3.5 h-3.5" />}
                  {(activeSession.allowStudentMic ?? true) ? 'مايك الطلاب: مسموح' : 'مايك الطلاب: مكتوم'}
                </button>

                <button
                  type="button"
                  disabled={updatingPermKey === 'allowStudentCamera'}
                  onClick={() => void handleTogglePermission('allowStudentCamera', !(activeSession.allowStudentCamera ?? true))}
                  className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-[11px] font-bold cursor-pointer disabled:opacity-50 ${
                    (activeSession.allowStudentCamera ?? true)
                      ? 'border-emerald-300 bg-emerald-50 text-emerald-800 dark:border-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-300'
                      : 'border-red-300 bg-red-50 text-red-700 dark:border-red-800 dark:bg-red-950/50 dark:text-red-300'
                  }`}
                >
                  {(activeSession.allowStudentCamera ?? true) ? <Video className="w-3.5 h-3.5" /> : <VideoOff className="w-3.5 h-3.5" />}
                  {(activeSession.allowStudentCamera ?? true) ? 'كاميرا الطلاب: مسموحة' : 'كاميرا الطلاب: مغلقة'}
                </button>

                <button
                  type="button"
                  disabled={updatingPermKey === 'allowStudentScreenShare'}
                  onClick={() => void handleTogglePermission('allowStudentScreenShare', !(activeSession.allowStudentScreenShare ?? false))}
                  className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-[11px] font-bold cursor-pointer disabled:opacity-50 ${
                    (activeSession.allowStudentScreenShare ?? false)
                      ? 'border-emerald-300 bg-emerald-50 text-emerald-800 dark:border-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-300'
                      : 'border-slate-300 bg-white text-slate-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300'
                  }`}
                >
                  {(activeSession.allowStudentScreenShare ?? false) ? <Monitor className="w-3.5 h-3.5" /> : <MonitorOff className="w-3.5 h-3.5" />}
                  {(activeSession.allowStudentScreenShare ?? false) ? 'مشاركة الشاشة: للجميع' : 'مشاركة الشاشة: للمضيف فقط'}
                </button>

                <button
                  type="button"
                  disabled={updatingPermKey === 'isLocked'}
                  onClick={() => void handleTogglePermission('isLocked', !activeSession.isLocked)}
                  className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-[11px] font-bold cursor-pointer disabled:opacity-50 ${
                    activeSession.isLocked
                      ? 'border-amber-400 bg-amber-100 text-amber-900 dark:border-amber-700 dark:bg-amber-950/50 dark:text-amber-300'
                      : 'border-slate-300 bg-white text-slate-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300'
                  }`}
                >
                  {activeSession.isLocked ? <Lock className="w-3.5 h-3.5" /> : <Unlock className="w-3.5 h-3.5" />}
                  {activeSession.isLocked ? 'الغرفة مقفولة' : 'قفل الغرفة'}
                </button>

                <button
                  type="button"
                  disabled={updatingStatusId === activeSession.id}
                  onClick={() => void handleToggleSessionStatus(activeSession, 'ended')}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-amber-300 bg-amber-50 px-2.5 py-1.5 text-[11px] font-bold text-amber-800 hover:bg-amber-100 dark:border-amber-800 dark:bg-amber-950/50 dark:text-amber-300 cursor-pointer disabled:opacity-50"
                >
                  <Square className="w-3 h-3" />
                  إنهاء الحصة
                </button>

                {canDeleteSession(activeSession) && (
                  confirmDeleteId === activeSession.id ? (
                    <span className="inline-flex items-center gap-1">
                      <button
                        type="button"
                        disabled={deletingId === activeSession.id}
                        onClick={() => void handleDeleteSession(activeSession)}
                        className="rounded-lg bg-red-600 px-2.5 py-1.5 text-[11px] font-bold text-white cursor-pointer disabled:opacity-60"
                      >
                        {deletingId === activeSession.id ? 'جاري...' : 'تأكيد الحذف'}
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteId(null)}
                        className="rounded-lg border border-slate-300 dark:border-slate-700 px-2 py-1.5 text-[11px] cursor-pointer"
                      >
                        إلغاء
                      </button>
                    </span>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setConfirmDeleteId(activeSession.id)}
                      className="inline-flex items-center gap-1 rounded-lg border border-red-200 bg-red-50 px-2.5 py-1.5 text-[11px] font-bold text-red-700 hover:bg-red-100 dark:border-red-900 dark:bg-red-950/50 dark:text-red-300 cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      حذف
                    </button>
                  )
                )}
              </div>
            </div>
          )}

          {activeSession.status !== 'ended' && activeConnection && activeConnection.sessionId === activeSession.id && (
            activeConnection.provider === 'livekit' && activeConnection.url && activeConnection.token ? (
              <LiveKitRoomView
                sessionId={activeSession.id}
                url={activeConnection.url}
                token={activeConnection.token}
                title={activeSession.title}
                displayName={displayName}
                isHost={canControlActive}
                allowStudentMic={activeSession.allowStudentMic ?? true}
                allowStudentCamera={activeSession.allowStudentCamera ?? true}
                allowStudentScreenShare={activeSession.allowStudentScreenShare ?? false}
                onLeave={handleLeaveRoom}
              />
            ) : (
              <JitsiMeetRoom
                roomName={activeConnection.roomName || activeSession.roomName}
                title={activeSession.title}
                displayName={displayName}
                isHost={canControlActive}
                allowStudentMic={activeSession.allowStudentMic ?? true}
                allowStudentCamera={activeSession.allowStudentCamera ?? true}
                allowStudentScreenShare={activeSession.allowStudentScreenShare ?? false}
                onLeave={handleLeaveRoom}
              />
            )
          )}

          {/* Shared Meeting Interaction Bar: Raise Hand + Shared Chat (visible to everyone) */}
          {activeSession.status !== 'ended' && (
            <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
              <div className="p-3 sm:p-4 flex flex-wrap items-center gap-2 border-b border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/40">
                <form
                  onSubmit={(e) => void handleSendChatMessage(e)}
                  className="flex-1 min-w-[200px] flex items-center gap-2"
                >
                  <input
                    type="text"
                    maxLength={500}
                    value={chatInput}
                    onChange={(e) => setChatInput(e.target.value)}
                    placeholder="اكتب رسالة في شات الميتنج..."
                    className="flex-1 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs text-slate-900 dark:text-white placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-[#0B57D0]/30"
                  />
                  <button
                    type="submit"
                    disabled={sendingChat || !chatInput.trim()}
                    title="إرسال"
                    aria-label="إرسال رسالة في شات الميتنج"
                    className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-[#0B57D0] hover:bg-[#0842A0] px-3.5 py-2 text-xs font-bold text-white cursor-pointer disabled:opacity-45 shrink-0"
                  >
                    <Send className="w-3.5 h-3.5" />
                    <span className="hidden sm:inline">إرسال</span>
                  </button>
                </form>

                <button
                  type="button"
                  disabled={togglingHand}
                  onClick={() => void handleToggleRaiseHand()}
                  className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-bold cursor-pointer disabled:opacity-50 shrink-0 transition-colors ${
                    myHandRaised
                      ? 'bg-amber-500 text-white hover:bg-amber-600'
                      : 'bg-slate-900 dark:bg-slate-700 text-white hover:bg-slate-800 dark:hover:bg-slate-600'
                  }`}
                >
                  <Hand className="w-3.5 h-3.5" />
                  {myHandRaised ? 'خفض اليد' : 'رفع اليد'}
                </button>
              </div>

              {raisedHands.length > 0 && (
                <div className="px-3 sm:px-4 py-2.5 bg-amber-50/75 dark:bg-amber-950/30 border-b border-amber-200 dark:border-amber-900/60 space-y-2">
                  <div className="flex items-center gap-1.5 text-[11px] font-extrabold text-amber-900 dark:text-amber-200">
                    <Hand className="w-3.5 h-3.5 text-amber-600" />
                    <span>طابور رفع اليد ({raisedHands.length})</span>
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {raisedHands.map((h) => {
                      const isMine = h.uid === userUid;
                      return (
                        <span
                          key={h.uid}
                          className={`inline-flex items-center gap-2 rounded-lg border px-2.5 py-1 text-[11px] ${
                            isMine
                              ? 'border-amber-400 bg-amber-100/80 dark:border-amber-700 dark:bg-amber-900/40'
                              : 'border-amber-200 bg-white dark:border-amber-800 dark:bg-slate-900'
                          }`}
                        >
                          <span className="font-bold text-slate-900 dark:text-white">
                            {h.studentName}
                            {isMine ? ' (أنت)' : ''}
                          </span>
                          {h.note && <span className="text-slate-500">— {h.note}</span>}
                          {(canControlActive || isMine) && (
                            <button
                              type="button"
                              onClick={() => void handleLowerHand(h.uid)}
                              className="text-[10px] font-bold text-amber-700 dark:text-amber-400 hover:underline cursor-pointer"
                            >
                              {isMine ? 'خفض يدي' : 'خفض'}
                            </button>
                          )}
                        </span>
                      );
                    })}
                  </div>
                </div>
              )}

              <div className="px-3 sm:px-4 py-2.5 flex items-center gap-1.5 text-[11px] font-extrabold text-slate-600 dark:text-slate-300 border-b border-slate-100 dark:border-slate-800/80">
                <MessageSquare className="w-3.5 h-3.5 text-[#0B57D0] dark:text-blue-400" />
                <span>شات الميتنج ({chatMessages.length})</span>
              </div>

              <div
                ref={chatScrollRef}
                className="max-h-60 overflow-y-auto px-3 sm:px-4 py-3 space-y-2 bg-white dark:bg-slate-900"
              >
                {chatMessages.length === 0 ? (
                  <p className="text-center text-xs text-slate-400 py-3">
                    لا توجد رسائل بعد. ابدأ المحادثة مع الجميع في الحصة!
                  </p>
                ) : (
                  chatMessages.map((msg) => {
                    const isMine = msg.senderUid === userUid;
                    const isHostMsg = msg.senderRole === 'host';
                    return (
                      <div
                        key={msg.id}
                        className={`flex ${isMine ? 'justify-start' : 'justify-end'}`}
                      >
                        <div
                          className={`max-w-[85%] rounded-xl px-3 py-2 text-xs border ${
                            isHostMsg
                              ? 'bg-blue-50/80 border-blue-200 dark:bg-blue-950/35 dark:border-blue-800/70'
                              : isMine
                                ? 'bg-slate-100 border-slate-200 dark:bg-slate-800 dark:border-slate-700'
                                : 'bg-slate-50 border-slate-200/80 dark:bg-slate-800/60 dark:border-slate-700/70'
                          }`}
                        >
                          <div className="flex items-center gap-1.5 mb-0.5">
                            <span className="font-bold text-slate-900 dark:text-white">
                              {msg.senderName}
                              {isMine ? ' (أنت)' : ''}
                            </span>
                            {isHostMsg && (
                              <span className="rounded bg-[#0B57D0]/15 text-[#0B57D0] dark:text-blue-300 px-1.5 py-0.5 text-[9px] font-bold">
                                مضيف
                              </span>
                            )}
                            {msg.createdAt && (
                              <span className="text-[10px] text-slate-400 tabular-nums">
                                {formatArabicDate(msg.createdAt)}
                              </span>
                            )}
                            {(canControlActive || isMine) && (
                              <button
                                type="button"
                                onClick={() => void handleDeleteChatMessage(msg)}
                                title="حذف الرسالة"
                                className="mr-auto text-slate-400 hover:text-red-500 cursor-pointer"
                              >
                                <Trash2 className="w-3 h-3" />
                              </button>
                            )}
                          </div>
                          <p className="text-slate-800 dark:text-slate-200 whitespace-pre-wrap break-words leading-relaxed">
                            {msg.text}
                          </p>
                        </div>
                      </div>
                    );
                  })
                )}
              </div>
            </div>
          )}

          {/* Attendance Roster Panel (Admin + Assigned Host) or Confirmed Badge (Student) */}
          {canManageActive ? (
            <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
              <div className="p-4 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Users className="w-4 h-4 text-[#0B57D0] dark:text-blue-400" />
                  <span className="font-bold text-sm text-slate-900 dark:text-white">
                    حضور الطلاب في «{activeSession.title}» ({attendanceList.length})
                  </span>
                </div>
                <div className="flex items-center gap-2">
                  {canControlActive && activeSession.status === 'live' && (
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
                      onClick={handleLeaveRoom}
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
                        {canControlActive && <th className="py-2.5 px-4">إجراء</th>}
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                      {attendanceList.map((a) => {
                        const isKicked = kickedUidSet.has(a.uid);
                        return (
                          <tr key={a.uid}>
                            <td className="py-2.5 px-4 font-bold text-slate-900 dark:text-white">
                              {a.studentName}
                              {a.uid === activeSession.hostUid && (
                                <span className="mr-1.5 rounded bg-blue-50 dark:bg-blue-950/40 px-1.5 py-0.5 text-[10px] font-bold text-[#0B57D0] dark:text-blue-300">
                                  المضيف
                                </span>
                              )}
                              {isKicked && (
                                <span className="mr-1.5 rounded bg-red-50 dark:bg-red-950/40 px-1.5 py-0.5 text-[10px] font-bold text-red-700 dark:text-red-300">
                                  مُخرج
                                </span>
                              )}
                            </td>
                            <td className="py-2.5 px-4">{a.gradeId === 0 ? 'عام' : getGradeShort(a.gradeId)}</td>
                            <td className="py-2.5 px-4 text-slate-500 tabular-nums">{formatArabicDate(a.joinedAt)}</td>
                            <td className="py-2.5 px-4 font-mono tabular-nums">{a.joinCount}</td>
                            {canControlActive && (
                              <td className="py-2.5 px-4">
                                {a.uid !== user.uid && (
                                  isKicked ? (
                                    <button
                                      type="button"
                                      onClick={() => {
                                        const k = kickedList.find((x) => x.uid === a.uid);
                                        if (k) void handleRestoreStudent(k);
                                      }}
                                      className="inline-flex items-center gap-1 font-semibold text-emerald-700 dark:text-emerald-400 hover:underline cursor-pointer"
                                    >
                                      <UserCheck className="w-3.5 h-3.5" />
                                      إعادة السماح
                                    </button>
                                  ) : (
                                    <button
                                      type="button"
                                      onClick={() => void handleKickStudent(a)}
                                      className="inline-flex items-center gap-1 font-semibold text-red-600 dark:text-red-400 hover:underline cursor-pointer"
                                    >
                                      <UserMinus className="w-3.5 h-3.5" />
                                      إخراج
                                    </button>
                                  )
                                )}
                              </td>
                            )}
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}

              {kickedList.length > 0 && canControlActive && (
                <div className="border-t border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/40 px-4 py-3 space-y-2">
                  <div className="text-[11px] font-bold text-slate-600 dark:text-slate-300">
                    المُخرجون من الحصة ({kickedList.length})
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {kickedList.map((k) => (
                      <span
                        key={k.uid}
                        className="inline-flex items-center gap-2 rounded-lg border border-red-200 bg-white dark:border-red-900 dark:bg-slate-900 px-2.5 py-1 text-[11px]"
                      >
                        <span className="font-semibold text-slate-800 dark:text-slate-200">{k.studentName}</span>
                        <button
                          type="button"
                          onClick={() => void handleRestoreStudent(k)}
                          className="font-bold text-emerald-700 dark:text-emerald-400 hover:underline cursor-pointer"
                        >
                          سماح
                        </button>
                      </span>
                    ))}
                  </div>
                </div>
              )}
            </div>
          ) : (
            <div className="flex flex-wrap items-center gap-2 rounded-xl border border-emerald-200 bg-emerald-50 dark:border-emerald-800 dark:bg-emerald-950/30 px-4 py-2.5 text-xs font-semibold text-emerald-800 dark:text-emerald-300">
              <CheckCircle2 className="w-4 h-4 shrink-0" />
              <span>تم تسجيل حضورك تلقائيًا في هذه الحصة. بالتوفيق!</span>
            </div>
          )}

          {activeSession.attachedResourceTitle && activeSession.attachedResourceUrl && (
            <div className="rounded-xl border border-blue-200 bg-blue-50/60 dark:border-blue-900 dark:bg-blue-950/25 px-4 py-2.5 text-xs flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-2 font-bold text-slate-900 dark:text-white truncate">
                <Paperclip className="w-4 h-4 text-[#0B57D0] shrink-0" />
                {activeSession.attachedResourceType === 'exam' ? 'امتحان الحصة: ' : 'ملزمة الحصة: '}
                {activeSession.attachedResourceTitle}
              </span>
              {activeSession.attachedResourceUrl.startsWith('/') ? (
                <Link
                  to={activeSession.attachedResourceUrl}
                  className="shrink-0 font-bold text-[#0B57D0] dark:text-blue-400 hover:underline"
                >
                  فتح الآن
                </Link>
              ) : (
                <a
                  href={activeSession.attachedResourceUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="shrink-0 inline-flex items-center gap-1 font-bold text-[#0B57D0] dark:text-blue-400 hover:underline"
                >
                  فتح الآن
                  <ExternalLink className="w-3.5 h-3.5" />
                </a>
              )}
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
