import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildMessages, flattenContent, textOf, parseSSE, textDeltas, normUsage } from '../src/text.js';
import { PRESETS } from '../src/models.js';
import { streamOf, collect } from './helpers.js';

test('buildMessages wraps a prompt with the default chat system message', () => {
  const m = buildMessages({ prompt: ' hi ' });
  assert.deepEqual(m, [{ role: 'system', content: PRESETS.chat.system }, { role: 'user', content: 'hi' }]);
});

test('buildMessages accepts q/input aliases and system/instructions override', () => {
  assert.equal(buildMessages({ q: 'x', system: 'be brief' })[0].content, 'be brief');
  assert.equal(buildMessages({ input: 'x', instructions: 'ins' })[0].content, 'ins');
});

test('buildMessages uses a known preset and ignores unknown presets', () => {
  assert.equal(buildMessages({ prompt: 'x', preset: 'poem' })[0].content, PRESETS.poem.system);
  assert.equal(buildMessages({ prompt: 'x', preset: 'nope' })[0].content, PRESETS.chat.system);
});

test('buildMessages maps developer role to system and filters invalid entries', () => {
  const m = buildMessages({
    messages: [null, 'str', { role: 'bogus', content: 'x' }, { role: 'developer', content: 'dev' }, { role: 'user', content: '' }, { role: 'user', content: 'hello' }],
  });
  assert.deepEqual(m, [{ role: 'system', content: 'dev' }, { role: 'user', content: 'hello' }]);
});

test('buildMessages does not add a default system when messages are given', () => {
  assert.deepEqual(buildMessages({ messages: [{ role: 'user', content: 'a' }] }), [{ role: 'user', content: 'a' }]);
});

test('buildMessages flattens array content parts', () => {
  const m = buildMessages({ messages: [{ role: 'user', content: [{ type: 'text', text: 'a' }, 'b'] }] });
  assert.equal(m[0].content, 'a\nb');
  assert.equal(flattenContent(null), '');
  assert.equal(flattenContent(5), '5');
});

test('buildMessages throws on missing prompt and oversized conversations', () => {
  assert.throws(() => buildMessages({}), (e) => e.code === 'missing_prompt' && e.status === 400);
  assert.throws(() => buildMessages({ prompt: '  ' }), (e) => e.code === 'missing_prompt');
  assert.throws(() => buildMessages({ prompt: 'x'.repeat(120001) }), (e) => e.code === 'prompt_too_long');
});

test('buildMessages truncates the system prompt to 8000 chars', () => {
  assert.equal(buildMessages({ prompt: 'x', system: 's'.repeat(9000) })[0].content.length, 8000);
});

test('textOf splits <think> blocks from string and response outputs', () => {
  const r = textOf('<think> pondering </think>\n\nAnswer ');
  assert.equal(r.text, 'Answer');
  assert.equal(r.reasoning, 'pondering');
  assert.equal(textOf({ response: 'plain ' }).text, 'plain');
});

test('textOf handles OpenAI choices, reasoning content, and usage', () => {
  const r = textOf({ choices: [{ message: { content: 'ans', reasoning_content: 'why' } }], usage: { total_tokens: 3 } });
  assert.deepEqual(r, { text: 'ans', reasoning: 'why', usage: { total_tokens: 3 } });
});

test('textOf handles the responses-API output array and output_text', () => {
  const r = textOf({ output: [
    { type: 'reasoning', summary: [{ text: 'thought' }] },
    { type: 'message', content: [{ type: 'output_text', text: 'done' }] },
  ] });
  assert.equal(r.text, 'done');
  assert.equal(r.reasoning, 'thought');
  assert.equal(textOf({ output_text: 'ot' }).text, 'ot');
  assert.equal(textOf({}).text, '');
});

test('parseSSE yields JSON events, skips junk, and stops at [DONE]', async () => {
  const s = streamOf(['data: {"a":1}\n', ': comment\n', 'data: not-json\r\n', 'data: {"b"', ':2}\n\ndata: [DONE]\n', 'data: {"c":3}\n']);
  assert.deepEqual(await collect(parseSSE(s)), [{ a: 1 }, { b: 2 }]);
});

test('textDeltas streams OpenAI choices[0].delta.content and final usage', async () => {
  const s = streamOf([
    'data: {"choices":[{"delta":{"content":"Hel"}}]}\n\n',
    'data: {"choices":[{"delta":{"content":"lo"}}],"usage":{"prompt_tokens":1,"completion_tokens":2}}\n\n',
    'data: [DONE]\n\n',
  ]);
  const out = await collect(textDeltas(s));
  assert.equal(out.map((d) => d.text || '').join(''), 'Hello');
  assert.deepEqual(out.at(-1), { final: true, usage: { prompt_tokens: 1, completion_tokens: 2 } });
});

test('textDeltas streams the legacy {response} shape', async () => {
  const s = streamOf(['data: {"response":"foo"}\n\n', 'data: {"response":" bar"}\n\n', 'data: [DONE]\n\n']);
  const out = await collect(textDeltas(s));
  assert.equal(out.map((d) => d.text || '').join(''), 'foo bar');
  assert.equal(out.at(-1).final, true);
});

test('textDeltas does not double text when both choices and response are present', async () => {
  const s = streamOf(['data: {"response":"hi","choices":[{"delta":{"content":"hi"}}]}\n\n']);
  const out = await collect(textDeltas(s));
  assert.equal(out.map((d) => d.text || '').join(''), 'hi');
});

test('textDeltas separates <think> reasoning from text when </think> and answer share a chunk', async () => {
  const ev = (c) => `data: ${JSON.stringify({ response: c })}\n\n`;
  const out = await collect(textDeltas(streamOf([ev('<th'), ev('ink>deep thou'), ev('ght</think>\n\nAnswer')])));
  assert.equal(out.map((d) => d.reasoning || '').join(''), 'deep thought');
  assert.equal(out.map((d) => d.text || '').join(''), 'Answer');
});

// BUG (src/text.js ~line 168): whitespace after </think> is only trimmed within the same chunk,
// so a blank line arriving in the next chunk leaks into the visible text.
test('textDeltas trims whitespace after </think> even when it arrives in a later chunk', async () => {
  const ev = (c) => `data: ${JSON.stringify({ response: c })}\n\n`;
  const out = await collect(textDeltas(streamOf([ev('<th'), ev('ink>deep thou'), ev('ght</think>'), ev('\n\nAnswer')])));
  assert.equal(out.map((d) => d.reasoning || '').join(''), 'deep thought');
  assert.equal(out.map((d) => d.text || '').join(''), 'Answer');
});

test('textDeltas emits reasoning_content deltas', async () => {
  const s = streamOf(['data: {"choices":[{"delta":{"reasoning_content":"hmm"}}]}\n\n']);
  const out = await collect(textDeltas(s));
  assert.equal(out[0].reasoning, 'hmm');
});

test('textDeltas flushes a pending short prefix when the stream ends', async () => {
  const out = await collect(textDeltas(streamOf(['data: {"response":"<t"}\n\n'])));
  assert.equal(out.map((d) => d.text || '').join(''), '<t');
});

test('textDeltas wraps non-stream output as reasoning, text, final', async () => {
  const out = await collect(textDeltas({ choices: [{ message: { content: 'a', reasoning: 'r' } }], usage: { total_tokens: 1 } }));
  assert.deepEqual(out, [{ reasoning: 'r' }, { text: 'a' }, { final: true, usage: { total_tokens: 1 } }]);
});

test('textDeltas reports stream errors as an error event', async () => {
  const bad = new ReadableStream({ start(c) { c.error(new Error('boom')); } });
  const out = await collect(textDeltas(bad));
  assert.equal(out[0].error.message, 'boom');
  assert.equal(out.at(-1).final, true);
});

test('normUsage normalises both shapes', () => {
  assert.equal(normUsage(null), undefined);
  assert.deepEqual(normUsage({ prompt_tokens: 2, completion_tokens: 3 }), { input: 2, output: 3, total: 5 });
  assert.deepEqual(normUsage({ input_tokens: 2, output_tokens: 3, total_tokens: 9 }, true), { prompt_tokens: 2, completion_tokens: 3, total_tokens: 9 });
  assert.deepEqual(normUsage({}), { input: 0, output: 0, total: 0 });
});
