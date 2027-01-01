import express, {type NextFunction, type Request, type Response} from 'express';
import crypto from 'crypto';
import {sendNotification, setVapidDetails} from 'web-push';
import {runServerEssayRetrySweep, type ServerEssayQuestionInput} from './essayRetrySweep.ts';

const BOOTSTRAP_ADMIN_EMAIL = 'anttoto71@gmail.com';
const PUBLIC_FIREBASE_PROJECT_ID = 'gen-lang-client-0491724109';
const PUBLIC_FIRESTORE_DB_ID = 'ai-studio-dc6186a4-d7d0-45b0-b2d2-c01484c822e4';

const FIREBASE_PROJECT_ID = (process.env.FIREBASE_PROJECT_ID || PUBLIC_FIREBASE_PROJECT_ID).trim();
const FIRESTORE_DB_ID = (process.env.FIREBASE_DATABASE_ID || PUBLIC_FIRESTORE_DB_ID).trim();
const FIREBASE_ISSUER = `https://securetoken.google.com/${FIREBASE_PROJECT_ID}`;
const GOOGLE_CERTS_URL = 'https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com';

interface DecodedIdToken {
  uid: string;
  email?: string;
  email_verified: boolean;
  name?: string;
  picture?: string;
}

interface CertCache {
  certs: Record<string, string>;
  expiresAt: number;
  fetchedAt: number;
}

let certCache: CertCache | null = null;

async function getGoogleCerts(forceRefresh = false): Promise<Record<string, string>> {
  const now = Date.now();
  if (!forceRefresh && certCache && now < certCache.expiresAt) {
    return certCache.certs;
  }
  const resp = await fetch(GOOGLE_CERTS_URL, {signal: AbortSignal.timeout(10_000)});
  if (!resp.ok) {
    throw new Error(`Failed to fetch Google certs: HTTP ${resp.status}`);
  }
  const certs = (await resp.json()) as Record<string, string>;
  const cc = resp.headers.get('cache-control') || '';
  const match = cc.match(/max-age=(\d+)/i);
  const maxAgeSec = match ? Math.max(60, Math.min(86400, Number(match[1]))) : 3600;
  certCache = {certs, expiresAt: now + maxAgeSec * 1000, fetchedAt: now};
  return certs;
}

function base64UrlDecode(segment: string): Buffer {
  const padded = segment.replace(/-/g, '+').replace(/_/g, '/');
  const padLen = (4 - (padded.length % 4)) % 4;
  return Buffer.from(padded + '='.repeat(padLen), 'base64');
}

async function verifyFirebaseIdToken(token: string): Promise<DecodedIdToken> {
  const parts = token.split('.');
  if (parts.length !== 3) {
    throw new Error('Malformed token');
  }
  const [headerB64, payloadB64, sigB64] = parts;
  const header = JSON.parse(base64UrlDecode(headerB64).toString('utf8')) as {
    alg?: unknown;
    kid?: unknown;
  };
  if (header.alg !== 'RS256' || typeof header.kid !== 'string' || !header.kid) {
    throw new Error('Unsupported token header');
  }

  let certs = await getGoogleCerts(false);
  let certPem = certs[header.kid];
  if (!certPem && (!certCache || Date.now() - certCache.fetchedAt > 60_000)) {
    certs = await getGoogleCerts(true);
    certPem = certs[header.kid];
  }
  if (!certPem) {
    throw new Error('Unknown signing key');
  }

  const verified = crypto
    .createVerify('RSA-SHA256')
    .update(`${headerB64}.${payloadB64}`)
    .verify(certPem, base64UrlDecode(sigB64));
  if (!verified) {
    throw new Error('Invalid token signature');
  }

  const payload = JSON.parse(base64UrlDecode(payloadB64).toString('utf8')) as {
    aud?: unknown;
    iss?: unknown;
    sub?: unknown;
    exp?: unknown;
    iat?: unknown;
    auth_time?: unknown;
    email?: unknown;
    email_verified?: unknown;
    name?: unknown;
    picture?: unknown;
  };

  const nowSec = Math.floor(Date.now() / 1000);
  if (payload.aud !== FIREBASE_PROJECT_ID) {
    throw new Error('Invalid audience');
  }
  if (payload.iss !== FIREBASE_ISSUER) {
    throw new Error('Invalid issuer');
  }
  if (typeof payload.sub !== 'string' || payload.sub.length === 0 || payload.sub.length > 128) {
    throw new Error('Invalid subject');
  }
  if (typeof payload.exp !== 'number' || payload.exp <= nowSec) {
    throw new Error('Token expired');
  }
  if (typeof payload.iat !== 'number' || payload.iat > nowSec + 300) {
    throw new Error('Invalid iat');
  }
  if (typeof payload.auth_time === 'number' && payload.auth_time > nowSec + 300) {
    throw new Error('Invalid auth_time');
  }

  return {
    uid: payload.sub,
    email: typeof payload.email === 'string' ? payload.email : undefined,
    email_verified: payload.email_verified === true,
    name: typeof payload.name === 'string' ? payload.name : undefined,
    picture: typeof payload.picture === 'string' ? payload.picture : undefined,
  };
}

const DEFAULT_AI_BASE_URL = 'https://api.groq.com/openai/v1';
const DEFAULT_AI_MODEL = 'openai/gpt-oss-120b';
const DEFAULT_AI_FALLBACK_MODEL = 'llama-3.3-70b-versatile';

interface AiConfig {
  apiKey: string;
  apiKeys: string[];
  baseUrl: string;
  model: string;
}

interface AiKeyEntry {
  key: string;
  source: string;
  index: number; // 1-based
  fingerprint: string;
}

interface AiKeyRateLimits {
  limitRequests: number | null;
  remainingRequests: number | null;
  resetRequests: string | null;
  limitTokens: number | null;
  remainingTokens: number | null;
  resetTokens: string | null;
  updatedAt: number;
}

interface AiKeyTelemetry {
  totalCalls: number;
  successCalls: number;
  failedCalls: number;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  todayKey: string;
  todayCalls: number;
  todayTokens: number;
  latencySumMs: number;
  latencyCount: number;
  lastLatencyMs: number | null;
  lastUsedAt: number | null;
  lastSuccessAt: number | null;
  lastErrorAt: number | null;
  lastStatus: number | 'ok' | 'network' | null;
  lastError: string | null;
  manuallyDisabled: boolean;
  rateLimits: AiKeyRateLimits | null;
}

type AiKeyEventKind =
  | 'success'
  | 'failover'
  | 'error'
  | 'disabled'
  | 'enabled'
  | 'pin'
  | 'unpin'
  | 'clear_cooldown'
  | 'reset'
  | 'test';

interface AiKeyEvent {
  id: string;
  at: number;
  keyIndex: number | null;
  fingerprint: string | null;
  event: AiKeyEventKind;
  latencyMs: number | null;
  totalTokens: number | null;
  status: string | null;
  detail: string;
}

const aiKeyCooldowns = new Map<string, number>();
const aiKeyTelemetryMap = new Map<string, AiKeyTelemetry>();
const aiKeyEvents: AiKeyEvent[] = [];
let aiKeyRoundRobinCursor = 0;
let pinnedAiKeyIndex: number | null = null;
let lastActiveAiKeyIndex: number | null = null;
let lastActiveAiKeyFingerprint: string | null = null;

let lastTelemetrySyncAtMs = 0;
let lastPersistedTelemetryUpdatedAtMs = 0;

function getCurrentDayKey(): string {
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Africa/Cairo',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(new Date());
    const y = parts.find((p) => p.type === 'year')?.value;
    const m = parts.find((p) => p.type === 'month')?.value;
    const d = parts.find((p) => p.type === 'day')?.value;
    if (y && m && d) return `${y}-${m}-${d}`;
  } catch {
    // fallback below
  }
  return new Date().toISOString().slice(0, 10);
}

function getAiTelemetryDocUrl(): string {
  return `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(
    FIREBASE_PROJECT_ID,
  )}/databases/${encodeURIComponent(FIRESTORE_DB_ID)}/documents/settings/aiTelemetry`;
}

async function resolveTelemetryAuthToken(bearerOverride?: string): Promise<string | null> {
  const saToken = await getServiceAccountAccessToken();
  if (saToken) return saToken;
  return bearerOverride || null;
}

async function hydrateAiTelemetryFromFirestore(
  bearerOverride?: string,
  force = false,
): Promise<void> {
  const now = Date.now();
  if (!force && lastTelemetrySyncAtMs > 0 && now - lastTelemetrySyncAtMs < 8_000) {
    return;
  }
  const token = await resolveTelemetryAuthToken(bearerOverride);
  if (!token) return;

  try {
    const resp = await fetch(getAiTelemetryDocUrl(), {
      headers: {Authorization: `Bearer ${token}`},
      signal: AbortSignal.timeout(4_500),
    });
    lastTelemetrySyncAtMs = Date.now();
    if (!resp.ok) return;

    const json = (await resp.json()) as {
      fields?: {
        dayKey?: {stringValue?: string};
        updatedAtMs?: {integerValue?: string; doubleValue?: number};
        globalTodayCalls?: {integerValue?: string; doubleValue?: number};
        pinnedKeyIndex?: {integerValue?: string; nullValue?: null};
        lastActiveKeyIndex?: {integerValue?: string; nullValue?: null};
        lastActiveKeyFingerprint?: {stringValue?: string; nullValue?: null};
        roundRobinCursor?: {integerValue?: string; doubleValue?: number};
        keysJson?: {stringValue?: string};
        cooldownsJson?: {stringValue?: string};
        recentEventsJson?: {stringValue?: string};
        studentTodayJson?: {stringValue?: string};
      };
    };
    const f = json.fields;
    if (!f) return;

    const remoteUpdatedMs = Number(f.updatedAtMs?.integerValue ?? f.updatedAtMs?.doubleValue ?? 0) || 0;
    // If local memory already wrote newer data than Firestore snapshot, do not regress
    if (!force && remoteUpdatedMs > 0 && remoteUpdatedMs < lastPersistedTelemetryUpdatedAtMs) {
      return;
    }
    if (remoteUpdatedMs > 0) {
      lastPersistedTelemetryUpdatedAtMs = Math.max(lastPersistedTelemetryUpdatedAtMs, remoteUpdatedMs);
    }

    const today = getCurrentDayKey();
    const remoteDayKey = f.dayKey?.stringValue || '';
    const isSameDay = remoteDayKey === today;

    if (isSameDay) {
      const remoteGlobal = Number(f.globalTodayCalls?.integerValue ?? f.globalTodayCalls?.doubleValue ?? 0) || 0;
      dailyAiDate = today;
      dailyAiCount = Math.max(0, Math.min(1_000_000, Math.round(remoteGlobal)));

      if (f.studentTodayJson?.stringValue) {
        try {
          const parsedMap = JSON.parse(f.studentTodayJson.stringValue) as Record<string, number>;
          if (parsedMap && typeof parsedMap === 'object') {
            dailyAiByUid.clear();
            for (const [uid, cnt] of Object.entries(parsedMap)) {
              const n = Number(cnt);
              if (uid && Number.isFinite(n) && n > 0) dailyAiByUid.set(uid, Math.round(n));
            }
          }
        } catch {
          // ignore malformed map
        }
      }
    } else if (dailyAiDate !== today) {
      dailyAiDate = today;
      dailyAiCount = 0;
      dailyAiByUid.clear();
    }

    if (f.roundRobinCursor) {
      const rr = Number(f.roundRobinCursor.integerValue ?? f.roundRobinCursor.doubleValue ?? 0);
      if (Number.isFinite(rr) && rr >= 0) aiKeyRoundRobinCursor = Math.round(rr);
    }

    if (f.pinnedKeyIndex) {
      const p = f.pinnedKeyIndex.integerValue !== undefined ? Number(f.pinnedKeyIndex.integerValue) : null;
      pinnedAiKeyIndex = p !== null && Number.isInteger(p) && p >= 1 && p <= 200 ? p : null;
    }
    if (f.lastActiveKeyIndex) {
      const la = f.lastActiveKeyIndex.integerValue !== undefined ? Number(f.lastActiveKeyIndex.integerValue) : null;
      lastActiveAiKeyIndex = la !== null && Number.isInteger(la) && la >= 1 && la <= 200 ? la : null;
    }
    if (f.lastActiveKeyFingerprint) {
      lastActiveAiKeyFingerprint = f.lastActiveKeyFingerprint.stringValue || null;
    }

    if (f.keysJson?.stringValue) {
      try {
        const parsedKeys = JSON.parse(f.keysJson.stringValue) as Record<string, Partial<AiKeyTelemetry>>;
        if (parsedKeys && typeof parsedKeys === 'object') {
          for (const [fp, raw] of Object.entries(parsedKeys)) {
            if (!fp || typeof raw !== 'object' || !raw) continue;
            const entryDay = typeof raw.todayKey === 'string' ? raw.todayKey : remoteDayKey;
            const keepToday = entryDay === today;
            aiKeyTelemetryMap.set(fp, {
              totalCalls: Math.max(0, Number(raw.totalCalls) || 0),
              successCalls: Math.max(0, Number(raw.successCalls) || 0),
              failedCalls: Math.max(0, Number(raw.failedCalls) || 0),
              promptTokens: Math.max(0, Number(raw.promptTokens) || 0),
              completionTokens: Math.max(0, Number(raw.completionTokens) || 0),
              totalTokens: Math.max(0, Number(raw.totalTokens) || 0),
              todayKey: today,
              todayCalls: keepToday ? Math.max(0, Number(raw.todayCalls) || 0) : 0,
              todayTokens: keepToday ? Math.max(0, Number(raw.todayTokens) || 0) : 0,
              latencySumMs: Math.max(0, Number(raw.latencySumMs) || 0),
              latencyCount: Math.max(0, Number(raw.latencyCount) || 0),
              lastLatencyMs: typeof raw.lastLatencyMs === 'number' ? raw.lastLatencyMs : null,
              lastUsedAt: typeof raw.lastUsedAt === 'number' ? raw.lastUsedAt : null,
              lastSuccessAt: typeof raw.lastSuccessAt === 'number' ? raw.lastSuccessAt : null,
              lastErrorAt: typeof raw.lastErrorAt === 'number' ? raw.lastErrorAt : null,
              lastStatus: raw.lastStatus ?? null,
              lastError: typeof raw.lastError === 'string' ? raw.lastError.slice(0, 200) : null,
              manuallyDisabled: Boolean(raw.manuallyDisabled),
              rateLimits: raw.rateLimits && typeof raw.rateLimits === 'object' ? raw.rateLimits : null,
            });
          }
        }
      } catch {
        // ignore malformed keys map
      }
    }

    if (f.cooldownsJson?.stringValue) {
      try {
        const parsedCd = JSON.parse(f.cooldownsJson.stringValue) as Record<string, number>;
        if (parsedCd && typeof parsedCd === 'object') {
          aiKeyCooldowns.clear();
          for (const [fp, until] of Object.entries(parsedCd)) {
            const ms = Number(until);
            if (fp && Number.isFinite(ms) && ms > Date.now()) {
              aiKeyCooldowns.set(fp, ms);
            }
          }
        }
      } catch {
        // ignore malformed cooldowns
      }
    }

    if (f.recentEventsJson?.stringValue) {
      try {
        const parsedEvents = JSON.parse(f.recentEventsJson.stringValue) as AiKeyEvent[];
        if (Array.isArray(parsedEvents)) {
          aiKeyEvents.length = 0;
          for (const ev of parsedEvents.slice(0, 40)) {
            if (ev && typeof ev === 'object' && typeof ev.detail === 'string') {
              aiKeyEvents.push(ev);
            }
          }
        }
      } catch {
        // ignore malformed events
      }
    }
  } catch {
    // stay resilient with in-memory fallback
  }
}

async function persistAiTelemetryToFirestore(bearerOverride?: string): Promise<void> {
  const token = await resolveTelemetryAuthToken(bearerOverride);
  if (!token) return;

  const today = getCurrentDayKey();
  getTodayAiCount();
  const now = Date.now();

  const keysObj: Record<string, AiKeyTelemetry> = {};
  for (const [fp, val] of aiKeyTelemetryMap.entries()) {
    keysObj[fp] = {
      ...val,
      todayKey: val.todayKey === today ? today : today,
      todayCalls: val.todayKey === today ? val.todayCalls : 0,
      todayTokens: val.todayKey === today ? val.todayTokens : 0,
      lastError: val.lastError ? val.lastError.slice(0, 200) : null,
    };
  }

  const cooldownObj: Record<string, number> = {};
  for (const [fp, until] of aiKeyCooldowns.entries()) {
    if (until > now) cooldownObj[fp] = Math.round(until);
  }

  const studentObj: Record<string, number> = {};
  let sCount = 0;
  for (const [uid, cnt] of dailyAiByUid.entries()) {
    if (sCount >= 300) break;
    if (cnt > 0) {
      studentObj[uid] = Math.round(cnt);
      sCount += 1;
    }
  }

  let keysJson = JSON.stringify(keysObj);
  if (keysJson.length > 118_000) keysJson = '{}';
  let cooldownsJson = JSON.stringify(cooldownObj);
  if (cooldownsJson.length > 19_000) cooldownsJson = '{}';
  let recentEventsJson = JSON.stringify(aiKeyEvents.slice(0, 40));
  if (recentEventsJson.length > 39_000) recentEventsJson = JSON.stringify(aiKeyEvents.slice(0, 15));
  let studentTodayJson = JSON.stringify(studentObj);
  if (studentTodayJson.length > 39_000) studentTodayJson = '{}';

  const fields: Record<string, unknown> = {
    schemaVersion: {integerValue: '1'},
    dayKey: {stringValue: today},
    updatedAtMs: {integerValue: String(now)},
    globalTodayCalls: {integerValue: String(Math.max(0, Math.min(1_000_000, Math.round(dailyAiCount))))},
    pinnedKeyIndex:
      pinnedAiKeyIndex !== null && pinnedAiKeyIndex >= 1 && pinnedAiKeyIndex <= 200
        ? {integerValue: String(pinnedAiKeyIndex)}
        : {nullValue: null},
    lastActiveKeyIndex:
      lastActiveAiKeyIndex !== null && lastActiveAiKeyIndex >= 1 && lastActiveAiKeyIndex <= 200
        ? {integerValue: String(lastActiveAiKeyIndex)}
        : {nullValue: null},
    lastActiveKeyFingerprint: lastActiveAiKeyFingerprint
      ? {stringValue: lastActiveAiKeyFingerprint.slice(0, 32)}
      : {nullValue: null},
    roundRobinCursor: {integerValue: String(Math.max(0, Math.min(1_000_000, Math.round(aiKeyRoundRobinCursor))))},
    keysJson: {stringValue: keysJson},
    cooldownsJson: {stringValue: cooldownsJson},
    recentEventsJson: {stringValue: recentEventsJson},
    studentTodayJson: {stringValue: studentTodayJson},
  };

  try {
    const resp = await fetch(getAiTelemetryDocUrl(), {
      method: 'PATCH',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({fields}),
      signal: AbortSignal.timeout(5_000),
    });
    if (resp.ok) {
      lastPersistedTelemetryUpdatedAtMs = now;
      lastTelemetrySyncAtMs = now;
    }
  } catch {
    // non-fatal; will retry on next AI call or admin action
  }
}

function getAiKeyFingerprint(apiKey: string): string {
  return crypto.createHash('sha256').update(apiKey).digest('hex').slice(0, 12);
}

function sanitizeAiErrorText(raw: string, apiKey?: string): string {
  let clean = (raw || '').replace(/[\r\n]+/g, ' ').trim();
  if (apiKey && apiKey.length >= 6) {
    clean = clean.split(apiKey).join('[redacted]');
  }
  clean = clean.replace(/\bgsk_[A-Za-z0-9_-]{8,}\b/g, '[redacted]');
  clean = clean.replace(/\bsk-[A-Za-z0-9_-]{8,}\b/g, '[redacted]');
  return clean.slice(0, 200);
}

function recordAiEvent(params: {
  keyIndex: number | null;
  fingerprint: string | null;
  event: AiKeyEventKind;
  latencyMs?: number | null;
  totalTokens?: number | null;
  status?: string | null;
  detail: string;
}): void {
  aiKeyEvents.unshift({
    id: `${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    at: Date.now(),
    keyIndex: params.keyIndex,
    fingerprint: params.fingerprint,
    event: params.event,
    latencyMs: params.latencyMs ?? null,
    totalTokens: params.totalTokens ?? null,
    status: params.status ?? null,
    detail: params.detail.slice(0, 180),
  });
  if (aiKeyEvents.length > 40) {
    aiKeyEvents.length = 40;
  }
}

function getOrCreateTelemetry(fp: string): AiKeyTelemetry {
  const today = getCurrentDayKey();
  let t = aiKeyTelemetryMap.get(fp);
  if (!t) {
    t = {
      totalCalls: 0,
      successCalls: 0,
      failedCalls: 0,
      promptTokens: 0,
      completionTokens: 0,
      totalTokens: 0,
      todayKey: today,
      todayCalls: 0,
      todayTokens: 0,
      latencySumMs: 0,
      latencyCount: 0,
      lastLatencyMs: null,
      lastUsedAt: null,
      lastSuccessAt: null,
      lastErrorAt: null,
      lastStatus: null,
      lastError: null,
      manuallyDisabled: false,
      rateLimits: null,
    };
    aiKeyTelemetryMap.set(fp, t);
  } else if (t.todayKey !== today) {
    t.todayKey = today;
    t.todayCalls = 0;
    t.todayTokens = 0;
  }
  return t;
}

function parseHeaderNumber(val: string | null): number | null {
  if (!val) return null;
  const n = Number(val.trim());
  return Number.isFinite(n) && n >= 0 ? Math.round(n) : null;
}

function parseRateLimitHeaders(headers: Headers): AiKeyRateLimits | null {
  const limitRequests = parseHeaderNumber(headers.get('x-ratelimit-limit-requests'));
  const remainingRequests = parseHeaderNumber(headers.get('x-ratelimit-remaining-requests'));
  const resetRequests = headers.get('x-ratelimit-reset-requests')?.trim() || null;
  const limitTokens = parseHeaderNumber(headers.get('x-ratelimit-limit-tokens'));
  const remainingTokens = parseHeaderNumber(headers.get('x-ratelimit-remaining-tokens'));
  const resetTokens = headers.get('x-ratelimit-reset-tokens')?.trim() || null;

  if (
    limitRequests === null &&
    remainingRequests === null &&
    !resetRequests &&
    limitTokens === null &&
    remainingTokens === null &&
    !resetTokens
  ) {
    return null;
  }

  return {
    limitRequests,
    remainingRequests,
    resetRequests,
    limitTokens,
    remainingTokens,
    resetTokens,
    updatedAt: Date.now(),
  };
}

function parseAiKeyList(raw: string | undefined): string[] {
  if (!raw) return [];
  return raw
    .split(/[\s,;]+/)
    .map((part) => part.trim().replace(/^['"]+|['"]+$/g, '').trim())
    .filter(Boolean);
}

function getAiKeyEntries(): AiKeyEntry[] {
  const seen = new Set<string>();
  const entries: AiKeyEntry[] = [];
  const pushUnique = (key: string, source: string) => {
    if (!key || seen.has(key)) return;
    seen.add(key);
    entries.push({
      key,
      source,
      index: entries.length + 1,
      fingerprint: getAiKeyFingerprint(key),
    });
  };

  for (const key of parseAiKeyList(process.env.AI_API_KEYS)) {
    pushUnique(key, 'AI_API_KEYS');
  }

  for (const key of parseAiKeyList(process.env.AI_API_KEY)) {
    pushUnique(key, 'AI_API_KEY');
  }

  const numbered = Object.keys(process.env)
    .map((name) => {
      const match = /^AI_API_KEY_(\d+)$/.exec(name);
      return match ? {name, idx: Number(match[1])} : null;
    })
    .filter((item): item is {name: string; idx: number} => item !== null)
    .sort((a, b) => a.idx - b.idx);

  for (const {name} of numbered) {
    for (const key of parseAiKeyList(process.env[name])) {
      pushUnique(key, name);
    }
  }

  return entries;
}

function getAiApiKeys(): string[] {
  return getAiKeyEntries().map((e) => e.key);
}

function getKeyCooldownUntil(apiKey: string, now = Date.now()): number {
  const fp = getAiKeyFingerprint(apiKey);
  const until = aiKeyCooldowns.get(fp);
  if (!until) return 0;
  if (until <= now) {
    aiKeyCooldowns.delete(fp);
    return 0;
  }
  return until;
}

function markAiKeyCooldown(apiKey: string, durationMs: number): void {
  const safeMs = Math.max(5_000, Math.min(durationMs, 24 * 60 * 60 * 1000));
  aiKeyCooldowns.set(getAiKeyFingerprint(apiKey), Date.now() + safeMs);
}

function clearAiKeyCooldown(apiKey: string): void {
  aiKeyCooldowns.delete(getAiKeyFingerprint(apiKey));
}

function getAiPoolStatus(): {
  total: number;
  available: number;
  coolingDown: number;
  manuallyDisabled: number;
  pinnedKeyIndex: number | null;
  lastActiveKeyIndex: number | null;
} {
  const entries = getAiKeyEntries();
  const now = Date.now();
  let coolingDown = 0;
  let manuallyDisabled = 0;
  for (const entry of entries) {
    const t = getOrCreateTelemetry(entry.fingerprint);
    if (t.manuallyDisabled) {
      manuallyDisabled += 1;
    } else if (getKeyCooldownUntil(entry.key, now) > now) {
      coolingDown += 1;
    }
  }
  const effectivePin =
    pinnedAiKeyIndex !== null && pinnedAiKeyIndex >= 1 && pinnedAiKeyIndex <= entries.length
      ? pinnedAiKeyIndex
      : null;
  return {
    total: entries.length,
    available: Math.max(0, entries.length - coolingDown - manuallyDisabled),
    coolingDown,
    manuallyDisabled,
    pinnedKeyIndex: effectivePin,
    lastActiveKeyIndex:
      lastActiveAiKeyIndex !== null && lastActiveAiKeyIndex <= entries.length ? lastActiveAiKeyIndex : null,
  };
}

function getOrderedAiKeyEntries(entries: AiKeyEntry[]): AiKeyEntry[] {
  const enabled = entries.filter((entry) => !getOrCreateTelemetry(entry.fingerprint).manuallyDisabled);
  if (enabled.length === 0) return [];
  if (enabled.length === 1) return enabled;

  const now = Date.now();
  const start = aiKeyRoundRobinCursor % enabled.length;
  aiKeyRoundRobinCursor = (aiKeyRoundRobinCursor + 1) % enabled.length;

  const rotated: AiKeyEntry[] = [];
  for (let i = 0; i < enabled.length; i++) {
    rotated.push(enabled[(start + i) % enabled.length]);
  }

  // If admin pinned a specific key and it is enabled, try it first (while preserving failover)
  const pinnedEntry =
    pinnedAiKeyIndex !== null ? rotated.find((entry) => entry.index === pinnedAiKeyIndex) : undefined;
  const withoutPinned = pinnedEntry ? rotated.filter((entry) => entry.index !== pinnedEntry.index) : rotated;

  const ready: AiKeyEntry[] = [];
  const cooling: Array<{entry: AiKeyEntry; until: number}> = [];
  for (const entry of withoutPinned) {
    const until = getKeyCooldownUntil(entry.key, now);
    if (until > now) {
      cooling.push({entry, until});
    } else {
      ready.push(entry);
    }
  }
  cooling.sort((a, b) => a.until - b.until);

  if (pinnedEntry) {
    const pinnedUntil = getKeyCooldownUntil(pinnedEntry.key, now);
    if (pinnedUntil <= now) {
      return [pinnedEntry, ...ready, ...cooling.map((item) => item.entry)];
    }
    return [...ready, pinnedEntry, ...cooling.map((item) => item.entry)];
  }

  return [...ready, ...cooling.map((item) => item.entry)];
}

function detectAiProviderName(baseUrl: string): string {
  const lower = baseUrl.toLowerCase();
  if (lower.includes('groq.com')) return 'Groq';
  if (lower.includes('openai.com')) return 'OpenAI';
  if (lower.includes('openrouter.ai')) return 'OpenRouter';
  if (lower.includes('deepseek.com')) return 'DeepSeek';
  if (lower.includes('generativelanguage.googleapis.com')) return 'Gemini';
  if (lower.includes('together.xyz')) return 'Together AI';
  return 'OpenAI-Compatible';
}

function parseRetryAfterMs(headerVal: string | null): number | null {
  if (!headerVal) return null;
  const trimmed = headerVal.trim();
  const secs = Number(trimmed);
  if (Number.isFinite(secs) && secs >= 0) {
    return Math.max(5_000, Math.min(secs * 1000, 6 * 60 * 60 * 1000));
  }
  const dateMs = Date.parse(trimmed);
  if (Number.isFinite(dateMs)) {
    const diff = dateMs - Date.now();
    if (diff > 0) return Math.max(5_000, Math.min(diff, 6 * 60 * 60 * 1000));
  }
  return null;
}

class AiProviderHttpError extends Error {
  status: number;
  detail: string;
  retryAfterMs: number | null;
  rateLimits: AiKeyRateLimits | null;

  constructor(
    status: number,
    detail: string,
    retryAfterMs: number | null,
    rateLimits: AiKeyRateLimits | null = null,
  ) {
    super(`AI provider returned HTTP ${status}${detail ? `: ${detail.slice(0, 180)}` : ''}`);
    this.name = 'AiProviderHttpError';
    this.status = status;
    this.detail = detail;
    this.retryAfterMs = retryAfterMs;
    this.rateLimits = rateLimits;
  }
}

function computeFailoverCooldownMs(err: unknown): number | null {
  if (err instanceof AiProviderHttpError) {
    if (err.status === 401 || err.status === 403) {
      return 6 * 60 * 60 * 1000;
    }
    if (err.status === 402) {
      return 60 * 60 * 1000;
    }
    if (err.status === 429) {
      if (err.retryAfterMs !== null) return err.retryAfterMs;
      if (/day|daily|tpd|quota|exceeded|insufficient|credit/i.test(err.detail)) {
        return 10 * 60 * 1000;
      }
      return 60 * 1000;
    }
    if (err.status >= 500 && err.status <= 599) {
      return 15 * 1000;
    }
    return null;
  }
  return 15 * 1000;
}

function getActiveAiModel(): string {
  return (process.env.AI_MODEL || DEFAULT_AI_MODEL).trim() || DEFAULT_AI_MODEL;
}

function resolveAiBaseUrl(): string | null {
  const rawBaseUrl = (process.env.AI_BASE_URL || DEFAULT_AI_BASE_URL).trim().replace(/\/+$/, '');
  try {
    const parsed = new URL(rawBaseUrl);
    const isLocal = parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1';
    if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && isLocal)) {
      return null;
    }
    return rawBaseUrl;
  } catch {
    return null;
  }
}

function getAiConfig(): AiConfig | null {
  const apiKeys = getAiApiKeys();
  if (apiKeys.length === 0) return null;
  const baseUrl = resolveAiBaseUrl();
  if (!baseUrl) {
    console.error('Invalid AI_BASE_URL; only https:// (or localhost http://) is allowed.');
    return null;
  }
  return {apiKey: apiKeys[0], apiKeys, baseUrl, model: getActiveAiModel()};
}

function extractJsonObject(raw: string): string {
  const trimmed = raw.trim();
  const fenceMatch = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenceMatch ? fenceMatch[1].trim() : trimmed;
  const firstBrace = candidate.indexOf('{');
  const lastBrace = candidate.lastIndexOf('}');
  if (firstBrace !== -1 && lastBrace > firstBrace) {
    return candidate.slice(firstBrace, lastBrace + 1);
  }
  return candidate;
}

function stripReasoningTags(raw: string): string {
  return raw.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
}

interface AiCallMeta {
  keyIndex: number;
  fingerprint: string;
  latencyMs: number;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  rateLimits: AiKeyRateLimits | null;
}

async function callSingleAiEntry(params: {
  entry: AiKeyEntry;
  baseUrl: string;
  model: string;
  messages: Array<{role: 'system' | 'user'; content: string}>;
  useJsonFormat: boolean;
  maxTokens: number;
  timeoutMs: number;
}): Promise<{text: string; meta: AiCallMeta}> {
  const {entry, baseUrl, model, messages, useJsonFormat, maxTokens, timeoutMs} = params;
  const body: Record<string, unknown> = {
    model,
    messages,
    temperature: 0.1,
    max_tokens: maxTokens,
  };
  if (useJsonFormat) {
    body.response_format = {type: 'json_object'};
  }

  const startedAt = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const telemetry = getOrCreateTelemetry(entry.fingerprint);

  try {
    const resp = await fetch(`${baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${entry.key}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
      signal: controller.signal,
    });

    const latencyMs = Date.now() - startedAt;
    const rateLimits = parseRateLimitHeaders(resp.headers);
    if (rateLimits) {
      telemetry.rateLimits = rateLimits;
    }

    if (!resp.ok) {
      let errDetail = '';
      try {
        const rawErrBody = await resp.text();
        if (rawErrBody) {
          try {
            const errJson = JSON.parse(rawErrBody) as {error?: {message?: string} | string; message?: string};
            errDetail =
              (typeof errJson?.error === 'object' ? errJson.error?.message : errJson?.error) ||
              errJson?.message ||
              rawErrBody;
          } catch {
            errDetail = rawErrBody;
          }
        }
      } catch {
        errDetail = '';
      }
      const safeDetail = sanitizeAiErrorText(errDetail, entry.key);
      throw new AiProviderHttpError(resp.status, safeDetail, parseRetryAfterMs(resp.headers.get('retry-after')), rateLimits);
    }

    const data = (await resp.json()) as {
      choices?: Array<{
        message?: {
          content?: string | Array<{type?: string; text?: string}> | null;
        };
      }>;
      usage?: {
        prompt_tokens?: number;
        completion_tokens?: number;
        total_tokens?: number;
      };
    };

    const promptTokens = Number.isFinite(Number(data.usage?.prompt_tokens)) ? Math.max(0, Math.round(Number(data.usage?.prompt_tokens))) : 0;
    const completionTokens = Number.isFinite(Number(data.usage?.completion_tokens))
      ? Math.max(0, Math.round(Number(data.usage?.completion_tokens)))
      : 0;
    const totalTokens = Number.isFinite(Number(data.usage?.total_tokens))
      ? Math.max(0, Math.round(Number(data.usage?.total_tokens)))
      : promptTokens + completionTokens;

    let text = '';
    const content = data.choices?.[0]?.message?.content;
    if (typeof content === 'string') {
      text = stripReasoningTags(content);
    } else if (Array.isArray(content)) {
      text = stripReasoningTags(
        content
          .map((part) => (typeof part?.text === 'string' ? part.text : ''))
          .join(''),
      );
    }

    return {
      text,
      meta: {
        keyIndex: entry.index,
        fingerprint: entry.fingerprint,
        latencyMs,
        promptTokens,
        completionTokens,
        totalTokens,
        rateLimits,
      },
    };
  } finally {
    clearTimeout(timer);
  }
}

async function callAiChatWithMeta(params: {
  config: AiConfig;
  systemInstruction?: string;
  userInput: string;
  jsonMode?: boolean;
  maxTokens?: number;
  timeoutMs?: number;
  eventLabel?: AiKeyEventKind;
}): Promise<{text: string; meta: AiCallMeta}> {
  const {
    config,
    systemInstruction,
    userInput,
    jsonMode = false,
    maxTokens = 2048,
    timeoutMs = 30_000,
    eventLabel = 'success',
  } = params;

  const messages: Array<{role: 'system' | 'user'; content: string}> = [];
  if (systemInstruction) {
    messages.push({role: 'system', content: systemInstruction});
  }
  messages.push({role: 'user', content: userInput});

  await hydrateAiTelemetryFromFirestore();

  const envEntries = getAiKeyEntries();
  const candidates =
    envEntries.length > 0
      ? getOrderedAiKeyEntries(envEntries)
      : [
          {
            key: config.apiKey,
            source: 'AI_API_KEY',
            index: 1,
            fingerprint: getAiKeyFingerprint(config.apiKey),
          },
        ];

  if (candidates.length === 0) {
    throw new Error('جميع مفاتيح الذكاء الاصطناعي موقوفة يدوياً من لوحة الإدارة.');
  }

  const totalBudgetMs = candidates.length > 1 ? Math.max(timeoutMs, 45_000) : timeoutMs;
  const deadlineMs = Date.now() + totalBudgetMs;

  let lastErr: unknown = null;
  let attemptsMade = 0;

  for (const entry of candidates) {
    const remainingMs = deadlineMs - Date.now();
    if (attemptsMade > 0 && remainingMs < 4_000) {
      break;
    }
    attemptsMade += 1;
    const attemptTimeoutMs =
      candidates.length > 1 ? Math.max(4_000, Math.min(timeoutMs, remainingMs, 20_000)) : timeoutMs;

    const telemetry = getOrCreateTelemetry(entry.fingerprint);
    const attemptStart = Date.now();

    try {
      let res: {text: string; meta: AiCallMeta};
      try {
        res = await callSingleAiEntry({
          entry,
          baseUrl: config.baseUrl,
          model: config.model,
          messages,
          useJsonFormat: jsonMode,
          maxTokens,
          timeoutMs: attemptTimeoutMs,
        });
      } catch (innerErr) {
        if (jsonMode && innerErr instanceof AiProviderHttpError && innerErr.status === 400) {
          res = await callSingleAiEntry({
            entry,
            baseUrl: config.baseUrl,
            model: config.model,
            messages,
            useJsonFormat: false,
            maxTokens,
            timeoutMs: Math.max(4_000, Math.min(attemptTimeoutMs, deadlineMs - Date.now())),
          });
        } else {
          throw innerErr;
        }
      }

      const now = Date.now();
      clearAiKeyCooldown(entry.key);
      telemetry.totalCalls += 1;
      telemetry.successCalls += 1;
      telemetry.todayCalls += 1;
      telemetry.promptTokens += res.meta.promptTokens;
      telemetry.completionTokens += res.meta.completionTokens;
      telemetry.totalTokens += res.meta.totalTokens;
      telemetry.todayTokens += res.meta.totalTokens;
      telemetry.latencySumMs += res.meta.latencyMs;
      telemetry.latencyCount += 1;
      telemetry.lastLatencyMs = res.meta.latencyMs;
      telemetry.lastUsedAt = now;
      telemetry.lastSuccessAt = now;
      telemetry.lastStatus = 'ok';
      telemetry.lastError = null;
      lastActiveAiKeyIndex = entry.index;
      lastActiveAiKeyFingerprint = entry.fingerprint;

      recordAiEvent({
        keyIndex: entry.index,
        fingerprint: entry.fingerprint,
        event: attemptsMade > 1 ? 'failover' : eventLabel,
        latencyMs: res.meta.latencyMs,
        totalTokens: res.meta.totalTokens,
        status: '200',
        detail:
          attemptsMade > 1
            ? `نجح المفتاح #${entry.index} بعد التبديل التلقائي (${res.meta.totalTokens} توكن)`
            : `نجح الطلب عبر المفتاح #${entry.index} (${res.meta.totalTokens} توكن)`,
      });

      await persistAiTelemetryToFirestore();
      return res;
    } catch (err) {
      lastErr = err;
      const now = Date.now();
      const latencyMs = Date.now() - attemptStart;
      telemetry.totalCalls += 1;
      telemetry.failedCalls += 1;
      telemetry.todayCalls += 1;
      telemetry.lastLatencyMs = latencyMs;
      telemetry.lastUsedAt = now;
      telemetry.lastErrorAt = now;
      telemetry.lastStatus = err instanceof AiProviderHttpError ? err.status : 'network';
      telemetry.lastError = sanitizeAiErrorText(err instanceof Error ? err.message : 'Request failed', entry.key);

      const cooldownMs = computeFailoverCooldownMs(err);
      if (cooldownMs === null) {
        recordAiEvent({
          keyIndex: entry.index,
          fingerprint: entry.fingerprint,
          event: 'error',
          latencyMs,
          status: String(telemetry.lastStatus),
          detail: telemetry.lastError || 'خطأ في صيغة الطلب',
        });
        await persistAiTelemetryToFirestore();
        throw err;
      }

      markAiKeyCooldown(entry.key, cooldownMs);
      recordAiEvent({
        keyIndex: entry.index,
        fingerprint: entry.fingerprint,
        event: candidates.length > 1 ? 'failover' : 'error',
        latencyMs,
        status: String(telemetry.lastStatus),
        detail: `فشل المفتاح #${entry.index} (${telemetry.lastStatus}) — إيقاف مؤقت ${Math.round(cooldownMs / 1000)} ث${candidates.length > 1 ? ' والتبديل للمفتاح التالي' : ''}`,
      });
    }
  }

  await persistAiTelemetryToFirestore();
  if (attemptsMade > 1 && lastErr instanceof Error) {
    throw new Error(`${lastErr.message} (all ${attemptsMade} attempted AI keys failed)`);
  }
  throw lastErr instanceof Error ? lastErr : new Error('AI provider request failed');
}

async function callAiChat(params: {
  config: AiConfig;
  systemInstruction?: string;
  userInput: string;
  jsonMode?: boolean;
  maxTokens?: number;
  timeoutMs?: number;
}): Promise<string> {
  const res = await callAiChatWithMeta(params);
  return res.text;
}

function buildAiAdminStatusSnapshot(platformSettings: CachedPlatformSettings) {
  const entries = getAiKeyEntries();
  const baseUrl = resolveAiBaseUrl() || DEFAULT_AI_BASE_URL;
  const model = getActiveAiModel();
  const now = Date.now();
  const aiUsedToday = getTodayAiCount();
  const aiLimit = platformSettings.aiDailyLimit;
  const aiUsagePct = aiLimit > 0 ? Math.min(100, Math.round((aiUsedToday / aiLimit) * 100)) : 0;

  let coolingDownCount = 0;
  let disabledCount = 0;
  let totalCalls = 0;
  let successCalls = 0;
  let failedCalls = 0;
  let promptTokens = 0;
  let completionTokens = 0;
  let totalTokens = 0;
  let todayCalls = 0;
  let todayTokens = 0;

  const keys = entries.map((entry) => {
    const t = getOrCreateTelemetry(entry.fingerprint);
    const cooldownUntil = getKeyCooldownUntil(entry.key, now);
    const cooldownRemainingSec = cooldownUntil > now ? Math.ceil((cooldownUntil - now) / 1000) : 0;
    const isCooling = !t.manuallyDisabled && cooldownRemainingSec > 0;

    if (t.manuallyDisabled) disabledCount += 1;
    else if (isCooling) coolingDownCount += 1;

    totalCalls += t.totalCalls;
    successCalls += t.successCalls;
    failedCalls += t.failedCalls;
    promptTokens += t.promptTokens;
    completionTokens += t.completionTokens;
    totalTokens += t.totalTokens;
    todayCalls += t.todayCalls;
    todayTokens += t.todayTokens;

    const isPinned = pinnedAiKeyIndex === entry.index;
    const isLastActive = lastActiveAiKeyIndex === entry.index && lastActiveAiKeyFingerprint === entry.fingerprint;

    let status: 'active' | 'ready' | 'cooling' | 'disabled' | 'error' = 'ready';
    if (t.manuallyDisabled) status = 'disabled';
    else if (isCooling) status = 'cooling';
    else if (t.lastStatus && t.lastStatus !== 'ok' && (!t.lastSuccessAt || (t.lastErrorAt || 0) > t.lastSuccessAt)) status = 'error';
    else if (isLastActive) status = 'active';

    return {
      index: entry.index,
      id: entry.fingerprint,
      source: entry.source,
      status,
      manuallyDisabled: t.manuallyDisabled,
      cooldownRemainingSec,
      isPinned,
      isLastActive,
      totalCalls: t.totalCalls,
      successCalls: t.successCalls,
      failedCalls: t.failedCalls,
      todayCalls: t.todayCalls,
      promptTokens: t.promptTokens,
      completionTokens: t.completionTokens,
      totalTokens: t.totalTokens,
      todayTokens: t.todayTokens,
      avgLatencyMs: t.latencyCount > 0 ? Math.round(t.latencySumMs / t.latencyCount) : null,
      lastLatencyMs: t.lastLatencyMs,
      lastUsedAt: t.lastUsedAt,
      lastSuccessAt: t.lastSuccessAt,
      lastErrorAt: t.lastErrorAt,
      lastStatus: t.lastStatus,
      lastError: t.lastError,
      rateLimits: t.rateLimits,
    };
  });

  const enabledReady = keys.filter((k) => !k.manuallyDisabled && k.cooldownRemainingSec === 0);
  let nextKeyIndex: number | null = null;
  if (pinnedAiKeyIndex !== null && enabledReady.some((k) => k.index === pinnedAiKeyIndex)) {
    nextKeyIndex = pinnedAiKeyIndex;
  } else if (enabledReady.length > 0) {
    const enabledEntries = entries.filter((e) => !getOrCreateTelemetry(e.fingerprint).manuallyDisabled);
    const rrIdx = enabledEntries.length > 0 ? aiKeyRoundRobinCursor % enabledEntries.length : 0;
    const rotated = enabledEntries.length > 0 ? enabledEntries[rrIdx] : null;
    if (rotated && enabledReady.some((k) => k.index === rotated.index)) {
      nextKeyIndex = rotated.index;
    } else {
      nextKeyIndex = enabledReady[0].index;
    }
  }

  return {
    ok: true,
    configured: entries.length > 0 && Boolean(resolveAiBaseUrl()),
    provider: detectAiProviderName(baseUrl),
    baseUrl,
    model,
    aiGradingEnabled: platformSettings.aiGradingEnabled,
    aiUsedToday,
    aiDailyLimit: aiLimit,
    aiPerStudentDailyLimit: platformSettings.aiPerStudentDailyLimit,
    aiUsagePct,
    aiNearLimit: aiLimit > 0 && aiUsagePct >= 80,
    pool: {
      total: entries.length,
      available: Math.max(0, entries.length - coolingDownCount - disabledCount),
      coolingDown: coolingDownCount,
      manuallyDisabled: disabledCount,
      pinnedKeyIndex:
        pinnedAiKeyIndex !== null && pinnedAiKeyIndex >= 1 && pinnedAiKeyIndex <= entries.length
          ? pinnedAiKeyIndex
          : null,
      lastActiveKeyIndex:
        lastActiveAiKeyIndex !== null && lastActiveAiKeyIndex <= entries.length ? lastActiveAiKeyIndex : null,
      nextKeyIndex,
    },
    totals: {
      totalCalls,
      successCalls,
      failedCalls,
      todayCalls,
      promptTokens,
      completionTokens,
      totalTokens,
      todayTokens,
    },
    keys,
    recentEvents: aiKeyEvents,
    dayKey: getCurrentDayKey(),
    updatedAtMs: lastPersistedTelemetryUpdatedAtMs || Date.now(),
    persisted: Boolean(process.env.FIREBASE_SERVICE_ACCOUNT_JSON?.trim()),
    note: 'القيم محفوظة في قاعدة البيانات على مدار 24 ساعة (بتوقيت القاهرة) وتتحدث لحظياً مع أي تغيير.',
  };
}

// ---------------------------------------------------------------------------
// In-memory rate limiting & cached platform settings (no extra IAM needed)
// ---------------------------------------------------------------------------
interface RateBucket {
  count: number;
  resetAt: number;
}

const rateBuckets = new Map<string, RateBucket>();

function consumeRateLimit(key: string, maxRequests: number, windowMs: number): boolean {
  const now = Date.now();
  const bucket = rateBuckets.get(key);
  if (!bucket || now >= bucket.resetAt) {
    rateBuckets.set(key, {count: 1, resetAt: now + windowMs});
    return true;
  }
  if (bucket.count >= maxRequests) return false;
  bucket.count += 1;
  return true;
}

if (process.env.VERCEL !== '1') {
  setInterval(() => {
    const now = Date.now();
    for (const [k, v] of rateBuckets.entries()) {
      if (now >= v.resetAt) rateBuckets.delete(k);
    }
  }, 15 * 60 * 1000).unref();
}

let dailyAiCount = 0;
let dailyAiDate = getCurrentDayKey();
const dailyAiByUid = new Map<string, number>();

function getTodayAiCount(): number {
  const today = getCurrentDayKey();
  if (today !== dailyAiDate) {
    dailyAiDate = today;
    dailyAiCount = 0;
    dailyAiByUid.clear();
  }
  return dailyAiCount;
}

function getTodayUserAiCount(uid: string): number {
  getTodayAiCount();
  return dailyAiByUid.get(uid) || 0;
}

function incrementTodayAiCount(uid?: string): void {
  getTodayAiCount();
  dailyAiCount += 1;
  if (uid) {
    dailyAiByUid.set(uid, (dailyAiByUid.get(uid) || 0) + 1);
  }
}

interface CachedPlatformSettings {
  aiGradingEnabled: boolean;
  aiDailyLimit: number;
  aiPerStudentDailyLimit: number;
  fetchedAt: number;
}

let settingsCache: CachedPlatformSettings | null = null;

async function fetchPlatformSettings(idToken: string): Promise<CachedPlatformSettings> {
  if (settingsCache && Date.now() - settingsCache.fetchedAt < 60_000) {
    return settingsCache;
  }
  const fallback: CachedPlatformSettings = {
    aiGradingEnabled: true,
    aiDailyLimit: 250,
    aiPerStudentDailyLimit: 10,
    fetchedAt: Date.now(),
  };
  try {
    const url = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(
      FIREBASE_PROJECT_ID,
    )}/databases/${encodeURIComponent(FIRESTORE_DB_ID)}/documents/settings/platform`;
    const resp = await fetch(url, {
      headers: {Authorization: `Bearer ${idToken}`},
    });
    if (!resp.ok) {
      settingsCache = fallback;
      return fallback;
    }
    const json = (await resp.json()) as {
      fields?: {
        aiGradingEnabled?: {booleanValue?: boolean};
        aiDailyLimit?: {integerValue?: string; doubleValue?: number};
        aiPerStudentDailyLimit?: {integerValue?: string; doubleValue?: number};
      };
    };
    const aiGradingEnabled = json.fields?.aiGradingEnabled?.booleanValue ?? true;
    const rawLimit = json.fields?.aiDailyLimit?.integerValue ?? json.fields?.aiDailyLimit?.doubleValue;
    const parsedLimit = rawLimit !== undefined ? Number(rawLimit) : 250;
    const rawPerStudent =
      json.fields?.aiPerStudentDailyLimit?.integerValue ?? json.fields?.aiPerStudentDailyLimit?.doubleValue;
    const parsedPerStudent = rawPerStudent !== undefined ? Number(rawPerStudent) : 10;
    settingsCache = {
      aiGradingEnabled,
      aiDailyLimit: Number.isFinite(parsedLimit) && parsedLimit >= 0 ? Math.round(parsedLimit) : 250,
      aiPerStudentDailyLimit:
        Number.isFinite(parsedPerStudent) && parsedPerStudent >= 0 ? Math.round(parsedPerStudent) : 10,
      fetchedAt: Date.now(),
    };
    return settingsCache;
  } catch {
    return fallback;
  }
}

interface StaffRoleInfo {
  role: 'admin' | 'viewer' | 'teacher' | 'librarian';
  isActive: boolean;
  canBroadcast: boolean;
  displayName?: string;
  allowedSubjects?: string[];
  allowedGrades?: number[];
  driveFolderName?: string;
  driveFolderId?: string;
}

async function getCallerStaffRole(decoded: DecodedIdToken, idToken: string): Promise<StaffRoleInfo | null> {
  if (decoded.email_verified && decoded.email === BOOTSTRAP_ADMIN_EMAIL) {
    const rawName = (decoded as DecodedIdToken & {name?: unknown}).name;
    const displayName = typeof rawName === 'string' && rawName.trim() ? rawName.trim() : 'مدير المنصة';
    return {role: 'admin', isActive: true, canBroadcast: true, displayName};
  }
  try {
    const url = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(
      FIREBASE_PROJECT_ID,
    )}/databases/${encodeURIComponent(FIRESTORE_DB_ID)}/documents/admins/${encodeURIComponent(
      decoded.uid,
    )}`;
    const resp = await fetch(url, {
      headers: {Authorization: `Bearer ${idToken}`},
    });
    if (!resp.ok) return null;
    const json = (await resp.json()) as {
      fields?: {
        role?: {stringValue?: string};
        isActive?: {booleanValue?: boolean};
        canBroadcast?: {booleanValue?: boolean};
        displayName?: {stringValue?: string};
        driveFolderName?: {stringValue?: string};
        driveFolderId?: {stringValue?: string};
        allowedSubjects?: {arrayValue?: {values?: Array<{stringValue?: string}>}};
        allowedGrades?: {arrayValue?: {values?: Array<{integerValue?: string; doubleValue?: number}>}};
      };
    };
    const role = json.fields?.role?.stringValue;
    if (role !== 'admin' && role !== 'viewer' && role !== 'teacher' && role !== 'librarian') {
      return null;
    }
    const isActive = json.fields?.isActive?.booleanValue !== false;
    const canBroadcast = json.fields?.canBroadcast?.booleanValue !== false;
    const displayName = (json.fields?.displayName?.stringValue || '').trim();
    const driveFolderName = (json.fields?.driveFolderName?.stringValue || '').trim();
    const driveFolderId = (json.fields?.driveFolderId?.stringValue || '').trim();
    const allowedSubjects = (json.fields?.allowedSubjects?.arrayValue?.values || [])
      .map((v) => (v.stringValue || '').trim())
      .filter(Boolean);
    const allowedGrades = (json.fields?.allowedGrades?.arrayValue?.values || [])
      .map((v) => {
        const num = v.integerValue !== undefined ? Number(v.integerValue) : Number(v.doubleValue);
        return Number.isInteger(num) ? num : NaN;
      })
      .filter((n) => Number.isInteger(n) && n >= 4 && n <= 9);
    return {
      role,
      isActive,
      canBroadcast,
      displayName,
      driveFolderName,
      driveFolderId,
      allowedSubjects,
      allowedGrades,
    };
  } catch {
    return null;
  }
}

async function isCallerAdmin(decoded: DecodedIdToken, idToken: string): Promise<boolean> {
  const info = await getCallerStaffRole(decoded, idToken);
  return Boolean(info && info.role === 'admin' && info.isActive);
}

const GRADE_NAME_MAP_SERVER: Record<number, string> = {
  4: 'الصف الرابع الابتدائي',
  5: 'الصف الخامس الابتدائي',
  6: 'الصف السادس الابتدائي',
  7: 'الصف الأول الإعدادي',
  8: 'الصف الثاني الإعدادي',
  9: 'الصف الثالث الإعدادي',
};

async function fetchCallerStudentProfile(
  decoded: DecodedIdToken,
  idToken: string,
): Promise<{displayName?: string; gradeId?: number} | null> {
  try {
    const url = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(
      FIREBASE_PROJECT_ID,
    )}/databases/${encodeURIComponent(FIRESTORE_DB_ID)}/documents/students/${encodeURIComponent(
      decoded.uid,
    )}`;
    const resp = await fetch(url, {
      headers: {Authorization: `Bearer ${idToken}`},
      signal: AbortSignal.timeout(8_000),
    });
    if (!resp.ok) return null;
    const json = (await resp.json()) as {
      fields?: {
        displayName?: {stringValue?: string};
        gradeId?: {integerValue?: string; doubleValue?: number};
      };
    };
    const displayName = (json.fields?.displayName?.stringValue || '').trim().slice(0, 100);
    const rawGrade =
      json.fields?.gradeId?.integerValue !== undefined
        ? Number(json.fields.gradeId.integerValue)
        : Number(json.fields?.gradeId?.doubleValue);
    const gradeId = Number.isInteger(rawGrade) && rawGrade >= 4 && rawGrade <= 9 ? rawGrade : undefined;
    return {displayName: displayName || undefined, gradeId};
  } catch {
    return null;
  }
}

interface AuthedRequest extends Request {
  decodedToken?: DecodedIdToken;
  rawIdToken?: string;
}

async function requireVerifiedUser(req: AuthedRequest, res: Response, next: NextFunction): Promise<void> {
  const header = req.headers.authorization || '';
  if (!header.startsWith('Bearer ')) {
    res.status(401).json({ok: false, error: 'يجب تسجيل الدخول بحساب Google أولًا.'});
    return;
  }
  const token = header.slice('Bearer '.length).trim();
  if (!token) {
    res.status(401).json({ok: false, error: 'رمز التحقق مفقود.'});
    return;
  }
  try {
    const decoded = await verifyFirebaseIdToken(token);
    if (!decoded.email_verified) {
      res.status(403).json({ok: false, error: 'يجب توثيق البريد الإلكتروني أولًا.'});
      return;
    }
    req.decodedToken = decoded;
    req.rawIdToken = token;
    next();
  } catch {
    res.status(401).json({ok: false, error: 'انتهت جلسة الدخول. يرجى تسجيل الدخول مرة أخرى.'});
  }
}

async function requireFullAdmin(req: AuthedRequest, res: Response, next: NextFunction): Promise<void> {
  const decoded = req.decodedToken;
  const token = req.rawIdToken;
  if (!decoded || !token) {
    res.status(401).json({ok: false, error: 'يجب تسجيل الدخول أولًا.'});
    return;
  }
  const allowed = await isCallerAdmin(decoded, token);
  if (!allowed) {
    res.status(403).json({ok: false, error: 'هذه العملية مخصصة لإدارة المنصة فقط.'});
    return;
  }
  next();
}

function sameOriginGuard(req: Request, res: Response, next: NextFunction): void {
  const origin = req.headers.origin;
  if (!origin) {
    next();
    return;
  }
  try {
    const originHost = new URL(origin).host.toLowerCase();
    const forwardedHost = String(req.headers['x-forwarded-host'] || '').split(',')[0].trim().toLowerCase();
    const host = String(req.headers.host || '').toLowerCase();
    if (originHost === host || (forwardedHost && originHost === forwardedHost)) {
      next();
      return;
    }
    res.status(403).json({ok: false, error: 'مصدر الطلب غير مسموح به.'});
  } catch {
    res.status(403).json({ok: false, error: 'مصدر الطلب غير صالح.'});
  }
}

function getVapidConfig(): {publicKey: string; privateKey: string; subject: string} | null {
  const publicKey = (process.env.VAPID_PUBLIC_KEY || '').trim();
  const privateKey = (process.env.VAPID_PRIVATE_KEY || '').trim();
  const rawSubject = (process.env.VAPID_SUBJECT || `mailto:${BOOTSTRAP_ADMIN_EMAIL}`).trim();
  if (!publicKey || !privateKey) return null;
  const subject =
    rawSubject.startsWith('mailto:') || rawSubject.startsWith('https://')
      ? rawSubject
      : `mailto:${rawSubject}`;
  return {publicKey, privateKey, subject};
}

function sanitizePushUrl(raw: unknown): string {
  if (typeof raw !== 'string') return '/';
  const trimmed = raw.trim();
  if (trimmed.startsWith('/') && !trimmed.startsWith('//')) {
    return trimmed.slice(0, 240);
  }
  return '/';
}

interface StoredPushSub {
  docName: string;
  uid: string;
  role: string;
  gradeId?: number;
  endpoint: string;
  p256dh: string;
  auth: string;
}

async function listPushSubscriptionsViaRest(idToken: string): Promise<StoredPushSub[]> {
  const baseUrl = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(
    FIREBASE_PROJECT_ID,
  )}/databases/${encodeURIComponent(FIRESTORE_DB_ID)}/documents/pushSubscriptions?pageSize=300`;
  const resp = await fetch(baseUrl, {
    headers: {Authorization: `Bearer ${idToken}`},
    signal: AbortSignal.timeout(10_000),
  });
  if (!resp.ok) return [];
  const data = (await resp.json()) as {
    documents?: Array<{
      name?: string;
      fields?: {
        uid?: {stringValue?: string};
        role?: {stringValue?: string};
        gradeId?: {integerValue?: string; doubleValue?: number};
        endpoint?: {stringValue?: string};
        p256dh?: {stringValue?: string};
        auth?: {stringValue?: string};
      };
    }>;
  };
  const docs = Array.isArray(data.documents) ? data.documents : [];
  const results: StoredPushSub[] = [];
  for (const d of docs) {
    const f = d.fields;
    const endpoint = f?.endpoint?.stringValue || '';
    const p256dh = f?.p256dh?.stringValue || '';
    const auth = f?.auth?.stringValue || '';
    if (!d.name || !endpoint.startsWith('https://') || !p256dh || !auth) continue;
    const rawGrade = f?.gradeId?.integerValue ?? f?.gradeId?.doubleValue;
    results.push({
      docName: d.name,
      uid: f?.uid?.stringValue || '',
      role: f?.role?.stringValue || 'student',
      gradeId: rawGrade !== undefined ? Number(rawGrade) : undefined,
      endpoint,
      p256dh,
      auth,
    });
  }
  return results;
}

async function deleteFirestoreDocViaRest(docName: string, idToken: string): Promise<void> {
  const url = `https://firestore.googleapis.com/v1/${docName}`;
  await fetch(url, {
    method: 'DELETE',
    headers: {Authorization: `Bearer ${idToken}`},
    signal: AbortSignal.timeout(8_000),
  }).catch(() => {});
}

function parseAdminEnvSubscriptions(): Array<{endpoint: string; keys: {p256dh: string; auth: string}}> {
  const raw = (process.env.ADMIN_PUSH_SUBSCRIPTION_JSON || '').trim();
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    const list = Array.isArray(parsed) ? parsed : [parsed];
    const valid: Array<{endpoint: string; keys: {p256dh: string; auth: string}}> = [];
    for (const item of list) {
      const sub = item as {endpoint?: unknown; keys?: {p256dh?: unknown; auth?: unknown}};
      if (
        typeof sub?.endpoint === 'string' &&
        sub.endpoint.startsWith('https://') &&
        typeof sub?.keys?.p256dh === 'string' &&
        sub.keys.p256dh.length > 0 &&
        typeof sub?.keys?.auth === 'string' &&
        sub.keys.auth.length > 0
      ) {
        valid.push({
          endpoint: sub.endpoint,
          keys: {p256dh: sub.keys.p256dh, auth: sub.keys.auth},
        });
      }
    }
    return valid;
  } catch {
    console.error('Invalid ADMIN_PUSH_SUBSCRIPTION_JSON format');
    return [];
  }
}

interface PushSubInput {
  endpoint: string;
  keys: {p256dh: string; auth: string};
}

function validatePushSubscriptionInput(raw: unknown): PushSubInput | null {
  const sub = raw as {endpoint?: unknown; keys?: {p256dh?: unknown; auth?: unknown}};
  if (
    typeof sub?.endpoint !== 'string' ||
    !sub.endpoint.startsWith('https://') ||
    sub.endpoint.length > 1000 ||
    typeof sub?.keys?.p256dh !== 'string' ||
    sub.keys.p256dh.length < 10 ||
    sub.keys.p256dh.length > 300 ||
    typeof sub?.keys?.auth !== 'string' ||
    sub.keys.auth.length < 6 ||
    sub.keys.auth.length > 200
  ) {
    return null;
  }
  return {
    endpoint: sub.endpoint,
    keys: {p256dh: sub.keys.p256dh, auth: sub.keys.auth},
  };
}

let cachedServiceToken: {token: string; expiresAt: number} | null = null;

async function getServiceAccountAccessToken(): Promise<string | null> {
  const raw = (process.env.FIREBASE_SERVICE_ACCOUNT_JSON || '').trim();
  if (!raw) return null;
  if (cachedServiceToken && Date.now() < cachedServiceToken.expiresAt - 60_000) {
    return cachedServiceToken.token;
  }
  try {
    const sa = JSON.parse(raw) as {client_email?: string; private_key?: string; token_uri?: string};
    if (!sa.client_email || !sa.private_key) return null;
    const nowSec = Math.floor(Date.now() / 1000);
    const header = Buffer.from(JSON.stringify({alg: 'RS256', typ: 'JWT'})).toString('base64url');
    const claim = Buffer.from(
      JSON.stringify({
        iss: sa.client_email,
        scope: 'https://www.googleapis.com/auth/datastore',
        aud: sa.token_uri || 'https://oauth2.googleapis.com/token',
        exp: nowSec + 3600,
        iat: nowSec,
      }),
    ).toString('base64url');
    const signingInput = `${header}.${claim}`;
    const privateKey = sa.private_key.replace(/\\n/g, '\n');
    const sig = crypto.createSign('RSA-SHA256').update(signingInput).sign(privateKey, 'base64url');
    const jwt = `${signingInput}.${sig}`;

    const tokenRes = await fetch(sa.token_uri || 'https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: {'Content-Type': 'application/x-www-form-urlencoded'},
      body: new URLSearchParams({
        grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
        assertion: jwt,
      }),
      signal: AbortSignal.timeout(8_000),
    });
    if (!tokenRes.ok) return null;
    const tokenJson = (await tokenRes.json()) as {access_token?: string; expires_in?: number};
    if (!tokenJson.access_token) return null;
    cachedServiceToken = {
      token: tokenJson.access_token,
      expiresAt: Date.now() + Math.max(300, Number(tokenJson.expires_in || 3600)) * 1000,
    };
    return tokenJson.access_token;
  } catch {
    console.error('Failed to mint Firebase service account token');
    return null;
  }
}

async function resolveRolePushSubscriptions(roles: string[]): Promise<{
  subs: Array<{endpoint: string; keys: {p256dh: string; auth: string}; docName?: string}>;
  authToken: string | null;
}> {
  const roleSet = new Set(roles);
  const byEndpoint = new Map<string, {endpoint: string; keys: {p256dh: string; auth: string}; docName?: string}>();
  if (roleSet.has('admin') || roleSet.has('viewer')) {
    for (const s of parseAdminEnvSubscriptions()) {
      byEndpoint.set(s.endpoint, s);
    }
  }
  const saToken = await getServiceAccountAccessToken();
  if (saToken) {
    const dbSubs = await listPushSubscriptionsViaRest(saToken);
    for (const s of dbSubs) {
      if (roleSet.has(s.role)) {
        byEndpoint.set(s.endpoint, {
          endpoint: s.endpoint,
          keys: {p256dh: s.p256dh, auth: s.auth},
          docName: s.docName,
        });
      }
    }
  }
  return {subs: Array.from(byEndpoint.values()), authToken: saToken};
}

async function resolveAdminPushSubscriptions(): Promise<{
  subs: Array<{endpoint: string; keys: {p256dh: string; auth: string}; docName?: string}>;
  authToken: string | null;
}> {
  return resolveRolePushSubscriptions(['admin', 'viewer']);
}

export function createApiApp(): express.Express {
  const app = express();
  app.set('trust proxy', 1);
  app.disable('x-powered-by');

  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader(
      'Permissions-Policy',
      'microphone=*, camera=*, display-capture=*, fullscreen=*, geolocation=()',
    );
    next();
  });

  app.use(express.json({limit: '4mb'}));

  // Public health check
  app.get('/api/health', (_req, res) => {
    const hasAdminEnvSub = parseAdminEnvSubscriptions().length > 0;
    const hasServiceAccount = Boolean((process.env.FIREBASE_SERVICE_ACCOUNT_JSON || '').trim());
    const aiPool = getAiPoolStatus();
    res.json({
      status: 'ok',
      service: 'study-platform',
      aiConfigured: Boolean(getAiConfig()),
      aiKeysCount: aiPool.total,
      aiKeysAvailable: aiPool.available,
      aiModel: getActiveAiModel(),
      pushConfigured: Boolean(getVapidConfig()),
      adminPushConfigured: hasAdminEnvSub || hasServiceAccount,
    });
  });

  // Admin runtime diagnostics (usage thresholds & service readiness)
  app.get('/api/admin/diagnostics', requireVerifiedUser, requireFullAdmin, async (req: AuthedRequest, res) => {
    const rawToken = req.rawIdToken!;
    const platformSettings = await fetchPlatformSettings(rawToken);
    const aiUsedToday = getTodayAiCount();
    const aiLimit = platformSettings.aiDailyLimit;
    const aiUsagePct = aiLimit > 0 ? Math.min(100, Math.round((aiUsedToday / aiLimit) * 100)) : 0;
    const aiPool = getAiPoolStatus();
    const hasDrive =
      Boolean((process.env.GOOGLE_DRIVE_SERVICE_ACCOUNT_JSON || '').trim()) ||
      Boolean((process.env.FIREBASE_SERVICE_ACCOUNT_JSON || '').trim()) ||
      (Boolean((process.env.GOOGLE_DRIVE_OAUTH_CLIENT_ID || '').trim()) &&
        Boolean((process.env.GOOGLE_DRIVE_OAUTH_CLIENT_SECRET || '').trim()) &&
        Boolean((process.env.GOOGLE_DRIVE_OAUTH_REFRESH_TOKEN || '').trim()));
    const hasLiveKit =
      Boolean((process.env.LIVEKIT_URL || '').trim()) &&
      Boolean((process.env.LIVEKIT_API_KEY || '').trim()) &&
      Boolean((process.env.LIVEKIT_API_SECRET || '').trim());

    res.json({
      ok: true,
      uptimeSeconds: Math.round(process.uptime()),
      aiConfigured: Boolean(getAiConfig()),
      aiKeysCount: aiPool.total,
      aiKeysAvailable: aiPool.available,
      aiKeysCoolingDown: aiPool.coolingDown,
      aiGradingEnabled: platformSettings.aiGradingEnabled,
      aiModel: getActiveAiModel(),
      aiUsedToday,
      aiDailyLimit: aiLimit,
      aiUsagePct,
      aiNearLimit: aiLimit > 0 && aiUsagePct >= 80,
      pushConfigured: Boolean(getVapidConfig()),
      driveConfigured: hasDrive,
      liveKitConfigured: hasLiveKit,
      activeRateBuckets: rateBuckets.size,
      memoryMb: Math.round(process.memoryUsage().rss / (1024 * 1024)),
      note: 'عدادات AI والـ Rate Limiting تعمل بالذاكرة الحالية للخادم وتُعاد عند إعادة التشغيل.',
    });
  });

  // Admin AI Command Center: full safe status snapshot per key
  app.get('/api/admin/ai/status', requireVerifiedUser, requireFullAdmin, async (req: AuthedRequest, res) => {
    try {
      const rawToken = req.rawIdToken!;
      await hydrateAiTelemetryFromFirestore(rawToken, true);
      const platformSettings = await fetchPlatformSettings(rawToken);
      res.json(buildAiAdminStatusSnapshot(platformSettings));
    } catch (err) {
      console.error('Failed to build AI admin status snapshot:', err instanceof Error ? err.message : 'unknown');
      res.status(500).json({ok: false, error: 'تعذر قراءة حالة الذكاء الاصطناعي من الخادم.'});
    }
  });

  // Admin AI Command Center: probe one or all keys to fetch real live tokens & rate-limit headers
  app.post('/api/admin/ai/keys/test', sameOriginGuard, requireVerifiedUser, requireFullAdmin, async (req: AuthedRequest, res) => {
    const uid = req.decodedToken?.uid || 'anon';
    if (!consumeRateLimit(`ai_keys_test_${uid}`, 20, 60 * 60 * 1000)) {
      res.status(429).json({ok: false, error: 'تم تجاوز حد فحص المفاتيح حاليًا. حاول بعد قليل.'});
      return;
    }

    const baseUrl = resolveAiBaseUrl();
    const entries = getAiKeyEntries();
    await hydrateAiTelemetryFromFirestore(req.rawIdToken!, true);
    if (!baseUrl || entries.length === 0) {
      res.status(503).json({ok: false, error: 'لم يتم ضبط مفاتيح الذكاء الاصطناعي أو AI_BASE_URL على الخادم.'});
      return;
    }

    const body = (req.body || {}) as {keyIndex?: unknown; testAll?: unknown};
    let targets: AiKeyEntry[] = [];
    if (body.testAll === true) {
      targets = entries.slice(0, 15);
    } else {
      const idx = Number(body.keyIndex);
      if (!Number.isInteger(idx) || idx < 1 || idx > entries.length) {
        res.status(400).json({ok: false, error: 'رقم المفتاح غير صحيح.'});
        return;
      }
      targets = [entries[idx - 1]];
    }

    const model = getActiveAiModel();
    const deadlineMs = Date.now() + 45_000;
    const results: Array<{
      index: number;
      ok: boolean;
      latencyMs: number;
      totalTokens: number;
      error?: string;
    }> = [];

    for (const entry of targets) {
      const remainingMs = deadlineMs - Date.now();
      if (results.length > 0 && remainingMs < 4_000) break;

      const t = getOrCreateTelemetry(entry.fingerprint);
      const started = Date.now();
      try {
        const probeRes = await callSingleAiEntry({
          entry,
          baseUrl,
          model,
          messages: [{role: 'user', content: 'OK'}],
          useJsonFormat: false,
          maxTokens: 16,
          timeoutMs: Math.max(4_000, Math.min(12_000, remainingMs)),
        });
        const now = Date.now();
        clearAiKeyCooldown(entry.key);
        t.totalCalls += 1;
        t.successCalls += 1;
        t.todayCalls += 1;
        t.promptTokens += probeRes.meta.promptTokens;
        t.completionTokens += probeRes.meta.completionTokens;
        t.totalTokens += probeRes.meta.totalTokens;
        t.todayTokens += probeRes.meta.totalTokens;
        t.latencySumMs += probeRes.meta.latencyMs;
        t.latencyCount += 1;
        t.lastLatencyMs = probeRes.meta.latencyMs;
        t.lastUsedAt = now;
        t.lastSuccessAt = now;
        t.lastStatus = 'ok';
        t.lastError = null;
        recordAiEvent({
          keyIndex: entry.index,
          fingerprint: entry.fingerprint,
          event: 'test',
          latencyMs: probeRes.meta.latencyMs,
          totalTokens: probeRes.meta.totalTokens,
          status: '200',
          detail: `فحص المفتاح #${entry.index} نجح (${probeRes.meta.latencyMs}ms · ${probeRes.meta.totalTokens} توكن)`,
        });
        results.push({
          index: entry.index,
          ok: true,
          latencyMs: probeRes.meta.latencyMs,
          totalTokens: probeRes.meta.totalTokens,
        });
      } catch (err) {
        const now = Date.now();
        const latencyMs = Date.now() - started;
        const safeErr = sanitizeAiErrorText(err instanceof Error ? err.message : 'فشل الفحص', entry.key);
        t.totalCalls += 1;
        t.failedCalls += 1;
        t.todayCalls += 1;
        t.lastLatencyMs = latencyMs;
        t.lastUsedAt = now;
        t.lastErrorAt = now;
        t.lastStatus = err instanceof AiProviderHttpError ? err.status : 'network';
        t.lastError = safeErr;
        const cd = computeFailoverCooldownMs(err);
        if (cd !== null) markAiKeyCooldown(entry.key, cd);
        recordAiEvent({
          keyIndex: entry.index,
          fingerprint: entry.fingerprint,
          event: 'error',
          latencyMs,
          status: String(t.lastStatus),
          detail: `فشل فحص المفتاح #${entry.index}: ${safeErr}`,
        });
        results.push({
          index: entry.index,
          ok: false,
          latencyMs,
          totalTokens: 0,
          error: safeErr,
        });
      }
    }

    await persistAiTelemetryToFirestore(req.rawIdToken!);
    const platformSettings = await fetchPlatformSettings(req.rawIdToken!);
    res.json({
      ok: true,
      results,
      status: buildAiAdminStatusSnapshot(platformSettings),
    });
  });

  // Admin AI Command Center: pause/resume/pin/unpin/clear_cooldown/reset_stats
  app.post('/api/admin/ai/keys/control', sameOriginGuard, requireVerifiedUser, requireFullAdmin, async (req: AuthedRequest, res) => {
    await hydrateAiTelemetryFromFirestore(req.rawIdToken!, true);
    const entries = getAiKeyEntries();
    const body = (req.body || {}) as {action?: unknown; keyIndex?: unknown};
    const action = typeof body.action === 'string' ? body.action.trim() : '';
    const hasIndex = body.keyIndex !== undefined && body.keyIndex !== null;
    const keyIndex = hasIndex ? Number(body.keyIndex) : null;

    const getEntryByIndex = (): AiKeyEntry | null => {
      if (keyIndex === null || !Number.isInteger(keyIndex) || keyIndex < 1 || keyIndex > entries.length) {
        return null;
      }
      return entries[keyIndex - 1];
    };

    switch (action) {
      case 'pause': {
        const entry = getEntryByIndex();
        if (!entry) {
          res.status(400).json({ok: false, error: 'رقم المفتاح غير صحيح.'});
          return;
        }
        getOrCreateTelemetry(entry.fingerprint).manuallyDisabled = true;
        if (pinnedAiKeyIndex === entry.index) pinnedAiKeyIndex = null;
        recordAiEvent({
          keyIndex: entry.index,
          fingerprint: entry.fingerprint,
          event: 'disabled',
          detail: `تم إيقاف المفتاح #${entry.index} يدوياً`,
        });
        break;
      }
      case 'resume': {
        const entry = getEntryByIndex();
        if (!entry) {
          res.status(400).json({ok: false, error: 'رقم المفتاح غير صحيح.'});
          return;
        }
        getOrCreateTelemetry(entry.fingerprint).manuallyDisabled = false;
        clearAiKeyCooldown(entry.key);
        recordAiEvent({
          keyIndex: entry.index,
          fingerprint: entry.fingerprint,
          event: 'enabled',
          detail: `تم إعادة تشغيل المفتاح #${entry.index} وفك التهدئة`,
        });
        break;
      }
      case 'clear_cooldown': {
        if (hasIndex) {
          const entry = getEntryByIndex();
          if (!entry) {
            res.status(400).json({ok: false, error: 'رقم المفتاح غير صحيح.'});
            return;
          }
          clearAiKeyCooldown(entry.key);
          recordAiEvent({
            keyIndex: entry.index,
            fingerprint: entry.fingerprint,
            event: 'clear_cooldown',
            detail: `تم فك التهدئة للمفتاح #${entry.index}`,
          });
        } else {
          aiKeyCooldowns.clear();
          recordAiEvent({
            keyIndex: null,
            fingerprint: null,
            event: 'clear_cooldown',
            detail: 'تم فك التهدئة لجميع المفاتيح',
          });
        }
        break;
      }
      case 'pin': {
        const entry = getEntryByIndex();
        if (!entry) {
          res.status(400).json({ok: false, error: 'رقم المفتاح غير صحيح.'});
          return;
        }
        getOrCreateTelemetry(entry.fingerprint).manuallyDisabled = false;
        pinnedAiKeyIndex = entry.index;
        recordAiEvent({
          keyIndex: entry.index,
          fingerprint: entry.fingerprint,
          event: 'pin',
          detail: `تم تثبيت المفتاح #${entry.index} كمفتاح أساسي أول (مع استمرار التبديل عند الخطأ)`,
        });
        break;
      }
      case 'unpin': {
        pinnedAiKeyIndex = null;
        recordAiEvent({
          keyIndex: null,
          fingerprint: null,
          event: 'unpin',
          detail: 'تم العودة إلى الوضع التلقائي (التوزيع بالتناوب بين المفاتيح)',
        });
        break;
      }
      case 'reset_stats': {
        if (hasIndex) {
          const entry = getEntryByIndex();
          if (!entry) {
            res.status(400).json({ok: false, error: 'رقم المفتاح غير صحيح.'});
            return;
          }
          const prev = getOrCreateTelemetry(entry.fingerprint);
          aiKeyTelemetryMap.set(entry.fingerprint, {
            ...prev,
            totalCalls: 0,
            successCalls: 0,
            failedCalls: 0,
            promptTokens: 0,
            completionTokens: 0,
            totalTokens: 0,
            todayKey: getCurrentDayKey(),
            todayCalls: 0,
            todayTokens: 0,
            latencySumMs: 0,
            latencyCount: 0,
            lastLatencyMs: null,
            lastError: null,
          });
          recordAiEvent({
            keyIndex: entry.index,
            fingerprint: entry.fingerprint,
            event: 'reset',
            detail: `تم تصفير عدادات المفتاح #${entry.index}`,
          });
        } else {
          for (const entry of entries) {
            const prev = getOrCreateTelemetry(entry.fingerprint);
            aiKeyTelemetryMap.set(entry.fingerprint, {
              ...prev,
              totalCalls: 0,
              successCalls: 0,
              failedCalls: 0,
              promptTokens: 0,
              completionTokens: 0,
              totalTokens: 0,
              todayKey: getCurrentDayKey(),
              todayCalls: 0,
              todayTokens: 0,
              latencySumMs: 0,
              latencyCount: 0,
              lastLatencyMs: null,
              lastError: null,
            });
          }
          recordAiEvent({
            keyIndex: null,
            fingerprint: null,
            event: 'reset',
            detail: 'تم تصفير إحصائيات جميع المفاتيح',
          });
        }
        break;
      }
      default: {
        res.status(400).json({ok: false, error: 'إجراء غير معروف.'});
        return;
      }
    }

    await persistAiTelemetryToFirestore(req.rawIdToken!);
    const platformSettings = await fetchPlatformSettings(req.rawIdToken!);
    res.json(buildAiAdminStatusSnapshot(platformSettings));
  });

  // Public Web Push configuration (returns ONLY the public VAPID key and non-secret booleans)
  app.get('/api/push/config', (_req, res) => {
    const vapid = getVapidConfig();
    const hasAdminEnvSub = parseAdminEnvSubscriptions().length > 0;
    const hasServiceAccount = Boolean((process.env.FIREBASE_SERVICE_ACCOUNT_JSON || '').trim());
    res.json({
      configured: Boolean(vapid),
      publicKey: vapid ? vapid.publicKey : '',
      adminPushConfigured: hasAdminEnvSub || hasServiceAccount,
      serviceAccountConfigured: hasServiceAccount,
    });
  });

  // Real background Web Push test — verifies server -> FCM/APNs -> SW -> locked screen delivery
  app.post('/api/push/test', sameOriginGuard, requireVerifiedUser, async (req: AuthedRequest, res) => {
    const uid = req.decodedToken!.uid;
    if (!consumeRateLimit(`push_test_${uid}`, 10, 60 * 60 * 1000)) {
      res.status(429).json({ok: false, error: 'تم تجاوز حد الاختبار حاليًا. حاول بعد قليل.'});
      return;
    }

    const vapid = getVapidConfig();
    if (!vapid) {
      res.status(503).json({
        ok: false,
        configured: false,
        error: 'مفاتيح VAPID_PUBLIC_KEY و VAPID_PRIVATE_KEY غير مضبوطة على الخادم بعد.',
      });
      return;
    }

    const sub = validatePushSubscriptionInput((req.body as {subscription?: unknown})?.subscription);
    if (!sub) {
      res.status(400).json({ok: false, error: 'لا يوجد اشتراك إشعارات صالح على هذا الجهاز.'});
      return;
    }

    try {
      setVapidDetails(vapid.subject, vapid.publicKey, vapid.privateKey);
      const payloadStr = JSON.stringify({
        title: 'اختبار إشعارات منصة المذاكرة',
        body: 'ممتاز! إشعارات الخلفية تعمل بنجاح وتصل حتى والتطبيق مغلق.',
        url: '/notifications',
        tag: `push-test-${Date.now()}`,
        icon: '/pwa-192x192.png',
        badge: '/pwa-192x192.png',
        image: '/pwa-512x512.png',
      });
      await sendNotification(sub, payloadStr, {TTL: 60 * 5, urgency: 'high'});
      res.json({ok: true, sent: 1});
    } catch (err) {
      const statusCode = (err as {statusCode?: number})?.statusCode;
      console.error('Push test error:', statusCode || 'unknown', err instanceof Error ? err.message : '');
      res.status(502).json({
        ok: false,
        expired: statusCode === 404 || statusCode === 410,
        error:
          statusCode === 404 || statusCode === 410
            ? 'انتهت صلاحية اشتراك الإشعارات لهذا الجهاز. اضغط تفعيل الإشعارات مجددًا.'
            : 'تعذر إرسال الإشعار التجريبي عبر خادم الإشعارات.',
      });
    }
  });

  // Notify caller's own device in background (e.g. after AI essay grading completes)
  app.post('/api/push/notify-self', sameOriginGuard, requireVerifiedUser, async (req: AuthedRequest, res) => {
    const uid = req.decodedToken!.uid;
    if (!consumeRateLimit(`push_self_${uid}`, 20, 60 * 60 * 1000)) {
      res.status(429).json({ok: false, error: 'تم تجاوز حد التنبيهات حاليًا.'});
      return;
    }

    const vapid = getVapidConfig();
    if (!vapid) {
      res.json({ok: true, configured: false, sent: 0, skipped: 'vapid_not_configured'});
      return;
    }

    const body = (req.body || {}) as {
      title?: unknown;
      body?: unknown;
      url?: unknown;
      tag?: unknown;
      subscription?: unknown;
    };
    const sub = validatePushSubscriptionInput(body.subscription);
    const title = String(body.title || 'منصة المذاكرة').trim().slice(0, 120);
    const msgBody = String(body.body || '').trim().slice(0, 280);
    const url = sanitizePushUrl(body.url);
    const tag = String(body.tag || `self-${Date.now()}`).trim().slice(0, 80);

    if (!msgBody) {
      res.status(400).json({ok: false, error: 'نص الإشعار مطلوب.'});
      return;
    }

    try {
      const targets: PushSubInput[] = [];
      if (sub) {
        targets.push(sub);
      } else {
        const saToken = await getServiceAccountAccessToken();
        if (saToken) {
          const allSubs = await listPushSubscriptionsViaRest(saToken);
          for (const s of allSubs) {
            if (s.uid === uid) {
              targets.push({endpoint: s.endpoint, keys: {p256dh: s.p256dh, auth: s.auth}});
            }
          }
        }
      }

      if (targets.length === 0) {
        res.json({ok: true, configured: true, sent: 0});
        return;
      }

      setVapidDetails(vapid.subject, vapid.publicKey, vapid.privateKey);
      const payloadStr = JSON.stringify({
        title,
        body: msgBody,
        url,
        tag,
        icon: '/pwa-192x192.png',
        badge: '/pwa-192x192.png',
        image: '/pwa-512x512.png',
      });
      let sent = 0;
      await Promise.allSettled(
        targets.map(async (t) => {
          await sendNotification(t, payloadStr, {TTL: 60 * 60 * 24, urgency: 'high'});
          sent += 1;
        }),
      );
      res.json({ok: true, configured: true, sent});
    } catch {
      res.status(502).json({ok: false, error: 'تعذر إرسال الإشعار حاليًا.'});
    }
  });

  // Send Web Push notifications to students (Admin or active Teacher with broadcast permission)
  app.post('/api/push/send', sameOriginGuard, requireVerifiedUser, async (req: AuthedRequest, res) => {
    const uid = req.decodedToken!.uid;
    const rawToken = req.rawIdToken!;

    const staff = await getCallerStaffRole(req.decodedToken!, rawToken);
    const canSend = Boolean(
      staff && staff.isActive && (staff.role === 'admin' || (staff.role === 'teacher' && staff.canBroadcast)),
    );
    if (!canSend) {
      res.status(403).json({ok: false, error: 'هذه العملية مخصصة للإدارة أو المعلم المصرّح له بالإشعارات.'});
      return;
    }

    if (!consumeRateLimit(`push_send_${uid}`, 120, 60 * 60 * 1000)) {
      res.status(429).json({ok: false, error: 'تم تجاوز الحد المسموح لإرسال الإشعارات حاليًا.'});
      return;
    }

    const vapid = getVapidConfig();
    if (!vapid) {
      res.json({ok: true, configured: false, sent: 0, skipped: 'vapid_not_configured'});
      return;
    }

    const body = (req.body || {}) as {
      title?: unknown;
      body?: unknown;
      url?: unknown;
      tag?: unknown;
      target?: unknown;
      gradeId?: unknown;
      targetUid?: unknown;
    };

    const title = String(body.title || 'منصة المذاكرة').trim().slice(0, 120);
    const msgBody = String(body.body || '').trim().slice(0, 280);
    const url = sanitizePushUrl(body.url);
    const tag = String(body.tag || `study-platform-${Date.now()}`).trim().slice(0, 80);
    const target = body.target === 'grade' || body.target === 'student' ? body.target : 'all';
    const gradeId = Number(body.gradeId);
    const targetUid = String(body.targetUid || '').trim().slice(0, 128);

    if (!msgBody) {
      res.status(400).json({ok: false, error: 'نص الإشعار مطلوب.'});
      return;
    }

    try {
      const allSubs = await listPushSubscriptionsViaRest(rawToken);
      const matched = allSubs.filter((sub) => {
        if (target === 'student') return sub.uid === targetUid;
        if (target === 'grade') return sub.role === 'student' && sub.gradeId === gradeId;
        return sub.role === 'student';
      });

      if (matched.length === 0) {
        res.json({ok: true, configured: true, sent: 0, failed: 0});
        return;
      }

      setVapidDetails(vapid.subject, vapid.publicKey, vapid.privateKey);
      const payloadStr = JSON.stringify({
        title,
        body: msgBody,
        url,
        tag,
        icon: '/pwa-192x192.png',
        badge: '/pwa-192x192.png',
        image: '/pwa-512x512.png',
      });

      let sent = 0;
      let failed = 0;
      const expiredDocs: string[] = [];

      await Promise.allSettled(
        matched.map(async (sub) => {
          try {
            await sendNotification(
              {endpoint: sub.endpoint, keys: {p256dh: sub.p256dh, auth: sub.auth}},
              payloadStr,
              {TTL: 60 * 60 * 24, urgency: 'high'},
            );
            sent += 1;
          } catch (err) {
            failed += 1;
            const statusCode = (err as {statusCode?: number})?.statusCode;
            if (statusCode === 404 || statusCode === 410) {
              expiredDocs.push(sub.docName);
            }
          }
        }),
      );

      if (expiredDocs.length > 0) {
        await Promise.allSettled(expiredDocs.map((docName) => deleteFirestoreDocViaRest(docName, rawToken)));
      }

      res.json({ok: true, configured: true, sent, failed, expiredCleaned: expiredDocs.length});
    } catch (error) {
      console.error('Push send error:', error instanceof Error ? error.message : 'unknown');
      res.status(502).json({ok: false, error: 'تعذر إرسال إشعارات الخلفية حاليًا.'});
    }
  });

  // Notify admin device(s) in background when any student event occurs
  app.post('/api/push/notify-admin', sameOriginGuard, requireVerifiedUser, async (req: AuthedRequest, res) => {
    const uid = req.decodedToken!.uid;
    if (!consumeRateLimit(`push_admin_${uid}`, 60, 60 * 60 * 1000)) {
      res.status(429).json({ok: false, error: 'تم تجاوز حد التنبيهات حاليًا.'});
      return;
    }

    const vapid = getVapidConfig();
    if (!vapid) {
      res.json({ok: true, configured: false, sent: 0, skipped: 'vapid_not_configured'});
      return;
    }

    const {subs: adminSubs, authToken} = await resolveAdminPushSubscriptions();
    if (adminSubs.length === 0) {
      res.json({ok: true, configured: true, sent: 0, skipped: 'no_admin_subscription'});
      return;
    }

    const body = (req.body || {}) as {
      title?: unknown;
      body?: unknown;
      url?: unknown;
      tag?: unknown;
    };

    const title = String(body.title || 'رسالة جديدة في منصة المذاكرة').trim().slice(0, 120);
    const msgBody = String(body.body || 'اضغط لفتح لوحة الإدارة').trim().slice(0, 280);
    const url = sanitizePushUrl(body.url || '/admin');
    const tag = String(body.tag || `admin-event-${Date.now()}`).trim().slice(0, 80);

    try {
      setVapidDetails(vapid.subject, vapid.publicKey, vapid.privateKey);
      const payloadStr = JSON.stringify({
        title,
        body: msgBody,
        url,
        tag,
        icon: '/pwa-192x192.png',
        badge: '/pwa-192x192.png',
        image: '/pwa-512x512.png',
      });
      let sent = 0;
      let failed = 0;
      const expiredDocs: string[] = [];
      await Promise.allSettled(
        adminSubs.map(async (sub) => {
          try {
            await sendNotification(
              {endpoint: sub.endpoint, keys: sub.keys},
              payloadStr,
              {TTL: 60 * 60 * 12, urgency: 'high'},
            );
            sent += 1;
          } catch (err) {
            failed += 1;
            const statusCode = (err as {statusCode?: number})?.statusCode;
            if ((statusCode === 404 || statusCode === 410) && sub.docName && authToken) {
              expiredDocs.push(sub.docName);
            }
          }
        }),
      );
      if (expiredDocs.length > 0 && authToken) {
        await Promise.allSettled(expiredDocs.map((docName) => deleteFirestoreDocViaRest(docName, authToken)));
      }
      res.json({ok: true, configured: true, sent, failed});
    } catch (error) {
      console.error('Admin push error:', error instanceof Error ? error.message : 'unknown');
      res.status(502).json({ok: false, error: 'تعذر إرسال تنبيه الإدارة حاليًا.'});
    }
  });

  // Notify library staff on new print orders OR notify requester on received/ready/delivered updates
  app.post('/api/push/notify-print', sameOriginGuard, requireVerifiedUser, async (req: AuthedRequest, res) => {
    const uid = req.decodedToken!.uid;
    const rawToken = req.rawIdToken!;
    if (!consumeRateLimit(`push_print_${uid}`, 60, 60 * 60 * 1000)) {
      res.status(429).json({ok: false, error: 'تم تجاوز حد تنبيهات الطباعة حاليًا.'});
      return;
    }

    const vapid = getVapidConfig();
    if (!vapid) {
      res.json({ok: true, configured: false, sent: 0, skipped: 'vapid_not_configured'});
      return;
    }

    const body = (req.body || {}) as {
      direction?: unknown;
      targetUid?: unknown;
      title?: unknown;
      body?: unknown;
      url?: unknown;
      tag?: unknown;
    };
    const direction = body.direction === 'to_requester' ? 'to_requester' : 'to_library';
    const title = String(body.title || 'تحديث طلب الطباعة').trim().slice(0, 120);
    const msgBody = String(body.body || 'اضغط لمتابعة طلب الطباعة').trim().slice(0, 280);
    const url = sanitizePushUrl(body.url || (direction === 'to_library' ? '/admin?tab=print' : '/print'));
    const tag = String(body.tag || `print-order-${Date.now()}`).trim().slice(0, 80);

    try {
      let targets: Array<{endpoint: string; keys: {p256dh: string; auth: string}; docName?: string}> = [];
      let cleanupToken: string | null = null;

      if (direction === 'to_library') {
        const resolved = await resolveRolePushSubscriptions(['librarian', 'admin', 'viewer']);
        targets = resolved.subs;
        cleanupToken = resolved.authToken;
      } else {
        const staff = await getCallerStaffRole(req.decodedToken!, rawToken);
        if (!staff || !staff.isActive || (staff.role !== 'admin' && staff.role !== 'librarian')) {
          res.status(403).json({ok: false, error: 'تحديث حالة طلبات الطباعة مخصص للمكتبة أو الإدارة فقط.'});
          return;
        }
        const targetUid = String(body.targetUid || '').trim().slice(0, 128);
        if (!targetUid) {
          res.status(400).json({ok: false, error: 'معرّف صاحب الطلب مفقود.'});
          return;
        }
        const saToken = await getServiceAccountAccessToken();
        if (!saToken) {
          res.json({ok: true, configured: true, sent: 0, skipped: 'service_account_missing'});
          return;
        }
        cleanupToken = saToken;
        const allSubs = await listPushSubscriptionsViaRest(saToken);
        targets = allSubs
          .filter((s) => s.uid === targetUid)
          .map((s) => ({endpoint: s.endpoint, keys: {p256dh: s.p256dh, auth: s.auth}, docName: s.docName}));
      }

      if (targets.length === 0) {
        res.json({ok: true, configured: true, sent: 0});
        return;
      }

      setVapidDetails(vapid.subject, vapid.publicKey, vapid.privateKey);
      const payloadStr = JSON.stringify({
        title,
        body: msgBody,
        url,
        tag,
        icon: '/pwa-192x192.png',
        badge: '/pwa-192x192.png',
        image: '/pwa-512x512.png',
      });
      let sent = 0;
      let failed = 0;
      const expiredDocs: string[] = [];
      await Promise.allSettled(
        targets.map(async (sub) => {
          try {
            await sendNotification(
              {endpoint: sub.endpoint, keys: sub.keys},
              payloadStr,
              {TTL: 60 * 60 * 24, urgency: 'high'},
            );
            sent += 1;
          } catch (err) {
            failed += 1;
            const statusCode = (err as {statusCode?: number})?.statusCode;
            if ((statusCode === 404 || statusCode === 410) && sub.docName && cleanupToken) {
              expiredDocs.push(sub.docName);
            }
          }
        }),
      );
      if (expiredDocs.length > 0 && cleanupToken) {
        await Promise.allSettled(expiredDocs.map((docName) => deleteFirestoreDocViaRest(docName, cleanupToken!)));
      }
      res.json({ok: true, configured: true, sent, failed});
    } catch (error) {
      console.error('Print push error:', error instanceof Error ? error.message : 'unknown');
      res.status(502).json({ok: false, error: 'تعذر إرسال تنبيه الطباعة حاليًا.'});
    }
  });

  app.post('/api/push/notify-call', sameOriginGuard, requireVerifiedUser, async (req: AuthedRequest, res) => {
    const uid = req.decodedToken?.uid || 'anon';
    const rawToken = req.rawIdToken!;
    if (!consumeRateLimit(`push_call_${uid}`, 30, 15 * 60 * 1000)) {
      res.status(429).json({ok: false, error: 'تم إرسال تنبيهات مكالمات كثيرة. انتظر قليلًا.'});
      return;
    }

    const vapid = getVapidConfig();
    if (!vapid) {
      res.json({ok: true, configured: false, sent: 0, skipped: 'vapid_not_configured'});
      return;
    }

    const body = (req.body || {}) as {
      callId?: unknown;
      notifyAdmin?: unknown;
      url?: unknown;
      action?: unknown;
    };
    const callId = String(body.callId || '').trim();
    const pushAction: 'ring' | 'close' = body.action === 'close' ? 'close' : 'ring';
    if (!/^[a-zA-Z0-9_-]{4,128}$/.test(callId)) {
      res.status(400).json({ok: false, error: 'معرّف المكالمة غير صالح.'});
      return;
    }

    try {
      const callFields = await readFirestoreDocRest(`voiceCalls/${encodeURIComponent(callId)}`, rawToken);
      if (!callFields) {
        res.status(404).json({ok: false, error: 'لم يتم العثور على المكالمة.'});
        return;
      }
      const callerUid = callFields.callerUid?.stringValue || '';
      const calleeUid = callFields.calleeUid?.stringValue || '';
      const status = callFields.status?.stringValue || '';
      const notifyAdmin = Boolean(body.notifyAdmin) || callFields.calleeRole?.stringValue === 'admin';

      if (pushAction === 'ring') {
        if (callerUid !== uid) {
          res.status(403).json({ok: false, error: 'غير مصرح بإرسال إشعار لهذه المكالمة.'});
          return;
        }
        if (status !== 'ringing') {
          res.json({ok: true, configured: true, sent: 0, skipped: 'not_ringing'});
          return;
        }
      } else {
        let isAuthorizedAdmin = false;
        if (notifyAdmin && callerUid !== uid && calleeUid !== uid) {
          const staffInfo = await getCallerStaffRole(req.decodedToken!, rawToken);
          isAuthorizedAdmin = Boolean(staffInfo && staffInfo.role === 'admin' && staffInfo.isActive);
        }
        if (callerUid !== uid && calleeUid !== uid && !isAuthorizedAdmin) {
          res.status(403).json({ok: false, error: 'غير مصرح بإغلاق إشعار هذه المكالمة.'});
          return;
        }
      }

      const callerName = (callFields.callerName?.stringValue || 'مستخدم').trim().slice(0, 80);
      const title = `مكالمة صوتية واردة من ${callerName}`;
      const msgBody = 'اضغط للرد على المكالمة الصوتية أو رفضها';
      const defaultUrl = `/?callAction=open&callId=${encodeURIComponent(callId)}`;
      const url = sanitizePushUrl(body.url && body.url !== '/' ? body.url : defaultUrl);
      const tag = `voice-call-${callId}`;

      let targets: Array<{endpoint: string; keys: {p256dh: string; auth: string}; docName?: string}> = [];
      let cleanupToken: string | null = null;

      if (notifyAdmin) {
        const resolved = await resolveAdminPushSubscriptions();
        targets = resolved.subs;
        cleanupToken = resolved.authToken;
      } else if (calleeUid) {
        const saToken = await getServiceAccountAccessToken();
        if (!saToken) {
          res.json({ok: true, configured: true, sent: 0, skipped: 'service_account_missing'});
          return;
        }
        cleanupToken = saToken;
        const allSubs = await listPushSubscriptionsViaRest(saToken);
        targets = allSubs
          .filter((s) => s.uid === calleeUid)
          .map((s) => ({endpoint: s.endpoint, keys: {p256dh: s.p256dh, auth: s.auth}, docName: s.docName}));
      }

      if (targets.length === 0) {
        res.json({ok: true, configured: true, sent: 0});
        return;
      }

      setVapidDetails(vapid.subject, vapid.publicKey, vapid.privateKey);
      const payloadStr =
        pushAction === 'close'
          ? JSON.stringify({
              kind: 'voice_call_close',
              callId,
              tag,
            })
          : JSON.stringify({
              kind: 'voice_call',
              callId,
              title,
              body: msgBody,
              url,
              tag,
              requireInteraction: true,
              icon: '/pwa-192x192.png',
              badge: '/pwa-192x192.png',
              image: '/pwa-512x512.png',
            });
      let sent = 0;
      let failed = 0;
      const expiredDocs: string[] = [];
      await Promise.allSettled(
        targets.map(async (sub) => {
          try {
            await sendNotification(
              {endpoint: sub.endpoint, keys: sub.keys},
              payloadStr,
              {TTL: pushAction === 'close' ? 30 : 60, urgency: 'high'},
            );
            sent += 1;
          } catch (err) {
            failed += 1;
            const statusCode = (err as {statusCode?: number})?.statusCode;
            if ((statusCode === 404 || statusCode === 410) && sub.docName && cleanupToken) {
              expiredDocs.push(sub.docName);
            }
          }
        }),
      );
      if (expiredDocs.length > 0 && cleanupToken) {
        await Promise.allSettled(expiredDocs.map((docName) => deleteFirestoreDocViaRest(docName, cleanupToken!)));
      }
      res.json({ok: true, configured: true, sent, failed});
    } catch (error) {
      console.error('Voice call push error:', error instanceof Error ? error.message : 'unknown');
      res.status(502).json({ok: false, error: 'تعذر إرسال تنبيه المكالمة حاليًا.'});
    }
  });

  // Live Groq / OpenAI-compatible connectivity check (Admin only)
  app.get('/api/ai-health', requireVerifiedUser, requireFullAdmin, async (req: AuthedRequest, res) => {
    const uid = req.decodedToken?.uid || 'anon';
    if (!consumeRateLimit(`ai_health_${uid}`, 10, 60 * 60 * 1000)) {
      res.status(429).json({ok: false, error: 'تم تجاوز حد فحص الاتصال. حاول بعد قليل.'});
      return;
    }

    const start = Date.now();
    const model = getActiveAiModel();
    const config = getAiConfig();
    if (!config) {
      res.status(503).json({
        ok: false,
        model,
        latencyMs: Date.now() - start,
        error: 'لم يتم ضبط مفتاح AI_API_KEY على الخادم بعد.',
      });
      return;
    }

    try {
      const result = await callAiChatWithMeta({
        config,
        userInput: 'أجب بكلمة واحدة فقط: جاهز',
        jsonMode: false,
        maxTokens: 256,
        timeoutMs: 25_000,
        eventLabel: 'test',
      });
      res.json({
        ok: true,
        model: config.model,
        latencyMs: Date.now() - start,
        keyIndex: result.meta.keyIndex,
        totalTokens: result.meta.totalTokens,
        rateLimits: result.meta.rateLimits,
        reply: (result.text || 'جاهز').trim().slice(0, 60),
      });
    } catch (error) {
      console.error('AI health error:', error instanceof Error ? error.message : 'unknown');
      res.status(502).json({
        ok: false,
        model: config.model,
        latencyMs: Date.now() - start,
        error: 'تعذر الاتصال بمحرك الذكاء الاصطناعي حاليًا.',
      });
    }
  });

  const essayFailureTimestamps: number[] = [];
  let lastEssayAlertAtMs = 0;
  const recordEssayFailureAndMaybeAlert = async (errorCode: string, detail: string) => {
    const now = Date.now();
    essayFailureTimestamps.push(now);
    while (essayFailureTimestamps.length > 0 && now - essayFailureTimestamps[0] > 60 * 60 * 1000) {
      essayFailureTimestamps.shift();
    }
    if (essayFailureTimestamps.length < 3 || now - lastEssayAlertAtMs < 60 * 60 * 1000) return;
    lastEssayAlertAtMs = now;
    const vapid = getVapidConfig();
    if (!vapid) return;
    try {
      const {subs: adminSubs} = await resolveAdminPushSubscriptions();
      if (adminSubs.length === 0) return;
      setVapidDetails(vapid.subject, vapid.publicKey, vapid.privateKey);
      const payloadStr = JSON.stringify({
        title: 'تنبيه: تعثّر متكرر في التصحيح الذكي',
        body: `حدثت ${essayFailureTimestamps.length} أعطال خلال آخر ساعة (${errorCode}). ${detail}`.slice(0, 220),
        url: '/admin?tab=results',
        tag: 'ai-grading-alert',
        icon: '/pwa-192x192.png',
        badge: '/pwa-192x192.png',
      });
      await Promise.allSettled(
        adminSubs.map((sub) =>
          sendNotification({endpoint: sub.endpoint, keys: sub.keys}, payloadStr, {TTL: 3600}),
        ),
      );
    } catch {
      // non-blocking admin alert
    }
  };

  const parseEssayScore = (raw: unknown, maxMarks: number): number | null => {
    if (typeof raw === 'number' && Number.isFinite(raw)) {
      return Math.max(0, Math.min(maxMarks, Math.round(raw * 100) / 100));
    }
    if (typeof raw === 'boolean') return raw ? maxMarks : 0;
    if (typeof raw !== 'string') return null;
    const cleaned = raw
      .replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)))
      .replace(/[۰-۹]/g, (d) => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(d)))
      .replace(/،/g, '.')
      .replace(/,/g, '.')
      .trim();
    const m = cleaned.match(/-?\d+(?:\.\d+)?/);
    if (!m) return null;
    const num = Number(m[0]);
    if (!Number.isFinite(num)) return null;
    return Math.max(0, Math.min(maxMarks, Math.round(num * 100) / 100));
  };

  // Shared fault-tolerant essay grading helper used by /api/grade-essay & server-side retry sweep
  async function gradeEssayBatchInternal(params: {
    gradeName: string;
    subject: string;
    questions: ServerEssayQuestionInput[];
    billingUid?: string;
  }): Promise<{
    ok: boolean;
    model: string;
    usedFallback?: boolean;
    latencyMs: number;
    results?: Array<{questionId: string; score: number; feedback: string}>;
    errorCode?: string;
    error?: string;
  }> {
    const start = Date.now();
    const config = getAiConfig();
    if (!config) {
      return {
        ok: false,
        model: getActiveAiModel(),
        latencyMs: Date.now() - start,
        errorCode: 'no_key',
        error: 'لم يتم ضبط مفتاح AI_API_KEY على الخادم بعد.',
      };
    }

    const sanitized = params.questions.map((q) => ({
      questionId: String(q.questionId || '').slice(0, 100),
      prompt: String(q.prompt || '').slice(0, 1000),
      modelAnswer: String(q.modelAnswer || '').slice(0, 1200),
      studentAnswer: String(q.studentAnswer || '').trim().slice(0, 3500),
      maxMarks: Math.max(0.5, Math.min(100, Number(q.maxMarks) || 1)),
    }));

    // Short-circuit empty answers immediately without burning tokens
    const emptyResults = sanitized
      .filter((q) => q.studentAnswer.length === 0)
      .map((q) => ({
        questionId: q.questionId,
        score: 0,
        feedback: 'لم تتم الإجابة على هذا السؤال.',
      }));

    const nonEmpty = sanitized.filter((q) => q.studentAnswer.length > 0);
    if (nonEmpty.length === 0) {
      return {
        ok: true,
        model: 'local',
        latencyMs: Date.now() - start,
        results: emptyResults,
      };
    }

    const systemInstruction = `أنت مصحح تربوي مصري خبير لمادة "${String(params.subject || 'غير محددة').slice(0, 80)}" لطلاب "${String(params.gradeName || 'التعليم العام').slice(0, 80)}".
قواعد التصحيح:
1. راعِ المرادفات العربية والأخطاء الإملائية البسيطة والصياغة المصرية المبسطة طالما المعنى العلمي صحيح.
2. إذا كانت الإجابة عشوائية لا تمت للسؤال بصلة، أعطِ 0 مع ملاحظة مختصرة.
3. إذا كانت الإجابة صحيحة تمامًا أو تحقق الفكرة الأساسية كاملة، امنح الدرجة الكاملة maxMarks.
4. في الأسئلة متعددة الأجزاء، وزّع الدرجات بعدالة (تسمح بكسور عشرية أو أنصاف درجات).
5. التزم بنفس قيمة questionId حرفيًا لكل سؤال ولا تنسَ أي سؤال.
6. إذا كانت modelAnswer فارغة، قيّم الإجابة علميًا بدقة بناءً على prompt فقط.
7. اكتب ملاحظة عربية مختصرة من جملة واحدة توضّح سبب الدرجة أو النصيحة.
8. أعد كائن JSON صالح فقط بهذا الشكل دون أي نص خارج JSON:
{"results":[{"questionId":"...","score":0,"feedback":"..."}]}`;

    const maxById = new Map(nonEmpty.map((q) => [q.questionId, q.maxMarks]));
    const normIdMap = new Map(
      nonEmpty.map((q) => [q.questionId.toLowerCase().replace(/[^a-z0-9]/g, ''), q.questionId]),
    );
    const maxTokens = Math.min(4096, Math.max(1024, nonEmpty.length * 480));

    const fallbackModelName = (process.env.AI_FALLBACK_MODEL || DEFAULT_AI_FALLBACK_MODEL).trim();
    const fallbackBaseUrl = (process.env.AI_FALLBACK_BASE_URL || config.baseUrl).trim().replace(/\/+$/, '');
    const modelAttempts: AiConfig[] = [config];
    if (fallbackModelName && (fallbackModelName !== config.model || fallbackBaseUrl !== config.baseUrl)) {
      modelAttempts.push({
        ...config,
        baseUrl: fallbackBaseUrl,
        model: fallbackModelName,
      });
    }

    let lastErrorCode = 'provider_error';
    let lastErrorMessage = 'تعذر إتمام تصحيح الأسئلة المقالية حاليًا.';
    let lastModel = config.model;

    for (const attemptConfig of modelAttempts) {
      lastModel = attemptConfig.model;
      try {
        incrementTodayAiCount(params.billingUid);
        const raw = await callAiChat({
          config: attemptConfig,
          systemInstruction,
          userInput: `قيّم إجابات الطالب التالية وأعد JSON فقط مطابقًا للمخطط:\n${JSON.stringify(nonEmpty)}`,
          jsonMode: true,
          maxTokens,
          timeoutMs: 32_000,
        });

        let parsed: {results?: Array<{questionId?: unknown; score?: unknown; feedback?: unknown}>};
        try {
          parsed = JSON.parse(extractJsonObject(stripReasoningTags(raw || '{"results":[]}')));
        } catch {
          lastErrorCode = 'bad_json';
          lastErrorMessage = 'تنسيق رد الذكاء الاصطناعي غير صالح.';
          continue;
        }

        const rawList = Array.isArray(parsed.results) ? parsed.results : [];
        if (rawList.length === 0) {
          lastErrorCode = 'empty_results';
          lastErrorMessage = 'لم يُرجع النموذج أي نتائج للأسئلة.';
          continue;
        }

        const aiResults: Array<{questionId: string; score: number; feedback: string}> = [];
        const seen = new Set<string>();
        rawList.forEach((item, idx) => {
          const rawId = String(item?.questionId || '');
          let resolvedId = maxById.has(rawId)
            ? rawId
            : normIdMap.get(rawId.toLowerCase().replace(/[^a-z0-9]/g, ''));
          if (!resolvedId && rawList.length === nonEmpty.length && !seen.has(nonEmpty[idx].questionId)) {
            resolvedId = nonEmpty[idx].questionId;
          }
          if (!resolvedId || seen.has(resolvedId)) return;
          const cap = maxById.get(resolvedId) ?? 1;
          const safeScore = parseEssayScore(item?.score, cap);
          if (safeScore === null) return;
          seen.add(resolvedId);
          aiResults.push({
            questionId: resolvedId,
            score: safeScore,
            feedback: String(item?.feedback || 'تم تقييم الإجابة.').slice(0, 300),
          });
        });

        if (aiResults.length === 0) {
          lastErrorCode = 'bad_json';
          lastErrorMessage = 'لم تتطابق معرفات أو درجات الأسئلة في رد الذكاء الاصطناعي.';
          continue;
        }

        return {
          ok: true,
          model: attemptConfig.model,
          usedFallback: attemptConfig.model !== config.model,
          latencyMs: Date.now() - start,
          results: [...emptyResults, ...aiResults],
        };
      } catch (error) {
        const msg = error instanceof Error ? error.message : 'unknown';
        const status = error instanceof AiProviderHttpError ? error.status : 0;
        if (status === 429) {
          lastErrorCode = 'rate_limit';
          lastErrorMessage = 'ضغط مؤقت على مزود الذكاء الاصطناعي.';
        } else if (/abort|timeout/i.test(msg)) {
          lastErrorCode = 'timeout';
          lastErrorMessage = 'انتهت مهلة الاتصال بمزود الذكاء الاصطناعي.';
        } else {
          lastErrorCode = 'provider_error';
          lastErrorMessage = 'تعذر إتمام تصحيح الأسئلة المقالية حاليًا.';
        }
        console.error(`Essay grading error (${attemptConfig.model}):`, msg);
      }
    }

    return {
      ok: false,
      model: lastModel,
      latencyMs: Date.now() - start,
      errorCode: lastErrorCode,
      error: lastErrorMessage,
    };
  }

  // Grade Arabic essay questions using Groq OpenAI-compatible API with fallback model & robust parsing
  app.post('/api/grade-essay', sameOriginGuard, requireVerifiedUser, async (req: AuthedRequest, res) => {
    const decoded = req.decodedToken!;
    const rawToken = req.rawIdToken!;

    if (!consumeRateLimit(`grade_essay_${decoded.uid}`, 25, 60 * 60 * 1000)) {
      res.status(429).json({
        ok: false,
        errorCode: 'rate_limit',
        error: 'تم تجاوز الحد المسموح لتصحيح الأسئلة المقالية حاليًا. ستُعاد المحاولة تلقائيًا بعد قليل.',
      });
      return;
    }

    const platformSettings = await fetchPlatformSettings(rawToken);
    if (!platformSettings.aiGradingEnabled) {
      res.status(503).json({
        ok: false,
        errorCode: 'disabled',
        error: 'تم إيقاف التصحيح بالذكاء الاصطناعي مؤقتًا من إعدادات الإدارة.',
      });
      return;
    }

    await hydrateAiTelemetryFromFirestore();
    if (platformSettings.aiDailyLimit > 0 && getTodayAiCount() >= platformSettings.aiDailyLimit) {
      res.status(429).json({
        ok: false,
        errorCode: 'quota_daily',
        error: 'تم الوصول للحد اليومي للتصحيح الذكي. ستُراجع الإجابة يدويًا أو يُعاد التصحيح لاحقًا.',
      });
      return;
    }

    if (
      platformSettings.aiPerStudentDailyLimit > 0 &&
      getTodayUserAiCount(decoded.uid) >= platformSettings.aiPerStudentDailyLimit
    ) {
      const staffRole = await getCallerStaffRole(decoded, rawToken);
      if (!staffRole || !staffRole.isActive) {
        res.status(429).json({
          ok: false,
          errorCode: 'quota_student',
          error: 'تم الوصول لحدك اليومي من استخدام الذكاء الاصطناعي. ستُراجع إجابتك يدويًا من المعلم أو الإدارة.',
        });
        return;
      }
    }

    const {gradeName, subject, questions} = req.body as {
      gradeName?: string;
      subject?: string;
      questions?: ServerEssayQuestionInput[];
    };

    if (!Array.isArray(questions) || questions.length === 0 || questions.length > 20) {
      res.status(400).json({ok: false, errorCode: 'bad_json', error: 'بيانات الأسئلة المقالية غير صالحة.'});
      return;
    }

    const result = await gradeEssayBatchInternal({
      gradeName: String(gradeName || 'التعليم العام'),
      subject: String(subject || 'غير محددة'),
      questions,
      billingUid: decoded.uid,
    });

    if (result.ok) {
      res.json(result);
      return;
    }

    if (result.errorCode === 'no_key') {
      res.status(503).json(result);
      return;
    }

    void recordEssayFailureAndMaybeAlert(
      result.errorCode || 'provider_error',
      result.error || 'تعذر إتمام تصحيح الأسئلة المقالية حاليًا.',
    );
    res.status(result.errorCode === 'rate_limit' ? 429 : 502).json(result);
  });

  // Trigger a server-side essay grading retry sweep on demand (Admin only)
  app.post('/api/admin/essay-retry/run', sameOriginGuard, requireVerifiedUser, requireFullAdmin, async (_req: AuthedRequest, res) => {
    const report = await runServerEssayRetrySweep({
      projectId: FIREBASE_PROJECT_ID,
      databaseId: FIRESTORE_DB_ID,
      getAccessToken: getServiceAccountAccessToken,
      gradeQuestions: (p) => gradeEssayBatchInternal(p),
      onAlertFailure: (code, msg) => {
        void recordEssayFailureAndMaybeAlert(code, msg);
      },
    });
    res.json({ok: true, ...report});
  });

  if (process.env.VERCEL !== '1' && process.env.FIREBASE_SERVICE_ACCOUNT_JSON?.trim()) {
    setInterval(() => {
      if (!getAiConfig()) return;
      void runServerEssayRetrySweep({
        projectId: FIREBASE_PROJECT_ID,
        databaseId: FIRESTORE_DB_ID,
        getAccessToken: getServiceAccountAccessToken,
        gradeQuestions: (p) => gradeEssayBatchInternal(p),
        onAlertFailure: (code, msg) => {
          void recordEssayFailureAndMaybeAlert(code, msg);
        },
      }).catch(() => {});
    }, 90_000).unref();
  }

  // Smart Word (.docx) exam parser (Admin only)
  app.post('/api/parse-exam', sameOriginGuard, requireVerifiedUser, requireFullAdmin, async (req: AuthedRequest, res) => {
    const start = Date.now();
    const uid = req.decodedToken!.uid;

    if (!consumeRateLimit(`parse_exam_${uid}`, 20, 60 * 60 * 1000)) {
      res.status(429).json({
        ok: false,
        error: 'تم تجاوز الحد المسموح لتحليل ملفات الامتحانات في الساعة.',
      });
      return;
    }

    const config = getAiConfig();
    if (!config) {
      res.status(503).json({
        ok: false,
        model: getActiveAiModel(),
        error: 'لم يتم ضبط مفتاح AI_API_KEY على الخادم بعد.',
      });
      return;
    }

    const {fileName, rawText, formattedHtml} = req.body as {
      fileName?: string;
      rawText?: string;
      formattedHtml?: string;
    };

    const htmlToCompactText = (html: string): string => {
      return html
        .replace(/<style[\s\S]*?<\/style>/gi, '')
        .replace(/<script[\s\S]*?<\/script>/gi, '')
        .replace(/<img[^>]*>/gi, '')
        .replace(/data:image\/[^"']+/gi, '')
        .replace(/<(strong|b)\b[^>]*>([\s\S]*?)<\/\1>/gi, '**$2**')
        .replace(/<u\b[^>]*>([\s\S]*?)<\/u>/gi, '__$1__')
        .replace(/<tr\b[^>]*>/gi, '\n[صف جدول] ')
        .replace(/<\/t[dh]>\s*<t[dh]\b[^>]*>/gi, ' | ')
        .replace(/<\/(p|div|h[1-6]|li|tr)>/gi, '\n')
        .replace(/<br\s*\/?>/gi, '\n')
        .replace(/<[^>]+>/g, '')
        .replace(/&nbsp;/gi, ' ')
        .replace(/&amp;/gi, '&')
        .replace(/&lt;/gi, '<')
        .replace(/&gt;/gi, '>')
        .replace(/&quot;/gi, '"')
        .replace(/&#39;/gi, "'")
        .split(/\r?\n/)
        .map((line) => line.replace(/[ \t]+/g, ' ').trim())
        .filter(Boolean)
        .join('\n')
        .slice(0, 42000);
    };

    const compactFromHtml = htmlToCompactText(String(formattedHtml || ''));
    const cleanRaw = String(rawText || '').trim().slice(0, 42000);

    if (cleanRaw.length < 5 && compactFromHtml.length < 5) {
      res.status(400).json({ok: false, error: 'محتوى الملف فارغ أو غير مقروء.'});
      return;
    }

    const fallbackTitle = String(fileName || 'امتحان جديد')
      .replace(/\.docx$/i, '')
      .replace(/[_-]+/g, ' ')
      .trim()
      .slice(0, 120);

    const systemInstruction = `أنت خبير تربوي ومحلل امتحانات عربية دقيقة للمرحلتين الابتدائية والإعدادية.
مهمتك قراءة محتوى ملف Word مرفوع وفصل كل **سؤال** بدقة تامة عن **إجابته** وإرجاع JSON منظّم فقط.

قواعد حاسمة لفصل السؤال عن الإجابة:
1. كل ملف امتحان يتم رفعه يحتوي على السؤال والإجابة معًا (أو السؤال وتحته الإجابة، أو داخل جدول "[صف جدول] السؤال | الإجابة"، أو بين قوسين مثل "(الإجابة: ...)" أو "(صح)"، أو نموذج إجابة في نهاية الملف).
2. العلامات **...** تعني خطًا عريضًا (غالبًا الإجابة الصحيحة أو الاختيار الصحيح)، والعلامات __...__ تعني خطًا تحت الإجابة الصحيحة.
3. **ممنوع** وضع نص الإجابة أو كلمة "الإجابة:" أو "ج:" داخل حقل prompt! افصل نص السؤال فقط في prompt، وضع الإجابة الصافية فقط في correctAnswer.
4. لا تترك حقل correctAnswer فارغًا طالما توجد أي إجابة مذكورة للسؤال في أي مكان بالملف.

أنواع الأسئلة المسموحة فقط:
- "mcq": اختيار من متعدد. ضع جميع الاختيارات في options بدون حروف الترقيم (أ- / ب- / ج- / د-). واجعل correctAnswer يساوي **النص الكامل للاختيار الصحيح مطابقًا تمامًا** لأحد عناصر options.
- "true_false": صح أم خطأ. اجعل options دائمًا ["صح", "خطأ"]، واجعل correctAnswer إما "صح" أو "خطأ" فقط.
- "order": ترتيب عناصر. ضع العناصر في options، واجعل correctAnswer هو الترتيب الصحيح مفصولًا بعلامة " | ".
- "essay": أسئلة مقالية أو أكمل أو علل أو بم تفسر أو ما المقصود أو اذكر أو مسائل. اجعل options مصفوفة فارغة [] وضع الإجابة النموذجية الكاملة في correctAnswer.

ملاحظات:
- لا تخلط بين الاختيار الثالث (ج- / ج)) وبين علامة الجواب (ج:).
- في النماذج الهرمية مثل "السؤال الأول: (6 درجات)" ثم "(أ) (درجتان)" ثم "1..2" و"(ب) (4 درجات)" ثم "1..4"، طابق كل إجابة في قسم "نموذج إجابة الامتحان..." بنفس (السؤال الرئيسي + الفرع أ/ب + رقم المفردة)، ولا تكرر أرقام الأسئلة كمفاتيح منفصلة ولا تضف "انتهت الأسئلة" كإجابة.
- وزّع درجات كل فرع (مثل درجتان على سؤالين = 1 لكل سؤال، 4 درجات على 4 أسئلة = 1 لكل سؤال) بدقة.
- لا تصنّف أسئلة المقال مثل "رتب مواقع ... وحدد طور ..." كـ "order"؛ اجعلها "essay" طالما لا توجد عناصر اختيارات للترتيب.
- استخرج حتى 50 سؤالًا بالترتيب، واحذف أرقام الأسئلة من بداية prompt فقط (مثل "1-" أو "س1:").
- أعد كائن JSON صالح فقط بهذا الشكل دون أي نص خارج JSON:
{"title":"...","subject":"...","durationMinutes":30,"questions":[{"type":"mcq","prompt":"...","options":["..."],"correctAnswer":"...","marks":1,"section":""}]}`;

    try {
      const contentPayload = compactFromHtml.length > 0
        ? `اسم الملف: ${fallbackTitle}\n\nمحتوى الملف (مع حفظ علامات **العريض** و__التسطير__ و[صف جدول]):\n${compactFromHtml}`
        : `اسم الملف: ${fallbackTitle}\n\nنص الملف:\n${cleanRaw}`;

      const raw = await callAiChat({
        config,
        systemInstruction,
        userInput: contentPayload,
        jsonMode: true,
        maxTokens: 8192,
        timeoutMs: process.env.VERCEL === '1' ? 55_000 : 65_000,
      });

      const parsed = JSON.parse(extractJsonObject(raw || '{}')) as {
        title?: string;
        subject?: string;
        durationMinutes?: number;
        questions?: Array<{
          type?: string;
          prompt?: string;
          options?: string[];
          correctAnswer?: string;
          marks?: number;
          section?: string;
        }>;
      };

      const validTypes = new Set(['mcq', 'true_false', 'order', 'essay']);
      const letterIdx: Record<string, number> = {
        'أ': 0, 'ا': 0, 'إ': 0, 'آ': 0, a: 0,
        'ب': 1, b: 1,
        'ج': 2, 'جـ': 2, c: 2,
        'د': 3, d: 3,
        'ه': 4, 'هـ': 4, e: 4,
      };

      const warnings: string[] = [];
      const questions = (Array.isArray(parsed.questions) ? parsed.questions : [])
        .slice(0, 50)
        .filter((q) => q && typeof q.prompt === 'string' && q.prompt.trim().length > 0)
        .map((q, idx) => {
          const type = validTypes.has(String(q.type)) ? (q.type as 'mcq' | 'true_false' | 'order' | 'essay') : 'essay';
          let options = Array.isArray(q.options)
            ? q.options.map((o) => String(o || '').trim()).filter(Boolean).slice(0, 10)
            : [];
          let correctAnswer = String(q.correctAnswer || '').trim();

          if (type === 'true_false') {
            options = ['صح', 'خطأ'];
            const norm = correctAnswer.replace(/[أإآ]/g, 'ا').replace(/ة/g, 'ه').toLowerCase();
            if (norm.includes('خطا') || norm.includes('غلط') || norm.includes('false') || norm.includes('×') || norm.includes('✗')) {
              correctAnswer = 'خطأ';
            } else if (norm.includes('صح') || norm.includes('صواب') || norm.includes('true') || norm.includes('✓') || norm.includes('✔')) {
              correctAnswer = 'صح';
            }
          } else if (type === 'mcq' && correctAnswer) {
            const lk = correctAnswer.replace(/^[\[(]\s*|\s*[\]).]$/g, '').trim().toLowerCase();
            if (lk in letterIdx && options[letterIdx[lk]]) {
              correctAnswer = options[letterIdx[lk]];
            }
          } else if (type === 'order') {
            if (options.length === 0 && correctAnswer.includes('|')) {
              options = correctAnswer.split('|').map((s) => s.trim()).filter(Boolean).slice(0, 10);
            }
          } else {
            options = [];
          }

          if (!correctAnswer) {
            warnings.push(`السؤال ${idx + 1}: لم نجد إجابة واضحة له في الملف — يُرجى مراجعتها قبل النشر.`);
          }

          return {
            id: `q_${idx + 1}`,
            type,
            prompt: String(q.prompt).trim().slice(0, 600),
            options,
            correctAnswer: correctAnswer.slice(0, 400),
            marks: Math.max(0.5, Math.min(50, Number(q.marks) || (type === 'essay' ? 2 : 1))),
            section: String(q.section || '').trim().slice(0, 80),
          };
        });

      const totalMarks = questions.reduce((s, q) => s + q.marks, 0);
      res.json({
        ok: true,
        parsedBy: 'ai',
        model: config.model,
        latencyMs: Date.now() - start,
        title: String(parsed.title || fallbackTitle).trim().slice(0, 180) || fallbackTitle,
        subject: String(parsed.subject || 'مادة عامة').trim().slice(0, 80) || 'مادة عامة',
        durationMinutes: Math.round(Math.max(5, Math.min(300, Number(parsed.durationMinutes) || 30))),
        questions,
        totalMarks,
        warnings,
      });
    } catch (error) {
      console.error('Exam parse error:', error instanceof Error ? error.message : 'unknown');
      res.status(502).json({
        ok: false,
        model: config.model,
        latencyMs: Date.now() - start,
        error: 'تعذر تحليل ملف الامتحان بالذكاء الاصطناعي حاليًا.',
      });
    }
  });

  // Student floating support chatbot
  app.post('/api/chat-assistant', sameOriginGuard, requireVerifiedUser, async (req: AuthedRequest, res) => {
    const decoded = req.decodedToken!;
    const rawToken = req.rawIdToken!;

    if (!consumeRateLimit(`chat_assistant_${decoded.uid}`, 40, 60 * 60 * 1000)) {
      res.status(429).json({
        ok: false,
        error: 'تم تجاوز حد الرسائل حاليًا. حاول بعد قليل أو انتظر رد الإدارة.',
      });
      return;
    }

    const body = (req.body || {}) as {
      message?: unknown;
      gradeName?: unknown;
      subjects?: unknown;
      history?: unknown;
      catalogSummary?: unknown;
    };

    const message = String(body.message || '').trim().slice(0, 1200);
    if (message.length < 1) {
      res.status(400).json({ok: false, error: 'الرسالة فارغة.'});
      return;
    }

    const normalizeAr = (s: string) =>
      s
        .toLowerCase()
        .replace(/[\u064B-\u065F\u0670]/g, '')
        .replace(/[أإآ]/g, 'ا')
        .replace(/ى/g, 'ي')
        .replace(/ة/g, 'ه');

    const normMsg = normalizeAr(message);

    const staffRole = await getCallerStaffRole(decoded, rawToken);
    const activeRole: 'admin' | 'viewer' | 'teacher' | 'librarian' | 'student' =
      staffRole && staffRole.isActive ? staffRole.role : 'student';

    const studentAdminKeywords = [
      'الاداره',
      'اداره',
      'الادمن',
      'ادمن',
      'المشرف',
      'مشرف',
      'الدعم الفني',
      'دعم فني',
      'تواصل مع',
      'اتكلم مع حد',
      'اكلم حد',
      'اكلم المدرس',
      'اكلم المستر',
      'اريد التحدث مع',
      'عايز اتكلم مع',
      'مشكله في حسابي',
      'تغيير الصف',
      'تعديل الصف',
      'تغيير رقم',
      'تعديل بيانات',
      'شكوي',
      'بلاغ',
      'مساعده من الاداره',
      'التحدث مع الاداره',
      'رد بشري',
      'انسان يرد',
    ];
    const teacherAdminKeywords = [
      'تواصل مع الاداره',
      'التحدث مع الاداره',
      'مساعده من الاداره',
      'اكلم الادمن',
      'اتكلم مع الادمن',
      'الدعم الفني',
      'دعم فني',
      'مشكله في حسابي',
      'تعديل بيانات',
      'شكوي',
      'بلاغ',
      'رد بشري',
      'انسان يرد',
      'اريد التحدث مع',
      'عايز اتكلم مع',
    ];
    const activeEscalationKeywords =
      activeRole === 'admin' || activeRole === 'viewer'
        ? []
        : activeRole === 'teacher'
          ? teacherAdminKeywords
          : studentAdminKeywords;

    if (activeEscalationKeywords.some((kw) => normMsg.includes(kw))) {
      res.json({
        ok: true,
        mode: 'handoff',
        reason: 'admin_request',
        reply:
          'تم تحويل رسالتك إلى إدارة المنصة. سيتواصل معك أحد المسؤولين ويرد عليك في أسرع وقت ممكن، وستبقى كل محادثتك السابقة محفوظة لديهم.',
      });
      return;
    }

    const platformSettings = await fetchPlatformSettings(rawToken);
    await hydrateAiTelemetryFromFirestore();
    if (platformSettings.aiDailyLimit > 0 && getTodayAiCount() >= platformSettings.aiDailyLimit) {
      res.json({
        ok: true,
        mode: 'handoff',
        reason: 'admin_request',
        reply:
          'المساعد الذكي وصل للحد اليومي مؤقتًا. تم إبلاغ إدارة المنصة برسالتك وسيردون عليك في أسرع وقت ممكن.',
      });
      return;
    }

    if (
      platformSettings.aiPerStudentDailyLimit > 0 &&
      getTodayUserAiCount(decoded.uid) >= platformSettings.aiPerStudentDailyLimit
    ) {
      if (activeRole === 'student') {
        res.json({
          ok: true,
          mode: 'handoff',
          reason: 'admin_request',
          reply:
            'وصلت للحد اليومي المسموح للمساعد الذكي اليوم. تم تحويل رسالتك لإدارة المنصة وسيردون عليك قريبًا.',
        });
        return;
      }
    }

    const config = getAiConfig();
    if (!config) {
      res.json({
        ok: true,
        mode: 'handoff',
        reason: 'admin_request',
        reply:
          'المساعد الذكي غير متاح مؤقتًا. تم حفظ رسالتك وتحويلها لإدارة المنصة وسيردون عليك في أسرع وقت ممكن.',
      });
      return;
    }

    const studentProfile = activeRole === 'student' ? await fetchCallerStudentProfile(decoded, rawToken) : null;
    const tokenName = typeof (decoded as DecodedIdToken & {name?: unknown}).name === 'string'
      ? String((decoded as DecodedIdToken & {name?: unknown}).name).trim()
      : '';
    const verifiedName = (
      (activeRole === 'student' ? studentProfile?.displayName : staffRole?.displayName) ||
      tokenName ||
      (activeRole === 'teacher' ? 'معلم' : activeRole === 'admin' ? 'مدير المنصة' : activeRole === 'viewer' ? 'مراقب' : activeRole === 'librarian' ? 'مسؤول المكتبة' : 'طالب')
    )
      .trim()
      .slice(0, 100);

    const fallbackGradeName = String(body.gradeName || '').trim().slice(0, 80);
    const verifiedGradeName =
      studentProfile?.gradeId && GRADE_NAME_MAP_SERVER[studentProfile.gradeId]
        ? GRADE_NAME_MAP_SERVER[studentProfile.gradeId]
        : fallbackGradeName || 'غير محدد';

    const teacherSubjects = staffRole?.allowedSubjects?.length
      ? staffRole.allowedSubjects.join('، ')
      : 'جميع المواد';
    const teacherGrades = staffRole?.allowedGrades?.length
      ? staffRole.allowedGrades.map((g) => GRADE_NAME_MAP_SERVER[g] || `الصف ${g}`).join('، ')
      : 'جميع الصفوف (من الرابع الابتدائي حتى الثالث الإعدادي)';

    const roleLabelMap: Record<typeof activeRole, string> = {
      admin: 'مدير المنصة',
      viewer: 'مراقب / إدارة (عرض فقط)',
      teacher: 'معلم',
      librarian: 'مسؤول مكتبة طباعة',
      student: 'طالب',
    };
    const historyUserLabel = roleLabelMap[activeRole];

    const subjectsList = Array.isArray(body.subjects)
      ? body.subjects
          .map((s) => String(s || '').trim().slice(0, 60))
          .filter(Boolean)
          .slice(0, 25)
      : [];
    const catalogSummary = String(body.catalogSummary || '').trim().slice(0, 2500);
    const historyArr = Array.isArray(body.history)
      ? body.history
          .slice(-8)
          .map((h) => {
            const item = h as {sender?: unknown; text?: unknown};
            const role = item.sender === 'student' ? historyUserLabel : item.sender === 'admin' ? 'الإدارة' : 'المساعد';
            return `${role}: ${String(item.text || '').trim().slice(0, 350)}`;
          })
          .filter((line) => line.length > 6)
      : [];

    let identityBlock = '';
    let scopeGuide = '';
    let greetingFallback = 'أهلًا بك في منصة المذاكرة! كيف أساعدك؟';

    if (activeRole === 'admin') {
      identityBlock = [
        `أنت تتحدث الآن مع: ${verifiedName} (الدور: مدير المنصة بصلاحيات كاملة).`,
        'خاطبه باحترام كمدير المنصة ولا تخاطبه كطالب ولا تفترض أنه في صف دراسي واحد.',
      ].join('\n');
      scopeGuide =
        '- مساعدة مدير المنصة في إدارة الامتحانات، المكتبة، المواد، المعلمين، النتائج، مراقبة الامتحانات، التصحيح الذكي والمقالي، الإشعارات، مركز الطباعة، مزامنة Google Drive (التسلسل: static data / المادة / اسم المدرس / الصف)، وإعدادات المنصة.';
      greetingFallback = `أهلًا بك يا ${verifiedName}! كيف أساعدك في إدارة منصة المذاكرة؟`;
    } else if (activeRole === 'viewer') {
      identityBlock = [
        `أنت تتحدث الآن مع: ${verifiedName} (الدور: مراقب / حساب عرض فقط بالإدارة).`,
        'خاطبه باحترام كعضو متابعة ولا تخاطبه كطالب. وضّح له أن التعديل أو الحذف متاح لمدير المنصة الكامل فقط.',
      ].join('\n');
      scopeGuide =
        '- مساعدة المراقب في متابعة الامتحانات، النتائج، مراقبة اللجان، المكتبة، الإشعارات، ومراجعة التقارير والإحصاءات فقط دون صلاحيات تعديل أو حذف.';
      greetingFallback = `أهلًا بك يا ${verifiedName}! كيف أساعدك في متابعة المنصة؟`;
    } else if (activeRole === 'teacher') {
      identityBlock = [
        `أنت تتحدث الآن مع: أ/ ${verifiedName} (الدور: معلم).`,
        `المواد المخصصة للمعلم: ${teacherSubjects}.`,
        `الصفوف المخصصة للمعلم: ${teacherGrades}.`,
        'خاطبه دائمًا باحترام كمعلم (مثل: يا أستاذ/ أستاذة أو أ/ ...) ولا تخاطبه أبدًا كطالب ولا تحصره في صف واحد خارج صفوفه.',
      ].join('\n');
      scopeGuide =
        '- مساعدة المعلم في نطاقه: إنشاء وتعديل ونشر الامتحانات، معاينة الامتحان والإجابات النموذجية ونسب الطلاب والتحكم في إظهار الإجابات للمعلمين الآخرين، بنك الأسئلة، رفع ملفات المكتبة، الحصص المباشرة، متابعة طلابه المنضمين والمحادثات الخاصة، تصحيح الأسئلة المقالية، ومراجعة أداء طلابه. إذا سأل عن صلاحية تخص مدير المنصة فقط، وجّهه بلطف للتواصل مع الإدارة.';
      greetingFallback = `أهلًا بك يا أ/ ${verifiedName}! كيف أساعدك اليوم في إدارة امتحاناتك ومحتواك وطلابك على المنصة؟`;
    } else if (activeRole === 'librarian') {
      identityBlock = [
        `أنت تتحدث الآن مع: ${verifiedName} (الدور: مسؤول مكتبة طباعة).`,
        'خاطبه باحترام كمسؤول مكتبة ولا تخاطبه كطالب.',
      ].join('\n');
      scopeGuide =
        '- مساعدة مسؤول المكتبة في استقبال وتنفيذ طلبات الطباعة، إدارة منتجات المكتبة ومواعيد الاستلام، والتواصل المباشر مع الطلاب والمعلمين.';
      greetingFallback = `أهلًا بك يا ${verifiedName}! كيف أساعدك في إدارة مكتبتك وطلبات الطباعة على المنصة؟`;
    } else {
      identityBlock = [
        `أنت تتحدث الآن مع: ${verifiedName} (الدور: طالب).`,
        `الصف الدراسي للطالب: ${verifiedGradeName}.`,
        'خاطبه بلطف ووضوح بما يناسب عمره وصفّه الدراسي، وركّز إجاباتك دائمًا على نطاق صفّه الدراسي.',
      ].join('\n');
      scopeGuide =
        '- مساعدة الطالب في استخدام المنصة (المكتبة بأقسامها الأربعة: الكتاب المدرسي، الكتب الخارجية، الملازم، الملخصات، الامتحانات، المؤقت، التصحيح التلقائي والمقالي، التدريب على الأخطاء، النتائج، لوحة الشرف، المعلمين والحصص المباشرة، الإشعارات، الملف الشخصي، الوضع الليلي، تثبيت التطبيق PWA) ومحتويات صفّه الدراسي فقط، مع استفسار دراسي قصير مرتبط بمحتوى منشور فعليًا في صفّه.';
      greetingFallback = `أهلًا بك يا ${verifiedName}! كيف أساعدك في المذاكرة أو امتحانات ${verifiedGradeName}؟`;
    }

    const systemInstruction = `أنت المساعد الرسمي داخل «منصة المذاكرة» (منصة تعليمية مصرية للصفوف من الرابع الابتدائي حتى الثالث الإعدادي).

معلومات المستخدم الحالي (موثقة من الخادم):
${identityBlock}

قواعد صارمة جدًا:
1. أجب بالذكاء الاصطناعي (mode: "ai") **فقط** إذا كان السؤال ضمن نطاق دور المستخدم داخل المنصة:
${scopeGuide}
   - التحية البسيطة جدًا (مثل: سلام، أهلا، صباح الخير، شكرًا) أجب عليها بلطف مع ذكر كيف يمكنك مساعدته في نطاق دوره (mode: "ai").
2. إذا كان السؤال **خارج نطاق المنصة ودور المستخدم** (مثل: أخبار، رياضة، أفلام، برمجة خارجية، وصفات، دردشة عامة، مواضيع شخصية، أسئلة ترفيهية، مواقع أخرى، طقس، ألغاز عامة، أو طلبات لا علاقة لها بالمنصة) **أو** طلب المستخدم التواصل مع الإدارة/المسؤول أو الإبلاغ عن مشكلة/شكوى/تعديل حساب:
   - **لا تُجب على السؤال إطلاقًا!**
   - أعد فورًا mode: "handoff".
   - في reply اكتب رسالة عربية مهذبة ومختصرة تبلّغه أن هذا الأمر خارج نطاق المساعد الذكي (أو تم تحويل طلبه) وأن إدارة المنصة سترد عليه في أسرع وقت ممكن، مع بقاء كل المحادثة السابقة محفوظة لديهم.
3. استخدم فقط المعلومات الحقيقية المذكورة أدناه ولا تخترع كتبًا أو امتحانات غير موجودة، ولا تفصح عن بيانات خاصة لمستخدمين آخرين.
4. أعد كائن JSON صالح فقط بدون أي نص خارجه بهذا الشكل بالضبط:
{"mode":"ai","reason":"platform","reply":"..."}
أو
{"mode":"handoff","reason":"off_topic","reply":"..."}
أو
{"mode":"handoff","reason":"admin_request","reply":"..."}`;

    const contextLines = [
      `الدور الموثّق: ${historyUserLabel}`,
      activeRole === 'student' ? `الصف الدراسي للطالب: ${verifiedGradeName}` : '',
      activeRole === 'teacher' ? `نطاق المعلم — المواد: ${teacherSubjects} | الصفوف: ${teacherGrades}` : '',
      `المواد المتاحة في المنصة: ${subjectsList.length > 0 ? subjectsList.join('، ') : 'عربي، علوم، رياضيات'}`,
      catalogSummary
        ? `ملخص محتويات المنصة الحالية المتاحة في نطاق المستخدم:\n${catalogSummary}`
        : 'لا توجد محتويات مضافة في ملخص الكتالوج حاليًا.',
      historyArr.length > 0 ? `المحادثة السابقة:\n${historyArr.join('\n')}` : '',
      `رسالة ${historyUserLabel} الجديدة: ${message}`,
    ]
      .filter(Boolean)
      .join('\n\n');

    try {
      incrementTodayAiCount(decoded.uid);
      const raw = await callAiChat({
        config,
        systemInstruction,
        userInput: contextLines,
        jsonMode: true,
        maxTokens: 700,
        timeoutMs: 25_000,
      });

      const parsed = JSON.parse(extractJsonObject(raw || '{}')) as {
        mode?: string;
        reason?: string;
        reply?: string;
      };

      const mode = parsed.mode === 'ai' ? 'ai' : 'handoff';
      const reason =
        mode === 'ai'
          ? 'platform'
          : parsed.reason === 'admin_request'
            ? 'admin_request'
            : 'off_topic';

      const defaultHandoffReply =
        reason === 'admin_request'
          ? 'تم تحويل طلبك إلى إدارة المنصة. سيردون عليك في أسرع وقت ممكن، مع الاحتفاظ بكل محادثتك السابقة لديهم.'
          : 'هذا السؤال خارج نطاق المساعد الذكي. تم إبلاغ إدارة المنصة برسالتك وسيردون عليك في أسرع وقت ممكن، مع الاحتفاظ بكل محادثتك السابقة لديهم.';

      const reply =
        mode === 'ai'
          ? String(parsed.reply || greetingFallback).trim().slice(0, 1200)
          : String(parsed.reply || defaultHandoffReply).trim().slice(0, 600);

      res.json({ok: true, mode, reason, reply, userRole: activeRole});
    } catch (error) {
      console.error('Chat assistant error:', error instanceof Error ? error.message : 'unknown');
      res.json({
        ok: true,
        mode: 'handoff',
        reason: 'admin_request',
        reply:
          'تم حفظ رسالتك وتحويلها إلى إدارة المنصة وسيردون عليك في أسرع وقت ممكن.',
      });
    }
  });

  // ------------------------------------------------------------------
  // Live Classroom API (LiveKit Cloud + Jitsi Meet fallback)
  // Server-side token signing + host authorization
  // ------------------------------------------------------------------
  const getLiveKitConfig = () => {
    const url = (process.env.LIVEKIT_URL || '').trim().replace(/\/+$/, '');
    const apiKey = (process.env.LIVEKIT_API_KEY || '').trim();
    const apiSecret = (process.env.LIVEKIT_API_SECRET || '').trim();
    if (!url || !apiKey || !apiSecret) return null;
    if (!/^wss?:\/\/|^https?:\/\//i.test(url)) return null;
    const wsUrl = url.replace(/^https:\/\//i, 'wss://').replace(/^http:\/\//i, 'ws://');
    const httpUrl = url.replace(/^wss:\/\//i, 'https://').replace(/^ws:\/\//i, 'http://');
    return {wsUrl, httpUrl, apiKey, apiSecret};
  };

  const base64UrlEncode = (input: Buffer | string) =>
    Buffer.from(input)
      .toString('base64')
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/g, '');

  const signLiveKitJwt = (
    apiKey: string,
    apiSecret: string,
    identity: string,
    displayName: string,
    roomName: string,
    grants: {
      roomAdmin: boolean;
      canPublish: boolean;
      canPublishSources: string[];
    },
    metadata?: string,
  ): string => {
    const nowSec = Math.floor(Date.now() / 1000);
    const header = base64UrlEncode(JSON.stringify({alg: 'HS256', typ: 'JWT'}));
    const claims: Record<string, unknown> = {
      iss: apiKey,
      sub: identity,
      name: displayName,
      nbf: nowSec - 10,
      exp: nowSec + 4 * 60 * 60,
      video: {
        roomJoin: true,
        room: roomName,
        roomCreate: grants.roomAdmin,
        roomAdmin: grants.roomAdmin,
        canSubscribe: true,
        canPublish: grants.canPublish,
        canPublishSources: grants.canPublishSources,
        canPublishData: true,
      },
    };
    if (metadata) {
      claims.metadata = metadata;
    }
    const payload = base64UrlEncode(JSON.stringify(claims));
    const signature = crypto
      .createHmac('sha256', apiSecret)
      .update(`${header}.${payload}`)
      .digest();
    return `${header}.${payload}.${base64UrlEncode(signature)}`;
  };

  const readFirestoreDocRest = async (docPath: string, idToken: string) => {
    const url = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(
      FIREBASE_PROJECT_ID,
    )}/databases/${encodeURIComponent(FIRESTORE_DB_ID)}/documents/${docPath}`;
    const resp = await fetch(url, {headers: {Authorization: `Bearer ${idToken}`}});
    if (!resp.ok) return null;
    const json = (await resp.json()) as {
      fields?: Record<
        string,
        {stringValue?: string; booleanValue?: boolean; integerValue?: string; doubleValue?: number}
      >;
    };
    return json.fields || null;
  };

  const DEFAULT_LIVE_LIMITS = {
    livekitMonthlyLimit: 5000,
    livekitDailyLimit: 170,
  };

  app.get('/api/live/status', requireVerifiedUser, (_req: AuthedRequest, res) => {
    const livekitConfigured = Boolean(getLiveKitConfig());
    res.json({
      ok: true,
      livekitConfigured,
      defaults: DEFAULT_LIVE_LIMITS,
    });
  });

  app.post('/api/live/token', sameOriginGuard, requireVerifiedUser, async (req: AuthedRequest, res) => {
    const uid = req.decodedToken!.uid;
    const idToken = req.rawIdToken!;

    if (!consumeRateLimit(`live_token_${uid}`, 40, 15 * 60 * 1000)) {
      res.status(429).json({ok: false, error: 'تم إرسال طلبات كثيرة للدخول، انتظر قليلًا ثم حاول مجددًا.'});
      return;
    }

    const body = (req.body || {}) as {sessionId?: unknown; displayName?: unknown; photoURL?: unknown};
    const sessionId = String(body.sessionId || '').trim();
    if (!/^[a-zA-Z0-9_-]{1,128}$/.test(sessionId)) {
      res.status(400).json({ok: false, error: 'معرّف الحصة غير صالح.'});
      return;
    }

    const sessionFields = await readFirestoreDocRest(`liveSessions/${encodeURIComponent(sessionId)}`, idToken);
    if (!sessionFields) {
      res.status(404).json({ok: false, error: 'لم يتم العثور على الحصة المطلوبة.'});
      return;
    }

    const staffRoleInfo = await getCallerStaffRole(req.decodedToken!, idToken);
    const isAdmin = Boolean(staffRoleInfo && staffRoleInfo.role === 'admin' && staffRoleInfo.isActive);
    const isTeacherStaff = Boolean(staffRoleInfo && staffRoleInfo.role === 'teacher' && staffRoleInfo.isActive);
    const hostUid = sessionFields.hostUid?.stringValue || '';
    const isHost = isAdmin || (Boolean(hostUid) && hostUid === uid);
    const participantRole: 'admin' | 'teacher' | 'host' | 'student' = isAdmin
      ? 'admin'
      : isTeacherStaff
        ? 'teacher'
        : isHost
          ? 'host'
          : 'student';
    const status = sessionFields.status?.stringValue || 'scheduled';
    const approvalStatus = sessionFields.approvalStatus?.stringValue || 'approved';
    const isLocked = Boolean(sessionFields.isLocked?.booleanValue);
    const roomName = sessionFields.roomName?.stringValue || sessionId;
    const allowMic = sessionFields.allowStudentMic?.booleanValue ?? true;
    const allowCam = sessionFields.allowStudentCamera?.booleanValue ?? true;
    const allowScreen = sessionFields.allowStudentScreenShare?.booleanValue ?? false;
    const pinnedProvider = sessionFields.provider?.stringValue || 'auto';

    if (status === 'ended') {
      res.status(403).json({ok: false, error: 'هذه الحصة انتهت بالفعل.'});
      return;
    }

    if (!isAdmin && (approvalStatus === 'pending' || approvalStatus === 'rejected')) {
      res.status(403).json({ok: false, error: 'هذه الحصة ما زالت بانتظار موافقة وتأكيد الإدارة.'});
      return;
    }

    const audienceType = sessionFields.audienceType?.stringValue || '';
    const isLibrarianStaff = Boolean(staffRoleInfo && staffRoleInfo.role === 'librarian' && staffRoleInfo.isActive);
    const isCreator = (sessionFields.createdBy?.stringValue || '') === uid;
    if (!isHost && !isCreator) {
      if (audienceType === 'teachers' && !isTeacherStaff) {
        res.status(403).json({ok: false, error: 'هذه الجلسة مخصصة للمعلمين فقط.'});
        return;
      }
      if (audienceType === 'libraries' && !isLibrarianStaff) {
        res.status(403).json({ok: false, error: 'هذه الجلسة مخصصة للمكتبات فقط.'});
        return;
      }
      if (audienceType === 'custom') {
        const invitedField = sessionFields.invitedUids as {arrayValue?: {values?: Array<{stringValue?: string}>}} | undefined;
        const invitedValues = invitedField?.arrayValue?.values || [];
        const isInvited = invitedValues.some((v) => v?.stringValue === uid);
        if (!isInvited) {
          res.status(403).json({ok: false, error: 'هذه الجلسة مخصصة لأشخاص مدعوين فقط.'});
          return;
        }
      }
    }

    if (!isHost) {
      if (isLocked) {
        res.status(403).json({ok: false, error: 'الغرفة مقفولة حاليًا من قِبل مضيف الحصة.'});
        return;
      }
      const kickDoc = await readFirestoreDocRest(
        `liveSessions/${encodeURIComponent(sessionId)}/kicked/${encodeURIComponent(uid)}`,
        idToken,
      );
      if (kickDoc) {
        res.status(403).json({ok: false, error: 'تم إخراجك من هذه الحصة بواسطة المضيف.'});
        return;
      }
    }

    const tokenName = typeof req.decodedToken?.name === 'string' ? req.decodedToken.name : '';
    const displayName = String(
      body.displayName || tokenName || req.decodedToken?.email?.split('@')[0] || 'مشارك',
    )
      .trim()
      .slice(0, 80);

    const safeAvatarUrl = (() => {
      const candidate =
        (typeof req.decodedToken?.picture === 'string' && req.decodedToken.picture) ||
        (typeof body.photoURL === 'string' && body.photoURL) ||
        '';
      if (!candidate || candidate.length > 500) return '';
      try {
        const parsed = new URL(candidate);
        return parsed.protocol === 'https:' ? parsed.toString() : '';
      } catch {
        return '';
      }
    })();

    const livekitCfg = getLiveKitConfig();
    const livekitConfigured = Boolean(livekitCfg);

    if (pinnedProvider === 'jitsi' || !livekitCfg) {
      res.json({
        ok: true,
        provider: 'jitsi',
        roomName,
        isHost,
        role: participantRole,
        allowStudentMic: allowMic,
        allowStudentCamera: allowCam,
        allowStudentScreenShare: allowScreen,
        livekitConfigured,
      });
      return;
    }

    const sources: string[] = [];
    if (isHost || allowMic) sources.push('microphone');
    if (isHost || allowCam) sources.push('camera');
    if (isHost || allowScreen) sources.push('screen_share', 'screen_share_audio');
    const participantMetadata = JSON.stringify({
      role: participantRole,
      isHost,
      ...(safeAvatarUrl ? {avatarUrl: safeAvatarUrl} : {}),
    });
    const token = signLiveKitJwt(
      livekitCfg.apiKey,
      livekitCfg.apiSecret,
      uid,
      displayName,
      roomName,
      {
        roomAdmin: isHost,
        canPublish: sources.length > 0,
        canPublishSources: sources,
      },
      participantMetadata,
    );

    res.json({
      ok: true,
      provider: 'livekit',
      url: livekitCfg.wsUrl,
      token,
      roomName,
      isHost,
      allowStudentMic: allowMic,
      allowStudentCamera: allowCam,
      allowStudentScreenShare: allowScreen,
      livekitConfigured: true,
    });
  });

  app.post('/api/voice/token', sameOriginGuard, requireVerifiedUser, async (req: AuthedRequest, res) => {
    const uid = req.decodedToken!.uid;
    const idToken = req.rawIdToken!;

    if (!consumeRateLimit(`voice_token_${uid}`, 40, 15 * 60 * 1000)) {
      res.status(429).json({ok: false, error: 'تم إرسال طلبات كثيرة للمكالمة الصوتية. انتظر قليلًا ثم حاول مجددًا.'});
      return;
    }

    const body = (req.body || {}) as {callId?: unknown; displayName?: unknown; photoURL?: unknown};
    const callId = String(body.callId || '').trim();
    if (!/^[a-zA-Z0-9_-]{4,128}$/.test(callId)) {
      res.status(400).json({ok: false, error: 'معرّف المكالمة غير صالح.'});
      return;
    }

    const livekitCfg = getLiveKitConfig();
    if (!livekitCfg) {
      res.status(503).json({ok: false, error: 'خدمة المكالمات الصوتية (LiveKit) غير مفعلة حاليًا على الخادم.'});
      return;
    }

    const callFields = await readFirestoreDocRest(`voiceCalls/${encodeURIComponent(callId)}`, idToken);
    if (!callFields) {
      res.status(404).json({ok: false, error: 'لم يتم العثور على المكالمة المطلوبة.'});
      return;
    }

    const callerUid = callFields.callerUid?.stringValue || '';
    const calleeUid = callFields.calleeUid?.stringValue || '';
    const status = callFields.status?.stringValue || '';
    const storedRoom = callFields.roomName?.stringValue || '';
    const expectedRoom = `voice_${callId}`;

    if (callerUid !== uid && calleeUid !== uid) {
      res.status(403).json({ok: false, error: 'أنت لست طرفًا في هذه المكالمة.'});
      return;
    }
    if (status !== 'ringing' && status !== 'accepted') {
      res.status(403).json({ok: false, error: 'هذه المكالمة انتهت بالفعل.'});
      return;
    }
    if (storedRoom && storedRoom !== expectedRoom) {
      res.status(403).json({ok: false, error: 'معرّف غرفة المكالمة غير مطابق.'});
      return;
    }

    const roomName = expectedRoom;
    const tokenName = typeof req.decodedToken?.name === 'string' ? req.decodedToken.name : '';
    const displayName = String(
      body.displayName || tokenName || req.decodedToken?.email?.split('@')[0] || 'مشارك',
    )
      .trim()
      .slice(0, 80);

    const safeAvatarUrl = (() => {
      const candidate =
        (typeof req.decodedToken?.picture === 'string' && req.decodedToken.picture) ||
        (typeof body.photoURL === 'string' && body.photoURL) ||
        '';
      if (!candidate || candidate.length > 500) return '';
      try {
        const parsed = new URL(candidate);
        return parsed.protocol === 'https:' ? parsed.toString() : '';
      } catch {
        return '';
      }
    })();

    const metadata = JSON.stringify({
      kind: 'voice_call',
      callId,
      isCaller: callerUid === uid,
      ...(safeAvatarUrl ? {avatarUrl: safeAvatarUrl} : {}),
    });

    const token = signLiveKitJwt(
      livekitCfg.apiKey,
      livekitCfg.apiSecret,
      uid,
      displayName,
      roomName,
      {
        roomAdmin: false,
        canPublish: true,
        canPublishSources: ['microphone'],
      },
      metadata,
    );

    res.json({
      ok: true,
      url: livekitCfg.wsUrl,
      token,
      roomName,
    });
  });

  app.post('/api/live/kick', sameOriginGuard, requireVerifiedUser, async (req: AuthedRequest, res) => {
    const uid = req.decodedToken!.uid;
    const idToken = req.rawIdToken!;
    const body = (req.body || {}) as {sessionId?: unknown; targetUid?: unknown};
    const sessionId = String(body.sessionId || '').trim();
    const targetUid = String(body.targetUid || '').trim();

    if (!/^[a-zA-Z0-9_-]{1,128}$/.test(sessionId) || !/^[a-zA-Z0-9_-]{1,128}$/.test(targetUid)) {
      res.status(400).json({ok: false, error: 'بيانات الطلب غير صالحة.'});
      return;
    }

    const sessionFields = await readFirestoreDocRest(`liveSessions/${encodeURIComponent(sessionId)}`, idToken);
    if (!sessionFields) {
      res.status(404).json({ok: false, error: 'الحصة غير موجودة.'});
      return;
    }

    const isAdmin = await isCallerAdmin(req.decodedToken!, idToken);
    const hostUid = sessionFields.hostUid?.stringValue || '';
    if (!isAdmin && hostUid !== uid) {
      res.status(403).json({ok: false, error: 'صلاحية الإخراج مخصصة للمدير أو مضيف الحصة فقط.'});
      return;
    }

    const livekitCfg = getLiveKitConfig();
    const activeProvider = sessionFields.activeProvider?.stringValue || '';
    const roomName = sessionFields.roomName?.stringValue || sessionId;

    if (activeProvider === 'livekit' && livekitCfg) {
      try {
        const adminJwt = signLiveKitJwt(livekitCfg.apiKey, livekitCfg.apiSecret, 'server-admin', 'Admin', roomName, {
          roomAdmin: true,
          canPublish: false,
          canPublishSources: [],
        });
        await fetch(`${livekitCfg.httpUrl}/twirp/livekit.RoomService/RemoveParticipant`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${adminJwt}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({room: roomName, identity: targetUid}),
        });
      } catch {
        // best-effort server disconnect; Firestore kicked doc also ejects client immediately
      }
    }

    res.json({ok: true});
  });

  app.post('/api/live/sync-permissions', sameOriginGuard, requireVerifiedUser, async (req: AuthedRequest, res) => {
    const uid = req.decodedToken!.uid;
    const idToken = req.rawIdToken!;

    if (!consumeRateLimit(`live_sync_perms_${uid}`, 60, 15 * 60 * 1000)) {
      res.status(429).json({ok: false, error: 'تم إرسال طلبات كثيرة لتحديث الصلاحيات.'});
      return;
    }

    const body = (req.body || {}) as {sessionId?: unknown};
    const sessionId = String(body.sessionId || '').trim();
    if (!/^[a-zA-Z0-9_-]{1,128}$/.test(sessionId)) {
      res.status(400).json({ok: false, error: 'معرّف الحصة غير صالح.'});
      return;
    }

    const sessionFields = await readFirestoreDocRest(`liveSessions/${encodeURIComponent(sessionId)}`, idToken);
    if (!sessionFields) {
      res.status(404).json({ok: false, error: 'لم يتم العثور على الحصة المطلوبة.'});
      return;
    }

    const isAdmin = await isCallerAdmin(req.decodedToken!, idToken);
    const hostUid = sessionFields.hostUid?.stringValue || '';
    const isHost = isAdmin || (Boolean(hostUid) && hostUid === uid);
    const status = sessionFields.status?.stringValue || 'scheduled';
    const approvalStatus = sessionFields.approvalStatus?.stringValue || 'approved';
    const roomName = sessionFields.roomName?.stringValue || sessionId;
    const allowMic = sessionFields.allowStudentMic?.booleanValue ?? true;
    const allowCam = sessionFields.allowStudentCamera?.booleanValue ?? true;
    const allowScreen = sessionFields.allowStudentScreenShare?.booleanValue ?? false;

    if (status === 'ended') {
      res.status(403).json({ok: false, error: 'هذه الحصة انتهت بالفعل.'});
      return;
    }
    if (!isAdmin && (approvalStatus === 'pending' || approvalStatus === 'rejected')) {
      res.status(403).json({ok: false, error: 'هذه الحصة ما زالت بانتظار موافقة الإدارة.'});
      return;
    }
    if (!isHost) {
      const kickDoc = await readFirestoreDocRest(
        `liveSessions/${encodeURIComponent(sessionId)}/kicked/${encodeURIComponent(uid)}`,
        idToken,
      );
      if (kickDoc) {
        res.status(403).json({ok: false, error: 'تم إخراجك من هذه الحصة بواسطة المضيف.'});
        return;
      }
    }

    const livekitCfg = getLiveKitConfig();
    if (!livekitCfg) {
      res.json({ok: true, skipped: true});
      return;
    }

    const sources: string[] = [];
    if (isHost || allowMic) sources.push('MICROPHONE');
    if (isHost || allowCam) sources.push('CAMERA');
    if (isHost || allowScreen) sources.push('SCREEN_SHARE', 'SCREEN_SHARE_AUDIO');

    try {
      const adminJwt = signLiveKitJwt(livekitCfg.apiKey, livekitCfg.apiSecret, 'server-admin', 'Admin', roomName, {
        roomAdmin: true,
        canPublish: false,
        canPublishSources: [],
      });
      const lkResp = await fetch(`${livekitCfg.httpUrl}/twirp/livekit.RoomService/UpdateParticipant`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${adminJwt}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          room: roomName,
          identity: uid,
          permission: {
            canSubscribe: true,
            canPublish: sources.length > 0,
            canPublishData: true,
            canPublishSources: sources,
          },
        }),
      });
      if (!lkResp.ok) {
        const detail = await lkResp.text().catch(() => '');
        console.warn('LiveKit UpdateParticipant failed:', lkResp.status, detail.slice(0, 200));
        res.status(502).json({ok: false, error: 'تعذر تحديث صلاحيات الغرفة حاليًا.'});
        return;
      }
      res.json({ok: true, sources});
    } catch {
      res.status(502).json({ok: false, error: 'تعذر الاتصال بخادم البث لتحديث الصلاحيات.'});
    }
  });

  // -------------------------------------------------------------------------
  // Google Drive Resumable Upload & Auto-Delete for Print Library Orders
  // Supports arbitrary file sizes (browser uploads directly to Drive via session URL)
  // using GOOGLE_DRIVE_SERVICE_ACCOUNT_JSON (or FIREBASE_SERVICE_ACCOUNT_JSON fallback).
  // -------------------------------------------------------------------------
  const DRIVE_ROOT_FOLDER_ID = '1hMrtF3pm45RruUVvYOcvdvHV8A7uMKng';
  const DRIVE_LIBRARIES_ROOT_FOLDER = 'المكتبات';
  let cachedDriveServiceToken: {token: string; expiresAt: number} | null = null;
  const serverDriveFolderCache = new Map<string, string>();

  function getDriveServiceAccountRaw(): string {
    return (
      (process.env.GOOGLE_DRIVE_SERVICE_ACCOUNT_JSON || '').trim() ||
      (process.env.FIREBASE_SERVICE_ACCOUNT_JSON || '').trim()
    );
  }

  function getDriveOAuthConfig(): {clientId: string; clientSecret: string; refreshToken: string} | null {
    const clientId = (process.env.GOOGLE_DRIVE_OAUTH_CLIENT_ID || '').trim();
    const clientSecret = (process.env.GOOGLE_DRIVE_OAUTH_CLIENT_SECRET || '').trim();
    const refreshToken = (process.env.GOOGLE_DRIVE_OAUTH_REFRESH_TOKEN || '').trim();
    if (!clientId || !clientSecret || !refreshToken) return null;
    return {clientId, clientSecret, refreshToken};
  }

  function hasDriveServerCredentials(): boolean {
    return Boolean(getDriveOAuthConfig() || getDriveServiceAccountRaw());
  }

  let cachedDriveOAuthToken: {token: string; expiresAt: number} | null = null;

  async function getDriveServiceAccountToken(): Promise<{token: string; clientEmail: string} | null> {
    // 1) Preferred for personal Gmail My Drive (avoids Service Account 0-byte storageQuotaExceeded!)
    const oauth = getDriveOAuthConfig();
    if (oauth) {
      if (cachedDriveOAuthToken && Date.now() < cachedDriveOAuthToken.expiresAt - 60_000) {
        return {token: cachedDriveOAuthToken.token, clientEmail: 'drive-oauth-owner'};
      }
      try {
        const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
          method: 'POST',
          headers: {'Content-Type': 'application/x-www-form-urlencoded'},
          body: new URLSearchParams({
            client_id: oauth.clientId,
            client_secret: oauth.clientSecret,
            refresh_token: oauth.refreshToken,
            grant_type: 'refresh_token',
          }),
          signal: AbortSignal.timeout(10_000),
        });
        if (tokenRes.ok) {
          const tokenJson = (await tokenRes.json()) as {access_token?: string; expires_in?: number};
          if (tokenJson.access_token) {
            cachedDriveOAuthToken = {
              token: tokenJson.access_token,
              expiresAt: Date.now() + Math.max(300, Number(tokenJson.expires_in || 3600)) * 1000,
            };
            return {token: tokenJson.access_token, clientEmail: 'drive-oauth-owner'};
          }
        } else {
          console.error('Google Drive OAuth refresh failed:', tokenRes.status);
        }
      } catch {
        console.error('Failed to refresh Google Drive OAuth token');
      }
    }

    // 2) Service Account JWT (supports Shared Drives or Workspace Domain-Wide Delegation)
    const raw = getDriveServiceAccountRaw();
    if (!raw) return null;
    try {
      const sa = JSON.parse(raw) as {client_email?: string; private_key?: string; token_uri?: string};
      if (!sa.client_email || !sa.private_key) return null;
      if (cachedDriveServiceToken && Date.now() < cachedDriveServiceToken.expiresAt - 60_000) {
        return {token: cachedDriveServiceToken.token, clientEmail: sa.client_email};
      }
      const delegatedUser = (process.env.GOOGLE_DRIVE_DELEGATED_USER || '').trim();
      const nowSec = Math.floor(Date.now() / 1000);
      const header = Buffer.from(JSON.stringify({alg: 'RS256', typ: 'JWT'})).toString('base64url');
      const claimPayload: Record<string, string | number> = {
        iss: sa.client_email,
        scope: 'https://www.googleapis.com/auth/drive',
        aud: sa.token_uri || 'https://oauth2.googleapis.com/token',
        exp: nowSec + 3600,
        iat: nowSec,
      };
      if (delegatedUser) claimPayload.sub = delegatedUser;
      const claim = Buffer.from(JSON.stringify(claimPayload)).toString('base64url');
      const signingInput = `${header}.${claim}`;
      const privateKey = sa.private_key.replace(/\\n/g, '\n');
      const sig = crypto.createSign('RSA-SHA256').update(signingInput).sign(privateKey, 'base64url');
      const jwt = `${signingInput}.${sig}`;

      const tokenRes = await fetch(sa.token_uri || 'https://oauth2.googleapis.com/token', {
        method: 'POST',
        headers: {'Content-Type': 'application/x-www-form-urlencoded'},
        body: new URLSearchParams({
          grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
          assertion: jwt,
        }),
        signal: AbortSignal.timeout(10_000),
      });
      if (!tokenRes.ok) return null;
      const tokenJson = (await tokenRes.json()) as {access_token?: string; expires_in?: number};
      if (!tokenJson.access_token) return null;
      cachedDriveServiceToken = {
        token: tokenJson.access_token,
        expiresAt: Date.now() + Math.max(300, Number(tokenJson.expires_in || 3600)) * 1000,
      };
      return {token: tokenJson.access_token, clientEmail: sa.client_email};
    } catch {
      console.error('Failed to mint Google Drive service account token');
      return null;
    }
  }

  function parseDriveApiErrorReason(errText: string): string {
    try {
      const json = JSON.parse(errText) as {
        error?: {errors?: Array<{reason?: string}>; status?: string; message?: string};
      };
      const firstReason = json.error?.errors?.[0]?.reason;
      if (firstReason) return firstReason;
      if (json.error?.message?.toLowerCase().includes('storage quota')) return 'storageQuotaExceeded';
      if (json.error?.status) return json.error.status;
    } catch {
      if (errText.toLowerCase().includes('storagequotaexceeded') || errText.toLowerCase().includes('storage quota')) {
        return 'storageQuotaExceeded';
      }
    }
    return '';
  }

  function formatDriveInitError(status: number, errText: string, isAdminCaller: boolean): {error: string; errorCode: string} {
    const reason = parseDriveApiErrorReason(errText);
    if (reason === 'storageQuotaExceeded') {
      return {
        errorCode: 'storage_quota_exceeded',
        error: isAdminCaller
          ? 'Google Drive رفض الرفع (storageQuotaExceeded): حساب الخدمة لا يملك مساحة تخزين داخل My Drive الشخصي. الحل: نقل المجلد إلى Shared Drive، أو إضافة متغيرات GOOGLE_DRIVE_OAUTH_CLIENT_ID وGOOGLE_DRIVE_OAUTH_CLIENT_SECRET وGOOGLE_DRIVE_OAUTH_REFRESH_TOKEN على الخادم.'
          : 'خدمة رفع الملفات تحتاج تفعيل مساحة التخزين السحابي من قِبل الإدارة. يرجى إبلاغ مدير المنصة.',
      };
    }
    if (reason === 'accessNotConfigured') {
      return {
        errorCode: 'api_not_enabled',
        error: isAdminCaller
          ? 'Google Drive API غير مفعّل في مشروع Google Cloud الخاص بحساب الخدمة.'
          : 'خدمة رفع الملفات غير مفعّلة حاليًا. يرجى التواصل مع الإدارة.',
      };
    }
    if (status === 404 || reason === 'notFound') {
      return {
        errorCode: 'folder_not_found',
        error: isAdminCaller
          ? 'تعذر العثور على مجلد التخزين أو مشاركته مع حساب الخدمة (404). تأكد من منح حساب الخدمة صلاحية محرر.'
          : 'تعذر تجهيز مكان حفظ الملف حاليًا. يرجى التواصل مع الإدارة.',
      };
    }
    if (status === 403 || reason === 'insufficientFilePermissions' || reason === 'forbidden') {
      return {
        errorCode: 'drive_forbidden',
        error: isAdminCaller
          ? 'تأكد من تفعيل Google Drive API ومنح حساب الخدمة صلاحية محرر على مجلد static data.'
          : 'ليست لدى خدمة الرفع صلاحية حفظ الملف حاليًا. يرجى التواصل مع الإدارة.',
      };
    }
    return {
      errorCode: 'drive_init_failed',
      error: isAdminCaller
        ? `تعذر تجهيز جلسة رفع الملف (${status}${reason ? ` / ${reason}` : ''}).`
        : 'تعذر تجهيز جلسة رفع الملف حاليًا. حاول مرة أخرى أو تواصل مع الإدارة.',
    };
  }

  function sanitizeDriveMimeType(raw: unknown): string {
    const cleaned = String(raw || '').split(';')[0].trim().slice(0, 120);
    return /^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+$/i.test(cleaned)
      ? cleaned
      : 'application/octet-stream';
  }

  function escapeDriveQuery(val: string): string {
    return val.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
  }

  function normalizeServerFolderName(name: string): string {
    return name.normalize('NFC').replace(/[\\/]+/g, ' ').replace(/\s+/g, ' ').trim();
  }

  async function findOrCreateDriveFolderServer(
    accessToken: string,
    parentId: string,
    folderName: string,
  ): Promise<string> {
    const cleanName = normalizeServerFolderName(folderName);
    const cacheKey = `${parentId}::${cleanName}`;
    const cached = serverDriveFolderCache.get(cacheKey);
    if (cached) return cached;

    const q = `'${escapeDriveQuery(parentId)}' in parents and name = '${escapeDriveQuery(
      cleanName,
    )}' and mimeType = 'application/vnd.google-apps.folder' and trashed = false`;
    const listResp = await fetch(
      `https://www.googleapis.com/drive/v3/files?q=${encodeURIComponent(
        q,
      )}&fields=files(id,name)&pageSize=10&includeItemsFromAllDrives=true&supportsAllDrives=true`,
      {
        headers: {Authorization: `Bearer ${accessToken}`},
        signal: AbortSignal.timeout(10_000),
      },
    );
    if (!listResp.ok) {
      const errText = await listResp.text().catch(() => '');
      throw new Error(`Drive list failed (${listResp.status}): ${errText.slice(0, 200)}`);
    }
    const listJson = (await listResp.json()) as {files?: Array<{id: string; name: string}>};
    const found = listJson.files?.[0]?.id;
    if (found) {
      serverDriveFolderCache.set(cacheKey, found);
      return found;
    }

    const createResp = await fetch('https://www.googleapis.com/drive/v3/files?fields=id&supportsAllDrives=true', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        name: cleanName,
        mimeType: 'application/vnd.google-apps.folder',
        parents: [parentId],
      }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!createResp.ok) {
      const errText = await createResp.text().catch(() => '');
      throw new Error(`Drive create folder failed (${createResp.status}): ${errText.slice(0, 200)}`);
    }
    const created = (await createResp.json()) as {id?: string};
    if (!created.id) {
      throw new Error('Drive create folder returned empty id');
    }
    serverDriveFolderCache.set(cacheKey, created.id);
    return created.id;
  }

  app.get('/api/print/drive/status', (_req, res) => {
    res.json({ok: true, configured: hasDriveServerCredentials()});
  });

  app.post('/api/print/drive/init-upload', sameOriginGuard, requireVerifiedUser, async (req: AuthedRequest, res) => {
    const uid = req.decodedToken!.uid;
    if (!consumeRateLimit(`print_drive_init_${uid}`, 40, 15 * 60 * 1000)) {
      res.status(429).json({ok: false, error: 'تم إرسال طلبات رفع كثيرة، انتظر قليلًا ثم حاول مجددًا.'});
      return;
    }

    const creds = await getDriveServiceAccountToken();
    if (!creds) {
      res.status(503).json({
        ok: false,
        configured: false,
        error: 'خدمة رفع الملفات الكبيرة إلى Google Drive غير مفعّلة على الخادم بعد.',
      });
      return;
    }

    const body = (req.body || {}) as {
      libraryName?: unknown;
      fileName?: unknown;
      mimeType?: unknown;
      fileSize?: unknown;
    };
    const libraryName = normalizeServerFolderName(String(body.libraryName || '')).slice(0, 120) || 'مكتبة عامة';
    const rawFileName = String(body.fileName || '').replace(/[\\/]+/g, '_').trim().slice(0, 180);
    const mimeType = String(body.mimeType || 'application/octet-stream').trim().slice(0, 140) || 'application/octet-stream';
    const fileSize = Number(body.fileSize);

    if (!rawFileName) {
      res.status(400).json({ok: false, error: 'اسم الملف غير صالح.'});
      return;
    }
    if (!Number.isFinite(fileSize) || fileSize <= 0 || fileSize > 2 * 1024 * 1024 * 1024) {
      res.status(400).json({ok: false, error: 'حجم الملف غير صالح.'});
      return;
    }

    try {
      const libsRootId = await findOrCreateDriveFolderServer(
        creds.token,
        DRIVE_ROOT_FOLDER_ID,
        DRIVE_LIBRARIES_ROOT_FOLDER,
      );
      const targetFolderId = await findOrCreateDriveFolderServer(creds.token, libsRootId, libraryName);

      const reqOrigin = typeof req.headers.origin === 'string' ? req.headers.origin.trim() : '';
      const initHeaders: Record<string, string> = {
        Authorization: `Bearer ${creds.token}`,
        'Content-Type': 'application/json; charset=UTF-8',
        'X-Upload-Content-Type': mimeType,
        'X-Upload-Content-Length': String(Math.floor(fileSize)),
      };
      if (reqOrigin) {
        initHeaders.Origin = reqOrigin;
      }

      const initResp = await fetch(
        'https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&fields=id,name,mimeType,size&supportsAllDrives=true',
        {
          method: 'POST',
          headers: initHeaders,
          body: JSON.stringify({
            name: rawFileName,
            parents: [targetFolderId],
            mimeType,
          }),
          signal: AbortSignal.timeout(15_000),
        },
      );

      if (!initResp.ok) {
        const errText = await initResp.text().catch(() => '');
        const reason = parseDriveApiErrorReason(errText);
        console.error('Drive resumable init failed:', initResp.status, reason, errText.slice(0, 300));
        const callerStaff = await getCallerStaffRole(req.decodedToken!, req.rawIdToken!);
        const isAdminCaller = Boolean(callerStaff && callerStaff.isActive && callerStaff.role === 'admin');
        const diag = formatDriveInitError(initResp.status, errText, isAdminCaller);
        res.status(502).json({ok: false, errorCode: diag.errorCode, error: diag.error});
        return;
      }

      const uploadUrl = initResp.headers.get('location') || '';
      if (!uploadUrl) {
        res.status(502).json({ok: false, error: 'لم يُرجِع Google Drive رابط جلسة الرفع.'});
        return;
      }

      const callerStaff = await getCallerStaffRole(req.decodedToken!, req.rawIdToken!);
      const callerIsFullAdmin = Boolean(callerStaff && callerStaff.isActive && callerStaff.role === 'admin');
      res.json({
        ok: true,
        uploadUrl,
        ...(callerIsFullAdmin
          ? {drivePathLabel: `static data / ${DRIVE_LIBRARIES_ROOT_FOLDER} / ${libraryName}`}
          : {}),
      });
    } catch (err) {
      console.error('Drive init-upload error:', err instanceof Error ? err.message : err);
      res.status(502).json({
        ok: false,
        error: 'تعذر الاتصال بخدمة Google Drive حاليًا.',
      });
    }
  });

  app.post('/api/print/drive/finalize-upload', sameOriginGuard, requireVerifiedUser, async (req: AuthedRequest, res) => {
    const fileId = String((req.body as {fileId?: unknown})?.fileId || '').trim();
    if (!/^[a-zA-Z0-9_-]{10,128}$/.test(fileId)) {
      res.status(400).json({ok: false, error: 'معرّف الملف غير صالح.'});
      return;
    }

    const creds = await getDriveServiceAccountToken();
    if (!creds) {
      res.status(503).json({ok: false, configured: false, error: 'خدمة Google Drive غير مفعّلة على الخادم.'});
      return;
    }

    try {
      await fetch(
        `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}/permissions?supportsAllDrives=true`,
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${creds.token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({role: 'reader', type: 'anyone'}),
          signal: AbortSignal.timeout(10_000),
        },
      );

      res.json({
        ok: true,
        fileId,
        viewUrl: `https://drive.google.com/file/d/${fileId}/view`,
        previewUrl: `https://drive.google.com/file/d/${fileId}/preview`,
        downloadUrl: `https://drive.google.com/uc?export=download&id=${fileId}`,
      });
    } catch (err) {
      console.error('Drive finalize-upload error:', err instanceof Error ? err.message : err);
      res.status(502).json({ok: false, error: 'تعذر إتمام صلاحية قراءة الملف.'});
    }
  });

  function extractOrderDriveFileIds(orderFields: Record<string, unknown>): Set<string> {
    const ids = new Set<string>();
    const top = (orderFields.driveFileId as {stringValue?: string} | undefined)?.stringValue;
    if (top) ids.add(top);
    const filesArr = (
      orderFields.files as {
        arrayValue?: {
          values?: Array<{mapValue?: {fields?: Record<string, {stringValue?: string}>}}>;
        };
      } | undefined
    )?.arrayValue?.values;
    if (Array.isArray(filesArr)) {
      for (const entry of filesArr) {
        const id = entry?.mapValue?.fields?.driveFileId?.stringValue;
        if (id) ids.add(id);
      }
    }
    return ids;
  }

  app.get('/api/print/drive/stream/:fileId', requireVerifiedUser, async (req: AuthedRequest, res) => {
    const uid = req.decodedToken!.uid;
    const idToken = req.rawIdToken!;
    const fileId = String(req.params.fileId || '').trim();
    const orderId = String(req.query.orderId || '').trim();

    if (!/^[a-zA-Z0-9_-]{10,128}$/.test(fileId) || !/^[a-zA-Z0-9_-]{1,128}$/.test(orderId)) {
      res.status(400).json({ok: false, error: 'بيانات الملف غير صالحة.'});
      return;
    }

    const staff = await getCallerStaffRole(req.decodedToken!, idToken);
    const isAdmin = Boolean(staff && staff.isActive && staff.role === 'admin');
    const isActiveLib = Boolean(staff && staff.isActive && staff.role === 'librarian');

    const orderFields = await readFirestoreDocRest(`printOrders/${encodeURIComponent(orderId)}`, idToken);
    if (!orderFields) {
      res.status(404).json({ok: false, error: 'الطلب غير موجود.'});
      return;
    }

    const orderRequesterUid = orderFields.requesterUid?.stringValue || '';
    const orderLibraryUid = orderFields.libraryUid?.stringValue || '';
    const allowed =
      isAdmin ||
      orderRequesterUid === uid ||
      (isActiveLib && (!orderLibraryUid || orderLibraryUid === uid || orderLibraryUid === 'main'));
    if (!allowed) {
      res.status(403).json({ok: false, error: 'غير مصرح بفتح هذا الملف.'});
      return;
    }

    const driveIds = extractOrderDriveFileIds(orderFields as Record<string, unknown>);
    if (!driveIds.has(fileId)) {
      res.status(403).json({ok: false, error: 'هذا الملف غير مرتبط بهذا الطلب.'});
      return;
    }

    const creds = await getDriveServiceAccountToken();
    if (!creds) {
      res.status(503).json({ok: false, configured: false, error: 'خدمة البث المباشر من Google Drive غير مفعّلة على الخادم.'});
      return;
    }

    try {
      const driveResp = await fetch(
        `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media&supportsAllDrives=true`,
        {
          headers: {Authorization: `Bearer ${creds.token}`},
          signal: AbortSignal.timeout(45_000),
        },
      );
      if (!driveResp.ok) {
        res.status(driveResp.status === 404 ? 404 : 502).json({
          ok: false,
          error: 'تعذر جلب الملف من Google Drive.',
        });
        return;
      }

      const contentType = driveResp.headers.get('content-type') || 'application/octet-stream';
      res.setHeader('Content-Type', contentType);
      res.setHeader('Content-Disposition', 'inline');
      res.setHeader('Cache-Control', 'private, no-store');
      const arrayBuf = await driveResp.arrayBuffer();
      res.send(Buffer.from(arrayBuf));
    } catch (err) {
      console.error('Drive stream error:', err instanceof Error ? err.message : err);
      if (!res.headersSent) {
        res.status(502).json({ok: false, error: 'تعذر الاتصال بخدمة Google Drive لعرض الملف.'});
      }
    }
  });

  app.post('/api/print/drive/delete', sameOriginGuard, requireVerifiedUser, async (req: AuthedRequest, res) => {
    const uid = req.decodedToken!.uid;
    const idToken = req.rawIdToken!;
    const body = (req.body || {}) as {orderId?: unknown; fileId?: unknown};
    const orderId = String(body.orderId || '').trim();
    const fileId = String(body.fileId || '').trim();

    if (!/^[a-zA-Z0-9_-]{1,128}$/.test(orderId) || !/^[a-zA-Z0-9_-]{10,128}$/.test(fileId)) {
      res.status(400).json({ok: false, error: 'بيانات الحذف غير صالحة.'});
      return;
    }

    const staff = await getCallerStaffRole(req.decodedToken!, idToken);
    const isAdmin = Boolean(staff && staff.isActive && staff.role === 'admin');
    const isActiveLib = Boolean(staff && staff.isActive && staff.role === 'librarian');
    if (!isAdmin && !isActiveLib) {
      res.status(403).json({ok: false, error: 'غير مصرح بحذف هذا الملف.'});
      return;
    }

    const orderFields = await readFirestoreDocRest(`printOrders/${encodeURIComponent(orderId)}`, idToken);
    if (!orderFields) {
      res.status(404).json({ok: false, error: 'الطلب غير موجود.'});
      return;
    }
    const orderLibraryUid = orderFields.libraryUid?.stringValue || '';
    if (!isAdmin && orderLibraryUid && orderLibraryUid !== uid && orderLibraryUid !== 'main') {
      res.status(403).json({ok: false, error: 'هذا الطلب لا يخص مكتبتك.'});
      return;
    }
    const driveIds = extractOrderDriveFileIds(orderFields as Record<string, unknown>);
    if (driveIds.size > 0 && !driveIds.has(fileId)) {
      res.status(400).json({ok: false, error: 'معرّف الملف لا يطابق الطلب.'});
      return;
    }

    const creds = await getDriveServiceAccountToken();
    if (!creds) {
      res.status(503).json({ok: false, configured: false, error: 'خدمة Google Drive غير مفعّلة على الخادم.'});
      return;
    }

    try {
      const delResp = await fetch(
        `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?supportsAllDrives=true`,
        {
          method: 'DELETE',
          headers: {Authorization: `Bearer ${creds.token}`},
          signal: AbortSignal.timeout(12_000),
        },
      );
      if (delResp.ok || delResp.status === 404) {
        res.json({ok: true, deleted: true, mode: 'deleted'});
        return;
      }
      // Fallback to trash if service account has Editor (not Owner) on My Drive folder
      const trashResp = await fetch(
        `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?supportsAllDrives=true`,
        {
          method: 'PATCH',
          headers: {
            Authorization: `Bearer ${creds.token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({trashed: true}),
          signal: AbortSignal.timeout(12_000),
        },
      );
      if (trashResp.ok || trashResp.status === 404) {
        res.json({ok: true, deleted: true, mode: 'trashed'});
        return;
      }
      const errText = await trashResp.text().catch(() => '');
      console.error('Drive delete/trash failed:', delResp.status, trashResp.status, errText.slice(0, 200));
      res.status(502).json({ok: false, error: 'تعذر حذف الملف من Google Drive.'});
    } catch (err) {
      console.error('Drive delete error:', err instanceof Error ? err.message : err);
      res.status(502).json({ok: false, error: 'تعذر الاتصال بخدمة Google Drive للحذف.'});
    }
  });

  // -------------------------------------------------------------------------
  // Content & Exams Google Drive Proxy (Service Account — zero teacher login!)
  // -------------------------------------------------------------------------
  const DRIVE_EXAMS_ROOT_FOLDER_SERVER = 'الامتحانات';
  const DRIVE_GRADE_FOLDER_MAP_SERVER: Record<number, string> = {
    4: 'B_4',
    5: 'B_5',
    6: 'B_6',
    7: 'A_1',
    8: 'A_2',
    9: 'A_3',
  };
  const DRIVE_LIBRARY_FOLDER_MAP_SERVER: Record<string, string> = {
    textbooks: 'الكتاب المدرسي',
    external: 'الكتب الخارجية',
    notes: 'الملازم',
    summaries: 'الملخصات',
  };
  const DRIVE_EXAM_TYPE_FOLDER_MAP_SERVER: Record<string, string> = {
    lesson: 'اختبارات_الدروس_01',
    unit: 'اختبارات_الوحدات_02',
    comprehensive: 'اختبارات_شاملة_03',
    models: 'نماذج_امتحانات_04',
    timed: 'امتحانات_مؤقتة_05',
  };
  const DRIVE_EXAM_TYPE_SCAN_ALIASES_SERVER: Record<string, string[]> = {
    unit: ['اختبارات_الوحدات_02', 'اختبارات_الوحدة_02'],
  };
  const DOCX_MIME_SERVER = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
  const PDF_MIME_SERVER = 'application/pdf';

  function normalizeGradeFolderKeyServer(raw: string): string {
    return raw.normalize('NFC').replace(/[\s\-_]+/g, '_').trim().toLowerCase();
  }

  function normalizeArabicCompareServer(raw: string): string {
    return raw
      .normalize('NFC')
      .replace(/[\u064B-\u065F\u0670\u0640]/g, '')
      .replace(/[أإآ]/g, 'ا')
      .replace(/ة/g, 'ه')
      .replace(/ى/g, 'ي')
      .replace(/\s+/g, ' ')
      .trim()
      .toLowerCase();
  }

  async function listChildFoldersServer(
    accessToken: string,
    parentId: string,
  ): Promise<Array<{id: string; name: string}>> {
    const out: Array<{id: string; name: string}> = [];
    let pageToken = '';
    const q = `'${escapeDriveQuery(parentId)}' in parents and mimeType = 'application/vnd.google-apps.folder' and trashed = false`;
    for (let page = 0; page < 25; page++) {
      const url = `https://www.googleapis.com/drive/v3/files?q=${encodeURIComponent(
        q,
      )}&fields=nextPageToken,files(id,name)&pageSize=100&includeItemsFromAllDrives=true&supportsAllDrives=true${
        pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : ''
      }`;
      const resp = await fetch(url, {
        headers: {Authorization: `Bearer ${accessToken}`},
        signal: AbortSignal.timeout(12_000),
      });
      if (!resp.ok) {
        const errText = await resp.text().catch(() => '');
        throw new Error(`Drive list folders failed (${resp.status}): ${errText.slice(0, 200)}`);
      }
      const json = (await resp.json()) as {
        files?: Array<{id: string; name: string}>;
        nextPageToken?: string;
      };
      if (Array.isArray(json.files)) out.push(...json.files);
      if (!json.nextPageToken) break;
      pageToken = json.nextPageToken;
    }
    return out;
  }

  async function listFilesInFolderServer(
    accessToken: string,
    parentId: string,
  ): Promise<Array<{id: string; name: string; mimeType?: string; size?: string}>> {
    const out: Array<{id: string; name: string; mimeType?: string; size?: string}> = [];
    let pageToken = '';
    const q = `'${escapeDriveQuery(parentId)}' in parents and mimeType != 'application/vnd.google-apps.folder' and trashed = false`;
    for (let page = 0; page < 30; page++) {
      const url = `https://www.googleapis.com/drive/v3/files?q=${encodeURIComponent(
        q,
      )}&fields=nextPageToken,files(id,name,mimeType,size)&pageSize=100&includeItemsFromAllDrives=true&supportsAllDrives=true${
        pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : ''
      }`;
      const resp = await fetch(url, {
        headers: {Authorization: `Bearer ${accessToken}`},
        signal: AbortSignal.timeout(12_000),
      });
      if (!resp.ok) {
        const errText = await resp.text().catch(() => '');
        throw new Error(`Drive list files failed (${resp.status}): ${errText.slice(0, 200)}`);
      }
      const json = (await resp.json()) as {
        files?: Array<{id: string; name: string; mimeType?: string; size?: string}>;
        nextPageToken?: string;
      };
      if (Array.isArray(json.files)) out.push(...json.files);
      if (!json.nextPageToken) break;
      pageToken = json.nextPageToken;
    }
    return out;
  }

  async function findChildFolderServer(
    accessToken: string,
    parentId: string,
    folderName: string,
  ): Promise<string | null> {
    const cleanName = normalizeServerFolderName(folderName);
    const cacheKey = `${parentId}::${cleanName}`;
    const cached = serverDriveFolderCache.get(cacheKey);
    if (cached) return cached;

    const q = `'${escapeDriveQuery(parentId)}' in parents and name = '${escapeDriveQuery(
      cleanName,
    )}' and mimeType = 'application/vnd.google-apps.folder' and trashed = false`;
    const listResp = await fetch(
      `https://www.googleapis.com/drive/v3/files?q=${encodeURIComponent(
        q,
      )}&fields=files(id,name)&pageSize=10&includeItemsFromAllDrives=true&supportsAllDrives=true`,
      {
        headers: {Authorization: `Bearer ${accessToken}`},
        signal: AbortSignal.timeout(10_000),
      },
    );
    if (!listResp.ok) {
      const errText = await listResp.text().catch(() => '');
      throw new Error(`Drive find folder failed (${listResp.status}): ${errText.slice(0, 200)}`);
    }
    const listJson = (await listResp.json()) as {files?: Array<{id: string; name: string}>};
    let found = listJson.files?.[0]?.id || null;
    if (!found) {
      const targetNorm = normalizeArabicCompareServer(cleanName);
      const children = await listChildFoldersServer(accessToken, parentId);
      const matched = children.find((c) => normalizeArabicCompareServer(c.name) === targetNorm);
      if (matched) found = matched.id;
    }
    if (found) {
      serverDriveFolderCache.set(cacheKey, found);
    }
    return found;
  }

  const TEACHER_APPROVAL_THRESHOLD_BYTES = 100 * 1024 * 1024;
  const TEACHER_DAILY_QUOTA_BYTES = 300 * 1024 * 1024;
  const TEACHER_TOTAL_QUOTA_BYTES = 600 * 1024 * 1024;
  const ADMIN_MAX_LIBRARY_BYTES = 500 * 1024 * 1024;
  const RESERVATION_TTL_MS = 30 * 60 * 1000;

  interface UploadReservation {
    bytes: number;
    createdAtMs: number;
  }
  const teacherUploadReservations = new Map<string, UploadReservation[]>();

  function getCairoDayStartMs(nowMs: number = Date.now()): number {
    // Format YYYY-MM-DD in Africa/Cairo and compute the UTC timestamp for that local midnight
    const fmt = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Africa/Cairo',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    });
    const parts = fmt.formatToParts(new Date(nowMs));
    const y = Number(parts.find((p) => p.type === 'year')?.value || '1970');
    const m = Number(parts.find((p) => p.type === 'month')?.value || '1');
    const d = Number(parts.find((p) => p.type === 'day')?.value || '1');
    // Offset Cairo vs UTC at current instant
    const utcAsLocal = new Date(
      new Date(nowMs).toLocaleString('en-US', {timeZone: 'Africa/Cairo'}),
    ).getTime();
    const utcNow = new Date(
      new Date(nowMs).toLocaleString('en-US', {timeZone: 'UTC'}),
    ).getTime();
    const offsetMs = utcAsLocal - utcNow;
    return Date.UTC(y, m - 1, d, 0, 0, 0, 0) - offsetMs;
  }

  function extractDriveFileIdFromUrlServer(url: string): string {
    try {
      const parsed = new URL(url);
      if (!parsed.hostname.includes('drive.google.com')) return '';
      const match = parsed.pathname.match(/\/file\/d\/([^/]+)/);
      if (match?.[1]) return match[1];
      return parsed.searchParams.get('id') || '';
    } catch {
      return '';
    }
  }

  type RestFieldVal = {
    stringValue?: string;
    integerValue?: string;
    doubleValue?: number;
    timestampValue?: string;
    booleanValue?: boolean;
  };

  interface RestQueryDoc {
    name?: string;
    fields?: Record<string, RestFieldVal>;
  }

  async function runFirestoreQueryRest(
    collectionId: string,
    fieldPath: string,
    value: string,
    idToken: string,
    limitCount = 500,
  ): Promise<RestQueryDoc[]> {
    const url = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(
      FIREBASE_PROJECT_ID,
    )}/databases/${encodeURIComponent(FIRESTORE_DB_ID)}/documents:runQuery`;
    const resp = await fetch(url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${idToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        structuredQuery: {
          from: [{collectionId}],
          where: {
            fieldFilter: {
              field: {fieldPath},
              op: 'EQUAL',
              value: {stringValue: value},
            },
          },
          limit: limitCount,
        },
      }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!resp.ok) return [];
    const rows = (await resp.json().catch(() => [])) as Array<{document?: RestQueryDoc}>;
    return rows.map((r) => r.document).filter((d): d is RestQueryDoc => Boolean(d && d.name));
  }

  function getDocBytesServer(fields?: Record<string, RestFieldVal>): number {
    if (!fields) return 0;
    const rawBytes = fields.fileSizeBytes?.integerValue !== undefined
      ? Number(fields.fileSizeBytes.integerValue)
      : Number(fields.fileSizeBytes?.doubleValue ?? 0);
    if (Number.isFinite(rawBytes) && rawBytes > 0) return Math.round(rawBytes);
    const mb = fields.fileSizeMb?.doubleValue !== undefined
      ? Number(fields.fileSizeMb.doubleValue)
      : Number(fields.fileSizeMb?.integerValue ?? 0);
    if (Number.isFinite(mb) && mb > 0) return Math.round(mb * 1024 * 1024);
    return 0;
  }

  function getDocCreatedMsServer(fields?: Record<string, RestFieldVal>): number {
    const ts = fields?.createdAt?.timestampValue;
    if (!ts) return 0;
    const parsed = Date.parse(ts);
    return Number.isFinite(parsed) ? parsed : 0;
  }

  function getActiveReservedBytes(uid: string): number {
    const now = Date.now();
    const list = (teacherUploadReservations.get(uid) || []).filter(
      (r) => now - r.createdAtMs < RESERVATION_TTL_MS,
    );
    teacherUploadReservations.set(uid, list);
    return list.reduce((sum, r) => sum + r.bytes, 0);
  }

  function addUploadReservation(uid: string, bytes: number): void {
    const now = Date.now();
    const list = (teacherUploadReservations.get(uid) || []).filter(
      (r) => now - r.createdAtMs < RESERVATION_TTL_MS,
    );
    list.push({bytes, createdAtMs: now});
    teacherUploadReservations.set(uid, list);
  }

  function releaseOneUploadReservation(uid: string, bytes: number): void {
    const list = teacherUploadReservations.get(uid);
    if (!list || list.length === 0) return;
    const idx = list.findIndex((r) => Math.abs(r.bytes - bytes) < 4096);
    if (idx >= 0) list.splice(idx, 1);
    else list.shift();
  }

  async function computeTeacherStorageUsage(
    uid: string,
    idToken: string,
  ): Promise<{totalBytesUsed: number; dailyBytesUsed: number}> {
    const dayStartMs = getCairoDayStartMs(Date.now());
    const [createdDocs, attributedDocs, pendingDocs] = await Promise.all([
      runFirestoreQueryRest('libraryItems', 'createdBy', uid, idToken, 500),
      runFirestoreQueryRest('libraryItems', 'teacherUid', uid, idToken, 500),
      runFirestoreQueryRest('pendingLibraryUploads', 'createdBy', uid, idToken, 200),
    ]);

    const seen = new Map<string, RestQueryDoc>();
    for (const d of [...createdDocs, ...attributedDocs, ...pendingDocs]) {
      if (d.name && !seen.has(d.name)) seen.set(d.name, d);
    }

    let totalBytesUsed = 0;
    let dailyBytesUsed = 0;
    for (const d of seen.values()) {
      const bytes = getDocBytesServer(d.fields);
      if (bytes <= 0) continue;
      totalBytesUsed += bytes;
      if (getDocCreatedMsServer(d.fields) >= dayStartMs) {
        dailyBytesUsed += bytes;
      }
    }

    const reserved = getActiveReservedBytes(uid);
    return {
      totalBytesUsed: totalBytesUsed + reserved,
      dailyBytesUsed: dailyBytesUsed + reserved,
    };
  }

  app.get('/api/content/drive/status', (_req, res) => {
    res.json({ok: true, configured: hasDriveServerCredentials()});
  });

  app.post('/api/content/drive/init-upload', sameOriginGuard, requireVerifiedUser, async (req: AuthedRequest, res) => {
    const uid = req.decodedToken!.uid;
    const idToken = req.rawIdToken!;
    if (!consumeRateLimit(`content_drive_init_${uid}`, 60, 15 * 60 * 1000)) {
      res.status(429).json({ok: false, error: 'تم إرسال طلبات رفع كثيرة، انتظر قليلًا ثم حاول مجددًا.'});
      return;
    }

    const staff = await getCallerStaffRole(req.decodedToken!, idToken);
    const isAdmin = Boolean(staff && staff.isActive && staff.role === 'admin');
    const isTeacher = Boolean(staff && staff.isActive && staff.role === 'teacher');
    if (!isAdmin && !isTeacher) {
      res.status(403).json({ok: false, error: 'الرفع متاح للمعلمين والإدارة فقط.'});
      return;
    }

    const creds = await getDriveServiceAccountToken();
    if (!creds) {
      res.status(503).json({
        ok: false,
        configured: false,
        error: 'خدمة رفع الملفات غير مفعّلة على الخادم حاليًا.',
      });
      return;
    }

    const body = (req.body || {}) as {
      kind?: unknown;
      subject?: unknown;
      gradeId?: unknown;
      category?: unknown;
      examType?: unknown;
      teacherFolderName?: unknown;
      teacherFolderId?: unknown;
      fileName?: unknown;
      mimeType?: unknown;
      fileSize?: unknown;
      batchTotalBytes?: unknown;
    };

    const kind = body.kind === 'exam' ? 'exam' : 'library';
    const subject = normalizeServerFolderName(String(body.subject || '')).slice(0, 80);
    const gradeId = Number(body.gradeId);
    const gradeFolder = DRIVE_GRADE_FOLDER_MAP_SERVER[gradeId];
    const rawFileName = String(body.fileName || '').replace(/[\\/]+/g, '_').trim().slice(0, 180);
    const mimeType = sanitizeDriveMimeType(body.mimeType);
    const fileSize = Number(body.fileSize);
    const rawBatchBytes = Number(body.batchTotalBytes);
    const batchTotalBytes =
      Number.isFinite(rawBatchBytes) && rawBatchBytes >= fileSize ? rawBatchBytes : fileSize;
    const maxBytes =
      kind === 'exam'
        ? 25 * 1024 * 1024
        : isAdmin
          ? ADMIN_MAX_LIBRARY_BYTES
          : TEACHER_DAILY_QUOTA_BYTES;

    if (!subject || !gradeFolder || !rawFileName) {
      res.status(400).json({ok: false, error: 'تأكد من اختيار المادة والصف الدراسي والملف بشكل صحيح.'});
      return;
    }
    if (!Number.isFinite(fileSize) || fileSize <= 0 || fileSize > maxBytes) {
      res.status(400).json({
        ok: false,
        error:
          kind === 'exam'
            ? 'حجم ملف الامتحان غير صالح.'
            : isAdmin
              ? 'حجم الملف يتجاوز الحد المسموح به (500 MB).'
              : 'حجم الملف يتجاوز الحد اليومي المسموح للمعلم (300 MB).',
      });
      return;
    }

    let requiresApproval = false;
    let quotaInfo:
      | {dailyUsedMb: number; dailyLimitMb: number; totalUsedMb: number; totalLimitMb: number}
      | undefined;

    // Strict scoping & storage quota enforcement for teachers on the server
    if (isTeacher && !isAdmin && staff) {
      if (staff.allowedSubjects && staff.allowedSubjects.length > 0) {
        const subNorm = normalizeArabicCompareServer(subject);
        const allowed = staff.allowedSubjects.some((s) => normalizeArabicCompareServer(s) === subNorm);
        if (!allowed) {
          res.status(403).json({ok: false, error: 'هذه المادة غير مخصصة لحسابك.'});
          return;
        }
      }
      if (staff.allowedGrades && staff.allowedGrades.length > 0 && !staff.allowedGrades.includes(gradeId)) {
        res.status(403).json({ok: false, error: 'هذا الصف الدراسي غير مخصص لحسابك.'});
        return;
      }

      if (kind === 'library') {
        const usage = await computeTeacherStorageUsage(uid, idToken);
        const dailyUsedMb = Math.round((usage.dailyBytesUsed / (1024 * 1024)) * 10) / 10;
        const totalUsedMb = Math.round((usage.totalBytesUsed / (1024 * 1024)) * 10) / 10;
        if (usage.totalBytesUsed + fileSize > TEACHER_TOTAL_QUOTA_BYTES) {
          const remainingMb = Math.max(0, Math.round(((TEACHER_TOTAL_QUOTA_BYTES - usage.totalBytesUsed) / (1024 * 1024)) * 10) / 10);
          res.status(400).json({
            ok: false,
            errorCode: 'TOTAL_QUOTA_EXCEEDED',
            error: `تجاوزت الحد الكلي المسموح لمساحة التخزين (600 MB). المستخدم: ${totalUsedMb} MB · المتبقي: ${remainingMb} MB. احذف ملفات قديمة لتحرير مساحة.`,
          });
          return;
        }
        if (usage.dailyBytesUsed + fileSize > TEACHER_DAILY_QUOTA_BYTES) {
          const remainingMb = Math.max(0, Math.round(((TEACHER_DAILY_QUOTA_BYTES - usage.dailyBytesUsed) / (1024 * 1024)) * 10) / 10);
          res.status(400).json({
            ok: false,
            errorCode: 'DAILY_QUOTA_EXCEEDED',
            error: `تجاوزت الحد اليومي المسموح للرفع (300 MB في اليوم). المرفوع اليوم: ${dailyUsedMb} MB · المتبقي اليوم: ${remainingMb} MB.`,
          });
          return;
        }
        requiresApproval =
          fileSize > TEACHER_APPROVAL_THRESHOLD_BYTES ||
          batchTotalBytes > TEACHER_APPROVAL_THRESHOLD_BYTES;
        quotaInfo = {
          dailyUsedMb,
          dailyLimitMb: 300,
          totalUsedMb,
          totalLimitMb: 600,
        };
      }
    }

    const segments: string[] = [subject];
    let teacherSegment = '';
    let teacherFolderIdOverride = '';

    if (isTeacher && !isAdmin && staff) {
      // Force teacher's OWN folder (never trust client-supplied teacher name/id)
      teacherSegment = normalizeServerFolderName(staff.driveFolderName || staff.displayName || '').slice(0, 120) || 'معلم';
      if (staff.driveFolderId && /^[a-zA-Z0-9_-]{10,128}$/.test(staff.driveFolderId)) {
        teacherFolderIdOverride = staff.driveFolderId;
      }
    } else if (isAdmin) {
      const requestedName = normalizeServerFolderName(String(body.teacherFolderName || '')).slice(0, 120);
      const requestedId = String(body.teacherFolderId || '').trim();
      if (requestedName) teacherSegment = requestedName;
      if (/^[a-zA-Z0-9_-]{10,128}$/.test(requestedId)) {
        teacherFolderIdOverride = requestedId;
      }
      if (!teacherSegment) {
        res.status(400).json({
          ok: false,
          error: 'يرجى اختيار المدرس أولًا لحفظ الملف داخل الهرمي: static data / المادة / اسم المدرس / الصف.',
        });
        return;
      }
    }

    if (teacherSegment) segments.push(teacherSegment);
    segments.push(gradeFolder);

    if (kind === 'exam') {
      const examType = String(body.examType || '');
      const examTypeFolder = DRIVE_EXAM_TYPE_FOLDER_MAP_SERVER[examType];
      if (!examTypeFolder) {
        res.status(400).json({ok: false, error: 'قسم الامتحان غير صالح.'});
        return;
      }
      segments.push(DRIVE_EXAMS_ROOT_FOLDER_SERVER, examTypeFolder);
    } else {
      const category = String(body.category || '');
      const categoryFolder = DRIVE_LIBRARY_FOLDER_MAP_SERVER[category];
      if (!categoryFolder) {
        res.status(400).json({ok: false, error: 'قسم المكتبة غير صالح.'});
        return;
      }
      segments.push(categoryFolder);
    }

    try {
      let currentParentId = DRIVE_ROOT_FOLDER_ID;
      let startIdx = 0;

      if (teacherSegment && teacherFolderIdOverride) {
        // Verify override folder exists, isn't trashed, and actually belongs under the requested subject folder
        try {
          const metaResp = await fetch(
            `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(
              teacherFolderIdOverride,
            )}?fields=id,trashed,mimeType,parents&supportsAllDrives=true`,
            {headers: {Authorization: `Bearer ${creds.token}`}, signal: AbortSignal.timeout(8_000)},
          );
          if (metaResp.ok) {
            const meta = (await metaResp.json()) as {
              id?: string;
              trashed?: boolean;
              mimeType?: string;
              parents?: string[];
            };
            if (meta.id && !meta.trashed && meta.mimeType === 'application/vnd.google-apps.folder') {
              const parentId = Array.isArray(meta.parents) ? meta.parents[0] : '';
              if (parentId) {
                const parentResp = await fetch(
                  `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(
                    parentId,
                  )}?fields=id,name,parents,trashed&supportsAllDrives=true`,
                  {headers: {Authorization: `Bearer ${creds.token}`}, signal: AbortSignal.timeout(8_000)},
                );
                if (parentResp.ok) {
                  const parentMeta = (await parentResp.json()) as {
                    name?: string;
                    parents?: string[];
                    trashed?: boolean;
                  };
                  const underRoot =
                    Array.isArray(parentMeta.parents) && parentMeta.parents.includes(DRIVE_ROOT_FOLDER_ID);
                  const matchesSubject =
                    !parentMeta.trashed &&
                    underRoot &&
                    normalizeArabicCompareServer(parentMeta.name || '') === normalizeArabicCompareServer(subject);
                  if (matchesSubject) {
                    currentParentId = meta.id;
                    startIdx = 2; // skip subject & teacher segments
                  }
                }
              }
            }
          }
        } catch {
          // Fall back to name resolution below
        }
      }

      for (let i = startIdx; i < segments.length; i++) {
        currentParentId = await findOrCreateDriveFolderServer(creds.token, currentParentId, segments[i]);
      }

      const reqOrigin = typeof req.headers.origin === 'string' ? req.headers.origin.trim() : '';
      const initHeaders: Record<string, string> = {
        Authorization: `Bearer ${creds.token}`,
        'Content-Type': 'application/json; charset=UTF-8',
        'X-Upload-Content-Type': mimeType,
        'X-Upload-Content-Length': String(Math.floor(fileSize)),
      };
      if (reqOrigin) initHeaders.Origin = reqOrigin;

      const initResp = await fetch(
        'https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&fields=id,name,mimeType,size&supportsAllDrives=true',
        {
          method: 'POST',
          headers: initHeaders,
          body: JSON.stringify({
            name: rawFileName,
            parents: [currentParentId],
            mimeType,
          }),
          signal: AbortSignal.timeout(15_000),
        },
      );

      if (!initResp.ok) {
        const errText = await initResp.text().catch(() => '');
        const reason = parseDriveApiErrorReason(errText);
        console.error('Content drive init failed:', initResp.status, reason, errText.slice(0, 300));
        const diag = formatDriveInitError(initResp.status, errText, isAdmin);
        res.status(502).json({ok: false, errorCode: diag.errorCode, error: diag.error});
        return;
      }

      const uploadUrl = initResp.headers.get('location') || '';
      if (!uploadUrl) {
        res.status(502).json({ok: false, error: 'لم يتم تجهيز رابط الرفع بنجاح.'});
        return;
      }

      if (isTeacher && !isAdmin && kind === 'library') {
        addUploadReservation(uid, Math.floor(fileSize));
      }

      res.json({
        ok: true,
        uploadUrl,
        ...(requiresApproval ? {requiresApproval: true} : {}),
        ...(quotaInfo ? {quota: quotaInfo} : {}),
        ...(isAdmin ? {drivePathLabel: `static data / ${segments.join(' / ')}`} : {}),
      });
    } catch (err) {
      console.error('Content drive init-upload error:', err instanceof Error ? err.message : err);
      res.status(502).json({
        ok: false,
        error: isAdmin
          ? 'تعذر الاتصال بخدمة Google Drive حاليًا.'
          : 'تعذر رفع الملف حاليًا، يرجى المحاولة مرة أخرى.',
      });
    }
  });

  app.post('/api/content/drive/finalize-upload', sameOriginGuard, requireVerifiedUser, async (req: AuthedRequest, res) => {
    const uid = req.decodedToken!.uid;
    const idToken = req.rawIdToken!;
    const staff = await getCallerStaffRole(req.decodedToken!, idToken);
    const isAdmin = Boolean(staff && staff.isActive && staff.role === 'admin');
    const isTeacher = Boolean(staff && staff.isActive && staff.role === 'teacher');
    if (!isAdmin && !isTeacher) {
      res.status(403).json({ok: false, error: 'غير مصرح بإتمام رفع الملف.'});
      return;
    }

    const body = (req.body || {}) as {fileId?: unknown; skipPublicShare?: unknown};
    const fileId = String(body.fileId || '').trim();
    const skipPublicShareReq = body.skipPublicShare === true;
    if (!/^[a-zA-Z0-9_-]{10,128}$/.test(fileId)) {
      res.status(400).json({ok: false, error: 'معرّف الملف غير صالح.'});
      return;
    }

    const creds = await getDriveServiceAccountToken();
    if (!creds) {
      res.status(503).json({ok: false, configured: false, error: 'خدمة رفع الملفات غير مفعّلة على الخادم.'});
      return;
    }

    try {
      let deferPublicShare = false;
      let actualSizeBytes = 0;

      if (isTeacher && !isAdmin) {
        // Verify real uploaded byte count so files >100 MB never receive public sharing before admin approval
        const metaResp = await fetch(
          `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(
            fileId,
          )}?fields=id,size&supportsAllDrives=true`,
          {headers: {Authorization: `Bearer ${creds.token}`}, signal: AbortSignal.timeout(10_000)},
        );
        if (metaResp.ok) {
          const meta = (await metaResp.json().catch(() => ({}))) as {size?: string};
          actualSizeBytes = Number(meta.size) || 0;
        }
        releaseOneUploadReservation(uid, actualSizeBytes);
        if (skipPublicShareReq || actualSizeBytes > TEACHER_APPROVAL_THRESHOLD_BYTES) {
          deferPublicShare = true;
        }
      }

      let shareWarning = '';
      if (!deferPublicShare) {
        const permResp = await fetch(
          `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}/permissions?supportsAllDrives=true`,
          {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${creds.token}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({role: 'reader', type: 'anyone'}),
            signal: AbortSignal.timeout(10_000),
          },
        );
        if (!permResp.ok && isAdmin) {
          shareWarning = 'تم الرفع لكن تعذر ضبط المشاركة العامة للملف تلقائيًا.';
        }
      }

      res.json({
        ok: true,
        fileId,
        ...(deferPublicShare ? {requiresApproval: true} : {}),
        ...(actualSizeBytes > 0 ? {fileSizeBytes: actualSizeBytes} : {}),
        viewUrl: `https://drive.google.com/file/d/${fileId}/view`,
        previewUrl: `https://drive.google.com/file/d/${fileId}/preview`,
        downloadUrl: `https://drive.google.com/uc?export=download&id=${fileId}`,
        ...(shareWarning ? {shareWarning} : {}),
      });
    } catch (err) {
      console.error('Content drive finalize-upload error:', err instanceof Error ? err.message : err);
      res.status(502).json({ok: false, error: 'تعذر إتمام صلاحية قراءة الملف.'});
    }
  });

  app.post('/api/content/drive/scan', sameOriginGuard, requireVerifiedUser, async (req: AuthedRequest, res) => {
    const idToken = req.rawIdToken!;
    if (!(await isCallerAdmin(req.decodedToken!, idToken))) {
      res.status(403).json({ok: false, error: 'المزامنة متاحة لمدير المنصة فقط.'});
      return;
    }

    const creds = await getDriveServiceAccountToken();
    if (!creds) {
      res.status(503).json({
        ok: false,
        configured: false,
        error: 'خدمة المزامنة السيرفرية غير مفعّلة على الخادم.',
      });
      return;
    }

    const body = (req.body || {}) as {kind?: unknown; includePdfExams?: unknown};
    const kind = body.kind === 'exams' ? 'exams' : 'library';
    const includePdfExams = body.includePdfExams !== false;

    const gradeFolderToId = new Map<string, number>(
      Object.entries(DRIVE_GRADE_FOLDER_MAP_SERVER).map(([gId, name]) => [
        normalizeGradeFolderKeyServer(name),
        Number(gId),
      ]),
    );
    const libsNorm = normalizeArabicCompareServer(DRIVE_LIBRARIES_ROOT_FOLDER);

    try {
      const rootChildren = await listChildFoldersServer(creds.token, DRIVE_ROOT_FOLDER_ID);
      const subjectFolders = rootChildren.filter((f) => {
        const norm = normalizeArabicCompareServer(f.name);
        return !gradeFolderToId.has(normalizeGradeFolderKeyServer(f.name)) && norm !== libsNorm;
      });

      const discovered: Array<Record<string, unknown>> = [];

      const scanLibraryGrade = async (
        subjectName: string,
        gradeFolderId: string,
        gradeId: number,
        teacherName?: string,
        teacherFolderId?: string,
      ) => {
        for (const [category, catFolderName] of Object.entries(DRIVE_LIBRARY_FOLDER_MAP_SERVER)) {
          const catFolderId = await findChildFolderServer(creds.token, gradeFolderId, catFolderName);
          if (!catFolderId) continue;
          const files = await listFilesInFolderServer(creds.token, catFolderId);
          for (const f of files) {
            const bytes = Number(f.size) || 0;
            discovered.push({
              id: f.id,
              name: f.name,
              mimeType: f.mimeType || 'application/octet-stream',
              sizeMb: bytes > 0 ? Math.max(0.01, Math.round((bytes / (1024 * 1024)) * 100) / 100) : 0,
              viewUrl: `https://drive.google.com/file/d/${f.id}/view`,
              subject: subjectName,
              ...(teacherName ? {teacherName} : {}),
              ...(teacherFolderId ? {teacherFolderId} : {}),
              gradeId,
              category,
            });
          }
        }
      };

      const scanExamGrade = async (
        subjectName: string,
        gradeFolderId: string,
        gradeId: number,
        teacherName?: string,
        teacherFolderId?: string,
      ) => {
        const examsRootId = await findChildFolderServer(creds.token, gradeFolderId, DRIVE_EXAMS_ROOT_FOLDER_SERVER);
        if (!examsRootId) return;
        for (const [examType, typeFolderName] of Object.entries(DRIVE_EXAM_TYPE_FOLDER_MAP_SERVER)) {
          const candidateNames = DRIVE_EXAM_TYPE_SCAN_ALIASES_SERVER[examType] || [typeFolderName];
          const folderIds: string[] = [];
          for (const candidate of candidateNames) {
            const foundId = await findChildFolderServer(creds.token, examsRootId, candidate);
            if (foundId && !folderIds.includes(foundId)) folderIds.push(foundId);
          }
          if (folderIds.length === 0) continue;
          for (const typeFolderId of folderIds) {
          const files = await listFilesInFolderServer(creds.token, typeFolderId);
          for (const f of files) {
            const lower = f.name.toLowerCase();
            const isDocx =
              lower.endsWith('.docx') ||
              f.mimeType === DOCX_MIME_SERVER ||
              f.mimeType === 'application/vnd.google-apps.document';
            const isPdf = lower.endsWith('.pdf') || f.mimeType === PDF_MIME_SERVER;
            if (!isDocx && !(includePdfExams && isPdf)) continue;
            const bytes = Number(f.size) || 0;
            discovered.push({
              id: f.id,
              name: f.name,
              mimeType: f.mimeType || (isPdf ? PDF_MIME_SERVER : DOCX_MIME_SERVER),
              sizeMb: bytes > 0 ? Math.max(0.01, Math.round((bytes / (1024 * 1024)) * 100) / 100) : 0,
              viewUrl: `https://drive.google.com/file/d/${f.id}/view`,
              subject: subjectName,
              ...(teacherName ? {teacherName} : {}),
              ...(teacherFolderId ? {teacherFolderId} : {}),
              gradeId,
              examType,
            });
          }
          }
        }
      };

      for (const subjectFolder of subjectFolders) {
        const subjectName = subjectFolder.name.trim();
        const subjectChildren = await listChildFoldersServer(creds.token, subjectFolder.id);
        for (const child of subjectChildren) {
          const directGradeId = gradeFolderToId.get(normalizeGradeFolderKeyServer(child.name));
          if (directGradeId !== undefined) {
            if (kind === 'exams') {
              await scanExamGrade(subjectName, child.id, directGradeId);
            } else {
              await scanLibraryGrade(subjectName, child.id, directGradeId);
            }
          } else {
            const teacherName = child.name.trim();
            const teacherFolderId = child.id;
            const teacherChildren = await listChildFoldersServer(creds.token, child.id);
            for (const tChild of teacherChildren) {
              const nestedGradeId = gradeFolderToId.get(normalizeGradeFolderKeyServer(tChild.name));
              if (nestedGradeId === undefined) continue;
              if (kind === 'exams') {
                await scanExamGrade(subjectName, tChild.id, nestedGradeId, teacherName, teacherFolderId);
              } else {
                await scanLibraryGrade(subjectName, tChild.id, nestedGradeId, teacherName, teacherFolderId);
              }
            }
          }
        }
      }

      res.json({ok: true, files: discovered});
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error('Content drive scan error:', msg);
      res.status(502).json({
        ok: false,
        error: msg.includes('(403)')
          ? 'تأكد من تفعيل Google Drive API ومنح حساب الخدمة صلاحية محرر على مجلد static data.'
          : 'تعذر فحص مجلدات Google Drive حاليًا.',
      });
    }
  });

  app.get('/api/content/drive/download/:fileId', requireVerifiedUser, async (req: AuthedRequest, res) => {
    const idToken = req.rawIdToken!;
    if (!(await isCallerAdmin(req.decodedToken!, idToken))) {
      res.status(403).json({ok: false, error: 'التحميل للمزامنة متاح لمدير المنصة فقط.'});
      return;
    }

    const fileId = String(req.params.fileId || '').trim();
    const exportDocx = req.query.exportDocx === '1';
    if (!/^[a-zA-Z0-9_-]{10,128}$/.test(fileId)) {
      res.status(400).json({ok: false, error: 'معرّف الملف غير صالح.'});
      return;
    }

    const creds = await getDriveServiceAccountToken();
    if (!creds) {
      res.status(503).json({ok: false, configured: false, error: 'خدمة Google Drive غير مفعّلة على الخادم.'});
      return;
    }

    try {
      const url = exportDocx
        ? `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(
            fileId,
          )}/export?mimeType=${encodeURIComponent(DOCX_MIME_SERVER)}`
        : `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(
            fileId,
          )}?alt=media&supportsAllDrives=true`;
      const driveResp = await fetch(url, {
        headers: {Authorization: `Bearer ${creds.token}`},
        signal: AbortSignal.timeout(45_000),
      });
      if (!driveResp.ok) {
        res.status(driveResp.status === 404 ? 404 : 502).json({
          ok: false,
          error: 'تعذر تحميل الملف من Google Drive.',
        });
        return;
      }
      const contentType = driveResp.headers.get('content-type') || (exportDocx ? DOCX_MIME_SERVER : 'application/octet-stream');
      res.setHeader('Content-Type', contentType);
      res.setHeader('Cache-Control', 'private, no-store');
      const buf = Buffer.from(await driveResp.arrayBuffer());
      res.send(buf);
    } catch (err) {
      console.error('Content drive download error:', err instanceof Error ? err.message : err);
      if (!res.headersSent) {
        res.status(502).json({ok: false, error: 'تعذر الاتصال بخدمة Google Drive.'});
      }
    }
  });

  app.post('/api/content/drive/trash', sameOriginGuard, requireVerifiedUser, async (req: AuthedRequest, res) => {
    const idToken = req.rawIdToken!;
    if (!(await isCallerAdmin(req.decodedToken!, idToken))) {
      res.status(403).json({ok: false, error: 'حذف ملفات Drive متاح لمدير المنصة فقط.'});
      return;
    }

    const fileId = String((req.body as {fileId?: unknown})?.fileId || '').trim();
    if (!/^[a-zA-Z0-9_-]{10,128}$/.test(fileId)) {
      res.status(400).json({ok: false, error: 'معرّف الملف غير صالح.'});
      return;
    }

    const creds = await getDriveServiceAccountToken();
    if (!creds) {
      res.status(503).json({ok: false, configured: false, error: 'خدمة Google Drive غير مفعّلة على الخادم.'});
      return;
    }

    try {
      const trashResp = await fetch(
        `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?supportsAllDrives=true`,
        {
          method: 'PATCH',
          headers: {
            Authorization: `Bearer ${creds.token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({trashed: true}),
          signal: AbortSignal.timeout(12_000),
        },
      );
      if (!trashResp.ok && trashResp.status !== 404) {
        res.status(502).json({ok: false, error: 'تعذر نقل الملف إلى سلة مهملات Google Drive.'});
        return;
      }
      res.json({ok: true, trashed: true});
    } catch (err) {
      console.error('Content drive trash error:', err instanceof Error ? err.message : err);
      res.status(502).json({ok: false, error: 'تعذر الاتصال بخدمة Google Drive للحذف.'});
    }
  });

  // Ownership-verified permanent Drive delete (with trash fallback) for both Admins and Teachers
  app.post('/api/content/drive/delete', sameOriginGuard, requireVerifiedUser, async (req: AuthedRequest, res) => {
    const uid = req.decodedToken!.uid;
    const idToken = req.rawIdToken!;
    const staff = await getCallerStaffRole(req.decodedToken!, idToken);
    const isAdmin = Boolean(staff && staff.isActive && staff.role === 'admin');
    const isTeacher = Boolean(staff && staff.isActive && staff.role === 'teacher');
    if (!isAdmin && !isTeacher) {
      res.status(403).json({ok: false, error: 'غير مصرح بحذف هذا الملف.'});
      return;
    }

    const body = (req.body || {}) as {
      fileId?: unknown;
      docCollection?: unknown;
      docId?: unknown;
    };
    const fileId = String(body.fileId || '').trim();
    if (!/^[a-zA-Z0-9_-]{10,128}$/.test(fileId)) {
      res.status(400).json({ok: false, error: 'معرّف الملف غير صالح.'});
      return;
    }

    const docCollection =
      body.docCollection === 'pendingLibraryUploads'
        ? 'pendingLibraryUploads'
        : body.docCollection === 'libraryItems'
          ? 'libraryItems'
          : body.docCollection === 'exams'
            ? 'exams'
            : '';
    const docId = String(body.docId || '').trim();

    let examSourceFileUrl = '';
    if (!isAdmin) {
      if (!docCollection || !/^[a-zA-Z0-9_-]{1,128}$/.test(docId)) {
        res.status(400).json({ok: false, error: 'بيانات التحقق من ملكية الملف مطلوبة.'});
        return;
      }
      const docFields = await readFirestoreDocRest(
        `${docCollection}/${encodeURIComponent(docId)}`,
        idToken,
      );
      if (!docFields) {
        res.status(404).json({ok: false, error: 'الملف غير موجود في النظام.'});
        return;
      }
      const ownerUid = docFields.createdBy?.stringValue || '';
      const attributedTeacherUid = docFields.teacherUid?.stringValue || '';
      if (ownerUid !== uid && attributedTeacherUid !== uid) {
        res.status(403).json({ok: false, error: 'يمكنك حذف الملفات الخاصة بك أو المنسوبة إليك فقط.'});
        return;
      }
      examSourceFileUrl = docCollection === 'exams' ? docFields.sourceFileUrl?.stringValue || '' : '';
      const storedDriveId = docFields.driveFileId?.stringValue || '';
      const urlDriveId = extractDriveFileIdFromUrlServer(
        docCollection === 'exams' ? examSourceFileUrl : docFields.fileUrl?.stringValue || '',
      );
      if (storedDriveId !== fileId && urlDriveId !== fileId) {
        res.status(403).json({ok: false, error: 'معرّف الملف لا يطابق السجل المحدد.'});
        return;
      }
    }

    // If this Drive file is still referenced by another Firestore doc (e.g., copied to multiple grades or shared exams), keep it on Drive
    if (docCollection && docId) {
      const targetName = `projects/${FIREBASE_PROJECT_ID}/databases/${FIRESTORE_DB_ID}/documents/${docCollection}/${docId}`;
      if (docCollection === 'exams') {
        try {
          if (isAdmin && !examSourceFileUrl && /^[a-zA-Z0-9_-]{1,128}$/.test(docId)) {
            const adminExamFields = await readFirestoreDocRest(
              `exams/${encodeURIComponent(docId)}`,
              idToken,
            );
            examSourceFileUrl = adminExamFields?.sourceFileUrl?.stringValue || '';
          }
          if (examSourceFileUrl) {
            const examRefs = await (isAdmin
              ? runFirestoreQueryRest('exams', 'sourceFileUrl', examSourceFileUrl, idToken, 10)
              : fetch(
                  `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(
                    FIREBASE_PROJECT_ID,
                  )}/databases/${encodeURIComponent(FIRESTORE_DB_ID)}/documents:runQuery`,
                  {
                    method: 'POST',
                    headers: {
                      Authorization: `Bearer ${idToken}`,
                      'Content-Type': 'application/json',
                    },
                    body: JSON.stringify({
                      structuredQuery: {
                        from: [{collectionId: 'exams'}],
                        where: {
                          compositeFilter: {
                            op: 'AND',
                            filters: [
                              {
                                fieldFilter: {
                                  field: {fieldPath: 'sourceFileUrl'},
                                  op: 'EQUAL',
                                  value: {stringValue: examSourceFileUrl},
                                },
                              },
                              {
                                fieldFilter: {
                                  field: {fieldPath: 'isPublished'},
                                  op: 'EQUAL',
                                  value: {booleanValue: true},
                                },
                              },
                            ],
                          },
                        },
                        limit: 10,
                      },
                    }),
                  },
                )
                  .then((r) => (r.ok ? (r.json() as Promise<Array<{document?: {name?: string}}>>) : []))
                  .then((rows) => rows.map((row) => row.document).filter((d): d is {name?: string} => Boolean(d))));
            const otherExamRef = examRefs.find((d) => d.name && d.name !== targetName);
            if (otherExamRef) {
              res.json({ok: true, deleted: false, mode: 'still_referenced'});
              return;
            }
          }
        } catch {
          // Best-effort shared exam check
        }
      } else {
        const [libRefs, pendRefs] = await Promise.all([
          runFirestoreQueryRest('libraryItems', 'driveFileId', fileId, idToken, 10),
          runFirestoreQueryRest('pendingLibraryUploads', 'driveFileId', fileId, idToken, 10),
        ]);
        const otherRef = [...libRefs, ...pendRefs].find((d) => d.name && d.name !== targetName);
        if (otherRef) {
          res.json({ok: true, deleted: false, mode: 'still_referenced'});
          return;
        }
      }
    }

    const creds = await getDriveServiceAccountToken();
    if (!creds) {
      res.status(503).json({ok: false, configured: false, error: 'خدمة Google Drive غير مفعّلة على الخادم.'});
      return;
    }

    try {
      const delResp = await fetch(
        `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?supportsAllDrives=true`,
        {
          method: 'DELETE',
          headers: {Authorization: `Bearer ${creds.token}`},
          signal: AbortSignal.timeout(12_000),
        },
      );
      if (delResp.ok || delResp.status === 404) {
        res.json({ok: true, deleted: true, mode: 'deleted'});
        return;
      }
      // Fallback to trash if credentials only have Editor access (not Owner)
      const trashResp = await fetch(
        `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?supportsAllDrives=true`,
        {
          method: 'PATCH',
          headers: {
            Authorization: `Bearer ${creds.token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({trashed: true}),
          signal: AbortSignal.timeout(12_000),
        },
      );
      if (trashResp.ok || trashResp.status === 404) {
        res.json({ok: true, deleted: true, mode: 'trashed'});
        return;
      }
      const errText = await trashResp.text().catch(() => '');
      console.error('Content drive delete/trash failed:', delResp.status, trashResp.status, errText.slice(0, 200));
      res.status(502).json({ok: false, error: 'تعذر حذف الملف من مساحة التخزين السحابي.'});
    } catch (err) {
      console.error('Content drive delete error:', err instanceof Error ? err.message : err);
      res.status(502).json({ok: false, error: 'تعذر الاتصال بمساحة التخزين السحابي للحذف.'});
    }
  });

  // Decode Firestore REST field values into plain JSON objects
  function decodeFirestoreValue(val: unknown): unknown {
    if (!val || typeof val !== 'object') return null;
    const v = val as Record<string, unknown>;
    if ('stringValue' in v) return v.stringValue;
    if ('booleanValue' in v) return v.booleanValue;
    if ('integerValue' in v) return Number(v.integerValue);
    if ('doubleValue' in v) return Number(v.doubleValue);
    if ('nullValue' in v) return null;
    if ('timestampValue' in v) {
      const ms = Date.parse(String(v.timestampValue));
      return Number.isFinite(ms) ? {seconds: Math.floor(ms / 1000)} : null;
    }
    if ('arrayValue' in v) {
      const arr = (v.arrayValue as {values?: unknown[]} | undefined)?.values;
      return Array.isArray(arr) ? arr.map(decodeFirestoreValue) : [];
    }
    if ('mapValue' in v) {
      const fields = (v.mapValue as {fields?: Record<string, unknown>} | undefined)?.fields;
      const out: Record<string, unknown> = {};
      if (fields && typeof fields === 'object') {
        for (const [k, fv] of Object.entries(fields)) {
          out[k] = decodeFirestoreValue(fv);
        }
      }
      return out;
    }
    return null;
  }

  function decodeFirestoreDoc(docObj: {name?: string; fields?: Record<string, unknown>}): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    if (docObj.name) {
      const segs = docObj.name.split('/');
      out.id = segs[segs.length - 1] || '';
    }
    if (docObj.fields) {
      for (const [k, v] of Object.entries(docObj.fields)) {
        out[k] = decodeFirestoreValue(v);
      }
    }
    return out;
  }

  let publicSnapshotCache: {
    fetchedAtMs: number;
    data: {
      ok: boolean;
      stale: boolean;
      fetchedAtMs: number;
      quotaExhausted: boolean;
      settings: Record<string, unknown> | null;
      subjects: Array<Record<string, unknown>>;
      publicStaff: Array<Record<string, unknown>>;
    };
  } | null = null;
  const PUBLIC_SNAPSHOT_TTL_MS = 45_000;

  // CDN-cached public snapshot: 1,000 concurrent visitors share ~1 Firestore read per 30-45s
  app.get('/api/public-snapshot', async (_req: Request, res: Response) => {
    const now = Date.now();
    res.setHeader('Cache-Control', 'public, s-maxage=30, stale-while-revalidate=60');
    if (publicSnapshotCache && now - publicSnapshotCache.fetchedAtMs < PUBLIC_SNAPSHOT_TTL_MS) {
      res.json({...publicSnapshotCache.data, stale: false});
      return;
    }
    const base = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(FIREBASE_PROJECT_ID)}/databases/${encodeURIComponent(FIRESTORE_DB_ID)}/documents`;
    const runPublicListQuery = (collectionId: string, limitCount: number) =>
      fetch(`${base}:runQuery`, {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({
          structuredQuery: {
            from: [{collectionId}],
            limit: limitCount,
          },
        }),
        signal: AbortSignal.timeout(8_000),
      });
    try {
      const [settingsRes, subjectsRes, staffRes] = await Promise.all([
        fetch(`${base}/settings/platform`, {signal: AbortSignal.timeout(8_000)}),
        runPublicListQuery('subjects', 60),
        runPublicListQuery('publicStaff', 60),
      ]);

      const hitQuota =
        settingsRes.status === 429 || subjectsRes.status === 429 || staffRes.status === 429;
      if (hitQuota) {
        if (publicSnapshotCache) {
          res.json({...publicSnapshotCache.data, stale: true, quotaExhausted: true});
          return;
        }
        res.json({
          ok: false,
          stale: true,
          fetchedAtMs: now,
          quotaExhausted: true,
          settings: null,
          subjects: [],
          publicStaff: [],
        });
        return;
      }

      const settingsJson = settingsRes.ok
        ? ((await settingsRes.json()) as {name?: string; fields?: Record<string, unknown>})
        : null;
      const subjectsRows = subjectsRes.ok
        ? ((await subjectsRes.json()) as Array<{document?: {name?: string; fields?: Record<string, unknown>}}>)
        : null;
      const staffRows = staffRes.ok
        ? ((await staffRes.json()) as Array<{document?: {name?: string; fields?: Record<string, unknown>}}>)
        : null;

      const subjects = Array.isArray(subjectsRows)
        ? subjectsRows
            .map((row) => row.document)
            .filter((d): d is {name?: string; fields?: Record<string, unknown>} => Boolean(d?.fields))
            .map(decodeFirestoreDoc)
        : [];
      const publicStaff = Array.isArray(staffRows)
        ? staffRows
            .map((row) => row.document)
            .filter((d): d is {name?: string; fields?: Record<string, unknown>} => Boolean(d?.fields))
            .map((d) => {
              const decoded = decodeFirestoreDoc(d);
              return {...decoded, uid: decoded.id};
            })
        : [];

      const payload = {
        ok: true,
        stale: false,
        fetchedAtMs: now,
        quotaExhausted: false,
        settings: settingsJson?.fields ? decodeFirestoreDoc(settingsJson) : null,
        subjects,
        publicStaff,
      };
      publicSnapshotCache = {fetchedAtMs: now, data: payload};
      res.json(payload);
    } catch (err) {
      console.warn('public-snapshot fetch failed:', err instanceof Error ? err.message : err);
      if (publicSnapshotCache) {
        res.json({...publicSnapshotCache.data, stale: true});
        return;
      }
      res.status(503).json({
        ok: false,
        stale: true,
        fetchedAtMs: now,
        quotaExhausted: false,
        settings: null,
        subjects: [],
        publicStaff: [],
      });
    }
  });

  // Lightweight live quota health check for Admin Firestore Usage Monitor (1 single REST read)
  app.get('/api/quota-health', async (_req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    const url = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(FIREBASE_PROJECT_ID)}/databases/${encodeURIComponent(FIRESTORE_DB_ID)}/documents:runQuery`;
    const startedAt = Date.now();
    try {
      const resp = await fetch(url, {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({
          structuredQuery: {
            from: [{collectionId: 'subjects'}],
            limit: 1,
          },
        }),
        signal: AbortSignal.timeout(8_000),
      });
      const latencyMs = Date.now() - startedAt;
      if (resp.ok) {
        res.json({
          ok: true,
          status: 'healthy',
          httpStatus: resp.status,
          latencyMs,
          projectId: FIREBASE_PROJECT_ID,
          databaseId: FIRESTORE_DB_ID,
          checkedAtMs: Date.now(),
        });
        return;
      }
      const errText = await resp.text().catch(() => '');
      let message = `HTTP ${resp.status}`;
      try {
        const parsed = JSON.parse(errText) as
          | {error?: {message?: string}}
          | Array<{error?: {message?: string}}>;
        const errMsg = Array.isArray(parsed)
          ? parsed[0]?.error?.message
          : parsed?.error?.message;
        if (errMsg) message = errMsg.slice(0, 260);
      } catch {
        if (errText) message = errText.slice(0, 200);
      }
      res.json({
        ok: false,
        status: resp.status === 429 ? 'quota_exceeded' : 'error',
        httpStatus: resp.status,
        latencyMs,
        message,
        projectId: FIREBASE_PROJECT_ID,
        databaseId: FIRESTORE_DB_ID,
        checkedAtMs: Date.now(),
      });
    } catch (err) {
      res.json({
        ok: false,
        status: 'unreachable',
        httpStatus: 0,
        latencyMs: Date.now() - startedAt,
        message: err instanceof Error ? err.message : 'Network error',
        projectId: FIREBASE_PROJECT_ID,
        databaseId: FIRESTORE_DB_ID,
        checkedAtMs: Date.now(),
      });
    }
  });

  // Admin-only official Firestore usage metrics from Google Cloud Monitoring (Pacific Time)
  let cachedMonitoringToken: {token: string; expiresAt: number} | null = null;
  const monitoringDayCache = new Map<string, {fetchedAtMs: number; payload: Record<string, unknown>}>();
  const MONITORING_CACHE_TTL_MS = 60_000;

  async function getMonitoringAccessToken(): Promise<string | null> {
    const raw = (
      process.env.GOOGLE_MONITORING_SERVICE_ACCOUNT_JSON ||
      process.env.FIREBASE_SERVICE_ACCOUNT_JSON ||
      ''
    ).trim();
    if (!raw) return null;
    if (cachedMonitoringToken && Date.now() < cachedMonitoringToken.expiresAt - 60_000) {
      return cachedMonitoringToken.token;
    }
    try {
      const sa = JSON.parse(raw) as {client_email?: string; private_key?: string; token_uri?: string};
      if (!sa.client_email || !sa.private_key) return null;
      const nowSec = Math.floor(Date.now() / 1000);
      const header = Buffer.from(JSON.stringify({alg: 'RS256', typ: 'JWT'})).toString('base64url');
      const claim = Buffer.from(
        JSON.stringify({
          iss: sa.client_email,
          scope: 'https://www.googleapis.com/auth/monitoring.read',
          aud: sa.token_uri || 'https://oauth2.googleapis.com/token',
          exp: nowSec + 3600,
          iat: nowSec,
        }),
      ).toString('base64url');
      const signingInput = `${header}.${claim}`;
      const privateKey = sa.private_key.replace(/\\n/g, '\n');
      const sig = crypto.createSign('RSA-SHA256').update(signingInput).sign(privateKey, 'base64url');
      const tokenRes = await fetch(sa.token_uri || 'https://oauth2.googleapis.com/token', {
        method: 'POST',
        headers: {'Content-Type': 'application/x-www-form-urlencoded'},
        body: new URLSearchParams({
          grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
          assertion: `${signingInput}.${sig}`,
        }),
        signal: AbortSignal.timeout(8_000),
      });
      if (!tokenRes.ok) return null;
      const tokenJson = (await tokenRes.json()) as {access_token?: string; expires_in?: number};
      if (!tokenJson.access_token) return null;
      cachedMonitoringToken = {
        token: tokenJson.access_token,
        expiresAt: Date.now() + Math.max(300, Number(tokenJson.expires_in || 3600)) * 1000,
      };
      return tokenJson.access_token;
    } catch {
      return null;
    }
  }

  function getPacificDateKeyServer(date: Date = new Date()): string {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: 'America/Los_Angeles',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(date);
    const map: Record<string, string> = {};
    for (const p of parts) map[p.type] = p.value;
    return `${map.year}-${map.month}-${map.day}`;
  }

  function getPacificHourServer(isoTime: string): number {
    const d = new Date(isoTime);
    if (Number.isNaN(d.getTime())) return 0;
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: 'America/Los_Angeles',
      hour: '2-digit',
      hourCycle: 'h23',
    }).formatToParts(d);
    const h = Number(parts.find((p) => p.type === 'hour')?.value ?? '0');
    return Math.min(23, Math.max(0, h % 24));
  }

  function getPacificDayUtcRange(dayKey: string): {startIso: string; endIso: string} {
    const [y, m, d] = dayKey.split('-').map(Number);
    let guessMs = Date.UTC(y, m - 1, d, 8, 0, 0);
    const fmt = new Intl.DateTimeFormat('en-US', {
      timeZone: 'America/Los_Angeles',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    });
    for (let i = 0; i < 2; i++) {
      const parts = fmt.formatToParts(new Date(guessMs));
      const map: Record<string, string> = {};
      for (const p of parts) map[p.type] = p.value;
      const asUtcMs = Date.UTC(
        Number(map.year),
        Number(map.month) - 1,
        Number(map.day),
        Number(map.hour) % 24,
        Number(map.minute),
        Number(map.second),
      );
      guessMs += Date.UTC(y, m - 1, d, 0, 0, 0) - asUtcMs;
    }
    const startMs = guessMs;
    const endMs = Math.max(startMs + 60_000, Math.min(startMs + 24 * 3600 * 1000, Date.now()));
    return {startIso: new Date(startMs).toISOString(), endIso: new Date(endMs).toISOString()};
  }

  app.get('/api/firestore-usage', requireVerifiedUser, requireFullAdmin, async (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    const rawDay = typeof req.query.day === 'string' ? req.query.day.trim() : '';
    const dayKey = /^\d{4}-\d{2}-\d{2}$/.test(rawDay) ? rawDay : getPacificDateKeyServer();
    const force = req.query.force === '1';

    const cached = monitoringDayCache.get(dayKey);
    if (!force && cached && Date.now() - cached.fetchedAtMs < MONITORING_CACHE_TTL_MS) {
      res.json(cached.payload);
      return;
    }

    const token = await getMonitoringAccessToken();
    if (!token) {
      res.json({
        ok: false,
        configured: false,
        reason: 'no_monitoring_credentials',
        dayKey,
        projectId: FIREBASE_PROJECT_ID,
        databaseId: FIRESTORE_DB_ID,
        fetchedAtMs: Date.now(),
      });
      return;
    }

    const {startIso, endIso} = getPacificDayUtcRange(dayKey);

    async function fetchMetricHourly(metricTypes: string[]): Promise<{
      ok: boolean;
      httpStatus: number;
      errorMessage?: string;
      hourly: number[];
      total: number;
    }> {
      let lastStatus = 200;
      let lastError: string | undefined;
      for (const metricType of metricTypes) {
        const filters = [
          `metric.type="${metricType}" AND resource.labels.database_id="${FIRESTORE_DB_ID}"`,
          `metric.type="${metricType}"`,
        ];
        for (const filter of filters) {
          const params = new URLSearchParams({
            filter,
            'interval.startTime': startIso,
            'interval.endTime': endIso,
            'aggregation.alignmentPeriod': '3600s',
            'aggregation.perSeriesAligner': 'ALIGN_SUM',
            'aggregation.crossSeriesReducer': 'REDUCE_SUM',
          });
          const resp = await fetch(
            `https://monitoring.googleapis.com/v3/projects/${encodeURIComponent(FIREBASE_PROJECT_ID)}/timeSeries?${params.toString()}`,
            {
              headers: {Authorization: `Bearer ${token}`},
              signal: AbortSignal.timeout(10_000),
            },
          );
          lastStatus = resp.status;
          if (!resp.ok) {
            const txt = await resp.text().catch(() => '');
            try {
              const parsed = JSON.parse(txt) as {error?: {message?: string}};
              lastError = parsed?.error?.message?.slice(0, 220) || `HTTP ${resp.status}`;
            } catch {
              lastError = `HTTP ${resp.status}`;
            }
            if (resp.status === 401 || resp.status === 403) {
              return {ok: false, httpStatus: resp.status, errorMessage: lastError, hourly: new Array(24).fill(0), total: 0};
            }
            continue;
          }
          const json = (await resp.json()) as {
            timeSeries?: Array<{
              points?: Array<{
                interval?: {startTime?: string; endTime?: string};
                value?: {int64Value?: string; doubleValue?: number};
              }>;
            }>;
          };
          const series = json.timeSeries || [];
          if (series.length === 0) continue;
          const hourly = new Array<number>(24).fill(0);
          let total = 0;
          for (const s of series) {
            for (const pt of s.points || []) {
              const rawVal = pt.value?.int64Value ?? pt.value?.doubleValue ?? 0;
              const val = Math.max(0, Math.round(Number(rawVal) || 0));
              const timeRef = pt.interval?.startTime || pt.interval?.endTime || '';
              if (timeRef) {
                const hour = getPacificHourServer(timeRef);
                hourly[hour] += val;
              }
              total += val;
            }
          }
          return {ok: true, httpStatus: 200, hourly, total};
        }
      }
      return {
        ok: lastStatus === 200,
        httpStatus: lastStatus,
        errorMessage: lastError,
        hourly: new Array(24).fill(0),
        total: 0,
      };
    }

    try {
      const [reads, writes, deletes] = await Promise.all([
        fetchMetricHourly([
          'firestore.googleapis.com/document/read_ops_count',
          'firestore.googleapis.com/document/read_count',
        ]),
        fetchMetricHourly([
          'firestore.googleapis.com/document/write_ops_count',
          'firestore.googleapis.com/document/write_count',
        ]),
        fetchMetricHourly([
          'firestore.googleapis.com/document/delete_ops_count',
          'firestore.googleapis.com/document/delete_count',
        ]),
      ]);

      if (!reads.ok && (reads.httpStatus === 401 || reads.httpStatus === 403)) {
        res.json({
          ok: false,
          configured: true,
          reason: 'permission_denied',
          httpStatus: reads.httpStatus,
          message: reads.errorMessage || 'Missing monitoring.read permission',
          dayKey,
          projectId: FIREBASE_PROJECT_ID,
          databaseId: FIRESTORE_DB_ID,
          fetchedAtMs: Date.now(),
        });
        return;
      }

      const hours = Array.from({length: 24}, (_, h) => ({
        hour: h,
        reads: reads.hourly[h] || 0,
        writes: writes.hourly[h] || 0,
        deletes: deletes.hourly[h] || 0,
      }));

      const payload = {
        ok: true,
        configured: true,
        source: 'cloud_monitoring',
        dayKey,
        projectId: FIREBASE_PROJECT_ID,
        databaseId: FIRESTORE_DB_ID,
        totals: {
          reads: reads.total,
          writes: writes.total,
          deletes: deletes.total,
        },
        hours,
        fetchedAtMs: Date.now(),
      };
      monitoringDayCache.set(dayKey, {fetchedAtMs: Date.now(), payload});
      res.json(payload);
    } catch (err) {
      res.json({
        ok: false,
        configured: true,
        reason: 'network_error',
        message: err instanceof Error ? err.message : 'Monitoring request failed',
        dayKey,
        projectId: FIREBASE_PROJECT_ID,
        databaseId: FIRESTORE_DB_ID,
        fetchedAtMs: Date.now(),
      });
    }
  });

  // Safe JSON error handler for API routes
  app.use('/api', (err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    console.error('API error:', err instanceof Error ? err.message : 'unknown');
    if (!res.headersSent) {
      res.status(500).json({ok: false, error: 'حدث خطأ غير متوقع في الخادم.'});
    }
  });

  return app;
}

const app = createApiApp();

export default app;
