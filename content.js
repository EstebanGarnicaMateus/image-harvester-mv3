(() => {
  if (window.__imageHarvesterInjected) return;
  window.__imageHarvesterInjected = true;

  const MIN_DIMENSION = 50;
  const LAZY_ATTRS = [
    'data-hi-res-src',
    'data-full-src',
    'data-original',
    'data-src',
    'data-lazy-src',
    'data-url'
  ];
  const RESIZE_QUERY_PARAMS = new Set([
    'w', 'h', 'width', 'height', 'size', 'resize', 'quality', 'q', 'fit', 'dpr', 'auto', 'format'
  ]);

  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  function isPlaceholderUrl(url) {
    if (!url) return true;
    const trimmed = url.trim();
    if (!trimmed || trimmed === 'about:blank') return true;
    if (trimmed.startsWith('data:image/svg+xml') && trimmed.length < 300) return true;
    if (trimmed.startsWith('data:image/gif;base64,R0lGOD')) return true;
    return false;
  }

  function resolveUrl(raw) {
    if (!raw) return null;
    const trimmed = raw.trim();
    if (!trimmed || trimmed.startsWith('javascript:') || trimmed === 'about:blank') return null;
    try {
      const parsed = new URL(trimmed, document.baseURI);
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:' || parsed.protocol === 'data:' || parsed.protocol === 'blob:') {
        return parsed.href;
      }
      return null;
    } catch {
      return null;
    }
  }

  /**
   * Parses a srcset string and returns only the highest-resolution candidate.
   */
  function pickHighestSrcsetCandidate(srcset) {
    if (!srcset || typeof srcset !== 'string') return null;
    // Split on commas that are followed by whitespace + non-comma URL + optional descriptor
    const parts = srcset.split(/,\s+(?=[^\s,])/);
    let best = null;

    for (const part of parts) {
      const tokens = part.trim().split(/\s+/);
      if (!tokens[0]) continue;
      const url = resolveUrl(tokens[0]);
      if (!url || isPlaceholderUrl(url)) continue;

      let score = 1;
      const desc = tokens[1] || '';
      if (desc.endsWith('w')) {
        const w = parseFloat(desc);
        if (!Number.isNaN(w)) score = w;
      } else if (desc.endsWith('x')) {
        const x = parseFloat(desc);
        if (!Number.isNaN(x)) score = x * 1000;
      }

      if (!best || score > best.score) {
        best = { url, score };
      }
    }
    return best;
  }

  /**
   * Canonical key for deduplicating resized variants of the same image.
   */
  function getCanonicalKey(url) {
    if (url.startsWith('data:') || url.startsWith('blob:')) return url;
    try {
      const u = new URL(url);
      const kept = new URLSearchParams();
      for (const [k, v] of u.searchParams.entries()) {
        if (!RESIZE_QUERY_PARAMS.has(k.toLowerCase())) {
          kept.append(k, v);
        }
      }
      kept.sort();
      const qs = kept.toString();
      return `${u.origin}${u.pathname}${qs ? '?' + qs : ''}`;
    } catch {
      return url;
    }
  }

  function extractCssUrls(bgValue) {
    if (!bgValue || bgValue === 'none') return [];
    const urls = [];
    const regex = /url\(\s*(?:(['"])(.*?)\1|([^)\s]+))\s*\)/gi;
    let match;
    while ((match = regex.exec(bgValue)) !== null) {
      const raw = match[2] ?? match[3];
      const resolved = resolveUrl(raw);
      if (resolved && !isPlaceholderUrl(resolved)) {
        urls.push(resolved);
      }
    }
    return urls;
  }

  /**
   * Recursively collects all elements including those inside open Shadow DOMs.
   */
  function collectAllElements(root, out = []) {
    const nodes = root.querySelectorAll('*');
    for (const el of nodes) {
      out.push(el);
      if (el.shadowRoot) {
        collectAllElements(el.shadowRoot, out);
      }
    }
    return out;
  }

  function estimateUrlResolutionScore(url, width, height) {
    let score = (width > 0 && height > 0) ? width * height : 0;
    try {
      const u = new URL(url);
      const wParam = parseInt(u.searchParams.get('w') || u.searchParams.get('width') || '0', 10);
      if (wParam > 0) score = Math.max(score, wParam * wParam);
    } catch {
      // ignore
    }
    return score;
  }

  function scanDomImages() {
    const candidates = new Map(); // canonicalKey -> { url, score, width, height }
    const elements = collectAllElements(document);

    const registerCandidate = (url, width, height, explicitScore = 0) => {
      if (!url || isPlaceholderUrl(url)) return;
      if (width > 0 && height > 0 && (width < MIN_DIMENSION || height < MIN_DIMENSION)) {
        return;
      }
      const key = getCanonicalKey(url);
      const score = Math.max(explicitScore, estimateUrlResolutionScore(url, width, height));
      const existing = candidates.get(key);
      if (!existing || score > existing.score) {
        candidates.set(key, { url, score, width, height });
      }
    };

    for (const el of elements) {
      const tag = el.tagName;

      if (tag === 'IMG') {
        const rect = el.getBoundingClientRect();
        const natW = el.naturalWidth || 0;
        const natH = el.naturalHeight || 0;
        const w = natW > 0 ? natW : Math.round(rect.width);
        const h = natH > 0 ? natH : Math.round(rect.height);

        // Skip explicitly tiny images
        if (w > 0 && h > 0 && (w < MIN_DIMENSION || h < MIN_DIMENSION)) {
          continue;
        }

        // 1. Check <picture> <source srcset> and <img srcset> (pick ONLY highest resolution)
        let bestSrcset = null;
        if (el.parentElement && el.parentElement.tagName === 'PICTURE') {
          const sources = el.parentElement.querySelectorAll('source');
          for (const srcEl of sources) {
            const candidate = pickHighestSrcsetCandidate(
              srcEl.getAttribute('srcset') || srcEl.getAttribute('data-srcset')
            );
            if (candidate && (!bestSrcset || candidate.score > bestSrcset.score)) {
              bestSrcset = candidate;
            }
          }
        }
        const imgSrcset = pickHighestSrcsetCandidate(
          el.getAttribute('srcset') || el.getAttribute('data-srcset')
        );
        if (imgSrcset && (!bestSrcset || imgSrcset.score > bestSrcset.score)) {
          bestSrcset = imgSrcset;
        }

        if (bestSrcset) {
          registerCandidate(bestSrcset.url, w, h, bestSrcset.score);
          continue; // Discard smaller variants of this same <img>
        }

        // 2. Check lazy-loading attributes first if src is missing/placeholder
        let chosenUrl = null;
        for (const attr of LAZY_ATTRS) {
          const val = el.getAttribute(attr);
          const resolved = resolveUrl(val);
          if (resolved && !isPlaceholderUrl(resolved)) {
            chosenUrl = resolved;
            break;
          }
        }

        // 3. Fallback to currentSrc / src
        if (!chosenUrl) {
          const fallback = resolveUrl(el.currentSrc || el.getAttribute('src'));
          if (fallback && !isPlaceholderUrl(fallback)) {
            chosenUrl = fallback;
          }
        }

        if (chosenUrl) {
          registerCandidate(chosenUrl, w, h);
        }
      }

      // 4. CSS background-image (element + ::before + ::after)
      const rect = el.getBoundingClientRect();
      const tooSmallBox = rect.width > 0 && rect.height > 0 && (rect.width < MIN_DIMENSION || rect.height < MIN_DIMENSION);
      if (!tooSmallBox) {
        const pseudoList = [null, '::before', '::after'];
        for (const pseudo of pseudoList) {
          const style = getComputedStyle(el, pseudo);
          if (!style || !style.backgroundImage || style.backgroundImage === 'none') continue;
          const bgUrls = extractCssUrls(style.backgroundImage);
          for (const bgUrl of bgUrls) {
            registerCandidate(bgUrl, Math.round(rect.width), Math.round(rect.height));
          }
        }
      }
    }

    return candidates;
  }

  async function humanLikeScroll(maxSteps = 20) {
    const originalX = window.scrollX;
    const originalY = window.scrollY;
    let currentY = window.scrollY;

    for (let i = 0; i < maxSteps; i++) {
      const maxScroll = Math.max(
        document.documentElement.scrollHeight,
        document.body ? document.body.scrollHeight : 0
      ) - window.innerHeight;

      if (currentY >= maxScroll) break;
      const step = Math.round(window.innerHeight * (0.65 + Math.random() * 0.3));
      currentY = Math.min(currentY + step, maxScroll);
      window.scrollTo({ top: currentY, behavior: 'smooth' });
      await sleep(220 + Math.floor(Math.random() * 220));
    }

    await sleep(300 + Math.floor(Math.random() * 200));
    window.scrollTo({ top: originalY, left: originalX, behavior: 'smooth' });
    await sleep(250);
  }

  async function scanPageImages(autoScroll = false) {
    if (autoScroll) {
      await humanLikeScroll(20);
    }

    const merged = scanDomImages();

    return {
      domain: location.hostname || 'local',
      images: Array.from(merged.values()).map((item) => ({
        url: item.url,
        score: item.score
      }))
    };
  }

  async function fetchImageAsDataUrl(url) {
    try {
      const response = await fetch(url, {
        credentials: 'include',
        cache: 'force-cache'
      });
      if (!response.ok) {
        return { ok: false, error: `HTTP ${response.status}` };
      }
      const blob = await response.blob();
      if (!blob || blob.size === 0) {
        return { ok: false, error: 'Empty blob' };
      }
      const dataUrl = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onloadend = () => resolve(reader.result);
        reader.onerror = () => reject(new Error('FileReader error'));
        reader.readAsDataURL(blob);
      });
      return { ok: true, dataUrl, mimeType: blob.type || '' };
    } catch (err) {
      return { ok: false, error: err?.message || 'Fetch failed' };
    }
  }

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (message?.action === 'scan') {
      scanPageImages(Boolean(message.autoScroll))
        .then((result) => sendResponse({ ok: true, ...result }))
        .catch((err) => sendResponse({ ok: false, error: err?.message || 'Scan failed' }));
      return true;
    }

    if (message?.action === 'fetchImageAsDataUrl') {
      fetchImageAsDataUrl(message.url)
        .then((res) => sendResponse(res))
        .catch((err) => sendResponse({ ok: false, error: err?.message || 'Fetch failed' }));
      return true;
    }

    return false;
  });
})();
