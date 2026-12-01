// AmiiboDB favorites (Pixl.js firmware, app/amiidb/api/amiidb_api_fav.c).
//
// A favorite is an empty file named "<game_id>_<HEAD>_<TAIL>.fav" inside
// /amiibo/fav/<folder>/ on the external drive. It references the amiibo by ID, so the
// same amiibo can live in several folders at no storage cost. The firmware only
// navigates one level of folders, and the AmiiboDB app generates the tag from its
// database (the .bin's own save data is not used).
import { state } from '../state.js';
import { t } from '../i18n.js';
import { log, setStatus } from '../ui/status.js';
import { setBusy } from '../ui/busy.js';
import { refreshDriveAndList } from '../ui/browser.js';
import { utf8Length } from '../ble/pixl-client.js';
import { MAX_FILE_PATH_BYTES } from '../constants.js';
import { isValidName } from '../utils.js';
import { collectRemoteFilesRecursive } from './device.js';

export const FAV_ROOT = 'E:/amiibo/fav';
const NO_GAME_ID = 255; // the firmware's "no game" value (-1 as uint8)
const AMIIBO_ID_OFFSET = 0x54;
const LAST_FOLDER_KEY = 'amiigo-fav-folder';

const hex8 = (n) => n.toString(16).toUpperCase().padStart(8, '0');

// Amiibo ID ("head" + "tail") stored big-endian at 0x54 of an NTAG215 dump.
export function parseAmiiboId(bytes) {
  if (!bytes || bytes.length < AMIIBO_ID_OFFSET + 8) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const head = view.getUint32(AMIIBO_ID_OFFSET, false);
  const tail = view.getUint32(AMIIBO_ID_OFFSET + 4, false);
  // Real amiibo always end their ID with 0x02 (figure format byte).
  if ((head === 0 && tail === 0) || (tail & 0xff) !== 0x02) return null;
  return { head, tail };
}

export function favFileName({ head, tail }, gameId = NO_GAME_ID) {
  return `${gameId}_${hex8(head)}_${hex8(tail)}.fav`;
}

// Longest folder name that still keeps "<root>/<folder>/<fav file>" within the path limit.
export function maxFavFolderBytes() {
  const sample = favFileName({ head: 0xffffffff, tail: 0xffffffff });
  return MAX_FILE_PATH_BYTES - utf8Length(`${FAV_ROOT}//${sample}`);
}

async function listFavFolders() {
  try {
    const res = await state.client.readFolder(FAV_ROOT);
    if (!res.ok) return [];
    return (res.data || []).filter(e => e.type === 'DIR').map(e => e.name);
  } catch (_) {
    return [];
  }
}

function askFolder(existing) {
  const max = maxFavFolderBytes();
  let last = '';
  try { last = localStorage.getItem(LAST_FOLDER_KEY) || ''; } catch (_) {}
  let proposed = last || existing[0] || '';
  for (;;) {
    const input = prompt(t('prompt.favFolder', {
      max,
      folders: existing.length ? existing.join(', ') : t('prompt.favFolderNone'),
    }), proposed);
    if (input == null) return null;
    const name = input.trim();
    if (!isValidName(name)) { alert(t('alert.invalidName')); proposed = name; continue; }
    if (utf8Length(name) > max) { alert(t('alert.favFolderTooLong', { max })); proposed = name; continue; }
    try { localStorage.setItem(LAST_FOLDER_KEY, name); } catch (_) {}
    return name;
  }
}

// name/type: an entry of the current folder. Folders are added recursively.
export async function addToFavorites(name, type) {
  if (state.busy || !state.client || !state.client.connected) return;
  const base = state.cwd.endsWith('/') ? state.cwd : state.cwd + '/';
  const path = base + name;

  setBusy(true, t('busy.loadingFavFolders'));
  const existing = await listFavFolders();
  setBusy(false);
  const folder = askFolder(existing);
  if (!folder) return;
  const folderPath = `${FAV_ROOT}/${folder}`;

  let added = 0, skipped = 0, errMsg = '';
  try {
    setBusy(true, t('busy.addingFav', { i: 0, n: '…' }));
    const files = type === 'dir'
      ? (await collectRemoteFilesRecursive(path, name)).filter(f => /\.bin$/i.test(f.relPath))
      : [{ remotePath: path, relPath: name }];
    if (!files.length) throw new Error(t('msg.favNone'));
    await state.client.ensureFolder(folderPath);
    for (let i = 0; i < files.length; i++) {
      const f = files[i];
      setBusy(true, t('busy.addingFav', { i: i + 1, n: files.length }));
      const res = await state.client.readFileData(f.remotePath);
      if (!res.ok) { skipped++; log(t('log.favSkipped', { name: f.relPath, reason: res.error }), 'warn'); continue; }
      const id = parseAmiiboId(res.data);
      if (!id) { skipped++; log(t('log.favSkipped', { name: f.relPath, reason: t('fav.invalidId') }), 'warn'); continue; }
      const favPath = `${folderPath}/${favFileName(id)}`;
      await state.client.createEmptyFile(favPath);
      added++;
      log(t('log.favAdded', { path: favPath, name: f.relPath }));
    }
  } catch (err) {
    errMsg = err.message || String(err);
    log(t('msg.errorFav', { msg: errMsg }), 'error');
  } finally {
    setBusy(false);
  }

  if (added > 0 && state.client && state.client.connected) await refreshDriveAndList(state.cwd);
  if (errMsg) setStatus(t('msg.errorFav', { msg: errMsg }), 'error');
  else if (skipped) setStatus(t('msg.favPartial', { ok: added, skip: skipped, folder }), added ? 'warn' : 'error');
  else setStatus(t('msg.favAdded', { n: added, folder }), 'success');
}
