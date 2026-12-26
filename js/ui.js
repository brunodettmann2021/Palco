// Estado compartilhado + utilitários de interface.
import { Engine } from './engine.js';
import { DEFAULT_PRESET } from './importer.js';

export const engine = new Engine();

export const DEFAULT_KEYMAP = {
  toggle: [' ', 'MediaPlayPause'],
  nextSong: ['PageDown'],
  prevSong: ['PageUp'],
  nextPart: ['ArrowRight'],
  prevPart: ['ArrowLeft'],
  scrollDown: ['ArrowDown'],
  scrollUp: ['ArrowUp'],
  mark: ['Enter'],
  restart: ['Home']
};
export const ACTION_LABELS = {
  toggle: 'Tocar / pausar', nextSong: 'Próxima música', prevSong: 'Música anterior',
  nextPart: 'Próxima parte', prevPart: 'Parte anterior', scrollDown: 'Rolar texto para baixo',
  scrollUp: 'Rolar texto para cima', mark: 'Marcar linha (Sincronizar)', restart: 'Voltar ao início'
};

export const DEFAULT_SETTINGS = {
  preset: DEFAULT_PRESET,
  latencyMs: 0,
  forceMono: false,
  keymap: DEFAULT_KEYMAP,
  stageFont: 1.5,
  playerFont: 1,
  keepAwake: true,
  countIn: true,
  prefetch: true,
  stageView: 'both'
};

export const S = {
  songs: [], setlists: [], settings: JSON.parse(JSON.stringify(DEFAULT_SETTINGS)),
  song: null, view: 'library', plTab: 'text',
  loop: null,           // {a, b, name}
  sync: null,           // { stack: [] }
  setlistCtx: null,     // { id, idx }
  setlistOpen: null,
  stage: false,
  prefetch: null,
  installEvt: null
};

export const $ = (sel, root) => (root || document).querySelector(sel);
export const $$ = (sel, root) => Array.from((root || document).querySelectorAll(sel));

// h('div.cls#id', {attrs/on...}, ...filhos)
export function h(tag, attrs, ...kids) {
  const m = /^([a-z0-9]+)?((?:[.#][\w-]+)*)$/i.exec(tag) || [];
  const el = document.createElement(m[1] || 'div');
  (m[2] || '').replace(/([.#])([\w-]+)/g, (_, t, v) => { if (t === '.') el.classList.add(v); else el.id = v; });
  if (attrs && (typeof attrs !== 'object' || attrs instanceof Node || Array.isArray(attrs))) { kids.unshift(attrs); attrs = null; }
  for (const k in attrs || {}) {
    const v = attrs[k];
    if (v == null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'style' && typeof v === 'object') { for (const sk in v) { if (sk.startsWith('--')) el.style.setProperty(sk, v[sk]); else el.style[sk] = v[sk]; } }
    else if (k === 'html') el.innerHTML = v;
    else if (k in el && k !== 'list' && k !== 'type') { try { el[k] = v; } catch (e) { el.setAttribute(k, v); } }
    else el.setAttribute(k, v === true ? '' : v);
  }
  const add = (c) => {
    if (c == null || c === false) return;
    if (Array.isArray(c)) c.forEach(add);
    else el.appendChild(c instanceof Node ? c : document.createTextNode(String(c)));
  };
  kids.forEach(add);
  return el;
}

let toastT = 0;
export function toast(msg, ms) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toastT);
  toastT = setTimeout(() => t.classList.remove('show'), ms || 2600);
}

export function busy(msg) {
  const b = $('#busy');
  if (msg == null) { b.hidden = true; return; }
  b.hidden = false;
  b.innerHTML = '';
  b.appendChild(h('div.busy-box', h('div.spin'), h('div', msg)));
}

// Janela modal. build(close) devolve o conteúdo. Retorna Promise com o valor de close(v).
export function modal(title, build, opts) {
  return new Promise((resolve) => {
    const root = $('#modal');
    const close = (v) => { root.hidden = true; root.innerHTML = ''; document.removeEventListener('keydown', onKey, true); resolve(v); };
    const onKey = (e) => { if (e.key === 'Escape') { e.stopPropagation(); close(undefined); } };
    document.addEventListener('keydown', onKey, true);
    root.innerHTML = '';
    const box = h('div.modal-box' + (opts && opts.wide ? '.wide' : ''),
      h('div.modal-head', h('h3', title), h('button.icon', { onclick: () => close(undefined), 'aria-label': 'Fechar' }, '✕')),
      h('div.modal-body', build(close)));
    root.appendChild(box);
    root.hidden = false;
    root.onclick = (e) => { if (e.target === root) close(undefined); };
    const first = box.querySelector('input,textarea,select');
    if (first && !(opts && opts.noFocus)) setTimeout(() => first.focus(), 50);
  });
}

export function confirmDlg(msg, okLabel, danger) {
  return modal('Confirmar', (close) => [
    h('p', msg),
    h('div.row-end', h('button', { onclick: () => close(false) }, 'Cancelar'),
      h('button.' + (danger ? 'danger' : 'primary'), { onclick: () => close(true) }, okLabel || 'OK'))
  ], { noFocus: true }).then(v => !!v);
}

export function promptDlg(title, label, value, opts) {
  return modal(title, (close) => {
    const inp = h('input', { type: (opts && opts.type) || 'text', value: value == null ? '' : value, onkeydown: (e) => { if (e.key === 'Enter') close(inp.value); } });
    return [h('label.field', h('span', label), inp),
      h('div.row-end', h('button', { onclick: () => close(undefined) }, 'Cancelar'), h('button.primary', { onclick: () => close(inp.value) }, 'OK'))];
  });
}

export function choiceDlg(title, msg, choices) {
  return modal(title, (close) => [
    msg ? h('p', msg) : null,
    h('div.choice-list', choices.map(c => h('button' + (c.cls ? '.' + c.cls : ''), { onclick: () => close(c.value) }, c.label)))
  ], { noFocus: true });
}

export function pickFiles(opts) {
  return new Promise((resolve) => {
    const inp = h('input', { type: 'file', accept: opts.accept || '', style: { display: 'none' } });
    if (opts.multiple) inp.multiple = true;
    if (opts.dir) { inp.setAttribute('webkitdirectory', ''); inp.setAttribute('directory', ''); }
    inp.addEventListener('change', () => { resolve(Array.from(inp.files || [])); inp.remove(); });
    inp.addEventListener('cancel', () => { resolve([]); inp.remove(); });
    document.body.appendChild(inp);
    inp.click();
  });
}

export function panLabel(p) {
  const v = Math.round(p * 100);
  return v === 0 ? 'C' : v < 0 ? 'L' + (-v) : 'R' + v;
}

let wakeLock = null;
export async function setWake(on) {
  try {
    if (on && !wakeLock && 'wakeLock' in navigator) {
      wakeLock = await navigator.wakeLock.request('screen');
      wakeLock.addEventListener('release', () => { wakeLock = null; });
    } else if (!on && wakeLock) { await wakeLock.release(); wakeLock = null; }
  } catch (e) { /* sem suporte ou negado */ }
}
export function wakeActive() { return !!wakeLock; }

// ícones SVG (não dependem de fonte de emoji)
const ICONS = {
  play: '<path d="M7 4.5v15l13-7.5z"/>',
  pause: '<path d="M6 4h4.5v16H6zM13.5 4H18v16h-4.5z"/>',
  start: '<path d="M5 4h2.5v16H5zM20 4.5v15L8.5 12z"/>',
  end: '<path d="M16.5 4H19v16h-2.5zM4 4.5v15L15.5 12z"/>',
  rew: '<path d="M11.5 5v14L2 12zM21.5 5v14L12 12z"/>',
  ff: '<path d="M12.5 5v14L22 12zM2.5 5v14L12 12z"/>',
  loop: '<path d="M7 7h10v3l4-4-4-4v3H5v6h2zM17 17H7v-3l-4 4 4 4v-3h12v-6h-2z"/>'
};
export function icon(name) {
  const sp = document.createElement('span');
  sp.className = 'ico';
  sp.innerHTML = '<svg viewBox="0 0 24 24" width="1em" height="1em" fill="currentColor" aria-hidden="true">' + ICONS[name] + '</svg>';
  return sp;
}
