import React, {useCallback, useEffect, useRef, useState} from 'react';
import {
  Maximize2,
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
  Room,
  RoomEvent,
  Track,
  type LocalParticipant,
  type Participant,
  type RemoteParticipant,
  type TrackPublication,
} from 'livekit-client';
import {authedFetch} from '../lib/firebase';

export interface LiveKitRoomViewProps {
  sessionId?: string;
  url: string;
  token: string;
  title: string;
  displayName: string;
  isHost: boolean;
  allowStudentMic: boolean;
  allowStudentCamera: boolean;
  allowStudentScreenShare: boolean;
  onLeave: () => void;
  onError?: (message: string) => void;
}

interface ParticipantTileData {
  key: string;
  identity: string;
  name: string;
  isLocal: boolean;
  isScreenShare: boolean;
  isSpeaking: boolean;
  videoTrack: Track | null;
  audioTrack: Track | null;
  isMuted: boolean;
}

const MediaTile: React.FC<{tile: ParticipantTileData; isPrimary?: boolean}> = ({tile, isPrimary}) => {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);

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

  return (
    <div
      className={`relative overflow-hidden rounded-xl bg-slate-900 border transition-colors ${
        tile.isSpeaking ? 'border-emerald-400 ring-2 ring-emerald-400/40' : 'border-slate-700/80'
      } ${isPrimary ? 'col-span-full aspect-video max-h-[460px] mx-auto w-full' : 'aspect-video'}`}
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
        <div className="w-full h-full flex flex-col items-center justify-center gap-2 bg-slate-800 text-slate-300">
          <div className="w-12 h-12 rounded-full bg-slate-700 flex items-center justify-center text-lg font-extrabold text-white">
            {tile.name.trim().charAt(0) || 'م'}
          </div>
          <span className="text-xs font-semibold truncate max-w-[85%]">{tile.name}</span>
        </div>
      )}

      {!tile.isLocal && tile.audioTrack && <audio ref={audioRef} autoPlay />}

      <div className="absolute bottom-2 right-2 left-2 flex items-center justify-between gap-2 pointer-events-none">
        <span className="inline-flex items-center gap-1.5 rounded-lg bg-black/65 px-2.5 py-1 text-[11px] font-bold text-white backdrop-blur-sm truncate max-w-[80%]">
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

function buildTiles(room: Room | null): ParticipantTileData[] {
  if (!room) return [];
  const allParticipants: Participant[] = [
    room.localParticipant,
    ...Array.from(room.remoteParticipants.values()),
  ];

  const tiles: ParticipantTileData[] = [];
  for (const p of allParticipants) {
    const isLocal = p.identity === room.localParticipant.identity;
    const displayName = (p.name || p.identity || 'مشارك').trim();

    const camPub = p.getTrackPublication(Track.Source.Camera) as TrackPublication | undefined;
    const micPub = p.getTrackPublication(Track.Source.Microphone) as TrackPublication | undefined;
    const screenPub = p.getTrackPublication(Track.Source.ScreenShare) as TrackPublication | undefined;
    const screenAudioPub = p.getTrackPublication(Track.Source.ScreenShareAudio) as TrackPublication | undefined;

    const camTrack = camPub?.track && !camPub.isMuted ? camPub.track : null;
    const micTrack = micPub?.track && !micPub.isMuted ? micPub.track : null;
    const screenTrack = screenPub?.track && !screenPub.isMuted ? screenPub.track : null;
    const screenAudioTrack = screenAudioPub?.track && !screenAudioPub.isMuted ? screenAudioPub.track : null;

    if (screenTrack) {
      tiles.push({
        key: `${p.identity}-screen`,
        identity: p.identity,
        name: displayName,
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
      isLocal,
      isScreenShare: false,
      isSpeaking: p.isSpeaking,
      videoTrack: camTrack,
      audioTrack: micTrack,
      isMuted: !micTrack,
    });
  }
  return tiles;
}

export const LiveKitRoomView: React.FC<LiveKitRoomViewProps> = ({
  sessionId,
  url,
  token,
  title,
  isHost,
  allowStudentMic,
  allowStudentCamera,
  allowStudentScreenShare,
  onLeave,
  onError,
}) => {
  const wrapperRef = useRef<HTMLDivElement | null>(null);
  const roomRef = useRef<Room | null>(null);

  const [connState, setConnState] = useState<'connecting' | 'connected' | 'reconnecting' | 'error'>('connecting');
  const [errorText, setErrorText] = useState<string | null>(null);
  const [tiles, setTiles] = useState<ParticipantTileData[]>([]);
  const [participantCount, setParticipantCount] = useState(1);

  const [micOn, setMicOn] = useState(false);
  const [camOn, setCamOn] = useState(false);
  const [screenOn, setScreenOn] = useState(false);
  const [screenBusy, setScreenBusy] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [permNotice, setPermNotice] = useState<string | null>(null);

  const canMic = isHost || allowStudentMic;
  const canCam = isHost || allowStudentCamera;
  const canScreen = isHost || allowStudentScreenShare;

  const refreshView = useCallback(() => {
    const r = roomRef.current;
    if (!r) return;
    setTiles(buildTiles(r));
    setParticipantCount(1 + r.remoteParticipants.size);
    const lp: LocalParticipant = r.localParticipant;
    setMicOn(lp.isMicrophoneEnabled);
    setCamOn(lp.isCameraEnabled);
    setScreenOn(lp.isScreenShareEnabled);
  }, []);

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
      .on(RoomEvent.ActiveSpeakersChanged, handleSync)
      .on(RoomEvent.ConnectionStateChanged, (state: ConnectionState) => {
        if (disposed) return;
        if (state === ConnectionState.Connected) setConnState('connected');
        else if (state === ConnectionState.Reconnecting) setConnState('reconnecting');
        else if (state === ConnectionState.Connecting) setConnState('connecting');
      })
      .on(RoomEvent.Disconnected, () => {
        if (!disposed) onLeave();
      });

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
      roomRef.current = null;
      void room.disconnect();
    };
  }, [url, token, isHost, refreshView, onLeave, onError]);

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
      return 'المتصفح يمنع مشاركة الشاشة داخل الإطار المضمّن. افتح رابط المنصة مباشرة في تبويب متصفح مستقل (Chrome أو Edge).';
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
    return errName
      ? `تعذر مشاركة الشاشة (${errName}). تأكد من السماح للمتصفح بمشاركة الشاشة أو افتح المنصة من متصفح كمبيوتر حديث.`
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

    if (screenOn) {
      setScreenBusy(true);
      try {
        await r.localParticipant.setScreenShareEnabled(false);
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
    } catch (firstErr) {
      const firstName =
        firstErr && typeof firstErr === 'object' && 'name' in firstErr
          ? String((firstErr as {name?: unknown}).name || '')
          : '';
      // Retry without resolution caps only when constraints/browser options caused failure (never after user cancel)
      if (firstName === 'OverconstrainedError' || firstName === 'TypeError') {
        try {
          await r.localParticipant.setScreenShareEnabled(true, {
            audio: false,
            resolution: {width: 0, height: 0, frameRate: 0},
          });
          refreshView();
          return;
        } catch (retryErr) {
          console.warn('Screen share retry failed:', retryErr);
          setPermNotice(explainScreenShareError(retryErr));
          return;
        }
      }
      console.warn('Screen share failed:', firstErr);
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

  // Keep local helper type referenced cleanly for strict checks
  const _checkParticipant = (p: RemoteParticipant) => p.identity;
  void _checkParticipant;

  return (
    <div
      ref={wrapperRef}
      className={`rounded-2xl border border-slate-200 dark:border-slate-800 bg-slate-950 overflow-hidden shadow-lg flex flex-col ${
        expanded ? 'fixed inset-2 sm:inset-4 z-50 h-auto' : 'w-full'
      }`}
    >
      {/* Top Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 bg-slate-900 text-white border-b border-slate-800">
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
          <span className="inline-flex items-center gap-1 rounded-md bg-slate-800 px-2 py-1 text-[11px] font-semibold text-slate-200">
            <Users className="w-3.5 h-3.5" />
            {participantCount}
          </span>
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
        <div className="bg-amber-500/15 border-b border-amber-500/30 px-4 py-2 text-xs font-semibold text-amber-200 flex items-center justify-between gap-2">
          <span>{permNotice}</span>
          <button
            type="button"
            onClick={() => setPermNotice(null)}
            className="text-[11px] underline cursor-pointer shrink-0"
          >
            إخفاء
          </button>
        </div>
      )}

      {/* Video Stage */}
      <div className={`flex-1 overflow-y-auto p-3 sm:p-4 ${expanded ? '' : 'min-h-[400px] max-h-[620px]'}`}>
        {connState === 'connecting' ? (
          <div className="h-[360px] flex flex-col items-center justify-center gap-3 text-slate-300">
            <div className="w-9 h-9 rounded-full border-2 border-blue-400 border-t-transparent animate-spin" />
            <p className="text-sm font-semibold">جاري الاتصال بقاعة LiveKit Cloud...</p>
          </div>
        ) : connState === 'error' ? (
          <div className="h-[360px] flex flex-col items-center justify-center gap-3 text-center px-4">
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
        ) : (
          <div className="space-y-3">
            {screenTiles.map((st) => (
              <MediaTile key={st.key} tile={st} isPrimary />
            ))}
            <div
              className={`grid gap-3 ${
                camTiles.length <= 1
                  ? 'grid-cols-1 max-w-2xl mx-auto'
                  : camTiles.length <= 4
                    ? 'grid-cols-1 sm:grid-cols-2'
                    : 'grid-cols-2 sm:grid-cols-3 lg:grid-cols-4'
              }`}
            >
              {camTiles.map((ct) => (
                <MediaTile key={ct.key} tile={ct} />
              ))}
            </div>
          </div>
        )}
      </div>

      {/* Bottom Controls */}
      <div className="flex flex-wrap items-center justify-center gap-2 sm:gap-3 px-4 py-3 bg-slate-900 border-t border-slate-800">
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
