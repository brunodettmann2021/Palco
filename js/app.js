// Palco do Bruno — inicialização, navegação, biblioteca, importação, ajustes e atalhos.
import { APP_NAME, APP_VERSION } from './config.js';
import { S, engine, h, $, $$, toast, busy, modal, confirmDlg, promptDlg, choiceDlg, pickFiles, panLabel, setWake, DEFAULT_SETTINGS, DEFAULT_KEYMAP, ACTION_LABELS } from './ui.js';
import { db } from './db.js';
import { refreshLists, createSong, loadSong, deleteSong, saveSong } from './songs.js';
import { expandFiles, trackNames, guessTitle, DEFAULT_PRESET } from './importer.js';
import { buildDemo } from './demo.js';
import { exportBackup, importBackup, downloadBlob } from './backup.js';
import { initPlayer, showSong, playerTick, togglePlay, nextPart, prevPart, markLine, playerTV, restart, showTab } from './player.js';
import { renderSetlists, stageTick, goSong, onEnded, onCountBeat, stageScroll, addSongs, closeStage } from './stage.js';
import { transposeKey } from './chords.js';
import { fmtTime } from './lyrics.js';

const btn = (label, onclick, cls, title) => h('button' + (cls ? '.' + cls : ''), { onclick, title: title || '' }, label);

// ---------------- navegação ----------------
export function go(view) {
  S.view = view;
  $$('.view').forEach(v => { v.hidden = v.id !== 'v-' + view; });
  $$('#tabs button').forEach(b => b.classList.toggle('on', b.dataset.view === view));
  if (view === 'library') renderLibrary();
  if (view === 'player') showSong();
  if (view === 'setlists') renderSetlists();
  if (view === 'settings') renderSettings();
  window.scrollTo(0, 0);
}

// ---------------- ajustes ----------------
let setT = 0;
export function saveSettingsSoon() {
  clearTimeout(setT);
  setT = setTimeout(() => db.setKV('settings', S.settings).catch(() => {}), 400);
}
async function loadSettings() {
  const s = await db.getKV('settings', null);
  const base = JSON.parse(JSON.stringify(DEFAULT_SETTINGS));
  S.settings = Object.assign(base, s || {});
  S.settings.keymap = Object.assign({}, DEFAULT_KEYMAP, S.settings.keymap || {});
  if (!S.settings.preset) S.settings.preset = JSON.parse(JSON.stringify(DEFAULT_PRESET));
  engine.userLatency = (S.settings.latencyMs || 0) / 1000;
}

// ---------------- biblioteca ----------------
let filter = '';
function renderLibrary() {
  const root = $('#v-library');
  root.innerHTML = '';
  const search = h('input.search', { type: 'search', placeholder: 'Buscar música…', value: filter, oninput: () => { filter = search.value; drawList(); } });
  const list = h('div.song-list');
  root.append(
    h('div.view-head', h('h2', 'Músicas')),
    h('div.import-grid',
      btn(h('span', h('b', '+ Pistas separadas'), h('small', 'vários arquivos ou um ZIP')), () => importFlow('multi'), 'imp'),
      btn(h('span', h('b', '+ Playback inteiro'), h('small', 'um áudio por música')), () => importFlow('single'), 'imp'),
      btn(h('span', h('b', '+ Pasta'), h('small', 'pasta com as pistas')), () => importFlow('dir'), 'imp'),
      btn(h('span', h('b', '♪ Música demo'), h('small', 'sintetizada, para testar')), createDemo, 'imp')),
    search, list);
  function drawList() {
    list.innerHTML = '';
    const f = filter.trim().toLowerCase();
    const songs = S.songs.filter(s => !f || (s.title + ' ' + (s.artist || '')).toLowerCase().includes(f));
    if (!S.songs.length) list.append(h('div.empty', h('p', 'Sua biblioteca está vazia.'), h('p.muted', 'Importe as pistas de uma música ou toque em “Música demo”.')));
    songs.forEach(s => list.append(h('div.card' + (S.song && S.song.id === s.id ? '.cur' : ''), { onclick: () => openSong(s.id) },
      h('div.card-main', h('b', s.title), h('span.muted',
        [s.artist, s.tracks.length + (s.tracks.length === 1 ? ' pista' : ' pistas'), s.key ? 'Tom ' + transposeKey(s.key, s.pitch || 0, s.accPref) : '', s.bpm ? s.bpm + ' BPM' : '',
          (s.chart ? 'cifra' : s.lyrics ? 'letra' : '')].filter(Boolean).join(' · '))),
      btn('⋮', (e) => { e.stopPropagation(); songMenu(s); }, 'icon'))));
  }
  drawList();
}
async function songMenu(s) {
  const v = await choiceDlg(s.title, null, [
    { label: 'Abrir', value: 'open', cls: 'primary' },
    { label: 'Adicionar a um repertório', value: 'set' },
    { label: 'Exportar (.zip)', value: 'exp' },
    { label: 'Excluir', value: 'del', cls: 'danger' }]);
  if (v === 'open') openSong(s.id);
  if (v === 'exp') exportSongs([s.id], s.title);
  if (v === 'set') {
    if (!S.setlists.length) { toast('Crie um repertório primeiro (aba Repertórios).'); return; }
    const id = await choiceDlg('Adicionar a…', null, S.setlists.map(x => ({ label: x.name, value: x.id })));
    const sl = S.setlists.find(x => x.id === id);
    if (sl) { sl.songIds.push(s.id); sl.updatedAt = Date.now(); await db.put('setlists', sl); toast('Adicionada a “' + sl.name + '”.'); }
  }
  if (v === 'del' && await confirmDlg('Excluir “' + s.title + '” e seus áudios deste aparelho?', 'Excluir', true)) { await deleteSong(s.id); renderLibrary(); }
}
export async function openSong(id) {
  S.setlistCtx = null;
  try { await loadSong(id); } catch (e) { busy(null); toast('Erro: ' + e.message); return; }
  go('player');
}

async function importFlow(mode) {
  const files = mode === 'dir' ? await pickFiles({ dir: true, multiple: true })
    : mode === 'single' ? await pickFiles({ accept: 'audio/*,.mp3,.wav,.m4a,.ogg,.flac', multiple: true })
      : await pickFiles({ accept: 'audio/*,.zip,.lrc,.txt,.cho,.chordpro', multiple: true });
  if (!files.length) return;
  busy('Lendo arquivos…');
  let ex;
  try { ex = await expandFiles(files, busy); } catch (e) { busy(null); toast('Erro ao ler: ' + e.message); return; }
  busy(null);
  if (!ex.audio.length) { toast('Nenhum áudio encontrado (WAV, MP3, M4A, OGG, FLAC).'); return; }
  if (mode === 'single' && ex.audio.length > 1) {
    const ok = await confirmDlg(`Criar ${ex.audio.length} músicas (uma por arquivo, cada uma com o playback inteiro)?`, 'Criar');
    if (!ok) return;
    busy('Gravando…');
    for (const a of ex.audio) await createSong({ title: guessTitle([a.name]), audio: [a], names: ['Playback'], applyPreset: false });
    busy(null);
    await refreshLists(); renderLibrary(); toast(ex.audio.length + ' músicas criadas.');
    return;
  }
  const names = mode === 'single' ? ['Playback'] : trackNames(ex.audio.map(a => a.name));
  const title = guessTitle(ex.audio.map(a => a.name), ex.zipName, ex.folderName);
  const lrc = ex.lrc[0] ? ex.lrc[0].text : (ex.texts.find(t => !/\[[A-G]|^\s*[A-G][#b]?m?\s*$/m.test(t.text)) || {}).text;
  const chart = ex.charts[0] ? ex.charts[0].text : (ex.texts.find(t => t.text !== lrc) || {}).text;
  const res = await importForm({ title, names, hasLrc: !!lrc, hasChart: !!chart });
  if (!res) return;
  busy('Gravando áudio no aparelho…');
  try {
    const song = await createSong({ title: res.title, artist: res.artist, key: res.key, bpm: res.bpm, beats: res.beats, audio: ex.audio, names: res.names,
      lrcText: lrc, chartText: chart, applyPreset: mode !== 'single' });
    await refreshLists();
    busy(null);
    await openSong(song.id);
  } catch (e) { busy(null); toast('Erro: ' + e.message, 5000); }
}

function importForm(o) {
  return modal('Nova música', (close) => {
    const title = h('input', { value: o.title }), artist = h('input', { placeholder: 'opcional' }), key = h('input', { placeholder: 'ex.: G, Am' });
    const bpm = h('input', { type: 'number', placeholder: 'ex.: 120', inputMode: 'numeric' }), beats = h('input', { type: 'number', value: 4 });
    const nameInps = o.names.map(n => h('input', { value: n }));
    return [
      h('div.grid2', h('label.field', h('span', 'Título'), title), h('label.field', h('span', 'Artista'), artist),
        h('label.field', h('span', 'Tom original'), key), h('label.field', h('span', 'BPM (para contagem e metrônomo)'), bpm),
        h('label.field', h('span', 'Tempos por compasso'), beats)),
      h('h4', 'Pistas (' + o.names.length + ')'),
      h('div.names', nameInps.map(i => h('div.name-row', i))),
      o.hasLrc ? h('p.hint', '✓ Letra (.lrc/.txt) encontrada — será importada.') : null,
      o.hasChart ? h('p.hint', '✓ Cifra encontrada — será importada.') : null,
      h('p.hint', 'O preset padrão de mix (Ajustes) é aplicado pelos nomes: ex. Click/Guia → L.'),
      h('div.row-end', btn('Cancelar', () => close(null)), btn('Importar', () => close({
        title: title.value.trim() || 'Nova música', artist: artist.value.trim(), key: key.value.trim(), bpm: +bpm.value || 0, beats: +beats.value || 4,
        names: nameInps.map(i => i.value.trim() || 'Pista')
      }), 'primary'))
    ];
  });
}

async function createDemo() {
  busy('Sintetizando a música demo…');
  await new Promise(r => setTimeout(r, 30));
  try {
    const d = buildDemo();
    const song = await createSong({ title: d.title, artist: d.artist, key: d.key, bpm: d.bpm, beats: d.beats, audio: d.tracks.map(t => ({ name: t.name + '.wav', blob: t.blob })), names: d.tracks.map(t => t.name),
      chartRows: d.chart.rows, chartRaw: d.chart.raw, sections: d.sections });
    await refreshLists();
    busy(null);
    await openSong(song.id);
    toast('Demo criada: Click e Guia no L (fone), banda no R (mesa).', 4500);
  } catch (e) { busy(null); toast('Erro: ' + e.message); console.error(e); }
}

export async function exportSongs(ids, name) {
  busy('Preparando…');
  try {
    const blob = await exportBackup(ids, busy);
    busy(null);
    const fname = (name || 'palco-backup').replace(/[\\/:*?"<>|]+/g, '_') + (ids ? '' : '-' + new Date().toISOString().slice(0, 10)) + '.zip';
    downloadBlob(blob, fname);
    toast('Arquivo gerado: ' + fname + ' (' + (blob.size / 1048576).toFixed(1) + ' MB)');
  } catch (e) { busy(null); toast('Erro no backup: ' + e.message, 5000); }
}

// ---------------- tela de ajustes ----------------
function renderSettings() {
  const root = $('#v-settings');
  root.innerHTML = '';
  const st = S.settings, pr = st.preset;
  const save = () => saveSettingsSoon();
  // preset padrão
  const rules = h('div.rules');
  const drawRules = () => {
    rules.innerHTML = '';
    pr.rules.forEach((r, i) => {
      const words = h('input', { value: r.words, onchange: () => { r.words = words.value; save(); } });
      const seg = h('div.seg', [['L', -1], ['C', 0], ['R', 1]].map(([l, v]) => h('button' + (r.pan === v ? '.on' : ''), { onclick: () => { r.pan = v; save(); drawRules(); } }, l)));
      const vol = h('input', { type: 'number', min: 0, max: 150, value: Math.round((r.gain != null ? r.gain : 1) * 100), onchange: () => { r.gain = (+vol.value || 0) / 100; save(); } });
      const mute = h('button.tg' + (r.mute ? '.on' : ''), { onclick: () => { r.mute = !r.mute; save(); drawRules(); } }, 'Mudo');
      rules.append(h('div.rule', h('label.field.grow', h('span', 'Nome da pista contém (separe por vírgula)'), words),
        h('div.rule-ctl', seg, h('label.inline', 'Vol % ', vol), mute, btn('✕', () => { pr.rules.splice(i, 1); save(); drawRules(); }, 'sm'))));
    });
  };
  drawRules();
  const restSeg = h('div.seg', [['keep', 'Não mexer'], ['L', 'L'], ['C', 'C'], ['R', 'R']].map(([k, l]) =>
    h('button' + (pr.rest === k ? '.on' : ''), { onclick: () => { pr.rest = k; save(); renderSettings(); } }, l)));
  const chk = (label, get, set) => { const c = h('input', { type: 'checkbox', checked: !!get(), onchange: () => { set(c.checked); save(); } }); return h('label.check', c, label); };
  // latência
  const latVal = h('b', (st.latencyMs || 0) + ' ms');
  const lat = h('input', { type: 'range', min: -300, max: 500, step: 10, value: st.latencyMs || 0 });
  lat.addEventListener('input', () => { st.latencyMs = +lat.value; engine.userLatency = st.latencyMs / 1000; latVal.textContent = st.latencyMs + ' ms'; save(); });
  // teclas
  const keys = h('div.keys');
  const drawKeys = () => {
    keys.innerHTML = '';
    for (const act in ACTION_LABELS) {
      const ks = st.keymap[act] || [];
      keys.append(h('div.list-row', h('span.grow', ACTION_LABELS[act]), h('span.kbd', ks.length ? ks.map(k => k === ' ' ? 'Espaço' : k).join(' / ') : '—'),
        btn('Definir', () => learnKey(act, drawKeys), 'sm'), btn('Limpar', () => { st.keymap[act] = []; save(); drawKeys(); }, 'sm')));
    }
  };
  drawKeys();
  const storageInfo = h('span.muted', 'calculando…');
  if (navigator.storage && navigator.storage.estimate) navigator.storage.estimate().then(e => {
    storageInfo.textContent = `Usado ${(e.usage / 1048576).toFixed(0)} MB de ~${(e.quota / 1048576 / 1024).toFixed(1)} GB disponíveis`;
    if (navigator.storage.persisted) navigator.storage.persisted().then(p => { storageInfo.textContent += p ? ' · armazenamento persistente ✓' : ' · não persistente'; });
  });
  root.append(
    h('div.view-head', h('h2', 'Ajustes')),
    h('section.box', h('h3', 'Preset padrão de mix (ao importar)'),
      h('p.hint', 'Pistas cujo nome contém as palavras vão para a saída escolhida. Ex.: Click e Guia no L (fone/in-ear), o resto no R (mesa de som).'),
      chk('Aplicar automaticamente ao importar pistas', () => pr.apply, v => pr.apply = v),
      rules, btn('+ Regra', () => { pr.rules.push({ words: '', pan: 0, gain: 1, mute: false }); save(); drawRules(); }),
      h('div.field', h('span', 'Restante das pistas vai para'), restSeg),
      chk('Só mexer no restante se alguma regra bater (ex.: música com click)', () => pr.restOnlyIfMatched, v => pr.restOnlyIfMatched = v),
      btn('Restaurar preset original', async () => { if (await confirmDlg('Voltar o preset padrão para o original?')) { st.preset = JSON.parse(JSON.stringify(DEFAULT_PRESET)); save(); renderSettings(); } }, 'sm')),
    h('section.box', h('h3', 'Áudio'),
      h('div.field', h('span', 'Compensação de atraso da letra/cifra (fone Bluetooth costuma precisar de 150–300 ms)'), h('div.row-wrap', lat, latVal)),
      chk('Contagem (count-in) ligada', () => st.countIn, v => st.countIn = v),
      chk('Pré-carregar a próxima música do repertório (mais memória, troca instantânea)', () => st.prefetch, v => st.prefetch = v),
      chk('Importar/abrir pistas em mono (economiza memória em aparelhos fracos)', () => st.forceMono, v => st.forceMono = v),
      chk('Manter tela ligada enquanto toca', () => st.keepAwake, v => st.keepAwake = v),
      h('p.hint', `Motor: ${engine.mode || 'inicia ao tocar'}${engine.ctx ? ' · ' + engine.ctx.sampleRate + ' Hz · latência de saída ~' + Math.round(engine.latency() * 1000) + ' ms' : ''}`)),
    h('section.box', h('h3', 'Pedal Bluetooth / teclado'),
      h('p.hint', 'Pedais de virar página costumam enviar PageUp/PageDown ou setas. Toque em “Definir” e aperte o pedal.'),
      keys, btn('Restaurar teclas padrão', () => { st.keymap = JSON.parse(JSON.stringify(DEFAULT_KEYMAP)); save(); drawKeys(); }, 'sm')),
    h('section.box', h('h3', 'Backup e armazenamento'),
      h('p', storageInfo),
      h('div.row-wrap',
        btn('Exportar backup completo (.zip)', () => exportSongs(null, 'palco-backup'), 'primary'),
        btn('Importar backup (.zip)', importBackupFlow),
        btn('Apagar tudo', wipeAll, 'danger')),
      h('p.hint', 'O backup leva os áudios originais, letras, cifras, mixes, partes e repertórios. Guarde no Drive/PC.')),
    h('section.box', h('h3', 'Instalar'),
      S.installEvt ? btn('Instalar o app neste aparelho', async () => { S.installEvt.prompt(); S.installEvt = null; renderSettings(); }, 'primary')
        : h('p.hint', 'No Android: Chrome → menu ⋮ → “Instalar app” (ou “Adicionar à tela inicial”). Depois de instalado, funciona sem internet.')),
    h('section.box', h('h3', 'Próxima versão'),
      h('p.hint', 'Separar um MP3 em pistas por IA (Demucs) ainda não está incluído — ficou para uma próxima versão, carregando o modelo só quando pedido.')),
    h('p.muted.center', `${APP_NAME} v${APP_VERSION} · SoundTouchJS (LGPL-2.1) · fflate (MIT)`)
  );
}

function learnKey(act, done) {
  modal('Definir tecla', (close) => {
    const handler = (e) => {
      e.preventDefault(); e.stopPropagation();
      if (e.key === 'Escape') { document.removeEventListener('keydown', handler, true); close(); return; }
      S.settings.keymap[act] = [e.key];
      for (const a in S.settings.keymap) if (a !== act) S.settings.keymap[a] = (S.settings.keymap[a] || []).filter(k => k !== e.key);
      saveSettingsSoon();
      document.removeEventListener('keydown', handler, true);
      close(); done();
      toast('Tecla “' + (e.key === ' ' ? 'Espaço' : e.key) + '” → ' + ACTION_LABELS[act]);
    };
    document.addEventListener('keydown', handler, true);
    return [h('p', 'Aperte agora o pedal ou a tecla para: ', h('b', ACTION_LABELS[act])), h('p.hint', '(Esc cancela)')];
  }, { noFocus: true });
}

async function importBackupFlow() {
  const f = await pickFiles({ accept: '.zip,application/zip' });
  if (!f[0]) return;
  busy('Importando backup…');
  try {
    const r = await importBackup(f[0], busy);
    await loadSettings(); await refreshLists();
    busy(null);
    toast(`Backup importado: ${r.songs} músicas, ${r.setlists} repertórios, ${r.files} áudios.`, 4500);
    renderSettings();
  } catch (e) { busy(null); toast('Erro: ' + e.message, 5000); }
}
async function wipeAll() {
  if (!await confirmDlg('Apagar TODAS as músicas, áudios, repertórios e ajustes deste aparelho? Não dá para desfazer. Faça um backup antes.', 'Apagar tudo', true)) return;
  engine.unload(); S.song = null; S.setlistCtx = null;
  for (const st of ['songs', 'files', 'setlists', 'kv']) await db.clear(st);
  await loadSettings(); await refreshLists();
  toast('Tudo apagado.');
  renderSettings();
}

// ---------------- teclado / pedal ----------------
function actionFor(key) {
  const km = S.settings.keymap;
  for (const a in km) if ((km[a] || []).includes(key)) return a;
  return null;
}
async function doAction(a) {
  switch (a) {
    case 'toggle': return togglePlay();
    case 'nextSong': if (S.setlistCtx) return goSong(1); return;
    case 'prevSong': if (S.setlistCtx) return goSong(-1); return;
    case 'nextPart': return nextPart();
    case 'prevPart': return prevPart();
    case 'restart': return restart();
    case 'scrollDown': if (S.stage) stageScroll(160); else if (playerTV) playerTV.scrollBy(120); return;
    case 'scrollUp': if (S.stage) stageScroll(-160); else if (playerTV) playerTV.scrollBy(-120); return;
    case 'mark': return markLine();
  }
}
document.addEventListener('keydown', (e) => {
  if (!$('#modal').hidden) return;
  const tag = (e.target && e.target.tagName) || '';
  if (/INPUT|TEXTAREA|SELECT/.test(tag) && e.target.type !== 'range' && e.target.type !== 'checkbox') return;
  if (e.ctrlKey || e.altKey || e.metaKey) return;
  let a = actionFor(e.key);
  if (S.sync && (e.key === 'Enter' || e.key === 'ArrowDown') && a !== 'toggle') a = 'mark';
  if (!a) { if (e.key === 'Escape' && S.stage) closeStage(); return; }
  e.preventDefault();
  if (e.repeat) return;
  doAction(a);
});

// ---------------- laço de atualização ----------------
function loop() {
  if (!document.hidden) {
    if (S.view === 'player' && !S.stage) playerTick();
    stageTick();
  }
  requestAnimationFrame(loop);
}

// ---------------- início ----------------
async function boot() {
  document.title = APP_NAME;
  $('#appname').textContent = APP_NAME;
  $$('#tabs button').forEach(b => b.addEventListener('click', () => go(b.dataset.view)));
  $('#btn-top-stage').addEventListener('click', () => import('./stage.js').then(m => m.openStage()));
  window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); S.installEvt = e; });
  document.addEventListener('visibilitychange', () => { if (!document.hidden && (S.stage || (engine.playing && S.settings.keepAwake))) setWake(true); });
  // botões não guardam foco (Espaço/Enter do pedal não "clicam" de novo)
  document.addEventListener('click', (e) => { const b = e.target.closest && e.target.closest('button'); if (b && $('#modal').hidden) b.blur(); });
  engine.on('ended', onEnded);
  engine.on('countbeat', onCountBeat);
  // desbloqueio do áudio no primeiro toque (Android/Chrome exigem gesto)
  const unlock = () => { engine.resume().catch(() => {}); };
  document.addEventListener('pointerdown', unlock, { once: true });
  if ('mediaSession' in navigator) {
    try {
      navigator.mediaSession.setActionHandler('play', () => { if (!engine.playing) togglePlay(); });
      navigator.mediaSession.setActionHandler('pause', () => { if (engine.playing) togglePlay(); });
      navigator.mediaSession.setActionHandler('nexttrack', () => { if (S.setlistCtx) goSong(1); });
      navigator.mediaSession.setActionHandler('previoustrack', () => { if (S.setlistCtx) goSong(-1); });
    } catch (e) {}
  }
  try {
    await loadSettings();
    await refreshLists();
  } catch (e) { toast('Erro ao abrir o banco de dados local: ' + e.message, 6000); }
  initPlayer();
  go('library');
  requestAnimationFrame(loop);
  if ('serviceWorker' in navigator && location.protocol !== 'file:') {
    navigator.serviceWorker.register('sw.js').catch(err => console.warn('SW', err));
  }
  window.__palco = { S, engine, go, openSong, createDemo };
}
boot();
