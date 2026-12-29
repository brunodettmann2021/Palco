// Acesso às pastas de músicas do aparelho (app Android, programa de Windows, ou Chrome/Edge no PC).
// Todos os caminhos aqui são RELATIVOS à pasta de músicas escolhida (ex.: "Janaina/Janaina L.mp3").
import { db } from './db.js';

const A = window.AndroidPalco || null;      // app Android (ponte Java)
const E = window.palcoNative || null;       // programa de Windows (Electron)
const W = !A && !E && typeof window.showDirectoryPicker === 'function'; // Chrome/Edge no PC

export const kind = A ? 'android' : E ? 'windows' : W ? 'web' : null;
export const available = !!kind;
export const isNativeApp = kind === 'android' || kind === 'windows';

const joinAbs = (root, rel) => root.replace(/[\\/]+$/, '') + '/' + rel.replace(/^[\\/]+/, '');

// ---------------- pasta raiz ----------------
let rootP = null;
let webHandle = null;

export async function root() {
  if (A) return (await db.getKV('localRoot', '')) || A.defaultRoot();
  if (E) return (await db.getKV('localRoot', '')) || await E.defaultRoot();
  if (W) { await loadWebHandle(); return webHandle ? webHandle.name : ''; }
  return '';
}
export async function setRoot(path) { await db.setKV('localRoot', path || ''); }

async function loadWebHandle() {
  if (webHandle) return webHandle;
  webHandle = await db.getKV('localDirHandle', null);
  return webHandle;
}

// escolher outra pasta (Windows e Chrome do PC). No Android a pasta é digitada.
export async function pickRoot() {
  if (E) { const p = await E.pickFolder(); if (p) await setRoot(p); return p; }
  if (W) {
    const hdl = await window.showDirectoryPicker({ id: 'palco-musicas', mode: 'readwrite' });
    webHandle = hdl; await db.setKV('localDirHandle', hdl);
    return hdl.name;
  }
  return null;
}

// ---------------- permissão ----------------
export async function hasAccess() {
  if (A) return !!A.hasAccess();
  if (E) return true;
  if (W) {
    const hdl = await loadWebHandle();
    if (!hdl) return false;
    return (await hdl.queryPermission({ mode: 'readwrite' })) === 'granted';
  }
  return false;
}
// precisa de toque do usuário no Chrome do PC
export async function requestAccess() {
  if (A) { A.requestAccess(); return false; }
  if (W) {
    const hdl = await loadWebHandle();
    if (!hdl) { await pickRoot(); return true; }
    return (await hdl.requestPermission({ mode: 'readwrite' })) === 'granted';
  }
  return true;
}
export async function hasRoot() { if (W) return !!(await loadWebHandle()); return true; }

// ---------------- arquivos ----------------
async function webDir(rel, create) {
  let d = await loadWebHandle();
  for (const part of rel.split('/').filter(Boolean)) d = await d.getDirectoryHandle(part, { create: !!create });
  return d;
}
function splitRel(rel) { const i = rel.lastIndexOf('/'); return i < 0 ? ['', rel] : [rel.slice(0, i), rel.slice(i + 1)]; }

// lista uma pasta: [{name, dir, size, mtime}]
export async function list(rel) {
  rel = rel || '';
  if (A) {
    const r = JSON.parse(A.list(joinAbs(await root(), rel)) || '{}');
    if (r.error) throw new Error(r.error);
    return r.items || [];
  }
  if (E) return await E.list(joinAbs(await root(), rel));
  if (W) {
    const d = await webDir(rel);
    const out = [];
    for await (const [name, hd] of d.entries()) {
      if (hd.kind === 'directory') out.push({ name, dir: true, size: 0, mtime: 0 });
      else { const f = await hd.getFile(); out.push({ name, dir: false, size: f.size, mtime: f.lastModified }); }
    }
    return out;
  }
  return [];
}

export async function readBlob(rel, type) {
  if (A || E) {
    const abs = joinAbs(await root(), rel);
    const url = A ? 'https://palco.app/__local/' + encodeURIComponent(abs) : 'palco://local/' + encodeURIComponent(abs);
    const r = await fetch(url);
    if (!r.ok) throw new Error('não achei o arquivo ' + rel);
    const b = await r.blob();
    return type ? new Blob([b], { type }) : b;
  }
  if (W) {
    const [dir, name] = splitRel(rel);
    const f = await (await (await webDir(dir)).getFileHandle(name)).getFile();
    return f;
  }
  throw new Error('sem acesso a pastas');
}

export async function readText(rel) { return await (await readBlob(rel)).text(); }

export async function writeText(rel, text) {
  if (A) { const err = A.writeText(joinAbs(await root(), rel), text); if (err) throw new Error(err); return; }
  if (E) { await E.writeText(joinAbs(await root(), rel), text); return; }
  if (W) {
    const [dir, name] = splitRel(rel);
    const fh = await (await webDir(dir, true)).getFileHandle(name, { create: true });
    const w = await fh.createWritable(); await w.write(text); await w.close();
  }
}

export async function ensureRoot() {
  if (A) { const err = A.mkdirs(await root()); if (err) throw new Error(err); return; }
  if (E) await E.mkdirs(await root());
}
