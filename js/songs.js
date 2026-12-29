// Modelo de música, gravação, carregamento no motor e pré-carregamento.
import { db, uid } from './db.js';
import { S, engine, busy, toast, h, $, setWake } from './ui.js';
import { applyPreset, trackColor, mimeFor } from './importer.js';
import { parseLRC } from './lyrics.js';
import { parseChart } from './chords.js';
import { autoPush } from './github.js';
import { writeSongSoon } from './folders.js';
import * as localfs from './localfs.js';

export function newSong(f) {
  return Object.assign({
    id: uid('song'), title: 'Nova música', artist: '', key: '', bpm: 0, beats: 4,
    tracks: [], master: { gain: 1, mono: false },
    metro: { enabled: false, offset: 0, gain: 0.8, pan: -1 },
    countInBars: 1, pitch: 0, tempo: 1, capo: 0, accPref: 'auto', chartShift: 0,
    view: 'both', lyricOffset: 0, lyrics: null, chart: null, sections: [], mixes: [],
    createdAt: Date.now(), updatedAt: Date.now()
  }, f || {});
}

export function newTrack(name, fileId) {
  return { id: uid('trk'), name, fileId, gain: 1, pan: 0, mute: false, solo: false, mono: false, color: trackColor(name) };
}

export async function refreshLists() {
  S.songs = (await db.all('songs')).sort((a, b) => a.title.localeCompare(b.title, 'pt-BR'));
  S.setlists = (await db.all('setlists')).sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
}

export async function saveSong(song) {
  if (!song || song.reaperTemp) return;
  song.updatedAt = Date.now();
  await db.put('songs', JSON.parse(JSON.stringify(song)));
  const i = S.songs.findIndex(s => s.id === song.id);
  if (i >= 0) S.songs[i] = song; else S.songs.push(song);
  if (song.local) { writeSongSoon(song); return; }
  autoPush(song.id, (err, r) => { if (err) window.dispatchEvent(new CustomEvent('palco-cloud', { detail: { error: err.message } })); else if (r && r.sent) window.dispatchEvent(new CustomEvent('palco-cloud', { detail: r })); });
}
let saveT = 0;
export function saveSongSoon(song) {
  clearTimeout(saveT);
  saveT = setTimeout(() => saveSong(song || S.song).catch(e => toast('Erro ao salvar: ' + e.message)), 500);
}

export async function storeFile(name, blob) {
  const id = uid('file');
  await db.put('files', { id, name, type: blob.type || mimeFor(name), size: blob.size, blob });
  return id;
}

export async function createSong(opts) {
  const song = newSong({ title: opts.title || 'Nova música', artist: opts.artist || '', key: opts.key || '', bpm: +opts.bpm || 0, beats: +opts.beats || 4 });
  for (let i = 0; i < opts.audio.length; i++) {
    const a = opts.audio[i];
    const fid = await storeFile(a.name, a.blob);
    song.tracks.push(newTrack((opts.names && opts.names[i]) || a.name, fid));
  }
  if (opts.applyPreset !== false && S.settings.preset && S.settings.preset.apply) applyPreset(song.tracks, S.settings.preset);
  if (opts.lrcText) setLyricsFromText(song, opts.lrcText);
  if (opts.chartText) setChartFromText(song, opts.chartText);
  if (opts.sections) song.sections = opts.sections.map(s => ({ id: uid('sec'), name: s.name, t: s.t }));
  if (opts.chartRows) song.chart = { raw: opts.chartRaw || '', rows: opts.chartRows };
  if (opts.metro) Object.assign(song.metro, opts.metro);
  await saveSong(song);
  try { if (navigator.storage && navigator.storage.persist) navigator.storage.persist(); } catch (e) {}
  return song;
}

// mantém os tempos se o texto mudou pouco (mesma quantidade de linhas cronometráveis)
export function setLyricsFromText(song, text) {
  const p = parseLRC(text);
  if (!p.lines.length) { song.lyrics = null; return; }
  const old = song.lyrics ? song.lyrics.lines.filter(l => l.text) : [];
  if (!p.timed) {
    const nw = p.lines.filter(l => l.text);
    if (old.length === nw.length) nw.forEach((l, i) => { l.t = old[i].t; });
  }
  song.lyrics = { lines: p.lines };
}

export function setChartFromText(song, text) {
  if (!text || !text.trim()) { song.chart = null; return; }
  const p = parseChart(text);
  const timeable = (r) => r.type === 'line' && (r.lyric.trim() || r.chords.some(c => !c.raw));
  const old = song.chart ? song.chart.rows.filter(timeable) : [];
  const nw = p.rows.filter(timeable);
  if (old.length && old.length === nw.length) nw.forEach((r, i) => { r.t = old[i].t; });
  song.chart = { raw: text, rows: p.rows };
  if (p.meta.title && (!song.title || song.title === 'Nova música')) song.title = p.meta.title;
  if (p.meta.artist && !song.artist) song.artist = p.meta.artist;
  if (p.meta.key && !song.key) song.key = p.meta.key;
}

export function trackParams(t) { return { id: t.id, gain: t.gain, pan: t.pan, mute: t.mute, solo: t.solo, mono: t.mono }; }
export function metroCfg(song) {
  const m = song.metro || {};
  return { enabled: !!m.enabled, bpm: song.bpm || 120, beats: song.beats || 4, offset: m.offset || 0, gain: m.gain != null ? m.gain : 0.8, pan: m.pan != null ? m.pan : -1 };
}
export function applyEngine(song) {
  engine.setTempo(song.tempo || 1);
  engine.setPitch(song.pitch || 0);
  engine.setMaster({ gain: song.master.gain, mono: song.master.mono });
  engine.setMetro(metroCfg(song));
  engine.setLoop(null, null);
}

// chave do cache de PCM: arquivo + taxa do aparelho + mono forçado
function pcmKey(fileId) { return fileId + '|' + (engine.ctx ? engine.ctx.sampleRate : 0) + '|' + (S.settings.forceMono ? 1 : 0); }

export async function decodeSong(song, progress, opts) {
  const out = [];
  let i = 0;
  await engine.init();
  for (const t of song.tracks) {
    i++;
    // 1) já decodificado antes? abre na hora
    let cached = null;
    try { cached = await db.get('pcm', pcmKey(t.fileId)); } catch (e) {}
    if (cached && cached.ch && cached.ch.length) {
      touchPcm(cached.id, 0);
      t.error = null; t.stereo = cached.ch.length > 1;
      out.push({ id: t.id, ch: cached.ch, len: cached.len });
      continue;
    }
    progress && progress(`Preparando “${t.name}” (${i}/${song.tracks.length}) — só na primeira vez…`);
    let f = null;
    if (song.local && t.file) {
      try { f = { blob: await localfs.readBlob(song.local.dir + '/' + t.file, mimeFor(t.file)) }; }
      catch (e) { t.error = 'arquivo não encontrado na pasta'; continue; }
    } else f = await db.get('files', t.fileId);
    if (!f) { t.error = 'arquivo ausente'; continue; }
    try {
      const d = await engine.decodeBlob(f.blob, S.settings.forceMono);
      t.error = null; t.stereo = !d.mono;
      // guarda o PCM (cópia, porque o original vai ser transferido para o motor)
      const copy = d.ch.map(a => a.slice());
      const key = pcmKey(t.fileId);
      db.put('pcm', { id: key, fileId: t.fileId, len: d.len, ch: copy }).then(() => touchPcm(key, copy.length * d.len * 2)).catch(() => {});
      out.push({ id: t.id, ch: d.ch, len: d.len });
    } catch (e) {
      t.error = 'formato não suportado';
      console.warn('decode', t.name, e);
    }
    if (opts && opts.yieldIfPlaying) await opts.yieldIfPlaying();
  }
  return out;
}

// controle de espaço do cache de PCM (apaga o que foi usado há mais tempo)
let pcmIdx = null, pcmSaveT = 0;
async function touchPcm(key, size) {
  if (!pcmIdx) pcmIdx = (await db.getKV('pcmIndex', null)) || {};
  const e = pcmIdx[key] || { size: 0, used: 0 };
  if (size) e.size = size;
  e.used = Date.now();
  pcmIdx[key] = e;
  if (size) await trimPcm();
  clearTimeout(pcmSaveT);
  pcmSaveT = setTimeout(() => db.setKV('pcmIndex', pcmIdx).catch(() => {}), 1000);
}
async function trimPcm() {
  let cap = 4 * 1024 * 1024 * 1024;
  try { if (navigator.storage && navigator.storage.estimate) { const q = (await navigator.storage.estimate()).quota || 0; if (q) { const per = navigator.storage.persisted ? await navigator.storage.persisted() : false; cap = q * (per ? 0.5 : 0.2); } } } catch (e) {}
  const keys = Object.keys(pcmIdx).sort((a, b) => pcmIdx[a].used - pcmIdx[b].used);
  let total = keys.reduce((a, k) => a + (pcmIdx[k].size || 0), 0);
  for (const k of keys) {
    if (total <= cap) break;
    total -= pcmIdx[k].size || 0;
    delete pcmIdx[k];
    await db.del('pcm', k).catch(() => {});
  }
}

// fileIds já preparados (para mostrar "pronta" na lista)
export async function preparedFiles() {
  if (!pcmIdx) pcmIdx = (await db.getKV('pcmIndex', null)) || {};
  return new Set(Object.keys(pcmIdx).map(k => k.split('|')[0]));
}

// Prepara várias músicas de uma vez, com janela de progresso e botão de parar.
export async function prepareSongs(ids, title) {
  await engine.init();
  const list = ids.map(id => S.songs.find(s => s.id === id)).filter(Boolean);
  const todo = [];
  for (const s of list) if (!(await isSongCached(s))) todo.push(s);
  if (!todo.length) { toast('Todas já estão prontas ✓ (abrem na hora).'); return 0; }
  let stop = false, done = 0;
  const show = (msg) => {
    busy(msg);
    const box = $('#busy .busy-box');
    if (box) box.append(h('p.hint', 'Pode deixar a tela parada. Cada música só é preparada uma vez.'), h('button.danger.sm', { onclick: () => { stop = true; } }, 'Parar'));
  };
  try { await setWake(true); } catch (e) {}
  const t0 = Date.now();
  for (let i = 0; i < todo.length && !stop; i++) {
    const s = todo[i];
    let eta = '';
    if (i) { const r = Math.round((Date.now() - t0) / i * (todo.length - i) / 1000); eta = ` · faltam ~${r >= 60 ? Math.floor(r / 60) + ' min ' : ''}${r % 60}s`; }
    show(`${title || 'Preparando músicas'}: ${i + 1} de ${todo.length}${eta}\n${s.title}`);
    while (engine.playing && !stop) await new Promise(r => setTimeout(r, 1000));
    try { await decodeSong(s, null); done++; } catch (e) {}
    await new Promise(r => setTimeout(r, 0));
  }
  busy(null);
  if (!engine.playing) setWake(false).catch(() => {});
  let space = '';
  try { const e = await navigator.storage.estimate(); space = ` · espaço usado: ${(e.usage / 1073741824).toFixed(1)} GB de ${(e.quota / 1073741824).toFixed(0)} GB`; } catch (e) {}
  toast(`${done} música${done === 1 ? '' : 's'} pronta${done === 1 ? '' : 's'} para abrir na hora${space}`, 6000);
  return done;
}

export async function isSongCached(song) {
  await engine.init();
  for (const t of song.tracks) { const r = await db.get('pcm', pcmKey(t.fileId)).catch(() => null); if (!r) return false; }
  return true;
}

// Prepara (decodifica e guarda) as músicas de um repertório, enquanto nada está tocando.
let warming = null;
export function warmSongs(ids, onDone) {
  if (warming) return warming;
  warming = (async () => {
    let n = 0;
    for (const id of ids) {
      const song = S.songs.find(s => s.id === id);
      if (!song || await isSongCached(song)) continue;
      while (engine.playing) await new Promise(r => setTimeout(r, 2000));
      try { await decodeSong(song, null); n++; } catch (e) {}
    }
    return n;
  })().finally(() => { const w = warming; warming = null; w.then(n => onDone && onDone(n)).catch(() => {}); });
  return warming;
}

export async function dropPcm(fileId) {
  try { const keys = await db.keys('pcm'); for (const k of keys) if (String(k).startsWith(fileId + '|')) await db.del('pcm', k); } catch (e) {}
}

export async function loadSong(id) {
  const song = S.songs.find(s => s.id === id) || await db.get('songs', id);
  if (!song) throw new Error('Música não encontrada');
  engine.pause();
  await engine.init();
  let decoded;
  if (S.prefetch && S.prefetch.id === id) {
    busy('Abrindo ' + song.title + '…');
    try { decoded = await S.prefetch.promise; } catch (e) { decoded = null; }
    S.prefetch = null;
  } else S.prefetch = null;
  if (!decoded) decoded = await decodeSong(song, (m) => busy(m));
  busy(null);
  engine.load(song.id, decoded, song.tracks.map(trackParams));
  applyEngine(song);
  S.song = song; S.loop = null; S.sync = null;
  const bad = song.tracks.filter(t => t.error);
  if (bad.length) toast('Não consegui abrir: ' + bad.map(t => t.name + ' (' + t.error + ')').join(', '), 5000);
  if ('mediaSession' in navigator) {
    try { navigator.mediaSession.metadata = new MediaMetadata({ title: song.title, artist: song.artist || '' }); } catch (e) {}
  }
  setTimeout(prefetchNext, 300);
  if (S.setlistCtx) { const sl = S.setlists.find(x => x.id === S.setlistCtx.id); if (sl) setTimeout(() => warmSongs(sl.songIds.slice()), 1500); }
  return song;
}

export function nextInSetlist(delta) {
  const c = S.setlistCtx;
  if (!c) return null;
  const sl = S.setlists.find(s => s.id === c.id);
  if (!sl) return null;
  const j = c.idx + (delta || 1);
  if (j < 0 || j >= sl.songIds.length) return null;
  return { idx: j, id: sl.songIds[j], song: S.songs.find(s => s.id === sl.songIds[j]) };
}

export function prefetchNext() {
  if (!S.settings.prefetch) return;
  const n = nextInSetlist(1);
  if (!n || !n.song || (S.prefetch && S.prefetch.id === n.id) || n.id === (S.song && S.song.id)) return;
  const p = decodeSong(n.song);
  S.prefetch = { id: n.id, promise: p };
  p.catch(() => { if (S.prefetch && S.prefetch.promise === p) S.prefetch = null; });
}

export async function deleteSong(id) {
  const song = S.songs.find(s => s.id === id);
  if (!song) return;
  const used = new Set();
  S.songs.filter(s => s.id !== id).forEach(s => s.tracks.forEach(t => used.add(t.fileId)));
  for (const t of song.tracks) if (!used.has(t.fileId)) { await db.del('files', t.fileId); await dropPcm(t.fileId); }
  await db.del('songs', id);
  for (const sl of S.setlists) {
    if (sl.songIds.includes(id)) { sl.songIds = sl.songIds.filter(x => x !== id); await db.put('setlists', sl); }
  }
  S.songs = S.songs.filter(s => s.id !== id);
  if (S.song && S.song.id === id) { engine.unload(); S.song = null; }
}

export function currentSection(song, t) {
  const secs = (song.sections || []).slice().sort((a, b) => a.t - b.t);
  let cur = -1;
  for (let i = 0; i < secs.length; i++) if (secs[i].t <= t + 0.05) cur = i;
  return { secs, cur };
}
