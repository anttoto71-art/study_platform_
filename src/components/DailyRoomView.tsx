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
import DailyIframe, {type DailyCall, type DailyParticipant} from '@daily-co/daily-js';

export interface DailyRoomViewProps {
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

interface DailyTileData {
  key: string;
  name: string;
  isLocal: boolean;
  isScreenShare: boolean;
  isSpeaking: boolean;
  videoTrack: MediaStreamTrack | null;
  audioTrack: MediaStreamTrack | null;
  isMuted: boolean;
}

// Serialize teardown across React StrictMode remounts to avoid "Duplicate DailyIframe instances"
let dailyCleanupChain: Promise<void> = Promise.resolve();

function destroyExistingDailyInstance(): Promise<void> {
  dailyCleanupChain = dailyCleanupChain.then(async () => {
    const existing = DailyIframe.getCallInstance();
    if (existing) {
      try {
        await existing.destroy();
      } catch {
        // ignore if already destroyed
      }
    }
  });
  return dailyCleanupChain;
}

function extractDailyError(err: unknown): string {
  if (err === null || err === undefined) return 'EMPTY_ERROR (null/undefined)';
  if (typeof err === 'string') return err.trim().slice(0, 260) || 'EMPTY_STRING_ERROR';
  if (err instanceof Error) {
    const label = err.name && err.name !== 'Error' ? `[${err.name}] ` : '';
    return `${label}${err.message || err.toString()}`.slice(0, 260);
  }
  if (typeof err === 'object') {
    const obj = err as Record<string, unknown>;
    if (typeof obj.errorMsg === 'string' && obj.errorMsg.trim()) return obj.errorMsg.trim().slice(0, 260);
    if (obj.error && typeof obj.error === 'object') {
      const inner = obj.error as Record<string, unknown>;
      if (typeof inner.msg === 'string' && inner.msg.trim()) {
        return `${typeof inner.type === 'string' ? `[${inner.type}] ` : ''}${inner.msg}`.slice(0, 260);
      }
      if (typeof inner.type === 'string' && inner.type.trim()) return inner.type.trim().slice(0, 260);
    }
    if (typeof obj.action === 'string' && typeof obj.error === 'string') {
      return `${obj.action}: ${obj.error}`.slice(0, 260);
    }
    if (typeof obj.message === 'string' && obj.message.trim()) return obj.message.trim().slice(0, 260);
    try {
      const propNames = Object.getOwnPropertyNames(obj);
      const raw = JSON.stringify(obj, propNames);
      if (raw && raw !== '{}') return raw.slice(0, 260);
    } catch {
      // ignore
    }
    const str = String(err);
    if (str && str !== '[object Object]') return str.slice(0, 260);
    return `DAILY_REJECTED (${Object.getOwnPropertyNames(obj).join(', ') || 'no details'})`;
  }
  return String(err).slice(0, 260);
}

function isTrackPlayable(track?: {state?: string; persistentTrack?: MediaStreamTrack}): MediaStreamTrack | null {
  if (!track?.persistentTrack) return null;
  if (track.state && track.state !== 'playable' && track.state !== 'loading') return null;
  if (track.state === 'loading') return null;
  return track.persistentTrack;
}

const DailyMediaTile: React.FC<{tile: DailyTileData; isPrimary?: boolean}> = ({tile, isPrimary}) => {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);

  useEffect(() => {
    const el = videoRef.current;
    if (!el) return;
    if (!tile.videoTrack) {
      el.srcObject = null;
      return;
    }
    el.srcObject = new MediaStream([tile.videoTrack]);
    void el.play().catch(() => {});
    return () => {
      el.srcObject = null;
    };
  }, [tile.videoTrack]);

  useEffect(() => {
    if (tile.isLocal) return;
    const el = audioRef.current;
    if (!el) return;
    if (!tile.audioTrack) {
      el.srcObject = null;
      return;
    }
    el.srcObject = new MediaStream([tile.audioTrack]);
    void el.play().catch(() => {});
    return () => {
      el.srcObject = null;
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
          {tile.isScreenShare && <Monitor className="w-3 h-3 text-teal-300 shrink-0" />}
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

function buildDailyTiles(call: DailyCall | null, activeSpeakerId: string | null): DailyTileData[] {
  if (!call) return [];
  let participants: Record<string, DailyParticipant> = {};
  try {
    participants = call.participants() as Record<string, DailyParticipant>;
  } catch {
    return [];
  }

  const list = Object.values(participants).sort((a, b) => (a.local === b.local ? 0 : a.local ? -1 : 1));
  const tiles: DailyTileData[] = [];
  for (const p of list) {
    const id = p.session_id || (p.local ? 'local' : 'remote');
    const name = (p.user_name || (p.local ? 'أنت' : 'مشارك')).trim();
    const camTrack = isTrackPlayable(p.tracks?.video);
    const micTrack = isTrackPlayable(p.tracks?.audio);
    const screenVideoTrack = isTrackPlayable(p.tracks?.screenVideo);
    const screenAudioTrack = isTrackPlayable(p.tracks?.screenAudio);

    if (screenVideoTrack) {
      tiles.push({
        key: `${id}-screen`,
        name,
        isLocal: Boolean(p.local),
        isScreenShare: true,
        isSpeaking: false,
        videoTrack: screenVideoTrack,
        audioTrack: screenAudioTrack,
        isMuted: !screenAudioTrack,
      });
    }

    tiles.push({
      key: `${id}-cam`,
      name,
      isLocal: Boolean(p.local),
      isScreenShare: false,
      isSpeaking: activeSpeakerId === p.session_id,
      videoTrack: camTrack,
      audioTrack: micTrack,
      isMuted: !micTrack,
    });
  }
  return tiles;
}

export const DailyRoomView: React.FC<DailyRoomViewProps> = ({
  url,
  token,
  title,
  displayName,
  isHost,
  allowStudentMic,
  allowStudentCamera,
  allowStudentScreenShare,
  onLeave,
  onError,
}) => {
  const callRef = useRef<DailyCall | null>(null);
  const onLeaveRef = useRef(onLeave);
  const onErrorRef = useRef(onError);
  const displayNameRef = useRef(displayName);
  const isHostRef = useRef(isHost);
  const activeSpeakerRef = useRef<string | null>(null);
  const hasErrorRef = useRef(false);
  const manualLeaveRef = useRef(false);

  const [connState, setConnState] = useState<'connecting' | 'connected' | 'error'>('connecting');
  const [errorText, setErrorText] = useState<string | null>(null);
  const [retrySeq, setRetrySeq] = useState(0);
  const [tiles, setTiles] = useState<DailyTileData[]>([]);
  const [participantCount, setParticipantCount] = useState(1);

  const [micOn, setMicOn] = useState(false);
  const [camOn, setCamOn] = useState(false);
  const [screenOn, setScreenOn] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [permNotice, setPermNotice] = useState<string | null>(null);

  const canMic = isHost || allowStudentMic;
  const canCam = isHost || allowStudentCamera;
  const canScreen = isHost || allowStudentScreenShare;

  useEffect(() => {
    onLeaveRef.current = onLeave;
    onErrorRef.current = onError;
    displayNameRef.current = displayName;
    isHostRef.current = isHost;
  }, [onLeave, onError, displayName, isHost]);

  const refreshView = useCallback(() => {
    const call = callRef.current;
    if (!call) return;
    try {
      const participants = call.participants();
      setParticipantCount(Object.keys(participants).length || 1);
      setTiles(buildDailyTiles(call, activeSpeakerRef.current));
      const local = participants.local;
      setMicOn(Boolean(local?.audio));
      setCamOn(Boolean(local?.video));
      setScreenOn(Boolean(local?.screen));
    } catch {
      // ignore if destroyed
    }
  }, []);

  useEffect(() => {
    let disposed = false;
    hasErrorRef.current = false;
    manualLeaveRef.current = false;
    setConnState('connecting');
    setErrorText(null);
    setPermNotice(null);

    const handleSync = () => {
      if (!disposed) refreshView();
    };

    void (async () => {
      await destroyExistingDailyInstance();
      if (disposed) return;

      let call: DailyCall;
      try {
        call = DailyIframe.createCallObject();
      } catch (err) {
        if (disposed) return;
        console.error('[DailyRoomView] createCallObject error:', err);
        const msg = extractDailyError(err);
        hasErrorRef.current = true;
        setConnState('error');
        setErrorText(msg);
        onErrorRef.current?.(msg);
        return;
      }

      callRef.current = call;

      call
        .on('joined-meeting', () => {
          if (disposed) return;
          setConnState('connected');
          refreshView();
          // Enable host mic softly after joining so join never blocks on permission prompts
          if (isHostRef.current) {
            try {
              call.setLocalAudio(true);
            } catch {
              // user can click mic manually
            }
          }
        })
        .on('participant-joined', handleSync)
        .on('participant-updated', handleSync)
        .on('participant-left', handleSync)
        .on('track-started', handleSync)
        .on('track-stopped', handleSync)
        .on('active-speaker-change', (ev) => {
          if (disposed) return;
          activeSpeakerRef.current = ev?.activeSpeaker?.peerId ?? null;
          refreshView();
        })
        .on('camera-error', (ev) => {
          if (disposed) return;
          console.warn('[DailyRoomView] camera-error:', ev);
          setPermNotice('تعذر الوصول للمايك أو الكاميرا — تأكد من السماح للمتصفح بالوصول إليهما.');
        })
        .on('load-attempt-failed', (ev) => {
          if (disposed) return;
          console.error('[DailyRoomView] load-attempt-failed:', ev);
          const msg = extractDailyError(ev);
          hasErrorRef.current = true;
          setConnState('error');
          setErrorText(msg);
          onErrorRef.current?.(msg);
        })
        .on('left-meeting', () => {
          if (disposed || hasErrorRef.current) return;
          if (manualLeaveRef.current) {
            onLeaveRef.current();
          } else {
            hasErrorRef.current = true;
            const msg = 'انقطع الاتصال بغرفة Daily.co أو انتهت صلاحية الجلسة. يمكنك إعادة المحاولة أو التبديل إلى LiveKit Cloud.';
            setConnState('error');
            setErrorText(msg);
          }
        })
        .on('error', (ev) => {
          if (disposed) return;
          console.error('[DailyRoomView] error event:', ev);
          const msg = extractDailyError(ev);
          hasErrorRef.current = true;
          setConnState('error');
          setErrorText(msg);
          onErrorRef.current?.(msg);
        });

      try {
        // Meeting token already encodes user_name, start_audio_off, and start_video_off — omit duplicates to avoid token conflicts
        await call.join({url, token});
      } catch (err) {
        if (disposed) return;
        console.error('[DailyRoomView] join error:', err);
        const msg = extractDailyError(err);
        hasErrorRef.current = true;
        setConnState('error');
        setErrorText(msg);
        onErrorRef.current?.(msg);
      }
    })();

    return () => {
      disposed = true;
      const current = callRef.current;
      callRef.current = null;
      if (current) {
        dailyCleanupChain = dailyCleanupChain.then(async () => {
          try {
            await current.destroy();
          } catch {
            // ignore
          }
        });
      }
    };
  }, [url, token, retrySeq, refreshView]);

  // Enforce real-time host permission toggles for non-hosts
  useEffect(() => {
    const call = callRef.current;
    if (!call || isHost || connState !== 'connected') return;
    const local = call.participants()?.local;
    if (!allowStudentMic && local?.audio) {
      try {
        call.setLocalAudio(false);
        setPermNotice('قام مضيف الحصة بكتم المايك للطلاب حاليًا.');
      } catch {
        // ignore
      }
    }
    if (!allowStudentCamera && local?.video) {
      try {
        call.setLocalVideo(false);
        setPermNotice('قام مضيف الحصة بإغلاق الكاميرا للطلاب حاليًا.');
      } catch {
        // ignore
      }
    }
    if (!allowStudentScreenShare && local?.screen) {
      try {
        call.stopScreenShare();
        setPermNotice('قام مضيف الحصة بقصر مشاركة الشاشة على المضيف حاليًا.');
      } catch {
        // ignore
      }
    }
  }, [allowStudentMic, allowStudentCamera, allowStudentScreenShare, isHost, connState]);

  const toggleMic = () => {
    const call = callRef.current;
    if (!call) return;
    if (!canMic) {
      setPermNotice('المايك مغلق للطلاب حاليًا من قِبل مضيف الحصة.');
      return;
    }
    setPermNotice(null);
    try {
      call.setLocalAudio(!micOn);
      window.setTimeout(refreshView, 150);
    } catch {
      setPermNotice('تعذر فتح المايك — تأكد من السماح للمتصفح باستخدام الميكروفون.');
    }
  };

  const toggleCam = () => {
    const call = callRef.current;
    if (!call) return;
    if (!canCam) {
      setPermNotice('الكاميرا مغلقة للطلاب حاليًا من قِبل مضيف الحصة.');
      return;
    }
    setPermNotice(null);
    try {
      call.setLocalVideo(!camOn);
      window.setTimeout(refreshView, 150);
    } catch {
      setPermNotice('تعذر فتح الكاميرا — تأكد من السماح للمتصفح باستخدام الكاميرا.');
    }
  };

  const toggleScreen = () => {
    const call = callRef.current;
    if (!call) return;
    if (!canScreen) {
      setPermNotice('مشاركة الشاشة متاحة للمضيف فقط حاليًا.');
      return;
    }
    setPermNotice(null);
    try {
      if (screenOn) {
        call.stopScreenShare();
      } else {
        call.startScreenShare();
      }
      window.setTimeout(refreshView, 250);
    } catch {
      setPermNotice('تم إلغاء مشاركة الشاشة أو لم يسمح المتصفح بها.');
    }
  };

  const handleLeave = () => {
    manualLeaveRef.current = true;
    const call = callRef.current;
    callRef.current = null;
    if (call) {
      dailyCleanupChain = dailyCleanupChain.then(async () => {
        try {
          await call.leave();
        } catch {
          // ignore
        }
        try {
          await call.destroy();
        } catch {
          // ignore
        }
      });
    }
    onLeaveRef.current();
  };

  const screenTiles = tiles.filter((t) => t.isScreenShare);
  const camTiles = tiles.filter((t) => !t.isScreenShare);

  return (
    <div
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
          <span className="rounded-md bg-teal-500/20 text-teal-200 px-2 py-0.5 text-[10px] font-bold shrink-0">
            Daily.co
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
            <div className="w-9 h-9 rounded-full border-2 border-teal-400 border-t-transparent animate-spin" />
            <p className="text-sm font-semibold">جاري الاتصال بقاعة Daily.co...</p>
          </div>
        ) : connState === 'error' ? (
          <div className="h-[360px] flex flex-col items-center justify-center gap-3 text-center px-4">
            <p className="text-sm font-bold text-red-400">تعذر الدخول إلى غرفة Daily.co</p>
            {errorText && (
              <p className="text-xs text-slate-300 max-w-lg font-mono break-words bg-slate-900/80 border border-slate-800 rounded-lg px-3 py-2" dir="ltr">
                {errorText}
              </p>
            )}
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setRetrySeq((n) => n + 1)}
                className="rounded-lg bg-[#0B57D0] hover:bg-[#0842A0] px-4 py-2 text-xs font-bold text-white cursor-pointer"
              >
                إعادة المحاولة
              </button>
              <button
                type="button"
                onClick={handleLeave}
                className="rounded-lg bg-slate-800 hover:bg-slate-700 px-4 py-2 text-xs font-semibold text-white cursor-pointer"
              >
                إغلاق
              </button>
            </div>
          </div>
        ) : (
          <div className="space-y-3">
            {screenTiles.map((st) => (
              <DailyMediaTile key={st.key} tile={st} isPrimary />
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
                <DailyMediaTile key={ct.key} tile={ct} />
              ))}
            </div>
          </div>
        )}
      </div>

      {/* Bottom Controls */}
      <div className="flex flex-wrap items-center justify-center gap-2 sm:gap-3 px-4 py-3 bg-slate-900 border-t border-slate-800">
        <button
          type="button"
          onClick={toggleMic}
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
          onClick={toggleCam}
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
          onClick={toggleScreen}
          disabled={connState !== 'connected'}
          className={`inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-bold transition-colors cursor-pointer disabled:opacity-40 ${
            !canScreen
              ? 'bg-slate-800 text-slate-500'
              : screenOn
                ? 'bg-[#0B57D0] hover:bg-[#0842A0] text-white'
                : 'bg-slate-800 hover:bg-slate-700 text-slate-200'
          }`}
        >
          {screenOn ? <MonitorOff className="w-4 h-4" /> : <Monitor className="w-4 h-4" />}
          {screenOn ? 'إيقاف المشاركة' : canScreen ? 'مشاركة الشاشة' : 'للمضيف فقط'}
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
