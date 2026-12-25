import {deleteDoc, doc, serverTimestamp, setDoc} from 'firebase/firestore';
import {authedFetch, db, makeSafeId} from '../lib/firebase';
import {isNotificationTypeEnabled, isQuietHoursNow} from './studyEnhancements';
import type {TimestampLike, UserRoleTag} from '../types';

export type AppNotificationPermission = 'default' | 'granted' | 'denied' | 'unsupported';

export const ONLINE_WINDOW_MS = 6 * 60 * 1000;

export function timestampToMs(ts?: TimestampLike | null): number {
  if (!ts) return 0;
  if (typeof ts.toMillis === 'function') return ts.toMillis();
  if (typeof ts.seconds === 'number') return ts.seconds * 1000;
  return 0;
}

export function isUserOnlineNow(isOnlineFlag?: boolean, lastSeen?: TimestampLike | null, nowMs = Date.now()): boolean {
  if (!isOnlineFlag) return false;
  const lastMs = timestampToMs(lastSeen);
  if (!lastMs) return false;
  const diff = nowMs - lastMs;
  // Allow slight client-server clock skew (e.g. phone clock a few minutes behind server)
  return diff < ONLINE_WINDOW_MS && diff > -5 * 60 * 1000;
}

export function formatLastSeenArabic(lastSeen?: TimestampLike | null, nowMs = Date.now()): string {
  const ms = timestampToMs(lastSeen);
  if (!ms) return 'غير متصل';
  const diffSec = Math.max(0, Math.floor((nowMs - ms) / 1000));
  if (diffSec < 60) return 'آخر ظهور منذ لحظات';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin === 1) return 'آخر ظهور منذ دقيقة';
  if (diffMin === 2) return 'آخر ظهور منذ دقيقتين';
  if (diffMin <= 10) return `آخر ظهور منذ ${diffMin} دقائق`;
  if (diffMin < 60) return `آخر ظهور منذ ${diffMin} دقيقة`;
  const diffHrs = Math.floor(diffMin / 60);
  if (diffHrs === 1) return 'آخر ظهور منذ ساعة';
  if (diffHrs === 2) return 'آخر ظهور منذ ساعتين';
  if (diffHrs <= 10) return `آخر ظهور منذ ${diffHrs} ساعات`;
  if (diffHrs < 24) return `آخر ظهور منذ ${diffHrs} ساعة`;
  const diffDays = Math.floor(diffHrs / 24);
  if (diffDays === 1) return 'آخر ظهور منذ يوم';
  if (diffDays === 2) return 'آخر ظهور منذ يومين';
  if (diffDays <= 10) return `آخر ظهور منذ ${diffDays} أيام`;
  return `آخر ظهور منذ ${diffDays} يوم`;
}

export function isNotificationSupported(): boolean {
  return typeof window !== 'undefined' && 'Notification' in window;
}

export function getNotificationPermission(): AppNotificationPermission {
  if (!isNotificationSupported()) return 'unsupported';
  return Notification.permission;
}

export async function requestNotificationPermission(): Promise<AppNotificationPermission> {
  if (!isNotificationSupported()) return 'unsupported';
  try {
    return await Notification.requestPermission();
  } catch {
    return Notification.permission;
  }
}

export function playAlertChime(): void {
  if (typeof window === 'undefined' || isQuietHoursNow()) return;
  try {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as {webkitAudioContext?: typeof AudioContext}).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(660, ctx.currentTime);
    osc.frequency.exponentialRampToValueAtTime(880, ctx.currentTime + 0.12);
    gain.gain.setValueAtTime(0.06, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.25);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.26);
    osc.onended = () => {
      void ctx.close().catch(() => {});
    };
  } catch {
    // Ignore autoplay/audio restrictions
  }
}

export async function showAppNotification(params: {
  title: string;
  body: string;
  tag?: string;
  url?: string;
  type?: string;
}): Promise<boolean> {
  if (!isNotificationSupported() || Notification.permission !== 'granted') {
    return false;
  }
  if (isQuietHoursNow() || !isNotificationTypeEnabled(params.type)) {
    return false;
  }

  const origin = typeof window !== 'undefined' ? window.location.origin : '';
  const options = {
    body: params.body,
    tag: params.tag,
    icon: `${origin}/pwa-192x192.png`,
    badge: `${origin}/pwa-192x192.png`,
    image: `${origin}/pwa-512x512.png`,
    lang: 'ar',
    dir: 'rtl' as const,
    data: {url: params.url || '/'},
  } as NotificationOptions;

  try {
    if ('serviceWorker' in navigator) {
      const reg = await navigator.serviceWorker.getRegistration();
      if (reg && typeof reg.showNotification === 'function') {
        await reg.showNotification(params.title, options);
        return true;
      }
    }
    const notif = new Notification(params.title, options);
    notif.onclick = () => {
      window.focus();
      if (params.url) {
        window.location.assign(params.url);
      }
      notif.close();
    };
    return true;
  } catch {
    return false;
  }
}

function urlBase64ToUint8Array(base64String: string): Uint8Array<ArrayBuffer> {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = window.atob(base64);
  const buffer = new ArrayBuffer(rawData.length);
  const outputArray = new Uint8Array(buffer);
  for (let i = 0; i < rawData.length; ++i) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
}

function hashEndpointShort(endpoint: string): string {
  let h = 2166136261;
  for (let i = 0; i < endpoint.length; i++) {
    h ^= endpoint.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(36);
}

export interface PushServerConfig {
  configured: boolean;
  publicKey: string;
  adminPushConfigured: boolean;
  serviceAccountConfigured: boolean;
}

export async function fetchPushServerConfig(): Promise<PushServerConfig> {
  try {
    const res = await fetch('/api/push/config', {cache: 'no-store'});
    if (!res.ok) {
      return {configured: false, publicKey: '', adminPushConfigured: false, serviceAccountConfigured: false};
    }
    const data = (await res.json()) as Partial<PushServerConfig>;
    return {
      configured: Boolean(data.configured && data.publicKey),
      publicKey: String(data.publicKey || ''),
      adminPushConfigured: Boolean(data.adminPushConfigured),
      serviceAccountConfigured: Boolean(data.serviceAccountConfigured),
    };
  } catch {
    return {configured: false, publicKey: '', adminPushConfigured: false, serviceAccountConfigured: false};
  }
}

export interface SerializedPushSubscription {
  endpoint: string;
  keys: {p256dh: string; auth: string};
}

export async function getCurrentPushSubscriptionJson(): Promise<SerializedPushSubscription | null> {
  if (typeof window === 'undefined' || !('serviceWorker' in navigator) || !('PushManager' in window)) {
    return null;
  }
  try {
    const reg = await navigator.serviceWorker.getRegistration();
    const sub = await reg?.pushManager?.getSubscription();
    if (!sub) return null;
    const json = sub.toJSON();
    if (!json.endpoint || !json.keys?.p256dh || !json.keys?.auth) return null;
    return {
      endpoint: json.endpoint,
      keys: {p256dh: json.keys.p256dh, auth: json.keys.auth},
    };
  } catch {
    return null;
  }
}

export interface SubscribeWebPushResult {
  ok: boolean;
  reason?: 'unsupported' | 'permission_denied' | 'not_configured' | 'no_sw' | 'error';
  subId?: string;
  subscription?: SerializedPushSubscription;
}

export async function subscribeToWebPush(params: {
  uid: string;
  role: UserRoleTag;
  gradeId?: number;
  forceResubscribe?: boolean;
}): Promise<SubscribeWebPushResult> {
  if (
    typeof window === 'undefined' ||
    !('serviceWorker' in navigator) ||
    !('PushManager' in window) ||
    !isNotificationSupported()
  ) {
    return {ok: false, reason: 'unsupported'};
  }

  if (Notification.permission !== 'granted') {
    return {ok: false, reason: 'permission_denied'};
  }

  try {
    const config = await fetchPushServerConfig();
    if (!config.configured || !config.publicKey) {
      return {ok: false, reason: 'not_configured'};
    }

    const registration = await navigator.serviceWorker.ready;
    if (!registration?.pushManager) {
      return {ok: false, reason: 'no_sw'};
    }

    const targetKey = urlBase64ToUint8Array(config.publicKey);
    let sub = await registration.pushManager.getSubscription();

    // If VAPID key changed on the server or caller forced refresh, re-subscribe cleanly
    let keyMismatch = false;
    if (sub && sub.options?.applicationServerKey) {
      const existingBytes = new Uint8Array(sub.options.applicationServerKey);
      if (existingBytes.length !== targetKey.length) {
        keyMismatch = true;
      } else {
        for (let i = 0; i < existingBytes.length; i++) {
          if (existingBytes[i] !== targetKey[i]) {
            keyMismatch = true;
            break;
          }
        }
      }
    }
    if (sub && (params.forceResubscribe || keyMismatch)) {
      await sub.unsubscribe().catch(() => {});
      sub = null;
    }

    if (!sub) {
      sub = await registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: targetKey,
      });
    }

    const json = sub.toJSON();
    const endpoint = json.endpoint || '';
    const p256dh = json.keys?.p256dh || '';
    const auth = json.keys?.auth || '';
    if (!endpoint || !p256dh || !auth || !endpoint.startsWith('https://')) {
      return {ok: false, reason: 'error'};
    }

    const subId = makeSafeId(`${params.uid}_${hashEndpointShort(endpoint)}`);
    const payload: Record<string, unknown> = {
      uid: params.uid,
      role: params.role,
      endpoint: endpoint.slice(0, 1000),
      p256dh: p256dh.slice(0, 300),
      auth: auth.slice(0, 200),
      userAgent: (navigator.userAgent || '').slice(0, 200),
      updatedAt: serverTimestamp(),
    };
    if (params.role === 'student' && typeof params.gradeId === 'number' && params.gradeId >= 4 && params.gradeId <= 9) {
      payload.gradeId = params.gradeId;
    }

    await setDoc(doc(db, 'pushSubscriptions', subId), payload);
    return {
      ok: true,
      subId,
      subscription: {endpoint, keys: {p256dh, auth}},
    };
  } catch (err) {
    console.warn('Web Push subscribe failed:', err);
    return {ok: false, reason: 'error'};
  }
}

export async function unsubscribeFromWebPush(uid?: string): Promise<void> {
  if (typeof window === 'undefined' || !('serviceWorker' in navigator)) return;
  try {
    const reg = await navigator.serviceWorker.getRegistration();
    const sub = await reg?.pushManager?.getSubscription();
    if (sub) {
      const endpoint = sub.endpoint;
      if (uid && endpoint) {
        const subId = makeSafeId(`${uid}_${hashEndpointShort(endpoint)}`);
        await deleteDoc(doc(db, 'pushSubscriptions', subId)).catch(() => {});
      }
      await sub.unsubscribe().catch(() => {});
    }
  } catch {
    // Non-blocking cleanup
  }
}

export async function sendTestWebPush(
  subscription: SerializedPushSubscription,
): Promise<{ok: boolean; expired?: boolean; error?: string}> {
  try {
    const res = await authedFetch('/api/push/test', {
      method: 'POST',
      body: JSON.stringify({subscription}),
    });
    const data = (await res.json().catch(() => ({}))) as {ok?: boolean; expired?: boolean; error?: string};
    if (res.ok && data.ok) return {ok: true};
    return {
      ok: false,
      expired: Boolean(data.expired),
      error: data.error || 'تعذر إرسال الإشعار التجريبي.',
    };
  } catch {
    return {ok: false, error: 'تعذر الاتصال بالخادم لإرسال الإشعار التجريبي.'};
  }
}

export function triggerPushToStudents(params: {
  title: string;
  body: string;
  url?: string;
  tag?: string;
  target: 'all' | 'grade' | 'student';
  gradeId?: number;
  targetUid?: string;
}): void {
  void authedFetch('/api/push/send', {
    method: 'POST',
    body: JSON.stringify({
      ...params,
      tag: params.tag || `student-event-${Date.now()}`,
    }),
  }).catch(() => {});
}

export function triggerPushToAdmin(params: {
  title: string;
  body: string;
  url?: string;
  tag?: string;
}): void {
  void authedFetch('/api/push/notify-admin', {
    method: 'POST',
    body: JSON.stringify({
      ...params,
      tag: params.tag || `admin-event-${Date.now()}`,
    }),
  }).catch(() => {});
}

export function triggerPushToSelf(params: {
  title: string;
  body: string;
  url?: string;
  tag?: string;
}): void {
  void (async () => {
    const subscription = await getCurrentPushSubscriptionJson();
      await authedFetch('/api/push/notify-self', {
        method: 'POST',
        body: JSON.stringify({
          ...params,
          tag: params.tag || `self-event-${Date.now()}`,
          ...(subscription ? {subscription} : {}),
        }),
      }).catch(() => {});
  })();
}

export function triggerPushForPrintOrder(params: {
  direction: 'to_library' | 'to_requester';
  targetUid?: string;
  title: string;
  body: string;
  url?: string;
  tag?: string;
}): void {
  void authedFetch('/api/push/notify-print', {
    method: 'POST',
    body: JSON.stringify({
      ...params,
      tag: params.tag || `print-order-${Date.now()}`,
    }),
  }).catch(() => {});
}

export function triggerPushForVoiceCall(params: {
  callId: string;
  notifyAdmin?: boolean;
  url?: string;
  action?: 'ring' | 'close';
}): void {
  void authedFetch('/api/push/notify-call', {
    method: 'POST',
    body: JSON.stringify({
      callId: params.callId,
      notifyAdmin: Boolean(params.notifyAdmin),
      url: params.url || `/?callAction=open&callId=${encodeURIComponent(params.callId)}`,
      ...(params.action ? {action: params.action} : {}),
    }),
  }).catch(() => {});
}

