# Image Harvester (Chrome / Brave Manifest V3 Extension)

A lightweight **Chromium Manifest V3 browser extension** that scans the active webpage, extracts high-resolution image assets (`<img>`, `srcset` highest-resolution candidates, and CSS `background-image` URLs), and batch-downloads them into a single folder.

## Key Features
- **Manifest V3 Architecture:** Clean separation between `content.js` (DOM/CSS extraction), `background.js` (download orchestration service worker), and `popup.html` / `popup.js` (user controls).
- **Smart Resolution Extraction:** Parses `srcset` descriptors to pick the largest available original image URL instead of low-res thumbnails.
- **Batch Downloading:** Deduplicates URLs and saves results cleanly inside a single Downloads subfolder.

## Tech Stack
- JavaScript (ES6+), HTML5, CSS3, Chrome Extensions API (**Manifest V3**)

## Load Unpacked (Chrome / Brave / Edge)
1. Open `chrome://extensions` (or `brave://extensions`).
2. Enable **Developer mode**.
3. Click **Load unpacked** and select this repository folder.

## Author
**Esteban Garnica Mateus** — Physicist | Process Automation Specialist & Data Analyst  
[LinkedIn](https://www.linkedin.com/in/esteban-garnica-mateus/) · [GitHub](https://github.com/EstebanGarnicaMateus)
