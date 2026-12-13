// Model registry, styles, aspect ratios and writing presets.
// Short ids ("flux-2-klein-4b") are what the UI and API use; any raw "@cf/..." id also works.
import { azureConfigured } from './azure.js';

// `cost` ≈ Workers AI neurons per ~1-megapixel image at default steps (each engine gets 10,000 a day).
export const IMAGE_MODELS = [
  {
    id: 'flux-2-klein-4b', model: '@cf/black-forest-labs/flux-2-klein-4b', kind: 'flux2',
    name: 'FLUX.2 Klein 4B', tag: 'Fast · sharp', speed: 'fast', steps: { def: 4, max: 4 }, sizes: true, seed: true, negative: false, guidance: false, cost: 105,
  },
  {
    id: 'flux-schnell', model: '@cf/black-forest-labs/flux-1-schnell', kind: 'flux1',
    name: 'FLUX.1 Schnell', tag: 'Quick drafts · square only', speed: 'fast', steps: { def: 4, max: 8 }, sizes: false, seed: false, negative: false, guidance: false, cost: 175,
  },
  {
    id: 'flux-2-klein-9b', model: '@cf/black-forest-labs/flux-2-klein-9b', kind: 'flux2',
    name: 'FLUX.2 Klein 9B', tag: 'More detail', speed: 'medium', steps: { def: 4, max: 4 }, sizes: true, seed: true, negative: false, guidance: false, cost: 260,
  },
  {
    id: 'flux-2-pro', model: 'azure/flux-2-pro', kind: 'azure',
    name: 'FLUX.2 Pro', tag: 'Best quality · Azure', speed: 'medium', steps: null, sizes: true, seed: true, negative: false, guidance: false, premium: true, paid: true,
  },
  {
    id: 'flux-2-dev', model: '@cf/black-forest-labs/flux-2-dev', kind: 'flux2',
    name: 'FLUX.2 Dev', tag: 'Fine detail · costly', speed: 'slow', steps: { def: 20, max: 50 }, sizes: true, seed: true, negative: false, guidance: true, premium: true, cost: 3000,
  },
  {
    id: 'phoenix', model: '@cf/leonardo/phoenix-1.0', kind: 'leonardo',
    name: 'Leonardo Phoenix 1.0', tag: 'Great with text · costly', speed: 'medium', steps: { def: 25, max: 50 }, sizes: true, seed: true, negative: true, guidance: true, premium: true, cost: 2400,
  },
  {
    id: 'lucid-origin', model: '@cf/leonardo/lucid-origin', kind: 'leonardo',
    name: 'Leonardo Lucid Origin', tag: 'Vivid colour · costly', speed: 'medium', steps: { def: 25, max: 40 }, sizes: true, seed: true, negative: false, guidance: true, premium: true, cost: 2850,
  },
];

export const TEXT_MODELS = [
  { id: 'gpt-oss-120b', model: '@cf/openai/gpt-oss-120b', name: 'GPT-OSS 120B', tag: 'Smart · default', reasoning: true },
  { id: 'llama-3.3-70b', model: '@cf/meta/llama-3.3-70b-instruct-fp8-fast', name: 'Llama 3.3 70B', tag: 'Creative writing' },
  { id: 'mistral-small-3.1', model: '@cf/mistralai/mistral-small-3.1-24b-instruct', name: 'Mistral Small 3.1', tag: 'Quick · balanced' },
  { id: 'gpt-oss-20b', model: '@cf/openai/gpt-oss-20b', name: 'GPT-OSS 20B', tag: 'Fast reasoning', reasoning: true },
  { id: 'glm-4.7-flash', model: '@cf/zai-org/glm-4.7-flash', name: 'GLM 4.7 Flash', tag: 'Multilingual', reasoning: true },
  { id: 'gemma-4-26b', model: '@cf/google/gemma-4-26b-a4b-it', name: 'Gemma 4 26B', tag: 'Deep thinker · slower', reasoning: true },
  { id: 'llama-4-scout', model: '@cf/meta/llama-4-scout-17b-16e-instruct', name: 'Llama 4 Scout', tag: 'Long context' },
];

// width × height per aspect ratio (multiples of 16, ~1 megapixel)
export const ASPECTS = {
  '1:1': [1024, 1024],
  '4:5': [896, 1120],
  '3:4': [832, 1088],
  '2:3': [832, 1216],
  '9:16': [768, 1344],
  '4:3': [1088, 832],
  '3:2': [1216, 832],
  '16:9': [1344, 768],
};

export const STYLES = {
  none: { name: 'No style', suffix: '' },
  cinematic: { name: 'Cinematic', suffix: 'cinematic film still, dramatic volumetric lighting, shallow depth of field, anamorphic lens, rich color grading' },
  photo: { name: 'Photo', suffix: 'ultra realistic photograph, 85mm lens, natural light, high detail, sharp focus' },
  anime: { name: 'Anime', suffix: 'anime illustration, clean line art, vibrant cel shading, expressive, highly detailed background' },
  watercolor: { name: 'Watercolor', suffix: 'soft watercolor painting, delicate washes, paper texture, gentle bleeding edges' },
  oil: { name: 'Oil paint', suffix: 'classical oil painting, visible brush strokes, impasto texture, chiaroscuro lighting' },
  render3d: { name: '3D render', suffix: 'octane 3d render, soft global illumination, subsurface scattering, studio lighting, high detail' },
  pixel: { name: 'Pixel art', suffix: '16-bit pixel art, crisp pixels, limited palette, retro game aesthetic' },
  neon: { name: 'Neon noir', suffix: 'neon noir, rain-soaked streets, glowing signage, moody cyan and magenta lighting' },
  fantasy: { name: 'Fantasy', suffix: 'epic fantasy concept art, intricate details, ethereal atmosphere, matte painting' },
  isometric: { name: 'Isometric', suffix: 'isometric diorama, tiny detailed world, soft pastel colors, tilt-shift' },
  sketch: { name: 'Ink sketch', suffix: 'detailed ink sketch, cross-hatching, black ink on cream paper' },
};

export const PRESETS = {
  chat: {
    name: 'Chat',
    system: 'You are Lumen, a warm, concise and genuinely helpful assistant. Answer clearly. Use short paragraphs and lists where they help.',
  },
  story: {
    name: 'Story',
    system: 'You are an award-winning fiction writer. Write vivid, original prose with strong sensory detail, natural dialogue and a satisfying arc. Do not add a preamble — start with the story itself.',
  },
  poem: {
    name: 'Poem',
    system: 'You are a gifted poet. Write an original, evocative poem with fresh imagery and a strong sense of rhythm. Return only the poem, with an optional short title.',
  },
  'image-prompt': {
    name: 'Image prompt',
    system: 'You write prompts for text-to-image models. Turn the user idea into ONE rich, specific prompt (40-80 words): subject, setting, composition, lighting, mood, colour palette, medium/style and camera or art details. Output only the prompt text — no quotes, labels or commentary.',
  },
  character: {
    name: 'Character',
    system: 'You design memorable characters. Given an idea, produce: Name, Look (vivid visual description), Personality, Backstory (3-4 sentences), a signature quote, and one secret. Use short headed sections.',
  },
  summarize: {
    name: 'Summarize',
    system: 'Summarize the user text faithfully. Start with a one-sentence TL;DR, then 3-6 bullet points with the key facts. Do not invent anything.',
  },
  rewrite: {
    name: 'Rewrite',
    system: 'Rewrite the user text to be clearer, more engaging and well structured while keeping its meaning and language. Return only the rewritten text.',
  },
};

export const ENHANCE_SYSTEM = PRESETS['image-prompt'].system;

export const SURPRISE_PROMPTS = [
  'a lighthouse made of stacked teacups on a cliff at golden hour, waves of milk crashing below',
  'a fox librarian in a velvet waistcoat sorting glowing books in an endless spiral library',
  'a tiny floating island with a cherry blossom tree and a waterfall that falls into the clouds',
  'an astronaut kneeling in a field of bioluminescent flowers on an alien planet, two moons rising',
  'a retro diner on Mars at night, neon signs, red dust, a robot waitress pouring coffee',
  'a koi pond seen from above, koi made of stained glass, autumn leaves on the water',
  'a steampunk hot air balloon festival over Venice canals at dawn',
  'a cozy treehouse cafe in a giant mushroom forest, warm lanterns, rainy evening',
  'a majestic snow leopard made of swirling galaxies, standing on a mountain ridge',
  'a paper origami city unfolding from an open book, soft morning light',
  'a vintage train crossing a glass bridge over a turquoise fjord, morning mist',
  'a street food stall in Old Delhi at night, steam rising, warm bulbs, bustling crowd',
];

const DEFAULT_IMAGE = 'flux-2-klein-4b';
const DEFAULT_TEXT = 'gpt-oss-120b';

function guessImageKind(model) {
  if (model.includes('flux-2')) return 'flux2';
  if (model.includes('flux-1')) return 'flux1';
  if (model.includes('leonardo')) return 'leonardo';
  return 'generic';
}

export function availableImageModels(env) {
  return IMAGE_MODELS.filter((m) => m.kind !== 'azure' || azureConfigured(env));
}

// Raw Workers AI ids are allowed, but only in the strict "@cf/vendor/name" form: they are placed into
// the REST URL path, so "..", "?", "#" or extra segments must never get through.
const CF_MODEL_ID = /^@cf\/[a-z0-9][a-z0-9._-]{0,63}\/[a-z0-9][a-z0-9._-]{0,127}$/i;
export const isRawModelId = (id) => CF_MODEL_ID.test(id) && !id.includes('..');

export function findImageModel(env, id, fallback) {
  const want = String(id || fallback || '').trim();
  const known = availableImageModels(env).find((m) => m.id === want || m.model === want);
  if (known) return known;
  if (!isRawModelId(want)) return null;
  return { id: want, model: want, kind: guessImageKind(want), name: want, steps: { def: 4, max: 50 }, sizes: true, seed: true, negative: true, guidance: true };
}

export function findTextModel(id, fallback) {
  const want = String(id || fallback || '').trim();
  return TEXT_MODELS.find((m) => m.id === want || m.model === want)
    || (isRawModelId(want) ? { id: want, model: want, name: want } : null);
}

// OpenAI SDK model names ("gpt-4o-mini", "dall-e-3") fall back to our defaults so existing code keeps working.
export const isOpenAIName = (m) => typeof m === 'string' && /^(gpt|dall-e|o\d|chatgpt|text-|gpt-image)/i.test(m);

export const defaultImageId = (env) => findImageModel(env, env.DEFAULT_IMAGE_MODEL, DEFAULT_IMAGE)?.id || DEFAULT_IMAGE;
export const defaultTextId = (env) => findTextModel(env.DEFAULT_TEXT_MODEL, DEFAULT_TEXT)?.id || DEFAULT_TEXT;

// Public, client-safe view of the registry.
export function catalog(env) {
  return {
    defaults: { image: defaultImageId(env), text: defaultTextId(env) },
    image: availableImageModels(env).map(({ id, model, name, tag, speed, steps, sizes, seed, negative, guidance, premium, paid, cost }) => ({
      id, model, name, tag, speed, steps, sizes, seed, negative, guidance, premium: !!premium, paid: !!paid, cost: cost ?? null,
    })),
    text: TEXT_MODELS.map(({ id, model, name, tag, reasoning }) => ({ id, model, name, tag, reasoning: !!reasoning })),
    aspects: Object.fromEntries(Object.entries(ASPECTS).map(([k, [w, h]]) => [k, { width: w, height: h }])),
    styles: Object.fromEntries(Object.entries(STYLES).map(([k, v]) => [k, v.name])),
    presets: Object.fromEntries(Object.entries(PRESETS).map(([k, v]) => [k, v.name])),
    ideas: SURPRISE_PROMPTS,
  };
}
