// Shared HTTP helpers: errors, JSON/CORS responses, request parsing and byte utilities.

export class HttpError extends Error {
  constructor(status, message, code = 'error') {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export function json(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers },
  });
}

export function errorResponse(err) {
  const known = err instanceof HttpError;
  if (!known) console.error('Unhandled error:', err?.stack || err);
  const status = known ? err.status : 500;
  const message = known ? err.message : 'Internal error.';
  return json({ error: { message, type: err?.code || 'internal_error', status } }, status);
}

const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET, POST, OPTIONS',
  'access-control-allow-headers': 'authorization, content-type, x-api-key',
  'access-control-expose-headers': 'x-seed, x-model, x-width, x-height, x-cache, x-engine, x-ms, x-fallback, x-neurons',
  'access-control-max-age': '86400',
};

export function cors(res) {
  const out = new Response(res.body, res);
  for (const [k, v] of Object.entries(CORS)) out.headers.set(k, v);
  return out;
}

export const preflight = () => new Response(null, { status: 204, headers: CORS });

// Merges query string + body (JSON, form or plain text) into one params object. `key` is never kept.
export async function readParams(request, url) {
  const query = Object.fromEntries([...url.searchParams].filter(([k]) => k !== 'key'));
  if (request.method === 'GET' || request.method === 'HEAD') return query;
  const ct = (request.headers.get('content-type') || '').toLowerCase();
  if (ct.includes('multipart/form-data') || ct.includes('application/x-www-form-urlencoded')) {
    const form = await request.formData();
    const body = Object.fromEntries([...form].filter(([, v]) => typeof v === 'string'));
    return { ...query, ...body };
  }
  const raw = await request.text();
  if (!raw.trim()) return query;
  if (ct.includes('text/plain')) return { ...query, prompt: raw };
  let body;
  try { body = JSON.parse(raw); } catch { body = null; }
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new HttpError(400, 'Request body must be a JSON object.', 'invalid_json');
  }
  return { ...query, ...body };
}

export function canonicalUrl(url, wantJson) {
  const out = new URL(url.origin + url.pathname);
  const params = [...url.searchParams].filter(([k]) => k !== 'key').sort(([a], [b]) => a.localeCompare(b));
  for (const [k, v] of params) out.searchParams.append(k, v);
  if (wantJson) out.searchParams.set('__json', '1');
  return out.toString();
}

export async function stableSeed(text) {
  const d = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)));
  return ((d[0] << 24) | (d[1] << 16) | (d[2] << 8) | d[3]) >>> 1;
}

export const truthy = (v) => v === true || v === 1 || ['1', 'true', 'yes', 'on'].includes(String(v).toLowerCase());
export const now = () => Math.floor(Date.now() / 1000);
const blank = (v) => v === undefined || v === null || v === '';

export function clampInt(v, lo, hi, def) {
  const n = Number(v);
  return blank(v) || !Number.isFinite(n) ? def : Math.max(lo, Math.min(hi, Math.round(n)));
}

export function clampNum(v, lo, hi, def) {
  const n = Number(v);
  return blank(v) || !Number.isFinite(n) ? def : Math.max(lo, Math.min(hi, n));
}

export function sniffMime(b) {
  if (b[0] === 0x89 && b[1] === 0x50) return 'image/png';
  if (b[0] === 0xff && b[1] === 0xd8) return 'image/jpeg';
  if (b[0] === 0x52 && b[1] === 0x49 && b[8] === 0x57 && b[9] === 0x45) return 'image/webp';
  return 'image/jpeg';
}

export const ext = (mime) => ({ 'image/png': 'png', 'image/webp': 'webp' })[mime] || 'jpg';

export function toBase64(bytes) {
  if (typeof bytes.toBase64 === 'function') return bytes.toBase64();
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

export function fromBase64(b64) {
  const clean = b64.replace(/^data:[^,]+,/, '').replace(/\s+/g, '');
  if (typeof Uint8Array.fromBase64 === 'function') {
    try { return Uint8Array.fromBase64(clean); } catch { /* fall back below */ }
  }
  const bin = atob(clean);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
