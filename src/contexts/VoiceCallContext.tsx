import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  collection,
  doc,
  getDoc,
  limit,
  onSnapshot,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
} from 'firebase/firestore';
import {Room, RoomEvent, Track, type RemoteTrack, type RemoteTrackPublication} from 'livekit-client';
import {authedFetch, db, handleFirestoreError, OperationType} from '../lib/firebase';
import {useApp} from './AppContext';
import {
  timestampToMs,
  triggerPushForVoiceCall,
} from '../utils/browserNotifications';
import type {UserRoleTag, VoiceCall, VoiceCallContextKind} from '../types';

export interface VoiceCallTarget {
  uid: string;
  name: string;
  photoURL?: string;
  role: UserRoleTag;
  context: VoiceCallContextKind;
  threadId?: string;
}

export type VoiceCallPhase =
  | 'idle'
  | 'calling'
  | 'ringing_incoming'
  | 'connecting'
  | 'connected';

interface VoiceCallContextValue {
  phase: VoiceCallPhase;
  activeCall: VoiceCall | null;
  incomingCall: VoiceCall | null;
  muted: boolean;
  elapsedSeconds: number;
  callHubOpen: boolean;
  isMinimized: boolean;
  remoteConnected: boolean;
  statusNote: string;
  startCall: (target: VoiceCallTarget) => Promise<void>;
  acceptCall: (call?: VoiceCall) => Promise<void>;
  rejectCall: (call?: VoiceCall) => Promise<void>;
  hangUp: () => Promise<void>;
  toggleMute: () => Promise<void>;
  openCallHub: () => void;
  closeCallHub: () => void;
  setMinimized: (value: boolean) => void;
}

const VoiceCallContext = createContext<VoiceCallContextValue | null>(null);

const RING_TIMEOUT_MS = 45_000;
const INCOMING_FRESH_WINDOW_MS = 90_000;

function closeLocalCallNotification(callId: string): void {
  if (!callId || typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return;
  const tag = `voice-call-${callId}`;
  void navigator.serviceWorker.ready
    .then((reg) => reg.getNotifications({tag}))
    .then((list) => {
      list.forEach((n) => n.close());
    })
    .catch(() => {});
}

function showLocalCallNotification(call: VoiceCall): void {
  if (
    typeof window === 'undefined' ||
    typeof Notification === 'undefined' ||
    Notification.permission !== 'granted' ||
    !('serviceWorker' in navigator)
  ) {
    return;
  }
  const tag = `voice-call-${call.callId}`;
  const title = `مكالمة صوتية واردة من ${(call.callerName || 'مستخدم').trim().slice(0, 80)}`;
  const body = 'اضغط للرد على المكالمة الصوتية أو رفضها';
  const url = `/?callAction=open&callId=${encodeURIComponent(call.callId)}`;
  const icon = '/pwa-192x192.png';
  const badge = '/pwa-192x192.png';
  const data = {url, kind: 'voice_call', callId: call.callId};

  void navigator.serviceWorker.ready
    .then((reg) => {
      if (typeof reg.showNotification !== 'function') return;
      const fullOptions = {
        body,
        tag,
        renotify: true,
        requireInteraction: true,
        vibrate: [450, 200, 450, 200, 450, 200, 450],
        icon,
        badge,
        lang: 'ar',
        dir: 'rtl' as const,
        timestamp: Date.now(),
        data,
        actions: [
          {action: 'answer', title: 'رد على المكالمة'},
          {action: 'decline', title: 'رفض'},
        ],
      } as NotificationOptions;

      return reg.showNotification(title, fullOptions).catch(() =>
        reg.showNotification(title, {
          body,
          tag,
          requireInteraction: true,
          icon,
          badge,
          data,
        }),
      );
    })
    .catch(() => {});
}

export function formatCallDuration(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const hrs = Math.floor(safe / 3600);
  const mins = Math.floor((safe % 3600) / 60);
  const secs = safe % 60;
  const mm = String(mins).padStart(2, '0');
  const ss = String(secs).padStart(2, '0');
  return hrs > 0 ? `${hrs}:${mm}:${ss}` : `${mm}:${ss}`;
}

export const VoiceCallProvider: React.FC<{children: React.ReactNode}> = ({children}) => {
  const {
    user,
    authReady,
    profile,
    isAdmin,
    isFullAdmin,
    isTeacher,
    isLibrarian,
    isStaff,
    adminDisplayName,
    adminPhotoURL,
    showToast,
  } = useApp();

  const [activeCall, setActiveCall] = useState<VoiceCall | null>(null);
  const [incomingCall, setIncomingCall] = useState<VoiceCall | null>(null);
  const [phase, setPhase] = useState<VoiceCallPhase>('idle');
  const [muted, setMuted] = useState(false);
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const [callHubOpen, setCallHubOpen] = useState(false);
  const [isMinimized, setIsMinimized] = useState(false);
  const [remoteConnected, setRemoteConnected] = useState(false);
  const [statusNote, setStatusNote] = useState('');

  const roomRef = useRef<Room | null>(null);
  const audioContainerRef = useRef<HTMLDivElement | null>(null);
  const activeCallRef = useRef<VoiceCall | null>(null);
  const phaseRef = useRef<VoiceCallPhase>('idle');
  const connectedAtMsRef = useRef<number>(0);
  const timerRef = useRef<number | null>(null);
  const ringTimeoutRef = useRef<number | null>(null);
  const ringtoneTimerRef = useRef<number | null>(null);
  const ringAudioCtxRef = useRef<AudioContext | null>(null);
  const endingRef = useRef(false);
  const ignoredIncomingIdsRef = useRef<Set<string>>(new Set());
  const notifiedIncomingIdRef = useRef<string | null>(null);

  activeCallRef.current = activeCall;
  phaseRef.current = phase;

  const myRole: UserRoleTag = useMemo(() => {
    if (isFullAdmin) return 'admin';
    if (isAdmin) return 'viewer';
    if (isTeacher) return 'teacher';
    if (isLibrarian) return 'librarian';
    return 'student';
  }, [isFullAdmin, isAdmin, isTeacher, isLibrarian]);

  const myName = useMemo(() => {
    if (isStaff && adminDisplayName) return adminDisplayName.slice(0, 100);
    if (profile?.displayName) return profile.displayName.slice(0, 100);
    if (user?.displayName) return user.displayName.slice(0, 100);
    if (user?.email) return user.email.split('@')[0].slice(0, 100);
    return 'مستخدم';
  }, [isStaff, adminDisplayName, profile?.displayName, user?.displayName, user?.email]);

  const myPhotoURL = useMemo(() => {
    const raw = (isStaff ? adminPhotoURL : profile?.photoURL) || user?.photoURL || '';
    return raw.length <= 500 ? raw : '';
  }, [isStaff, adminPhotoURL, profile?.photoURL, user?.photoURL]);

  // Stop synthesized ringtone / ringback tone
  const stopRingtone = useCallback(() => {
    if (ringtoneTimerRef.current !== null) {
      window.clearInterval(ringtoneTimerRef.current);
      ringtoneTimerRef.current = null;
    }
    if (ringAudioCtxRef.current) {
      const ctx = ringAudioCtxRef.current;
      ringAudioCtxRef.current = null;
      void ctx.close().catch(() => {});
    }
  }, []);

  const startRingtone = useCallback(
    (mode: 'incoming' | 'outgoing') => {
      stopRingtone();
      if (typeof window === 'undefined') return;
      const playTone = (
        ctx: AudioContext,
        dest: AudioNode,
        startAt: number,
        freq: number,
        duration: number,
        peakGain: number,
        wave: OscillatorType,
      ) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = wave;
        osc.frequency.setValueAtTime(freq, startAt);
        gain.gain.setValueAtTime(0.001, startAt);
        gain.gain.exponentialRampToValueAtTime(peakGain, startAt + 0.025);
        gain.gain.setValueAtTime(peakGain * 0.9, startAt + Math.max(0.03, duration - 0.08));
        gain.gain.exponentialRampToValueAtTime(0.001, startAt + duration);
        osc.connect(gain);
        gain.connect(dest);
        osc.start(startAt);
        osc.stop(startAt + duration + 0.02);
      };

      const playBurst = () => {
        try {
          if (mode === 'incoming' && typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
            navigator.vibrate([400, 150, 400]);
          }
          const AudioCtx =
            window.AudioContext ||
            (window as unknown as {webkitAudioContext?: typeof AudioContext}).webkitAudioContext;
          if (!AudioCtx) return;
          if (!ringAudioCtxRef.current || ringAudioCtxRef.current.state === 'closed') {
            ringAudioCtxRef.current = new AudioCtx();
          }
          const ctx = ringAudioCtxRef.current;
          if (ctx.state === 'suspended') {
            void ctx.resume().catch(() => {});
          }
          const now = ctx.currentTime;
          // Compressor lets us drive ringtone much louder without harsh speaker clipping
          const compressor = ctx.createDynamicsCompressor();
          compressor.threshold.setValueAtTime(-10, now);
          compressor.knee.setValueAtTime(12, now);
          compressor.ratio.setValueAtTime(8, now);
          compressor.attack.setValueAtTime(0.003, now);
          compressor.release.setValueAtTime(0.15, now);

          const masterGain = ctx.createGain();
          masterGain.gain.setValueAtTime(mode === 'incoming' ? 0.95 : 0.45, now);
          compressor.connect(masterGain);
          masterGain.connect(ctx.destination);

          if (mode === 'incoming') {
            // Crisp loud phone-style double chime (fundamental triangle + octave harmonic)
            const notes = [659.25, 880, 1046.5];
            notes.forEach((freq, i) => {
              const t0 = now + i * 0.14;
              playTone(ctx, compressor, t0, freq, 0.28, 0.55, 'triangle');
              playTone(ctx, compressor, t0, freq * 2, 0.24, 0.18, 'sine');
            });
            const secondStart = now + 0.58;
            notes.forEach((freq, i) => {
              const t0 = secondStart + i * 0.14;
              playTone(ctx, compressor, t0, freq, 0.34, 0.58, 'triangle');
              playTone(ctx, compressor, t0, freq * 2, 0.28, 0.2, 'sine');
            });
          } else {
            // Clear ringback tone for outgoing calls
            playTone(ctx, compressor, now, 440, 0.85, 0.35, 'sine');
            playTone(ctx, compressor, now, 480, 0.85, 0.22, 'sine');
          }
        } catch {
          // Ignore browser autoplay restrictions
        }
      };
      playBurst();
      ringtoneTimerRef.current = window.setInterval(playBurst, mode === 'incoming' ? 1800 : 3000);
    },
    [stopRingtone],
  );

  const clearTimers = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
    if (ringTimeoutRef.current !== null) {
      window.clearTimeout(ringTimeoutRef.current);
      ringTimeoutRef.current = null;
    }
  }, []);

  const clearAttachedAudio = useCallback(() => {
    const container = audioContainerRef.current;
    if (!container) return;
    while (container.firstChild) {
      const child = container.firstChild as HTMLMediaElement;
      try {
        child.pause?.();
        child.srcObject = null;
      } catch {
        // noop
      }
      container.removeChild(child);
    }
  }, []);

  const disconnectRoom = useCallback(async () => {
    const existing = roomRef.current;
    roomRef.current = null;
    if (existing) {
      try {
        existing.removeAllListeners();
        await existing.disconnect();
      } catch {
        // noop
      }
    }
    clearAttachedAudio();
  }, [clearAttachedAudio]);

  const resetLocalCallState = useCallback(async () => {
    stopRingtone();
    clearTimers();
    await disconnectRoom();
    connectedAtMsRef.current = 0;
    setElapsedSeconds(0);
    setMuted(false);
    setRemoteConnected(false);
    setIsMinimized(false);
    setStatusNote('');
    setActiveCall(null);
    setPhase('idle');
    endingRef.current = false;
  }, [clearTimers, disconnectRoom, stopRingtone]);

  const startElapsedTimer = useCallback((acceptedMs?: number) => {
    if (timerRef.current !== null) {
      window.clearInterval(timerRef.current);
    }
    const base = acceptedMs && acceptedMs > 0 ? acceptedMs : Date.now();
    connectedAtMsRef.current = base;
    setElapsedSeconds(Math.max(0, Math.floor((Date.now() - base) / 1000)));
    timerRef.current = window.setInterval(() => {
      setElapsedSeconds(Math.max(0, Math.floor((Date.now() - connectedAtMsRef.current) / 1000)));
    }, 1000);
  }, []);

  const connectToLiveKitVoice = useCallback(
    async (callId: string) => {
      setPhase('connecting');
      setStatusNote('جاري توصيل الصوت...');
      stopRingtone();

      const resp = await authedFetch('/api/voice/token', {
        method: 'POST',
        body: JSON.stringify({
          callId,
          displayName: myName,
          ...(myPhotoURL ? {photoURL: myPhotoURL} : {}),
        }),
      });
      const data = (await resp.json().catch(() => ({}))) as {
        ok?: boolean;
        url?: string;
        token?: string;
        error?: string;
      };
      if (!resp.ok || !data.ok || !data.url || !data.token) {
        throw new Error(data.error || 'تعذر الاتصال بخادم الصوت (LiveKit).');
      }

      // Guard if user hung up while fetching token
      if (activeCallRef.current?.callId !== callId) return;

      await disconnectRoom();

      const room = new Room({
        adaptiveStream: false,
        dynacast: false,
        audioCaptureDefaults: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      });
      roomRef.current = room;

      const attachAudioTrack = (track: RemoteTrack) => {
        if (track.kind !== Track.Kind.Audio) return;
        const container = audioContainerRef.current;
        if (!container) return;
        const el = track.attach() as HTMLAudioElement;
        el.autoplay = true;
        el.setAttribute('playsinline', 'true');
        el.dataset.trackSid = track.sid || '';
        container.appendChild(el);
        void el.play().catch(() => {});
        setRemoteConnected(true);
      };

      const detachAudioTrack = (track: RemoteTrack) => {
        if (track.kind !== Track.Kind.Audio) return;
        try {
          track.detach().forEach((node) => node.remove());
        } catch {
          // noop
        }
      };

      room.on(RoomEvent.TrackSubscribed, (track: RemoteTrack, _pub: RemoteTrackPublication) => {
        attachAudioTrack(track);
      });
      room.on(RoomEvent.TrackUnsubscribed, (track: RemoteTrack) => {
        detachAudioTrack(track);
      });
      room.on(RoomEvent.ParticipantConnected, () => {
        setRemoteConnected(true);
      });
      room.on(RoomEvent.ParticipantDisconnected, () => {
        setRemoteConnected(room.remoteParticipants.size > 0);
      });
      room.on(RoomEvent.Disconnected, () => {
        setRemoteConnected(false);
      });

      await room.connect(data.url, data.token);

      if (activeCallRef.current?.callId !== callId) {
        await room.disconnect().catch(() => {});
        return;
      }

      // Attach any already-published audio tracks
      room.remoteParticipants.forEach((p) => {
        setRemoteConnected(true);
        p.trackPublications.forEach((pub) => {
          if (pub.track && pub.track.kind === Track.Kind.Audio) {
            attachAudioTrack(pub.track as RemoteTrack);
          }
        });
      });

      try {
        await room.localParticipant.setMicrophoneEnabled(true);
        setMuted(false);
      } catch {
        setMuted(true);
        showToast('تعذر فتح الميكروفون، تأكد من السماح للمتصفح باستخدام المايك.', 'error');
      }

      setPhase('connected');
      setStatusNote(room.remoteParticipants.size > 0 ? 'مكالمة صوتية نشطة' : 'متصل — بانتظار صوت الطرف الآخر...');
      startElapsedTimer(connectedAtMsRef.current || Date.now());
    },
    [disconnectRoom, myName, myPhotoURL, showToast, startElapsedTimer, stopRingtone],
  );

  // Sync statusNote smoothly when remote connects/disconnects while connected
  useEffect(() => {
    if (phase === 'connected') {
      setStatusNote(remoteConnected ? 'مكالمة صوتية نشطة' : 'متصل — بانتظار الطرف الآخر...');
    }
  }, [phase, remoteConnected]);

  // Listen for incoming calls to this user
  useEffect(() => {
    if (!authReady || !user?.uid) {
      setIncomingCall(null);
      return;
    }

    const q = query(
      collection(db, 'voiceCalls'),
      where('calleeUid', '==', user.uid),
      limit(10),
    );

    const unsub = onSnapshot(
      q,
      (snap) => {
        const now = Date.now();
        const fresh: VoiceCall[] = [];
        snap.docs.forEach((d) => {
          const data = d.data() as VoiceCall;
          const id = data.callId || d.id;
          if (data.status !== 'ringing') return;
          if (ignoredIncomingIdsRef.current.has(id)) return;
          if (activeCallRef.current?.callId === id) return;
          const createdMs = timestampToMs(data.createdAt);
          // Allow slight client/server clock skew; treat very fresh doc (pending serverTimestamp) as valid
          if (createdMs > 0 && now - createdMs > INCOMING_FRESH_WINDOW_MS) return;
          fresh.push({...data, callId: id});
        });

        fresh.sort((a, b) => timestampToMs(b.createdAt) - timestampToMs(a.createdAt));
        const nextIncoming = fresh[0] || null;
        setIncomingCall(nextIncoming);
      },
      (err) => {
        console.warn('Incoming voice call listener warning:', err);
      },
    );

    return () => unsub();
  }, [authReady, user?.uid]);

  // Manage incoming ringtone and background actionable notification cleanly
  useEffect(() => {
    if (incomingCall && phase === 'idle') {
      setPhase('ringing_incoming');
      startRingtone('incoming');
      if (
        notifiedIncomingIdRef.current !== incomingCall.callId &&
        typeof document !== 'undefined' &&
        (document.hidden || !document.hasFocus())
      ) {
        notifiedIncomingIdRef.current = incomingCall.callId;
        showLocalCallNotification(incomingCall);
      }
    } else if (!incomingCall && phase === 'ringing_incoming') {
      stopRingtone();
      if (notifiedIncomingIdRef.current) {
        closeLocalCallNotification(notifiedIncomingIdRef.current);
        notifiedIncomingIdRef.current = null;
      }
      setPhase('idle');
    }
  }, [incomingCall, phase, startRingtone, stopRingtone]);

  // If user switches out of the app while a call is already ringing, surface the Answer/Decline notification immediately
  useEffect(() => {
    if (!incomingCall || phase !== 'ringing_incoming' || typeof document === 'undefined') return;
    const ensureBackgroundNotif = () => {
      if (
        (document.hidden || !document.hasFocus()) &&
        notifiedIncomingIdRef.current !== incomingCall.callId
      ) {
        notifiedIncomingIdRef.current = incomingCall.callId;
        showLocalCallNotification(incomingCall);
      }
    };
    ensureBackgroundNotif();
    document.addEventListener('visibilitychange', ensureBackgroundNotif);
    window.addEventListener('blur', ensureBackgroundNotif);
    return () => {
      document.removeEventListener('visibilitychange', ensureBackgroundNotif);
      window.removeEventListener('blur', ensureBackgroundNotif);
    };
  }, [incomingCall, phase]);

  // Subscribe to active call document status changes
  const activeCallId = activeCall?.callId || null;
  useEffect(() => {
    if (!activeCallId || !user?.uid) return;
    const unsub = onSnapshot(
      doc(db, 'voiceCalls', activeCallId),
      (snap) => {
        if (!snap.exists()) {
          void resetLocalCallState();
          return;
        }
        const data = snap.data() as VoiceCall;
        setActiveCall((prev) => (prev ? {...prev, ...data, callId: activeCallId} : {...data, callId: activeCallId}));

        if (data.status === 'accepted') {
          if (ringTimeoutRef.current !== null) {
            window.clearTimeout(ringTimeoutRef.current);
            ringTimeoutRef.current = null;
          }
          if (data.acceptedAt && !connectedAtMsRef.current) {
            const ms = timestampToMs(data.acceptedAt);
            if (ms > 0) connectedAtMsRef.current = ms;
          }
          if (phaseRef.current === 'calling') {
            void connectToLiveKitVoice(activeCallId).catch(async (err) => {
              showToast(err instanceof Error ? err.message : 'تعذر بدء الاتصال الصوتي.', 'error');
              try {
                await updateDoc(doc(db, 'voiceCalls', activeCallId), {
                  status: 'ended',
                  endedAt: serverTimestamp(),
                  endedBy: user.uid,
                  durationSeconds: 0,
                  updatedAt: serverTimestamp(),
                });
              } catch {
                // ignore
              }
              await resetLocalCallState();
            });
          }
          return;
        }

        if (['rejected', 'missed', 'ended', 'busy'].includes(data.status)) {
          if (!endingRef.current) {
            if (data.status === 'rejected') showToast('تم رفض المكالمة.', 'info');
            else if (data.status === 'busy') showToast('الطرف الآخر مشغول في مكالمة أخرى.', 'info');
            else if (data.status === 'missed') showToast('لم يتم الرد على المكالمة.', 'info');
            else showToast('انتهت المكالمة الصوتية.', 'info');
          }
          void resetLocalCallState();
        }
      },
      (err) => {
        console.warn('Active voice call listener warning:', err);
      },
    );
    return () => unsub();
  }, [activeCallId, connectToLiveKitVoice, resetLocalCallState, showToast, user?.uid]);

  // Cleanup on sign-out or unmount
  useEffect(() => {
    if (authReady && !user) {
      void resetLocalCallState();
      setIncomingCall(null);
      setCallHubOpen(false);
    }
  }, [authReady, resetLocalCallState, user]);

  useEffect(() => {
    return () => {
      stopRingtone();
      clearTimers();
      void disconnectRoom();
    };
  }, [clearTimers, disconnectRoom, stopRingtone]);

  const startCall = useCallback(
    async (target: VoiceCallTarget) => {
      if (!user) {
        showToast('يرجى تسجيل الدخول أولًا لإجراء مكالمة صوتية.', 'info');
        return;
      }
      if (!target.uid || target.uid === user.uid) {
        showToast('لا يمكن إجراء مكالمة مع نفس الحساب.', 'info');
        return;
      }
      if (phaseRef.current !== 'idle' && phaseRef.current !== 'ringing_incoming') {
        showToast('لديك مكالمة نشطة بالفعل.', 'info');
        return;
      }

      setCallHubOpen(false);
      setIsMinimized(false);
      endingRef.current = false;

      const rand = Math.random().toString(36).slice(2, 10);
      const callId = `vc_${Date.now()}_${rand}`;
      const roomName = `voice_${callId}`;

      const payload: Record<string, unknown> = {
        callId,
        roomName,
        callerUid: user.uid,
        callerName: myName,
        callerRole: myRole,
        calleeUid: target.uid,
        calleeName: (target.name || 'مستخدم').slice(0, 120),
        calleeRole: target.role,
        context: target.context,
        status: 'ringing',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      };
      if (myPhotoURL) payload.callerPhotoURL = myPhotoURL;
      if (target.photoURL && target.photoURL.length <= 500) payload.calleePhotoURL = target.photoURL;
      if (target.threadId && target.threadId.length <= 160) payload.threadId = target.threadId;

      try {
        await setDoc(doc(db, 'voiceCalls', callId), payload);
        const optimisticCall: VoiceCall = {
          callId,
          roomName,
          callerUid: user.uid,
          callerName: myName,
          ...(myPhotoURL ? {callerPhotoURL: myPhotoURL} : {}),
          callerRole: myRole,
          calleeUid: target.uid,
          calleeName: target.name || 'مستخدم',
          ...(target.photoURL ? {calleePhotoURL: target.photoURL} : {}),
          calleeRole: target.role,
          context: target.context,
          ...(target.threadId ? {threadId: target.threadId} : {}),
          status: 'ringing',
        };
        setActiveCall(optimisticCall);
        setPhase('calling');
        setStatusNote('جاري الرنين...');
        startRingtone('outgoing');

        triggerPushForVoiceCall({
          callId,
          notifyAdmin: target.role === 'admin' || target.context === 'support',
          url: `/?callAction=open&callId=${encodeURIComponent(callId)}`,
        });

        // Auto-cancel as missed if unanswered after 45s
        ringTimeoutRef.current = window.setTimeout(() => {
          if (activeCallRef.current?.callId === callId && phaseRef.current === 'calling') {
            endingRef.current = true;
            showToast('لم يتم الرد على المكالمة.', 'info');
            void updateDoc(doc(db, 'voiceCalls', callId), {
              status: 'missed',
              endedAt: serverTimestamp(),
              endedBy: user.uid,
              updatedAt: serverTimestamp(),
            }).catch(() => {});
            triggerPushForVoiceCall({
              callId,
              notifyAdmin: target.role === 'admin' || target.context === 'support',
              action: 'close',
            });
            closeLocalCallNotification(callId);
            void resetLocalCallState();
          }
        }, RING_TIMEOUT_MS);
      } catch (err) {
        try {
          handleFirestoreError(err, OperationType.CREATE, `voiceCalls/${callId}`);
        } catch {
          // handled below
        }
        showToast('تعذر بدء المكالمة الصوتية حاليًا. حاول مرة أخرى.', 'error');
        await resetLocalCallState();
      }
    },
    [myName, myPhotoURL, myRole, resetLocalCallState, showToast, startRingtone, user],
  );

  const acceptCall = useCallback(
    async (explicitCall?: VoiceCall) => {
      const target = explicitCall || incomingCall;
      if (!user || !target) return;
      stopRingtone();
      setIncomingCall(null);
      closeLocalCallNotification(target.callId);
      triggerPushForVoiceCall({
        callId: target.callId,
        notifyAdmin: target.calleeRole === 'admin' || target.context === 'support',
        action: 'close',
      });
      setActiveCall({...target, status: 'accepted'});
      setIsMinimized(false);
      endingRef.current = false;

      try {
        await updateDoc(doc(db, 'voiceCalls', target.callId), {
          status: 'accepted',
          acceptedAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
        await connectToLiveKitVoice(target.callId);
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'تعذر قبول المكالمة الصوتية.';
        showToast(msg, 'error');
        try {
          await updateDoc(doc(db, 'voiceCalls', target.callId), {
            status: 'ended',
            endedAt: serverTimestamp(),
            endedBy: user.uid,
            durationSeconds: 0,
            updatedAt: serverTimestamp(),
          });
        } catch {
          // ignore
        }
        await resetLocalCallState();
      }
    },
    [connectToLiveKitVoice, incomingCall, resetLocalCallState, showToast, stopRingtone, user],
  );

  const rejectCall = useCallback(
    async (explicitCall?: VoiceCall) => {
      const target = explicitCall || incomingCall;
      if (!user || !target) return;
      ignoredIncomingIdsRef.current.add(target.callId);
      stopRingtone();
      setIncomingCall(null);
      closeLocalCallNotification(target.callId);
      triggerPushForVoiceCall({
        callId: target.callId,
        notifyAdmin: target.calleeRole === 'admin' || target.context === 'support',
        action: 'close',
      });
      if (phaseRef.current === 'ringing_incoming') {
        setPhase('idle');
      }
      const nextStatus = phaseRef.current === 'connected' || phaseRef.current === 'connecting' || phaseRef.current === 'calling'
        ? 'busy'
        : 'rejected';
      try {
        await updateDoc(doc(db, 'voiceCalls', target.callId), {
          status: nextStatus,
          endedAt: serverTimestamp(),
          endedBy: user.uid,
          updatedAt: serverTimestamp(),
        });
      } catch {
        // ignore if already ended
      }
    },
    [incomingCall, stopRingtone, user],
  );

  const hangUp = useCallback(async () => {
    const current = activeCallRef.current;
    if (!current || !user) {
      await resetLocalCallState();
      return;
    }
    endingRef.current = true;
    const wasAccepted = current.status === 'accepted' || phaseRef.current === 'connected' || phaseRef.current === 'connecting';
    const dur = wasAccepted && connectedAtMsRef.current > 0
      ? Math.max(0, Math.min(86400, Math.round((Date.now() - connectedAtMsRef.current) / 1000)))
      : 0;

    try {
      if (wasAccepted) {
        await updateDoc(doc(db, 'voiceCalls', current.callId), {
          status: 'ended',
          endedAt: serverTimestamp(),
          endedBy: user.uid,
          durationSeconds: dur,
          updatedAt: serverTimestamp(),
        });
      } else if (current.callerUid === user.uid) {
        await updateDoc(doc(db, 'voiceCalls', current.callId), {
          status: 'ended',
          endedAt: serverTimestamp(),
          endedBy: user.uid,
          updatedAt: serverTimestamp(),
        });
        triggerPushForVoiceCall({
          callId: current.callId,
          notifyAdmin: current.calleeRole === 'admin' || current.context === 'support',
          action: 'close',
        });
      } else {
        await updateDoc(doc(db, 'voiceCalls', current.callId), {
          status: 'rejected',
          endedAt: serverTimestamp(),
          endedBy: user.uid,
          updatedAt: serverTimestamp(),
        });
      }
    } catch {
      // ignore if already ended by peer
    }
    closeLocalCallNotification(current.callId);
    await resetLocalCallState();
  }, [resetLocalCallState, user]);

  // Handle Answer / Decline actions triggered from outside-the-app Web Push notifications
  const handledActionRef = useRef<Set<string>>(new Set());
  const handleExternalCallAction = useCallback(
    async (action: 'answer' | 'decline' | 'open', callId: string) => {
      if (!user?.uid || !callId || !/^[a-zA-Z0-9_-]{4,128}$/.test(callId)) return;
      const key = `${action}:${callId}`;
      if (handledActionRef.current.has(key)) return;
      handledActionRef.current.add(key);
      closeLocalCallNotification(callId);

      if (action === 'open') return;
      try {
        const snap = await getDoc(doc(db, 'voiceCalls', callId));
        if (!snap.exists()) {
          showToast('المكالمة غير موجودة أو انتهت.', 'info');
          return;
        }
        const data = snap.data() as VoiceCall;
        const callObj: VoiceCall = {...data, callId: data.callId || snap.id};
        if (callObj.status !== 'ringing') {
          showToast('المكالمة لم تعد متاحة.', 'info');
          return;
        }
        if (callObj.calleeUid !== user.uid) {
          showToast('هذه المكالمة ليست موجهة لهذا الحساب.', 'info');
          return;
        }
        if (action === 'answer') {
          await acceptCall(callObj);
        } else if (action === 'decline') {
          await rejectCall(callObj);
          showToast('تم رفض المكالمة.', 'info');
        }
      } catch {
        showToast('تعذر تنفيذ إجراء المكالمة حاليًا.', 'error');
      }
    },
    [acceptCall, rejectCall, showToast, user?.uid],
  );

  // Listen for Service Worker postMessage actions while the app is open
  useEffect(() => {
    if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return;
    const onSwMessage = (event: MessageEvent) => {
      const payload = event.data as {type?: string; action?: string; callId?: string} | null;
      if (!payload || payload.type !== 'VOICE_CALL_ACTION' || !payload.callId) return;
      if (payload.action === 'answer' || payload.action === 'decline') {
        void handleExternalCallAction(payload.action, payload.callId);
      }
    };
    navigator.serviceWorker.addEventListener('message', onSwMessage);
    return () => navigator.serviceWorker.removeEventListener('message', onSwMessage);
  }, [handleExternalCallAction]);

  // Handle ?callAction=answer|decline|open&callId=... when launched from a closed-app notification
  useEffect(() => {
    if (!authReady || !user?.uid || typeof window === 'undefined') return;
    const params = new URLSearchParams(window.location.search);
    const callAction = params.get('callAction');
    const callId = params.get('callId');
    if (!callAction || !callId) return;
    if (callAction === 'answer' || callAction === 'decline' || callAction === 'open') {
      params.delete('callAction');
      params.delete('callId');
      const nextSearch = params.toString();
      const nextUrl = `${window.location.pathname}${nextSearch ? `?${nextSearch}` : ''}${window.location.hash}`;
      window.history.replaceState(null, '', nextUrl);
      void handleExternalCallAction(callAction, callId);
    }
  }, [authReady, handleExternalCallAction, user?.uid]);

  const toggleMute = useCallback(async () => {
    const room = roomRef.current;
    if (!room) return;
    const nextMuted = !muted;
    try {
      await room.localParticipant.setMicrophoneEnabled(!nextMuted);
      setMuted(nextMuted);
    } catch {
      showToast('تعذر تغيير حالة الميكروفون.', 'error');
    }
  }, [muted, showToast]);

  const openCallHub = useCallback(() => setCallHubOpen(true), []);
  const closeCallHub = useCallback(() => setCallHubOpen(false), []);

  const value = useMemo<VoiceCallContextValue>(
    () => ({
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
      openCallHub,
      closeCallHub,
      setMinimized: setIsMinimized,
    }),
    [
      acceptCall,
      activeCall,
      callHubOpen,
      closeCallHub,
      elapsedSeconds,
      hangUp,
      incomingCall,
      isMinimized,
      muted,
      openCallHub,
      phase,
      rejectCall,
      remoteConnected,
      startCall,
      statusNote,
      toggleMute,
    ],
  );

  return (
    <VoiceCallContext.Provider value={value}>
      {children}
      {/* Hidden audio container so remote voice tracks persist across route navigation */}
      <div ref={audioContainerRef} className="sr-only" aria-hidden="true" />
    </VoiceCallContext.Provider>
  );
};

export function useVoiceCall(): VoiceCallContextValue {
  const ctx = useContext(VoiceCallContext);
  if (!ctx) {
    throw new Error('useVoiceCall must be used inside VoiceCallProvider');
  }
  return ctx;
}
