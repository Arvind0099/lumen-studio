// Small DOM helpers shared by every studio module: selectors, toasts, clipboard,
// downloads, radio groups, icons and a minimal safe markdown renderer.

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

const ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ESCAPES[c]);

export function html(markup) {
  const t = document.createElement('template');
  t.innerHTML = markup.trim();
  return t.content.firstElementChild;
}

export const uid = () => (crypto.randomUUID ? crypto.randomUUID() : `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`);
export const fmtSecs = (ms) => `${(ms / 1000).toFixed(ms < 10000 ? 1 : 0)}s`;
export const slug = (s, n = 48) => String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, n) || 'image';

export function timeAgo(ts) {
  const s = Math.round((Date.now() - ts) / 1000);
  if (s < 45) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  return new Date(ts).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

// ---------------------------------------------------------------- toasts
const TOAST_MS = 3200;
const MAX_TOASTS = 3;

export function toast(message, { action, onAction, bad = false, ms = TOAST_MS } = {}) {
  const box = $('#toasts');
  if (!box) return () => {};
  const node = html(`<div class="toast${bad ? ' bad' : ''}" role="${bad ? 'alert' : 'status'}"><span></span></div>`);
  node.firstElementChild.textContent = message;
  let timer = 0;
  const dismiss = () => {
    clearTimeout(timer);
    node.classList.add('leaving');
    setTimeout(() => node.remove(), 200);
  };
  if (action) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.textContent = action;
    btn.addEventListener('click', () => { dismiss(); onAction?.(); });
    node.append(btn);
  }
  box.append(node);
  while (box.children.length > MAX_TOASTS) box.firstElementChild.remove();
  timer = setTimeout(dismiss, action ? ms + 2500 : ms);
  return dismiss;
}

// ---------------------------------------------------------------- clipboard + files
export async function copyText(text, done = 'Copied to clipboard') {
  try {
    await navigator.clipboard.writeText(text);
    toast(done);
    return true;
  } catch {
    window.prompt('Copy this:', text);
    return false;
  }
}

async function toPng(blob) {
  const bmp = await createImageBitmap(blob);
  const canvas = document.createElement('canvas');
  canvas.width = bmp.width;
  canvas.height = bmp.height;
  canvas.getContext('2d').drawImage(bmp, 0, 0);
  return new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('PNG conversion failed'))), 'image/png'));
}

export async function copyImage(blob) {
  if (!window.ClipboardItem || !navigator.clipboard?.write) throw new Error('This browser cannot copy images.');
  const png = blob.type === 'image/png' ? blob : await toPng(blob);
  await navigator.clipboard.write([new ClipboardItem({ 'image/png': png })]);
}

export function downloadBlob(blob, name) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}

export function autoGrow(textarea, max = 320) {
  const fit = () => {
    // A hidden textarea reports scrollHeight 0; keep the CSS height until it is visible and typed in.
    if (!textarea.offsetParent) { textarea.style.height = ''; return; }
    textarea.style.height = 'auto';
    textarea.style.height = `${Math.min(max, textarea.scrollHeight)}px`;
  };
  textarea.addEventListener('input', fit);
  fit();
  return fit;
}

// ---------------------------------------------------------------- radio groups (roving focus)
export function radioGroup(container, items, current, onChange, { cls = 'chip', render } = {}) {
  container.replaceChildren(...items.map((it) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = cls;
    b.setAttribute('role', 'radio');
    b.dataset.value = it.value;
    if (it.title) b.title = it.title;
    if (render) b.innerHTML = render(it);
    else b.textContent = it.label;
    return b;
  }));

  const buttons = () => [...container.children];
  const select = (value) => {
    for (const b of buttons()) {
      const on = b.dataset.value === String(value);
      b.setAttribute('aria-checked', String(on));
      b.tabIndex = on ? 0 : -1;
    }
    if (!buttons().some((b) => b.tabIndex === 0) && buttons()[0]) buttons()[0].tabIndex = 0;
  };
  const choose = (b) => {
    if (!b || b.disabled) return;
    select(b.dataset.value);
    onChange(b.dataset.value);
  };
  container.onclick = (e) => choose(e.target.closest('[role="radio"]'));
  container.onkeydown = (e) => {
    const keys = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 };
    if (!(e.key in keys)) return;
    e.preventDefault();
    const list = buttons().filter((b) => !b.disabled);
    const i = list.indexOf(document.activeElement);
    const next = list[(i + keys[e.key] + list.length) % list.length];
    next?.focus();
    choose(next);
  };
  select(current);
  return { select, buttons };
}

// ---------------------------------------------------------------- icons (inline SVG)
const svg = (d, extra = '') => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"${extra}>${d}</svg>`;
export const icons = {
  download: svg('<path d="M12 3v12M7 10l5 5 5-5M5 21h14"/>'),
  expand: svg('<path d="M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7"/>'),
  refresh: svg('<path d="M21 12a9 9 0 1 1-2.6-6.4L21 8"/><path d="M21 3v5h-5"/>'),
  link: svg('<path d="M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7l-1.7 1.7"/><path d="M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7l1.7-1.7"/>'),
  trash: svg('<path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6"/>'),
  copy: svg('<rect x="9" y="9" width="12" height="12" rx="2"/><path d="M5 15H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v1"/>'),
  edit: svg('<path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/>'),
  image: svg('<rect x="3" y="3" width="18" height="18" rx="4"/><circle cx="9" cy="9" r="2"/><path d="m21 15-5-5L5 21"/>'),
  sparkle: svg('<path d="m12 3 1.9 5.8L20 11l-6.1 2.2L12 19l-1.9-5.8L4 11l6.1-2.2Z"/>'),
  chevron: svg('<path d="m6 9 6 6 6-6"/>', ' class="chev" width="16" height="16"'),
};

// ---------------------------------------------------------------- markdown (escaped first, so safe)
function inline(s) {
  return esc(s)
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/__([^_]+)__/g, '<strong>$1</strong>')
    .replace(/(^|[^*\w])\*([^*\n]+)\*(?!\w)/g, '$1<em>$2</em>');
}

export function renderMarkdown(src) {
  let out = '';
  let para = [];
  let list = null;
  let code = null;
  const flushP = () => { if (para.length) { out += `<p>${para.map(inline).join('<br>')}</p>`; para = []; } };
  const flushL = () => { if (list) { out += `<${list.t}>${list.items.map((i) => `<li>${inline(i)}</li>`).join('')}</${list.t}>`; list = null; } };
  for (const line of String(src).replace(/\r/g, '').split('\n')) {
    let m;
    if (code) {
      if (/^\s*```/.test(line)) { out += `<pre><code>${esc(code.join('\n'))}</code></pre>`; code = null; } else code.push(line);
      continue;
    }
    if (/^\s*```/.test(line)) { flushP(); flushL(); code = []; continue; }
    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) { flushP(); flushL(); out += '<hr>'; continue; }
    if ((m = line.match(/^\s*#{1,6}\s+(.*)$/))) { flushP(); flushL(); out += `<h3>${inline(m[1])}</h3>`; continue; }
    if ((m = line.match(/^\s*[-*•]\s+(.*)$/))) { flushP(); if (list?.t !== 'ul') { flushL(); list = { t: 'ul', items: [] }; } list.items.push(m[1]); continue; }
    if ((m = line.match(/^\s*\d+[.)]\s+(.*)$/))) { flushP(); if (list?.t !== 'ol') { flushL(); list = { t: 'ol', items: [] }; } list.items.push(m[1]); continue; }
    if ((m = line.match(/^\s*>\s?(.*)$/))) { flushP(); flushL(); out += `<blockquote>${inline(m[1])}</blockquote>`; continue; }
    if (!line.trim()) { flushP(); flushL(); continue; }
    flushL();
    para.push(line);
  }
  if (code) out += `<pre><code>${esc(code.join('\n'))}</code></pre>`;
  flushP();
  flushL();
  return out || '<p></p>';
}

export const plainText = (md) => String(md).replace(/```[\s\S]*?```/g, ' ').replace(/[#*_>`]/g, '').replace(/\s+/g, ' ').trim();
