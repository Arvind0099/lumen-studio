// Gallery feed: renders batches of images, keeps them in IndexedDB and handles tile actions.
// A batch = one press of Generate: { id, created, prompt, settings, images: [{ id, slot, blob, url, ... }] }.
import { $, $$, esc, html, toast, copyText, downloadBlob, icons, fmtSecs, timeAgo, slug } from './ui.js';
import { listBatches, saveBatch, deleteBatch, clearBatches, eta } from './store.js';

const TICK_MS = 100;
const UNDO_MS = 9000;
const REVOKE_AFTER_MS = UNDO_MS + 6000; // must outlive the Undo toast (shown for UNDO_MS + exit animation)

let batches = new Map();
const controllers = new Map(); // batchId -> AbortController for its in-flight generations
let catalog = null;
let hooks = {};
let ticker = 0;
const els = {};

export function initGallery(cat, h) {
  catalog = cat;
  hooks = h;
  els.feed = $('#feed');
  els.empty = $('#emptyState');
  els.count = $('#galleryCount');
  els.clear = $('#clearAll');
  els.feed.addEventListener('click', onFeedClick);
  els.clear.addEventListener('click', clearAll);
  setInterval(() => $$('[data-when]', els.feed).forEach((n) => { n.textContent = timeAgo(Number(n.dataset.when)); }), 60000);
}

export const getBatch = (id) => batches.get(id);

// Signal for a batch's requests; deleting the batch aborts them so nothing keeps generating (or billing).
export function batchSignal(id) {
  if (!controllers.has(id)) controllers.set(id, new AbortController());
  return controllers.get(id).signal;
}

function abortBatch(id) {
  controllers.get(id)?.abort();
  controllers.delete(id);
}
const modelInfo = (id) => catalog.image.find((m) => m.id === id);
const modelName = (id) => modelInfo(id)?.name || id;
const styleName = (id) => (id && id !== 'none' ? catalog.styles[id] || id : null);

function dims(settings) {
  const a = catalog.aspects[settings.aspect] || { width: 1024, height: 1024 };
  return [a.width, a.height];
}

function batchNode(batch) {
  const [w, h] = dims(batch.settings);
  const shape = w / h > 1.2 ? 'wide' : w / h < 0.85 ? 'tall' : '';
  const meta = [modelName(batch.settings.model), batch.settings.aspect, styleName(batch.settings.style)].filter(Boolean);
  return html(`<article class="batch" data-id="${esc(batch.id)}">
    <div class="batch-head">
      <div class="batch-info">
        <p class="batch-prompt" title="Click to expand">${esc(batch.prompt)}</p>
        <div class="batch-meta">${meta.map((m) => `<span class="tag">${esc(m)}</span>`).join('')}<span class="tag" data-when="${batch.created}">${timeAgo(batch.created)}</span></div>
      </div>
      <div class="batch-actions">
        <button class="icon-btn" type="button" data-act="reuse" title="Reuse prompt and settings" aria-label="Reuse prompt and settings">${icons.edit}</button>
        <button class="icon-btn" type="button" data-act="rerun" title="Generate again" aria-label="Generate again">${icons.refresh}</button>
        <button class="icon-btn" type="button" data-act="delete" title="Delete" aria-label="Delete these images">${icons.trash}</button>
      </div>
    </div>
    <div class="grid ${shape}" style="--ar:${w}/${h}"></div>
  </article>`);
}

const pendingTile = (slot, model) => html(`<figure class="tile pending" data-slot="${slot}" data-start="${Date.now()}">
  <div class="tile-wait"><span><em>Creating…</em><b class="t">0.0s</b></span><div class="bar"><i style="--eta:${(eta(model) / 1000).toFixed(1)}s"></i></div></div>
</figure>`);

function doneTile(batch, image) {
  const pro = image.model === 'flux-2-pro';
  return html(`<figure class="tile done" data-slot="${image.slot}" data-image="${esc(image.id)}">
    <img src="${image.url}" alt="${esc(batch.prompt)}" width="${image.width || ''}" height="${image.height || ''}" loading="lazy" decoding="async">
    ${pro ? '<div class="tile-flag"><span class="tag">Pro</span></div>' : ''}
    <div class="tile-actions">
      <button type="button" data-act="download" title="Download" aria-label="Download">${icons.download}</button>
      <button type="button" data-act="vary" title="New variation" aria-label="New variation">${icons.refresh}</button>
      <button type="button" data-act="link" title="Copy API link" aria-label="Copy API link">${icons.link}</button>
      <button type="button" data-act="open" title="View larger" aria-label="View larger">${icons.expand}</button>
    </div>
  </figure>`);
}

const failedTile = (slot, message) => html(`<figure class="tile failed" data-slot="${slot}">
  <div><p>${esc(message)}</p><button class="btn btn-sm" type="button" data-act="retry">Try again</button></div>
</figure>`);

const articleOf = (batchId) => els.feed.querySelector(`.batch[data-id="${CSS.escape(batchId)}"]`);
const tileOf = (batchId, slot) => articleOf(batchId)?.querySelector(`.tile[data-slot="${slot}"]`);

function savedBatchNode(batch) {
  const node = batchNode(batch);
  node.querySelector('.grid').append(...batch.images.map((img) => doneTile(batch, img)));
  return node;
}

function refreshChrome() {
  const images = [...batches.values()].reduce((n, b) => n + b.images.length, 0);
  els.count.textContent = images ? `${images} image${images === 1 ? '' : 's'}` : '';
  els.empty.hidden = batches.size > 0;
  els.clear.hidden = images === 0;
}

function tick() {
  const pending = $$('.tile.pending', els.feed);
  if (!pending.length) { clearInterval(ticker); ticker = 0; return; }
  const t = Date.now();
  for (const tile of pending) tile.querySelector('.t').textContent = fmtSecs(t - Number(tile.dataset.start));
}

// ---------------------------------------------------------------- lifecycle used by image.js
export function startBatch(batch, count) {
  batches.set(batch.id, { ...batch, images: [] });
  const node = batchNode(batch);
  node.querySelector('.grid').append(...Array.from({ length: count }, (_, slot) => pendingTile(slot, batch.settings.model)));
  els.feed.prepend(node);
  refreshChrome();
  return node;
}

export function setTilePending(batchId, slot, model) {
  const tile = tileOf(batchId, slot);
  if (tile && !tile.classList.contains('pending')) tile.replaceWith(pendingTile(slot, model));
  if (!ticker) ticker = setInterval(tick, TICK_MS);
}

export async function tileDone(batchId, slot, image) {
  const batch = batches.get(batchId);
  if (!batch) { URL.revokeObjectURL(image.url); return; } // deleted while it was generating
  const next = { ...batch, images: [...batch.images.filter((i) => i.slot !== slot), image].sort((a, b) => a.slot - b.slot) };
  batches.set(batchId, next);
  const node = doneTile(next, image);
  await node.querySelector('img').decode().catch(() => {});
  const latest = batches.get(batchId);
  if (!latest) return; // deleted while decoding; removeBatch owns its URLs and its Undo
  tileOf(batchId, slot)?.replaceWith(node);
  refreshChrome();
  saveBatch(latest).catch((err) => console.warn('Could not save to this browser:', err));
}

export function tileFailed(batchId, slot, message) {
  tileOf(batchId, slot)?.replaceWith(failedTile(slot, message));
}

export async function loadHistory() {
  const saved = await listBatches().catch(() => []);
  for (const b of saved) {
    const batch = { ...b, images: b.images.filter((i) => i.blob).map((i) => ({ ...i, url: URL.createObjectURL(i.blob) })) };
    if (!batch.images.length) continue;
    batches.set(batch.id, batch);
    els.feed.append(savedBatchNode(batch));
  }
  refreshChrome();
}

// ---------------------------------------------------------------- queries used by the lightbox
export function getItems() {
  return $$('.tile.done', els.feed).map((tile) => {
    const batch = batches.get(tile.closest('.batch').dataset.id);
    return { batch, image: batch?.images.find((i) => i.id === tile.dataset.image) };
  }).filter((x) => x.batch && x.image);
}

export function apiLink(batch, image) {
  const s = batch.settings;
  const m = modelInfo(image.model);
  const q = new URLSearchParams({ prompt: batch.prompt });
  if (image.model && image.model !== catalog.defaults.image) q.set('model', image.model);
  if (m?.sizes !== false) q.set('aspect', s.aspect);
  if (s.style && s.style !== 'none') q.set('style', s.style);
  if (s.steps && m?.steps && s.steps !== m.steps.def) q.set('steps', s.steps);
  if (s.guidance && m?.guidance) q.set('guidance', s.guidance);
  if (s.negative && m?.negative) q.set('negative_prompt', s.negative);
  if (m?.seed !== false && Number.isFinite(image.seed)) q.set('seed', image.seed);
  return `${location.origin}/api/image?${q}`;
}

export function downloadImage(batch, image) {
  const ext = image.mime === 'image/png' ? 'png' : image.mime === 'image/webp' ? 'webp' : 'jpg';
  downloadBlob(image.blob, `lumen-${slug(batch.prompt, 40)}-${image.seed}.${ext}`);
}

// ---------------------------------------------------------------- deletion with undo
function insertByDate(node, created) {
  const after = [...els.feed.children].find((n) => (batches.get(n.dataset.id)?.created ?? 0) < created);
  els.feed.insertBefore(node, after || null);
}

function revokeLater(images) {
  setTimeout(() => images.forEach((i) => { if (![...batches.values()].some((b) => b.images.includes(i))) URL.revokeObjectURL(i.url); }), REVOKE_AFTER_MS);
}

export function removeBatch(id) {
  const batch = batches.get(id);
  if (!batch) return;
  abortBatch(id);
  articleOf(id)?.remove();
  batches.delete(id);
  deleteBatch(id).catch(() => {});
  refreshChrome();
  revokeLater(batch.images);
  toast('Deleted', {
    action: 'Undo',
    ms: UNDO_MS,
    onAction: () => {
      if (!batch.images.length) return;
      batches.set(id, batch);
      insertByDate(savedBatchNode(batch), batch.created);
      saveBatch(batch).catch(() => {});
      refreshChrome();
    },
  });
}

export function removeImage(imageId) {
  const batch = [...batches.values()].find((b) => b.images.some((i) => i.id === imageId));
  if (!batch) return;
  const remaining = batch.images.filter((i) => i.id !== imageId);
  if (!remaining.length) { removeBatch(batch.id); return; }
  const next = { ...batch, images: remaining };
  batches.set(batch.id, next);
  articleOf(batch.id)?.querySelector(`.tile[data-image="${CSS.escape(imageId)}"]`)?.remove();
  saveBatch(next).catch(() => {});
  refreshChrome();
  revokeLater(batch.images.filter((i) => i.id === imageId));
  toast('Image deleted', {
    action: 'Undo',
    ms: UNDO_MS,
    onAction: () => {
      batches.set(batch.id, batch);
      articleOf(batch.id)?.replaceWith(savedBatchNode(batch));
      saveBatch(batch).catch(() => {});
      refreshChrome();
    },
  });
}

async function clearAll() {
  const images = [...batches.values()].reduce((n, b) => n + b.images.length, 0);
  if (!window.confirm(`Delete all ${images} images saved in this browser? This can’t be undone.`)) return;
  for (const id of [...controllers.keys()]) abortBatch(id);
  for (const b of batches.values()) b.images.forEach((i) => URL.revokeObjectURL(i.url));
  batches = new Map();
  els.feed.replaceChildren();
  await clearBatches().catch(() => {});
  refreshChrome();
  toast('Gallery cleared');
}

// ---------------------------------------------------------------- clicks inside the feed
function onFeedClick(e) {
  const article = e.target.closest('.batch');
  if (!article) return;
  const batch = batches.get(article.dataset.id);
  if (!batch) return;
  const promptEl = e.target.closest('.batch-prompt');
  if (promptEl) { promptEl.classList.toggle('open'); return; }

  const tile = e.target.closest('.tile');
  const image = tile?.dataset.image ? batch.images.find((i) => i.id === tile.dataset.image) : null;
  const act = e.target.closest('[data-act]')?.dataset.act || (e.target.matches('.tile.done img') ? 'open' : null);
  switch (act) {
    case 'open': if (image) hooks.onOpen(image.id); break;
    case 'download': if (image) downloadImage(batch, image); break;
    case 'link': if (image) copyText(apiLink(batch, image), 'API link copied — it recreates this exact image'); break;
    case 'vary': if (image) hooks.onVary(batch, image); break;
    case 'retry': hooks.onRetry(batch.id, Number(tile.dataset.slot)); break;
    case 'reuse': hooks.onReuse(batch); break;
    case 'rerun': hooks.onRerun(batch); break;
    case 'delete': removeBatch(batch.id); break;
    default: break;
  }
}
