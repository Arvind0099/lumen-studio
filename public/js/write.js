// Writing studio: a streaming chat with writing modes (presets), model choice and settings.
import { $, esc, html, toast, copyText, autoGrow, radioGroup, renderMarkdown, plainText, fmtSecs, icons } from './ui.js';
import { prefs, chatStore } from './store.js';
import { streamText } from './api.js';

const HISTORY_FOR_MODEL = 20;
const LENGTHS = {
  short: { label: 'Short', tokens: 600, reasoning: 1400 },
  medium: { label: 'Medium', tokens: 1500, reasoning: 3000 },
  long: { label: 'Long', tokens: 3500, reasoning: 6000 },
};
const IDEAS = [
  { preset: 'story', text: 'A lighthouse keeper finds a message in a bottle — sent from the future' },
  { preset: 'poem', text: 'Monsoon rain on a tin roof at midnight' },
  { preset: 'image-prompt', text: 'a cat astronaut exploring a candy planet' },
  { preset: 'character', text: 'A retired dragon who now runs a tiny bakery' },
  { preset: 'chat', text: 'Explain black holes like I’m ten years old' },
  { preset: 'rewrite', text: 'hey team, meeting moved to 4, pls come prepared w/ ur numbers thx' },
];

let catalog = null;
let hooks = {};
let messages = [];
let controller = null;
let activeChat = 0; // bumps on "New chat" so a reply still streaming for the old chat is discarded
const els = {};

const textModel = () => catalog.text.find((m) => m.id === els.txtModel.value) || catalog.text[0];

export function initWrite(cat, h) {
  catalog = cat;
  hooks = h; // { sendToImage(text) }
  for (const id of ['presetChips', 'txtModel', 'temperature', 'tempVal', 'lengthSeg', 'customSystem', 'newChat', 'chatEmpty', 'chatIdeas', 'thread', 'chatForm', 'chatInput', 'sendBtn', 'stopBtn', 'chatSettings']) {
    els[id] = $(`#${id}`);
  }
  const preset = catalog.presets[prefs.get('preset')] ? prefs.get('preset') : 'chat';
  els.presetChips.dataset.value = preset;
  radioGroup(els.presetChips, Object.entries(catalog.presets).map(([value, label]) => ({ value, label })), preset, (v) => {
    prefs.set('preset', v);
    els.presetChips.dataset.value = v;
  });

  els.txtModel.innerHTML = catalog.text.map((m) => `<option value="${esc(m.id)}">${esc(m.name)} — ${esc(m.tag || '')}</option>`).join('');
  els.txtModel.value = catalog.text.some((m) => m.id === prefs.get('textModel')) ? prefs.get('textModel') : catalog.defaults.text;
  els.txtModel.addEventListener('change', () => prefs.set('textModel', els.txtModel.value));

  els.temperature.value = String(prefs.get('temperature', 0.8));
  const showTemp = () => { const t = Number(els.temperature.value); els.tempVal.textContent = t < 0.4 ? `Focused · ${t}` : t > 1 ? `Wild · ${t}` : `Balanced · ${t}`; };
  showTemp();
  els.temperature.addEventListener('input', () => { showTemp(); prefs.set('temperature', Number(els.temperature.value)); });
  radioGroup(els.lengthSeg, Object.entries(LENGTHS).map(([value, v]) => ({ value, label: v.label })), prefs.get('length', 'medium'), (v) => prefs.set('length', v), { cls: '' });
  els.customSystem.value = prefs.get('system', '');
  els.customSystem.addEventListener('change', () => prefs.set('system', els.customSystem.value.trim()));
  document.addEventListener('click', (e) => { if (els.chatSettings.open && !e.target.closest('#chatSettings')) els.chatSettings.open = false; });

  els.chatIdeas.replaceChildren(...IDEAS.map((idea) => {
    const card = html(`<button type="button" class="idea"><b>${esc(catalog.presets[idea.preset] || idea.preset)}</b>${esc(idea.text)}</button>`);
    card.addEventListener('click', () => { selectPreset(idea.preset); send(idea.text); });
    return card;
  }));

  autoGrow(els.chatInput, 220);
  els.chatInput.addEventListener('keydown', (e) => {
    const coarse = window.matchMedia('(pointer: coarse)').matches;
    if (e.key === 'Enter' && !e.shiftKey && (!coarse || e.ctrlKey || e.metaKey)) { e.preventDefault(); els.chatForm.requestSubmit(); }
  });
  els.chatForm.addEventListener('submit', (e) => { e.preventDefault(); send(els.chatInput.value); });
  els.stopBtn.addEventListener('click', () => controller?.abort());
  els.newChat.addEventListener('click', newChat);
  els.thread.addEventListener('click', onThreadClick);

  messages = chatStore.load();
  renderThread();
}

function selectPreset(preset) {
  const btn = els.presetChips.querySelector(`[data-value="${CSS.escape(preset)}"]`);
  btn?.click();
}

export const focusChat = () => els.chatInput.focus();

function newChat() {
  if (controller) controller.abort();
  activeChat += 1;
  messages = [];
  chatStore.save(messages);
  renderThread();
  els.chatInput.focus();
}

// ---------------------------------------------------------------- rendering
function userNode(m) {
  const node = html('<div class="msg user"><div class="bubble"></div></div>');
  node.firstElementChild.textContent = m.content;
  return node;
}

function aiNode(m, i, isLast) {
  const meta = [m.model && (catalog.text.find((t) => t.id === m.model)?.name || m.model), m.ms && fmtSecs(m.ms), m.tokens && `${m.tokens} tokens`].filter(Boolean).join(' · ');
  const body = m.error
    ? `<p class="err-text">⚠ ${esc(m.error)}</p>`
    : renderMarkdown(m.content || '');
  return html(`<div class="msg ai" data-index="${i}">
    <div class="avatar">${icons.sparkle}</div>
    <div class="msg-body">
      ${m.reasoning ? `<details class="think"><summary>Thought process</summary><p>${esc(m.reasoning)}</p></details>` : ''}
      <div class="prose">${body}</div>
      <div class="msg-actions">
        ${m.content ? `<button class="btn btn-ghost" type="button" data-act="copy">${icons.copy}Copy</button>
        <button class="btn btn-ghost" type="button" data-act="image">${icons.image}Use as image prompt</button>` : ''}
        ${isLast ? `<button class="btn btn-ghost" type="button" data-act="regen">${icons.refresh}Regenerate</button>` : ''}
        <span class="meta">${esc(meta)}</span>
      </div>
    </div>
  </div>`);
}

function renderThread() {
  els.chatEmpty.hidden = messages.length > 0;
  const lastAi = messages.map((m) => m.role).lastIndexOf('assistant');
  els.thread.replaceChildren(...messages.map((m, i) => (m.role === 'user' ? userNode(m) : aiNode(m, i, i === lastAi && !controller))));
}

function onThreadClick(e) {
  const btn = e.target.closest('[data-act]');
  if (!btn) return;
  const m = messages[Number(btn.closest('.msg').dataset.index)];
  if (!m) return;
  if (btn.dataset.act === 'copy') copyText(m.content, 'Copied');
  if (btn.dataset.act === 'image') hooks.sendToImage(plainText(m.content));
  if (btn.dataset.act === 'regen') regenerate();
}

function regenerate() {
  if (controller) return;
  const lastUser = messages.map((m) => m.role).lastIndexOf('user');
  if (lastUser < 0) return;
  const text = messages[lastUser].content;
  messages = messages.slice(0, lastUser);
  send(text);
}

// ---------------------------------------------------------------- sending + streaming
function setBusy(busy) {
  els.sendBtn.hidden = busy;
  els.stopBtn.hidden = !busy;
}

function requestBody(model) {
  const length = LENGTHS[prefs.get('length', 'medium')] || LENGTHS.medium;
  const history = messages.filter((m) => !m.error && m.content).slice(-HISTORY_FOR_MODEL).map(({ role, content }) => ({ role, content }));
  const system = els.customSystem.value.trim();
  return {
    messages: history,
    preset: els.presetChips.dataset.value || 'chat',
    model: model.id,
    temperature: Number(els.temperature.value),
    max_tokens: model.reasoning ? length.reasoning : length.tokens,
    ...(system ? { system } : {}),
  };
}

async function send(text) {
  const content = String(text || '').trim();
  if (!content || controller) return;
  els.chatInput.value = '';
  els.chatInput.dispatchEvent(new Event('input'));
  messages = [...messages, { role: 'user', content }];
  const chatId = activeChat;
  const model = textModel();
  const body = requestBody(model);
  controller = new AbortController();
  setBusy(true);
  renderThread();

  const index = messages.length;
  const live = aiNode({ role: 'assistant', model: model.id }, index, false);
  const prose = live.querySelector('.prose');
  prose.classList.add('streaming');
  prose.innerHTML = '<p class="muted">Thinking…</p>';
  els.thread.append(live);
  live.scrollIntoView({ behavior: 'smooth', block: 'end' });

  const started = performance.now();
  let raw = '';
  let reasoning = '';
  let usage = null;
  let error = '';
  let stopped = false;
  let frame = 0;
  const paint = () => {
    frame = 0;
    prose.innerHTML = renderMarkdown(raw);
    const nearBottom = window.innerHeight + window.scrollY > document.body.scrollHeight - 160;
    if (nearBottom) window.scrollTo({ top: document.body.scrollHeight });
  };
  try {
    for await (const ev of streamText(body, controller.signal)) {
      if (ev.reasoning) reasoning += ev.reasoning;
      if (ev.delta) { raw += ev.delta; if (!frame) frame = requestAnimationFrame(paint); }
      if (ev.usage) usage = ev.usage;
    }
  } catch (err) {
    if (err?.name === 'AbortError') stopped = true;
    else error = err.message || 'Something went wrong.';
  } finally {
    cancelAnimationFrame(frame);
    const reply = {
      role: 'assistant',
      content: raw.trim(),
      reasoning: reasoning.trim() || undefined,
      model: model.id,
      ms: Math.round(performance.now() - started),
      tokens: usage?.output || undefined,
      error: raw.trim() ? undefined
        : stopped ? 'Stopped before any text arrived.'
          : (error || 'No reply arrived — try again, or pick a longer Length for thinking models.'),
    };
    const sameChat = chatId === activeChat; // "New chat" during the stream: drop this reply
    if (sameChat) {
      messages = [...messages, reply];
      chatStore.save(messages);
    }
    controller = null;
    setBusy(false);
    renderThread();
    if (sameChat && error && raw) toast(error, { bad: true });
  }
}
