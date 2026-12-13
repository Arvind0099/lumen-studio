// Image composer: prompt, model picker, aspect/style/count, advanced settings and generation.
import { $, esc, html, toast, autoGrow, radioGroup, uid, fmtSecs } from './ui.js';
import { prefs, eta, recordTime } from './store.js';
import { generateImage, enhancePrompt } from './api.js';
import { startBatch, setTilePending, tileDone, tileFailed, getBatch, batchSignal } from './gallery.js';

const MAX_PROMPT = 2000;
const NEURONS_PER_ENGINE = 10000;
const DEFAULT_COUNT = 2;
const IDEA_CARDS = 6;
const INITIALS = { 'flux-2-klein-4b': '4B', 'flux-schnell': 'S1', 'flux-2-klein-9b': '9B', 'flux-2-pro': 'PRO', 'flux-2-dev': 'DEV', phoenix: 'PH', 'lucid-origin': 'LU' };
const SPEED = { fast: ['Fast', 'fast'], slow: ['Slow', 'slow'] };

let catalog = null;
let status = null;
let running = 0;
let settings = {};
let guidanceTouched = false;
let fallbackNoted = false;
const els = {};
const groups = {};

const currentModel = () => catalog.image.find((m) => m.id === settings.model) || catalog.image[0];
const saveSetting = (key, value) => { settings = { ...settings, [key]: value }; prefs.set(key, value); };

function loadSettings() {
  const has = (id) => catalog.image.some((m) => m.id === id);
  const count = Number(prefs.get('count', DEFAULT_COUNT));
  return {
    model: has(prefs.get('model')) ? prefs.get('model') : catalog.defaults.image,
    aspect: catalog.aspects[prefs.get('aspect')] ? prefs.get('aspect') : '1:1',
    style: catalog.styles[prefs.get('style')] ? prefs.get('style') : 'none',
    count: count >= 1 && count <= 4 ? count : DEFAULT_COUNT,
  };
}

export function initImage(cat) {
  catalog = cat;
  for (const id of ['prompt', 'promptCount', 'enhanceBtn', 'surpriseBtn', 'modelCurrent', 'modelMenu', 'aspectGrid', 'sizeHint',
    'styleChips', 'countSeg', 'negWrap', 'negPrompt', 'stepsWrap', 'steps', 'stepsVal', 'guidWrap', 'guidance', 'guidVal',
    'seedWrap', 'seed', 'seedRandom', 'generateBtn', 'generateLabel', 'runBadge', 'costHint', 'ideaCards', 'imgForm']) {
    els[id] = $(`#${id}`);
  }
  settings = loadSettings();
  buildModelPicker();
  buildAspects();
  groups.style = radioGroup(els.styleChips, Object.entries(catalog.styles).map(([value, label]) => ({ value, label })), settings.style, (v) => saveSetting('style', v));
  groups.count = radioGroup(els.countSeg, [1, 2, 3, 4].map((n) => ({ value: String(n), label: String(n) })), String(settings.count), (v) => { saveSetting('count', Number(v)); updateHint(); }, { cls: '' });
  wireAdvanced();
  wirePrompt();
  buildIdeas();
  applyModel();
  els.imgForm.addEventListener('submit', (e) => { e.preventDefault(); generate(); });
}

// ---------------------------------------------------------------- model picker
function modelRow(m) {
  const [speedLabel, speedCls] = SPEED[m.speed] || [];
  return `<span class="m-icon${m.paid ? ' paid' : ''}">${esc(INITIALS[m.id] || m.name.slice(0, 2).toUpperCase())}</span>
    <span class="m-text"><b>${esc(m.name)}</b><small>${esc(m.tag || '')}</small></span>`
    + `<span class="m-badges">${speedLabel ? `<span class="tag ${speedCls}">${speedLabel}</span>` : ''}${m.paid ? '<span class="tag paid">Azure</span>' : ''}</span>`;
}

function buildModelPicker() {
  els.modelMenu.innerHTML = catalog.image.map((m) => `<button type="button" class="model-opt" role="option" data-id="${esc(m.id)}" tabindex="-1">${modelRow(m)}</button>`).join('');
  const open = (show) => {
    els.modelMenu.hidden = !show;
    els.modelCurrent.setAttribute('aria-expanded', String(show));
    if (show) (els.modelMenu.querySelector('[aria-selected="true"]') || els.modelMenu.firstElementChild)?.focus();
  };
  els.modelCurrent.addEventListener('click', () => open(els.modelMenu.hidden));
  els.modelCurrent.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); open(true); }
  });
  els.modelMenu.addEventListener('click', (e) => {
    const opt = e.target.closest('.model-opt');
    if (!opt) return;
    setModel(opt.dataset.id);
    open(false);
    els.modelCurrent.focus();
  });
  els.modelMenu.addEventListener('keydown', (e) => {
    const opts = [...els.modelMenu.children];
    const i = opts.indexOf(document.activeElement);
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); opts[(i + (e.key === 'ArrowDown' ? 1 : -1) + opts.length) % opts.length].focus(); }
    if (e.key === 'Home' || e.key === 'End') { e.preventDefault(); opts[e.key === 'Home' ? 0 : opts.length - 1].focus(); }
    if (e.key === 'Escape') { e.preventDefault(); open(false); els.modelCurrent.focus(); }
    if (e.key === 'Tab') { e.preventDefault(); open(false); els.modelCurrent.focus(); }
  });
  document.addEventListener('click', (e) => { if (!e.target.closest('#modelPicker')) open(false); });
}

function setModel(id) {
  saveSetting('model', id);
  guidanceTouched = false;
  applyModel();
}

function applyModel() {
  const m = currentModel();
  els.modelCurrent.innerHTML = `${modelRow(m).replace(/<span class="m-badges">[\s\S]*$/, '')}<svg class="chev" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>`;
  for (const opt of els.modelMenu.children) opt.setAttribute('aria-selected', String(opt.dataset.id === m.id));

  const fixedSquare = m.sizes === false;
  for (const b of groups.aspect.buttons()) b.disabled = fixedSquare && b.dataset.value !== '1:1';
  groups.aspect.select(fixedSquare ? '1:1' : settings.aspect);
  updateSizeHint();

  els.negWrap.hidden = !m.negative;
  els.guidWrap.hidden = !m.guidance;
  els.seedWrap.hidden = m.seed === false;
  els.stepsWrap.hidden = !m.steps || m.steps.max <= 1;
  if (m.steps) {
    els.steps.max = String(m.steps.max);
    els.steps.value = String(prefs.get(`steps:${m.id}`, m.steps.def));
    els.stepsVal.textContent = els.steps.value;
  }
  els.guidVal.textContent = guidanceTouched ? els.guidance.value : 'Auto';
  updateHint();
}

// ---------------------------------------------------------------- aspect, advanced, prompt
function buildAspects() {
  const items = Object.entries(catalog.aspects).map(([value, { width, height }]) => ({ value, width, height, title: `${width} × ${height}` }));
  groups.aspect = radioGroup(els.aspectGrid, items, settings.aspect, (v) => { saveSetting('aspect', v); updateSizeHint(); }, {
    cls: 'aspect-btn',
    render: ({ value, width, height }) => {
      const k = 20 / Math.max(width, height);
      return `<span class="aspect-shape"><i style="width:${Math.round(width * k)}px;height:${Math.round(height * k)}px"></i></span>${value}`;
    },
  });
}

function updateSizeHint() {
  const m = currentModel();
  const a = catalog.aspects[m.sizes === false ? '1:1' : settings.aspect];
  els.sizeHint.textContent = a ? `${a.width} × ${a.height}` : '';
}

function wireAdvanced() {
  els.steps.addEventListener('input', () => {
    els.stepsVal.textContent = els.steps.value;
    prefs.set(`steps:${currentModel().id}`, Number(els.steps.value));
  });
  els.guidance.addEventListener('input', () => { guidanceTouched = true; els.guidVal.textContent = els.guidance.value; });
  els.seed.addEventListener('input', () => { els.seed.value = els.seed.value.replace(/\D/g, '').slice(0, 10); });
  els.seedRandom.addEventListener('click', () => { els.seed.value = ''; toast('Seed cleared — every image will be new'); });
  els.negPrompt.value = prefs.get('negative', '');
  els.negPrompt.addEventListener('change', () => prefs.set('negative', els.negPrompt.value.trim()));
}

function wirePrompt() {
  const fit = autoGrow(els.prompt, 320);
  els.prompt.value = prefs.get('draft', '');
  fit();
  const count = () => {
    const n = els.prompt.value.length;
    els.promptCount.textContent = `${n} / ${MAX_PROMPT}`;
    els.promptCount.classList.toggle('over', n > MAX_PROMPT * 0.95);
  };
  count();
  let saveTimer = 0;
  els.prompt.addEventListener('input', () => {
    count();
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => prefs.set('draft', els.prompt.value), 300);
  });
  els.prompt.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); generate(); }
  });
  els.enhanceBtn.addEventListener('click', enhance);
  els.surpriseBtn.addEventListener('click', () => {
    const pool = catalog.ideas.filter((i) => i !== els.prompt.value);
    setPrompt(pool[Math.floor(Math.random() * pool.length)]);
    els.prompt.focus();
  });
}

function buildIdeas() {
  const picks = [...catalog.ideas].sort(() => Math.random() - 0.5).slice(0, IDEA_CARDS);
  els.ideaCards.replaceChildren(...picks.map((idea) => {
    const card = html(`<button type="button" class="idea"><b>Try this</b>${esc(idea)}</button>`);
    card.addEventListener('click', () => { setPrompt(idea); generate(); });
    return card;
  }));
}

export function setPrompt(text) {
  els.prompt.value = String(text).slice(0, MAX_PROMPT);
  els.prompt.dispatchEvent(new Event('input'));
}

export const focusPrompt = () => els.prompt.focus();

async function enhance() {
  const idea = els.prompt.value.trim();
  if (!idea) { toast('Type a short idea first — Enhance turns it into a detailed prompt.'); els.prompt.focus(); return; }
  els.enhanceBtn.disabled = true;
  els.enhanceBtn.querySelector('span').textContent = 'Enhancing…';
  try {
    const r = await enhancePrompt(idea, settings.style);
    setPrompt(r.prompt);
    toast('Prompt enhanced', { action: 'Undo', onAction: () => setPrompt(idea) });
  } catch (err) {
    toast(err.message || 'Could not enhance the prompt.', { bad: true });
  } finally {
    els.enhanceBtn.disabled = false;
    els.enhanceBtn.querySelector('span').textContent = 'Enhance';
  }
}

// ---------------------------------------------------------------- hint + status
export function setStatus(next) {
  status = next;
  updateHint();
}

function capacityText(m) {
  if (m.paid) {
    const left = status?.flux2Pro?.remaining;
    return `Billed to Azure per image${Number.isFinite(left) ? ` · ${left} left today` : ''}`;
  }
  const ready = status ? status.ready : null;
  if (ready === 0) return status?.flux2Pro?.enabled ? 'Free engines are resting — FLUX.2 Pro steps in' : 'All engines rest until 00:00 UTC';
  if (!m.cost) return '';
  const perEngine = Math.floor(NEURONS_PER_ENGINE / m.cost);
  return ready ? `Up to ~${(perEngine * ready).toLocaleString()} images a day on ${ready} engine${ready === 1 ? '' : 's'}` : `About ${perEngine} images a day per engine`;
}

function updateHint() {
  const m = currentModel();
  const n = settings.count;
  els.generateLabel.textContent = n > 1 ? `Generate ${n} images` : 'Generate';
  els.costHint.textContent = [`~${fmtSecs(eta(m.id))}`, capacityText(m)].filter(Boolean).join(' · ');
}

function setRunning(delta) {
  running = Math.max(0, running + delta);
  els.runBadge.hidden = running === 0;
  els.runBadge.textContent = String(running);
  els.generateBtn.classList.toggle('busy', running > 0);
}

// ---------------------------------------------------------------- generation
function snapshot() {
  const m = currentModel();
  const seed = els.seed.value.trim() === '' ? null : Number(els.seed.value);
  return {
    model: m.id,
    aspect: m.sizes === false ? '1:1' : settings.aspect,
    style: settings.style,
    count: settings.count,
    steps: m.steps ? Number(els.steps.value) : null,
    guidance: m.guidance && guidanceTouched ? Number(els.guidance.value) : null,
    negative: m.negative ? els.negPrompt.value.trim() : '',
    seed: m.seed === false || !Number.isFinite(seed) ? null : seed,
  };
}

export async function generate(override = {}) {
  const prompt = String(override.prompt ?? els.prompt.value).trim();
  if (!prompt) {
    toast('Describe what you want to see first ✍');
    els.prompt.focus();
    return;
  }
  const s = { ...snapshot(), ...(override.settings || {}) };
  const batch = { id: uid(), created: Date.now(), prompt, settings: s };
  const node = startBatch(batch, s.count);
  const rect = node.getBoundingClientRect();
  if (rect.top < 0 || rect.top > window.innerHeight * 0.7) node.scrollIntoView({ behavior: 'smooth', block: 'start' });
  await Promise.all(Array.from({ length: s.count }, (_, slot) => runSlot(batch.id, slot)));
}

export async function runSlot(batchId, slot) {
  const batch = getBatch(batchId);
  if (!batch) return;
  const s = batch.settings;
  setTilePending(batchId, slot, s.model);
  setRunning(1);
  const started = performance.now();
  try {
    const r = await generateImage({
      prompt: batch.prompt,
      model: s.model,
      aspect: s.aspect,
      style: s.style,
      ...(s.steps ? { steps: s.steps } : {}),
      ...(s.guidance ? { guidance: s.guidance } : {}),
      ...(s.negative ? { negative_prompt: s.negative } : {}),
      ...(Number.isFinite(s.seed) ? { seed: s.seed + slot } : {}),
    }, batchSignal(batchId));
    const ms = Math.round(performance.now() - started);
    if (!r.fallback) recordTime(s.model, ms);
    await tileDone(batchId, slot, {
      id: uid(), slot, blob: r.blob, url: URL.createObjectURL(r.blob), mime: r.mime, seed: r.seed,
      width: r.width, height: r.height, model: r.model || s.model, engine: r.engine, ms, created: Date.now(),
    });
    if (r.fallback && !fallbackNoted) {
      fallbackNoted = true;
      toast('Free engines are resting, so FLUX.2 Pro made this one.');
    }
  } catch (err) {
    if (err?.name !== 'AbortError') tileFailed(batchId, slot, err.message || 'Something went wrong.'); // aborted = batch deleted
  } finally {
    setRunning(-1);
    updateHint();
  }
}

// ---------------------------------------------------------------- actions from the gallery / lightbox
export function reuse(batch) {
  const s = batch.settings;
  if (catalog.image.some((m) => m.id === s.model)) setModel(s.model);
  if (catalog.aspects[s.aspect]) { saveSetting('aspect', s.aspect); groups.aspect.select(s.aspect); }
  if (catalog.styles[s.style]) { saveSetting('style', s.style); groups.style.select(s.style); }
  if (s.count) { saveSetting('count', s.count); groups.count.select(String(s.count)); }
  if (s.steps) { els.steps.value = String(s.steps); els.stepsVal.textContent = String(s.steps); }
  if (s.guidance) { guidanceTouched = true; els.guidance.value = String(s.guidance); els.guidVal.textContent = String(s.guidance); }
  els.negPrompt.value = s.negative || '';
  setPrompt(batch.prompt);
  applyModel();
  els.prompt.scrollIntoView({ behavior: 'smooth', block: 'center' });
  els.prompt.focus({ preventScroll: true });
  toast('Prompt and settings loaded');
}

export const rerun = (batch) => generate({ prompt: batch.prompt, settings: { ...batch.settings, seed: null } });
export const vary = (batch) => generate({ prompt: batch.prompt, settings: { ...batch.settings, count: 1, seed: null } });
