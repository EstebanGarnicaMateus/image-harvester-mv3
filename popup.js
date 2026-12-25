const downloadBtn = document.getElementById('downloadBtn');
const cancelBtn = document.getElementById('cancelBtn');
const rescanBtn = document.getElementById('rescanBtn');
const domainBadge = document.getElementById('domainBadge');
const optAutoScroll = document.getElementById('optAutoScroll');
const optZip = document.getElementById('optZip');
const progressSection = document.getElementById('progressSection');
const progressFill = document.getElementById('progressFill');
const progressCount = document.getElementById('progressCount');
const progressFailed = document.getElementById('progressFailed');
const statusText = document.getElementById('statusText');

let activeTabId = null;
let scannedDomain = '';
let scannedImages = [];

function setStatus(text, type = '') {
  statusText.textContent = text;
  statusText.className = `status-text ${type}`.trim();
}

function renderProgress(state) {
  if (!state || state.status === 'idle') {
    progressSection.classList.remove('visible');
    cancelBtn.style.display = 'none';
    return;
  }

  progressSection.classList.add('visible');
  const total = state.total || 0;
  const processed = (state.completed || 0) + (state.failed || 0);
  const pct = total > 0 ? Math.min(100, Math.round((processed / total) * 100)) : 0;

  progressFill.style.width = `${pct}%`;
  progressCount.textContent = `${state.completed || 0} / ${total} completadas`;
  progressFailed.textContent = `${state.failed || 0} omitidas`;

  const isRunning = state.status === 'downloading' || state.status === 'zipping';
  cancelBtn.style.display = isRunning ? 'flex' : 'none';
  downloadBtn.disabled = isRunning || scannedImages.length === 0;
  rescanBtn.disabled = isRunning;

  if (state.status === 'downloading') {
    setStatus(`Descargando en ${state.folder}...`);
  } else if (state.status === 'zipping') {
    setStatus('Empaquetando archivo .zip local...');
  } else if (state.status === 'done') {
    const target = state.mode === 'zip' ? `${state.folder}.zip` : state.folder;
    setStatus(`Listo. Guardado en Descargas/${target}`, 'ok');
  } else if (state.status === 'cancelled') {
    setStatus('Descarga cancelada por el usuario.', 'err');
  } else if (state.status === 'error') {
    setStatus(state.errorMessage || 'Ocurrió un error en la descarga.', 'err');
  }
}

async function scanActiveTab() {
  downloadBtn.disabled = true;
  downloadBtn.textContent = 'Escaneando página...';
  setStatus(optAutoScroll.checked ? 'Haciendo auto-scroll y escaneando...' : 'Escaneando DOM y Shadow DOM...');

  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab || typeof tab.id !== 'number') {
      downloadBtn.textContent = 'Descargar todas las imágenes (0)';
      setStatus('No se encontró una pestaña activa.', 'err');
      return;
    }

    activeTabId = tab.id;

    if (!tab.url || /^(chrome|brave|edge|about|chrome-extension):/i.test(tab.url)) {
      domainBadge.textContent = 'Página interna';
      downloadBtn.textContent = 'Descargar todas las imágenes (0)';
      setStatus('El navegador bloquea scripts en páginas internas.', 'err');
      return;
    }

    try {
      domainBadge.textContent = new URL(tab.url).hostname || 'local';
    } catch {
      domainBadge.textContent = 'local';
    }

    await chrome.scripting.executeScript({
      target: { tabId: activeTabId },
      files: ['content.js']
    });

    const response = await chrome.tabs.sendMessage(activeTabId, {
      action: 'scan',
      autoScroll: optAutoScroll.checked
    });

    if (!response?.ok) {
      throw new Error(response?.error || 'Error al escanear la página.');
    }

    scannedDomain = response.domain || domainBadge.textContent;
    scannedImages = response.images || [];
    domainBadge.textContent = scannedDomain;

    downloadBtn.textContent = `Descargar todas las imágenes (${scannedImages.length})`;
    downloadBtn.disabled = scannedImages.length === 0;

    if (scannedImages.length === 0) {
      setStatus('No se encontraron imágenes mayores a 50x50 px.');
    } else {
      setStatus(`Listo: ${scannedImages.length} imágenes únicas detectadas.`);
    }
  } catch (err) {
    downloadBtn.textContent = 'Descargar todas las imágenes (0)';
    setStatus(err?.message || 'No se pudo escanear esta pestaña.', 'err');
  }
}

async function loadOptions() {
  const stored = await chrome.storage.local.get(['autoScrollV2', 'asZipV2']);
  optAutoScroll.checked = typeof stored.autoScrollV2 === 'boolean' ? stored.autoScrollV2 : false;
  optZip.checked = typeof stored.asZipV2 === 'boolean' ? stored.asZipV2 : true;
}

optAutoScroll.addEventListener('change', () => {
  chrome.storage.local.set({ autoScrollV2: optAutoScroll.checked });
});

optZip.addEventListener('change', () => {
  chrome.storage.local.set({ asZipV2: optZip.checked });
});

downloadBtn.addEventListener('click', async () => {
  if (scannedImages.length === 0 || typeof activeTabId !== 'number') return;

  downloadBtn.disabled = true;
  rescanBtn.disabled = true;

  const res = await chrome.runtime.sendMessage({
    action: 'START_DOWNLOAD',
    payload: {
      images: scannedImages,
      domain: scannedDomain,
      tabId: activeTabId,
      asZip: optZip.checked
    }
  });

  if (!res?.ok) {
    setStatus(res?.error || 'No se pudo iniciar la descarga.', 'err');
    downloadBtn.disabled = false;
    rescanBtn.disabled = false;
  }
});

cancelBtn.addEventListener('click', () => {
  chrome.runtime.sendMessage({ action: 'CANCEL_DOWNLOAD' });
});

rescanBtn.addEventListener('click', () => {
  scanActiveTab();
});

chrome.runtime.onMessage.addListener((message) => {
  if (message?.type === 'HARVESTER_PROGRESS') {
    renderProgress(message.state);
  }
});

(async function init() {
  await loadOptions();

  const stateRes = await chrome.runtime.sendMessage({ action: 'GET_STATE' }).catch(() => null);
  const state = stateRes?.state;

  if (state && (state.status === 'downloading' || state.status === 'zipping')) {
    domainBadge.textContent = state.folder || 'En curso';
    downloadBtn.textContent = `Descargando (${state.total})...`;
    renderProgress(state);
    return;
  }

  await scanActiveTab();
  if (state && state.status !== 'idle') {
    renderProgress(state);
  }
})();
