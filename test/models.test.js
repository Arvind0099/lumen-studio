import { test } from 'node:test';
import assert from 'node:assert/strict';
import { catalog, findImageModel, findTextModel, isOpenAIName, defaultImageId, defaultTextId, availableImageModels } from '../src/models.js';

const azureEnv = { AZURE_FLUX_URL: 'https://az.test/x', AZURE_FLUX_KEY: 'k' };

test('catalog omits flux-2-pro without Azure config', () => {
  assert.ok(!catalog({}).image.some((m) => m.id === 'flux-2-pro'));
});

test('catalog omits flux-2-pro when only one Azure var is set', () => {
  assert.ok(!catalog({ AZURE_FLUX_URL: 'https://az.test' }).image.some((m) => m.id === 'flux-2-pro'));
  assert.ok(!catalog({ AZURE_FLUX_KEY: 'k' }).image.some((m) => m.id === 'flux-2-pro'));
  assert.ok(!catalog({ AZURE_FLUX_URL: '  ', AZURE_FLUX_KEY: 'k' }).image.some((m) => m.id === 'flux-2-pro'));
});

test('catalog lists flux-2-pro when both Azure vars are set', () => {
  const pro = catalog(azureEnv).image.find((m) => m.id === 'flux-2-pro');
  assert.ok(pro);
  assert.equal(pro.paid, true);
  assert.equal(pro.cost, null);
});

test('catalog exposes defaults, aspects, styles and presets', () => {
  const c = catalog({});
  assert.deepEqual(c.defaults, { image: 'flux-2-klein-4b', text: 'gpt-oss-120b' });
  assert.deepEqual(c.aspects['16:9'], { width: 1344, height: 768 });
  assert.equal(c.styles.anime, 'Anime');
  assert.ok(c.presets.chat);
  assert.ok(c.text.length > 0 && c.ideas.length > 0);
  assert.equal(c.image[0].model.startsWith('@cf/'), true);
});

test('findImageModel resolves by short id, raw id and fallback', () => {
  assert.equal(findImageModel({}, 'flux-schnell').kind, 'flux1');
  assert.equal(findImageModel({}, '@cf/black-forest-labs/flux-1-schnell').id, 'flux-schnell');
  assert.equal(findImageModel({}, undefined, 'phoenix').id, 'phoenix');
  assert.equal(findImageModel({}, 'nope'), null);
});

test('findImageModel hides Azure model unless configured', () => {
  assert.equal(findImageModel({}, 'flux-2-pro'), null);
  assert.equal(findImageModel(azureEnv, 'flux-2-pro').kind, 'azure');
});

test('findImageModel synthesises unknown @cf ids with guessed kind', () => {
  assert.equal(findImageModel({}, '@cf/x/flux-2-foo').kind, 'flux2');
  assert.equal(findImageModel({}, '@cf/x/flux-1-foo').kind, 'flux1');
  assert.equal(findImageModel({}, '@cf/leonardo/new').kind, 'leonardo');
  assert.equal(findImageModel({}, '@cf/x/other').kind, 'generic');
});

test('raw @cf ids that could escape the REST path are rejected', () => {
  const bad = ['@cf/../../user/tokens/verify', '@cf/a/b/../../c', '@cf/a/b?x=1', '@cf/a/b#frag', '@cf/a', '@cf//b', '@cf/a/b/c', '@cf/a/..b'];
  for (const id of bad) {
    assert.equal(findImageModel({}, id), null, id);
    assert.equal(findTextModel(id), null, id);
  }
  assert.equal(findTextModel('@cf/meta/llama-3.1-8b-instruct').model, '@cf/meta/llama-3.1-8b-instruct');
});

test('findTextModel resolves ids, raw @cf ids and rejects unknown', () => {
  assert.equal(findTextModel('llama-3.3-70b').model, '@cf/meta/llama-3.3-70b-instruct-fp8-fast');
  assert.equal(findTextModel(undefined, 'gpt-oss-20b').id, 'gpt-oss-20b');
  assert.deepEqual(findTextModel('@cf/a/b'), { id: '@cf/a/b', model: '@cf/a/b', name: '@cf/a/b' });
  assert.equal(findTextModel('gpt-4'), null);
});

test('isOpenAIName recognises OpenAI-style names', () => {
  for (const n of ['gpt-4o-mini', 'dall-e-3', 'o1', 'gpt-image-1']) assert.equal(isOpenAIName(n), true);
  for (const n of ['flux-schnell', undefined, 42]) assert.equal(isOpenAIName(n), false);
});

test('default ids honour env overrides and ignore invalid ones', () => {
  assert.equal(defaultImageId({ DEFAULT_IMAGE_MODEL: 'phoenix' }), 'phoenix');
  assert.equal(defaultImageId({ DEFAULT_IMAGE_MODEL: 'bogus' }), 'flux-2-klein-4b');
  assert.equal(defaultTextId({ DEFAULT_TEXT_MODEL: 'gpt-oss-20b' }), 'gpt-oss-20b');
  assert.equal(defaultTextId({ DEFAULT_TEXT_MODEL: 'bogus' }), 'gpt-oss-120b');
  assert.equal(availableImageModels({}).some((m) => m.kind === 'azure'), false);
});
