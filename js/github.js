// Nuvem no GitHub: guarda as músicas (dados + áudios) num repositório público
// e baixa em outro aparelho. Ler não precisa de senha; enviar usa um token do GitHub
// que fica salvo só neste aparelho (não vai no backup).
//
// Estrutura no repositório:
//   musicas/index.json                 lista das músicas
//   musicas/<id>/song.json             a música (mix, letra, cifra, partes…)
//   musicas/<id>/<fileId>.<ext>        cada áudio

import { db } from './db.js';
import { S } from './ui.js';

const API = 'https://api.github.com';
const ROOT = 'musicas';
const MAX_FILE = 95 * 1048576; // limite do GitHub: 100 MB por arquivo

export function defaultCfg() {
  let owner = '';
  if (/\.github\.io$/i.test(location.hostname)) owner = location.hostname.split('.')[0];
  return { owner, repo: 'palco-musicas', branch: 'main', auto: true };
}
export function getCfg() {
  const c = Object.assign(defaultCfg(), S.settings.github || {});
  return c;
}
export async function getToken() { return (await db.getKV('ghToken', '')) || ''; }
export async function setToken(t) { await db.setKV('ghToken', (t || '').trim()); }
export async function isReady() { const c = getCfg(); return !!(c.owner && c.repo && await getToken()); }
export function canRead() { const c = getCfg(); return !!(c.owner && c.repo); }

async function gh(path, opts = {}) {
  const token = await getToken();
  const headers = Object.assign({ Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' }, opts.headers || {});
  if (token && !opts.noAuth) headers.Authorization = 'Bearer ' + token;
  if (opts.body && typeof opts.body !== 'string') { headers['Content-Type'] = 'application/json'; opts.body = JSON.stringify(opts.body); }
  const r = await fetch(API + path, { method: opts.method || 'GET', headers, body: opts.body, cache: 'no-store' });
  if (opts.allow404 && r.status === 404) return null;
  if (!r.ok) {
    let msg = '';
    try { msg = (await r.json()).message || ''; } catch (e) {}
    if (r.status === 401) throw new Error('Token do GitHub inválido ou vencido (Ajustes → GitHub).');
    if (r.status === 403 && /rate limit/i.test(msg)) throw new Error('O GitHub limitou as consultas por agora. Tente de novo em alguns minutos (com token o limite é bem maior).');
    if (r.status === 403 || r.status === 404) throw new Error('Sem permissão no repositório. Confira o usuário, o nome do repositório e se o token tem acesso para escrever (' + r.status + (msg ? ': ' + msg : '') + ').');
    const e = new Error('GitHub ' + r.status + (msg ? ': ' + msg : ''));
    e.status = r.status;
    throw e;
  }
  return r.status === 204 ? null : r.json();
}
const repoPath = () => { const c = getCfg(); return `/repos/${encodeURIComponent(c.owner)}/${encodeURIComponent(c.repo)}`; };

// Confere o repositório; cria se não existir (precisa de token com permissão de criar repositórios)
export async function ensureRepo() {
  const c = getCfg();
  if (!c.owner || !c.repo) throw new Error('Preencha o usuário e o repositório do GitHub em Ajustes.');
  let info = await gh(repoPath(), { allow404: true });
  if (!info) {
    if (!await getToken()) throw new Error('Repositório “' + c.repo + '” não encontrado.');
    const me = await gh('/user');
    if (me.login.toLowerCase() !== c.owner.toLowerCase()) throw new Error('O token é da conta “' + me.login + '”, mas o usuário configurado é “' + c.owner + '”.');
    info = await gh('/user/repos', { method: 'POST', body: { name: c.repo, private: false, auto_init: true, description: 'Músicas do app Palco (áudios, letras e cifras)' } });
    await new Promise(r => setTimeout(r, 1500));
  }
  if (info.default_branch && info.default_branch !== c.branch) { S.settings.github = Object.assign({}, S.settings.github || {}, { branch: info.default_branch }); }
  // repositório criado vazio no site: cria um primeiro arquivo para poder gravar
  if (await getToken() && !await headCommit()) {
    const readme = btoa(unescape(encodeURIComponent('# Músicas do Palco\n\nGuardadas pelo app Palco do Bruno.\n')));
    await gh(`${repoPath()}/contents/README.md`, { method: 'PUT', body: { message: 'Início', content: readme, branch: getCfg().branch } });
  }
  return info;
}

async function headCommit() {
  const c = getCfg();
  let ref = null;
  try { ref = await gh(`${repoPath()}/git/ref/heads/${encodeURIComponent(c.branch)}`, { allow404: true }); }
  catch (e) { if (e.status === 409) return null; throw e; } // repositório vazio
  return ref ? ref.object.sha : null;
}

// ---------- utilidades de arquivo ----------
function blobToBase64(blob) {
  return new Promise((res, rej) => {
    const fr = new FileReader();
    fr.onload = () => { const s = String(fr.result); res(s.slice(s.indexOf(',') + 1)); };
    fr.onerror = () => rej(fr.error);
    fr.readAsDataURL(blob);
  });
}
// SHA-1 no formato do git ("blob <tamanho>\0<conteúdo>") para saber se o arquivo já está lá
async function gitSha(blob) {
  const head = new TextEncoder().encode('blob ' + blob.size + '\0');
  const buf = await new Blob([head, blob]).arrayBuffer();
  const d = await crypto.subtle.digest('SHA-1', buf);
  return Array.from(new Uint8Array(d)).map(b => b.toString(16).padStart(2, '0')).join('');
}
function extOf(name) { const m = /\.([a-z0-9]{2,6})$/i.exec(name || ''); return m ? m[1].toLowerCase() : 'bin'; }
function jsonBlob(o) { return new Blob([JSON.stringify(o, null, 1)], { type: 'application/json' }); }

function songForCloud(song, filesMeta) {
  const s = JSON.parse(JSON.stringify(song));
  s.cloudFiles = filesMeta;
  return s;
}

let queue = Promise.resolve();
function serial(fn) { const p = queue.then(fn, fn); queue = p.catch(() => {}); return p; }

// ---------- enviar ----------
// songIds: lista de ids; removeIds: músicas a apagar do GitHub
export function pushSongs(songIds, onProgress, removeIds) {
  return serial(() => doPush(songIds || [], onProgress || (() => {}), removeIds || []));
}

async function doPush(songIds, onProgress, removeIds) {
  if (!await getToken()) throw new Error('Configure o token do GitHub em Ajustes para enviar.');
  onProgress('Conectando ao GitHub…');
  await ensureRepo();
  for (let attempt = 0; attempt < 2; attempt++) {
    const head = await headCommit();
    let baseTree = null;
    const remote = new Map();
    if (head) {
      const commit = await gh(`${repoPath()}/git/commits/${head}`);
      baseTree = commit.tree.sha;
      const tree = await gh(`${repoPath()}/git/trees/${baseTree}?recursive=1`);
      (tree.tree || []).forEach(e => { if (e.type === 'blob') remote.set(e.path, e.sha); });
    }
    const entries = [];
    let index = [];
    if (remote.has(ROOT + '/index.json')) {
      try { index = await readJson(ROOT + '/index.json', head); } catch (e) { index = []; }
    }
    if (!Array.isArray(index)) index = [];
    let sent = 0, skipped = 0;
    const shaCache = (await db.getKV('ghShas', null)) || {};
    const add = async (path, blob, label, cacheKey) => {
      if (blob.size > MAX_FILE) throw new Error(`“${label}” tem ${(blob.size / 1048576).toFixed(0)} MB; o GitHub aceita até 100 MB por arquivo. Use MP3/M4A em vez de WAV nessa pista.`);
      const ck = cacheKey ? cacheKey + ':' + blob.size : null;
      const sha = (ck && shaCache[ck]) || await gitSha(blob);
      if (ck) shaCache[ck] = sha;
      if (remote.get(path) === sha) { skipped++; return; }
      onProgress(`Enviando ${label} (${(blob.size / 1048576).toFixed(1)} MB)…`);
      const b = await gh(`${repoPath()}/git/blobs`, { method: 'POST', body: { content: await blobToBase64(blob), encoding: 'base64' } });
      entries.push({ path, mode: '100644', type: 'blob', sha: b.sha });
      sent++;
    };
    for (const id of songIds) {
      const song = await db.get('songs', id);
      if (!song || song.local) continue;
      const filesMeta = [];
      for (const t of song.tracks || []) {
        const f = await db.get('files', t.fileId);
        if (!f) continue;
        const path = `${ROOT}/${song.id}/${f.id}.${extOf(f.name)}`;
        filesMeta.push({ id: f.id, name: f.name, type: f.type, size: f.size, path });
        await add(path, f.blob, `${song.title} · ${t.name}`, f.id);
      }
      // apaga áudios que saíram da música
      const keep = new Set(filesMeta.map(f => f.path).concat([`${ROOT}/${song.id}/song.json`]));
      for (const p of remote.keys()) if (p.startsWith(`${ROOT}/${song.id}/`) && !keep.has(p)) entries.push({ path: p, mode: '100644', type: 'blob', sha: null });
      await add(`${ROOT}/${song.id}/song.json`, jsonBlob(songForCloud(song, filesMeta)), `${song.title} (dados)`);
      const item = { id: song.id, title: song.title, artist: song.artist || '', key: song.key || '', updatedAt: song.updatedAt || Date.now(), tracks: (song.tracks || []).length, size: filesMeta.reduce((a, f) => a + (f.size || 0), 0) };
      const i = index.findIndex(x => x.id === song.id);
      if (i >= 0) index[i] = item; else index.push(item);
    }
    for (const id of removeIds) {
      index = index.filter(x => x.id !== id);
      for (const p of remote.keys()) if (p.startsWith(`${ROOT}/${id}/`)) entries.push({ path: p, mode: '100644', type: 'blob', sha: null });
    }
    await db.setKV('ghShas', shaCache);
    index.sort((a, b) => a.title.localeCompare(b.title, 'pt-BR'));
    await add(ROOT + '/index.json', jsonBlob(index), 'lista de músicas');
    const sls = (S.setlists || []).map(x => ({ id: x.id, name: x.name, songIds: x.songIds, gap: x.gap, autoNext: x.autoNext, updatedAt: x.updatedAt || 0, createdAt: x.createdAt || 0 }));
    await add(ROOT + '/repertorios.json', jsonBlob(sls), 'repertórios');
    if (!entries.length) return { sent: 0, skipped };
    onProgress('Salvando no GitHub…');
    const tree = await gh(`${repoPath()}/git/trees`, { method: 'POST', body: baseTree ? { base_tree: baseTree, tree: entries } : { tree: entries } });
    const names = songIds.map(id => (S.songs.find(s => s.id === id) || {}).title).filter(Boolean);
    const msg = removeIds.length && !songIds.length ? 'Remove música' : 'Palco: ' + (names.length ? names.slice(0, 3).join(', ') + (names.length > 3 ? '…' : '') : 'atualização');
    const commit = await gh(`${repoPath()}/git/commits`, { method: 'POST', body: { message: msg, tree: tree.sha, parents: head ? [head] : [] } });
    try {
      if (head) await gh(`${repoPath()}/git/refs/heads/${encodeURIComponent(getCfg().branch)}`, { method: 'PATCH', body: { sha: commit.sha } });
      else await gh(`${repoPath()}/git/refs`, { method: 'POST', body: { ref: 'refs/heads/' + getCfg().branch, sha: commit.sha } });
    } catch (e) {
      if (e.status === 422 && attempt === 0) { onProgress('Outro aparelho enviou ao mesmo tempo, tentando de novo…'); continue; }
      throw e;
    }
    await db.setKV('ghLastSync', Date.now());
    return { sent, skipped };
  }
}

// ---------- baixar ----------
function rawUrl(path, sha) {
  const c = getCfg();
  return `https://raw.githubusercontent.com/${encodeURIComponent(c.owner)}/${encodeURIComponent(c.repo)}/${sha}/${path.split('/').map(encodeURIComponent).join('/')}`;
}
async function readJson(path, sha) {
  const r = await fetch(rawUrl(path, sha), { cache: 'no-store' });
  if (r.status === 404) return null;
  if (!r.ok) throw new Error('Erro ao baixar ' + path + ' (' + r.status + ')');
  return r.json();
}

// Lista o que existe no GitHub e compara com o aparelho
export async function remoteStatus() {
  if (!canRead()) return null;
  const head = await headCommit();
  if (!head) return { head: null, list: [], news: [], updates: [] };
  const list = (await readJson(ROOT + '/index.json', head)) || [];
  const local = new Map(S.songs.map(s => [s.id, s]));
  const news = list.filter(x => !local.has(x.id));
  const updates = list.filter(x => local.has(x.id) && (x.updatedAt || 0) > (local.get(x.id).updatedAt || 0) + 1000);
  return { head, list, news, updates };
}

export async function pullSongs(ids, head, onProgress) {
  onProgress = onProgress || (() => {});
  head = head || await headCommit();
  let n = 0;
  for (const id of ids) {
    const song = await readJson(`${ROOT}/${id}/song.json`, head);
    if (!song) continue;
    n++;
    const files = song.cloudFiles || [];
    let k = 0;
    for (const f of files) {
      k++;
      const have = await db.get('files', f.id);
      if (have && have.size === f.size) continue;
      onProgress(`Baixando “${song.title}” — áudio ${k}/${files.length} (${((f.size || 0) / 1048576).toFixed(1)} MB)…`);
      const r = await fetch(rawUrl(f.path, head), { cache: 'no-store' });
      if (!r.ok) throw new Error('Erro ao baixar áudio de “' + song.title + '” (' + r.status + ')');
      const blob = await r.blob();
      await db.put('files', { id: f.id, name: f.name, type: f.type, size: blob.size, blob: new Blob([blob], { type: f.type || blob.type }) });
    }
    delete song.cloudFiles;
    await db.put('songs', song);
  }
  await db.setKV('ghLastSync', Date.now());
  return n;
}

// repertórios: junta com os do aparelho (fica o mais novo de cada)
export async function pullSetlists(head) {
  head = head || await headCommit();
  if (!head) return 0;
  const list = await readJson(ROOT + '/repertorios.json', head).catch(() => null);
  if (!Array.isArray(list)) return 0;
  let n = 0;
  for (const r of list) {
    const have = await db.get('setlists', r.id);
    if (!have || (r.updatedAt || 0) > (have.updatedAt || 0)) { await db.put('setlists', Object.assign({}, have || {}, r)); n++; }
  }
  return n;
}

// ---------- envio automático ----------
const pending = new Set();
let autoT = 0;
export function autoPush(songId, onDone) {
  if (songId === '__repertorios__') import('./folders.js').then(m => m.saveSetlistsSoon()).catch(() => {});
  const c = getCfg();
  if (!c.auto) return;
  pending.add(songId);
  clearTimeout(autoT);
  autoT = setTimeout(async () => {
    if (!await isReady()) return;
    const eng = window.__palco && window.__palco.engine;
    if ((eng && eng.playing) || S.stage) { autoPush([...pending][0], onDone); return; } // não envia no meio do show
    const ids = [...pending]; pending.clear();
    try { const r = await pushSongs(ids); onDone && onDone(null, r); }
    catch (e) { ids.forEach(i => pending.add(i)); onDone && onDone(e); }
  }, 8000);
}
export function hasPending() { return pending.size > 0; }
