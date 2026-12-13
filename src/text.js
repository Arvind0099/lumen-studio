// Text generation: message building, engine-pool execution, stream normalisation and handlers
// for /api/text, /api/enhance and /v1/chat/completions.
import { PRESETS, STYLES, ENHANCE_SYSTEM, findTextModel, defaultTextId, isOpenAIName } from './models.js';
import { withEngines, callModel, PoolError } from './pool.js';
import { aiError } from './ai-error.js';
import { rateLimit } from './auth.js';
import { HttpError, json, readParams, clampInt, clampNum, truthy, now } from './http.js';

const MAX_CONVERSATION_CHARS = 120000;
const MAX_SYSTEM_CHARS = 8000;
const ROLES = ['system', 'user', 'assistant', 'developer'];

export function flattenContent(c) {
  if (typeof c === 'string') return c;
  if (Array.isArray(c)) return c.map((part) => (typeof part === 'string' ? part : part?.text ?? '')).join('\n').trim();
  return c == null ? '' : String(c);
}

export function buildMessages(p) {
  const given = Array.isArray(p.messages)
    ? p.messages
      .filter((m) => m && typeof m === 'object' && ROLES.includes(m.role))
      .map((m) => ({ role: m.role === 'developer' ? 'system' : m.role, content: flattenContent(m.content) }))
      .filter((m) => m.content)
    : [];
  const preset = Object.hasOwn(PRESETS, String(p.preset)) ? p.preset : null;
  const system = String(p.system ?? p.instructions ?? '').trim()
    || (preset ? PRESETS[preset].system : (given.length ? '' : PRESETS.chat.system));

  let messages = given;
  if (!messages.length) {
    const prompt = String(p.prompt ?? p.input ?? p.q ?? '').trim();
    if (!prompt) throw new HttpError(400, 'Missing "prompt" (or "messages").', 'missing_prompt');
    messages = [{ role: 'user', content: prompt }];
  }
  const total = messages.reduce((n, m) => n + m.content.length, 0);
  if (total > MAX_CONVERSATION_CHARS) throw new HttpError(400, 'Conversation is too long.', 'prompt_too_long');
  return system && messages[0].role !== 'system'
    ? [{ role: 'system', content: system.slice(0, MAX_SYSTEM_CHARS) }, ...messages]
    : messages;
}

function textOptions(p, model) {
  return {
    max_tokens: clampInt(p.max_tokens ?? p.max_completion_tokens ?? p.maxTokens, 16, 8192, model.reasoning ? 4096 : 1536),
    temperature: clampNum(p.temperature, 0, 2, 0.8),
    top_p: clampNum(p.top_p, 0.01, 1, null),
  };
}

async function runText(env, ctx, model, messages, opts, stream) {
  const base = {
    messages, max_tokens: opts.max_tokens, temperature: opts.temperature, stream: !!stream,
    ...(opts.top_p ? { top_p: opts.top_p } : {}),
  };
  const attempt = (input) => withEngines(env, ctx, (engine) => callModel(env, engine, model.model, { json: input }, { stream }));
  try {
    return (await attempt(model.reasoning ? { ...base, reasoning_effort: 'low' } : base)).value;
  } catch (err) {
    // Some models reject reasoning_effort — retry once without it.
    const retry = model.reasoning && !(err instanceof PoolError) && /reasoning|additional|unknown|invalid/i.test(String(err?.message));
    if (!retry) throw aiError(err, model.id);
    try { return (await attempt(base)).value; } catch (e2) { throw aiError(e2, model.id); }
  }
}

// ---------------------------------------------------------------- output normalisation
function splitThink({ text, reasoning, usage }) {
  const m = text.match(/^\s*<think>([\s\S]*?)<\/think>\s*/);
  if (!m) return { text: text.trim(), reasoning, usage };
  return { text: text.slice(m[0].length).trim(), reasoning: (reasoning ? `${reasoning}\n` : '') + m[1].trim(), usage };
}

export function textOf(out) {
  if (typeof out === 'string') return splitThink({ text: out, reasoning: '', usage: null });
  let text = typeof out?.response === 'string' ? out.response : (out?.response && typeof out.response === 'object' ? JSON.stringify(out.response) : '');
  let reasoning = '';
  const ch = out?.choices?.[0];
  if (ch) {
    text = text || flattenContent(ch.message?.content) || ch.text || '';
    reasoning = ch.message?.reasoning_content || ch.message?.reasoning || '';
  }
  for (const o of Array.isArray(out?.output) ? out.output : []) {
    if (o?.type === 'message') for (const c of o.content || []) if (c?.type === 'output_text' && c.text) text += c.text;
    if (o?.type === 'reasoning') for (const c of [...(o.content || []), ...(o.summary || [])]) if (c?.text) reasoning += c.text;
  }
  if (!text && typeof out?.output_text === 'string') text = out.output_text;
  return splitThink({ text, reasoning, usage: out?.usage || null });
}

export async function* parseSSE(stream) {
  const reader = stream.getReader();
  const dec = new TextDecoder();
  let buf = '';
  let finished = false;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) { finished = true; break; }
      buf += dec.decode(value, { stream: true });
      let idx;
      while ((idx = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, idx).replace(/\r$/, '');
        buf = buf.slice(idx + 1);
        if (!line.startsWith('data:')) continue;
        const data = line.slice(5).trim();
        if (!data) continue;
        if (data === '[DONE]') return;
        try { yield JSON.parse(data); } catch { /* skip partial/non-JSON lines */ }
      }
    }
  } finally {
    // Stopped early ([DONE], client hung up or pressed Stop): cancel upstream so it stops spending neurons.
    if (!finished) await reader.cancel().catch(() => {});
    try { reader.releaseLock(); } catch { /* already released */ }
  }
}

// Pulls {text, reasoning} out of one stream event in any Workers AI format.
function eventDelta(j) {
  let text = '';
  let reasoning = '';
  // Some models send BOTH a legacy `response` field and an OpenAI `choices` delta with the
  // same tokens — prefer `choices` so nothing is doubled.
  const ch = j.choices?.[0];
  if (ch) {
    const d = ch.delta || ch.message || {};
    if (typeof d.content === 'string') text += d.content;
    if (typeof d.reasoning_content === 'string') reasoning += d.reasoning_content;
    else if (typeof d.reasoning === 'string') reasoning += d.reasoning;
    if (typeof ch.text === 'string') text += ch.text;
  } else if (typeof j.response === 'string') {
    text += j.response;
  }
  if (j.type === 'response.output_text.delta' && typeof j.delta === 'string') text += j.delta;
  if (/^response\.reasoning(_summary)?_text\.delta$/.test(j.type || '') && typeof j.delta === 'string') reasoning += j.delta;
  return { text, reasoning };
}

// Yields {text, reasoning} deltas from any Workers AI output, then {final, usage}.
export async function* textDeltas(out) {
  if (!(out instanceof ReadableStream)) {
    const r = textOf(out);
    if (r.reasoning) yield { reasoning: r.reasoning };
    if (r.text) yield { text: r.text };
    yield { final: true, usage: r.usage };
    return;
  }
  let usage = null;
  let inThink = null; // null = undecided, true = inside <think>, false = normal text
  let pending = '';
  let trimLead = false; // after </think>, drop blank lines even if they arrive in later chunks
  try {
    for await (const j of parseSSE(out)) {
      usage = j.usage || j.response?.usage || usage;
      const d = eventDelta(j);
      let text = '';
      let reasoning = d.reasoning;
      if (d.text) {
        pending += d.text;
        if (inThink === null) {
          const t = pending.trimStart();
          if (t.length < 7 && '<think>'.startsWith(t)) continue; // wait for more
          inThink = t.startsWith('<think>');
          if (inThink) pending = t.slice(7);
        }
        if (inThink) {
          const end = pending.indexOf('</think>');
          if (end >= 0) {
            reasoning += pending.slice(0, end);
            pending = pending.slice(end + 8);
            inThink = false;
            trimLead = true;
          } else {
            const keep = Math.max(0, pending.length - 8);
            reasoning += pending.slice(0, keep);
            pending = pending.slice(keep);
          }
        }
        if (inThink === false) {
          if (trimLead) {
            pending = pending.replace(/^\s+/, '');
            if (pending) trimLead = false;
          }
          text = pending;
          pending = '';
        }
      }
      if (text || reasoning) yield { text, reasoning };
    }
    if (pending) yield inThink ? { reasoning: pending } : { text: pending };
  } catch (err) {
    yield { error: { message: String(err?.message || err).slice(0, 300) } };
  }
  yield { final: true, usage };
}

function sse(gen, encode) {
  const enc = new TextEncoder();
  const it = gen[Symbol.asyncIterator]();
  const body = new ReadableStream({
    async pull(controller) {
      try {
        for (;;) {
          const { value, done } = await it.next();
          if (done) { controller.enqueue(enc.encode('data: [DONE]\n\n')); controller.close(); return; }
          const s = encode(value);
          if (s) { controller.enqueue(enc.encode(s)); return; }
        }
      } catch (err) {
        controller.enqueue(enc.encode(`data: ${JSON.stringify({ error: { message: String(err?.message || err) } })}\n\n`));
        controller.close();
      }
    },
    cancel() { it.return?.(); },
  });
  return new Response(body, { headers: { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-store', 'x-accel-buffering': 'no' } });
}

export function normUsage(u, openai = false) {
  if (!u) return undefined;
  const prompt = u.prompt_tokens ?? u.input_tokens ?? 0;
  const completion = u.completion_tokens ?? u.output_tokens ?? 0;
  const total = u.total_tokens ?? prompt + completion;
  return openai ? { prompt_tokens: prompt, completion_tokens: completion, total_tokens: total } : { input: prompt, output: completion, total };
}

// ---------------------------------------------------------------- handlers
function pickTextModel(env, requested) {
  const model = findTextModel(requested, defaultTextId(env)) || (isOpenAIName(requested) ? findTextModel(defaultTextId(env)) : null);
  if (!model) throw new HttpError(400, `Unknown text model "${requested}". See /api/models.`, 'unknown_model');
  return model;
}

export async function handleText(request, env, ctx, url, auth, method) {
  const p = await readParams(request, url);
  await rateLimit(env, 'TEXT_LIMITER', request, auth, 1);
  const model = pickTextModel(env, p.model);
  const messages = buildMessages(p);
  const opts = textOptions(p, model);

  if (truthy(p.stream)) {
    const out = await runText(env, ctx, model, messages, opts, true);
    return sse(textDeltas(out), (d) => {
      if (d.error) return `data: ${JSON.stringify({ error: d.error })}\n\n`;
      if (d.final) return d.usage ? `data: ${JSON.stringify({ usage: normUsage(d.usage), model: model.id })}\n\n` : '';
      const msg = { ...(d.text ? { delta: d.text } : {}), ...(d.reasoning ? { reasoning: d.reasoning } : {}) };
      return Object.keys(msg).length ? `data: ${JSON.stringify(msg)}\n\n` : '';
    });
  }

  const out = await runText(env, ctx, model, messages, opts, false);
  const { text, reasoning, usage } = textOf(out);
  const format = String(p.format || (method === 'GET' ? 'text' : 'json')).toLowerCase();
  if (format === 'text' || format === 'plain') {
    return new Response(text, { headers: { 'content-type': 'text/plain; charset=utf-8', 'x-model': model.id, 'cache-control': 'no-store' } });
  }
  return json({ text, reasoning: reasoning || undefined, model: model.id, usage: normUsage(usage), created: now() });
}

export async function handleEnhance(request, env, ctx, url, auth) {
  const p = await readParams(request, url);
  const idea = String(p.prompt ?? p.q ?? '').trim();
  if (!idea) throw new HttpError(400, 'Missing "prompt".', 'missing_prompt');
  await rateLimit(env, 'TEXT_LIMITER', request, auth, 1);
  const model = findTextModel(p.model, env.ENHANCE_MODEL || 'llama-3.3-70b') || findTextModel('llama-3.3-70b');
  const styleHint = Object.hasOwn(STYLES, String(p.style)) && p.style !== 'none' ? `\nPreferred style: ${STYLES[p.style].name}.` : '';
  const out = await runText(env, ctx, model, [
    { role: 'system', content: ENHANCE_SYSTEM },
    { role: 'user', content: `Idea: ${idea.slice(0, 1500)}${styleHint}` },
  ], { max_tokens: model.reasoning ? 1500 : 260, temperature: 0.85 }, false);
  const text = textOf(out).text
    .replace(/^\s*(?:prompt|enhanced prompt|image prompt)\s*:\s*/i, '')
    .replace(/^["'“”]+|["'“”]+$/g, '')
    .trim();
  if (!text) throw new HttpError(502, 'Could not enhance the prompt — try again.', 'empty_response');
  return json({ prompt: text, original: idea, model: model.id });
}

export async function handleChatCompletions(request, env, ctx, url, auth) {
  const p = await readParams(request, url);
  await rateLimit(env, 'TEXT_LIMITER', request, auth, 1);
  const model = findTextModel(p.model) || findTextModel(defaultTextId(env));
  if (!Array.isArray(p.messages) || !p.messages.length) throw new HttpError(400, '"messages" must be a non-empty array.', 'invalid_request_error');
  const messages = buildMessages({ messages: p.messages, system: '' });
  const opts = textOptions(p, model);
  const id = `chatcmpl-${crypto.randomUUID().replace(/-/g, '').slice(0, 24)}`;
  const created = now();

  if (truthy(p.stream)) {
    const out = await runText(env, ctx, model, messages, opts, true);
    const chunk = (delta, finish = null, extra = {}) => `data: ${JSON.stringify({ id, object: 'chat.completion.chunk', created, model: model.id, choices: [{ index: 0, delta, finish_reason: finish }], ...extra })}\n\n`;
    let first = true;
    return sse(textDeltas(out), (d) => {
      if (d.error) return `data: ${JSON.stringify({ error: d.error })}\n\n`;
      const head = first ? chunk({ role: 'assistant', content: '' }) : '';
      first = false;
      return head
        + (d.reasoning ? chunk({ reasoning_content: d.reasoning }) : '')
        + (d.text ? chunk({ content: d.text }) : '')
        + (d.final ? chunk({}, 'stop', d.usage ? { usage: normUsage(d.usage, true) } : {}) : '');
    });
  }

  const out = await runText(env, ctx, model, messages, opts, false);
  const { text, reasoning, usage } = textOf(out);
  const message = { role: 'assistant', content: text, ...(reasoning ? { reasoning_content: reasoning } : {}) };
  return json({ id, object: 'chat.completion', created, model: model.id, choices: [{ index: 0, message, finish_reason: 'stop' }], usage: normUsage(usage, true) });
}
