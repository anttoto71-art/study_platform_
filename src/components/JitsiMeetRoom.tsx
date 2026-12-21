import React, {useEffect, useRef, useState} from 'react';
import {AlertCircle, ExternalLink, Loader2, Maximize2, Minimize2, PhoneOff} from 'lucide-react';

interface JitsiMeetExternalAPI {
  addListener: (event: string, cb: () => void) => void;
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
  onLeave: () => void;
}

export const JitsiMeetRoom: React.FC<JitsiMeetRoomProps> = ({
  roomName,
  title,
  displayName,
  isHost,
  onLeave,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const apiRef = useRef<JitsiMeetExternalAPI | null>(null);
  const onLeaveRef = useRef(onLeave);
  const [loading, setLoading] = useState(true);
  const [useIframeFallback, setUseIframeFallback] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [mediaBlocked, setMediaBlocked] = useState(false);

  useEffect(() => {
    onLeaveRef.current = onLeave;
  }, [onLeave]);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setUseIframeFallback(false);

    const mount = async () => {
      try {
        await loadJitsiScript();
        if (cancelled || !containerRef.current || !window.JitsiMeetExternalAPI) return;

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
            enableNoAudioDetection: true,
            enableNoisyMicDetection: true,
            requireDisplayName: false,
            toolbarButtons: isHost
              ? [
                  'microphone',
                  'camera',
                  'desktop',
                  'chat',
                  'raisehand',
                  'participants-pane',
                  'tileview',
                  'fullscreen',
                  'settings',
                  'videoquality',
                  'mute-everyone',
                  'hangup',
                ]
              : [
                  'microphone',
                  'camera',
                  'desktop',
                  'chat',
                  'raisehand',
                  'participants-pane',
                  'tileview',
                  'fullscreen',
                  'settings',
                  'videoquality',
                  'hangup',
                ],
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
        api.addListener('readyToClose', () => {
          if (!cancelled) onLeaveRef.current();
        });
        api.addListener('cameraError', () => {
          if (!cancelled) setMediaBlocked(true);
        });
        api.addListener('micError', () => {
          if (!cancelled) setMediaBlocked(true);
        });

        // Clear loading overlay even if user sits on prejoin screen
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
  }, [roomName, displayName, isHost]);

  const fallbackUrl = `https://meet.jit.si/${encodeURIComponent(roomName)}#config.prejoinPageEnabled=true&config.disableDeepLinking=true&config.defaultLanguage=%22ar%22&config.startWithAudioMuted=${isHost ? 'false' : 'true'}&config.startWithVideoMuted=true&userInfo.displayName=${encodeURIComponent(displayName || 'مشارك')}`;

  return (
    <div
      className={
        expanded
          ? 'fixed inset-0 z-50 flex flex-col bg-slate-950'
          : 'rounded-2xl border border-slate-200 dark:border-slate-800 bg-slate-950 overflow-hidden shadow-lg'
      }
    >
      {/* Top Room Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 bg-slate-900 border-b border-slate-800 text-white">
        <div className="flex items-center gap-2 min-w-0">
          <span className="h-2.5 w-2.5 rounded-full bg-red-500 animate-pulse shrink-0" />
          <span className="text-sm font-bold truncate">{title}</span>
          {isHost && (
            <span className="shrink-0 rounded bg-blue-600/30 border border-blue-500/40 px-2 py-0.5 text-[10px] font-bold text-blue-200">
              مضيف الحصة
            </span>
          )}
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => setExpanded((v) => !v)}
            className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-800 px-2.5 py-1.5 text-xs font-semibold text-slate-200 hover:bg-slate-700 cursor-pointer"
            title={expanded ? 'تصغير العرض' : 'توسيع ملء الشاشة'}
          >
            {expanded ? <Minimize2 className="w-3.5 h-3.5" /> : <Maximize2 className="w-3.5 h-3.5" />}
            <span className="hidden sm:inline">{expanded ? 'تصغير' : 'ملء الشاشة'}</span>
          </button>
          <a
            href={fallbackUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-800 px-2.5 py-1.5 text-xs font-semibold text-slate-200 hover:bg-slate-700"
            title="فتح في نافذة مستقلة في حال تعذّر الكاميرا/المايك"
          >
            <ExternalLink className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">نافذة مستقلة</span>
          </a>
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

      {/* Media permission warning bar */}
      {mediaBlocked && (
        <div className="flex flex-wrap items-center justify-between gap-2 bg-amber-950 px-4 py-2 text-xs text-amber-100 border-b border-amber-800">
          <div className="flex items-center gap-2">
            <AlertCircle className="w-4 h-4 shrink-0 text-amber-400" />
            <span>تعذّر الوصول للمايك أو الكاميرا داخل هذا العرض. اسمح بالإذن من إعدادات المتصفح أو افتح الحصة في نافذة مستقلة.</span>
          </div>
          <a
            href={fallbackUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1 rounded-lg bg-amber-500 px-3 py-1 text-[11px] font-bold text-slate-950 hover:bg-amber-400 shrink-0"
          >
            <ExternalLink className="w-3.5 h-3.5" />
            فتح في نافذة مستقلة
          </a>
        </div>
      )}

      {/* Jitsi Container */}
      <div className={`relative w-full ${expanded ? 'flex-1 min-h-0' : 'h-[62vh] min-h-[420px] max-h-[760px]'}`}>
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
    </div>
  );
};
