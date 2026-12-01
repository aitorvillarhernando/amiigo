import { ui } from '../state.js';
import { buildSegmentsForTask, computePathValidation, joinRemotePath, applySegmentRenamesToTasks } from '../utils.js';
import { t } from '../i18n.js';
import { log } from './status.js';

function hintText(sh) {
  if (!sh) return '';
  if (sh.key === 'modal.pathTooLong') {
    const kindLabel = sh.params.kind === 'file' ? t('modal.pathKindFile') : t('modal.pathKindDir');
    return t('modal.pathTooLong', { kind: kindLabel, n: sh.params.n, max: sh.params.max });
  }
  return t(sh.key, sh.params || {});
}

export function openPathModal(task, cwd, relPath) {
  return new Promise((resolve) => {
    const { segs, kinds } = buildSegmentsForTask({ ...task, relativePath: relPath });
    const currentSegs = [...segs];
    const inputs = [];
    const hints = [];

    // Rows are built once; typing only updates validation so the input keeps focus.
    function buildRows() {
      ui.pathModalSegments.innerHTML = '';
      currentSegs.forEach((seg, i) => {
        const row = document.createElement('div');
        row.className = 'segment-row';
        const kindLabel = kinds[i] === 'file' ? t('modal.segmentFile') : t('modal.segmentDir', { n: i + 1 });
        row.innerHTML = `
          <div class="segment-label"><strong></strong><span></span></div>
          <div class="segment-field">
            <input type="text" data-idx="${i}" value="" aria-label="">
            <div class="segment-hint"></div>
          </div>`;
        row.querySelector('.segment-label strong').textContent = kindLabel;
        row.querySelector('.segment-label span').textContent = t('modal.segmentN', { n: i + 1 });
        const input = row.querySelector('input');
        input.setAttribute('aria-label', kindLabel);
        input.value = seg;
        input.addEventListener('input', () => {
          currentSegs[i] = input.value;
          updateValidation();
        });
        inputs.push(input);
        hints.push(row.querySelector('.segment-hint'));
        ui.pathModalSegments.appendChild(row);
      });
      ui.pathModalDesc.textContent = t('modal.desc', { item: relPath });
    }

    function updateValidation() {
      const v = computePathValidation(cwd, currentSegs, kinds);
      inputs.forEach((input, i) => {
        const sh = v.segmentHints[i] || { ok: true, key: 'modal.nameOk', params: { n: 0 } };
        input.classList.toggle('valid', !!sh.ok);
        input.classList.toggle('invalid', !sh.ok);
        hints[i].textContent = hintText(sh);
        hints[i].className = 'segment-hint ' + (sh.ok ? 'ok' : 'err');
      });
      ui.pathModalFeedback.textContent = v.ok ? t('modal.okMsg') : t('modal.errMsg');
      ui.pathModalFeedback.className = 'modal-feedback ' + (v.ok ? 'ok' : 'err');
      ui.pathModalPreview.textContent = v.finalPath;
      ui.pathModalOk.disabled = !v.ok;
      return v;
    }

    function onKeydown(ev) {
      if (ev.key === 'Escape') { ev.preventDefault(); cleanup({ action: 'skip' }); }
    }

    function cleanup(result) {
      document.removeEventListener('keydown', onKeydown);
      ui.pathModal.classList.add('hidden');
      ui.pathModal.setAttribute('aria-hidden', 'true');
      ui.pathModalOk.onclick = null;
      ui.pathModalSkip.onclick = null;
      resolve(result);
    }

    ui.pathModalOk.onclick = () => cleanup({ action: 'ok', segments: [...currentSegs] });
    ui.pathModalSkip.onclick = () => cleanup({ action: 'skip' });

    document.addEventListener('keydown', onKeydown);
    ui.pathModal.classList.remove('hidden');
    ui.pathModal.setAttribute('aria-hidden', 'false');
    buildRows();
    const v = updateValidation();
    const firstBad = Math.max(0, v.segmentHints.findIndex(h => !h.ok));
    const focusInput = inputs[firstBad];
    if (focusInput) { focusInput.focus(); focusInput.select(); }
  });
}

export async function resolveTasksPaths(tasks, cwd) {
  const resolved = [];
  for (const task of tasks) {
    const rel = (task.relativePath || task.file.name).replace(/\\/g, '/');
    const { kinds } = buildSegmentsForTask({ relativePath: rel });
    let { segs } = buildSegmentsForTask({ relativePath: rel });
    if (!computePathValidation(cwd, segs, kinds).ok) {
      const decision = await openPathModal(task, cwd, rel);
      if (!decision || decision.action === 'skip') continue;
      const newSegs = decision.segments;
      if (!computePathValidation(cwd, newSegs, kinds).ok) continue; // OK button is disabled in this case
      // Propagate folder renames to the remaining tasks that share those folders.
      applySegmentRenamesToTasks(tasks, segs, newSegs);
      segs = newSegs;
    }
    const relativePath = segs.join('/');
    resolved.push({ ...task, relativePath, remotePath: joinRemotePath(cwd, segs) });
  }
  const seen = new Set();
  const unique = [];
  for (const task of resolved) {
    if (seen.has(task.remotePath)) {
      log(t('log.duplicateSkipped', { path: task.remotePath }), 'warn');
      continue;
    }
    seen.add(task.remotePath);
    unique.push(task);
  }
  return unique;
}
