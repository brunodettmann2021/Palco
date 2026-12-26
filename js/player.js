// Tela "Tocar": transporte, tom/velocidade, mixer, letra/cifra, partes e dados da música.
import { S, engine, h, $, $$, toast, modal, confirmDlg, promptDlg, choiceDlg, pickFiles, panLabel, setWake, busy, icon } from './ui.js';
import { saveSongSoon, saveSong, trackParams, metroCfg, currentSection, storeFile, newTrack, setLyricsFromText, setChartFromText, loadSong, deleteSong, refreshLists } from './songs.js';
import { TextView, songSemis, songFlats } from './textview.js';
import { transposeKey } from './chords.js';
import { toLRC, fmtTime } from './lyrics.js';
import { applyPreset, ruleMatches, expandFiles, trackNames, trackColor } from './importer.js';
import { uid } from './db.js';

export let playerTV = null;
let built = false;
const els = {};
let seeking = false;

// ---------------- transporte (usado também pelo Modo Palco) ----------------
export async function togglePlay() {
  const song = S.song;
  if (!song) { toast('Escolha uma música primeiro.'); return; }
  if (engine.playing) { engine.pause(); if (!S.stage) setWake(false); return; }
  if (!engine.duration) { toast('Esta música não tem áudio carregado.'); return; }
  if (S.settings.keepAwake) setWake(true);
  const atStart = engine.time < 0.3 || engine.time >= engine.duration - 0.05;
  if (S.settings.countIn && song.bpm > 0 && song.countInBars > 0 && atStart) {
    if (engine.time >= engine.duration - 0.05) engine.seek(0);
    await engine.countIn(song.countInBars * (song.beats || 4), song.bpm);
  } else await engine.play();
}
export function restart() { engine.seek(0); }
export function seekRel(d) { engine.seek(Math.max(0, Math.min(engine.duration, engine.time + d))); }
export function nextPart() {
  if (!S.song) return;
  const { secs, cur } = currentSection(S.song, engine.time);
  if (!secs.length) return seekRel(10);
  const n = secs[cur + 1];
  if (n) { engine.seek(n.t); if (S.loop) setLoop(null); }
}
export function prevPart() {
  if (!S.song) return;
  const t = engine.time;
  const { secs, cur } = currentSection(S.song, t);
  if (!secs.length) return seekRel(-10);
  if (cur >= 0 && t - secs[cur].t > 1.5) engine.seek(secs[cur].t);
  else engine.seek(cur > 0 ? secs[cur - 1].t : 0);
  if (S.loop) setLoop(null);
}
export function sectionEnd(sec) {
  const secs = S.song.sections.slice().sort((a, b) => a.t - b.t);
  const i = secs.findIndex(s => s.id === sec.id);
  return i >= 0 && secs[i + 1] ? secs[i + 1].t : engine.duration;
}
export function setLoop(sec) {
  if (!sec || (S.loop && S.loop.id === sec.id)) { S.loop = null; engine.setLoop(null, null); }
  else {
    const a = sec.t, b = sectionEnd(sec);
    if (b - a < 0.3) { toast('Parte curta demais para loop.'); return; }
    S.loop = { id: sec.id, a, b, name: sec.name };
    engine.setLoop(a, b);
    const t = engine.time;
    if (t < a || t >= b) engine.seek(a);
  }
  if (S.view === 'player' && S.plTab === 'parts') renderParts();
}

// ---------------- construção ----------------
function btn(label, onclick, cls, title) { return h('button' + (cls ? '.' + cls : ''), { onclick, title: title || '' }, label); }

export function initPlayer() {
  if (built) return;
  built = true;
  const root = $('#v-player');
  els.empty = h('div.empty', h('p', 'Nenhuma música aberta.'), h('p', 'Vá em ', h('b', 'Músicas'), ' e toque numa música (ou crie a Demo).'));
  els.name = h('b'); els.artist = h('span.muted');
  els.t = h('span.time', '0:00'); els.d = h('span.time', '0:00');
  els.seek = h('input.seek', { type: 'range', min: 0, max: 1000, value: 0, step: 1 });
  els.seek.addEventListener('input', () => { seeking = true; els.t.textContent = fmtTime(els.seek.value / 1000 * engine.duration); });
  els.seek.addEventListener('change', () => { engine.seek(els.seek.value / 1000 * engine.duration); seeking = false; });
  els.play = h('button.play', { onclick: togglePlay, 'aria-label': 'Tocar/pausar' }, icon('play'));
  els.playIco = '';
  els.count = h('button.tg', { onclick: () => { S.settings.countIn = !S.settings.countIn; updateCountBtn(); saveSettingsSoon(); }, title: 'Contagem antes de começar' }, 'Contagem');
  els.part = h('span.part-now'); els.next = h('span.muted.next-song');
  els.pitch = h('b.tp-val'); els.tempoVal = h('b.tp-val');
  els.tempo = h('input', { type: 'range', min: 50, max: 150, step: 1, value: 100 });
  els.tempo.addEventListener('input', () => setTempo(els.tempo.value / 100));
  els.stageBtn = btn('Modo Palco', () => import('./stage.js').then(m => m.openStage()), 'accent');

  const head = h('div.pl-head',
    h('div.pl-title', h('div.pl-name', els.name, ' ', els.artist), els.part, els.stageBtn),
    els.next,
    h('div.pl-seek', els.t, els.seek, els.d),
    h('div.pl-transport',
      btn(icon('start'), restart, 'icon', 'Início'),
      btn(icon('rew'), prevPart, 'icon', 'Parte anterior'),
      els.play,
      btn(icon('ff'), nextPart, 'icon', 'Próxima parte'),
      els.count),
    h('div.pl-tp',
      h('div.tp', h('span.lbl', 'Tom'), btn('−', () => setPitch((S.song.pitch || 0) - 1), 'sm'), els.pitch, btn('+', () => setPitch((S.song.pitch || 0) + 1), 'sm'),
        btn('Original', () => { setTempo(1); setPitch(0); }, 'sm', 'Voltar tom e velocidade ao original')),
      h('div.tp.tp-tempo', h('span.lbl', 'Vel'), btn('−', () => setTempo((S.song.tempo || 1) - 0.01), 'sm'), els.tempo, btn('+', () => setTempo((S.song.tempo || 1) + 0.01), 'sm'), els.tempoVal))
  );
  els.tabs = h('div.pl-tabs',
    [['text', 'Letra/Cifra'], ['mixer', 'Mixer'], ['parts', 'Partes'], ['info', 'Música']].map(([k, l]) =>
      h('button', { 'data-tab': k, onclick: () => { S.plTab = k; showTab(); } }, l)));
  els.mixer = h('div.pl-pane#pl-mixer');
  els.parts = h('div.pl-pane#pl-parts');
  els.info = h('div.pl-pane#pl-info');
  els.textpane = h('div.pl-pane#pl-text');
  els.col1 = h('div.pl-col1', head, h('div.pl-left', els.tabs, els.mixer, els.parts, els.info));
  els.main = h('div.pl-main', els.col1, els.textpane);
  root.append(els.empty, els.main);
  buildTextPane();
  window.matchMedia('(min-width: 900px), (orientation: landscape) and (min-width: 640px)').addEventListener('change', showTab);
}

function isWide() { return window.matchMedia('(min-width: 900px), (orientation: landscape) and (min-width: 640px)').matches; }

export function showTab() {
  const wide = isWide();
  document.body.classList.toggle('wide', wide);
  if (wide && S.plTab === 'text') S.plTab = 'mixer';
  $$('button', els.tabs).forEach(b => {
    b.classList.toggle('on', b.dataset.tab === S.plTab);
    b.hidden = wide && b.dataset.tab === 'text';
  });
  els.mixer.hidden = S.plTab !== 'mixer';
  els.parts.hidden = S.plTab !== 'parts';
  els.info.hidden = S.plTab !== 'info';
  els.textpane.hidden = !wide && S.plTab !== 'text';
  els.col1.classList.toggle('fill', wide || S.plTab !== 'text');
  if (S.song) {
    if (S.plTab === 'mixer') renderMixer();
    if (S.plTab === 'parts') renderParts();
    if (S.plTab === 'info') renderInfo();
  }
}

export function showSong() {
  initPlayer();
  const song = S.song;
  els.empty.hidden = !!song;
  els.main.hidden = !song;
  if (!song) return;
  els.name.textContent = song.title;
  els.artist.textContent = song.artist ? '· ' + song.artist : '';
  els.d.textContent = fmtTime(engine.duration);
  updateTP(); updateCountBtn(); updateNextSong();
  playerTV.setSong(song, song.view);
  updateViewBtns();
  endSync(true);
  showTab();
}

function updateCountBtn() { els.count.classList.toggle('on', !!S.settings.countIn); }

export function updateNextSong() {
  if (!els.next) return;
  const c = S.setlistCtx;
  if (!c) { els.next.textContent = ''; return; }
  const sl = S.setlists.find(s => s.id === c.id);
  const nid = sl && sl.songIds[c.idx + 1];
  const ns = nid && S.songs.find(s => s.id === nid);
  els.next.textContent = sl ? `${sl.name} ${c.idx + 1}/${sl.songIds.length}` + (ns ? ` · Próxima: ${ns.title}` : ' · última') : '';
}

function updateTP() {
  const s = S.song;
  const p = s.pitch || 0;
  const keyTxt = s.key ? ' (' + transposeKey(s.key, p, s.accPref) + ')' : '';
  els.pitch.textContent = (p > 0 ? '+' : '') + p + keyTxt;
  els.tempo.value = Math.round((s.tempo || 1) * 100);
  els.tempoVal.textContent = Math.round((s.tempo || 1) * 100) + '%' + (s.bpm ? ' · ' + Math.round(s.bpm * (s.tempo || 1)) + ' BPM' : '');
}

export function setPitch(v) {
  if (!S.song) return;
  v = Math.max(-6, Math.min(6, Math.round(v)));
  S.song.pitch = v;
  engine.setPitch(v);
  updateTP();
  playerTV.render();
  import('./stage.js').then(m => m.stageRefresh && m.stageRefresh());
  saveSongSoon();
}
export function setTempo(v) {
  if (!S.song) return;
  v = Math.max(0.5, Math.min(1.5, Math.round(v * 100) / 100));
  S.song.tempo = v;
  engine.setTempo(v);
  updateTP();
  import('./stage.js').then(m => m.stageRefresh && m.stageRefresh(true));
  saveSongSoon();
}

// ---------------- mixer ----------------
function sendTrack(t) { engine.setTrack(trackParams(t)); }

function panControls(get, set) {
  const lab = h('span.pan-lab', panLabel(get()));
  const rng = h('input.pan', { type: 'range', min: -100, max: 100, step: 1, value: Math.round(get() * 100) });
  const bL = h('button.lcr', 'L'), bC = h('button.lcr', 'C'), bR = h('button.lcr', 'R');
  const refresh = () => {
    const p = get();
    lab.textContent = panLabel(p); rng.value = Math.round(p * 100);
    bL.classList.toggle('on', p <= -0.999); bC.classList.toggle('on', Math.abs(p) < 0.001); bR.classList.toggle('on', p >= 0.999);
  };
  const apply = (p) => { set(p); refresh(); };
  bL.onclick = () => apply(-1); bC.onclick = () => apply(0); bR.onclick = () => apply(1);
  rng.addEventListener('input', () => { let v = rng.value / 100; if (Math.abs(v) < 0.04) v = 0; apply(v); });
  refresh();
  return h('div.trk-pan', bL, bC, bR, rng, lab);
}
function volControl(get, set, max) {
  const lab = h('span.vol-lab', Math.round(get() * 100) + '%');
  const rng = h('input.vol', { type: 'range', min: 0, max: (max || 1.5) * 100, step: 1, value: Math.round(get() * 100) });
  rng.addEventListener('input', () => { set(rng.value / 100); lab.textContent = rng.value + '%'; });
  rng.addEventListener('dblclick', () => { rng.value = 100; set(1); lab.textContent = '100%'; });
  return h('div.trk-vol', h('span.lbl', 'Vol'), rng, lab);
}

export function renderMixer() {
  const song = S.song;
  if (!song) return;
  const p = els.mixer;
  p.innerHTML = '';
  const anySolo = song.tracks.some(t => t.solo);
  p.appendChild(h('div.mix-tools',
    btn('Salvar mix…', saveMix), btn('Mixes salvos', loadMixDlg),
    btn('Aplicar preset padrão', () => { applyPreset(song.tracks, S.settings.preset); song.tracks.forEach(sendTrack); saveSongSoon(); renderMixer(); toast('Preset padrão aplicado.'); }),
    btn('Tornar padrão', makeDefaultFromMix)));
  if (!song.tracks.length) p.appendChild(h('p.muted', 'Esta música não tem pistas de áudio.'));
  for (const t of song.tracks) {
    const row = h('div.trk' + (t.error ? '.err' : '') + (anySolo && !t.solo ? '.dim' : ''), { style: { '--c': t.color || trackColor(t.name) } });
    const tg = (label, key, cls) => {
      const b = h('button.tg.' + cls, label);
      b.classList.toggle('on', !!t[key]);
      b.onclick = () => { t[key] = !t[key]; sendTrack(t); saveSongSoon(); if (key === 'solo') renderMixer(); else b.classList.toggle('on', !!t[key]); };
      return b;
    };
    row.append(
      h('div.trk-top', h('span.trk-name', t.name), h('span.badge', t.error ? '⚠ ' + t.error : t.stereo ? 'estéreo' : 'mono'),
        tg('M', 'mute', 'm'), tg('S', 'solo', 's'), t.stereo ? tg('Mono', 'mono', 'mo') : null),
      panControls(() => t.pan, (v) => { t.pan = v; sendTrack(t); saveSongSoon(); }),
      volControl(() => t.gain, (v) => { t.gain = v; sendTrack(t); saveSongSoon(); }));
    p.appendChild(row);
  }
  // metrônomo do app
  const m = song.metro;
  const mOn = h('button.tg', { onclick: () => { m.enabled = !m.enabled; mOn.classList.toggle('on', m.enabled); engine.setMetro(metroCfg(song)); saveSongSoon(); if (m.enabled && !song.bpm) toast('Defina o BPM na aba Música.'); } }, 'Ligado');
  mOn.classList.toggle('on', !!m.enabled);
  p.appendChild(h('div.trk.metro', { style: { '--c': '#ff9f1c' } },
    h('div.trk-top', h('span.trk-name', 'Metrônomo do app'), h('span.badge', song.bpm ? song.bpm + ' BPM · ' + (song.beats || 4) + '/4' : 'sem BPM'), mOn),
    panControls(() => m.pan, (v) => { m.pan = v; engine.setMetro(metroCfg(song)); saveSongSoon(); }),
    volControl(() => m.gain, (v) => { m.gain = v; engine.setMetro(metroCfg(song)); saveSongSoon(); }, 1.5),
    h('div.hint', 'A contagem (count-in) também sai por aqui.')));
  // master
  const mm = h('button.tg', { onclick: () => { song.master.mono = !song.master.mono; mm.classList.toggle('on', song.master.mono); engine.setMaster({ mono: song.master.mono }); saveSongSoon(); if (song.master.mono) toast('Master mono junta L e R: a separação fone/mesa deixa de existir.', 4000); } }, 'Mono');
  mm.classList.toggle('on', !!song.master.mono);
  els.meterL = h('div.meter-fill'); els.meterR = h('div.meter-fill');
  p.appendChild(h('div.trk.master', { style: { '--c': '#fff' } },
    h('div.trk-top', h('span.trk-name', 'Master'), mm),
    volControl(() => song.master.gain, (v) => { song.master.gain = v; engine.setMaster({ gain: v }); saveSongSoon(); }, 1.5),
    h('div.meters', h('span.lbl', 'L'), h('div.meter', els.meterL), h('span.lbl', 'R'), h('div.meter', els.meterR))));
}

async function saveMix() {
  const song = S.song;
  const name = await promptDlg('Salvar mix', 'Nome do mix (ex.: Fone L / Mesa R)', 'Mix ' + ((song.mixes || []).length + 1));
  if (!name) return;
  const tracks = {};
  song.tracks.forEach(t => { tracks[t.name] = { gain: t.gain, pan: t.pan, mute: t.mute, solo: t.solo, mono: t.mono }; });
  song.mixes = (song.mixes || []).filter(m => m.name !== name);
  song.mixes.push({ name, tracks, master: { ...song.master }, metro: { pan: song.metro.pan, gain: song.metro.gain, enabled: song.metro.enabled } });
  saveSongSoon();
  toast('Mix “' + name + '” salvo nesta música.');
}
async function loadMixDlg() {
  const song = S.song;
  const mixes = song.mixes || [];
  if (!mixes.length) { toast('Nenhum mix salvo nesta música ainda.'); return; }
  const v = await modal('Mixes desta música', (close) => mixes.map(m => h('div.list-row',
    h('span.grow', m.name),
    btn('Aplicar', () => close({ a: 'apply', m }), 'primary'),
    btn('Apagar', () => close({ a: 'del', m }), 'danger'))));
  if (!v) return;
  if (v.a === 'del') { song.mixes = mixes.filter(x => x !== v.m); saveSongSoon(); toast('Mix apagado.'); return; }
  song.tracks.forEach(t => { const x = v.m.tracks[t.name]; if (x) Object.assign(t, x); sendTrack(t); });
  if (v.m.master) { Object.assign(song.master, v.m.master); engine.setMaster(song.master); }
  if (v.m.metro) { Object.assign(song.metro, v.m.metro); engine.setMetro(metroCfg(song)); }
  saveSongSoon(); renderMixer(); toast('Mix “' + v.m.name + '” aplicado.');
}
async function makeDefaultFromMix() {
  const song = S.song;
  const ok = await confirmDlg('Criar/atualizar regras do preset padrão com o nome de cada pista desta música (pan, volume e mudo)? Assim, pistas com o mesmo nome em outras músicas recebem o mesmo ajuste ao importar.', 'Tornar padrão');
  if (!ok) return;
  const pr = S.settings.preset;
  for (const t of song.tracks) {
    const word = t.name.toLowerCase();
    let r = pr.rules.find(r => ruleMatches(r, t.name));
    if (!r) { r = { words: word, pan: t.pan, gain: t.gain, mute: t.mute }; pr.rules.push(r); }
    else Object.assign(r, { pan: t.pan, gain: t.gain, mute: t.mute });
  }
  pr.rest = 'keep';
  saveSettingsSoon();
  toast('Preset padrão atualizado (ver em Ajustes).');
}

// ---------------- partes ----------------
const QUICK = ['Intro', 'Verso', 'Pré-refrão', 'Refrão', 'Ponte', 'Solo', 'Final'];
export function renderParts() {
  const song = S.song;
  const p = els.parts;
  p.innerHTML = '';
  p.appendChild(h('p.hint', 'Com a música tocando, toque no nome da parte no momento em que ela começa.'));
  p.appendChild(h('div.quick', QUICK.map(n => btn('+ ' + n, () => addPart(n))), btn('+ Outra…', async () => { const n = await promptDlg('Nova parte', 'Nome', ''); if (n) addPart(n); })));
  const { secs, cur } = currentSection(song, engine.time);
  if (!secs.length) p.appendChild(h('p.muted', 'Nenhuma parte marcada.'));
  secs.forEach((s, i) => {
    const looping = S.loop && S.loop.id === s.id;
    p.appendChild(h('div.part-row' + (i === cur ? '.cur' : ''),
      h('button.part-name', { onclick: () => { engine.seek(s.t); } }, s.name),
      h('span.time', fmtTime(s.t, true)),
      btn('−', () => nudge(s, -0.1), 'sm', '−0,1 s'), btn('+', () => nudge(s, 0.1), 'sm', '+0,1 s'),
      btn(looping ? 'Loop ligado' : 'Loop', () => setLoop(s), 'tg.loopbtn' + (looping ? '.on' : '')),
      btn('✎', async () => { const n = await promptDlg('Renomear parte', 'Nome', s.name); if (n) { s.name = n; saveSongSoon(); renderParts(); } }, 'sm'),
      btn('✕', () => { song.sections = song.sections.filter(x => x !== s); if (S.loop && S.loop.id === s.id) setLoop(null); saveSongSoon(); renderParts(); }, 'sm')));
  });
  p.appendChild(h('div.row-wrap',
    btn('Gerar partes pela cifra', partsFromChart),
    S.loop ? btn('Desligar loop', () => setLoop(null)) : null));
}
function addPart(name) {
  const song = S.song;
  const t = Math.round(engine.time * 100) / 100;
  song.sections = song.sections || [];
  song.sections.push({ id: uid('sec'), name, t });
  saveSongSoon(); renderParts();
  toast(name + ' em ' + fmtTime(t, true));
}
function nudge(s, d) { s.t = Math.max(0, Math.round((s.t + d) * 100) / 100); saveSongSoon(); renderParts(); }
function partsFromChart() {
  const song = S.song;
  if (!song.chart) { toast('Esta música não tem cifra.'); return; }
  const rows = song.chart.rows; const out = [];
  rows.forEach((r, i) => {
    if (r.type !== 'section') return;
    for (let j = i + 1; j < rows.length; j++) { if (rows[j].type === 'section') break; if (rows[j].t != null) { out.push({ id: uid('sec'), name: r.name, t: rows[j].t }); break; } }
  });
  if (!out.length) { toast('Nenhuma seção com tempo na cifra. Sincronize a cifra primeiro.'); return; }
  song.sections = out; saveSongSoon(); renderParts(); toast(out.length + ' partes criadas.');
}

// ---------------- dados da música ----------------
let taps = [];
export function renderInfo() {
  const song = S.song;
  const p = els.info;
  p.innerHTML = '';
  const field = (label, key, type, extra) => {
    const inp = h('input', Object.assign({ type: type || 'text', value: song[key] == null ? '' : song[key] }, extra || {}));
    inp.addEventListener('change', () => {
      song[key] = type === 'number' ? (+inp.value || 0) : inp.value.trim();
      if (key === 'bpm' || key === 'beats') engine.setMetro(metroCfg(song));
      if (key === 'title') els.name.textContent = song.title;
      if (key === 'key') { updateTP(); playerTV.render(); }
      if (key === 'bpm') updateTP();
      saveSongSoon();
    });
    return h('label.field', h('span', label), inp);
  };
  const tapBtn = btn('Tap', () => {
    const now = performance.now();
    taps = taps.filter(t => now - t < 3000); taps.push(now);
    if (taps.length >= 3) {
      const iv = (taps[taps.length - 1] - taps[0]) / (taps.length - 1);
      song.bpm = Math.round(60000 / iv);
      bpmInp.querySelector('input').value = song.bpm;
      engine.setMetro(metroCfg(song)); updateTP(); saveSongSoon();
    }
  }, 'tap');
  const bpmInp = field('BPM', 'bpm', 'number', { min: 0, max: 300, inputMode: 'numeric' });
  p.append(
    h('div.grid2', field('Título', 'title'), field('Artista', 'artist'),
      field('Tom original (ex.: G, Am)', 'key'), h('div.bpm-row', bpmInp, tapBtn),
      field('Tempos por compasso', 'beats', 'number', { min: 1, max: 12 })),
    h('div.field', h('span', 'Contagem antes de começar (compassos)'),
      h('div.seg', [0, 1, 2].map(n => h('button' + (song.countInBars === n ? '.on' : ''), { onclick: () => { song.countInBars = n; saveSongSoon(); renderInfo(); } }, n === 0 ? 'Sem' : String(n))))),
    h('div.field', h('span', 'Metrônomo: 1º tempo começa em (segundos)'),
      h('div.row-wrap', (() => { const i = h('input', { type: 'number', step: '0.01', value: song.metro.offset || 0, onchange: () => { song.metro.offset = +i.value || 0; engine.setMetro(metroCfg(song)); saveSongSoon(); } }); return i; })(),
        btn('Usar posição atual', () => { song.metro.offset = Math.round(engine.time * 100) / 100; engine.setMetro(metroCfg(song)); saveSongSoon(); renderInfo(); }))),
    h('h4', 'Pistas'),
    h('div', song.tracks.map(t => h('div.list-row',
      h('span.dot', { style: { background: t.color } }), h('span.grow', t.name),
      btn('Renomear', async () => { const n = await promptDlg('Renomear pista', 'Nome', t.name); if (n) { t.name = n; t.color = trackColor(n); saveSongSoon(); renderInfo(); } }, 'sm'),
      btn('Remover', async () => { if (await confirmDlg('Remover a pista “' + t.name + '”?', 'Remover', true)) { song.tracks = song.tracks.filter(x => x !== t); await saveSong(song); await loadSong(song.id); showSong(); } }, 'sm.danger')))),
    h('div.row-wrap',
      btn('+ Adicionar pistas', addTracks),
      btn('Exportar esta música (.zip)', () => import('./app.js').then(m => m.exportSongs([song.id], song.title))),
      btn('Excluir música', async () => { if (await confirmDlg('Excluir “' + song.title + '” e seus áudios deste aparelho?', 'Excluir', true)) { await deleteSong(song.id); S.song = null; showSong(); import('./app.js').then(m => m.go('library')); } }, 'danger')),
    h('p.hint', `Motor de áudio: ${engine.mode || '—'} · ${engine.ctx ? engine.ctx.sampleRate + ' Hz' : ''} · latência estimada ${Math.round(engine.latency() * 1000)} ms`));
}

async function addTracks() {
  const song = S.song;
  const files = await pickFiles({ accept: 'audio/*,.zip', multiple: true });
  if (!files.length) return;
  busy('Importando…');
  try {
    const ex = await expandFiles(files, busy);
    const names = trackNames(ex.audio.map(a => a.name));
    for (let i = 0; i < ex.audio.length; i++) {
      const fid = await storeFile(ex.audio[i].name, ex.audio[i].blob);
      const t = newTrack(names[i], fid);
      applyPreset([t], Object.assign({}, S.settings.preset, { rest: 'keep' }));
      song.tracks.push(t);
    }
    await saveSong(song);
    await loadSong(song.id);
  } catch (e) { toast('Erro: ' + e.message); }
  busy(null);
  showSong();
}

// ---------------- letra / cifra ----------------
function buildTextPane() {
  const p = els.textpane;
  els.viewBtns = h('div.seg', [['lyrics', 'Letra'], ['chords', 'Cifra'], ['both', 'As duas']].map(([k, l]) =>
    h('button', { 'data-v': k, onclick: () => { S.song.view = k; playerTV.setSong(S.song, k); updateViewBtns(); saveSongSoon(); } }, l)));
  els.offset = h('b.off-val');
  els.capo = h('b'); els.shift = h('b'); els.acc = h('button.sm');
  els.tools2 = h('div.tv-tools2',
    h('div.tp', h('span.lbl', 'Atraso da letra'), btn('−0,25', () => setOffset(-0.25), 'sm'), els.offset, btn('+0,25', () => setOffset(0.25), 'sm')),
    h('div.tp', h('span.lbl', 'Capotraste'), btn('−', () => setCapo(-1), 'sm'), els.capo, btn('+', () => setCapo(1), 'sm')),
    h('div.tp', h('span.lbl', 'Ajuste da cifra'), btn('−', () => setShift(-1), 'sm'), els.shift, btn('+', () => setShift(1), 'sm')),
    h('div.tp', h('span.lbl', 'Grafia'), els.acc),
    h('div.tp', h('span.lbl', 'Letra'), btn('A−', () => font(-0.1), 'sm'), btn('A+', () => font(0.1), 'sm')));
  els.acc.onclick = () => { const s = S.song; s.accPref = s.accPref === 'auto' ? '#' : s.accPref === '#' ? 'b' : 'auto'; updateTextTools(); playerTV.render(); saveSongSoon(); };
  els.tools2.hidden = true;
  els.chordNow = h('div.cb-now'); els.chordNext = h('div.cb-next');
  els.chordbar = h('div.chordbar', h('span.lbl', 'Acorde'), els.chordNow, h('span.lbl', 'depois'), els.chordNext);
  els.chordbar.hidden = true;
  els.syncbar = h('div.syncbar',
    h('div.sync-msg', 'Sincronizando: toque MARCAR (ou Enter) no início de cada linha destacada.'),
    h('div.sync-btns', btn('Desfazer', undoMark), h('button.mark', { onclick: () => markLine() }, 'MARCAR'), btn('Concluir', () => endSync())));
  els.syncbar.hidden = true;
  const tv = h('div.tv');
  p.append(
    h('div.tv-tools', els.viewBtns, btn('Sincronizar', startSync, 'accent'), btn('Editar', editText), btn('⚙', () => { els.tools2.hidden = !els.tools2.hidden; updateTextTools(); }, 'icon')),
    els.tools2, els.chordbar, els.syncbar, tv);
  playerTV = new TextView(tv, {
    baseFont: 20,
    fontScale: () => S.settings.playerFont,
    onRowTap: (i, view) => {
      if (S.sync) { view.setCursor(i); markLine(); return; }
      const it = view.list[i];
      if (it && it.t != null) engine.seek(Math.max(0, it.t + (S.song.lyricOffset || 0)));
    },
    onChord: (now, next, has) => { els.chordbar.hidden = !has; els.chordNow.textContent = now || '—'; els.chordNext.textContent = next || ''; }
  });
}
function updateViewBtns() { $$('button', els.viewBtns).forEach(b => b.classList.toggle('on', b.dataset.v === (S.song.view || 'both'))); }
function updateTextTools() {
  const s = S.song;
  if (!s) return;
  const o = s.lyricOffset || 0;
  els.offset.textContent = (o > 0 ? '+' : '') + o.toFixed(2).replace('.', ',') + ' s';
  els.capo.textContent = String(s.capo || 0);
  els.shift.textContent = ((s.chartShift || 0) > 0 ? '+' : '') + (s.chartShift || 0);
  els.acc.textContent = s.accPref === '#' ? '♯ sustenido' : s.accPref === 'b' ? '♭ bemol' : 'automática';
}
function setOffset(d) { const s = S.song; s.lyricOffset = Math.round(((s.lyricOffset || 0) + d) * 100) / 100; updateTextTools(); saveSongSoon(); }
function setCapo(d) { const s = S.song; s.capo = Math.max(0, Math.min(11, (s.capo || 0) + d)); updateTextTools(); playerTV.render(); saveSongSoon(); }
function setShift(d) { const s = S.song; s.chartShift = Math.max(-11, Math.min(11, (s.chartShift || 0) + d)); updateTextTools(); playerTV.render(); saveSongSoon(); }
function font(d) { S.settings.playerFont = Math.max(0.6, Math.min(3, Math.round((S.settings.playerFont + d) * 10) / 10)); playerTV.applyFont(); saveSettingsSoon(); }

async function editText() {
  const song = S.song;
  const lyrTxt = song.lyrics ? (song.lyrics.lines.some(l => l.t != null) ? toLRC(song.lyrics.lines) : song.lyrics.lines.map(l => l.text).join('\n')) : '';
  const lta = h('textarea.big', { rows: 10, placeholder: 'Cole a letra aqui (texto puro ou .lrc com tempos [mm:ss.xx]).\nSe tiver cifra, pode deixar vazio: a letra sai da cifra.' });
  lta.value = lyrTxt;
  const cta = h('textarea.big.mono', { rows: 12, placeholder: 'Cole a cifra aqui (acordes na linha de cima da letra, como no Cifra Club, ou ChordPro [C]).\nSeções: [Intro], [Refrão]...' });
  cta.value = song.chart ? song.chart.raw : '';
  const loadInto = async (ta, accept) => { const f = await pickFiles({ accept }); if (f[0]) ta.value = await f[0].text(); };
  let pdfCapo = 0;
  const loadPdf = async () => {
    const f = await pickFiles({ accept: '.pdf,application/pdf' });
    if (!f[0]) return;
    busy('Lendo o PDF…');
    try {
      const { cifraFromPdf } = await import('./pdfcifra.js');
      const r = await cifraFromPdf(f[0], busy);
      busy(null);
      if (!r.chordLines && !r.lyricLines) { toast('Não achei letra nem cifra nesse PDF.', 4000); return; }
      cta.value = r.text;
      if (r.meta.capo) pdfCapo = r.meta.capo;
      lta.value = '';
      toast(`PDF lido: ${r.chordLines} linhas de acordes (coloridas) e ${r.lyricLines} de letra.${r.meta.key ? ' Tom ' + r.meta.key + '.' : ''} Confira e toque em Salvar.`, 5000);
    } catch (e) { busy(null); toast('Erro ao ler o PDF: ' + e.message, 5000); console.error(e); }
  };
  const res = await modal('Letra e cifra', (close) => [
    h('div.field', h('span', 'Letra'), lta,
      h('div.row-wrap', btn('Importar .lrc/.txt', () => loadInto(lta, '.lrc,.txt,text/plain')),
        btn('Exportar .lrc', () => import('./backup.js').then(m => m.downloadBlob(new Blob([toLRC(song.lyrics ? song.lyrics.lines : [], song)], { type: 'text/plain' }), (song.title || 'letra') + '.lrc'))),
        btn('Limpar tempos da letra', () => { if (song.lyrics) song.lyrics.lines.forEach(l => l.t = null); lta.value = song.lyrics ? song.lyrics.lines.map(l => l.text).join('\n') : ''; toast('Tempos da letra apagados (salve para confirmar).'); }))),
    h('div.field', h('span', 'Cifra'), cta,
      h('div.row-wrap', btn('Importar PDF (Cifra Club)', loadPdf, 'accent'), btn('Importar arquivo', () => loadInto(cta, '.txt,.cho,.chordpro,.chopro,.crd,.pro,text/plain')),
        btn('Limpar tempos da cifra', () => { if (song.chart) song.chart.rows.forEach(r => { if (r.type === 'line') r.t = null; }); toast('Tempos da cifra apagados (salve para confirmar).'); }))),
    h('p.hint', 'PDF do Cifra Club: o app separa sozinho os acordes (texto colorido) da letra (texto preto). A letra fica dentro da cifra; “Só letra” mostra só ela, sincronizada junto.'),
    h('p.hint', 'Os tempos já marcados são mantidos se você só corrigir palavras (mesma quantidade de linhas).'),
    h('div.row-end', btn('Cancelar', () => close(false)), btn('Salvar', () => close(true), 'primary'))
  ], { wide: true, noFocus: true });
  if (!res) { playerTV.render(); return; }
  setLyricsFromText(song, lta.value);
  setChartFromText(song, cta.value);
  if (pdfCapo && !song.capo) song.capo = pdfCapo;
  await saveSong(song);
  playerTV.setSong(song, song.view);
  els.name.textContent = song.title;
  import('./stage.js').then(m => m.stageRefresh && m.stageRefresh());
}

// ---------- sincronizar ----------
function activeTV() { return S.stage ? (window.__stageTV || playerTV) : playerTV; }
export function startSync() {
  const tv = activeTV();
  if (tv.kind === 'none') { toast('Cole a letra ou a cifra primeiro (Editar).'); return; }
  if (!engine.duration) { toast('Precisa de áudio para sincronizar.'); return; }
  S.sync = { stack: [] };
  let start = tv.cur >= 0 ? tv.nextTimeable(tv.cur) : tv.nextTimeable(-1);
  if (start < 0) start = tv.nextTimeable(-1);
  tv.setCursor(start);
  els.syncbar.hidden = false;
  document.body.classList.add('syncing');
  if (!engine.playing) togglePlay();
}
export function markLine() {
  const tv = activeTV();
  if (!S.sync) return false;
  const i = tv.cursor;
  if (i < 0) { endSync(); return true; }
  tv.markRow(i, engine.time);
  S.sync.stack.push(i);
  const n = tv.nextTimeable(i);
  tv.setCursor(n);
  saveSongSoon();
  if (n < 0) { toast('Fim das linhas — sincronização concluída.'); endSync(); }
  return true;
}
function undoMark() {
  const tv = activeTV();
  if (!S.sync || !S.sync.stack.length) return;
  const i = S.sync.stack.pop();
  tv.list[i].t = null;
  tv.recalcTimes();
  tv.setCursor(i);
  const prev = S.sync.stack.length ? tv.list[S.sync.stack[S.sync.stack.length - 1]].t : 0;
  engine.seek(Math.max(0, (prev || 0) - 0.5));
  saveSongSoon();
}
export function endSync(silent) {
  if (!els.syncbar) return;
  const was = !!S.sync;
  S.sync = null;
  els.syncbar.hidden = true;
  document.body.classList.remove('syncing');
  if (playerTV) playerTV.setCursor(-1);
  if (window.__stageTV) window.__stageTV.setCursor(-1);
  if (was && !silent) { saveSongSoon(); toast('Tempos salvos.'); }
}

// ---------------- atualização contínua ----------------
let lastSecRender = -2;
export function playerTick() {
  if (!S.song || !els.main) return;
  const t = engine.time, d = engine.duration;
  if (!seeking) {
    els.t.textContent = fmtTime(t);
    els.seek.value = d ? Math.round(t / d * 1000) : 0;
  }
  const pi = engine.playing ? 'pause' : 'play';
  if (els.playIco !== pi) { els.playIco = pi; els.play.replaceChildren(icon(pi)); }
  els.play.classList.toggle('on', engine.playing);
  const { secs, cur } = currentSection(S.song, t);
  const pn = cur >= 0 ? secs[cur].name + (S.loop ? ' (loop)' : '') : '';
  if (els.part.textContent !== pn) els.part.textContent = pn;
  if (S.plTab === 'parts' && !els.parts.hidden && cur !== lastSecRender) { lastSecRender = cur; renderParts(); }
  if (!els.textpane.hidden) playerTV.update(t);
  if (els.meterL && !els.mixer.hidden) {
    const st = engine.state;
    els.meterL.style.width = Math.min(100, st.peakL * 100) + '%';
    els.meterR.style.width = Math.min(100, st.peakR * 100) + '%';
    els.meterL.classList.toggle('hot', st.peakL > 0.99); els.meterR.classList.toggle('hot', st.peakR > 0.99);
  }
}

// ajustes (salvos pelo app.js)
export function saveSettingsSoon() { import('./app.js').then(m => m.saveSettingsSoon()); }
