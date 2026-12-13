import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { handleText, handleEnhance, handleChatCompletions } from '../src/text.js';
import { _resetPoolState } from '../src/pool.js';
import { streamOf, quietConsole, fakeCtx } from './helpers.js';

beforeEach(() => _resetPoolState());

const auth = { valid: false };
const aiEnv = (run) => ({ AI: { run } });
const post = (path, body) => {
  const url = new URL(`https://x.test${path}`);
  return [new Request(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }), url];
};

test('handleText returns JSON text, usage and model for a non-stream call', async () => {
  let input;
  const env = aiEnv(async (m, i) => { input = i; return { response: 'hello', usage: { prompt_tokens: 1, completion_tokens: 2 } }; });
  const [req, url] = post('/api/text', { prompt: 'hi', model: 'llama-3.3-70b' });
  const body = await (await handleText(req, env, fakeCtx(), url, auth, 'POST')).json();
  assert.equal(body.text, 'hello');
  assert.equal(body.model, 'llama-3.3-70b');
  assert.deepEqual(body.usage, { input: 1, output: 2, total: 3 });
  assert.equal(input.messages.at(-1).content, 'hi');
  assert.equal(input.stream, false);
});

test('handleText GET defaults to plain text and adds reasoning_effort for reasoning models', async () => {
  let input;
  const env = aiEnv(async (m, i) => { input = i; return { response: 'plain' }; });
  const url = new URL('https://x.test/api/text?prompt=hi');
  const res = await handleText(new Request(url), env, fakeCtx(), url, auth, 'GET');
  assert.match(res.headers.get('content-type'), /text\/plain/);
  assert.equal(await res.text(), 'plain');
  assert.equal(input.reasoning_effort, 'low');
});

test('handleText retries without reasoning_effort when the model rejects it', async (t) => {
  quietConsole(t);
  const inputs = [];
  const env = aiEnv(async (m, i) => {
    inputs.push(i);
    if (i.reasoning_effort) throw new Error('unknown field reasoning_effort');
    return { response: 'ok' };
  });
  const [req, url] = post('/api/text', { prompt: 'hi' });
  const body = await (await handleText(req, env, fakeCtx(), url, auth, 'POST')).json();
  assert.equal(body.text, 'ok');
  assert.equal(inputs.length, 2);
});

test('handleText rejects unknown models and missing prompts', async () => {
  const env = aiEnv(async () => ({ response: 'x' }));
  let [req, url] = post('/api/text', { prompt: 'hi', model: 'nope' });
  await assert.rejects(handleText(req, env, fakeCtx(), url, auth, 'POST'), (e) => e.code === 'unknown_model');
  [req, url] = post('/api/text', {});
  await assert.rejects(handleText(req, env, fakeCtx(), url, auth, 'POST'), (e) => e.code === 'missing_prompt');
});

test('handleText maps pool exhaustion to 429', async (t) => {
  quietConsole(t);
  const env = aiEnv(async () => { throw Object.assign(new Error('daily free allocation'), { code: 4006 }); });
  const [req, url] = post('/api/text', { prompt: 'hi' });
  await assert.rejects(handleText(req, env, fakeCtx(), url, auth, 'POST'), (e) => e.status === 429);
});

test('handleText streams deltas, usage and [DONE] as SSE', async () => {
  const env = aiEnv(async () => streamOf([
    'data: {"response":"Hel"}\n\n',
    'data: {"response":"lo","usage":{"prompt_tokens":1,"completion_tokens":1}}\n\n',
    'data: [DONE]\n\n',
  ]));
  const [req, url] = post('/api/text', { prompt: 'hi', stream: true, model: 'llama-3.3-70b' });
  const res = await handleText(req, env, fakeCtx(), url, auth, 'POST');
  assert.match(res.headers.get('content-type'), /text\/event-stream/);
  const text = await res.text();
  assert.match(text, /"delta":"Hel"/);
  assert.match(text, /"delta":"lo"/);
  assert.match(text, /"usage":\{"input":1,"output":1,"total":2\}/);
  assert.ok(text.trimEnd().endsWith('data: [DONE]'));
});

test('handleEnhance cleans labels and quotes from the model output', async () => {
  const env = aiEnv(async () => ({ response: 'Prompt: "A glowing fox in a forest"' }));
  const [req, url] = post('/api/enhance', { prompt: ' fox ', style: 'anime' });
  const body = await (await handleEnhance(req, env, fakeCtx(), url, auth)).json();
  assert.equal(body.prompt, 'A glowing fox in a forest');
  assert.equal(body.original, 'fox');
});

test('handleEnhance rejects empty prompts and empty model output', async () => {
  const env = aiEnv(async () => ({ response: '   ' }));
  let [req, url] = post('/api/enhance', {});
  await assert.rejects(handleEnhance(req, env, fakeCtx(), url, auth), (e) => e.code === 'missing_prompt');
  [req, url] = post('/api/enhance', { prompt: 'x' });
  await assert.rejects(handleEnhance(req, env, fakeCtx(), url, auth), (e) => e.status === 502 && e.code === 'empty_response');
});

test('handleChatCompletions returns an OpenAI-shaped completion', async () => {
  const env = aiEnv(async () => ({ choices: [{ message: { content: 'hey' } }], usage: { prompt_tokens: 3, completion_tokens: 4 } }));
  const [req, url] = post('/v1/chat/completions', { model: 'gpt-4o', messages: [{ role: 'user', content: 'yo' }] });
  const body = await (await handleChatCompletions(req, env, fakeCtx(), url, auth)).json();
  assert.equal(body.object, 'chat.completion');
  assert.match(body.id, /^chatcmpl-/);
  assert.equal(body.choices[0].message.content, 'hey');
  assert.deepEqual(body.usage, { prompt_tokens: 3, completion_tokens: 4, total_tokens: 7 });
});

test('handleChatCompletions requires a non-empty messages array', async () => {
  const env = aiEnv(async () => ({}));
  for (const messages of [undefined, [], 'x']) {
    const [req, url] = post('/v1/chat/completions', { messages });
    await assert.rejects(handleChatCompletions(req, env, fakeCtx(), url, auth), (e) => e.code === 'invalid_request_error');
  }
});

test('handleChatCompletions streams chunks ending with a stop chunk and [DONE]', async () => {
  const env = aiEnv(async () => streamOf([
    'data: {"choices":[{"delta":{"content":"Hi"}}]}\n\n',
    'data: {"choices":[{"delta":{"content":"!"}}],"usage":{"prompt_tokens":1,"completion_tokens":2}}\n\n',
    'data: [DONE]\n\n',
  ]));
  const [req, url] = post('/v1/chat/completions', { model: 'llama-3.3-70b', stream: true, messages: [{ role: 'user', content: 'yo' }] });
  const res = await handleChatCompletions(req, env, fakeCtx(), url, auth);
  const text = await res.text();
  assert.match(text, /"role":"assistant"/);
  assert.match(text, /"content":"Hi"/);
  assert.match(text, /"finish_reason":"stop"/);
  assert.match(text, /"total_tokens":3/);
  assert.ok(text.trimEnd().endsWith('data: [DONE]'));
});
