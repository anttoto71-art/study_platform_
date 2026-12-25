import React from 'react';
import {
  Phone,
  PhoneIncoming,
  PhoneMissed,
  PhoneOutgoing,
} from 'lucide-react';
import {timestampToMs} from '../utils/browserNotifications';
import type {TimestampLike, VoiceCall} from '../types';

export type ChatTimelineItem<T> =
  | {kind: 'message'; id: string; ms: number; message: T}
  | {kind: 'call'; id: string; ms: number; call: VoiceCall};

export function formatVoiceCallDuration(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const hrs = Math.floor(safe / 3600);
  const mins = Math.floor((safe % 3600) / 60);
  const secs = safe % 60;
  const mm = String(mins).padStart(2, '0');
  const ss = String(secs).padStart(2, '0');
  return hrs > 0 ? `${hrs}:${mm}:${ss}` : `${mm}:${ss}`;
}

export function getResolvedCallDurationSeconds(call: VoiceCall): number {
  if (typeof call.durationSeconds === 'number' && call.durationSeconds > 0) {
    return Math.round(call.durationSeconds);
  }
  const acceptedMs = timestampToMs(call.acceptedAt);
  const endedMs = timestampToMs(call.endedAt);
  if (acceptedMs > 0 && endedMs > acceptedMs) {
    return Math.round((endedMs - acceptedMs) / 1000);
  }
  return 0;
}

export function formatCallTimeLabel(ts?: TimestampLike | null): string {
  const ms = timestampToMs(ts);
  if (!ms) return '';
  const d = new Date(ms);
  const now = new Date();
  const sameDay =
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate();
  if (sameDay) {
    return d.toLocaleTimeString('ar-EG', {hour: '2-digit', minute: '2-digit'});
  }
  return `${d.toLocaleDateString('ar-EG', {day: 'numeric', month: 'short'})} • ${d.toLocaleTimeString('ar-EG', {hour: '2-digit', minute: '2-digit'})}`;
}

export function mergeMessagesAndCalls<T extends {id: string; createdAt?: TimestampLike | null}>(
  messages: T[],
  calls: VoiceCall[],
): ChatTimelineItem<T>[] {
  const items: ChatTimelineItem<T>[] = [];
  for (const m of messages) {
    const ms = timestampToMs(m.createdAt);
    items.push({
      kind: 'message',
      id: `msg_${m.id}`,
      ms: ms > 0 ? ms : Number.MAX_SAFE_INTEGER,
      message: m,
    });
  }
  for (const c of calls) {
    const ms = timestampToMs(c.createdAt) || timestampToMs(c.endedAt) || timestampToMs(c.acceptedAt);
    items.push({
      kind: 'call',
      id: `call_${c.callId}`,
      ms: ms > 0 ? ms : Number.MAX_SAFE_INTEGER - 1,
      call: c,
    });
  }
  items.sort((a, b) => a.ms - b.ms);
  return items;
}

interface ChatCallLogBubbleProps {
  call: VoiceCall;
  viewerUid: string;
  isObserver?: boolean;
  align?: 'mine' | 'other';
  onCallback?: () => void;
}

export const ChatCallLogBubble: React.FC<ChatCallLogBubbleProps> = ({
  call,
  viewerUid,
  isObserver = false,
  align,
  onCallback,
}) => {
  const durationSec = getResolvedCallDurationSeconds(call);
  const wasAnswered = Boolean(call.acceptedAt) || call.status === 'accepted' || durationSec > 0;
  const isOutgoing = call.callerUid === viewerUid;
  const isParticipant = call.callerUid === viewerUid || call.calleeUid === viewerUid;
  const observeMode = isObserver && !isParticipant;
  const isRinging = call.status === 'ringing';
  const isActiveNow = call.status === 'accepted';
  const timeText = formatCallTimeLabel(call.createdAt || call.endedAt);

  let title: string;
  let subtitle = '';
  let tone: 'emerald' | 'blue' | 'rose' | 'amber' = 'emerald';
  let Icon = PhoneIncoming;

  if (observeMode) {
    subtitle = `${call.callerName} ← ${call.calleeName}`;
    if (isActiveNow) {
      title = 'مكالمة صوتية جارية';
      tone = 'emerald';
      Icon = Phone;
    } else if (wasAnswered) {
      title = 'مكالمة صوتية مستلمة';
      tone = 'emerald';
      Icon = PhoneIncoming;
    } else if (call.status === 'rejected') {
      title = 'مكالمة مرفوضة';
      tone = 'rose';
      Icon = PhoneMissed;
    } else if (call.status === 'busy') {
      title = 'الخط مشغول';
      tone = 'amber';
      Icon = PhoneMissed;
    } else if (isRinging) {
      title = 'جاري الرنين...';
      tone = 'blue';
      Icon = PhoneOutgoing;
    } else {
      title = 'مكالمة فائتة';
      tone = 'rose';
      Icon = PhoneMissed;
    }
  } else if (isOutgoing) {
    Icon = PhoneOutgoing;
    if (isActiveNow) {
      title = 'مكالمة صادرة جارية';
      tone = 'emerald';
    } else if (wasAnswered) {
      title = 'مكالمة صادرة مستلمة';
      tone = 'blue';
    } else if (call.status === 'rejected') {
      title = 'مكالمة صادرة مرفوضة';
      tone = 'rose';
      Icon = PhoneMissed;
    } else if (call.status === 'busy') {
      title = 'الطرف الآخر مشغول';
      tone = 'amber';
      Icon = PhoneMissed;
    } else if (isRinging) {
      title = 'مكالمة صادرة (جاري الرنين...)';
      tone = 'blue';
    } else {
      title = 'مكالمة صادرة لم يُرد عليها';
      tone = 'rose';
      Icon = PhoneMissed;
    }
  } else {
    Icon = PhoneIncoming;
    if (isActiveNow) {
      title = 'مكالمة واردة جارية';
      tone = 'emerald';
    } else if (wasAnswered) {
      title = 'مكالمة واردة مستلمة';
      tone = 'emerald';
    } else if (call.status === 'rejected') {
      title = 'مكالمة واردة مرفوضة';
      tone = 'amber';
      Icon = PhoneMissed;
    } else if (call.status === 'busy') {
      title = 'مكالمة واردة (خط مشغول)';
      tone = 'amber';
      Icon = PhoneMissed;
    } else if (isRinging) {
      title = 'مكالمة واردة الآن...';
      tone = 'emerald';
    } else {
      title = 'مكالمة فائتة';
      tone = 'rose';
      Icon = PhoneMissed;
    }
  }

  const toneClasses: Record<typeof tone, {wrap: string; iconBg: string; title: string; badge: string}> = {
    emerald: {
      wrap: 'border-emerald-200/90 bg-emerald-50/85 dark:border-emerald-800/70 dark:bg-emerald-950/40',
      iconBg: 'bg-emerald-600 text-white',
      title: 'text-emerald-900 dark:text-emerald-200',
      badge: 'bg-emerald-100 text-emerald-800 dark:bg-emerald-900/60 dark:text-emerald-200',
    },
    blue: {
      wrap: 'border-blue-200/90 bg-blue-50/85 dark:border-blue-800/70 dark:bg-blue-950/40',
      iconBg: 'bg-[#0B57D0] text-white',
      title: 'text-blue-950 dark:text-blue-200',
      badge: 'bg-blue-100 text-[#0B57D0] dark:bg-blue-900/60 dark:text-blue-200',
    },
    rose: {
      wrap: 'border-rose-200/90 bg-rose-50/90 dark:border-rose-800/70 dark:bg-rose-950/40',
      iconBg: 'bg-rose-600 text-white',
      title: 'text-rose-900 dark:text-rose-200',
      badge: 'bg-rose-100 text-rose-800 dark:bg-rose-900/60 dark:text-rose-200',
    },
    amber: {
      wrap: 'border-amber-200/90 bg-amber-50/90 dark:border-amber-800/70 dark:bg-amber-950/40',
      iconBg: 'bg-amber-600 text-white',
      title: 'text-amber-950 dark:text-amber-200',
      badge: 'bg-amber-100 text-amber-800 dark:bg-amber-900/60 dark:text-amber-200',
    },
  };

  const styles = toneClasses[tone];
  const isMissedLike = !wasAnswered && !isRinging && !isActiveNow;
  const effectiveAlign: 'mine' | 'other' = align ?? (isOutgoing ? 'mine' : 'other');

  return (
    <div className={`my-1.5 flex ${effectiveAlign === 'mine' ? 'justify-start' : 'justify-end'}`}>
      <div
        className={`flex max-w-[85%] sm:max-w-[78%] items-center gap-2.5 rounded-2xl border px-3 py-2 shadow-xs ${
          effectiveAlign === 'mine' ? 'rounded-tr-sm' : 'rounded-tl-sm'
        } ${styles.wrap}`}
      >
        <span className={`inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full ${styles.iconBg}`}>
          <Icon className="h-4 w-4" />
        </span>

        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className={`text-xs font-extrabold leading-snug ${styles.title}`}>{title}</span>
            {wasAnswered && durationSec > 0 && (
              <span
                className={`rounded-md px-1.5 py-0.5 text-[10px] font-bold font-mono tabular-nums ${styles.badge}`}
                dir="ltr"
              >
                {formatVoiceCallDuration(durationSec)}
              </span>
            )}
          </div>
          <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[10px] text-slate-600 dark:text-slate-400">
            {subtitle && <span className="font-semibold truncate">{subtitle}</span>}
            {wasAnswered && durationSec === 0 && !isActiveNow && <span>مدة غير مسجلة</span>}
            {timeText && <span>{timeText}</span>}
          </div>
        </div>

        {onCallback && !observeMode && isMissedLike && (
          <button
            type="button"
            onClick={onCallback}
            className="inline-flex h-7 shrink-0 items-center gap-1 rounded-lg bg-emerald-600 hover:bg-emerald-700 px-2 text-[10.5px] font-bold text-white transition cursor-pointer"
            title="معاودة الاتصال"
          >
            <Phone className="h-3 w-3" />
            <span>معاودة</span>
          </button>
        )}
      </div>
    </div>
  );
};
