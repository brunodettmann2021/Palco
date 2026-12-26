// Backup (.zip): backup.json + arquivos de áudio originais.
import { Zip, ZipPassThrough, ZipDeflate, unzipSync, strToU8, strFromU8 } from '../vendor/fflate.js';
import { db } from './db.js';

const FORMAT = 'palco-backup';

function extOf(f) { const m = /\.([a-z0-9]{2,6})$/i.exec(f.name || ''); return m ? m[1].toLowerCase() : 'bin'; }

// songIds: null = tudo
export async function exportBackup(songIds, onProgress) {
  const allSongs = await db.all('songs');
  const songs = songIds ? allSongs.filter(s => songIds.includes(s.id)) : allSongs;
  const setlists = songIds ? [] : await db.all('setlists');
  const settings = songIds ? null : await db.getKV('settings', null);
  const fileIds = new Set();
  songs.forEach(s => (s.tracks || []).forEach(t => fileIds.add(t.fileId)));
  const chunks = [];
  let err = null;
  const zip = new Zip((e, data) => { if (e) err = e; else chunks.push(data); });
  const filesMeta = [];
  let i = 0;
  for (const id of fileIds) {
    const f = await db.get('files', id);
    if (!f) continue;
    i++;
    onProgress && onProgress(`Empacotando áudio ${i}/${fileIds.size}…`);
    const path = `files/${id}.${extOf(f)}`;
    filesMeta.push({ id, name: f.name, type: f.type, size: f.size, path });
    const entry = new ZipPassThrough(path);
    zip.add(entry);
    const buf = new Uint8Array(await f.blob.arrayBuffer());
    entry.push(buf, true);
  }
  const json = { format: FORMAT, version: 1, exportedAt: new Date().toISOString(), songs, setlists, settings, files: filesMeta };
  const je = new ZipDeflate('backup.json', { level: 6 });
  zip.add(je);
  je.push(strToU8(JSON.stringify(json, null, 1)), true);
  zip.end();
  if (err) throw err;
  return new Blob(chunks, { type: 'application/zip' });
}

export async function importBackup(file, onProgress) {
  onProgress && onProgress('Lendo backup…');
  const data = new Uint8Array(await file.arrayBuffer());
  const entries = unzipSync(data);
  if (!entries['backup.json']) throw new Error('Este ZIP não é um backup do Palco (falta backup.json).');
  const json = JSON.parse(strFromU8(entries['backup.json']));
  if (json.format !== FORMAT) throw new Error('Formato de backup desconhecido.');
  let n = 0;
  for (const f of json.files || []) {
    const bytes = entries[f.path];
    if (!bytes) continue;
    n++;
    onProgress && onProgress(`Gravando áudio ${n}/${json.files.length}…`);
    await db.put('files', { id: f.id, name: f.name, type: f.type, size: bytes.length, blob: new Blob([bytes], { type: f.type || 'application/octet-stream' }) });
  }
  for (const s of json.songs || []) await db.put('songs', s);
  for (const s of json.setlists || []) await db.put('setlists', s);
  if (json.settings) await db.setKV('settings', json.settings);
  return { songs: (json.songs || []).length, setlists: (json.setlists || []).length, files: n };
}

export function downloadBlob(blob, name) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 4000);
}
