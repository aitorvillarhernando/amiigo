import { state, ui } from '../state.js';
import { normalizeDirPath } from '../ble/pixl-client.js';
import { formatBytes, escapeHtml, escapeAttr } from '../utils.js';
import { log, setStatus, updateMoveBar } from './status.js';
import { updateDeviceSummary } from './device-panel.js';
import { t } from '../i18n.js';

export function renderDrive() {
  if (!state.drive) {
    ui.driveLabel.textContent = '—';
    ui.driveMeta.textContent = '—';
    ui.driveBar.style.width = '0%';
    updateDeviceSummary();
    return;
  }
  const { label, name, totalBytes, freeBytes } = state.drive;
  const used = Math.max(0, totalBytes - freeBytes);
  const pct = totalBytes > 0 ? Math.min(100, (used / totalBytes) * 100) : 0;
  ui.driveLabel.textContent = label ? `${label}:/` : (name || '—');
  ui.driveBar.style.width = `${pct.toFixed(1)}%`;
  const isEn = document.documentElement.lang === 'en';
  ui.driveMeta.textContent = isEn
    ? `${formatBytes(used)} used of ${formatBytes(totalBytes)} · ${formatBytes(freeBytes)} free`
    : `${formatBytes(used)} usados de ${formatBytes(totalBytes)} · ${formatBytes(freeBytes)} libres`;
  updateDeviceSummary();
}

export function renderPathbar() {
  ui.pathbar.innerHTML = '';
  if (!state.cwd) {
    ui.pathbar.textContent = '—';
    return;
  }
  const parts = state.cwd.replace(/\\+/g, '/').split('/').filter(Boolean);
  let acc = '';
  parts.forEach((p, i) => {
    if (i === 0) acc = p + '/';
    else acc += p + '/';
    const span = document.createElement('span');
    span.className = 'crumb';
    span.textContent = p + (i === 0 ? '/' : '');
    span.dataset.path = acc;
    span.addEventListener('click', () => !state.busy && navigateTo(span.dataset.path));
    ui.pathbar.appendChild(span);
    if (i > 0 && i < parts.length - 1) { // the root crumb already ends with "/"
      const sep = document.createElement('span');
      sep.className = 'crumb sep';
      sep.textContent = '/';
      ui.pathbar.appendChild(sep);
    }
  });
}

const svgIcon = (name, cls = '') => `<svg class="i${cls ? ' ' + cls : ''}" aria-hidden="true"><use href="#i-${name}"/></svg>`;

export function renderFiles() {
  const tbody = ui.fileBody;
  if (!state.client || !state.client.connected) {
    const canConnect = !ui.connectBtn.disabled && !document.body.classList.contains('bt-unavailable');
    tbody.innerHTML = `<tr><td colspan="4" class="empty"><p>${escapeHtml(t('browser.emptyConnect'))}</p>`
      + (canConnect ? `<button type="button" class="btn btn-primary" data-act="connect">${svgIcon('bluetooth')}<span>${escapeHtml(t('header.connect'))}</span></button>` : '')
      + `</td></tr>`;
    return;
  }
  // state.entries already comes sorted from readFolder (sortEntries).
  let entries = state.entries;
  const q = (state.filter || '').trim().toLowerCase();
  if (q) entries = entries.filter(e => e.name.toLowerCase().includes(q));
  if (entries.length === 0) {
    const key = q && state.entries.length ? 'browser.noSearchResults' : 'browser.emptyFolder';
    tbody.innerHTML = `<tr><td colspan="4" class="empty">${escapeHtml(t(key))}</td></tr>`;
    updateMoveBar();
    return;
  }
  const labels = {
    folder: escapeHtml(t('browser.folder')),
    file: escapeHtml(t('browser.file')),
    dl: escapeAttr(t('browser.download')),
    dlDir: escapeAttr(t('browser.downloadDir')),
    move: escapeAttr(t('browser.move')),
    ren: escapeAttr(t('browser.rename')),
    del: escapeAttr(t('browser.delete')),
    fav: escapeAttr(t('browser.addFav')),
  };
  const disabled = state.busy ? ' disabled' : '';
  const button = (act, name, etype, label, icon) =>
    `<button type="button" class="icon-btn" data-act="${act}" data-name="${name}" data-type="${etype}" title="${label}" aria-label="${label}"${disabled}>${svgIcon(icon)}</button>`;
  const rows = [];
  for (const e of entries) {
    const isDir = e.type === 'DIR' || e.type === 'dir';
    const etype = isDir ? 'dir' : 'file';
    const name = escapeAttr(e.name);
    const canFav = isDir || /\.bin$/i.test(e.name);
    const nameEl = isDir
      ? `<button type="button" class="name-link dir" data-name="${name}">${escapeHtml(e.name)}</button>`
      : `<span class="name-link file">${escapeHtml(e.name)}</span>`;
    rows.push(`<tr>`
      + `<td><div class="name-cell">${svgIcon(isDir ? 'folder' : 'file', isDir ? 'i-dir' : '')}${nameEl}</div></td>`
      + `<td class="col-size">${isDir ? '' : formatBytes(e.size)}</td>`
      + `<td class="col-type">${isDir ? labels.folder : labels.file}</td>`
      + `<td class="col-actions"><div class="row-actions">`
      + (isDir ? button('download-dir', name, etype, labels.dlDir, 'download') : button('download', name, etype, labels.dl, 'download'))
      + (canFav ? button('fav', name, etype, labels.fav, 'star') : '<span class="icon-btn-slot" aria-hidden="true"></span>')
      + button('move', name, etype, labels.move, 'move')
      + button('rename', name, etype, labels.ren, 'pencil')
      + button('delete', name, etype, labels.del, 'trash')
      + `</div></td></tr>`);
  }
  tbody.innerHTML = rows.join('');
  updateMoveBar();
}

// Toggle row actions without rebuilding the table (called on every busy change).
export function syncFileActionsDisabled() {
  const busy = !!state.busy;
  ui.fileBody.querySelectorAll('.icon-btn').forEach(b => { b.disabled = busy; });
}

// One delegated listener for the whole table instead of ~5 per row on every render.
ui.fileBody.addEventListener('click', (ev) => {
  const target = ev.target instanceof Element ? ev.target : null;
  if (!target || state.busy) return;
  const btn = target.closest('[data-act]');
  if (btn && ui.fileBody.contains(btn)) {
    const { act, name, type } = btn.dataset;
    if (act === 'connect') { ui.connectBtn.click(); return; }
    if (act === 'rename') onRename(name);
    else if (act === 'delete') onDelete(name, type);
    else if (act === 'move') onMovePick(name, type);
    else if (act === 'download') onDownload(name);
    else if (act === 'download-dir') onDownloadDir(name);
    else if (act === 'fav') handlers.onFavorite(name, type);
    return;
  }
  const link = target.closest('.name-link.dir');
  if (link && ui.fileBody.contains(link)) {
    const base = state.cwd.endsWith('/') ? state.cwd : state.cwd + '/';
    navigateTo(base + link.dataset.name);
  }
});

export async function navigateTo(path) {
  if (state.busy) return;
  // Navigating doesn't change free space: skip the drive query when we already have it.
  await refreshDriveAndList(path, { drives: !state.drive });
}

export async function refreshDriveAndList(path = state.cwd, { drives = true } = {}) {
  if (!state.client || !state.client.connected) return;
  try {
    ui.fileBody.innerHTML = `<tr><td colspan="4" class="empty">${escapeHtml(t('browser.loading'))}</td></tr>`;
    if (drives || !state.drive) {
      const drivesRes = await state.client.listDrives();
      if (drivesRes.ok && drivesRes.data && drivesRes.data.length) {
        const label = state.drive ? state.drive.label : drivesRes.data[0].label;
        state.drive = drivesRes.data.find(d => d.label === label) || drivesRes.data[0];
      }
      renderDrive();
    }

    const target = normalizeDirPath(path || (state.drive ? state.drive.label + ':/' : 'E:/'));
    const list = await state.client.readFolder(target);
    if (!list.ok) throw new Error(list.error);
    state.cwd = target;
    state.entries = list.data || [];
    renderPathbar();
    renderFiles();
    ui.upBtn.disabled = !state.client.connected || !state.drive || state.cwd === (state.drive.label + ':/');
  } catch (err) {
    const p = path || state.cwd || '';
    log(t('log.errorList', { path: p, msg: err.message }), 'error');
    setStatus(t('status.listError', { msg: err.message }), 'error');
    ui.fileBody.innerHTML = `<tr><td colspan="4" class="empty">Error: ${escapeHtml(err.message)}</td></tr>`;
  }
}

// callbacks wired from main/services to avoid cycles - set by init
export let handlers = {
  onRename: async () => {},
  onDelete: async () => {},
  onMovePick: () => {},
  onDownload: async () => {},
  onDownloadDir: async () => {},
  onFavorite: async () => {},
};

export function setBrowserHandlers(h) { handlers = { ...handlers, ...h }; }
function onRename(name) { return handlers.onRename(name); }
function onDelete(name, type) { return handlers.onDelete(name, type); }
function onMovePick(name, type) { return handlers.onMovePick(name, type); }
function onDownload(name) { return handlers.onDownload(name); }
function onDownloadDir(name) { return handlers.onDownloadDir(name); }
