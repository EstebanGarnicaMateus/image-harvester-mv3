const VALID_EXTS = new Set(['jpg', 'jpeg', 'png', 'webp', 'gif', 'svg', 'avif', 'bmp', 'ico']);

const MIME_TO_EXT = {
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'image/svg+xml': 'svg',
  'image/avif': 'avif',
  'image/bmp': 'bmp',
  'image/x-icon': 'ico',
  'image/vnd.microsoft.icon': 'ico'
};

let currentState = {
  status: 'idle',
  total: 0,
  completed: 0,
  failed: 0,
  mode: 'individual',
  folder: '',
  errorMessage: ''
};

let cancelRequested = false;

function broadcastState() {
  chrome.storage.local.set({ harvesterState: currentState }).catch(() => {});
  chrome.runtime.sendMessage({ type: 'HARVESTER_PROGRESS', state: currentState }).catch(() => {});
}

function resetState(overrides = {}) {
  currentState = {
    status: 'idle',
    total: 0,
    completed: 0,
    failed: 0,
    mode: 'individual',
    folder: '',
    errorMessage: '',
    ...overrides
  };
  broadcastState();
}

function fnv1aHash(str) {
  let hash = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    hash ^= str.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

function sanitizeSegment(name) {
  return name.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').replace(/\.+$/, '').trim();
}

function getDateStamp() {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function buildUniqueFilename(url, usedNames, mimeHint = '') {
  let baseName = '';
  let ext = '';

  if (url.startsWith('data:')) {
    const mimeMatch = url.match(/^data:([^;,]+)/i);
    const mime = mimeMatch ? mimeMatch[1].toLowerCase() : '';
    ext = MIME_TO_EXT[mime] || 'png';
    baseName = `img_${fnv1aHash(url)}`;
  } else {
    try {
      const parsed = new URL(url);
      // Strip query params (?w=300) and hash; use only pathname
      const rawLast = decodeURIComponent(parsed.pathname.split('/').filter(Boolean).pop() || '');
      const cleanLast = sanitizeSegment(rawLast);
      const dotIdx = cleanLast.lastIndexOf('.');
      if (dotIdx > 0 && dotIdx < cleanLast.length - 1) {
        const candidateExt = cleanLast.slice(dotIdx + 1).toLowerCase();
        if (VALID_EXTS.has(candidateExt)) {
          ext = candidateExt;
          baseName = cleanLast.slice(0, dotIdx);
        } else {
          baseName = cleanLast;
        }
      } else {
        baseName = cleanLast;
      }
    } catch {
      // Fallback below
    }
  }

  if (!ext && mimeHint) {
    ext = MIME_TO_EXT[mimeHint.toLowerCase().split(';')[0].trim()] || '';
  }
  if (!ext) ext = 'jpg';

  if (!baseName || baseName.length < 2) {
    baseName = `img_${fnv1aHash(url)}`;
  }
  if (baseName.length > 80) {
    baseName = `${baseName.slice(0, 68)}_${fnv1aHash(url)}`;
  }

  let candidate = `${baseName}.${ext}`;
  let counter = 1;
  while (usedNames.has(candidate.toLowerCase())) {
    candidate = `${baseName}_${counter}.${ext}`;
    counter++;
  }
  usedNames.add(candidate.toLowerCase());
  return candidate;
}

function downloadAndWait(url, filename) {
  return new Promise((resolve) => {
    chrome.downloads.download(
      {
        url,
        filename,
        conflictAction: 'uniquify',
        saveAs: false
      },
      (downloadId) => {
        if (chrome.runtime.lastError || typeof downloadId !== 'number') {
          resolve({ ok: false, error: chrome.runtime.lastError?.message || 'Download start failed' });
          return;
        }

        let settled = false;
        const cleanup = () => {
          chrome.downloads.onChanged.removeListener(onChanged);
          clearTimeout(timer);
        };

        const timer = setTimeout(() => {
          if (!settled) {
            settled = true;
            cleanup();
            resolve({ ok: true }); // Treat long-running download as handed off
          }
        }, 30000);

        const onChanged = (delta) => {
          if (delta.id !== downloadId || !delta.state) return;
          if (delta.state.current === 'complete') {
            if (!settled) {
              settled = true;
              cleanup();
              resolve({ ok: true });
            }
          } else if (delta.state.current === 'interrupted') {
            if (!settled) {
              settled = true;
              cleanup();
              resolve({ ok: false, error: delta.error?.current || 'Interrupted' });
            }
          }
        };

        chrome.downloads.onChanged.addListener(onChanged);
      }
    );
  });
}

async function fetchViaTabFallback(tabId, url) {
  if (typeof tabId !== 'number') return { ok: false };
  try {
    return await chrome.tabs.sendMessage(tabId, { action: 'fetchImageAsDataUrl', url });
  } catch {
    return { ok: false };
  }
}

function dataUrlToUint8Array(dataUrl) {
  const commaIdx = dataUrl.indexOf(',');
  if (commaIdx === -1) return null;
  const header = dataUrl.slice(0, commaIdx);
  const body = dataUrl.slice(commaIdx + 1);
  if (header.includes(';base64')) {
    const bin = atob(body);
    const arr = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) {
      arr[i] = bin.charCodeAt(i);
    }
    return arr;
  }
  const decoded = decodeURIComponent(body);
  return new TextEncoder().encode(decoded);
}

// --- Pure JS CRC32 + Uncompressed ZIP (STORE method 0) ---
const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(bytes) {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    crc = CRC_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function buildZipUint8Array(entries) {
  const encoder = new TextEncoder();
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBytes = encoder.encode(entry.name);
    const data = entry.data;
    const crc = crc32(data);

    // Local file header (30 bytes + name)
    const lfh = new Uint8Array(30 + nameBytes.length);
    const lv = new DataView(lfh.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true); // version needed
    lv.setUint16(6, 0x0800, true); // UTF-8 flag
    lv.setUint16(8, 0, true); // STORE (no compression)
    lv.setUint16(10, 0, true);
    lv.setUint16(12, 0, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, data.length, true);
    lv.setUint32(22, data.length, true);
    lv.setUint16(26, nameBytes.length, true);
    lv.setUint16(28, 0, true);
    lfh.set(nameBytes, 30);

    localParts.push(lfh, data);

    // Central directory header (46 bytes + name)
    const cdh = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(cdh.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, 0x0800, true); // UTF-8 flag
    cv.setUint16(10, 0, true); // STORE
    cv.setUint16(12, 0, true);
    cv.setUint16(14, 0, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, data.length, true);
    cv.setUint32(24, data.length, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint16(30, 0, true);
    cv.setUint16(32, 0, true);
    cv.setUint16(34, 0, true);
    cv.setUint16(36, 0, true);
    cv.setUint32(38, 0, true);
    cv.setUint32(42, offset, true);
    cdh.set(nameBytes, 46);

    centralParts.push(cdh);
    offset += lfh.length + data.length;
  }

  let centralSize = 0;
  for (const part of centralParts) centralSize += part.length;

  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(4, 0, true);
  ev.setUint16(6, 0, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, offset, true);
  ev.setUint16(20, 0, true);

  const totalSize = offset + centralSize + eocd.length;
  const out = new Uint8Array(totalSize);
  let pos = 0;
  for (const p of localParts) {
    out.set(p, pos);
    pos += p.length;
  }
  for (const p of centralParts) {
    out.set(p, pos);
    pos += p.length;
  }
  out.set(eocd, pos);
  return out;
}

function uint8ArrayToBase64(bytes) {
  const chunkSize = 0x8000;
  const parts = [];
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, i + chunkSize);
    parts.push(String.fromCharCode(...slice));
  }
  return btoa(parts.join(''));
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const humanJitter = () => sleep(120 + Math.floor(Math.random() * 230));

async function runBatchDownload({ images, domain, tabId, asZip }) {
  cancelRequested = false;
  const safeDomain = sanitizeSegment(domain || 'site') || 'site';
  const folderName = `ImageHarvester_${safeDomain}_${getDateStamp()}`;
  const usedNames = new Set();

  resetState({
    status: 'downloading',
    total: images.length,
    completed: 0,
    failed: 0,
    mode: asZip ? 'zip' : 'individual',
    folder: folderName
  });

  if (asZip) {
    const zipEntries = [];

    for (const item of images) {
      if (cancelRequested) break;
      const url = item.url;
      let bytes = null;
      let mimeHint = '';

      if (url.startsWith('data:')) {
        bytes = dataUrlToUint8Array(url);
      } else {
        try {
          const resp = await fetch(url, { cache: 'force-cache' });
          if (resp.ok) {
            mimeHint = resp.headers.get('content-type') || '';
            const buf = await resp.arrayBuffer();
            if (buf.byteLength > 0) bytes = new Uint8Array(buf);
          }
        } catch {
          // Try tab fallback below
        }

        if (!bytes) {
          await humanJitter();
          const fallback = await fetchViaTabFallback(tabId, url);
          if (fallback?.ok && fallback.dataUrl) {
            mimeHint = fallback.mimeType || '';
            bytes = dataUrlToUint8Array(fallback.dataUrl);
          }
        }
      }

      if (bytes && bytes.length > 0) {
        const fileName = buildUniqueFilename(url, usedNames, mimeHint);
        zipEntries.push({ name: `${folderName}/${fileName}`, data: bytes });
        currentState.completed++;
      } else {
        currentState.failed++;
      }
      broadcastState();
    }

    if (cancelRequested) {
      currentState.status = 'cancelled';
      broadcastState();
      return;
    }

    if (zipEntries.length === 0) {
      currentState.status = 'error';
      currentState.errorMessage = 'No se pudo descargar ninguna imagen para el archivo ZIP.';
      broadcastState();
      return;
    }

    currentState.status = 'zipping';
    broadcastState();

    const zipBytes = buildZipUint8Array(zipEntries);
    const zipDataUrl = `data:application/zip;base64,${uint8ArrayToBase64(zipBytes)}`;
    const dlRes = await downloadAndWait(zipDataUrl, `${folderName}.zip`);

    currentState.status = dlRes.ok ? 'done' : 'error';
    if (!dlRes.ok) {
      currentState.errorMessage = dlRes.error || 'Error al guardar el archivo ZIP.';
    }
    broadcastState();
    return;
  }

  // Individual mode: sequential with gentle jitter to avoid rate-limit / bot detection
  for (let idx = 0; idx < images.length; idx++) {
    if (cancelRequested) break;

    const url = images[idx].url;
    const fileName = buildUniqueFilename(url, usedNames);
    const targetPath = `${folderName}/${fileName}`;

    let result = await downloadAndWait(url, targetPath);

    // Fallback: fetch in tab context with cookies & cache-first if direct download failed
    if (!result.ok && !cancelRequested && !url.startsWith('data:')) {
      await humanJitter();
      const fallback = await fetchViaTabFallback(tabId, url);
      if (fallback?.ok && fallback.dataUrl) {
        result = await downloadAndWait(fallback.dataUrl, targetPath);
      }
    }

    if (cancelRequested) break;
    if (result.ok) {
      currentState.completed++;
    } else {
      currentState.failed++;
    }
    broadcastState();

    if (idx < images.length - 1 && !cancelRequested) {
      await humanJitter();
    }
  }

  currentState.status = cancelRequested ? 'cancelled' : 'done';
  broadcastState();
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message?.action === 'GET_STATE') {
    sendResponse({ ok: true, state: currentState });
    return false;
  }

  if (message?.action === 'START_DOWNLOAD') {
    if (currentState.status === 'downloading' || currentState.status === 'zipping') {
      sendResponse({ ok: false, error: 'Ya hay una descarga en curso.' });
      return false;
    }
    runBatchDownload(message.payload).catch((err) => {
      currentState.status = 'error';
      currentState.errorMessage = err?.message || 'Error inesperado en el lote.';
      broadcastState();
    });
    sendResponse({ ok: true });
    return false;
  }

  if (message?.action === 'CANCEL_DOWNLOAD') {
    cancelRequested = true;
    sendResponse({ ok: true });
    return false;
  }

  return false;
});
