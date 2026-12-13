// Studio entry point: loads the catalog, wires modules together, routing, theme, engine status, access key.
import { $, $$, esc, toast } from './ui.js';
import { prefs } from './store.js';
import { getJson } from './api.js';
import { initGallery, loadHistory, getItems, apiLink, downloadImage, removeImage } from './gallery.js';
import { initImage, generate, runSlot, reuse, rerun, vary, setPrompt, setStatus, focusPrompt } from './image.js';
import { initLightbox, openLightbox } from './lightbox.js';
import { initWrite, focusChat } from './write.js';

const STATUS_EVERY_MS = 60000;

// Minimal catalog so the studio still renders if /api/models is unreachable.
const FALLBACK_CATALOG = {
  defaults: { image: 'flux-2-klein-4b', text: 'gpt-oss-120b' },
  image: [{ id: 'flux-2-klein-4b', name: 'FLUX.2 Klein 4B', tag: 'Fast · sharp', speed: 'fast', steps: { def: 4, max: 4 }, sizes: true, seed: true, cost: 105 }],
  text: [{ id: 'gpt-oss-120b', name: 'GPT-OSS 120B', tag: 'Smart · default', reasoning: true }],
  aspects: { '1:1': { width: 1024, height: 1024 }, '16:9': { width: 1344, height: 768 }, '9:16': { width: 768, height: 1344 } },
  styles: { none: 'No style' },
  presets: { chat: 'Chat' },
  ideas: ['a lighthouse on a cliff at golden hour, waves crashing below'],
  auth: { required: false, studioPublic: true, keyValid: false },
};

async function loadCatalog() {
  try {
    return await getJson('/api/models');
  } catch {
    toast('Could not reach the server — some options are hidden.', { bad: true });
    return FALLBACK_CATALOG;
  }
}

// ---------------------------------------------------------------- theme
function initTheme() {
  const meta = $('meta[name="theme-color"]');
  const apply = (t) => {
    document.documentElement.dataset.theme = t;
    meta?.setAttribute('content', t === 'light' ? '#f5f5fa' : '#0a0a10');
  };
  apply(document.documentElement.dataset.theme || 'dark');
  $('#themeBtn').addEventListener('click', () => {
    const next = document.documentElement.dataset.theme === 'light' ? 'dark' : 'light';
    apply(next);
    try { localStorage.setItem('theme', next); } catch { /* ignore */ }
  });
}

// ---------------------------------------------------------------- routing (#/image, #/write)
function currentMode() {
  const h = location.hash.replace(/^#\/?/, '');
  return h === 'write' || h === 'text' ? 'write' : 'image';
}

function showMode(mode) {
  $('#imageView').hidden = mode !== 'image';
  $('#writeView').hidden = mode !== 'write';
  for (const tab of $$('.tabs [data-mode]')) tab.setAttribute('aria-selected', String(tab.dataset.mode === mode));
  document.title = mode === 'write' ? 'Write — Lumen Studio' : 'Lumen Studio — AI images & writing';
}

function go(mode) {
  const hash = `#/${mode}`;
  if (location.hash !== hash) history.pushState(null, '', hash);
  showMode(mode);
}

// ---------------------------------------------------------------- engine status
async function refreshStatus() {
  try {
    const s = await getJson('/api/status');
    setStatus(s);
    const dot = $('#statusDot');
    dot.className = `dot ${s.ready === s.total ? 'ok' : s.ready > 0 ? 'warn' : 'bad'}`;
    $('#statusText').innerHTML = s.ready > 0
      ? `${s.ready}<span class="label-long">/${s.total} engines</span>`
      : '<span>Resting</span>';
    renderStatusPop(s);
  } catch {
    $('#statusDot').className = 'dot bad';
    $('#statusText').textContent = 'Offline';
  }
}

function renderStatusPop(s) {
  const reset = new Date(s.resetsAt);
  const hours = Math.max(0, Math.round((reset - Date.now()) / 3600000));
  const pro = s.flux2Pro?.enabled
    ? `<li><span class="dot ok"></span><span>FLUX.2 Pro (Azure)</span><span>${esc(s.flux2Pro.remaining)} left today</span></li>` : '';
  $('#statusPop').innerHTML = `<h3>Generation engines</h3>
    <p>Images are spread across ${s.total} Workers AI accounts for more free generations. Each refills daily at 00:00 UTC (in ~${hours} h).</p>
    <ul>${s.engines.map((e) => `<li><span class="dot ${e.state === 'ready' ? 'ok' : e.state === 'resting' ? 'warn' : 'bad'}"></span><span>${esc(e.name)}</span><span>${e.state === 'ready' ? 'Ready' : e.state === 'resting' ? 'Resting' : 'Unavailable'}</span></li>`).join('')}${pro}</ul>`;
}

function initStatus() {
  const btn = $('#statusBtn');
  const pop = $('#statusPop');
  const open = (show) => { pop.hidden = !show; btn.setAttribute('aria-expanded', String(show)); };
  btn.addEventListener('click', () => open(pop.hidden));
  document.addEventListener('click', (e) => { if (!e.target.closest('.status-wrap')) open(false); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') open(false); });
  window.addEventListener('lumen:status-refresh', refreshStatus);
  refreshStatus();
  setInterval(() => { if (document.visibilityState === 'visible') refreshStatus(); }, STATUS_EVERY_MS);
}

// ---------------------------------------------------------------- private studio key
function initKeyDialog(auth) {
  const dlg = $('#keyDialog');
  const ask = () => { if (!dlg.open) { $('#keyInput').value = ''; dlg.showModal(); } };
  dlg.addEventListener('close', () => {
    if (dlg.returnValue !== 'save') return;
    const key = $('#keyInput').value.trim();
    if (!key) return;
    prefs.set('key', key);
    toast('Key saved in this browser — try again.');
  });
  window.addEventListener('lumen:need-key', ask);
  if (auth?.required && !auth.studioPublic && !prefs.get('key')) ask();
}

// ---------------------------------------------------------------- shortcuts
function initShortcuts() {
  document.addEventListener('keydown', (e) => {
    if (e.key !== '/' || e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.target.closest('input, textarea, select, [contenteditable]') || $('dialog[open]')) return;
    e.preventDefault();
    if (currentMode() === 'write') focusChat(); else focusPrompt();
  });
}

async function boot() {
  initTheme();
  const catalog = await loadCatalog();
  initGallery(catalog, {
    onOpen: openLightbox,
    onVary: vary,
    onRetry: runSlot,
    onReuse: reuse,
    onRerun: rerun,
  });
  initImage(catalog);
  initLightbox(catalog, { getItems, downloadImage, apiLink, removeImage, reuse, vary });
  initWrite(catalog, {
    sendToImage: (text) => {
      setPrompt(text);
      go('image');
      focusPrompt();
      toast('Sent to the image studio — press Generate', { action: 'Generate', onAction: () => generate() });
    },
  });
  initStatus();
  initKeyDialog(catalog.auth);
  initShortcuts();
  window.addEventListener('popstate', () => showMode(currentMode()));
  window.addEventListener('hashchange', () => showMode(currentMode()));
  for (const tab of $$('.tabs [data-mode]')) tab.addEventListener('click', (e) => { e.preventDefault(); go(tab.dataset.mode); });
  showMode(currentMode());
  await loadHistory();
}

boot();
