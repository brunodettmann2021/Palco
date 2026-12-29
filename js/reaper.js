// Modo REAPER: o Palco segue o REAPER (controle web, porta 8080).
// Cada REGIÃO do projeto é uma música; o Palco abre a letra/cifra da música
// com o mesmo nome e acompanha a posição do REAPER. Nenhum áudio toca no Palco.
import { S, engine, h, $, toast, modal, busy } from './ui.js';
import { db } from './db.js';
import { newSong } from './songs.js';

const A = window.AndroidPalco || null;
const E = window.palcoNative || null;

export const R = {
  on: false, base: '', ok: false, lastOk: 0, errors: 0,
  play: 0, pos: 0, stamp: 0, regions: [], region: null, timer: 0, n: 0
};

const norm = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
  .replace(/^\s*\d{1,3}\s*[-._)]\s*/, '').replace(/[^a-z0-9]+/g, ' ').trim();

// ---------------- HTTP (sem bloqueio de CORS) ----------------
let reqId = 0;
const waiting = new Map();
window.__palcoHttp = (id, ok, text) => { const w = waiting.get(id); if (w) { waiting.delete(id); ok ? w.res(text) : w.rej(new Error(text || 'sem resposta')); } };

function httpGet(url) {
  if (A && A.httpGetAsync) {
    return new Promise((res, rej) => {
      const id = 'r' + (++reqId);
      waiting.set(id, { res, rej });
      A.httpGetAsync(id, url);
      setTimeout(() => { if (waiting.has(id)) { waiting.delete(id); rej(new Error('tempo esgotado')); } }, 2500);
    });
  }
  if (E && E.http) return E.http(url).then(r => { if (!r.ok) throw new Error(r.error || 'HTTP ' + r.status); return r.text; });
  const ctl = new AbortController();
  setTimeout(() => ctl.abort(), 2000);
  return fetch(url, { signal: ctl.signal, cache: 'no-store' }).then(r => { if (!r.ok) throw new Error('HTTP ' + r.status); return r.text(); });
}

export function cleanBase(u) {
  u = String(u || '').trim();
  if (!u) return '';
  if (!/^https?:\/\//i.test(u)) u = 'http://' + u;
  if (!/:\d+(\/|$)/.test(u.replace(/^https?:\/\//i, ''))) u = u.replace(/\/*$/, '') + ':8080';
  return u.replace(/\/+$/, '');
}
export async function defaultBase() {
  const saved = await db.getKV('reaperUrl', '');
  if (saved) return saved;
  return E ? 'http://127.0.0.1:8080' : '';
}

function cmd(c) { return httpGet(R.base + '/_/' + c); }

function parse(text) {
  const regions = [];
  for (const line of String(text).split('\n')) {
    const t = line.split('\t');
    if (t[0] === 'TRANSPORT') { R.play = +t[1] || 0; R.pos = parseFloat(t[2]) || 0; R.stamp = performance.now(); }
    else if (t[0] === 'REGION') regions.push({ name: t[1], id: t[2], start: parseFloat(t[3]) || 0, end: parseFloat(t[4]) || 0 });
    else if (t[0] === 'REGION_LIST') R._gotRegions = true;
  }
  if (R._gotRegions) { R.regions = regions.sort((a, b) => a.start - b.start); R._gotRegions = false; }
}

export async function test(base) {
  const txt = await httpGet(cleanBase(base) + '/_/TRANSPORT;REGION');
  if (!/TRANSPORT/.test(txt)) throw new Error('respondeu, mas não parece o REAPER');
  const n = (txt.match(/^REGION\t/mg) || []).length;
  return n;
}

// posição que está sendo ouvida agora (segundos no projeto)
function projPos() {
  let p = R.pos;
  if (R.play === 1 || R.play === 5) p += (performance.now() - R.stamp) / 1000;
  return p + (S.settings.reaperLatencyMs || 0) / 1000;
}
function regionAt(p) {
  let best = null;
  for (const r of R.regions) if (p >= r.start - 0.02 && p < r.end) best = r;
  return best;
}

// ---------------- ligar / desligar ----------------
export async function start(base) {
  R.base = cleanBase(base);
  await db.setKV('reaperUrl', R.base);
  R.on = true; R.ok = false; R.region = null; R.n = 0;
  engine.pause();
  try { engine.unload(); } catch (e) {}
  S.setlistCtx = null;
  engine.ext = {
    time: () => { const r = R.region; return r ? Math.max(0, Math.min(projPos() - r.start, r.end - r.start)) : 0; },
    duration: () => (R.region ? R.region.end - R.region.start : 0) || 0.001,
    playing: () => R.play === 1 || R.play === 5,
    play: () => cmd('1007').catch(() => {}),          // Transport: Play
    pause: () => cmd('1008').catch(() => {}),         // Transport: Pause
    seek: (t) => { if (R.region) { const p = R.region.start + Math.max(0, t); R.pos = p; R.stamp = performance.now(); return cmd('SET/POS/' + p.toFixed(3)).catch(() => {}); } }
  };
  await showRegion(null);
  const stage = await import('./stage.js');
  stage.openStage();
  poll();
}

export function stop() {
  if (!R.on) return;
  R.on = false;
  clearTimeout(R.timer);
  engine.ext = null;
  if (S.song && S.song.reaperTemp) S.song = null;
}

async function poll() {
  if (!R.on) return;
  const t0 = performance.now();
  try {
    const q = (R.n++ % 20 === 0 || !R.regions.length) ? 'TRANSPORT;REGION' : 'TRANSPORT';
    parse(await cmd(q));
    R.ok = true; R.errors = 0; R.lastOk = Date.now();
    const r = regionAt(projPos());
    if ((r && r.id) !== (R.region && R.region.id) || (r && R.region && r.name !== R.region.name)) { R.region = r; showRegion(r); }
    else if (r) R.region = r;
  } catch (e) {
    R.errors++;
    if (R.errors === 3) toast('REAPER não responde em ' + R.base + '. Confira o controle web e o Wi-Fi.', 5000);
    R.ok = false;
  }
  updateBadge();
  const wait = R.ok ? Math.max(30, 120 - (performance.now() - t0)) : 1500;
  R.timer = setTimeout(poll, wait);
}

function findSong(name) {
  const n = norm(name);
  if (!n) return null;
  return S.songs.find(s => norm(s.title) === n) || S.songs.find(s => s.local && norm(s.local.dir) === n)
    || S.songs.find(s => norm(s.title).startsWith(n) || n.startsWith(norm(s.title))) || null;
}

async function showRegion(r) {
  const stage = await import('./stage.js');
  const player = await import('./player.js');
  if (S.sync) player.endSync();
  let song = r ? findSong(r.name) : null;
  if (!song) {
    song = newSong({ id: 'reaper_tmp', title: r ? r.name : 'REAPER', reaperTemp: true });
    song.missing = !!r;
  }
  S.song = song; S.loop = null;
  stage.stageRefresh();
  updateBadge();
}

function updateBadge() {
  const b = $('#stage .st-pos');
  if (!b || !R.on) return;
  const i = R.region ? R.regions.findIndex(x => x.id === R.region.id) : -1;
  b.textContent = (R.ok ? '● REAPER' : '○ REAPER') + (i >= 0 ? ` ${i + 1}/${R.regions.length}` : '');
  b.style.color = R.ok ? '#06d6a0' : '#ef476f';
}

// próxima / anterior região
export function goRegion(delta) {
  if (!R.regions.length) return false;
  const p = projPos();
  let i = R.region ? R.regions.findIndex(x => x.id === R.region.id) : R.regions.findIndex(x => x.start > p) - (delta > 0 ? 1 : 0);
  const j = Math.max(0, Math.min(R.regions.length - 1, i + delta));
  if (j === i) { toast(delta > 0 ? 'Última região.' : 'Primeira região.'); return false; }
  const r = R.regions[j];
  R.pos = r.start; R.stamp = performance.now(); R.region = r; showRegion(r);
  cmd('SET/POS/' + r.start.toFixed(3)).catch(() => {});
  return true;
}
export function neighbor(delta) {
  if (!R.region) return null;
  const i = R.regions.findIndex(x => x.id === R.region.id);
  return R.regions[i + delta] || null;
}

// ---------------- janela de configuração ----------------
export async function dialog() {
  const base = await defaultBase();
  const lat = S.settings.reaperLatencyMs || 0;
  return modal('Modo REAPER', (close) => {
    const inp = h('input', { type: 'text', value: base, placeholder: E ? 'http://127.0.0.1:8080' : 'ex.: 192.168.0.10:8080' });
    const status = h('p.hint', '');
    const latIn = h('input', { type: 'number', step: 10, value: lat, onchange: () => { S.settings.reaperLatencyMs = +latIn.value || 0; import('./app.js').then(m => m.saveSettingsSoon()); } });
    const doTest = async () => {
      status.textContent = 'Testando…';
      try { const n = await test(inp.value); status.textContent = `✓ Conectado ao REAPER · ${n} região${n === 1 ? '' : 'ões'} no projeto.`; return true; }
      catch (e) { status.textContent = '✗ Não conectou: ' + e.message + '. Confira o endereço e se o controle web está ligado.'; return false; }
    };
    return [
      h('p', 'O Palco segue o REAPER: cada região do projeto é uma música, e a letra/cifra da música com o mesmo nome aparece sincronizada.'),
      h('label.field', h('span', 'Endereço do REAPER'), inp),
      h('div.row-wrap', h('button', { onclick: doTest }, 'Testar conexão'),
        h('button.accent', { onclick: async () => { if (await doTest()) { close(true); start(inp.value); } } }, '▶ Iniciar Modo REAPER')),
      status,
      h('label.field', h('span', 'Ajuste de atraso da letra (ms, + adianta)'), latIn),
      h('details', h('summary', 'Como ligar no REAPER'),
        h('ol',
          h('li', 'REAPER → Options → Preferences → Control/OSC/web → Add.'),
          h('li', 'Control surface mode: “Web browser interface”. Porta 8080. OK.'),
          h('li', E ? 'Neste PC o endereço é http://127.0.0.1:8080.' : 'No celular, use o endereço que o REAPER mostra nessa tela (ex.: 192.168.0.10:8080). PC e celular no mesmo Wi-Fi.'),
          h('li', 'Dê às regiões o mesmo nome das pastas das músicas no Palco (ex.: região “Janaina” → pasta Palco/Janaina com o PDF da cifra). Não precisa de áudio na pasta.'),
          h('li', 'Para sincronizar a letra: no Modo REAPER, toque “Sincronizar” e “MARCAR” em cada linha enquanto o REAPER toca. Fica salvo no palco.json.')))
    ];
  });
}
