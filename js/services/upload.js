import { state, ui } from '../state.js';
import { formatBytes, isSafeFileName } from '../utils.js';
import { getBaseName, getParentPath } from '../ble/pixl-client.js';
import { t } from '../i18n.js';
import { setStatus, log } from '../ui/status.js';
import { setBusy } from '../ui/busy.js';
import { createTransferGroup } from '../ui/transfers.js';
import { resolveTasksPaths } from '../ui/modal.js';
import { refreshDriveAndList } from '../ui/browser.js';

export function maybeLowercasePath(relPath) {
  if (!state.lowercaseOnUpload) return relPath;
  return String(relPath || '').split('/').map(seg => seg.toLowerCase()).join('/');
}

export async function collectSelectedFiles(fileList, { isDirectory = false } = {}) {
  const out = [];
  for (const f of Array.from(fileList || [])) {
    const relRaw = isDirectory ? (f.webkitRelativePath || f.name) : f.name;
    if (!/\.bin$/i.test(f.name)) continue;
    out.push({ file: f, relativePath: maybeLowercasePath(relRaw) });
  }
  return out;
}

export async function pickMultipleDirectories() {
  if (!window.showDirectoryPicker) return null;
  const dirs = [];
  // Keep opening the directory picker until the user cancels it.
  // Cancel/close in the picker means "done selecting folders".
  while (true) {
    try {
      const dirHandle = await window.showDirectoryPicker({ mode: 'read' });
      dirs.push(dirHandle);
    } catch (err) {
      if (err && err.name === 'AbortError') {
        break;
      }
      throw err;
    }
  }
  if (!dirs.length) return [];

  async function walkDir(handle, prefix) {
    const files = [];
    for await (const [name, entry] of handle.entries()) {
      if (!isSafeFileName(name)) continue;
      const rel = maybeLowercasePath(prefix ? `${prefix}/${name}` : name);
      if (entry.kind === 'file') {
        if (/\.bin$/i.test(name)) {
          const file = await entry.getFile();
          files.push({ file, relativePath: rel });
        }
      } else if (entry.kind === 'directory') {
        const sub = await walkDir(entry, rel);
        files.push(...sub);
      }
    }
    return files;
  }

  const all = [];
  for (const d of dirs) {
    const prefix = maybeLowercasePath(d.name || 'carpeta');
    const files = await walkDir(d, prefix);
    all.push(...files);
  }
  return all;
}

export async function uploadTasks(tasks, title) {
  if (!tasks.length) return;
  setBusy(true, t('status.checkingPaths'));

  const cwd = state.cwd || (state.drive ? state.drive.label + ':/' : 'E:/');
  try {
    const resolved = await resolveTasksPaths(tasks, cwd);
    if (!resolved.length) {
      setStatus(t('status.noFilesToUpload'), 'warn');
      return;
    }
    await uploadResolvedTasks(resolved, cwd, title);
  } finally {
    state.abortController = null;
    setBusy(false);
  }
}

function isFatalUploadError(err) {
  return !!err && (err.code === 'DISCONNECTED' || err.code === 'ABORTED');
}

// Lists each parent folder once and checks every uploaded file against it,
// instead of re-listing the (growing) folder after each file.
async function verifyUploads(uploaded) {
  const byDir = new Map();
  for (const u of uploaded) {
    if (!byDir.has(u.parentDir)) byDir.set(u.parentDir, []);
    byDir.get(u.parentDir).push(u);
  }
  const results = new Map();
  for (const [dir, items] of byDir) {
    let list;
    try {
      list = await state.client.readFolder(dir);
    } catch (err) {
      list = { ok: false, error: err.message };
    }
    if (!list.ok) {
      for (const u of items) results.set(u, t('transfer.verifyListFailed', { msg: list.error }));
      continue;
    }
    const files = new Map();
    for (const e of list.data || []) {
      if (e.type === 'FILE' || e.type === 'file') files.set(e.name, e);
    }
    for (const u of items) {
      const found = files.get(getBaseName(u.remotePath));
      if (!found) results.set(u, t('transfer.verifyMissing'));
      else if (found.size !== u.file.size) results.set(u, t('transfer.verifySizeMismatch', { local: u.file.size, remote: found.size }));
      else results.set(u, null);
    }
  }
  return results;
}

export async function uploadResolvedTasks(tasks, cwd, title) {
  // switch from "checking paths" busy label to upload mode (transfers show detailed progress)
  if (ui.statusSpinner) ui.statusSpinner.classList.add('hidden');
  setStatus(t('status.uploading'), 'info');
  const abortController = new AbortController();
  state.abortController = abortController;
  const group = createTransferGroup(title);
  group.setState(t('transfer.uploading'), 't-run');

  let done = 0, failed = 0, totalBytes = 0, sentBytes = 0;
  for (const task of tasks) totalBytes += task.file.size;
  const uploaded = [];
  let interruptedBy = null;

  try {
    // Phase 1: upload every file.
    for (let i = 0; i < tasks.length; i++) {
      const task = tasks[i];
      const file = task.file;
      const remotePath = task.remotePath;
      const relLabel = task.relativePath || file.name;

      if (abortController.signal.aborted || !state.client || !state.client.connected) {
        interruptedBy = interruptedBy || new Error(t('ble.deviceDisconnected'));
        break;
      }

      const item = group.createFileItem(relLabel);
      item.setState(t('transfer.uploading'), 't-run');
      log(t('log.uploading', { rel: relLabel, remote: remotePath }));

      try {
        const parentDir = getParentPath(remotePath);
        await state.client.ensureFolder(parentDir);

        await state.client.uploadFile(remotePath, file, (written, total) => {
          const pctFile = total ? (written / total) * 100 : 100;
          item.setProgress(pctFile, `${formatBytes(written)} / ${formatBytes(total || written)}`);
          const overall = totalBytes ? ((sentBytes + written) / totalBytes) * 100 : (i / tasks.length) * 100;
          group.setProgress(overall, t('transfer.progressOverall', { done: uploaded.length, total: tasks.length, sent: formatBytes(sentBytes + written), totalBytes: formatBytes(totalBytes) }));
        }, abortController.signal);

        sentBytes += file.size;
        item.setProgress(100, t('transfer.verifying'));
        uploaded.push({ item, file, remotePath, parentDir });
      } catch (err) {
        failed++;
        item.setState(t('transfer.error'), 't-err');
        item.setProgress(100, err.message);
        log(t('log.failUpload', { rel: relLabel, msg: err.message }), 'error');
        if (isFatalUploadError(err)) { interruptedBy = err; break; }
      }

      const overall = totalBytes ? (sentBytes / totalBytes) * 100 : ((i + 1) / tasks.length) * 100;
      group.setProgress(overall, t('transfer.progressOverallFail', { done: uploaded.length, total: tasks.length, fail: failed, sent: formatBytes(sentBytes), totalBytes: formatBytes(totalBytes) }));
    }

    // Phase 2: verify in batch (one listing per folder).
    if (uploaded.length && state.client && state.client.connected) {
      const results = await verifyUploads(uploaded);
      for (const u of uploaded) {
        const error = results.get(u);
        if (error) {
          failed++;
          u.item.setState(t('transfer.error'), 't-err');
          u.item.setProgress(100, error);
          log(t('log.failUpload', { rel: u.remotePath, msg: error }), 'error');
        } else {
          done++;
          u.item.setProgress(100, t('transfer.verifiedMeta', { size: formatBytes(u.file.size) }));
          u.item.setState(t('transfer.verified'), 't-ok');
          log(t('log.verified', { path: u.remotePath, size: u.file.size }), 'info');
        }
      }
    } else if (uploaded.length) {
      for (const u of uploaded) u.item.setState(t('transfer.notVerified'), 't-warn');
    }
    group.setProgress(totalBytes ? (sentBytes / totalBytes) * 100 : 100, t('transfer.progressOverallFail', { done, total: tasks.length, fail: failed, sent: formatBytes(sentBytes), totalBytes: formatBytes(totalBytes) }));

    if (interruptedBy) {
      group.setState(t('transfer.interrupted'), 't-err');
      log(t('log.uploadInterrupted', { msg: interruptedBy.message }), 'error');
      setStatus(t('status.uploadInterrupted', { msg: interruptedBy.message }), 'error');
    } else if (failed === 0) {
      group.setState(t('transfer.completed'), 't-ok');
      setStatus(t('status.uploadComplete', { n: done }), 'success');
    } else if (done > 0) {
      group.setState(t('transfer.partial', { ok: done, fail: failed }), 't-warn');
      setStatus(t('status.uploadPartial', { ok: done, fail: failed }), 'warn');
    } else {
      group.setState(t('transfer.failed'), 't-err');
      setStatus(t('status.uploadFailed'), 'error');
    }

    if (state.client && state.client.connected) await refreshDriveAndList(cwd);
  } catch (err) {
    group.setState(t('transfer.interrupted'), 't-err');
    log(t('log.uploadInterrupted', { msg: err.message }), 'error');
    setStatus(t('status.uploadInterrupted', { msg: err.message }), 'error');
  }
}
