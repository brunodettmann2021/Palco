// Biblioteca a partir das PASTAS do aparelho: cada pasta é uma música.
//   Palco/Janaina/Janaina L.mp3   -> sai só no lado ESQUERDO (fone/click)
//   Palco/Janaina/Janaina R.mp3   -> sai só no lado DIREITO (mesa/playback)
//   Palco/Janaina/Janaina.pdf     -> cifra do Cifra Club
//   Palco/Janaina/palco.json      -> criado pelo app: sincronização, partes, tom, mix
import * as fs from './localfs.js';
import { db } from './db.js';
import { S } from './ui.js';
import { newSong, newTrack, setChartFromText, setLyricsFromText } from './songs.js';
import { AUDIO_RE, trackNames, applyPreset, trackColor } from './importer.js';

export const SONG_FILE = 'palco.json';
export const SETLIST_FILE = '_repertorios.json';

function hash(s) {
  let x = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) { x ^= s.charCodeAt(i); x = Math.imul(x, 0x01000193); }
  return (x >>> 0).toString(36);
}
const stem = (n) => n.replace(/\.[a-z0-9]{2,8}$/i, '');
const pretty = (n) => n.replace(/[_]+/g, ' ').replace(/\s+/g, ' ').trim();

// L, R ou nada, pelo nome do arquivo
export function sideOf(name) {
  const s = stem(name).trim();
  if (/^(l|left|esq|esquerdo|esquerda)$/i.test(s)) return 'L';
  if (/^(r|right|dir|direito|direita)$/i.test(s)) return 'R';
  if (/(^|[\s_\-.(\[])(l|left|esq|esquerdo|esquerda)[\s_\-.)\]]*$/i.test(s)) return 'L';
  if (/(^|[\s_\-.(\[])(r|right|dir|direito|direita)[\s_\-.)\]]*$/i.test(s)) return 'R';
  return '';
}

const fileIdOf = (dir, f) => 'loc:' + dir + '/' + f.name + '#' + (f.size || 0) + '-' + (f.mtime || 0);

function buildTracks(dir, audio, old) {
  audio = audio.slice().sort((a, b) => a.name.localeCompare(b.name, 'pt-BR', { numeric: true }));
  const names = trackNames(audio.map(a => a.name));
  const tracks = [];
  let anySide = false;
  audio.forEach((f, i) => {
    const prev = (old || []).find(t => t.file === f.name);
    const side = sideOf(f.name);
    if (side) anySide = true;
    let t;
    if (prev) t = Object.assign({}, prev);
    else {
      const label = side === 'L' ? 'L (esquerdo)' : side === 'R' ? 'R (direito)' : names[i];
      t = newTrack(label, '');
      t.id = 'trk_' + hash(f.name);
      t.color = side === 'L' ? '#ff9f1c' : side === 'R' ? '#4cc9f0' : trackColor(label);
      if (side) { t.pan = side === 'L' ? -1 : 1; t.mono = true; }
      t.isNew = true;
    }
    t.file = f.name;
    t.fileId = fileIdOf(dir, f);
    delete t.error;
    tracks.push(t);
  });
  // sem L/R no nome: usa o preset padrão (click/guia no L, resto no R)
  if (!anySide) {
    const fresh = tracks.filter(t => t.isNew);
    if (fresh.length && S.settings.preset && S.settings.preset.apply) applyPreset(fresh, S.settings.preset);
  }
  tracks.forEach(t => delete t.isNew);
  return tracks;
}

function songForFile(song) {
  const s = JSON.parse(JSON.stringify(song));
  delete s.local;
  s.tracks = s.tracks.map(t => { const c = Object.assign({}, t); delete c.fileId; delete c.error; delete c.stereo; return c; });
  s.palcoFormat = 1;
  return s;
}

// ---------------- varredura ----------------
let scanning = null;
export function scan(onProgress) {
  if (!scanning) scanning = doScan(onProgress || (() => {})).finally(() => { scanning = null; });
  return scanning;
}

async function doScan(onProgress) {
  if (!fs.available) return { added: 0, updated: 0, removed: 0, total: 0 };
  if (!await fs.hasRoot()) throw new Error('Escolha a pasta de músicas.');
  if (!await fs.hasAccess()) throw new Error('O app ainda não tem permissão para ler a pasta de músicas.');
  await fs.ensureRoot().catch(() => {});
  onProgress('Lendo a pasta de músicas…');
  const items = await fs.list('');
  const dirs = items.filter(i => i.dir && !/^[._]/.test(i.name)).sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));
  const found = new Set();
  let added = 0, updated = 0, removed = 0;
  const problems = [];
  let n = 0;
  for (const d of dirs) {
    n++;
    let files;
    try { files = await fs.list(d.name); } catch (e) { problems.push(d.name); continue; }
    const audio = files.filter(f => !f.dir && AUDIO_RE.test(f.name));
    // sem áudio também vale (ex.: só o PDF, para usar com o REAPER)
    if (!audio.length && !files.some(f => !f.dir && /\.(pdf|lrc|txt|cho|chordpro|cifra)$/i.test(f.name) || (!f.dir && f.name.toLowerCase() === SONG_FILE))) continue;
    const id = 'loc_' + hash(d.name.toLowerCase());
    found.add(id);
    const existing = S.songs.find(s => s.id === id) || null;
    let song = existing ? JSON.parse(JSON.stringify(existing)) : null;
    let changed = false;
    const jf = files.find(f => !f.dir && f.name.toLowerCase() === SONG_FILE);
    if (jf && (!song || !song.local || song.local.jsonKey !== jf.size + '-' + jf.mtime)) {
      try {
        const json = JSON.parse(await fs.readText(d.name + '/' + jf.name));
        if (!song || (json.updatedAt || 0) > (song.updatedAt || 0)) { song = newSong(Object.assign({}, json, { id })); changed = true; }
      } catch (e) { problems.push(d.name + '/' + SONG_FILE); }
    }
    if (!song) { song = newSong({ id, title: pretty(d.name) }); changed = true; }
    song.local = Object.assign({}, song.local || {}, { dir: d.name, jsonKey: jf ? jf.size + '-' + jf.mtime : '' });
    const tracks = buildTracks(d.name, audio, song.tracks);
    if (tracks.map(t => t.fileId).join() !== (song.tracks || []).map(t => t.fileId).join()) { song.tracks = tracks; changed = true; }
    // cifra do PDF (Cifra Club)
    const pdf = files.find(f => !f.dir && /\.pdf$/i.test(f.name));
    if (pdf) {
      const key = pdf.name + '#' + pdf.size + '-' + pdf.mtime;
      if (song.pdfKey !== key && (!song.chart || song.pdfKey)) {
        onProgress(`Lendo a cifra de “${song.title}” (${n}/${dirs.length})…`);
        try {
          const { cifraFromPdf } = await import('./pdfcifra.js');
          const blob = await fs.readBlob(d.name + '/' + pdf.name, 'application/pdf');
          const r = await cifraFromPdf(blob);
          setChartFromText(song, r.text);
          if (r.meta) { if (r.meta.artist && !song.artist) song.artist = r.meta.artist; if (r.meta.key && !song.key) song.key = r.meta.key; }
          song.pdfKey = key; changed = true;
        } catch (e) { problems.push(d.name + '/' + pdf.name); }
      }
    }
    // letra .lrc / cifra .txt soltas
    if (!song.lyrics) {
      const lrc = files.find(f => !f.dir && /\.lrc$/i.test(f.name));
      if (lrc) { try { setLyricsFromText(song, await fs.readText(d.name + '/' + lrc.name)); changed = true; } catch (e) {} }
    }
    if (!song.chart && !pdf) {
      const txt = files.find(f => !f.dir && /\.(txt|cho|chordpro|cifra)$/i.test(f.name));
      if (txt) { try { setChartFromText(song, await fs.readText(d.name + '/' + txt.name)); changed = true; } catch (e) {} }
    }
    if (changed || !existing) {
      await db.put('songs', JSON.parse(JSON.stringify(song)));
      const i = S.songs.findIndex(s => s.id === id);
      if (i >= 0) S.songs[i] = song; else S.songs.push(song);
      if (existing) updated++; else added++;
      if (!jf) writeSong(song).catch(() => {});
    }
    if (S.song && S.song.id === id && changed) Object.assign(S.song, { chart: song.chart, lyrics: song.lyrics });
  }
  // músicas cuja pasta sumiu
  for (const s of S.songs.slice()) {
    if (s.local && !found.has(s.id)) {
      await db.del('songs', s.id);
      S.songs = S.songs.filter(x => x.id !== s.id);
      removed++;
    }
  }
  S.songs.sort((a, b) => a.title.localeCompare(b.title, 'pt-BR'));
  await loadSetlists().catch(() => {});
  return { added, updated, removed, total: found.size, problems };
}

// ---------------- gravar na pasta ----------------
const timers = new Map();
export function writeSongSoon(song) {
  if (!song || !song.local) return;
  clearTimeout(timers.get(song.id));
  timers.set(song.id, setTimeout(() => { timers.delete(song.id); writeSong(song).catch(e => console.warn('palco.json', e)); }, 1500));
}
export async function writeSong(song) {
  if (!song.local || !fs.available) return;
  await fs.writeText(song.local.dir + '/' + SONG_FILE, JSON.stringify(songForFile(song), null, 1));
  // evita reler o arquivo que acabamos de gravar
  try {
    const f = (await fs.list(song.local.dir)).find(x => x.name.toLowerCase() === SONG_FILE);
    if (f) { song.local.jsonKey = f.size + '-' + f.mtime; await db.put('songs', JSON.parse(JSON.stringify(song))); }
  } catch (e) {}
}

// repertórios também ficam na pasta (_repertorios.json), para levar de um aparelho a outro
let setT = 0;
export function saveSetlistsSoon() {
  if (!fs.available) return;
  clearTimeout(setT);
  setT = setTimeout(async () => {
    try {
      const sls = (await db.all('setlists')).map(sl => Object.assign({}, sl, {
        songDirs: sl.songIds.map(id => { const s = S.songs.find(x => x.id === id); return s && s.local ? s.local.dir : null; })
      }));
      await fs.writeText(SETLIST_FILE, JSON.stringify({ palcoFormat: 1, savedAt: Date.now(), setlists: sls }, null, 1));
    } catch (e) { console.warn('repertórios', e); }
  }, 1500);
}
async function loadSetlists() {
  const items = await fs.list('');
  if (!items.some(f => !f.dir && f.name === SETLIST_FILE)) return;
  const data = JSON.parse(await fs.readText(SETLIST_FILE));
  let n = 0;
  for (const sl of data.setlists || []) {
    const cur = await db.get('setlists', sl.id);
    if (cur && (cur.updatedAt || 0) >= (sl.updatedAt || 0)) continue;
    const ids = (sl.songDirs || []).map((d, i) => d ? 'loc_' + hash(d.toLowerCase()) : sl.songIds[i]);
    const obj = Object.assign({}, sl, { songIds: ids.filter(id => S.songs.some(s => s.id === id)) });
    delete obj.songDirs;
    await db.put('setlists', obj); n++;
  }
  if (n) S.setlists = (await db.all('setlists')).sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
}
