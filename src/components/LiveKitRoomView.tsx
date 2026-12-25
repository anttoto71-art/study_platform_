import React, {useCallback, useEffect, useRef, useState} from 'react';
import {
  Camera,
  ExternalLink,
  FileText,
  Hand,
  ImagePlus,
  Maximize2,
  MessageSquare,
  Mic,
  MicOff,
  Minimize2,
  Monitor,
  MonitorOff,
  PenTool,
  PhoneOff,
  RefreshCw,
  ShieldCheck,
  Smartphone,
  Users,
  Video,
  VideoOff,
  X,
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
import {MeetingWhiteboard} from './MeetingWhiteboard';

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
  isMirrored?: boolean;
  isScreenShare: boolean;
  isTrackMuted?: boolean;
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
    const tryPlay = () => {
      void el.play().catch(() => {});
    };
    tryPlay();
    el.addEventListener('loadedmetadata', tryPlay);
    return () => {
      el.removeEventListener('loadedmetadata', tryPlay);
      track.detach(el);
    };
  }, [tile.videoTrack]);

  // Keep remote screen share video playing smoothly whenever it unmutes or resumes frames
  useEffect(() => {
    if (!tile.isScreenShare || tile.isTrackMuted) return;
    const el = videoRef.current;
    if (el && el.paused) {
      void el.play().catch(() => {});
    }
  }, [tile.isScreenShare, tile.isTrackMuted]);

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
            tile.isMirrored ? '-scale-x-100' : ''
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
  localFallback: {isHost: boolean; role: MeetingParticipantRole; avatarUrl?: string; camFacing: 'user' | 'environment'},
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
    // CRITICAL: Never hide an active screen share just because isMuted flips true when a mobile
    // presenter stops touching/moving the screen for a few seconds. Keep it visible until ended/unpublished.
    const screenEnded = screenPub?.track?.mediaStreamTrack?.readyState === 'ended';
    const screenTrack = screenPub?.track && !screenEnded ? screenPub.track : null;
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
        isMirrored: false,
        isScreenShare: true,
        isTrackMuted: Boolean(screenPub?.isMuted),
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
      isMirrored: isLocal && localFallback.camFacing === 'user',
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
  const rearCamScreenTrackRef = useRef<LocalVideoTrack | null>(null);
  const whiteboardTrackRef = useRef<LocalVideoTrack | null>(null);
  const whiteboardKeepAliveRef = useRef<number | null>(null);
  const wakeLockRef = useRef<{release: () => Promise<void>} | null>(null);
  const imagePickerRef = useRef<HTMLInputElement | null>(null);
  const pdfPickerRef = useRef<HTMLInputElement | null>(null);
  const cameraSnapRef = useRef<HTMLInputElement | null>(null);
  const camFacingRef = useRef<'user' | 'environment'>('user');
  const onLiveChatDataRef = useRef(onLiveChatData);
  onLiveChatDataRef.current = onLiveChatData;

  const ua = typeof navigator !== 'undefined' ? navigator.userAgent : '';
  const isIOSDevice =
    typeof navigator !== 'undefined' &&
    (/iPhone|iPad|iPod/i.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1));
  const isAndroidDevice = /Android/i.test(ua);
  const isInAppWebView = /FBAN|FBAV|Instagram|Telegram|WhatsApp|Line\/|Twitter|\bwv\b/i.test(ua);
  const isMobileDevice =
    isIOSDevice || isAndroidDevice || /Mobile/i.test(ua);
  const supportsDisplayMedia =
    typeof navigator !== 'undefined' &&
    Boolean(navigator.mediaDevices) &&
    typeof navigator.mediaDevices.getDisplayMedia === 'function';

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
  const [camFacing, setCamFacing] = useState<'user' | 'environment'>('user');
  const [screenOn, setScreenOn] = useState(false);
  const [rearCamScreenOn, setRearCamScreenOn] = useState(false);
  const [screenBusy, setScreenBusy] = useState(false);
  const [shareMenuOpen, setShareMenuOpen] = useState(false);
  const [whiteboardOpen, setWhiteboardOpen] = useState(false);
  const [initialBoardFiles, setInitialBoardFiles] = useState<File[] | null>(null);
  const [expanded, setExpanded] = useState(false);
  const [permNotice, setPermNotice] = useState<string | null>(null);
  const [showOpenStandalone, setShowOpenStandalone] = useState(false);

  const canMic = isHost || allowStudentMic;
  const canCam = isHost || allowStudentCamera;
  const canScreen = isHost || allowStudentScreenShare;

  camFacingRef.current = camFacing;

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
    const snap = buildRoomSnapshot(r, {
      isHost,
      role: resolvedLocalRole,
      avatarUrl: localAvatarUrl,
      camFacing: camFacingRef.current,
    });
    setTiles(snap.tiles);
    setRoomParticipants(snap.participants);
    const lp: LocalParticipant = r.localParticipant;
    setMicOn(lp.isMicrophoneEnabled);
    setCamOn(lp.isCameraEnabled);
    const localScreenPub = lp.getTrackPublication(Track.Source.ScreenShare) as TrackPublication | undefined;
    const localScreenAlive = Boolean(
      localScreenPub?.track && localScreenPub.track.mediaStreamTrack?.readyState !== 'ended',
    );
    setScreenOn(
      localScreenAlive ||
        Boolean(whiteboardTrackRef.current) ||
        Boolean(rawScreenTrackRef.current) ||
        Boolean(rearCamScreenTrackRef.current),
    );
    setRearCamScreenOn(Boolean(rearCamScreenTrackRef.current));
  }, [isHost, resolvedLocalRole, localAvatarUrl]);

  // Screen Wake Lock while sharing so mobile screens don't dim/lock and drop the share
  const acquireWakeLock = useCallback(async () => {
    try {
      const nav = navigator as Navigator & {
        wakeLock?: {request: (type: 'screen') => Promise<{release: () => Promise<void>}>};
      };
      if (!nav.wakeLock || wakeLockRef.current) return;
      wakeLockRef.current = await nav.wakeLock.request('screen');
    } catch {
      // Ignored on unsupported browsers or restricted contexts
    }
  }, []);

  const releaseWakeLock = useCallback(() => {
    const wl = wakeLockRef.current;
    wakeLockRef.current = null;
    if (wl) {
      void wl.release().catch(() => {});
    }
  }, []);

  const isAnyLocalShareActive = screenOn || whiteboardOpen || rearCamScreenOn;
  useEffect(() => {
    if (!isAnyLocalShareActive) {
      releaseWakeLock();
      return;
    }
    void acquireWakeLock();
    const onVis = () => {
      if (document.visibilityState === 'visible') {
        void acquireWakeLock();
      }
    };
    document.addEventListener('visibilitychange', onVis);
    return () => {
      document.removeEventListener('visibilitychange', onVis);
    };
  }, [isAnyLocalShareActive, acquireWakeLock, releaseWakeLock]);

  useEffect(() => {
    let disposed = false;
    // Disable adaptiveStream & dynacast so mobile/static screen shares are never paused or hidden
    const room = new Room({
      adaptiveStream: false,
      dynacast: false,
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
      if (whiteboardKeepAliveRef.current !== null) {
        window.clearInterval(whiteboardKeepAliveRef.current);
        whiteboardKeepAliveRef.current = null;
      }
      if (whiteboardTrackRef.current) {
        whiteboardTrackRef.current.stop();
        whiteboardTrackRef.current = null;
      }
      if (rawScreenTrackRef.current) {
        rawScreenTrackRef.current.stop();
        rawScreenTrackRef.current = null;
      }
      if (rearCamScreenTrackRef.current) {
        rearCamScreenTrackRef.current.stop();
        rearCamScreenTrackRef.current = null;
      }
      releaseWakeLock();
      roomRef.current = null;
      void room.disconnect();
    };
  }, [url, token, isHost, refreshView, onLeave, onError, onRegisterDataSender, releaseWakeLock]);

  const publishScreenLocalTrack = useCallback(
    async (localTrack: LocalVideoTrack) => {
      const r = roomRef.current;
      if (!r) throw new Error('الغرفة غير متصلة حاليًا.');
      try {
        (localTrack.mediaStreamTrack as MediaStreamTrack & {contentHint?: string}).contentHint = 'detail';
      } catch {
        // ignore unsupported contentHint
      }
      const pubOptions = {
        source: Track.Source.ScreenShare,
        simulcast: false,
        videoEncoding: {maxBitrate: 1_500_000, maxFramerate: 15},
        degradationPreference: 'maintain-resolution' as const,
      };
      const tryPublish = async () => {
        await r.localParticipant.publishTrack(localTrack, pubOptions);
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
    },
    [sessionId],
  );

  const stopRearCamScreenShare = useCallback(async () => {
    const track = rearCamScreenTrackRef.current;
    rearCamScreenTrackRef.current = null;
    const r = roomRef.current;
    if (track) {
      if (r) {
        await r.localParticipant.unpublishTrack(track, true).catch(() => {});
      }
      track.stop();
    }
    setRearCamScreenOn(false);
    refreshView();
  }, [refreshView]);

  const stopWhiteboardShare = useCallback(async () => {
    if (whiteboardKeepAliveRef.current !== null) {
      window.clearInterval(whiteboardKeepAliveRef.current);
      whiteboardKeepAliveRef.current = null;
    }
    const track = whiteboardTrackRef.current;
    whiteboardTrackRef.current = null;
    const r = roomRef.current;
    if (track) {
      if (r) {
        await r.localParticipant.unpublishTrack(track, true).catch(() => {});
      }
      track.stop();
    }
    setWhiteboardOpen(false);
    setInitialBoardFiles(null);
    refreshView();
  }, [refreshView]);

  const handleWhiteboardCanvasReady = useCallback(
    async (canvas: HTMLCanvasElement) => {
      const r = roomRef.current;
      if (!r || !canScreen) return;
      try {
        if (typeof canvas.captureStream !== 'function') {
          setPermNotice('متصفحك لا يدعم بث السبورة مباشرة.');
          setWhiteboardOpen(false);
          return;
        }
        // Stop any existing screen share track cleanly before publishing whiteboard
        if (rawScreenTrackRef.current) {
          await r.localParticipant.unpublishTrack(rawScreenTrackRef.current, true).catch(() => {});
          rawScreenTrackRef.current.stop();
          rawScreenTrackRef.current = null;
        }
        if (rearCamScreenTrackRef.current) {
          await stopRearCamScreenShare();
        }
        if (r.localParticipant.isScreenShareEnabled) {
          await r.localParticipant.setScreenShareEnabled(false).catch(() => {});
        }

        const stream = canvas.captureStream(15);
        const videoTrack = stream.getVideoTracks()[0];
        if (!videoTrack) {
          throw new Error('لم يتم التقاط مسار السبورة.');
        }

        const localTrack = new LocalVideoTrack(videoTrack, undefined, false);
        localTrack.source = Track.Source.ScreenShare;
        await publishScreenLocalTrack(localTrack);

        whiteboardTrackRef.current = localTrack;
        // Keep-alive requestFrame alongside MeetingWhiteboard's invisible pixel heartbeat
        if (whiteboardKeepAliveRef.current !== null) {
          window.clearInterval(whiteboardKeepAliveRef.current);
        }
        whiteboardKeepAliveRef.current = window.setInterval(() => {
          const cap = videoTrack as MediaStreamTrack & {requestFrame?: () => void};
          if (typeof cap.requestFrame === 'function') {
            try {
              cap.requestFrame();
            } catch {
              // ignore
            }
          }
        }, 350);

        refreshView();
      } catch (err) {
        console.warn('Whiteboard stream publish failed:', err);
        setWhiteboardOpen(false);
        setInitialBoardFiles(null);
        setPermNotice(
          'تعذر بث السبورة حاليًا — تأكد من تفعيل صلاحية مشاركة الشاشة من المضيف أو استخدم «بث الكاميرا الخلفية كشاشة رئيسية».',
        );
      }
    },
    [canScreen, publishScreenLocalTrack, refreshView, stopRearCamScreenShare],
  );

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
    if (!allowStudentScreenShare && (lp.isScreenShareEnabled || whiteboardOpen || rearCamScreenOn || rawScreenTrackRef.current)) {
      if (whiteboardOpen) {
        void stopWhiteboardShare();
      } else if (rearCamScreenTrackRef.current) {
        void stopRearCamScreenShare();
      } else if (rawScreenTrackRef.current) {
        const raw = rawScreenTrackRef.current;
        rawScreenTrackRef.current = null;
        void lp.unpublishTrack(raw, true).catch(() => {});
        raw.stop();
        refreshView();
      } else {
        void lp.setScreenShareEnabled(false).then(refreshView).catch(() => {});
      }
      setPermNotice('قام مضيف الحصة بقصر مشاركة الشاشة على المضيف حاليًا.');
    }
    if (sessionId) {
      void authedFetch('/api/live/sync-permissions', {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({sessionId}),
      }).catch(() => {});
    }
  }, [
    sessionId,
    allowStudentMic,
    allowStudentCamera,
    allowStudentScreenShare,
    isHost,
    connState,
    whiteboardOpen,
    rearCamScreenOn,
    stopWhiteboardShare,
    stopRearCamScreenShare,
    refreshView,
  ]);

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

  const toggleCam = async (overrideFacing?: 'user' | 'environment') => {
    const r = roomRef.current;
    if (!r) return;
    if (!canCam) {
      setPermNotice('الكاميرا مغلقة للطلاب حاليًا من قِبل مضيف الحصة.');
      return;
    }
    setPermNotice(null);
    const targetFacing = overrideFacing || camFacingRef.current;
    try {
      if (overrideFacing) {
        if (camOn) {
          await r.localParticipant.setCameraEnabled(false).catch(() => {});
        }
        camFacingRef.current = targetFacing;
        setCamFacing(targetFacing);
        await r.localParticipant.setCameraEnabled(true, {facingMode: targetFacing});
      } else if (camOn) {
        await r.localParticipant.setCameraEnabled(false);
      } else {
        await r.localParticipant.setCameraEnabled(true, {facingMode: targetFacing});
      }
      refreshView();
    } catch {
      setPermNotice('تعذر فتح الكاميرا — تأكد من السماح للمتصفح باستخدام الكاميرا.');
    }
  };

  const flipCamera = () => {
    const nextFacing: 'user' | 'environment' = camFacingRef.current === 'user' ? 'environment' : 'user';
    void toggleCam(nextFacing);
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

  const startRearCameraScreenShare = async () => {
    const r = roomRef.current;
    if (!r || screenBusy) return;
    setShareMenuOpen(false);
    setPermNotice(null);

    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      setPermNotice('تعذر الوصول للكاميرا من هذا المتصفح.');
      return;
    }

    setScreenBusy(true);
    let capturedTrack: MediaStreamTrack | null = null;
    try {
      // Stop conflicting shares and free single-camera hardware on phones if needed
      if (whiteboardOpen) await stopWhiteboardShare();
      if (rawScreenTrackRef.current) {
        await r.localParticipant.unpublishTrack(rawScreenTrackRef.current, true).catch(() => {});
        rawScreenTrackRef.current.stop();
        rawScreenTrackRef.current = null;
      }
      if (rearCamScreenTrackRef.current) {
        await stopRearCamScreenShare();
      }
      if (r.localParticipant.isCameraEnabled) {
        await r.localParticipant.setCameraEnabled(false).catch(() => {});
      }

      const stream = await navigator.mediaDevices
        .getUserMedia({
          video: {facingMode: {ideal: 'environment'}, width: {ideal: 1280}, height: {ideal: 720}},
          audio: false,
        })
        .catch(() => navigator.mediaDevices.getUserMedia({video: true, audio: false}));

      capturedTrack = stream.getVideoTracks()[0] || null;
      if (!capturedTrack) {
        throw new Error('لم يتم التقاط صورة من الكاميرا الخلفية.');
      }

      const localTrack = new LocalVideoTrack(capturedTrack, undefined, false);
      localTrack.source = Track.Source.ScreenShare;
      await publishScreenLocalTrack(localTrack);

      rearCamScreenTrackRef.current = localTrack;
      setRearCamScreenOn(true);
      capturedTrack.onended = () => {
        if (rearCamScreenTrackRef.current === localTrack) {
          rearCamScreenTrackRef.current = null;
        }
        setRearCamScreenOn(false);
        void r.localParticipant.unpublishTrack(localTrack, true).catch(() => {});
        localTrack.stop();
        refreshView();
      };
      refreshView();
    } catch (err) {
      if (capturedTrack) capturedTrack.stop();
      console.warn('Rear camera screen share failed:', err);
      setPermNotice('تعذر بث الكاميرا الخلفية — تأكد من منح المتصفح إذن الكاميرا وحاول مرة أخرى.');
    } finally {
      setScreenBusy(false);
    }
  };

  const startNativeScreenShare = async () => {
    const r = roomRef.current;
    if (!r || screenBusy) return;
    setShareMenuOpen(false);
    setPermNotice(null);
    setShowOpenStandalone(false);

    if (typeof window !== 'undefined' && !window.isSecureContext) {
      setPermNotice('مشاركة الشاشة تتطلب اتصالًا آمنًا (HTTPS). افتح المنصة عبر رابط الموقع الرسمي.');
      return;
    }

    if (!supportsDisplayMedia) {
      setShareMenuOpen(true);
      return;
    }

    setScreenBusy(true);
    let capturedTrack: MediaStreamTrack | null = null;
    try {
      if (whiteboardOpen) await stopWhiteboardShare();
      if (rearCamScreenTrackRef.current) await stopRearCamScreenShare();

      // Use direct minimal getDisplayMedia constraints (avoids desktop-only OverconstrainedError on Android Chrome)
      // and publish with simulcast: false + maintain-resolution so static mobile screens never drop.
      let stream: MediaStream;
      if (isMobileDevice) {
        stream = await navigator.mediaDevices
          .getDisplayMedia({video: {frameRate: {ideal: 15, max: 24}}, audio: false})
          .catch((e) => {
            const name = e && typeof e === 'object' && 'name' in e ? String((e as {name?: unknown}).name) : '';
            if (name === 'OverconstrainedError' || name === 'TypeError') {
              return navigator.mediaDevices.getDisplayMedia({video: true, audio: false});
            }
            throw e;
          });
      } else {
        stream = await navigator.mediaDevices.getDisplayMedia({video: true, audio: false});
      }

      capturedTrack = stream.getVideoTracks()[0] || null;
      if (!capturedTrack) {
        throw new Error('لم يتم التقاط مسار فيديو للشاشة.');
      }

      const localTrack = new LocalVideoTrack(capturedTrack, undefined, false);
      localTrack.source = Track.Source.ScreenShare;
      await publishScreenLocalTrack(localTrack);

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
    } catch (firstErr) {
      if (capturedTrack) capturedTrack.stop();
      const firstName =
        firstErr && typeof firstErr === 'object' && 'name' in firstErr
          ? String((firstErr as {name?: unknown}).name || '')
          : '';
      console.warn('Screen share failed:', firstErr);
      if (isInIframe && firstName === 'NotAllowedError') {
        setShowOpenStandalone(true);
      }
      setPermNotice(explainScreenShareError(firstErr));
    } finally {
      setScreenBusy(false);
    }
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

    if (whiteboardOpen || screenOn || rearCamScreenOn) {
      setScreenBusy(true);
      try {
        if (whiteboardOpen) {
          await stopWhiteboardShare();
        }
        if (rearCamScreenTrackRef.current) {
          await stopRearCamScreenShare();
        }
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

    // On phones (Android/iOS) or browsers without getDisplayMedia, show the complete share menu
    if (isMobileDevice || !supportsDisplayMedia) {
      setShareMenuOpen((prev) => !prev);
      return;
    }

    await startNativeScreenShare();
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
            <>
              <button
                type="button"
                onClick={() => onPanelChange(activePanel === 'participants' ? null : 'participants')}
                title="عرض المشاركين"
                aria-label="عرض المشاركين"
                className={`inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] font-bold transition-colors cursor-pointer ${
                  activePanel === 'participants'
                    ? 'bg-emerald-600 text-white'
                    : 'bg-slate-800 hover:bg-slate-700 text-slate-200'
                }`}
              >
                <Users className="w-3.5 h-3.5" />
                <span className="font-mono tabular-nums">{participantCount}</span>
              </button>

              <button
                type="button"
                onClick={() => onPanelChange(activePanel === 'hands' ? null : 'hands')}
                title={sidePanel.myHandRaised ? 'يدي مرفوعة (عرض طابور رفع اليد)' : 'رفع اليد'}
                aria-label="رفع اليد"
                className={`relative inline-flex h-7 w-7 items-center justify-center rounded-lg transition-colors cursor-pointer ${
                  activePanel === 'hands' || sidePanel.myHandRaised
                    ? 'bg-amber-500 text-slate-950'
                    : 'bg-slate-800 hover:bg-slate-700 text-slate-200'
                }`}
              >
                <Hand className="w-3.5 h-3.5" />
                {sidePanel.raisedHands.length > 0 && (
                  <span
                    className={`absolute -top-1.5 -left-1.5 inline-flex h-4 min-w-4 items-center justify-center rounded-full px-1 text-[9.5px] font-bold font-mono ${
                      activePanel === 'hands' || sidePanel.myHandRaised
                        ? 'bg-slate-950 text-amber-300 ring-1 ring-amber-400'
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
                title="شات الميتنج"
                aria-label="شات الميتنج"
                className={`relative inline-flex h-7 w-7 items-center justify-center rounded-lg transition-colors cursor-pointer ${
                  activePanel === 'chat'
                    ? 'bg-[#0B57D0] text-white'
                    : 'bg-slate-800 hover:bg-slate-700 text-slate-200'
                }`}
              >
                <MessageSquare className="w-3.5 h-3.5" />
                {activePanel !== 'chat' && sidePanel.unreadChatCount > 0 && (
                  <span className="absolute -top-1.5 -left-1.5 inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-red-600 px-1 text-[9.5px] font-bold font-mono text-white animate-pulse">
                    {sidePanel.unreadChatCount > 99 ? '99+' : sidePanel.unreadChatCount}
                  </span>
                )}
              </button>
            </>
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
          ) : whiteboardOpen ? (
            <div className="flex-1 min-h-0 w-full flex flex-col rounded-xl overflow-hidden border border-slate-700">
              <MeetingWhiteboard
                initialFiles={initialBoardFiles}
                onClearInitialFiles={() => setInitialBoardFiles(null)}
                onCanvasReady={(canvas) => void handleWhiteboardCanvasReady(canvas)}
                onStop={() => void stopWhiteboardShare()}
              />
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

        {/* Hidden file pickers for images, PDF, and direct camera snapshot */}
        <input
          ref={imagePickerRef}
          type="file"
          accept="image/*"
          multiple
          className="hidden"
          onChange={(e) => {
            const files = e.target.files ? Array.from(e.target.files) : [];
            e.target.value = '';
            if (files.length === 0) return;
            setInitialBoardFiles(files);
            setShareMenuOpen(false);
            setWhiteboardOpen(true);
          }}
        />
        <input
          ref={pdfPickerRef}
          type="file"
          accept="application/pdf,.pdf"
          className="hidden"
          onChange={(e) => {
            const files = e.target.files ? Array.from(e.target.files) : [];
            e.target.value = '';
            if (files.length === 0) return;
            setInitialBoardFiles(files);
            setShareMenuOpen(false);
            setWhiteboardOpen(true);
          }}
        />
        <input
          ref={cameraSnapRef}
          type="file"
          accept="image/*"
          capture="environment"
          className="hidden"
          onChange={(e) => {
            const files = e.target.files ? Array.from(e.target.files) : [];
            e.target.value = '';
            if (files.length === 0) return;
            setInitialBoardFiles(files);
            setShareMenuOpen(false);
            setWhiteboardOpen(true);
          }}
        />

        {/* Mobile / Unsupported-Browser Share Options Overlay */}
        {shareMenuOpen && (
          <div className="absolute inset-0 z-40 flex items-center justify-center bg-black/70 backdrop-blur-[2px] p-3 sm:p-4 overflow-y-auto">
            <div className="w-full max-w-sm rounded-2xl border border-slate-700 bg-slate-900 text-white shadow-2xl p-4 space-y-2.5 max-h-full overflow-y-auto">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <h3 className="text-sm font-extrabold">خيارات المشاركة من الهاتف</h3>
                  <p className="text-[11px] text-slate-400 mt-0.5 leading-relaxed">
                    {supportsDisplayMedia && !isIOSDevice
                      ? 'يمكنك مشاركة شاشة هاتفك مباشرة أو اختيار طريقة شرح تفاعلية لا تتوقف عند رفع اليد:'
                      : 'اختر أي طريقة لمشاركة شرحك مباشرة وتبقى ظاهرة للجميع بشكل مستمر:'}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setShareMenuOpen(false)}
                  aria-label="إغلاق"
                  className="inline-flex h-7 w-7 items-center justify-center rounded-lg text-slate-400 hover:bg-slate-800 hover:text-white cursor-pointer shrink-0"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <div className="space-y-2">
                {supportsDisplayMedia && !isInIframe && (
                  <button
                    type="button"
                    onClick={() => void startNativeScreenShare()}
                    className="w-full flex items-center gap-3 rounded-xl border border-blue-400/60 bg-[#0B57D0] hover:bg-[#0842A0] px-3 py-2.5 text-right cursor-pointer transition-colors"
                  >
                    <span className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-white/15 text-white">
                      <Smartphone className="w-4 h-4" />
                    </span>
                    <div className="min-w-0">
                      <div className="text-xs font-bold text-white">مشاركة شاشة الهاتف مباشرة</div>
                      <div className="text-[11px] text-blue-100">يعرض شاشتك الكاملة للجميع (Android Chrome/Edge)</div>
                    </div>
                  </button>
                )}

                <button
                  type="button"
                  onClick={() => pdfPickerRef.current?.click()}
                  className="w-full flex items-center gap-3 rounded-xl border border-indigo-500/45 bg-indigo-500/15 hover:bg-indigo-500/25 px-3 py-2.5 text-right cursor-pointer transition-colors"
                >
                  <span className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-indigo-600 text-white">
                    <FileText className="w-4 h-4" />
                  </span>
                  <div className="min-w-0">
                    <div className="text-xs font-bold text-white">عرض ملف PDF أو ملزمة</div>
                    <div className="text-[11px] text-slate-300">افتح أي ملف PDF واقلب الصفحات واكتب عليه مباشرة</div>
                  </div>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setShareMenuOpen(false);
                    setInitialBoardFiles(null);
                    setWhiteboardOpen(true);
                  }}
                  className="w-full flex items-center gap-3 rounded-xl border border-blue-500/40 bg-blue-500/15 hover:bg-blue-500/25 px-3 py-2.5 text-right cursor-pointer transition-colors"
                >
                  <span className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-[#0B57D0] text-white">
                    <PenTool className="w-4 h-4" />
                  </span>
                  <div className="min-w-0">
                    <div className="text-xs font-bold text-white">السبورة التفاعلية</div>
                    <div className="text-[11px] text-slate-300">ارسم واكتب مباشرة وتبقى ظاهرة باستمرار</div>
                  </div>
                </button>

                <button
                  type="button"
                  onClick={() => imagePickerRef.current?.click()}
                  className="w-full flex items-center gap-3 rounded-xl border border-emerald-500/40 bg-emerald-500/15 hover:bg-emerald-500/25 px-3 py-2.5 text-right cursor-pointer transition-colors"
                >
                  <span className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-emerald-600 text-white">
                    <ImagePlus className="w-4 h-4" />
                  </span>
                  <div className="min-w-0">
                    <div className="text-xs font-bold text-white">عرض صور أو صفحات كتاب</div>
                    <div className="text-[11px] text-slate-300">اختر صورًا متعددة من الهاتف واكتب عليها</div>
                  </div>
                </button>

                <button
                  type="button"
                  onClick={() => cameraSnapRef.current?.click()}
                  className="w-full flex items-center gap-3 rounded-xl border border-cyan-500/40 bg-cyan-500/15 hover:bg-cyan-500/25 px-3 py-2.5 text-right cursor-pointer transition-colors"
                >
                  <span className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-cyan-600 text-white">
                    <Camera className="w-4 h-4" />
                  </span>
                  <div className="min-w-0">
                    <div className="text-xs font-bold text-white">تصوير صفحة كتاب بالكاميرا</div>
                    <div className="text-[11px] text-slate-300">صوّر الصفحة فورًا واشرح واكتب فوقها مباشرة</div>
                  </div>
                </button>

                <button
                  type="button"
                  onClick={() => void startRearCameraScreenShare()}
                  className="w-full flex items-center gap-3 rounded-xl border border-amber-500/40 bg-amber-500/15 hover:bg-amber-500/25 px-3 py-2.5 text-right cursor-pointer transition-colors"
                >
                  <span className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-amber-500 text-slate-950">
                    <Video className="w-4 h-4" />
                  </span>
                  <div className="min-w-0">
                    <div className="text-xs font-bold text-white">بث الكاميرا الخلفية كشاشة رئيسية</div>
                    <div className="text-[11px] text-slate-300">تظهر كبيرة للجميع لتصوير الدفتر أو الكتاب (بدون عكس)</div>
                  </div>
                </button>
              </div>

              {(isIOSDevice || !supportsDisplayMedia || isInAppWebView || isInIframe) && (
                <div className="rounded-xl border border-slate-700/80 bg-slate-800/70 px-3 py-2 text-[10.5px] leading-relaxed text-slate-300 space-y-1.5">
                  {isInIframe && typeof window !== 'undefined' && (
                    <a
                      href={window.location.href}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg bg-amber-400 px-3 py-1.5 text-[11px] font-bold text-slate-950 hover:bg-amber-300"
                    >
                      <ExternalLink className="w-3.5 h-3.5" />
                      فتح في نافذة مستقلة لمشاركة الشاشة الكاملة
                    </a>
                  )}
                  {isIOSDevice ? (
                    <p>
                      ملاحظة iPhone/iPad: يمنع نظام Apple التقاط شاشة الجهاز الكاملة من المتصفح، لذلك تعمل خيارات الـ PDF والسبورة والصور وبث الكاميرا الخلفية كشاشة رئيسية فورًا وبثبات كامل.
                    </p>
                  ) : isInAppWebView ? (
                    <p>
                      أنت داخل متصفح تطبيق داخلي (مثل واتساب/فيسبوك) الذي يمنع مشاركة الشاشة. افتح الرابط في Chrome لمشاركة الشاشة الكاملة، أو استخدم الخيارات بالأعلى الآن.
                    </p>
                  ) : !supportsDisplayMedia ? (
                    <p>
                      هذا المتصفح لا يدعم التقاط شاشة الجهاز مباشرة. افتح الرابط في Chrome أو Edge لمشاركة الشاشة الكاملة، أو استخدم الخيارات بالأعلى فورًا.
                    </p>
                  ) : null}
                </div>
              )}
            </div>
          </div>
        )}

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

        {camOn && isMobileDevice && (
          <button
            type="button"
            onClick={flipCamera}
            disabled={connState !== 'connected'}
            title={camFacing === 'user' ? 'التبديل للكاميرا الخلفية' : 'التبديل للكاميرا الأمامية'}
            className="inline-flex items-center gap-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 px-3 py-2 text-xs font-bold text-slate-200 cursor-pointer disabled:opacity-40"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            <span>{camFacing === 'user' ? 'خلفية' : 'أمامية'}</span>
          </button>
        )}

        <button
          type="button"
          onClick={() => void toggleScreen()}
          disabled={connState !== 'connected' || screenBusy}
          className={`inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-bold transition-colors cursor-pointer disabled:opacity-40 ${
            !canScreen
              ? 'bg-slate-800 text-slate-500'
              : whiteboardOpen || screenOn || rearCamScreenOn
                ? 'bg-[#0B57D0] hover:bg-[#0842A0] text-white'
                : 'bg-slate-800 hover:bg-slate-700 text-slate-200'
          }`}
        >
          {whiteboardOpen || screenOn || rearCamScreenOn ? (
            <MonitorOff className="w-4 h-4" />
          ) : (
            <Monitor className="w-4 h-4" />
          )}
          {screenBusy
            ? 'جاري التحضير...'
            : whiteboardOpen
              ? 'إيقاف السبورة'
              : rearCamScreenOn
                ? 'إيقاف بث الكاميرا'
                : screenOn
                  ? 'إيقاف المشاركة'
                  : canScreen
                    ? isMobileDevice || !supportsDisplayMedia
                      ? 'مشاركة من الهاتف'
                      : 'مشاركة الشاشة'
                    : 'للمضيف فقط'}
        </button>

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
