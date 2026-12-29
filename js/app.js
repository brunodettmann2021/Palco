// Palco do Bruno — inicialização, navegação, biblioteca, importação, ajustes e atalhos.
import { APP_NAME, APP_VERSION } from './config.js';
import { S, engine, h, $, $$, toast, busy, modal, confirmDlg, promptDlg, choiceDlg, pickFiles, panLabel, setWake, DEFAULT_SETTINGS, DEFAULT_KEYMAP, ACTION_LABELS } from './ui.js';
import { db } from './db.js';
import { refreshLists, createSong, loadSong, deleteSong, saveSong, storeFile, newTrack, prepareSongs, preparedFiles } from './songs.js';
import { expandFiles, trackNames, guessTitle, DEFAULT_PRESET } from './importer.js';
import { buildDemo } from './demo.js';
import { exportBackup, importBackup, downloadBlob } from './backup.js';
import { initPlayer, showSong, playerTick, togglePlay, nextPart, prevPart, markLine, playerTV, restart, showTab } from './player.js';
import { renderSetlists, stageTick, goSong, onEnded, onCountBeat, stageScroll, addSongs, closeStage } from './stage.js';
import { transposeKey } from './chords.js';
import { fmtTime } from './lyrics.js';
import * as cloud from './github.js';
import * as localfs from './localfs.js';
import * as folders from './folders.js';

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
      btn(h('span', h('b', '♪ Música demo'), h('small', 'sintetizada, para testar')), createDemo, 'imp'),
      btn(h('span', h('b', '✦ Separar por IA'), h('small', 'MP3 → click, bateria+baixo, voz, violão, resto')), aiImportFlow, 'imp'),
      btn(h('span', h('b', '☁ GitHub'), h('small', 'baixar / enviar músicas')), cloudDialog, 'imp'),
      btn(h('span', h('b', '⚡ Preparar todas'), h('small', 'deixa todas abrindo na hora')), async () => { await prepareSongs(S.songs.map(x => x.id), 'Preparando'); renderLibrary(); }, 'imp')),
    localfs.available ? folderBar() : '', cloudBanner, search, list);
  refreshCloudBanner();
  let ready = new Set();
  preparedFiles().then(r => { ready = r; drawList(); }).catch(() => {});
  function drawList() {
    list.innerHTML = '';
    const f = filter.trim().toLowerCase();
    const songs = S.songs.filter(s => !f || (s.title + ' ' + (s.artist || '')).toLowerCase().includes(f));
    if (!S.songs.length) list.append(h('div.empty', h('p', 'Sua biblioteca está vazia.'), h('p.muted', 'Importe as pistas de uma música ou toque em “Música demo”.')));
    songs.forEach(s => list.append(h('div.card' + (S.song && S.song.id === s.id ? '.cur' : ''), { onclick: () => openSong(s.id) },
      h('div.card-main', h('b', s.title), h('span.muted',
        [s.artist, s.tracks.length + (s.tracks.length === 1 ? ' pista' : ' pistas'), s.key ? 'Tom ' + transposeKey(s.key, s.pitch || 0, s.accPref) : '', s.bpm ? s.bpm + ' BPM' : '',
          (s.chart ? 'cifra' : s.lyrics ? 'letra' : ''), (s.tracks.length && s.tracks.every(t => ready.has(t.fileId)) ? '⚡ pronta' : '')].filter(Boolean).join(' · '))),
      btn('⋮', (e) => { e.stopPropagation(); songMenu(s); }, 'icon'))));
  }
  drawList();
}
// ---------------- pasta de músicas (app Android / Windows / Chrome do PC) ----------------
const folderBox = h('div.folder-bar');
function folderBar() { drawFolderBar(); return folderBox; }
let folderGen = 0;
async function drawFolderBar() {
  const gen = ++folderGen;
  const hasRoot = await localfs.hasRoot();
  const ok = hasRoot && await localfs.hasAccess();
  const rootName = hasRoot ? await localfs.root() : '';
  if (gen !== folderGen) return;
  folderBox.innerHTML = '';
  if (!ok) {
    const msg = localfs.kind === 'android' ? 'Para ler as músicas das pastas do celular, permita o acesso aos arquivos (Acesso a todos os arquivos → Palco → ligar).'
      : !hasRoot ? 'Escolha a pasta onde ficam as músicas (uma pasta por música, com o arquivo L e o arquivo R).'
        : 'Toque para liberar de novo o acesso à pasta “' + rootName + '”.';
    folderBox.append(h('p', '📁 ' + msg), btn(localfs.kind === 'android' ? 'Permitir acesso aos arquivos' : hasRoot ? 'Liberar acesso' : 'Escolher pasta', async () => {
      try { const r = await localfs.requestAccess(); if (r) scanFolders(); } catch (e) { if (e.name !== 'AbortError') toast('Erro: ' + e.message); }
    }, 'primary'));
    return;
  }
  folderBox.append(h('div.folder-path', h('b', '📁 Pasta de músicas'), h('span.muted', rootName)),
    h('div.row-wrap',
      btn('↻ Atualizar', () => scanFolders(true), 'primary sm'),
      localfs.kind === 'android' ? btn('Mudar pasta', changeAndroidRoot, 'sm') : btn('Trocar pasta', async () => { try { if (await localfs.pickRoot()) scanFolders(true); } catch (e) {} }, 'sm'),
      btn('Como organizar', folderHelp, 'sm')));
}
async function changeAndroidRoot() {
  const cur = await localfs.root();
  const v = await promptDlg('Pasta de músicas', 'Caminho da pasta no celular (cada música numa subpasta)', cur);
  if (v == null) return;
  await localfs.setRoot(v.trim());
  scanFolders(true);
}
function folderHelp() {
  modal('Como organizar as pastas', (box) => box.append(
    h('p', 'Dentro da pasta de músicas, crie uma pasta para cada música:'),
    h('pre.code', 'Palco/\n  Janaina/\n    Janaina L.mp3   → lado esquerdo (fone / click)\n    Janaina R.mp3   → lado direito (mesa / playback)\n    Janaina.pdf     → cifra do Cifra Club\n  Evidencias/\n    ...'),
    h('p.hint', 'O arquivo do lado esquerdo precisa terminar com L e o do direito com R (ex.: “Janaina L.mp3”, “janaina_R.wav”, ou só “L.mp3” e “R.mp3”). Aceita MP3, WAV, M4A, OGG e FLAC.'),
    h('p.hint', 'O app cria um “palco.json” em cada pasta com a sincronização da letra, partes, tom e volumes. Copie a pasta inteira para levar a música, já sincronizada, do PC para o celular (e vice-versa). Os repertórios ficam em “_repertorios.json”.'),
    h('p.hint', 'Colocou ou trocou arquivos? Toque em “↻ Atualizar”.')));
}
async function scanFolders(manual) {
  try {
    const r = await folders.scan(manual ? busy : () => {});
    busy(null);
    if (manual || r.added || r.removed) toast(`${r.total} música${r.total === 1 ? '' : 's'} na pasta` + (r.added ? ` · ${r.added} nova${r.added === 1 ? '' : 's'}` : '') + (r.removed ? ` · ${r.removed} removida${r.removed === 1 ? '' : 's'}` : '') + (r.problems && r.problems.length ? ` · não consegui ler: ${r.problems.join(', ')}` : ''), 5000);
  } catch (e) { busy(null); if (manual) toast(e.message, 5000); }
  if (S.view === 'library') renderLibrary();
  else if (S.view === 'setlists') renderSetlists();
}

async function songMenu(s) {
  if (s.local) {
    const v = await choiceDlg(s.title, 'Pasta: ' + s.local.dir, [
      { label: 'Abrir', value: 'open', cls: 'primary' },
      { label: 'Adicionar a um repertório', value: 'set' },
      { label: 'Exportar (.zip)', value: 'exp' }]);
    if (v === 'open') openSong(s.id);
    if (v === 'exp') exportSongs([s.id], s.title);
    if (v === 'set') {
      if (!S.setlists.length) { toast('Crie um repertório primeiro (aba Repertórios).'); return; }
      const id = await choiceDlg('Adicionar a…', null, S.setlists.map(x => ({ label: x.name, value: x.id })));
      const sl = S.setlists.find(x => x.id === id);
      if (sl) { sl.songIds.push(s.id); sl.updatedAt = Date.now(); await db.put('setlists', sl); cloud.autoPush('__repertorios__'); toast('Adicionada a “' + sl.name + '”.'); }
    }
    return;
  }
  const v = await choiceDlg(s.title, null, [
    { label: 'Abrir', value: 'open', cls: 'primary' },
    { label: 'Adicionar a um repertório', value: 'set' },
    { label: 'Exportar (.zip)', value: 'exp' },
    { label: '✦ Separar pistas por IA', value: 'ai' },
    { label: '☁ Enviar para o GitHub', value: 'gh' },
    { label: 'Excluir', value: 'del', cls: 'danger' }]);
  if (v === 'open') openSong(s.id);
  if (v === 'exp') exportSongs([s.id], s.title);
  if (v === 'gh') cloudPush([s.id]);
  if (v === 'ai') aiSplitSong(s);
  if (v === 'set') {
    if (!S.setlists.length) { toast('Crie um repertório primeiro (aba Repertórios).'); return; }
    const id = await choiceDlg('Adicionar a…', null, S.setlists.map(x => ({ label: x.name, value: x.id })));
    const sl = S.setlists.find(x => x.id === id);
    if (sl) { sl.songIds.push(s.id); sl.updatedAt = Date.now(); await db.put('setlists', sl); cloud.autoPush('__repertorios__'); toast('Adicionada a “' + sl.name + '”.'); }
  }
  if (v === 'del' && await confirmDlg('Excluir “' + s.title + '” e seus áudios deste aparelho?', 'Excluir', true)) {
    await deleteSong(s.id); renderLibrary();
    if (await cloud.isReady() && !cloudState) { try { cloudState = await cloud.remoteStatus(); } catch (e) {} }
    if (await cloud.isReady() && cloudState && cloudState.list.some(x => x.id === s.id) && await confirmDlg('Apagar “' + s.title + '” do GitHub também? (some dos outros aparelhos)', 'Apagar do GitHub', true)) {
      busy('Apagando do GitHub…');
      try { await cloud.pushSongs([], busy, [s.id]); busy(null); toast('Apagada do GitHub.'); cloudState = null; refreshCloudBanner(true); } catch (e) { busy(null); toast('Erro: ' + e.message, 5000); }
    }
  }
}
export async function openSong(id) {
  S.setlistCtx = null;
  try { await loadSong(id); } catch (e) { busy(null); toast('Erro: ' + e.message); return; }
  go('player');
}

async function importFlow(mode) {
  const files = mode === 'dir' ? await pickFiles({ dir: true, multiple: true })
    : mode === 'single' ? await pickFiles({ accept: 'audio/*,.mp3,.wav,.m4a,.ogg,.flac', multiple: true })
      : await pickFiles({ accept: 'audio/*,.zip,.lrc,.txt,.cho,.chordpro,.pdf', multiple: true });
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
  let chart = ex.charts[0] ? ex.charts[0].text : (ex.texts.find(t => t.text !== lrc) || {}).text;
  let pdfMeta = null;
  if (!chart && ex.pdfs.length) {
    busy('Lendo o PDF da cifra…');
    try { const { cifraFromPdf } = await import('./pdfcifra.js'); const r = await cifraFromPdf(ex.pdfs[0], busy); chart = r.text; pdfMeta = r.meta; } catch (e) { toast('Não consegui ler o PDF: ' + e.message, 4000); }
    busy(null);
  }
  const res = await importForm({ title: (pdfMeta && pdfMeta.title && (ex.zipName || ex.folderName ? false : true)) ? pdfMeta.title : title, artist: pdfMeta ? pdfMeta.artist : '', key: pdfMeta ? pdfMeta.key : '', names, hasLrc: !!lrc, hasChart: !!chart });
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
    const title = h('input', { value: o.title }), artist = h('input', { placeholder: 'opcional', value: o.artist || '' }), key = h('input', { placeholder: 'ex.: G, Am', value: o.key || '' });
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



// ---------------- separação por IA ----------------
function aiInfo() {
  return [h('p', 'A IA separa a música em: ', h('b', 'Click'), ' (gerado pelo BPM), ', h('b', 'Bateria e Baixo'), ', ', h('b', 'Voz'), ', ', h('b', 'Violão/Guitarra'), ' e ', h('b', 'Outros'), ' (teclado, cordas, sanfona, efeitos).'),
    h('p.hint', 'Roda tudo neste aparelho, sem enviar a música para ninguém. Na primeira vez baixa o modelo (124 MB) e guarda. Leva alguns minutos por música: bem mais rápido no PC (Chrome) do que no celular. Depois é só enviar pro GitHub e tocar no celular.'),
    ...(/Android|iPhone|iPad|Mobile/i.test(navigator.userAgent) ? [h('p.warn', '⚠ No celular a IA precisa de muita memória (mais de 1,5 GB) e o navegador pode fechar a página no meio. O recomendado é separar no PC e baixar aqui pelo GitHub. Feche outros apps se for tentar.')] : [])];
}
async function aiImportFlow() {
  const f = await pickFiles({ accept: 'audio/*,.mp3,.wav,.m4a,.ogg,.flac' });
  if (!f[0]) return;
  const res = await modal('Separar por IA', (close) => {
    const title = h('input', { value: guessTitle([f[0].name]) }), artist = h('input', { placeholder: 'opcional' });
    const bpm = h('input', { type: 'number', placeholder: 'automático', inputMode: 'numeric' });
    return [...aiInfo(),
      h('div.grid2', h('label.field', h('span', 'Título'), title), h('label.field', h('span', 'Artista'), artist),
        h('label.field', h('span', 'BPM do click (deixe vazio para detectar)'), bpm)),
      h('div.row-end', btn('Cancelar', () => close(null)), btn('Separar', () => close({ title: title.value.trim() || 'Nova música', artist: artist.value.trim(), bpm: +bpm.value || 0 }), 'primary'))];
  });
  if (!res) return;
  let out;
  try { out = await (await import('./separar.js')).separateBlob(f[0], { bpm: res.bpm }); }
  catch (e) { toast('Erro: ' + e.message, 6000); return; }
  if (!out) return;
  busy('Gravando as pistas…');
  try {
    const song = await createSong({ title: res.title, artist: res.artist, bpm: out.bpm ? Math.round(out.bpm) : 0, beats: 4,
      audio: out.files.map(x => ({ name: x.name, blob: x.blob })), names: out.files.map(x => x.track), applyPreset: true });
    await refreshLists(); busy(null);
    await openSong(song.id);
    toast(`Pronto! ${out.files.length} pistas${out.bpm ? ' · click em ' + out.bpm + ' BPM' : ''}. Confira o click e ajuste no mixer.`, 5000);
  } catch (e) { busy(null); toast('Erro: ' + e.message, 5000); }
}
async function aiSplitSong(s) {
  const src = (s.tracks || []).find(t => !t.mute) || (s.tracks || [])[0];
  if (!src) { toast('Esta música não tem áudio.'); return; }
  const fileRec = await db.get('files', src.fileId);
  if (!fileRec) { toast('Áudio não encontrado neste aparelho.'); return; }
  const ok = await modal('Separar “' + s.title + '” por IA', (close) => [...aiInfo(),
    h('p.hint', 'Vai separar a pista “' + src.name + '”. As pistas atuais ficam na música, mas no mudo.'),
    h('div.row-end', btn('Cancelar', () => close(false)), btn('Separar', () => close(true), 'primary'))]);
  if (!ok) return;
  let out;
  try { out = await (await import('./separar.js')).separateBlob(fileRec.blob, { bpm: s.bpm || 0, beats: s.beats || 4 }); }
  catch (e) { toast('Erro: ' + e.message, 6000); return; }
  if (!out) return;
  busy('Gravando as pistas…');
  try {
    const song = await db.get('songs', s.id);
    song.tracks.forEach(t => { t.mute = true; t.solo = false; });
    const added = [];
    for (const x of out.files) { const fid = await storeFile(x.name, x.blob); const t = newTrack(x.track, fid); song.tracks.push(t); added.push(t); }
    if (S.settings.preset && S.settings.preset.apply) { const { applyPreset } = await import('./importer.js'); applyPreset(added, S.settings.preset); }
    if (!song.bpm && out.bpm) song.bpm = Math.round(out.bpm);
    await saveSong(song); await refreshLists(); busy(null);
    await openSong(song.id);
    toast(`Pronto! ${out.files.length} pistas novas${out.bpm ? ' · click em ' + out.bpm + ' BPM' : ''}.`, 5000);
  } catch (e) { busy(null); toast('Erro: ' + e.message, 5000); }
}

// ---------------- GitHub (nuvem) ----------------
let cloudState = null, cloudChecking = null;
const cloudBanner = h('div.cloud-banner', { hidden: true });
async function refreshCloudBanner(force) {
  if (!cloud.canRead()) { cloudBanner.hidden = true; return; }
  try {
    if (force || !cloudState) { cloudChecking = cloudChecking || cloud.remoteStatus(); cloudState = await cloudChecking; cloudChecking = null; }
  } catch (e) { cloudChecking = null; return; }
  if (!cloudState) { cloudBanner.hidden = true; return; }
  // recalcula com a biblioteca atual
  const local = new Map(S.songs.map(x => [x.id, x]));
  const news = cloudState.list.filter(x => !local.has(x.id));
  const upd = cloudState.list.filter(x => local.has(x.id) && (x.updatedAt || 0) > (local.get(x.id).updatedAt || 0) + 1000);
  cloudBanner.innerHTML = '';
  if (!news.length && !upd.length) { cloudBanner.hidden = true; return; }
  // aparelho vazio (o navegador apagou os dados?): restaura sozinho do GitHub
  if (!S.songs.length && news.length && !S.autoRestored && !localfs.isNativeApp) {
    S.autoRestored = true;
    toast('Biblioteca vazia neste aparelho: restaurando suas músicas do GitHub…', 5000);
    cloudPull(news.map(x => x.id));
    return;
  }
  cloudBanner.hidden = false;
  cloudBanner.append(h('span', '☁ No GitHub: ' + [news.length ? news.length + (news.length === 1 ? ' música nova' : ' músicas novas') : '', upd.length ? upd.length + ' atualizada' + (upd.length === 1 ? '' : 's') : ''].filter(Boolean).join(' e ')),
    btn('Baixar', () => cloudPull(news.concat(upd).map(x => x.id)), 'primary sm'));
}
async function cloudPull(ids) {
  if (!ids.length) { toast('Nada para baixar.'); return; }
  busy('Baixando do GitHub…');
  try {
    const n = await cloud.pullSongs(ids, cloudState && cloudState.head, busy);
    await cloud.pullSetlists(cloudState && cloudState.head).catch(() => 0);
    await refreshLists(); busy(null);
    toast(n + (n === 1 ? ' música baixada.' : ' músicas baixadas.'));
    if (S.view === 'library') renderLibrary();
  } catch (e) { busy(null); toast('Erro: ' + e.message, 6000); }
}
async function cloudPush(ids) {
  if (!await cloud.isReady()) { toast('Primeiro configure o GitHub em Ajustes (usuário e token).', 4000); go('settings'); return; }
  busy('Enviando para o GitHub…');
  try {
    const r = await cloud.pushSongs(ids, busy);
    busy(null);
    toast(r.sent ? `Salvo no GitHub (${r.sent} arquivo${r.sent === 1 ? '' : 's'} enviado${r.sent === 1 ? '' : 's'}).` : 'Já estava tudo no GitHub.');
    cloudState = null; refreshCloudBanner(true);
  } catch (e) { busy(null); toast('Erro: ' + e.message, 6000); }
}
async function cloudDialog() {
  if (!cloud.canRead()) { toast('Configure o GitHub em Ajustes primeiro.'); go('settings'); return; }
  busy('Consultando o GitHub…');
  try { cloudState = await cloud.remoteStatus(); } catch (e) { busy(null); toast('Erro: ' + e.message, 6000); return; }
  busy(null);
  const st = cloudState || { list: [] };
  const local = new Map(S.songs.map(x => [x.id, x]));
  const remoteIds = new Set(st.list.map(x => x.id));
  const news = st.list.filter(x => !local.has(x.id));
  const upd = st.list.filter(x => local.has(x.id) && (x.updatedAt || 0) > (local.get(x.id).updatedAt || 0) + 1000);
  const notUp = S.songs.filter(x => !remoteIds.has(x.id) || (st.list.find(r => r.id === x.id).updatedAt || 0) < (x.updatedAt || 0) - 1000);
  const c = cloud.getCfg();
  const v = await choiceDlg('GitHub · ' + c.owner + '/' + c.repo,
    `${st.list.length} música(s) no GitHub · ${S.songs.length} neste aparelho.`,
    [
      { label: `Baixar novas e atualizadas (${news.length + upd.length})`, value: 'pull', cls: 'primary' },
      { label: `Enviar as que mudaram aqui (${notUp.length})`, value: 'push' },
      { label: 'Escolher músicas do GitHub para baixar…', value: 'pick' },
      { label: 'Ajustes do GitHub', value: 'cfg' }
    ]);
  if (v === 'pull') cloudPull(news.concat(upd).map(x => x.id));
  if (v === 'push') { if (notUp.length) cloudPush(notUp.map(x => x.id)); else toast('Já está tudo no GitHub.'); }
  if (v === 'cfg') go('settings');
  if (v === 'pick') {
    if (!st.list.length) { toast('Ainda não há músicas no GitHub.'); return; }
    const sel = await modal('Baixar do GitHub', (close) => {
      const boxes = st.list.map(x => { const cb = h('input', { type: 'checkbox', checked: !local.has(x.id) }); return { x, cb }; });
      return [h('div.cloud-list', boxes.map(({ x, cb }) => h('label.check', cb, h('span', h('b', x.title), h('span.muted', ' ' + [x.artist, ((x.size || 0) / 1048576).toFixed(0) + ' MB', local.has(x.id) ? 'já no aparelho' : ''].filter(Boolean).join(' · ')))))),
        h('div.row-end', btn('Cancelar', () => close(null)), btn('Baixar', () => close(boxes.filter(b => b.cb.checked).map(b => b.x.id)), 'primary'))];
    }, { noFocus: true });
    if (sel && sel.length) cloudPull(sel);
  }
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
    if (navigator.storage.persisted) navigator.storage.persisted().then(p => { storageInfo.textContent += p ? ' · armazenamento persistente ✓' : ' · NÃO persistente: o navegador pode apagar as músicas quando faltar espaço. Instale o app (abaixo) e libere espaço no celular.'; });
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
    localfs.available ? h('section.box', h('h3', 'Pasta de músicas'),
      h('p.hint', 'Cada música é uma pasta com o arquivo L (lado esquerdo: fone/click) e o arquivo R (lado direito: mesa/playback), mais o PDF da cifra. O áudio é lido direto da pasta, sem baixar nada.'),
      h('div.row-wrap', btn('Abrir Músicas', () => go('library'), 'sm'), btn('Como organizar', folderHelp, 'sm'))) : '',
    h('section.box', h('h3', 'REAPER'),
      h('p.hint', 'O Palco segue o projeto do REAPER: cada região é uma música, com a letra/cifra sincronizada no Modo Palco.'),
      btn('🎛 Modo REAPER', () => import('./reaper.js').then(m => m.dialog()), 'primary')),
    ghSection(),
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
    h('section.box', h('h3', 'Separação por IA'),
      h('p.hint', 'Em Músicas → “✦ Separar por IA” (ou ⋮ numa música → “Separar pistas por IA”). Modelo HTDemucs 6 fontes (Meta, licença MIT), rodando neste aparelho.')),
    h('p.muted.center', `${APP_NAME} v${APP_VERSION} · SoundTouchJS (LGPL-2.1) · fflate (MIT) · PDF.js (Apache-2.0) · LAME (LGPL) · HTDemucs (MIT)`)
  );
}


function ghSection() {
  const c = cloud.getCfg();
  const setC = (k, v) => { S.settings.github = Object.assign({}, cloud.getCfg(), { [k]: v }); saveSettingsSoon(); };
  const owner = h('input', { value: c.owner, placeholder: 'seu usuário do GitHub', autocapitalize: 'off', onchange: () => setC('owner', owner.value.trim()) });
  const repo = h('input', { value: c.repo, autocapitalize: 'off', onchange: () => setC('repo', repo.value.trim()) });
  const tok = h('input', { type: 'password', placeholder: 'cole aqui o token (ghp_… ou github_pat_…)', autocomplete: 'off', autocapitalize: 'off' });
  const tokState = h('span.muted', '');
  cloud.getToken().then(t => { tokState.textContent = t ? 'Token salvo neste aparelho ✓' : 'Sem token: dá para baixar, mas não para enviar.'; });
  tok.addEventListener('change', async () => { await cloud.setToken(tok.value); tok.value = ''; tokState.textContent = 'Token salvo neste aparelho ✓'; });
  const auto = h('input', { type: 'checkbox', checked: !!c.auto, onchange: () => setC('auto', auto.checked) });
  return h('section.box', h('h3', '☁ GitHub (suas músicas em qualquer aparelho)'),
    h('p.hint', 'As músicas (áudios, letra, cifra, mix e partes) ficam num repositório público do seu GitHub. Em outro celular é só abrir o app e tocar em “Baixar”.'),
    h('div.grid2', h('label.field', h('span', 'Usuário do GitHub'), owner), h('label.field', h('span', 'Repositório das músicas'), repo)),
    h('label.field', h('span', 'Token (só para enviar — fica só neste aparelho e não vai no backup)'), tok), h('p', tokState),
    h('label.check', auto, 'Enviar automaticamente quando eu importar ou mudar uma música'),
    h('div.row-wrap',
      btn('Testar / criar repositório', async () => {
        busy('Conectando…');
        try { const r = await cloud.ensureRepo(); busy(null); saveSettingsSoon(); toast('OK: ' + r.full_name + (await cloud.getToken() ? ' (pode enviar)' : ' (só leitura)'), 4000); }
        catch (e) { busy(null); toast('Erro: ' + e.message, 6000); }
      }, 'primary'),
      btn('Enviar todas as músicas', () => cloudPush(S.songs.map(x => x.id))),
      btn('Baixar do GitHub', cloudDialog)),
    h('details', h('summary', 'Como criar o token (uma vez só)'),
      h('ol.hint',
        h('li', 'No github.com, toque na sua foto → Settings → Developer settings (lá embaixo).'),
        h('li', 'Personal access tokens → Tokens (classic) → Generate new token (classic).'),
        h('li', 'Note: “Palco”. Expiration: No expiration. Marque só “public_repo”.'),
        h('li', 'Generate token, copie o código (começa com ghp_) e cole no campo acima.'),
        h('li', 'Toque em “Testar / criar repositório”: o app cria o “' + c.repo + '” sozinho se ainda não existir.')),
      h('p.hint', 'Limite do GitHub: até 100 MB por áudio. Pistas em WAV muito longas: prefira MP3/M4A. O repositório é público: qualquer pessoa com o link pode baixar os áudios.')));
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
  for (const st of ['songs', 'files', 'setlists', 'kv', 'pcm']) await db.clear(st);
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
  // pede ao navegador para NÃO apagar os dados do app quando faltar espaço
  try { if (navigator.storage && navigator.storage.persist) navigator.storage.persist().then(ok => { S.persisted = ok; }); } catch (e) {}
  initPlayer();
  go('library');
  window.addEventListener('palco-cloud', (e) => { if (e.detail && e.detail.error) toast('GitHub: ' + e.detail.error, 5000); else { toast('☁ Salvo no GitHub'); cloudState = null; } });
  requestAnimationFrame(loop);
  if (localfs.available) {
    scanFolders(false);
    // voltou das configurações do Android (permissão) ou de outro app: relê a pasta
    document.addEventListener('visibilitychange', () => { if (!document.hidden && !engine.playing && !S.stage) scanFolders(false); });
  }
  if ('serviceWorker' in navigator && location.protocol === 'https:' && !localfs.isNativeApp) {
    navigator.serviceWorker.register('sw.js').catch(err => console.warn('SW', err));
  }
  window.__palco = { S, engine, go, openSong, createDemo };
  // botão Voltar do Android
  window.__palcoBack = () => {
    const m = $('#modal');
    if (m && !m.hidden) { const x = m.querySelector('.modal-head button'); if (x) x.click(); return 'ok'; }
    if (S.stage) { closeStage(); return 'ok'; }
    if (S.view !== 'library') { go('library'); return 'ok'; }
    return 'exit';
  };
}
boot();
