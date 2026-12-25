import React, {useCallback, useEffect, useRef, useState} from 'react';
import {
  ExternalLink,
  Hand,
  Maximize2,
  MessageSquare,
  Mic,
  MicOff,
  Minimize2,
  Monitor,
  MonitorOff,
  PhoneOff,
  ShieldCheck,
  Users,
  Video,
  VideoOff,
} from 'lucide-react';
import {
  ConnectionState,
  LocalVideoTrack,
  Room,
  RoomEvent,
  Track,
  type LocalParticipant,
  type Participant,
  type RemoteParticipant,
  type TrackPublication,
} from 'livekit-client';
import {authedFetch} from '../lib/firebase';
import {type LiveChatMessage} from '../types';
import {
  MeetingSidePanel,
  type MeetingPanelTab,
  type MeetingParticipant,
  type MeetingParticipantRole,
  type MeetingSidePanelProps,
} from './MeetingSidePanel';

export interface LiveKitRoomViewProps {
  sessionId?: string;
  url: string;
  token: string;
  title: string;
  displayName: string;
  isHost: boolean;
  localRole?: MeetingParticipantRole;
  localAvatarUrl?: string;
  allowStudentMic: boolean;
  allowStudentCamera: boolean;
  allowStudentScreenShare: boolean;
  onLeave: () => void;
  onError?: (message: string) => void;
  sidePanel?: Omit<MeetingSidePanelProps, 'activeTab' | 'onClose' | 'onSwitchTab'>;
  activePanel?: MeetingPanelTab;
  onPanelChange?: (tab: MeetingPanelTab) => void;
  onLiveChatData?: (msg: LiveChatMessage) => void;
  onRegisterDataSender?: (fn: ((msg: LiveChatMessage) => void) | null) => void;
}

interface ParticipantTileData {
  key: string;
  identity: string;
  name: string;
  avatarUrl?: string;
  isLocal: boolean;
  isScreenShare: boolean;
  isSpeaking: boolean;
  videoTrack: Track | null;
  audioTrack: Track | null;
  isMuted: boolean;
}

interface ParsedParticipantMeta {
  role?: MeetingParticipantRole;
  isHost?: boolean;
  avatarUrl?: string;
}

function parseParticipantMeta(raw?: string): ParsedParticipantMeta {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as {role?: unknown; isHost?: unknown; avatarUrl?: unknown};
    const role =
      parsed.role === 'admin' || parsed.role === 'teacher' || parsed.role === 'host' || parsed.role === 'student'
        ? parsed.role
        : undefined;
    const isHost = typeof parsed.isHost === 'boolean' ? parsed.isHost : undefined;
    const avatarUrl =
      typeof parsed.avatarUrl === 'string' && parsed.avatarUrl.startsWith('https://')
        ? parsed.avatarUrl
        : undefined;
    return {role, isHost, avatarUrl};
  } catch {
    return {};
  }
}

const MediaTile: React.FC<{tile: ParticipantTileData; compact?: boolean}> = ({tile, compact}) => {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [imgFailed, setImgFailed] = useState(false);

  useEffect(() => {
    const el = videoRef.current;
    const track = tile.videoTrack;
    if (!el || !track) return;
    track.attach(el);
    return () => {
      track.detach(el);
    };
  }, [tile.videoTrack]);

  useEffect(() => {
    if (tile.isLocal) return;
    const el = audioRef.current;
    const track = tile.audioTrack;
    if (!el || !track) return;
    track.attach(el);
    return () => {
      track.detach(el);
    };
  }, [tile.audioTrack, tile.isLocal]);

  const showAvatarImg = Boolean(tile.avatarUrl && !imgFailed);

  return (
    <div
      className={`relative overflow-hidden rounded-xl bg-slate-900 border transition-colors min-w-0 min-h-0 ${
        tile.isSpeaking ? 'border-emerald-400 ring-2 ring-emerald-400/40' : 'border-slate-700/80'
      } ${compact ? 'h-full aspect-video shrink-0' : 'w-full h-full'}`}
    >
      {tile.videoTrack ? (
        <video
          ref={videoRef}
          autoPlay
          playsInline
          muted={tile.isLocal}
          className={`w-full h-full ${tile.isScreenShare ? 'object-contain bg-black' : 'object-cover'} ${
            tile.isLocal && !tile.isScreenShare ? '-scale-x-100' : ''
          }`}
        />
      ) : (
        <div className="w-full h-full flex flex-col items-center justify-center gap-1.5 bg-slate-800 text-slate-300 px-2">
          <div
            className={`${
              compact ? 'w-9 h-9 text-xs' : 'w-14 h-14 sm:w-16 sm:h-16 text-xl'
            } rounded-full overflow-hidden bg-slate-700 border border-slate-600 flex items-center justify-center font-extrabold text-white shrink-0`}
          >
            {showAvatarImg ? (
              <img
                src={tile.avatarUrl}
                alt={tile.name}
                referrerPolicy="no-referrer"
                onError={() => setImgFailed(true)}
                className="w-full h-full object-cover"
              />
            ) : (
              tile.name.trim().charAt(0) || 'م'
            )}
          </div>
          {!compact && <span className="text-xs sm:text-sm font-semibold truncate max-w-[85%]">{tile.name}</span>}
        </div>
      )}

      {!tile.isLocal && tile.audioTrack && <audio ref={audioRef} autoPlay />}

      <div className={`absolute ${compact ? 'bottom-1 right-1 left-1' : 'bottom-2 right-2 left-2'} flex items-center justify-between gap-1.5 pointer-events-none`}>
        <span
          className={`inline-flex items-center gap-1 rounded-lg bg-black/65 ${
            compact ? 'px-1.5 py-0.5 text-[9.5px]' : 'px-2.5 py-1 text-[11px]'
          } font-bold text-white backdrop-blur-sm truncate max-w-[82%]`}
        >
          {tile.isScreenShare && <Monitor className="w-3 h-3 text-blue-300 shrink-0" />}
          <span className="truncate">
            {tile.isScreenShare ? `شاشة: ${tile.name}` : tile.isLocal ? `${tile.name} (أنت)` : tile.name}
          </span>
        </span>
        {!tile.isScreenShare && (
          <span
            className={`inline-flex items-center justify-center rounded-md p-1 backdrop-blur-sm ${
              tile.isMuted ? 'bg-red-600/85 text-white' : 'bg-black/55 text-emerald-300'
            }`}
          >
            {tile.isMuted ? <MicOff className="w-3 h-3" /> : <Mic className="w-3 h-3" />}
          </span>
        )}
      </div>
    </div>
  );
};

function buildRoomSnapshot(
  room: Room | null,
  localFallback: {isHost: boolean; role: MeetingParticipantRole; avatarUrl?: string},
): {tiles: ParticipantTileData[]; participants: MeetingParticipant[]} {
  if (!room) return {tiles: [], participants: []};
  const allParticipants: Participant[] = [
    room.localParticipant,
    ...Array.from(room.remoteParticipants.values()),
  ];

  const tiles: ParticipantTileData[] = [];
  const participants: MeetingParticipant[] = [];
  for (const p of allParticipants) {
    const isLocal = p.identity === room.localParticipant.identity;
    const displayName = (p.name || p.identity || 'مشارك').trim();
    const meta = parseParticipantMeta(p.metadata);
    const avatarUrl = meta.avatarUrl || (isLocal ? localFallback.avatarUrl : undefined);
    const isHostFlag = isLocal ? localFallback.isHost || Boolean(meta.isHost) : Boolean(meta.isHost);
    const role: MeetingParticipantRole =
      meta.role || (isLocal ? localFallback.role : isHostFlag ? 'host' : 'student');

    const camPub = p.getTrackPublication(Track.Source.Camera) as TrackPublication | undefined;
    const micPub = p.getTrackPublication(Track.Source.Microphone) as TrackPublication | undefined;
    const screenPub = p.getTrackPublication(Track.Source.ScreenShare) as TrackPublication | undefined;
    const screenAudioPub = p.getTrackPublication(Track.Source.ScreenShareAudio) as TrackPublication | undefined;

    const camTrack = camPub?.track && !camPub.isMuted ? camPub.track : null;
    const micTrack = micPub?.track && !micPub.isMuted ? micPub.track : null;
    const screenTrack = screenPub?.track && !screenPub.isMuted ? screenPub.track : null;
    const screenAudioTrack = screenAudioPub?.track && !screenAudioPub.isMuted ? screenAudioPub.track : null;

    participants.push({
      id: p.identity,
      name: displayName,
      role,
      isHost: isHostFlag,
      isLocal,
      avatarUrl,
      isMuted: !micTrack,
      isSpeaking: p.isSpeaking,
    });

    if (screenTrack) {
      tiles.push({
        key: `${p.identity}-screen`,
        identity: p.identity,
        name: displayName,
        avatarUrl,
        isLocal,
        isScreenShare: true,
        isSpeaking: false,
        videoTrack: screenTrack,
        audioTrack: screenAudioTrack,
        isMuted: !screenAudioTrack,
      });
    }

    tiles.push({
      key: `${p.identity}-cam`,
      identity: p.identity,
      name: displayName,
      avatarUrl,
      isLocal,
      isScreenShare: false,
      isSpeaking: p.isSpeaking,
      videoTrack: camTrack,
      audioTrack: micTrack,
      isMuted: !micTrack,
    });
  }
  return {tiles, participants};
}

export const LiveKitRoomView: React.FC<LiveKitRoomViewProps> = ({
  sessionId,
  url,
  token,
  title,
  displayName,
  isHost,
  localRole,
  localAvatarUrl,
  allowStudentMic,
  allowStudentCamera,
  allowStudentScreenShare,
  onLeave,
  onError,
  sidePanel,
  activePanel = null,
  onPanelChange,
  onLiveChatData,
  onRegisterDataSender,
}) => {
  const wrapperRef = useRef<HTMLDivElement | null>(null);
  const roomRef = useRef<Room | null>(null);
  const rawScreenTrackRef = useRef<LocalVideoTrack | null>(null);
  const onLiveChatDataRef = useRef(onLiveChatData);
  onLiveChatDataRef.current = onLiveChatData;

  const resolvedLocalRole: MeetingParticipantRole = localRole || (isHost ? 'host' : 'student');
  const [connState, setConnState] = useState<'connecting' | 'connected' | 'reconnecting' | 'error'>('connecting');
  const [errorText, setErrorText] = useState<string | null>(null);
  const [tiles, setTiles] = useState<ParticipantTileData[]>([]);
  const [roomParticipants, setRoomParticipants] = useState<MeetingParticipant[]>(() => [
    {
      id: 'local',
      name: displayName || 'أنت',
      role: resolvedLocalRole,
      isHost,
      isLocal: true,
      avatarUrl: localAvatarUrl,
      isMuted: true,
    },
  ]);

  const [micOn, setMicOn] = useState(false);
  const [camOn, setCamOn] = useState(false);
  const [screenOn, setScreenOn] = useState(false);
  const [screenBusy, setScreenBusy] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [permNotice, setPermNotice] = useState<string | null>(null);
  const [showOpenStandalone, setShowOpenStandalone] = useState(false);

  const canMic = isHost || allowStudentMic;
  const canCam = isHost || allowStudentCamera;
  const canScreen = isHost || allowStudentScreenShare;

  const isInIframe = (() => {
    try {
      return typeof window !== 'undefined' && window.self !== window.top;
    } catch {
      return true;
    }
  })();

  const refreshView = useCallback(() => {
    const r = roomRef.current;
    if (!r) return;
    const snap = buildRoomSnapshot(r, {isHost, role: resolvedLocalRole, avatarUrl: localAvatarUrl});
    setTiles(snap.tiles);
    setRoomParticipants(snap.participants);
    const lp: LocalParticipant = r.localParticipant;
    setMicOn(lp.isMicrophoneEnabled);
    setCamOn(lp.isCameraEnabled);
    setScreenOn(lp.isScreenShareEnabled);
  }, [isHost, resolvedLocalRole, localAvatarUrl]);

  useEffect(() => {
    let disposed = false;
    const room = new Room({
      adaptiveStream: true,
      dynacast: true,
    });
    roomRef.current = room;

    const handleSync = () => {
      if (!disposed) refreshView();
    };

    room
      .on(RoomEvent.ParticipantConnected, handleSync)
      .on(RoomEvent.ParticipantDisconnected, handleSync)
      .on(RoomEvent.TrackSubscribed, handleSync)
      .on(RoomEvent.TrackUnsubscribed, handleSync)
      .on(RoomEvent.TrackMuted, handleSync)
      .on(RoomEvent.TrackUnmuted, handleSync)
      .on(RoomEvent.LocalTrackPublished, handleSync)
      .on(RoomEvent.LocalTrackUnpublished, handleSync)
      .on(RoomEvent.ParticipantPermissionsChanged, handleSync)
      .on(RoomEvent.ParticipantMetadataChanged, handleSync)
      .on(RoomEvent.ActiveSpeakersChanged, handleSync)
      .on(RoomEvent.DataReceived, (payload: Uint8Array) => {
        if (disposed || !onLiveChatDataRef.current) return;
        try {
          const decoded = new TextDecoder().decode(payload);
          const parsed = JSON.parse(decoded) as {type?: string; msg?: LiveChatMessage};
          if (parsed?.type === 'chat' && parsed.msg?.text && parsed.msg?.senderUid) {
            onLiveChatDataRef.current(parsed.msg);
          }
        } catch {
          // Ignore non-chat data packets
        }
      })
      .on(RoomEvent.ConnectionStateChanged, (state: ConnectionState) => {
        if (disposed) return;
        if (state === ConnectionState.Connected) setConnState('connected');
        else if (state === ConnectionState.Reconnecting) setConnState('reconnecting');
        else if (state === ConnectionState.Connecting) setConnState('connecting');
      })
      .on(RoomEvent.Disconnected, () => {
        if (!disposed) onLeave();
      });

    if (onRegisterDataSender) {
      onRegisterDataSender((msg: LiveChatMessage) => {
        if (room.state !== ConnectionState.Connected) return;
        try {
          const bytes = new TextEncoder().encode(JSON.stringify({type: 'chat', msg}));
          void room.localParticipant.publishData(bytes, {reliable: true}).catch(() => {});
        } catch {
          // Ignore encoding/channel failures; Firestore handles persistence
        }
      });
    }

    void (async () => {
      try {
        await room.connect(url, token);
        if (disposed) {
          void room.disconnect();
          return;
        }
        setConnState('connected');
        refreshView();

        // Auto-enable mic softly only for hosts; students start muted by default
        if (isHost) {
          await room.localParticipant.setMicrophoneEnabled(true).catch(() => {});
          refreshView();
        }
      } catch (err) {
        if (disposed) return;
        const msg = err instanceof Error ? err.message : 'تعذر الاتصال بخادم LiveKit Cloud.';
        setConnState('error');
        setErrorText(msg);
        if (onError) onError(msg);
      }
    })();

    return () => {
      disposed = true;
      if (onRegisterDataSender) onRegisterDataSender(null);
      if (rawScreenTrackRef.current) {
        rawScreenTrackRef.current.stop();
        rawScreenTrackRef.current = null;
      }
      roomRef.current = null;
      void room.disconnect();
    };
  }, [url, token, isHost, refreshView, onLeave, onError, onRegisterDataSender]);

  // Enforce real-time host permission toggles on students
  useEffect(() => {
    const room = roomRef.current;
    if (!room || isHost || connState !== 'connected') return;
    const lp = room.localParticipant;
    if (!allowStudentMic && lp.isMicrophoneEnabled) {
      void lp.setMicrophoneEnabled(false).then(refreshView).catch(() => {});
      setPermNotice('قام مضيف الحصة بكتم المايك للطلاب حاليًا.');
    }
    if (!allowStudentCamera && lp.isCameraEnabled) {
      void lp.setCameraEnabled(false).then(refreshView).catch(() => {});
      setPermNotice('قام مضيف الحصة بإغلاق الكاميرا للطلاب حاليًا.');
    }
    if (!allowStudentScreenShare && lp.isScreenShareEnabled) {
      void lp.setScreenShareEnabled(false).then(refreshView).catch(() => {});
      setPermNotice('قام مضيف الحصة بقصر مشاركة الشاشة على المضيف حاليًا.');
    }
    if (sessionId) {
      void authedFetch('/api/live/sync-permissions', {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({sessionId}),
      }).catch(() => {});
    }
  }, [sessionId, allowStudentMic, allowStudentCamera, allowStudentScreenShare, isHost, connState, refreshView]);

  const toggleMic = async () => {
    const r = roomRef.current;
    if (!r) return;
    if (!canMic) {
      setPermNotice('المايك مغلق للطلاب حاليًا من قِبل مضيف الحصة.');
      return;
    }
    setPermNotice(null);
    try {
      await r.localParticipant.setMicrophoneEnabled(!micOn);
      refreshView();
    } catch {
      setPermNotice('تعذر فتح المايك — تأكد من السماح للمتصفح باستخدام الميكروفون.');
    }
  };

  const toggleCam = async () => {
    const r = roomRef.current;
    if (!r) return;
    if (!canCam) {
      setPermNotice('الكاميرا مغلقة للطلاب حاليًا من قِبل مضيف الحصة.');
      return;
    }
    setPermNotice(null);
    try {
      await r.localParticipant.setCameraEnabled(!camOn);
      refreshView();
    } catch {
      setPermNotice('تعذر فتح الكاميرا — تأكد من السماح للمتصفح باستخدام الكاميرا.');
    }
  };

  const syncPermissionsBg = useCallback(() => {
    if (!sessionId) return;
    void authedFetch('/api/live/sync-permissions', {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({sessionId}),
    }).catch(() => {});
  }, [sessionId]);

  const explainScreenShareError = (err: unknown): string => {
    const errName =
      err && typeof err === 'object' && 'name' in err ? String((err as {name?: unknown}).name || '') : '';
    const errMsg =
      err instanceof Error ? err.message : err ? String(err) : '';
    const lower = `${errName} ${errMsg}`.toLowerCase();
    const isMobile =
      typeof navigator !== 'undefined' && /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent);
    const inIframe = (() => {
      try {
        return typeof window !== 'undefined' && window.self !== window.top;
      } catch {
        return true;
      }
    })();

    if (
      lower.includes('insufficient permissions') ||
      lower.includes('not allowed to publish') ||
      lower.includes('publish source') ||
      lower.includes('cannot publish')
    ) {
      syncPermissionsBg();
      return 'لا توجد صلاحية لنشر الشاشة في الغرفة حاليًا. اطلب من المضيف تفعيل «مشاركة الشاشة: للجميع» أو أعد المحاولة خلال لحظة.';
    }
    if (lower.includes('permissions policy') || lower.includes('disallowed') || (inIframe && errName === 'NotAllowedError')) {
      setShowOpenStandalone(true);
      return 'المتصفح يمنع مشاركة الشاشة داخل الإطار المضمّن. اضغط «فتح في نافذة مستقلة» ثم جرّب مشاركة الشاشة.';
    }
    if (errName === 'DeviceUnsupportedError' || errName === 'NotSupportedError' || lower.includes('getdisplaymedia not supported')) {
      return isMobile
        ? 'متصفح الهاتف لا يدعم مشاركة الشاشة مباشرة. افتح الحصة من متصفح كمبيوتر (Chrome أو Edge) لمشاركة الشاشة.'
        : 'هذا المتصفح لا يدعم مشاركة الشاشة. جرّب فتح المنصة في Chrome أو Edge أو Firefox.';
    }
    if (errName === 'NotAllowedError' || errName === 'PermissionDeniedError') {
      return isMobile
        ? 'لم يسمح متصفح الهاتف بمشاركة الشاشة. جرّب متصفح كمبيوتر (Chrome أو Edge) أو تأكد من منح الإذن في إعدادات المتصفح.'
        : 'تم إلغاء اختيار الشاشة أو رفض المتصفح/النظام إذن تسجيل الشاشة. اختر نافذة أو شاشة ثم اضغط «مشاركة»، وتأكد من تفعيل إذن تسجيل الشاشة في إعدادات المتصفح والجهاز.';
    }
    if (errName === 'NotFoundError' || errName === 'DevicesNotFoundError') {
      return 'لم يتم العثور على شاشة أو نافذة متاحة للمشاركة.';
    }
    if (errName === 'NotReadableError' || errName === 'TrackStartError') {
      return 'تعذر التقاط الشاشة حاليًا — تأكد من منح المتصفح إذن تسجيل الشاشة في إعدادات الجهاز أو أعد المحاولة.';
    }
    if (errName === 'AbortError') {
      return 'تم إلغاء مشاركة الشاشة.';
    }
    if (errName === 'InvalidStateError') {
      return 'تعذر بدء مشاركة الشاشة — اضغط مباشرة على زر «مشاركة الشاشة» مرة أخرى.';
    }
    const shortDetail = [errName, errMsg.slice(0, 80)].filter(Boolean).join(': ');
    return shortDetail
      ? `تعذر مشاركة الشاشة (${shortDetail}).`
      : 'تعذر مشاركة الشاشة. تأكد من السماح للمتصفح بمشاركة الشاشة أو افتح المنصة من متصفح كمبيوتر حديث.';
  };

  const toggleScreen = async () => {
    const r = roomRef.current;
    if (!r || screenBusy) return;
    if (!canScreen) {
      setPermNotice('مشاركة الشاشة متاحة للمضيف فقط حاليًا.');
      return;
    }
    setPermNotice(null);
    setShowOpenStandalone(false);

    if (screenOn) {
      setScreenBusy(true);
      try {
        if (rawScreenTrackRef.current) {
          await r.localParticipant.unpublishTrack(rawScreenTrackRef.current, true).catch(() => {});
          rawScreenTrackRef.current.stop();
          rawScreenTrackRef.current = null;
        }
        await r.localParticipant.setScreenShareEnabled(false).catch(() => {});
        refreshView();
      } catch (err) {
        console.warn('Stop screen share error:', err);
        refreshView();
      } finally {
        setScreenBusy(false);
      }
      return;
    }

    if (typeof window !== 'undefined' && !window.isSecureContext) {
      setPermNotice('مشاركة الشاشة تتطلب اتصالًا آمنًا (HTTPS). افتح المنصة عبر رابط الموقع الرسمي.');
      return;
    }

    if (
      typeof navigator === 'undefined' ||
      !navigator.mediaDevices ||
      typeof navigator.mediaDevices.getDisplayMedia !== 'function'
    ) {
      const isMobile =
        typeof navigator !== 'undefined' && /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent);
      setPermNotice(
        isMobile
          ? 'متصفح الهاتف لا يدعم مشاركة الشاشة مباشرة. افتح الحصة من متصفح كمبيوتر (Chrome أو Edge) لمشاركة الشاشة.'
          : 'هذا المتصفح لا يدعم مشاركة الشاشة. جرّب فتح المنصة في Chrome أو Edge أو Firefox.',
      );
      return;
    }

    setScreenBusy(true);
    try {
      await r.localParticipant.setScreenShareEnabled(true, {audio: false});
      refreshView();
      return;
    } catch (firstErr) {
      const firstName =
        firstErr && typeof firstErr === 'object' && 'name' in firstErr
          ? String((firstErr as {name?: unknown}).name || '')
          : '';
      const firstMsg = firstErr instanceof Error ? firstErr.message.toLowerCase() : String(firstErr || '').toLowerCase();
      const isHardBlock =
        firstName === 'AbortError' ||
        firstMsg.includes('permissions policy') ||
        firstMsg.includes('disallowed');

      // Fallback directly to raw getDisplayMedia({video: true, audio: false}) to bypass LiveKit constraint quirks
      if (!isHardBlock && (firstName === 'OverconstrainedError' || firstName === 'TypeError' || firstName === 'NotSupportedError' || firstMsg.includes('permission') || firstMsg.includes('publish'))) {
        let capturedTrack: MediaStreamTrack | null = null;
        try {
          const stream = await navigator.mediaDevices.getDisplayMedia({video: true, audio: false});
          capturedTrack = stream.getVideoTracks()[0] || null;
          if (!capturedTrack) {
            throw new Error('لم يتم التقاط مسار فيديو للشاشة.');
          }
          const localTrack = new LocalVideoTrack(capturedTrack, undefined, false);
          localTrack.source = Track.Source.ScreenShare;
          const tryPublish = async () => {
            await r.localParticipant.publishTrack(localTrack, {source: Track.Source.ScreenShare});
          };
          try {
            await tryPublish();
          } catch (pubErr) {
            const pubMsg = pubErr instanceof Error ? pubErr.message.toLowerCase() : String(pubErr || '').toLowerCase();
            if (sessionId && (pubMsg.includes('permission') || pubMsg.includes('publish') || pubMsg.includes('allowed'))) {
              await authedFetch('/api/live/sync-permissions', {
                method: 'POST',
                headers: {'Content-Type': 'application/json'},
                body: JSON.stringify({sessionId}),
              }).catch(() => {});
              await new Promise((res) => window.setTimeout(res, 350));
              await tryPublish();
            } else {
              throw pubErr;
            }
          }
          rawScreenTrackRef.current = localTrack;
          capturedTrack.onended = () => {
            if (rawScreenTrackRef.current === localTrack) {
              rawScreenTrackRef.current = null;
            }
            void r.localParticipant.unpublishTrack(localTrack, true).catch(() => {});
            localTrack.stop();
            refreshView();
          };
          refreshView();
          return;
        } catch (fallbackErr) {
          if (capturedTrack) capturedTrack.stop();
          console.warn('Screen share fallback failed:', fallbackErr);
          setPermNotice(explainScreenShareError(fallbackErr));
          return;
        }
      }

      console.warn('Screen share failed:', firstErr);
      if (isInIframe && firstName === 'NotAllowedError') {
        setShowOpenStandalone(true);
      }
      setPermNotice(explainScreenShareError(firstErr));
    } finally {
      setScreenBusy(false);
    }
  };

  const handleLeave = () => {
    const r = roomRef.current;
    roomRef.current = null;
    if (r) void r.disconnect();
    onLeave();
  };

  const screenTiles = tiles.filter((t) => t.isScreenShare);
  const camTiles = tiles.filter((t) => !t.isScreenShare);
  const raisedHandSet = new Set((sidePanel?.raisedHands || []).map((h) => h.uid));
  const mergedParticipants: MeetingParticipant[] = roomParticipants.map((p) => ({
    ...p,
    isHandRaised: raisedHandSet.has(p.id),
  }));
  const participantCount = mergedParticipants.length;

  const camGridClass = (() => {
    const n = camTiles.length;
    if (n <= 1) return 'grid-cols-1 grid-rows-1';
    if (n === 2) return 'grid-cols-1 grid-rows-2 sm:grid-cols-2 sm:grid-rows-1';
    if (n <= 4) return 'grid-cols-2 grid-rows-2';
    if (n <= 6) return 'grid-cols-2 grid-rows-3 sm:grid-cols-3 sm:grid-rows-2';
    return 'grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 auto-rows-[minmax(140px,1fr)] overflow-y-auto';
  })();

  // Keep local helper type referenced cleanly for strict checks
  const _checkParticipant = (p: RemoteParticipant) => p.identity;
  void _checkParticipant;

  return (
    <div
      ref={wrapperRef}
      className={`rounded-2xl border border-slate-200 dark:border-slate-800 bg-slate-950 overflow-hidden shadow-lg flex flex-col ${
        expanded ? 'fixed inset-2 sm:inset-3 z-50 h-[calc(100dvh-16px)] sm:h-[calc(100dvh-24px)]' : 'w-full'
      }`}
    >
      {/* Top Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 bg-slate-900 text-white border-b border-slate-800 shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          <span
            className={`inline-block w-2.5 h-2.5 rounded-full shrink-0 ${
              connState === 'connected'
                ? 'bg-emerald-400 animate-pulse'
                : connState === 'error'
                  ? 'bg-red-500'
                  : 'bg-amber-400 animate-pulse'
            }`}
          />
          <span className="text-sm font-bold truncate">{title}</span>
          <span className="rounded-md bg-blue-500/20 text-blue-200 px-2 py-0.5 text-[10px] font-bold shrink-0">
            LiveKit Cloud
          </span>
          {isHost && (
            <span className="inline-flex items-center gap-1 rounded-md bg-emerald-500/20 text-emerald-300 px-2 py-0.5 text-[10px] font-bold shrink-0">
              <ShieldCheck className="w-3 h-3" />
              مضيف
            </span>
          )}
        </div>
        <div className="flex items-center gap-2 shrink-0">
          {sidePanel && onPanelChange ? (
            <button
              type="button"
              onClick={() => onPanelChange(activePanel === 'participants' ? null : 'participants')}
              title="عرض المشاركين"
              className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-[11px] font-bold transition-colors cursor-pointer ${
                activePanel === 'participants'
                  ? 'bg-emerald-600 text-white'
                  : 'bg-slate-800 hover:bg-slate-700 text-slate-200'
              }`}
            >
              <Users className="w-3.5 h-3.5" />
              <span className="font-mono tabular-nums">{participantCount}</span>
            </button>
          ) : (
            <span className="inline-flex items-center gap-1 rounded-md bg-slate-800 px-2 py-1 text-[11px] font-semibold text-slate-200">
              <Users className="w-3.5 h-3.5" />
              {participantCount}
            </span>
          )}
          <button
            type="button"
            onClick={() => setExpanded((v) => !v)}
            className="inline-flex items-center gap-1 rounded-lg bg-slate-800 hover:bg-slate-700 px-2.5 py-1 text-xs font-semibold cursor-pointer"
          >
            {expanded ? <Minimize2 className="w-3.5 h-3.5" /> : <Maximize2 className="w-3.5 h-3.5" />}
            {expanded ? 'تصغير' : 'تكبير'}
          </button>
        </div>
      </div>

      {/* Notice Strip */}
      {permNotice && (
        <div className="bg-amber-500/15 border-b border-amber-500/30 px-4 py-2 text-xs font-semibold text-amber-200 flex flex-wrap items-center justify-between gap-2">
          <span>{permNotice}</span>
          <div className="flex items-center gap-3 shrink-0">
            {showOpenStandalone && typeof window !== 'undefined' && (
              <a
                href={window.location.href}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 rounded-md bg-amber-400 px-2.5 py-1 text-[11px] font-bold text-slate-950 hover:bg-amber-300"
              >
                <ExternalLink className="w-3 h-3" />
                فتح في نافذة مستقلة
              </a>
            )}
            <button
              type="button"
              onClick={() => {
                setPermNotice(null);
                setShowOpenStandalone(false);
              }}
              className="text-[11px] underline cursor-pointer shrink-0"
            >
              إخفاء
            </button>
          </div>
        </div>
      )}

      {/* Fixed-height Stage + Optional Side Panel (Participants / Chat / Raised Hands) */}
      <div
        className={`relative flex min-h-0 overflow-hidden bg-slate-950 ${
          expanded
            ? 'flex-1'
            : 'h-[420px] sm:h-[500px] lg:h-[580px] xl:h-[620px] max-h-[calc(100dvh-180px)]'
        }`}
      >
        <div className="flex-1 min-w-0 h-full overflow-hidden p-2.5 sm:p-3 flex flex-col gap-2.5">
          {connState === 'connecting' ? (
            <div className="flex-1 flex flex-col items-center justify-center gap-3 text-slate-300">
              <div className="w-9 h-9 rounded-full border-2 border-blue-400 border-t-transparent animate-spin" />
              <p className="text-sm font-semibold">جاري الاتصال بقاعة LiveKit Cloud...</p>
            </div>
          ) : connState === 'error' ? (
            <div className="flex-1 flex flex-col items-center justify-center gap-3 text-center px-4">
              <p className="text-sm font-bold text-red-400">تعذر الدخول إلى غرفة LiveKit Cloud</p>
              {errorText && <p className="text-xs text-slate-400 max-w-md">{errorText}</p>}
              <button
                type="button"
                onClick={handleLeave}
                className="rounded-lg bg-slate-800 px-4 py-2 text-xs font-semibold text-white cursor-pointer"
              >
                إغلاق
              </button>
            </div>
          ) : screenTiles.length > 0 ? (
            <>
              <div className="flex-1 min-h-0 w-full flex gap-2.5">
                {screenTiles.map((st) => (
                  <MediaTile key={st.key} tile={st} />
                ))}
              </div>
              {camTiles.length > 0 && (
                <div className="h-[88px] sm:h-[108px] shrink-0 flex items-center gap-2 overflow-x-auto pb-0.5">
                  {camTiles.map((ct) => (
                    <MediaTile key={ct.key} tile={ct} compact />
                  ))}
                </div>
              )}
            </>
          ) : (
            <div className={`grid w-full h-full min-h-0 gap-2.5 ${camGridClass}`}>
              {camTiles.map((ct) => (
                <MediaTile key={ct.key} tile={ct} />
              ))}
            </div>
          )}
        </div>

        {sidePanel && onPanelChange && (
          <MeetingSidePanel
            {...sidePanel}
            participants={mergedParticipants}
            activeTab={activePanel}
            onClose={() => onPanelChange(null)}
            onSwitchTab={(tab) => onPanelChange(tab)}
          />
        )}
      </div>

      {/* Bottom Controls */}
      <div className="flex flex-wrap items-center justify-center gap-2 sm:gap-3 px-4 py-3 bg-slate-900 border-t border-slate-800 shrink-0">
        <button
          type="button"
          onClick={() => void toggleMic()}
          disabled={connState !== 'connected'}
          className={`inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-bold transition-colors cursor-pointer disabled:opacity-40 ${
            !canMic
              ? 'bg-slate-800 text-slate-500'
              : micOn
                ? 'bg-slate-700 hover:bg-slate-600 text-white'
                : 'bg-red-600/90 hover:bg-red-600 text-white'
          }`}
        >
          {micOn ? <Mic className="w-4 h-4" /> : <MicOff className="w-4 h-4" />}
          {micOn ? 'كتم المايك' : canMic ? 'تشغيل المايك' : 'المايك مكتوم'}
        </button>

        <button
          type="button"
          onClick={() => void toggleCam()}
          disabled={connState !== 'connected'}
          className={`inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-bold transition-colors cursor-pointer disabled:opacity-40 ${
            !canCam
              ? 'bg-slate-800 text-slate-500'
              : camOn
                ? 'bg-slate-700 hover:bg-slate-600 text-white'
                : 'bg-slate-800 hover:bg-slate-700 text-slate-200'
          }`}
        >
          {camOn ? <Video className="w-4 h-4" /> : <VideoOff className="w-4 h-4" />}
          {camOn ? 'إغلاق الكاميرا' : canCam ? 'تشغيل الكاميرا' : 'الكاميرا مغلقة'}
        </button>

        <button
          type="button"
          onClick={() => void toggleScreen()}
          disabled={connState !== 'connected' || screenBusy}
          className={`inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-bold transition-colors cursor-pointer disabled:opacity-40 ${
            !canScreen
              ? 'bg-slate-800 text-slate-500'
              : screenOn
                ? 'bg-[#0B57D0] hover:bg-[#0842A0] text-white'
                : 'bg-slate-800 hover:bg-slate-700 text-slate-200'
          }`}
        >
          {screenOn ? <MonitorOff className="w-4 h-4" /> : <Monitor className="w-4 h-4" />}
          {screenBusy ? 'جاري التحضير...' : screenOn ? 'إيقاف المشاركة' : canScreen ? 'مشاركة الشاشة' : 'للمضيف فقط'}
        </button>

        {sidePanel && onPanelChange && (
          <>
            <button
              type="button"
              onClick={() => onPanelChange(activePanel === 'hands' ? null : 'hands')}
              className={`relative inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-bold transition-colors cursor-pointer ${
                activePanel === 'hands'
                  ? 'bg-amber-500 text-slate-950'
                  : sidePanel.myHandRaised
                    ? 'bg-amber-500/90 hover:bg-amber-500 text-slate-950'
                    : 'bg-slate-800 hover:bg-slate-700 text-slate-200'
              }`}
            >
              <Hand className="w-4 h-4" />
              <span>{sidePanel.myHandRaised ? 'يدي مرفوعة' : 'رفع اليد'}</span>
              {sidePanel.raisedHands.length > 0 && (
                <span
                  className={`inline-flex h-4.5 min-w-4.5 items-center justify-center rounded-full px-1 text-[10px] font-bold font-mono ${
                    activePanel === 'hands' || sidePanel.myHandRaised
                      ? 'bg-slate-950/25 text-slate-950'
                      : 'bg-amber-500 text-slate-950 animate-pulse'
                  }`}
                >
                  {sidePanel.raisedHands.length}
                </span>
              )}
            </button>

            <button
              type="button"
              onClick={() => onPanelChange(activePanel === 'chat' ? null : 'chat')}
              className={`relative inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-bold transition-colors cursor-pointer ${
                activePanel === 'chat'
                  ? 'bg-[#0B57D0] text-white'
                  : 'bg-slate-800 hover:bg-slate-700 text-slate-200'
              }`}
            >
              <MessageSquare className="w-4 h-4" />
              <span>شات الميتنج</span>
              {activePanel !== 'chat' && sidePanel.unreadChatCount > 0 && (
                <span className="inline-flex h-4.5 min-w-4.5 items-center justify-center rounded-full bg-red-600 px-1 text-[10px] font-bold font-mono text-white animate-pulse">
                  {sidePanel.unreadChatCount > 99 ? '99+' : sidePanel.unreadChatCount}
                </span>
              )}
            </button>
          </>
        )}

        <button
          type="button"
          onClick={handleLeave}
          className="inline-flex items-center gap-1.5 rounded-xl bg-red-600 hover:bg-red-700 px-4 py-2 text-xs font-bold text-white cursor-pointer"
        >
          <PhoneOff className="w-4 h-4" />
          مغادرة الحصة
        </button>
      </div>
    </div>
  );
};
