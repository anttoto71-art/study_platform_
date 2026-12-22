import React, {useEffect, useRef, useState} from 'react';
import {Maximize2, Minimize2, PhoneOff, ShieldCheck} from 'lucide-react';
import DailyIframe, {type DailyCall} from '@daily-co/daily-js';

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
  const containerRef = useRef<HTMLDivElement | null>(null);
  const callRef = useRef<DailyCall | null>(null);
  const [expanded, setExpanded] = useState(false);
  const [status, setStatus] = useState<'joining' | 'joined' | 'error'>('joining');
  const [errorText, setErrorText] = useState<string | null>(null);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    let disposed = false;

    el.innerHTML = '';
    const callFrame = DailyIframe.createFrame(el, {
      iframeStyle: {
        width: '100%',
        height: '100%',
        border: '0',
      },
      showLeaveButton: true,
      showFullscreenButton: true,
    });
    callRef.current = callFrame;

    // Ensure full camera/mic/screen-share permissions inside nested iframes
    const iframe = el.querySelector('iframe');
    if (iframe) {
      iframe.setAttribute(
        'allow',
        'camera *; microphone *; display-capture *; fullscreen *; autoplay *; clipboard-write *; speaker-selection *',
      );
    }

    callFrame.on('joined-meeting', () => {
      if (!disposed) setStatus('joined');
    });

    callFrame.on('left-meeting', () => {
      if (!disposed) onLeave();
    });

    callFrame.on('error', (ev) => {
      if (disposed) return;
      const msg = (ev && typeof ev === 'object' && 'errorMsg' in ev && typeof ev.errorMsg === 'string')
        ? ev.errorMsg
        : 'حدث خطأ أثناء الاتصال بغرفة Daily.co.';
      setStatus('error');
      setErrorText(msg);
      if (onError) onError(msg);
    });

    void callFrame
      .join({
        url,
        token,
        userName: displayName,
      })
      .catch((err) => {
        if (disposed) return;
        const msg = err instanceof Error ? err.message : 'تعذر الانضمام إلى غرفة Daily.co.';
        setStatus('error');
        setErrorText(msg);
        if (onError) onError(msg);
      });

    return () => {
      disposed = true;
      callRef.current = null;
      void callFrame.destroy();
    };
  }, [url, token, displayName, onLeave, onError]);

  // Enforce real-time host permission toggles for non-hosts
  useEffect(() => {
    const call = callRef.current;
    if (!call || isHost || status !== 'joined') return;
    if (!allowStudentMic) {
      try {
        call.setLocalAudio(false);
      } catch {
        // ignore if already muted
      }
    }
    if (!allowStudentCamera) {
      try {
        call.setLocalVideo(false);
      } catch {
        // ignore if already off
      }
    }
    if (!allowStudentScreenShare) {
      try {
        call.stopScreenShare();
      } catch {
        // ignore if not sharing
      }
    }
  }, [allowStudentMic, allowStudentCamera, allowStudentScreenShare, isHost, status]);

  const handleLeave = () => {
    const call = callRef.current;
    callRef.current = null;
    if (call) {
      void call.leave().finally(() => {
        void call.destroy();
      });
    }
    onLeave();
  };

  return (
    <div
      className={`rounded-2xl border border-slate-200 dark:border-slate-800 bg-slate-950 overflow-hidden shadow-lg flex flex-col ${
        expanded ? 'fixed inset-2 sm:inset-4 z-50 h-auto' : 'w-full'
      }`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 bg-slate-900 text-white border-b border-slate-800">
        <div className="flex items-center gap-2 min-w-0">
          <span
            className={`inline-block w-2.5 h-2.5 rounded-full shrink-0 ${
              status === 'joined'
                ? 'bg-emerald-400 animate-pulse'
                : status === 'error'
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
          <button
            type="button"
            onClick={() => setExpanded((v) => !v)}
            className="inline-flex items-center gap-1 rounded-lg bg-slate-800 hover:bg-slate-700 px-2.5 py-1 text-xs font-semibold cursor-pointer"
          >
            {expanded ? <Minimize2 className="w-3.5 h-3.5" /> : <Maximize2 className="w-3.5 h-3.5" />}
            {expanded ? 'تصغير' : 'تكبير'}
          </button>
          <button
            type="button"
            onClick={handleLeave}
            className="inline-flex items-center gap-1 rounded-lg bg-red-600 hover:bg-red-700 px-3 py-1 text-xs font-bold text-white cursor-pointer"
          >
            <PhoneOff className="w-3.5 h-3.5" />
            مغادرة
          </button>
        </div>
      </div>

      <div className={`relative w-full ${expanded ? 'flex-1 min-h-0' : 'h-[540px] sm:h-[600px]'}`}>
        {status === 'error' ? (
          <div className="h-full flex flex-col items-center justify-center gap-3 text-center px-4 bg-slate-950">
            <p className="text-sm font-bold text-red-400">تعذر الدخول إلى غرفة Daily.co</p>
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
          <div ref={containerRef} className="w-full h-full" />
        )}
      </div>
    </div>
  );
};
