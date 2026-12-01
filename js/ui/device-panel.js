import { state, ui } from '../state.js';
import { t } from '../i18n.js';
import { formatBytes } from '../utils.js';

const mobileQuery = window.matchMedia('(max-width: 900px)');

function setCollapsed(collapsed) {
  const panel = document.getElementById('devicePanel');
  const toggle = document.getElementById('devicePanelToggle');
  if (!panel || !toggle) return;
  panel.classList.toggle('collapsed', collapsed);
  toggle.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
}

// Accordion only on narrow screens; on desktop the panel is always open.
export function initDevicePanel() {
  const panel = document.getElementById('devicePanel');
  const toggle = document.getElementById('devicePanelToggle');
  if (!panel || !toggle) return;
  const applyMode = () => {
    if (!mobileQuery.matches) setCollapsed(false);
    else toggle.setAttribute('aria-expanded', panel.classList.contains('collapsed') ? 'false' : 'true');
  };
  toggle.addEventListener('click', () => {
    if (!mobileQuery.matches) return;
    setCollapsed(!panel.classList.contains('collapsed'));
  });
  mobileQuery.addEventListener('change', applyMode);
  // Phones start collapsed: the summary line already says whether a device is connected.
  if (mobileQuery.matches) setCollapsed(true);
  applyMode();
  updateDeviceSummary();
}

// On phones, once connected the file browser matters more than device details.
export function collapseDevicePanelOnMobile() {
  if (mobileQuery.matches) setCollapsed(true);
}

// One-line summary shown next to the title when the panel is collapsed.
export function updateDeviceSummary() {
  if (!ui.devSummary) return;
  const connected = !!(state.client && state.client.connected);
  if (!connected) { ui.devSummary.textContent = t('device.disconnected'); return; }
  const name = (ui.devName.textContent && ui.devName.textContent !== '—') ? ui.devName.textContent : t('device.connected');
  ui.devSummary.textContent = state.drive
    ? t('device.summary', { name, free: formatBytes(state.drive.freeBytes) })
    : name;
}
