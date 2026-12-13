// Optional API-key auth and per-IP rate limiting.
import { HttpError, toBase64 } from './http.js';

// API_KEY may hold several comma-separated keys. Same-origin studio requests are allowed
// without a key while PUBLIC_STUDIO is "true".
export async function authState(request, env, url) {
  const keys = String(env.API_KEY || '').split(',').map((s) => s.trim()).filter(Boolean);
  const studioPublic = String(env.PUBLIC_STUDIO ?? 'true').toLowerCase() !== 'false';
  const bearer = (request.headers.get('authorization') || '').match(/^Bearer\s+(.+)$/i)?.[1];
  const provided = String(bearer || request.headers.get('x-api-key') || url.searchParams.get('key') || '').trim();
  let valid = false;
  if (keys.length && provided) {
    const checks = await Promise.all(keys.map((k) => safeEqual(k, provided)));
    valid = checks.some(Boolean);
  }
  const site = request.headers.get('sec-fetch-site');
  const origin = request.headers.get('origin');
  const fromStudio = site === 'same-origin' || (!!origin && origin === url.origin);
  return { required: keys.length > 0, valid, studioPublic, allowed: !keys.length || valid || (studioPublic && fromStudio) };
}

async function safeEqual(a, b) {
  const enc = new TextEncoder();
  const [ha, hb] = await Promise.all([crypto.subtle.digest('SHA-256', enc.encode(a)), crypto.subtle.digest('SHA-256', enc.encode(b))]);
  return crypto.subtle.timingSafeEqual
    ? crypto.subtle.timingSafeEqual(ha, hb)
    : toBase64(new Uint8Array(ha)) === toBase64(new Uint8Array(hb));
}

// Requests carrying a valid key skip the per-IP limits.
export async function rateLimit(env, binding, request, auth, cost = 1) {
  if (auth.valid) return;
  const limiter = env[binding];
  if (!limiter?.limit) return;
  const key = `${binding}:${request.headers.get('cf-connecting-ip') || 'local'}`;
  for (let i = 0; i < cost; i++) {
    const { success } = await limiter.limit({ key });
    if (!success) throw new HttpError(429, 'Slow down — the per-minute limit was reached. Wait a moment, or use an API key.', 'rate_limited');
  }
}
