// Engine pool: spreads Workers AI calls across several Cloudflare accounts.
//
// Engine 1 is this Worker's own AI binding. More engines come from secret pairs:
//   CF_IMAGE_<n>       = "<label>:<accountId>"     (label is only used in logs)
//   CF_IMAGE_<n>_TOKEN = API token with Workers AI permission for that account
// Calls rotate across engines. An engine that hits its daily free allocation is
// skipped until 00:00 UTC (shared across isolates through the optional POOL_STATE KV).

const MAX_ACCOUNTS = 20;
const API_BASE = 'https://api.cloudflare.com/client/v4/accounts';
const AUTH_COOLDOWN_MS = 15 * 60 * 1000;
const STATE_SYNC_MS = 60 * 1000;
const RUN_TIMEOUT_MS = 120 * 1000;
const ACCOUNT_ID = /^[a-f0-9]{32}$/i;

let blocked = new Map(); // engineId -> { until: epoch ms, reason: 'quota' | 'auth' }
let cursor = Math.floor(Math.random() * 997);
let lastSync = 0;

export class PoolError extends Error {
  constructor(kind, message, cause) {
    super(message);
    this.kind = kind; // 'exhausted' | 'busy' | 'empty'
    this.cause = cause;
    this.resetAt = nextUtcMidnight();
  }
}

export const utcDay = (t = Date.now()) => new Date(t).toISOString().slice(0, 10);

export function nextUtcMidnight(t = Date.now()) {
  const d = new Date(t);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1);
}

export function listEngines(env) {
  const engines = env.AI?.run ? [{ id: 'binding', label: 'worker', kind: 'binding' }] : [];
  for (let n = 1; n <= MAX_ACCOUNTS; n++) {
    const spec = String(env[`CF_IMAGE_${n}`] || '').trim();
    const token = String(env[`CF_IMAGE_${n}_TOKEN`] || '').trim();
    if (!spec || !token) continue;
    const accountId = spec.slice(spec.lastIndexOf(':') + 1).trim();
    if (!ACCOUNT_ID.test(accountId)) {
      console.warn(`CF_IMAGE_${n} ignored: expected "label:accountId"`);
      continue;
    }
    const label = spec.includes(':') ? spec.slice(0, spec.lastIndexOf(':')).trim() : `account-${n}`;
    engines.push({ id: `acct-${n}`, label, kind: 'rest', accountId, token });
  }
  return engines;
}

// Classifies a failed call: 'quota' (daily allocation used), 'auth' (bad token),
// 'busy' (transient — try another engine) or 'fatal' (bad input — retrying won't help).
export function classifyFailure(err) {
  const msg = String(err?.message || err || '');
  const status = Number(err?.status) || 0;
  if (err?.code === 4006 || /daily free allocation|free allocation of [\d,]+ neurons/i.test(msg)) return 'quota';
  if (status === 401 || status === 403 || err?.code === 10000 || /authentication error|invalid api token/i.test(msg)) return 'auth';
  if (status === 429 || status >= 500) return 'busy';
  if (['TypeError', 'AbortError', 'TimeoutError'].includes(err?.name)) return 'busy';
  if (err?.code === 3040 || /capacity|overloaded|temporarily|timed? ?out|network connection lost|fetch failed/i.test(msg)) return 'busy';
  return 'fatal';
}

const isBlocked = (id, t) => (blocked.get(id)?.until ?? 0) > t;

// Live engines, rotated so consecutive calls start on different accounts.
export function orderEngines(engines, t = Date.now()) {
  const live = engines.filter((e) => !isBlocked(e.id, t));
  if (!live.length) return live;
  const start = cursor++ % live.length;
  return [...live.slice(start), ...live.slice(0, start)];
}

// Runs `run(engine)` on the first engine that succeeds. Returns { value, engine, engineNo }.
export async function withEngines(env, ctx, run) {
  await syncState(env);
  const all = listEngines(env);
  if (!all.length) throw new PoolError('empty', 'No AI engines are configured.');
  const order = orderEngines(all);
  if (!order.length) {
    const allQuota = all.every((e) => blocked.get(e.id)?.reason === 'quota');
    throw allQuota
      ? new PoolError('exhausted', 'Every engine has used today’s free allocation.')
      : new PoolError('busy', 'All engines are temporarily unavailable.');
  }

  let lastErr = null;
  let allQuota = true; // "exhausted" only when every engine really ran out of quota (not bad tokens / busy)
  for (const engine of order) {
    try {
      const value = await run(engine);
      return { value, engine, engineNo: all.indexOf(engine) + 1 };
    } catch (err) {
      const kind = classifyFailure(err);
      if (kind === 'fatal') throw err;
      lastErr = err;
      if (kind !== 'quota') allQuota = false;
      if (kind !== 'busy') block(env, ctx, engine, kind);
      console.warn(`engine ${engine.label} → ${kind}: ${String(err?.message || err).slice(0, 160)}`);
    }
  }
  throw allQuota
    ? new PoolError('exhausted', 'Every engine has used today’s free allocation.', lastErr)
    : new PoolError('busy', 'All engines are busy right now.', lastErr);
}

function block(env, ctx, engine, reason) {
  const until = reason === 'quota' ? nextUtcMidnight() : Date.now() + AUTH_COOLDOWN_MS;
  blocked = new Map(blocked).set(engine.id, { until, reason });
  if (reason === 'quota') persist(env, ctx, engine.id, until);
}

async function syncState(env) {
  if (!env.POOL_STATE || Date.now() - lastSync < STATE_SYNC_MS) return;
  lastSync = Date.now();
  try {
    const saved = await env.POOL_STATE.get(`blocked:${utcDay()}`, { type: 'json', cacheTtl: 60 });
    const next = new Map(blocked);
    for (const [id, until] of Object.entries(saved || {})) {
      if (until > Date.now() && !isBlocked(id, until - 1)) next.set(id, { until, reason: 'quota' });
    }
    blocked = next;
  } catch (err) {
    console.warn('pool state read failed:', err?.message);
  }
}

function persist(env, ctx, id, until) {
  if (!env.POOL_STATE) return;
  const key = `blocked:${utcDay()}`;
  const ttl = Math.max(60, Math.ceil((until - Date.now()) / 1000) + 3600);
  const write = env.POOL_STATE.get(key, { type: 'json' })
    .then((saved) => env.POOL_STATE.put(key, JSON.stringify({ ...(saved || {}), [id]: until }), { expirationTtl: ttl }))
    .catch((err) => console.warn('pool state write failed:', err?.message));
  if (ctx?.waitUntil) ctx.waitUntil(write);
}

// payload: { json: {...} } or { form: { field: value } } (FLUX.2 models need multipart).
// Every attempt is time-boxed so one hung engine cannot stall the request or block failover.
// For streams the limit covers only the wait for the response to start.
export async function callModel(env, engine, model, payload, { stream = false } = {}) {
  if (engine.kind === 'binding') return withTimeout(env.AI.run(model, await bindingInput(payload)), RUN_TIMEOUT_MS);
  return restRun(engine, model, payload, stream);
}

function timeoutError() {
  const err = new Error('The engine took too long to respond.');
  err.name = 'TimeoutError';
  return err;
}

function withTimeout(promise, ms) {
  let timer;
  const limit = new Promise((_, reject) => { timer = setTimeout(() => reject(timeoutError()), ms); });
  return Promise.race([promise, limit]).finally(() => clearTimeout(timer));
}

async function bindingInput(payload) {
  if (!payload.form) return payload.json;
  const packed = new Response(toFormData(payload.form));
  return { multipart: { body: packed.body, contentType: packed.headers.get('content-type') } };
}

function toFormData(fields) {
  const form = new FormData();
  for (const [k, v] of Object.entries(fields)) if (v !== undefined && v !== null) form.append(k, String(v));
  return form;
}

async function restRun(engine, model, payload, stream) {
  const headers = { authorization: `Bearer ${engine.token}` };
  const init = { method: 'POST', headers };
  if (payload.form) init.body = toFormData(payload.form);
  else { headers['content-type'] = 'application/json'; init.body = JSON.stringify(payload.json); }
  // Abort if the engine has not answered in time; for streams the timer stops once headers arrive.
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(timeoutError()), RUN_TIMEOUT_MS);
  init.signal = abort.signal;

  try {
    const res = await fetch(`${API_BASE}/${engine.accountId}/ai/run/${model}`, init);
    return await readRest(res);
  } finally {
    clearTimeout(timer); // non-stream: the body is fully read by now; stream: headers have arrived
  }
}

async function readRest(res) {
  const ct = res.headers.get('content-type') || '';
  if (res.ok && ct.startsWith('image/')) return new Uint8Array(await res.arrayBuffer());
  if (res.ok && ct.includes('text/event-stream')) return res.body;

  const text = await res.text();
  let body = null;
  try { body = JSON.parse(text); } catch { /* not JSON */ }
  if (res.ok && body?.success !== false) return body?.result ?? body;

  const first = body?.errors?.[0];
  const err = new Error(String(first?.message || text.slice(0, 200) || `HTTP ${res.status}`).replace(/^AiError:\s*/, ''));
  err.status = res.status;
  err.code = first?.code;
  throw err;
}

// Public, secret-free view for the studio's status pill.
export async function engineStatus(env) {
  await syncState(env);
  const t = Date.now();
  const engines = listEngines(env).map((e, i) => {
    const b = blocked.get(e.id);
    const live = !(b && b.until > t);
    return {
      name: `Engine ${i + 1}`,
      state: live ? 'ready' : b.reason === 'quota' ? 'resting' : 'unavailable',
      until: live ? null : new Date(b.until).toISOString(),
    };
  });
  return { engines, ready: engines.filter((e) => e.state === 'ready').length, total: engines.length, resetsAt: new Date(nextUtcMidnight(t)).toISOString() };
}

export function _resetPoolState() {
  blocked = new Map();
  cursor = 0;
  lastSync = 0;
}
