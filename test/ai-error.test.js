import { test } from 'node:test';
import assert from 'node:assert/strict';
import { aiError } from '../src/ai-error.js';
import { HttpError } from '../src/http.js';
import { PoolError } from '../src/pool.js';
import { quietConsole } from './helpers.js';

test('passes HttpError through unchanged', () => {
  const e = new HttpError(418, 'tea', 'teapot');
  assert.equal(aiError(e, 'm'), e);
});

test('PoolError exhausted maps to 429 quota_exceeded with reset time', () => {
  const e = aiError(new PoolError('exhausted', 'x'), 'm');
  assert.equal(e.status, 429);
  assert.equal(e.code, 'quota_exceeded');
  assert.match(e.message, /00:00 UTC \(in (\d+h )?\d+m\)/);
});

test('PoolError busy maps to 503 model_busy', () => {
  const e = aiError(new PoolError('busy', 'x'), 'm');
  assert.equal(e.status, 503);
  assert.equal(e.code, 'model_busy');
});

test('PoolError empty maps to 503 no_engines', () => {
  const e = aiError(new PoolError('empty', 'x'), 'm');
  assert.equal(e.status, 503);
  assert.equal(e.code, 'no_engines');
});

test('upstream failures map to specific codes', (t) => {
  quietConsole(t);
  const cases = [
    [new Error('NSFW content flagged'), 400, 'content_blocked'],
    [Object.assign(new Error('gone'), { status: 410 }), 400, 'unknown_model'],
    [new Error('model is deprecated'), 400, 'unknown_model'],
    [Object.assign(new Error('AiError: bad thing'), { code: 5006 }), 400, 'invalid_input'],
    [new Error('required properties missing'), 400, 'invalid_input'],
    [Object.assign(new Error('x'), { code: 5007 }), 400, 'unknown_model'],
    [new Error('no such model'), 400, 'unknown_model'],
    [new Error('requires a paid plan'), 402, 'requires_paid_plan'],
    [new Error('kaboom'), 502, 'upstream_error'],
  ];
  for (const [err, status, code] of cases) {
    const out = aiError(err, 'model-x');
    assert.equal(out.status, status, err.message);
    assert.equal(out.code, code, err.message);
  }
});

test('invalid_input strips the error prefix', (t) => {
  quietConsole(t);
  const out = aiError(Object.assign(new Error('AiError: width must be small'), { code: 5006 }), 'm');
  assert.equal(out.message, 'The model rejected these settings: width must be small');
});

test('handles null and string errors', (t) => {
  quietConsole(t);
  assert.equal(aiError(null, 'm').code, 'upstream_error');
  assert.match(aiError('plain string', 'm').message, /plain string/);
});

test('upstream_error message is truncated', (t) => {
  quietConsole(t);
  const out = aiError(new Error('z'.repeat(1000)), 'm');
  assert.ok(out.message.length < 260);
});
