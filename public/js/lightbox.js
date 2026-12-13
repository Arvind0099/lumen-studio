// Full-size image viewer with details, keyboard navigation and actions.
import { $, esc, toast, copyText, copyImage, fmtSecs } from './ui.js';

let deps = null;
let items = [];
let index = 0;
let catalog = null;
const els = {};

const current = () => items[index];

export function initLightbox(cat, d) {
  catalog = cat;
  deps = d; // { getItems, downloadImage, apiLink, removeImage, reuse, vary }
  for (const id of ['lightbox', 'lbImg', 'lbPrev', 'lbNext', 'lbClose', 'lbPrompt', 'lbMeta', 'lbDownload', 'lbCopyImg', 'lbCopyPrompt', 'lbReuse', 'lbVary', 'lbLink', 'lbDelete']) {
    els[id] = $(`#${id}`);
  }
  els.lbPrev.addEventListener('click', () => step(-1));
  els.lbNext.addEventListener('click', () => step(1));
  els.lbClose.addEventListener('click', () => els.lightbox.close());
  els.lightbox.addEventListener('click', (e) => { if (e.target === els.lightbox) els.lightbox.close(); });
  els.lightbox.addEventListener('keydown', (e) => {
    if (e.target.closest('input, textarea')) return;
    if (e.key === 'ArrowLeft') { e.preventDefault(); step(-1); }
    if (e.key === 'ArrowRight') { e.preventDefault(); step(1); }
    if (e.key.toLowerCase() === 'd') { e.preventDefault(); download(); }
  });
  els.lbDownload.addEventListener('click', download);
  els.lbCopyPrompt.addEventListener('click', () => copyText(current().batch.prompt, 'Prompt copied'));
  els.lbLink.addEventListener('click', () => copyText(deps.apiLink(current().batch, current().image), 'API link copied — it recreates this exact image'));
  els.lbCopyImg.addEventListener('click', async () => {
    try { await copyImage(current().image.blob); toast('Image copied'); } catch (err) { toast(err.message || 'Could not copy the image.', { bad: true }); }
  });
  els.lbReuse.addEventListener('click', () => { const { batch } = current(); els.lightbox.close(); deps.reuse(batch); });
  els.lbVary.addEventListener('click', () => { const { batch, image } = current(); els.lightbox.close(); deps.vary(batch, image); });
  els.lbDelete.addEventListener('click', () => {
    const { image } = current();
    deps.removeImage(image.id);
    items = deps.getItems();
    if (!items.length) { els.lightbox.close(); return; }
    index = Math.min(index, items.length - 1);
    render();
  });
}

function download() {
  const { batch, image } = current();
  deps.downloadImage(batch, image);
}

function step(dir) {
  const next = index + dir;
  if (next < 0 || next >= items.length) return;
  index = next;
  render();
}

function render() {
  const { batch, image } = current();
  const s = batch.settings;
  const model = catalog.image.find((m) => m.id === image.model);
  els.lbImg.src = image.url;
  els.lbImg.alt = batch.prompt;
  els.lbPrompt.textContent = batch.prompt;
  const rows = [
    ['Model', model?.name || image.model],
    ['Size', image.width && image.height ? `${image.width} × ${image.height}` : s.aspect],
    ['Style', s.style && s.style !== 'none' ? catalog.styles[s.style] : 'None'],
    ['Seed', Number.isFinite(image.seed) ? String(image.seed) : '—'],
    ['Made in', image.ms ? fmtSecs(image.ms) : '—'],
    ['Engine', image.engine || '—'],
    ['Created', new Date(image.created || batch.created).toLocaleString()],
  ];
  els.lbMeta.innerHTML = rows.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join('');
  els.lbPrev.hidden = index === 0;
  els.lbNext.hidden = index === items.length - 1;
}

export function openLightbox(imageId) {
  items = deps.getItems();
  index = Math.max(0, items.findIndex((x) => x.image.id === imageId));
  if (!items.length) return;
  render();
  if (!els.lightbox.open) els.lightbox.showModal();
  els.lbClose.focus();
}
