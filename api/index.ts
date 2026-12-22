import express, {type NextFunction, type Request, type Response} from 'express';
import crypto from 'crypto';
import {sendNotification, setVapidDetails} from 'web-push';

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
  };
}

const DEFAULT_AI_BASE_URL = 'https://api.groq.com/openai/v1';
const DEFAULT_AI_MODEL = 'openai/gpt-oss-120b';

interface AiConfig {
  apiKey: string;
  baseUrl: string;
  model: string;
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
  const apiKey = (process.env.AI_API_KEY || '').trim();
  if (!apiKey) return null;
  const baseUrl = resolveAiBaseUrl();
  if (!baseUrl) {
    console.error('Invalid AI_BASE_URL; only https:// (or localhost http://) is allowed.');
    return null;
  }
  return {apiKey, baseUrl, model: getActiveAiModel()};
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

async function callAiChat(params: {
  config: AiConfig;
  systemInstruction?: string;
  userInput: string;
  jsonMode?: boolean;
  maxTokens?: number;
  timeoutMs?: number;
}): Promise<string> {
  const {config, systemInstruction, userInput, jsonMode = false, maxTokens = 2048, timeoutMs = 30_000} = params;
  const messages: Array<{role: 'system' | 'user'; content: string}> = [];
  if (systemInstruction) {
    messages.push({role: 'system', content: systemInstruction});
  }
  messages.push({role: 'user', content: userInput});

  const makeRequest = async (useJsonFormat: boolean): Promise<string> => {
    const body: Record<string, unknown> = {
      model: config.model,
      messages,
      temperature: 0.1,
      max_tokens: maxTokens,
    };
    if (useJsonFormat) {
      body.response_format = {type: 'json_object'};
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const resp = await fetch(`${config.baseUrl}/chat/completions`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${config.apiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(body),
        signal: controller.signal,
      });

      if (!resp.ok) {
        let errDetail = '';
        try {
          const errJson = (await resp.json()) as {error?: {message?: string}};
          errDetail = errJson?.error?.message || '';
        } catch {
          errDetail = '';
        }
        throw new Error(`AI provider returned HTTP ${resp.status}${errDetail ? `: ${errDetail.slice(0, 180)}` : ''}`);
      }

      const data = (await resp.json()) as {
        choices?: Array<{
          message?: {
            content?: string | Array<{type?: string; text?: string}> | null;
          };
        }>;
      };

      const content = data.choices?.[0]?.message?.content;
      if (typeof content === 'string') {
        return stripReasoningTags(content);
      }
      if (Array.isArray(content)) {
        return stripReasoningTags(
          content
            .map((part) => (typeof part?.text === 'string' ? part.text : ''))
            .join(''),
        );
      }
      return '';
    } finally {
      clearTimeout(timer);
    }
  };

  try {
    return await makeRequest(jsonMode);
  } catch (err) {
    // Some OpenAI-compatible models reject response_format json_object — retry once without it
    if (jsonMode && err instanceof Error && err.message.includes('HTTP 400')) {
      return await makeRequest(false);
    }
    throw err;
  }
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
let dailyAiDate = new Date().toISOString().slice(0, 10);

function getTodayAiCount(): number {
  const today = new Date().toISOString().slice(0, 10);
  if (today !== dailyAiDate) {
    dailyAiDate = today;
    dailyAiCount = 0;
  }
  return dailyAiCount;
}

function incrementTodayAiCount(): void {
  getTodayAiCount();
  dailyAiCount += 1;
}

interface CachedPlatformSettings {
  aiGradingEnabled: boolean;
  aiDailyLimit: number;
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
      };
    };
    const aiGradingEnabled = json.fields?.aiGradingEnabled?.booleanValue ?? true;
    const rawLimit = json.fields?.aiDailyLimit?.integerValue ?? json.fields?.aiDailyLimit?.doubleValue;
    const parsedLimit = rawLimit !== undefined ? Number(rawLimit) : 250;
    settingsCache = {
      aiGradingEnabled,
      aiDailyLimit: Number.isFinite(parsedLimit) && parsedLimit >= 0 ? Math.round(parsedLimit) : 250,
      fetchedAt: Date.now(),
    };
    return settingsCache;
  } catch {
    return fallback;
  }
}

async function isCallerAdmin(decoded: DecodedIdToken, idToken: string): Promise<boolean> {
  if (decoded.email_verified && decoded.email === BOOTSTRAP_ADMIN_EMAIL) {
    return true;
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
    if (!resp.ok) return false;
    const json = (await resp.json()) as {
      fields?: {role?: {stringValue?: string}};
    };
    return json.fields?.role?.stringValue === 'admin';
  } catch {
    return false;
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
    res.json({
      status: 'ok',
      service: 'study-platform',
      aiConfigured: Boolean(getAiConfig()),
      aiModel: getActiveAiModel(),
      pushConfigured: Boolean(getVapidConfig()),
    });
  });

  // Public Web Push configuration (returns ONLY the public VAPID key)
  app.get('/api/push/config', (_req, res) => {
    const vapid = getVapidConfig();
    res.json({
      configured: Boolean(vapid),
      publicKey: vapid ? vapid.publicKey : '',
    });
  });

  // Send Web Push notifications to students (Admin only)
  app.post('/api/push/send', sameOriginGuard, requireVerifiedUser, requireFullAdmin, async (req: AuthedRequest, res) => {
    const uid = req.decodedToken!.uid;
    const rawToken = req.rawIdToken!;

    if (!consumeRateLimit(`push_send_${uid}`, 60, 60 * 60 * 1000)) {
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
    const tag = String(body.tag || 'study-platform').trim().slice(0, 80);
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
      const payloadStr = JSON.stringify({title, body: msgBody, url, tag});

      let sent = 0;
      let failed = 0;
      const expiredDocs: string[] = [];

      await Promise.allSettled(
        matched.map(async (sub) => {
          try {
            await sendNotification(
              {endpoint: sub.endpoint, keys: {p256dh: sub.p256dh, auth: sub.auth}},
              payloadStr,
              {TTL: 60 * 60 * 24},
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

  // Notify admin device(s) in background when a student sends a chat message or handoff request
  app.post('/api/push/notify-admin', sameOriginGuard, requireVerifiedUser, async (req: AuthedRequest, res) => {
    const uid = req.decodedToken!.uid;
    if (!consumeRateLimit(`push_admin_${uid}`, 30, 60 * 60 * 1000)) {
      res.status(429).json({ok: false, error: 'تم تجاوز حد التنبيهات حاليًا.'});
      return;
    }

    const vapid = getVapidConfig();
    if (!vapid) {
      res.json({ok: true, configured: false, sent: 0, skipped: 'vapid_not_configured'});
      return;
    }

    const adminSubs = parseAdminEnvSubscriptions();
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
    const msgBody = String(body.body || 'اضغط لفتح محادثات الطلاب').trim().slice(0, 280);
    const url = sanitizePushUrl(body.url || '/admin');
    const tag = String(body.tag || 'admin-chat').trim().slice(0, 80);

    try {
      setVapidDetails(vapid.subject, vapid.publicKey, vapid.privateKey);
      const payloadStr = JSON.stringify({title, body: msgBody, url, tag});
      let sent = 0;
      let failed = 0;
      await Promise.allSettled(
        adminSubs.map(async (sub) => {
          try {
            await sendNotification(sub, payloadStr, {TTL: 60 * 60 * 12});
            sent += 1;
          } catch {
            failed += 1;
          }
        }),
      );
      res.json({ok: true, configured: true, sent, failed});
    } catch (error) {
      console.error('Admin push error:', error instanceof Error ? error.message : 'unknown');
      res.status(502).json({ok: false, error: 'تعذر إرسال تنبيه الإدارة حاليًا.'});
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
      const replyText = await callAiChat({
        config,
        userInput: 'أجب بكلمة واحدة فقط: جاهز',
        jsonMode: false,
        maxTokens: 256,
        timeoutMs: 25_000,
      });
      res.json({
        ok: true,
        model: config.model,
        latencyMs: Date.now() - start,
        reply: (replyText || 'جاهز').trim().slice(0, 60),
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

  // Grade Arabic essay questions using Groq OpenAI-compatible API
  app.post('/api/grade-essay', sameOriginGuard, requireVerifiedUser, async (req: AuthedRequest, res) => {
    const start = Date.now();
    const decoded = req.decodedToken!;
    const rawToken = req.rawIdToken!;

    if (!consumeRateLimit(`grade_essay_${decoded.uid}`, 15, 60 * 60 * 1000)) {
      res.status(429).json({
        ok: false,
        error: 'تم تجاوز الحد المسموح لتصحيح الأسئلة المقالية حاليًا. حاول لاحقًا.',
      });
      return;
    }

    const platformSettings = await fetchPlatformSettings(rawToken);
    if (!platformSettings.aiGradingEnabled) {
      res.status(503).json({
        ok: false,
        error: 'تم إيقاف التصحيح بالذكاء الاصطناعي مؤقتًا من إعدادات الإدارة.',
      });
      return;
    }

    if (platformSettings.aiDailyLimit > 0 && getTodayAiCount() >= platformSettings.aiDailyLimit) {
      res.status(429).json({
        ok: false,
        error: 'تم الوصول للحد اليومي للتصحيح الذكي. ستُراجع الإجابة يدويًا من الإدارة.',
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

    const {gradeName, subject, questions} = req.body as {
      gradeName?: string;
      subject?: string;
      questions?: Array<{
        questionId: string;
        prompt: string;
        modelAnswer: string;
        studentAnswer: string;
        maxMarks: number;
      }>;
    };

    if (!Array.isArray(questions) || questions.length === 0 || questions.length > 20) {
      res.status(400).json({ok: false, error: 'بيانات الأسئلة المقالية غير صالحة.'});
      return;
    }

    const sanitized = questions.map((q) => ({
      questionId: String(q.questionId || '').slice(0, 100),
      prompt: String(q.prompt || '').slice(0, 800),
      modelAnswer: String(q.modelAnswer || '').slice(0, 800),
      studentAnswer: String(q.studentAnswer || '').trim().slice(0, 2000),
      maxMarks: Math.max(0.5, Math.min(100, Number(q.maxMarks) || 1)),
    }));

    const systemInstruction = `أنت مصحح تربوي مصري خبير لمادة "${String(subject || 'غير محددة').slice(0, 80)}" لطلاب "${String(gradeName || 'التعليم العام').slice(0, 80)}".
قواعد التصحيح:
1. إذا كانت إجابة الطالب فارغة أو عشوائية لا تمت للسؤال بصلة، أعطِ 0 مع ملاحظة تشجيعية مختصرة.
2. إذا كانت الإجابة صحيحة أو صحيحة جزئيًا وتعبّر عن الفكرة الأساسية المطلوبة، امنح الدرجة الكاملة وفق منطق المنصة التشجيعي.
3. التزم بالدرجة العظمى maxMarks لكل سؤال.
4. اكتب ملاحظة عربية مختصرة وواضحة من جملة واحدة توضّح سبب الدرجة أو النصيحة.
5. أعد كائن JSON صالح فقط بهذا الشكل بالضبط دون أي نص خارج JSON:
{"results":[{"questionId":"...","score":0,"feedback":"..."}]}`;

    try {
      incrementTodayAiCount();
      const raw = await callAiChat({
        config,
        systemInstruction,
        userInput: `قيّم إجابات الطالب التالية وأعد JSON فقط مطابقًا للمخطط:\n${JSON.stringify(sanitized)}`,
        jsonMode: true,
        maxTokens: 2048,
        timeoutMs: 35_000,
      });

      const parsed = JSON.parse(extractJsonObject(raw || '{"results":[]}')) as {
        results?: Array<{questionId: string; score: number; feedback: string}>;
      };

      const maxById = new Map(sanitized.map((q) => [q.questionId, q.maxMarks]));
      const results = (Array.isArray(parsed.results) ? parsed.results : []).map((item) => {
        const cap = maxById.get(item.questionId) ?? 1;
        const safeScore = Math.max(0, Math.min(cap, Number(item.score) || 0));
        return {
          questionId: item.questionId,
          score: Math.round(safeScore * 100) / 100,
          feedback: String(item.feedback || 'تم تقييم الإجابة.').slice(0, 300),
        };
      });

      res.json({
        ok: true,
        model: config.model,
        latencyMs: Date.now() - start,
        results,
      });
    } catch (error) {
      console.error('Essay grading error:', error instanceof Error ? error.message : 'unknown');
      res.status(502).json({
        ok: false,
        model: config.model,
        latencyMs: Date.now() - start,
        error: 'تعذر إتمام تصحيح الأسئلة المقالية حاليًا.',
      });
    }
  });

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

    const adminKeywords = [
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
    if (adminKeywords.some((kw) => normMsg.includes(kw))) {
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

    const gradeName = String(body.gradeName || 'غير محدد').trim().slice(0, 80);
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
            const role = item.sender === 'student' ? 'الطالب' : item.sender === 'admin' ? 'الإدارة' : 'المساعد';
            return `${role}: ${String(item.text || '').trim().slice(0, 350)}`;
          })
          .filter((line) => line.length > 6)
      : [];

    const systemInstruction = `أنت المساعد الرسمي داخل «منصة المذاكرة» (منصة تعليمية مصرية للصفوف من الرابع الابتدائي حتى الثالث الإعدادي).

قواعد صارمة جدًا:
1. أجب بالذكاء الاصطناعي (mode: "ai") **فقط** إذا كان سؤال الطالب عن:
   - المنصة نفسها وكيفية استخدامها (المكتبة، الأقسام الأربعة: الكتاب المدرسي، الكتب الخارجية، الملازم، الملخصات، الامتحانات، المؤقت، التصحيح التلقائي والمقالي، التدريب على الأخطاء، النتائج، لوحة الشرف، الإشعارات، الملف الشخصي، الوضع الليلي، تثبيت التطبيق PWA).
   - محتويات المنصة المتوفرة للطالب (المواد، الكتب، الملازم، الملخصات، الامتحانات المنشورة المذكورة في بيانات المنصة بالأسفل).
   - استفسار دراسي مباشر قصير مرتبط بمحتوى أو مادة منشورة فعليًا في المنصة.
2. إذا كان السؤال **خارج نطاق المنصة ومحتوياتها** (مثل: أخبار، رياضة، أفلام، برمجة خارجية، وصفات، دردشة عامة، مواضيع شخصية، أسئلة ترفيهية، مواقع أخرى، طقس، ألغاز عامة، أو كتابة موضوعات خارجية لا علاقة لها بمحتوى المنصة) **أو** طلب الطالب التواصل مع الإدارة/المسؤول أو الإبلاغ عن مشكلة/شكوى/تعديل حساب:
   - **لا تُجب على السؤال إطلاقًا!**
   - أعد فورًا mode: "handoff".
   - في reply اكتب رسالة عربية مهذبة ومختصرة تبلّغ الطالب أن هذا الأمر خارج نطاق المساعد الذكي (أو تم تحويل طلبه) وأن إدارة المنصة سترد عليه في أسرع وقت ممكن، مع بقاء كل المحادثة السابقة محفوظة لديهم.
3. التحية البسيطة جدًا (مثل: سلام، أهلا، صباح الخير، شكرًا) أجب عليها بلطف مع سؤال كيف يمكنك مساعدته في المنصة ومحتوياتها (mode: "ai").
4. استخدم فقط المعلومات الحقيقية المذكورة أدناه ولا تخترع كتبًا أو امتحانات غير موجودة.
5. أعد كائن JSON صالح فقط بدون أي نص خارجه بهذا الشكل بالضبط:
{"mode":"ai","reason":"platform","reply":"..."}
أو
{"mode":"handoff","reason":"off_topic","reply":"..."}
أو
{"mode":"handoff","reason":"admin_request","reply":"..."}`;

    const contextLines = [
      `الصف الدراسي للطالب: ${gradeName}`,
      `المواد المتاحة في المنصة: ${subjectsList.length > 0 ? subjectsList.join('، ') : 'عربي، علوم، رياضيات'}`,
      catalogSummary ? `ملخص محتويات المنصة الحالية المتاحة لهذا الصف:\n${catalogSummary}` : 'لا توجد محتويات مضافة في ملخص الكتالوج حاليًا.',
      historyArr.length > 0 ? `المحادثة السابقة:\n${historyArr.join('\n')}` : '',
      `رسالة الطالب الجديدة: ${message}`,
    ]
      .filter(Boolean)
      .join('\n\n');

    try {
      incrementTodayAiCount();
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
          : 'هذا السؤال خارج نطاق محتوى المنصة. تم إبلاغ إدارة المنصة برسالتك وسيردون عليك في أسرع وقت ممكن، مع الاحتفاظ بكل محادثتك السابقة لديهم.';

      const reply =
        mode === 'ai'
          ? String(parsed.reply || 'أهلًا بك في منصة المذاكرة! كيف أساعدك في المكتبة أو الامتحانات؟').trim().slice(0, 1200)
          : String(parsed.reply || defaultHandoffReply).trim().slice(0, 600);

      res.json({ok: true, mode, reason, reply});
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
  // Live Classroom Dual-Provider API (Daily.co + LiveKit Cloud)
  // Automatic quota failover + server-side host authorization
  // ------------------------------------------------------------------
  type LiveProviderId = 'daily' | 'livekit';

  const getDailyApiKey = () => (process.env.DAILY_API_KEY || '').trim();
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
  ): string => {
    const nowSec = Math.floor(Date.now() / 1000);
    const header = base64UrlEncode(JSON.stringify({alg: 'HS256', typ: 'JWT'}));
    const payload = base64UrlEncode(
      JSON.stringify({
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
      }),
    );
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

  const numField = (
    fields: Record<string, {integerValue?: string; doubleValue?: number}> | null,
    key: string,
    fallback: number,
  ) => {
    const raw = fields?.[key]?.integerValue ?? fields?.[key]?.doubleValue;
    const parsed = raw !== undefined ? Number(raw) : fallback;
    return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;
  };

  const createDailyRoomAndToken = async (opts: {
    apiKey: string;
    roomName: string;
    uid: string;
    displayName: string;
    isHost: boolean;
    allowMic: boolean;
    allowCam: boolean;
    allowScreen: boolean;
  }): Promise<{ok: true; url: string; token: string} | {ok: false; quotaError: boolean; message: string}> => {
    const safeRoom = opts.roomName.toLowerCase().replace(/[^a-z0-9_-]/g, '-').slice(0, 80);
    const expSec = Math.floor(Date.now() / 1000) + 6 * 60 * 60;
    const headers = {
      Authorization: `Bearer ${opts.apiKey}`,
      'Content-Type': 'application/json',
    };

    let roomUrl = '';
    const nowSec = Math.floor(Date.now() / 1000);
    const getResp = await fetch(`https://api.daily.co/v1/rooms/${encodeURIComponent(safeRoom)}`, {
      headers,
    });
    let needCreate = false;
    if (getResp.ok) {
      const existing = (await getResp.json()) as {
        url?: string;
        config?: {exp?: number; lang?: string; enable_prejoin_ui?: boolean};
      };
      const existingExp = typeof existing.config?.exp === 'number' ? existing.config.exp : 0;
      if (existingExp > 0 && existingExp < nowSec + 120) {
        // Room expired or about to expire — recreate it cleanly
        await fetch(`https://api.daily.co/v1/rooms/${encodeURIComponent(safeRoom)}`, {
          method: 'DELETE',
          headers,
        }).catch(() => {});
        needCreate = true;
      } else {
        roomUrl = existing.url || '';
        if (existing.config?.lang === 'ar' || existing.config?.enable_prejoin_ui !== false) {
          await fetch(`https://api.daily.co/v1/rooms/${encodeURIComponent(safeRoom)}`, {
            method: 'POST',
            headers,
            body: JSON.stringify({
              properties: {
                exp: expSec,
                enable_prejoin_ui: false,
                start_audio_off: true,
                start_video_off: true,
                lang: 'en',
              },
            }),
          }).catch(() => {});
        }
      }
    } else if (getResp.status === 404) {
      needCreate = true;
    } else {
      const errText = await getResp.text().catch(() => '');
      const quotaError =
        getResp.status === 402 ||
        getResp.status === 429 ||
        /quota|limit|exceed|billing|minutes/i.test(errText);
      return {ok: false, quotaError, message: `Daily lookup error (${getResp.status})`};
    }

    if (needCreate) {
      const createResp = await fetch('https://api.daily.co/v1/rooms', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          name: safeRoom,
          privacy: 'private',
          properties: {
            exp: expSec,
            enable_chat: true,
            enable_hand_raising: true,
            enable_screenshare: true,
            enable_knocking: false,
            enable_prejoin_ui: false,
            start_audio_off: true,
            start_video_off: true,
          },
        }),
      });
      if (!createResp.ok) {
        const errText = await createResp.text().catch(() => '');
        const quotaError =
          createResp.status === 402 ||
          createResp.status === 429 ||
          /quota|limit|exceed|billing|minutes/i.test(errText);
        return {ok: false, quotaError, message: `Daily room error (${createResp.status})`};
      }
      const created = (await createResp.json()) as {url?: string};
      roomUrl = created.url || '';
    }

    if (!roomUrl) {
      return {ok: false, quotaError: false, message: 'Daily room URL missing'};
    }

    const tokenResp = await fetch('https://api.daily.co/v1/meeting-tokens', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        properties: {
          room_name: safeRoom,
          user_id: opts.uid,
          user_name: opts.displayName.slice(0, 80),
          is_owner: opts.isHost,
          start_audio_off: true,
          start_video_off: true,
          enable_screenshare: opts.isHost || opts.allowScreen,
          exp: nowSec + 4 * 60 * 60,
        },
      }),
    });

    if (!tokenResp.ok) {
      const errText = await tokenResp.text().catch(() => '');
      const quotaError =
        tokenResp.status === 402 ||
        tokenResp.status === 429 ||
        /quota|limit|exceed|billing|minutes/i.test(errText);
      return {ok: false, quotaError, message: `Daily token error (${tokenResp.status})`};
    }

    const tokenJson = (await tokenResp.json()) as {token?: string};
    if (!tokenJson.token) {
      return {ok: false, quotaError: false, message: 'Daily token missing'};
    }
    return {ok: true, url: roomUrl, token: tokenJson.token};
  };

  const DEFAULT_LIVE_LIMITS = {
    dailyMonthlyLimit: 10000,
    livekitMonthlyLimit: 5000,
    dailyDailyLimit: 350,
    livekitDailyLimit: 170,
  };

  app.get('/api/live/status', requireVerifiedUser, (_req: AuthedRequest, res) => {
    const dailyConfigured = Boolean(getDailyApiKey());
    const livekitConfigured = Boolean(getLiveKitConfig());
    res.json({
      ok: true,
      dailyConfigured,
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

    const body = (req.body || {}) as {sessionId?: unknown; displayName?: unknown};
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
    const isLocked = Boolean(sessionFields.isLocked?.booleanValue);
    const roomName = sessionFields.roomName?.stringValue || sessionId;
    const allowMic = sessionFields.allowStudentMic?.booleanValue ?? true;
    const allowCam = sessionFields.allowStudentCamera?.booleanValue ?? true;
    const allowScreen = sessionFields.allowStudentScreenShare?.booleanValue ?? false;
    const pinnedProvider = sessionFields.provider?.stringValue || 'auto';
    const activeRoomProvider = sessionFields.activeProvider?.stringValue || '';

    if (status === 'ended') {
      res.status(403).json({ok: false, error: 'هذه الحصة انتهت بالفعل.'});
      return;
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

    const rawToken = req.decodedToken as unknown as {name?: unknown} | undefined;
    const tokenName = typeof rawToken?.name === 'string' ? rawToken.name : '';
    const displayName = String(
      body.displayName || tokenName || req.decodedToken?.email?.split('@')[0] || 'مشارك',
    )
      .trim()
      .slice(0, 80);

    const dailyKey = getDailyApiKey();
    const livekitCfg = getLiveKitConfig();

    const now = new Date();
    const monthKey = `month_${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}`;
    const dayKey = `day_${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}-${String(
      now.getUTCDate(),
    ).padStart(2, '0')}`;

    const [cfgFields, monthFields, dayFields] = await Promise.all([
      readFirestoreDocRest('settings/liveProviders', idToken),
      readFirestoreDocRest(`liveProviderUsage/${monthKey}`, idToken),
      readFirestoreDocRest(`liveProviderUsage/${dayKey}`, idToken),
    ]);

    const preferredPrimary: LiveProviderId =
      cfgFields?.primaryProvider?.stringValue === 'livekit' ? 'livekit' : 'daily';
    const autoFailover = cfgFields?.autoFailover?.booleanValue ?? true;
    const dailyMonthlyLimit = numField(cfgFields, 'dailyMonthlyLimit', DEFAULT_LIVE_LIMITS.dailyMonthlyLimit);
    const livekitMonthlyLimit = numField(cfgFields, 'livekitMonthlyLimit', DEFAULT_LIVE_LIMITS.livekitMonthlyLimit);
    const dailyDailyLimit = numField(cfgFields, 'dailyDailyLimit', DEFAULT_LIVE_LIMITS.dailyDailyLimit);
    const livekitDailyLimit = numField(cfgFields, 'livekitDailyLimit', DEFAULT_LIVE_LIMITS.livekitDailyLimit);

    const dailyMonthUsed = numField(monthFields, 'dailyMinutes', 0);
    const livekitMonthUsed = numField(monthFields, 'livekitMinutes', 0);
    const dailyDayUsed = numField(dayFields, 'dailyMinutes', 0);
    const livekitDayUsed = numField(dayFields, 'livekitMinutes', 0);

    const isDailyOverLimit =
      (dailyMonthlyLimit > 0 && dailyMonthUsed >= dailyMonthlyLimit * 0.95) ||
      (dailyDailyLimit > 0 && dailyDayUsed >= dailyDailyLimit * 0.95);
    const isLivekitOverLimit =
      (livekitMonthlyLimit > 0 && livekitMonthUsed >= livekitMonthlyLimit * 0.95) ||
      (livekitDailyLimit > 0 && livekitDayUsed >= livekitDailyLimit * 0.95);

    const configuredMap: Record<LiveProviderId, boolean> = {
      daily: Boolean(dailyKey),
      livekit: Boolean(livekitCfg),
    };
    const overLimitMap: Record<LiveProviderId, boolean> = {
      daily: isDailyOverLimit,
      livekit: isLivekitOverLimit,
    };

    if (pinnedProvider === 'jitsi') {
      res.json({
        ok: true,
        provider: 'jitsi',
        roomName,
        isHost,
        allowStudentMic: allowMic,
        allowStudentCamera: allowCam,
        allowStudentScreenShare: allowScreen,
        failovered: false,
        dailyConfigured: configuredMap.daily,
        livekitConfigured: configuredMap.livekit,
      });
      return;
    }

    const otherProvider = (p: LiveProviderId): LiveProviderId => (p === 'daily' ? 'livekit' : 'daily');

    let candidates: LiveProviderId[] = [];
    let failovered = false;
    let failoverReason = '';

    if ((activeRoomProvider === 'daily' || activeRoomProvider === 'livekit') && configuredMap[activeRoomProvider]) {
      // Keep everyone already inside the same live class on the exact same provider
      candidates = [activeRoomProvider];
      if (autoFailover) {
        const alt = otherProvider(activeRoomProvider);
        if (configuredMap[alt] && !overLimitMap[alt]) candidates.push(alt);
      }
    } else if (pinnedProvider === 'daily' || pinnedProvider === 'livekit') {
      candidates = [pinnedProvider];
      if (autoFailover && (!configuredMap[pinnedProvider] || overLimitMap[pinnedProvider])) {
        const alt = otherProvider(pinnedProvider);
        if (configuredMap[alt]) {
          candidates.push(alt);
          failovered = true;
          failoverReason = !configuredMap[pinnedProvider] ? 'not_configured' : 'quota_limit';
        }
      }
    } else {
      const first = preferredPrimary;
      const second = otherProvider(first);
      if (configuredMap[first] && !overLimitMap[first]) {
        candidates.push(first);
        if (autoFailover && configuredMap[second]) candidates.push(second);
      } else if (autoFailover && configuredMap[second] && !overLimitMap[second]) {
        candidates.push(second);
        failovered = true;
        failoverReason = !configuredMap[first] ? 'not_configured' : 'quota_limit';
      } else if (configuredMap[first]) {
        candidates.push(first);
      } else if (configuredMap[second]) {
        candidates.push(second);
        failovered = true;
        failoverReason = 'not_configured';
      }
    }

    for (const candidate of candidates) {
      if (candidate === 'daily' && dailyKey) {
        const dailyRes = await createDailyRoomAndToken({
          apiKey: dailyKey,
          roomName,
          uid,
          displayName,
          isHost,
          allowMic,
          allowCam,
          allowScreen,
        });
        if (dailyRes.ok) {
          res.json({
            ok: true,
            provider: 'daily',
            url: dailyRes.url,
            token: dailyRes.token,
            roomName,
            isHost,
            allowStudentMic: allowMic,
            allowStudentCamera: allowCam,
            allowStudentScreenShare: allowScreen,
            failovered,
            failoverReason,
            dailyConfigured: configuredMap.daily,
            livekitConfigured: configuredMap.livekit,
          });
          return;
        }
        if (dailyRes.quotaError) {
          failovered = true;
          failoverReason = 'api_quota_exceeded';
        }
      } else if (candidate === 'livekit' && livekitCfg) {
        const sources: string[] = [];
        if (isHost || allowMic) sources.push('microphone');
        if (isHost || allowCam) sources.push('camera');
        if (isHost || allowScreen) sources.push('screen_share', 'screen_share_audio');
        const token = signLiveKitJwt(livekitCfg.apiKey, livekitCfg.apiSecret, uid, displayName, roomName, {
          roomAdmin: isHost,
          canPublish: sources.length > 0,
          canPublishSources: sources,
        });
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
          failovered,
          failoverReason,
          dailyConfigured: configuredMap.daily,
          livekitConfigured: configuredMap.livekit,
        });
        return;
      }
    }

    // Fallback to Jitsi when neither Daily nor LiveKit is configured or usable
    res.json({
      ok: true,
      provider: 'jitsi',
      roomName,
      isHost,
      allowStudentMic: allowMic,
      allowStudentCamera: allowCam,
      allowStudentScreenShare: allowScreen,
      failovered: candidates.length > 0,
      failoverReason: configuredMap.daily || configuredMap.livekit ? 'providers_unavailable' : 'not_configured',
      dailyConfigured: configuredMap.daily,
      livekitConfigured: configuredMap.livekit,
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
