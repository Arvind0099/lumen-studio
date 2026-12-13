// Thin client for the Worker API with friendly errors.
import { prefs } from './store.js';

export class ApiError extends Error {
  constructor(message, status = 0, type = 'error') {
    super(message);
    this.status = status;
    this.type = type;
  }
}

const keyHeader = () => {
  const key = prefs.get('key', '');
  return key ? { authorization: `Bearer ${key}` } : {};
};

async function errorFrom(res) {
  let message = `Request failed (HTTP ${res.status}).`;
  let type = 'error';
  try {
    const j = await res.json();
    message = j?.error?.message || message;
    type = j?.error?.type || type;
  } catch { /* not JSON */ }
  if (res.status === 401) window.dispatchEvent(new CustomEvent('lumen:need-key'));
  if (res.status === 429) window.dispatchEvent(new CustomEvent('lumen:status-refresh'));
  return new ApiError(message, res.status, type);
}

export async function request(path, { method = 'GET', body, signal } = {}) {
  let res;
  try {
    res = await fetch(path, {
      method,
      signal,
      headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...keyHeader() },
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch (err) {
    if (err?.name === 'AbortError') throw err;
    throw new ApiError('Network problem — check your connection and try again.', 0, 'network');
  }
  if (!res.ok) throw await errorFrom(res);
  return res;
}

export const getJson = async (path) => (await request(path)).json();

export async function generateImage(params, signal) {
  const res = await request('/api/image', { method: 'POST', body: params, signal });
  const blob = await res.blob();
  const h = (k) => res.headers.get(k);
  return {
    blob,
    mime: blob.type || 'image/jpeg',
    seed: Number(h('x-seed')),
    width: Number(h('x-width')),
    height: Number(h('x-height')),
    model: h('x-model'),
    engine: h('x-engine') || '',
    ms: Number(h('x-ms')) || null,
    fallback: h('x-fallback') === 'azure',
  };
}

export async function enhancePrompt(prompt, style) {
  const res = await request('/api/enhance', { method: 'POST', body: { prompt, style } });
  return res.json();
}

// Yields parsed server-sent events ({delta}, {reasoning}, {usage}) from /api/text.
export async function* streamText(body, signal) {
  const res = await request('/api/text', { method: 'POST', body: { ...body, stream: true }, signal });
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let i;
    while ((i = buf.indexOf('\n\n')) >= 0) {
      const event = buf.slice(0, i);
      buf = buf.slice(i + 2);
      for (const line of event.split('\n')) {
        if (!line.startsWith('data:')) continue;
        const data = line.slice(5).trim();
        if (!data || data === '[DONE]') continue;
        let msg;
        try { msg = JSON.parse(data); } catch { continue; }
        if (msg.error) throw new ApiError(msg.error.message || 'Generation failed.', 502, 'stream_error');
        yield msg;
      }
    }
  }
}
