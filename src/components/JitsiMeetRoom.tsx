import React, {useEffect, useRef, useState} from 'react';
import {
  AlertCircle,
  ExternalLink,
  Hand,
  Loader2,
  Maximize2,
  MessageSquare,
  MicOff,
  Minimize2,
  MonitorOff,
  PhoneOff,
  ShieldCheck,
  Users,
  VideoOff,
} from 'lucide-react';
import {
  MeetingSidePanel,
  type MeetingPanelTab,
  type MeetingParticipant,
  type MeetingParticipantRole,
  type MeetingSidePanelProps,
} from './MeetingSidePanel';

interface JitsiMeetExternalAPI {
  addListener: (event: string, cb: (payload?: unknown) => void) => void;
  executeCommand: (command: string, ...args: unknown[]) => void;
  dispose: () => void;
}

declare global {
  interface Window {
    JitsiMeetExternalAPI?: new (
      domain: string,
      options: {
        roomName: string;
        parentNode: HTMLElement;
        width?: string;
        height?: string;
        userInfo?: {displayName?: string};
        configOverwrite?: Record<string, unknown>;
        interfaceConfigOverwrite?: Record<string, unknown>;
        lang?: string;
      },
    ) => JitsiMeetExternalAPI;
  }
}

const JITSI_SCRIPT_URL = 'https://meet.jit.si/external_api.js';
let jitsiScriptPromise: Promise<void> | null = null;

function loadJitsiScript(): Promise<void> {
  if (typeof window === 'undefined') return Promise.reject(new Error('No window'));
  if (window.JitsiMeetExternalAPI) return Promise.resolve();
  if (jitsiScriptPromise) return jitsiScriptPromise;
  jitsiScriptPromise = new Promise<void>((resolve, reject) => {
    const existing = document.querySelector<HTMLScriptElement>(`script[src="${JITSI_SCRIPT_URL}"]`);
    if (existing) {
      existing.addEventListener('load', () => resolve(), {once: true});
      existing.addEventListener('error', () => {
        jitsiScriptPromise = null;
        reject(new Error('Failed to load Jitsi script'));
      }, {once: true});
      return;
    }
    const script = document.createElement('script');
    script.src = JITSI_SCRIPT_URL;
    script.async = true;
    script.onload = () => resolve();
    script.onerror = () => {
      jitsiScriptPromise = null;
      reject(new Error('Failed to load Jitsi script'));
    };
    document.body.appendChild(script);
  });
  return jitsiScriptPromise;
}

interface JitsiMeetRoomProps {
  roomName: string;
  title: string;
  displayName: string;
  isHost: boolean;
  localRole?: MeetingParticipantRole;
  localAvatarUrl?: string;
  allowStudentMic?: boolean;
  allowStudentCamera?: boolean;
  allowStudentScreenShare?: boolean;
  onLeave: () => void;
  sidePanel?: Omit<MeetingSidePanelProps, 'activeTab' | 'onClose' | 'onSwitchTab'>;
  activePanel?: MeetingPanelTab;
  onPanelChange?: (tab: MeetingPanelTab) => void;
}

export const JitsiMeetRoom: React.FC<JitsiMeetRoomProps> = ({
  roomName,
  title,
  displayName,
  isHost,
  localRole,
  localAvatarUrl,
  allowStudentMic = true,
  allowStudentCamera = true,
  allowStudentScreenShare = false,
  onLeave,
  sidePanel,
  activePanel = null,
  onPanelChange,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const apiRef = useRef<JitsiMeetExternalAPI | null>(null);
  const onLeaveRef = useRef(onLeave);
  const allowMicRef = useRef(allowStudentMic);
  const allowCamRef = useRef(allowStudentCamera);
  const audioMutedRef = useRef(true);
  const videoMutedRef = useRef(true);

  const resolvedLocalRole: MeetingParticipantRole = localRole || (isHost ? 'host' : 'student');
  const [loading, setLoading] = useState(true);
  const [useIframeFallback, setUseIframeFallback] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [mediaBlocked, setMediaBlocked] = useState(false);
  const [remoteParticipants, setRemoteParticipants] = useState<MeetingParticipant[]>([]);

  useEffect(() => {
    onLeaveRef.current = onLeave;
  }, [onLeave]);

  // Live enforcement when host toggles mic/camera permissions mid-session
  useEffect(() => {
    allowMicRef.current = allowStudentMic;
    if (!isHost && !allowStudentMic && !audioMutedRef.current && apiRef.current) {
      try {
        apiRef.current.executeCommand('toggleAudio');
      } catch {
        // ignore
      }
    }
  }, [isHost, allowStudentMic]);

  useEffect(() => {
    allowCamRef.current = allowStudentCamera;
    if (!isHost && !allowStudentCamera && !videoMutedRef.current && apiRef.current) {
      try {
        apiRef.current.executeCommand('toggleVideo');
      } catch {
        // ignore
      }
    }
  }, [isHost, allowStudentCamera]);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setUseIframeFallback(false);
    setMediaBlocked(false);

    const mount = async () => {
      try {
        await loadJitsiScript();
        if (cancelled || !containerRef.current || !window.JitsiMeetExternalAPI) return;

        const studentToolbar: string[] = [];
        if (allowMicRef.current) studentToolbar.push('microphone');
        if (allowCamRef.current) studentToolbar.push('camera');
        if (allowStudentScreenShare) studentToolbar.push('desktop');
        studentToolbar.push(
          'chat',
          'raisehand',
          'participants-pane',
          'tileview',
          'fullscreen',
          'settings',
          'videoquality',
          'hangup',
        );

        const hostToolbar = [
          'microphone',
          'camera',
          'desktop',
          'mute-everyone',
          'chat',
          'raisehand',
          'participants-pane',
          'tileview',
          'fullscreen',
          'settings',
          'videoquality',
          'security',
          'hangup',
        ];

        containerRef.current.innerHTML = '';
        const api = new window.JitsiMeetExternalAPI('meet.jit.si', {
          roomName,
          parentNode: containerRef.current,
          width: '100%',
          height: '100%',
          lang: 'ar',
          userInfo: {
            displayName: displayName || 'مشارك',
          },
          configOverwrite: {
            defaultLanguage: 'ar',
            prejoinPageEnabled: true,
            disableDeepLinking: true,
            enableWelcomePage: false,
            startWithAudioMuted: !isHost,
            startWithVideoMuted: true,
            enableLayerSuspension: false,
            disableSuspendVideo: true,
            enableNoAudioDetection: true,
            enableNoisyMicDetection: true,
            requireDisplayName: false,
            toolbarButtons: isHost ? hostToolbar : studentToolbar,
          },
          interfaceConfigOverwrite: {
            SHOW_JITSI_WATERMARK: false,
            SHOW_WATERMARK_FOR_GUESTS: false,
            SHOW_BRAND_WATERMARK: false,
            DEFAULT_LOCAL_DISPLAY_NAME: displayName || 'مشارك',
            DEFAULT_REMOTE_DISPLAY_NAME: 'طالب',
            MOBILE_APP_PROMO: false,
          },
        });

        apiRef.current = api;
        const iframe = containerRef.current.querySelector('iframe');
        if (iframe) {
          iframe.setAttribute(
            'allow',
            'camera *; microphone *; display-capture *; fullscreen *; autoplay *; clipboard-write *; speaker-selection *',
          );
          iframe.setAttribute('allowfullscreen', 'true');
        }

        api.addListener('videoConferenceJoined', () => {
          if (!cancelled) setLoading(false);
        });
        api.addListener('participantJoined', (payload) => {
          if (cancelled) return;
          const info = (payload || {}) as {id?: string; displayName?: string; formattedDisplayName?: string};
          if (!info.id) return;
          const pName = (info.displayName || info.formattedDisplayName || 'مشارك').trim();
          setRemoteParticipants((prev) => {
            if (prev.some((x) => x.id === info.id)) return prev;
            return [...prev, {id: info.id!, name: pName, role: 'student', isLocal: false}];
          });
        });
        api.addListener('participantLeft', (payload) => {
          if (cancelled) return;
          const info = (payload || {}) as {id?: string};
          if (!info.id) return;
          setRemoteParticipants((prev) => prev.filter((x) => x.id !== info.id));
        });
        api.addListener('displayNameChange', (payload) => {
          if (cancelled) return;
          const info = (payload || {}) as {id?: string; displayname?: string};
          if (!info.id || !info.displayname) return;
          setRemoteParticipants((prev) =>
            prev.map((x) => (x.id === info.id ? {...x, name: info.displayname!.trim()} : x)),
          );
        });
        api.addListener('readyToClose', () => {
          if (!cancelled) onLeaveRef.current();
        });
        api.addListener('cameraError', () => {
          if (!cancelled) setMediaBlocked(true);
        });
        api.addListener('micError', () => {
          if (!cancelled) setMediaBlocked(true);
        });
        api.addListener('audioMuteStatusChanged', (payload) => {
          const muted = Boolean((payload as {muted?: boolean} | undefined)?.muted);
          audioMutedRef.current = muted;
          if (!isHost && !muted && !allowMicRef.current) {
            try {
              api.executeCommand('toggleAudio');
            } catch {
              // ignore
            }
          }
        });
        api.addListener('videoMuteStatusChanged', (payload) => {
          const muted = Boolean((payload as {muted?: boolean} | undefined)?.muted);
          videoMutedRef.current = muted;
          if (!isHost && !muted && !allowCamRef.current) {
            try {
              api.executeCommand('toggleVideo');
            } catch {
              // ignore
            }
          }
        });

        window.setTimeout(() => {
          if (!cancelled) setLoading(false);
        }, 2500);
      } catch {
        if (!cancelled) {
          setUseIframeFallback(true);
          setLoading(false);
        }
      }
    };

    void mount();

    return () => {
      cancelled = true;
      if (apiRef.current) {
        try {
          apiRef.current.dispose();
        } catch {
          // ignore dispose error
        }
        apiRef.current = null;
      }
    };
    // Keep room mounted unless screen-share toolbar permission changes or host role/room changes
  }, [roomName, displayName, isHost, allowStudentScreenShare]);

  const fallbackUrl = `https://meet.jit.si/${encodeURIComponent(roomName)}#config.prejoinPageEnabled=true&config.disableDeepLinking=true&config.defaultLanguage=%22ar%22&config.startWithAudioMuted=${isHost ? 'false' : 'true'}&config.startWithVideoMuted=true&userInfo.displayName=${encodeURIComponent(displayName || 'مشارك')}`;

  const hasRestrictedNotice =
    !isHost && (!allowStudentMic || !allowStudentCamera || !allowStudentScreenShare);

  const raisedHandSet = new Set((sidePanel?.raisedHands || []).map((h) => h.uid));
  const mergedParticipants: MeetingParticipant[] = [
    {
      id: sidePanel?.userUid || 'local',
      name: displayName || 'مشارك',
      role: resolvedLocalRole,
      isHost,
      isLocal: true,
      avatarUrl: localAvatarUrl,
      isHandRaised: sidePanel?.userUid ? raisedHandSet.has(sidePanel.userUid) : false,
    },
    ...remoteParticipants,
  ];

  return (
    <div
      className={
        expanded
          ? 'fixed inset-0 z-50 h-[100dvh] flex flex-col bg-slate-950 overflow-hidden'
          : 'rounded-2xl border border-slate-200 dark:border-slate-800 bg-slate-950 overflow-hidden shadow-lg flex flex-col'
      }
    >
      {/* Top Room Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 bg-slate-900 border-b border-slate-800 text-white shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          <span className="h-2.5 w-2.5 rounded-full bg-red-500 animate-pulse shrink-0" />
          <span className="text-sm font-bold truncate">{title}</span>
          {isHost && (
            <span className="shrink-0 inline-flex items-center gap-1 rounded bg-blue-600/30 border border-blue-500/40 px-2 py-0.5 text-[10px] font-bold text-blue-200">
              <ShieldCheck className="w-3 h-3" />
              مضيف الحصة
            </span>
          )}
        </div>
        <div className="flex items-center gap-2 shrink-0">
          {sidePanel && onPanelChange && (
            <>
              <button
                type="button"
                onClick={() => onPanelChange(activePanel === 'participants' ? null : 'participants')}
                title="عرض المشاركين"
                aria-label="عرض المشاركين"
                className={`inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs font-bold cursor-pointer ${
                  activePanel === 'participants'
                    ? 'bg-emerald-600 text-white'
                    : 'bg-slate-800 border border-slate-700 text-slate-200 hover:bg-slate-700'
                }`}
              >
                <Users className="w-3.5 h-3.5" />
                <span className="font-mono tabular-nums">{mergedParticipants.length}</span>
              </button>
              <button
                type="button"
                onClick={() => onPanelChange(activePanel === 'hands' ? null : 'hands')}
                title={sidePanel.myHandRaised ? 'يدي مرفوعة (عرض طابور رفع اليد)' : 'رفع اليد'}
                aria-label="رفع اليد"
                className={`relative inline-flex h-7 w-7 items-center justify-center rounded-lg cursor-pointer ${
                  activePanel === 'hands' || sidePanel.myHandRaised
                    ? 'bg-amber-500 text-slate-950'
                    : 'bg-slate-800 border border-slate-700 text-slate-200 hover:bg-slate-700'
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
                className={`relative inline-flex h-7 w-7 items-center justify-center rounded-lg cursor-pointer ${
                  activePanel === 'chat'
                    ? 'bg-[#0B57D0] text-white'
                    : 'bg-slate-800 border border-slate-700 text-slate-200 hover:bg-slate-700'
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
          )}
          <button
            type="button"
            onClick={() => setExpanded((v) => !v)}
            className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-800 px-2.5 py-1.5 text-xs font-semibold text-slate-200 hover:bg-slate-700 cursor-pointer"
            title={expanded ? 'تصغير العرض' : 'توسيع ملء الشاشة'}
          >
            {expanded ? <Minimize2 className="w-3.5 h-3.5" /> : <Maximize2 className="w-3.5 h-3.5" />}
            <span className="hidden sm:inline">{expanded ? 'تصغير' : 'ملء الشاشة'}</span>
          </button>
          {isHost && (
            <a
              href={fallbackUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-800 px-2.5 py-1.5 text-xs font-semibold text-slate-200 hover:bg-slate-700"
              title="فتح في نافذة مستقلة"
            >
              <ExternalLink className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">نافذة مستقلة</span>
            </a>
          )}
          <button
            type="button"
            onClick={onLeave}
            className="inline-flex items-center gap-1 rounded-lg bg-red-600 px-3 py-1.5 text-xs font-bold text-white hover:bg-red-700 cursor-pointer"
          >
            <PhoneOff className="w-3.5 h-3.5" />
            <span>مغادرة</span>
          </button>
        </div>
      </div>

      {/* Host-imposed restrictions bar for students */}
      {hasRestrictedNotice && (
        <div className="flex flex-wrap items-center gap-3 bg-slate-900/95 px-4 py-1.5 text-[11px] text-slate-300 border-b border-slate-800">
          {!allowStudentMic && (
            <span className="inline-flex items-center gap-1 text-amber-300 font-semibold">
              <MicOff className="w-3 h-3" />
              المضيف كتم مايك الطلاب
            </span>
          )}
          {!allowStudentCamera && (
            <span className="inline-flex items-center gap-1 text-amber-300 font-semibold">
              <VideoOff className="w-3 h-3" />
              المضيف أغلق كاميرا الطلاب
            </span>
          )}
          {!allowStudentScreenShare && (
            <span className="inline-flex items-center gap-1 text-slate-400">
              <MonitorOff className="w-3 h-3" />
              مشاركة الشاشة للمضيف فقط
            </span>
          )}
        </div>
      )}

      {/* Media permission warning bar */}
      {mediaBlocked && (
        <div className="flex flex-wrap items-center justify-between gap-2 bg-amber-950 px-4 py-2 text-xs text-amber-100 border-b border-amber-800">
          <div className="flex items-center gap-2">
            <AlertCircle className="w-4 h-4 shrink-0 text-amber-400" />
            <span>تعذّر الوصول للمايك أو الكاميرا داخل هذا العرض. اسمح بالإذن من إعدادات المتصفح.</span>
          </div>
          {isHost && (
            <a
              href={fallbackUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 rounded-lg bg-amber-500 px-3 py-1 text-[11px] font-bold text-slate-950 hover:bg-amber-400 shrink-0"
            >
              <ExternalLink className="w-3.5 h-3.5" />
              فتح في نافذة مستقلة
            </a>
          )}
        </div>
      )}

      {/* Jitsi Container + Side Panel (fixed height matching LiveKit stage) */}
      <div
        className={`relative flex w-full min-h-0 overflow-hidden ${
          expanded
            ? 'flex-1'
            : 'h-[420px] sm:h-[500px] lg:h-[580px] xl:h-[620px] max-h-[calc(100dvh-180px)]'
        }`}
      >
        <div className="relative flex-1 min-w-0 h-full">
          {loading && (
            <div className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-3 bg-slate-950 text-white">
              <Loader2 className="w-8 h-8 animate-spin text-blue-400" />
              <div className="text-sm font-semibold">جاري تجهيز غرفة الحصة المباشرة...</div>
              <div className="text-xs text-slate-400">اسمح للمتصفح باستخدام الميكروفون أو الكاميرا عند الطلب.</div>
            </div>
          )}

          {useIframeFallback ? (
            <div className="flex h-full w-full flex-col">
              <div className="flex items-center gap-2 bg-amber-950/70 px-4 py-2 text-[11px] text-amber-200 border-b border-amber-900/60">
                <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                <span>تم التبديل لوضع التضمين المباشر لضمان الاتصال.</span>
              </div>
              <iframe
                src={fallbackUrl}
                title={title}
                className="w-full flex-1 border-0"
                allow="camera *; microphone *; display-capture *; fullscreen *; autoplay *; clipboard-write *; speaker-selection *"
                allowFullScreen
              />
            </div>
          ) : (
            <div ref={containerRef} className="w-full h-full" />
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
    </div>
  );
};
