# Image Harvester (Chrome / Brave Manifest V3 Extension)

A lightweight **Chromium Manifest V3 browser extension** that scans the active webpage, extracts high-resolution image assets (`<img>`, highest-resolution `srcset` candidates, lazy-loaded attributes, CSS `background-image` URLs, and Shadow DOM nodes), and downloads them locally in batches.

## Components

| File | Role |
| :--- | :--- |
| `manifest.json` | Manifest V3 declaration and permissions (`activeTab`, `scripting`, `downloads`, `storage`) |
| `content.js` | DOM, `srcset`, lazy-loading, CSS background, and Shadow DOM image scanner |
| `background.js` | Service worker coordinating deduplication and batch downloads |
| `popup.html` / `popup.js` | User interface for reviewing and triggering downloads |

## Tech Stack
- JavaScript (ES6+), HTML5, CSS3, Chrome Extensions API (**Manifest V3**)

## Load Unpacked (Chrome / Brave / Edge)
1. Open `chrome://extensions` (or `brave://extensions`).
2. Enable **Developer mode**.
3. Click **Load unpacked** and select this repository folder.

## Author
**Esteban Garnica Mateus** — Physicist · Junior Data Analyst & Process Automation  
[Portfolio](https://estebangarnicamateus.github.io/) · [LinkedIn](https://www.linkedin.com/in/esteban-garnica-mateus/) · [GitHub](https://github.com/EstebanGarnicaMateus)
