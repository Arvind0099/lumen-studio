import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  listEngines, classifyFailure, orderEngines, withEngines, engineStatus, utcDay, nextUtcMidnight,
  PoolError, _resetPoolState, callModel,
} from '../src/pool.js';
import { ACCT, ACCT2, quietConsole, fakeCtx } from './helpers.js';

const binding = { AI: { run: async () => 'ok' } };
const two = { ...binding, CF_IMAGE_1: `acc1:${ACCT}`, CF_IMAGE_1_TOKEN: 'tok1' };

beforeEach(() => {
  _resetPoolState();
});

const err = (props, msg = 'x') => Object.assign(new Error(msg), props);

test('listEngines puts binding first then REST engines in order', () => {
  const env = { ...binding, CF_IMAGE_2: `second:${ACCT2}`, CF_IMAGE_2_TOKEN: 't2', CF_IMAGE_1: `first:${ACCT}`, CF_IMAGE_1_TOKEN: 't1' };
  const list = listEngines(env);
  assert.deepEqual(list.map((e) => e.id), ['binding', 'acct-1', 'acct-2']);
  assert.equal(list[1].label, 'first');
  assert.equal(list[1].accountId, ACCT);
  assert.equal(list[2].token, 't2');
});

test('listEngines skips invalid account ids and missing tokens', (t) => {
  quietConsole(t);
  const env = {
    CF_IMAGE_1: 'bad:notahexid', CF_IMAGE_1_TOKEN: 't',
    CF_IMAGE_2: `ok:${ACCT}`,
    CF_IMAGE_3: `ok:${ACCT}`, CF_IMAGE_3_TOKEN: 't3',
  };
  assert.deepEqual(listEngines(env).map((e) => e.id), ['acct-3']);
});

test('listEngines accepts a bare account id and generates a label', () => {
  const [e] = listEngines({ CF_IMAGE_1: ACCT, CF_IMAGE_1_TOKEN: 't' });
  assert.equal(e.label, 'account-1');
});

test('listEngines returns empty when nothing configured', () => {
  assert.deepEqual(listEngines({}), []);
});

test('classifyFailure detects quota', () => {
  assert.equal(classifyFailure(err({ code: 4006 })), 'quota');
  assert.equal(classifyFailure(new Error('you used your daily free allocation')), 'quota');
  assert.equal(classifyFailure(new Error('exceeded free allocation of 10,000 neurons')), 'quota');
});

test('classifyFailure detects auth', () => {
  assert.equal(classifyFailure(err({ status: 401 })), 'auth');
  assert.equal(classifyFailure(err({ status: 403 })), 'auth');
  assert.equal(classifyFailure(err({ code: 10000 })), 'auth');
  assert.equal(classifyFailure(new Error('Authentication error')), 'auth');
});

test('classifyFailure detects busy', () => {
  assert.equal(classifyFailure(err({ status: 429 })), 'busy');
  assert.equal(classifyFailure(err({ status: 503 })), 'busy');
  assert.equal(classifyFailure(new TypeError('fetch failed')), 'busy');
  assert.equal(classifyFailure(err({ name: 'AbortError' })), 'busy');
  assert.equal(classifyFailure(err({ name: 'TimeoutError' })), 'busy');
  assert.equal(classifyFailure(err({ code: 3040 })), 'busy');
  assert.equal(classifyFailure(new Error('No capacity available')), 'busy');
});

test('classifyFailure returns fatal for other errors and null', () => {
  assert.equal(classifyFailure(err({ status: 400 }, 'bad prompt')), 'fatal');
  assert.equal(classifyFailure(null), 'fatal');
  assert.equal(classifyFailure(undefined), 'fatal');
});

test('quota takes precedence over 429 status', () => {
  assert.equal(classifyFailure(err({ status: 429, code: 4006 })), 'quota');
});

test('orderEngines rotates the starting engine between calls', () => {
  const engines = [{ id: 'a' }, { id: 'b' }, { id: 'c' }];
  const firsts = [0, 1, 2, 3].map(() => orderEngines(engines)[0].id);
  assert.deepEqual(firsts, ['a', 'b', 'c', 'a']);
  assert.equal(orderEngines(engines).length, 3);
  assert.deepEqual(orderEngines([]), []);
});

test('withEngines throws empty PoolError with no engines', async () => {
  await assert.rejects(withEngines({}, null, async () => 1), (e) => e instanceof PoolError && e.kind === 'empty');
});

test('withEngines returns value, engine and 1-based engineNo', async () => {
  const r = await withEngines(binding, null, async (e) => `ran-${e.id}`);
  assert.equal(r.value, 'ran-binding');
  assert.equal(r.engineNo, 1);
});

test('quota error on engine 1 fails over to engine 2', async (t) => {
  quietConsole(t);
  const calls = [];
  const r = await withEngines(two, fakeCtx(), async (e) => {
    calls.push(e.id);
    if (e.id === 'binding') throw err({ code: 4006 }, 'daily free allocation');
    return 'from-rest';
  });
  assert.equal(r.value, 'from-rest');
  assert.equal(r.engineNo, 2);
});

test('quota-blocked engine is skipped on later calls', async (t) => {
  quietConsole(t);
  await withEngines(two, fakeCtx(), async (e) => {
    if (e.id === 'binding') throw err({ code: 4006 });
    return 1;
  });
  const seen = [];
  for (let i = 0; i < 3; i++) await withEngines(two, null, async (e) => { seen.push(e.id); return 1; });
  assert.deepEqual([...new Set(seen)], ['acct-1']);
});

test('all engines out of quota throws exhausted, and stays exhausted', async (t) => {
  quietConsole(t);
  await assert.rejects(
    withEngines(two, fakeCtx(), async () => { throw err({ code: 4006 }); }),
    (e) => e instanceof PoolError && e.kind === 'exhausted' && e.resetAt > Date.now(),
  );
  await assert.rejects(withEngines(two, null, async () => 1), (e) => e.kind === 'exhausted');
});

test('all engines failing auth throws busy, not exhausted', async (t) => {
  quietConsole(t);
  await assert.rejects(
    withEngines(two, fakeCtx(), async () => { throw err({ status: 401 }, 'Authentication error'); }),
    (e) => e instanceof PoolError && e.kind === 'busy',
  );
  // Both engines are now in auth cooldown; that is "unavailable", not "used today's allocation".
  await assert.rejects(withEngines(two, null, async () => 1), (e) => e.kind === 'busy');
});

test('mix of quota and busy throws busy', async (t) => {
  quietConsole(t);
  await assert.rejects(
    withEngines(two, fakeCtx(), async (e) => {
      throw e.id === 'binding' ? err({ code: 4006 }) : err({ status: 503 }, 'upstream down');
    }),
    (e) => e instanceof PoolError && e.kind === 'busy',
  );
});

test('all busy throws busy', async (t) => {
  quietConsole(t);
  await assert.rejects(withEngines(two, null, async () => { throw err({ status: 500 }); }), (e) => e.kind === 'busy');
});

test('fatal errors are rethrown immediately without trying other engines', async () => {
  let calls = 0;
  const boom = err({ status: 400 }, 'bad input');
  await assert.rejects(withEngines(two, null, async () => { calls++; throw boom; }), (e) => e === boom);
  assert.equal(calls, 1);
});

test('auth failure marks engines unavailable', async (t) => {
  quietConsole(t);
  await assert.rejects(
    withEngines(two, null, async () => { throw err({ status: 401 }); }),
    (e) => e instanceof PoolError,
  );
  const st = await engineStatus(two);
  assert.deepEqual(st.engines.map((e) => e.state), ['unavailable', 'unavailable']);
});

test('quota block is persisted to KV through ctx.waitUntil', async (t) => {
  quietConsole(t);
  const puts = [];
  const kv = { get: async () => null, put: async (k, v, o) => { puts.push({ k, v: JSON.parse(v), o }); } };
  const ctx = fakeCtx();
  await withEngines({ ...two, POOL_STATE: kv }, ctx, async (e) => {
    if (e.id === 'binding') throw err({ code: 4006 });
    return 1;
  });
  await Promise.all(ctx.pending);
  assert.equal(puts.length, 1);
  assert.equal(puts[0].k, `blocked:${utcDay()}`);
  assert.ok(puts[0].v.binding > Date.now());
  assert.ok(puts[0].o.expirationTtl >= 60);
});

test('shared KV state blocks engines in a fresh isolate', async () => {
  const kv = { get: async () => ({ binding: Date.now() + 3600_000 }), put: async () => {} };
  const seen = [];
  await withEngines({ ...two, POOL_STATE: kv }, null, async (e) => { seen.push(e.id); return 1; });
  assert.deepEqual(seen, ['acct-1']);
});

test('KV read failure is tolerated', async (t) => {
  quietConsole(t);
  const kv = { get: async () => { throw new Error('kv down'); }, put: async () => {} };
  const r = await withEngines({ ...binding, POOL_STATE: kv }, null, async () => 'fine');
  assert.equal(r.value, 'fine');
});

test('engineStatus reports ready engines without leaking secrets', async () => {
  const st = await engineStatus(two);
  assert.equal(st.total, 2);
  assert.equal(st.ready, 2);
  assert.deepEqual(st.engines.map((e) => e.name), ['Engine 1', 'Engine 2']);
  assert.ok(!JSON.stringify(st).includes('tok1'));
  assert.ok(!JSON.stringify(st).includes(ACCT));
  assert.equal(st.resetsAt, new Date(nextUtcMidnight()).toISOString());
});

test('engineStatus marks quota-blocked engines as resting', async (t) => {
  quietConsole(t);
  await withEngines(two, null, async () => { throw err({ code: 4006 }); }).catch(() => {});
  const st = await engineStatus(two);
  assert.ok(st.engines.every((e) => e.state === 'resting' && e.until));
  assert.equal(st.ready, 0);
});

test('utcDay formats ISO date and nextUtcMidnight is the following midnight', () => {
  const t = Date.UTC(2026, 11, 31, 23, 59, 59);
  assert.equal(utcDay(t), '2026-12-31');
  assert.equal(nextUtcMidnight(t), Date.UTC(2027, 0, 1));
  assert.equal(nextUtcMidnight(Date.UTC(2026, 0, 1)), Date.UTC(2026, 0, 2));
});

test('callModel on binding passes JSON input to AI.run', async () => {
  let got;
  const env = { AI: { run: async (m, i) => { got = [m, i]; return 'r'; } } };
  const out = await callModel(env, { kind: 'binding' }, 'model-a', { json: { prompt: 'p' } });
  assert.equal(out, 'r');
  assert.deepEqual(got, ['model-a', { prompt: 'p' }]);
});

test('callModel on binding packs form payload as multipart', async () => {
  let got;
  const env = { AI: { run: async (m, i) => { got = i; return 'r'; } } };
  await callModel(env, { kind: 'binding' }, 'm', { form: { prompt: 'p', seed: undefined, width: 512 } });
  assert.match(got.multipart.contentType, /^multipart\/form-data/);
  const text = await new Response(got.multipart.body).text();
  assert.match(text, /name="prompt"/);
  assert.match(text, /name="width"/);
  assert.doesNotMatch(text, /name="seed"/);
});

test('callModel REST path returns image bytes, result JSON and maps errors', async (t) => {
  const orig = globalThis.fetch;
  t.after(() => { globalThis.fetch = orig; });
  const engine = { kind: 'rest', accountId: ACCT, token: 'tk' };
  let seenReq;
  globalThis.fetch = async (url, init) => { seenReq = { url, init }; return new Response(new Uint8Array([1, 2, 3]), { headers: { 'content-type': 'image/png' } }); };
  const bytes = await callModel({}, engine, '@cf/m', { json: { a: 1 } });
  assert.deepEqual([...bytes], [1, 2, 3]);
  assert.match(seenReq.url, new RegExp(`${ACCT}/ai/run/@cf/m$`));
  assert.equal(seenReq.init.headers.authorization, 'Bearer tk');

  globalThis.fetch = async () => Response.json({ success: true, result: { response: 'hi' } });
  assert.deepEqual(await callModel({}, engine, 'm', { json: {} }), { response: 'hi' });

  globalThis.fetch = async () => Response.json({ success: false, errors: [{ code: 4006, message: 'AiError: daily free allocation' }] }, { status: 429 });
  await assert.rejects(callModel({}, engine, 'm', { json: {} }), (e) => e.status === 429 && e.code === 4006 && !/^AiError/.test(e.message));
});
