import "./style.css";
import { cloneRecipe, isRuntimeSettings, nextStoredResultName, parseRecipe, pushHistory, type Recipe } from "./editor-state";
import { autoWhiteBalance, neutralWhiteBalance } from "./white-balance";
import * as lightroom from "./lightroom";
import { exportScale, isWebKitUserAgent, rawPreviewPolicy, safeExportMegapixels } from "./runtime";
import type { EngineRequests, EngineRequestType, EngineResponse, EngineResults, Inspection } from "./engine-contract";
import { serializeSettings, settingStep } from "./settings-contract";

type QueueItem = {
  id: string;
  file: File;
  url: string;
  inspection?: Inspection;
  error?: string;
  safeSizeApproved?: boolean;
  processedUrl?: string;
  retiredProcessedUrl?: string;
  result?: { storedAs: string; downloadAs: string; mime: string };
  /** Set once the result has been handed to a download; the stored file outlives it. */
  saved?: boolean;
  recipe?: Recipe;
  rotation: number;
  zoom: number;
  panX: number;
  panY: number;
  sourceBytes?: ArrayBuffer;
  previewPreservesMetadata?: boolean;
};

const app = document.querySelector<HTMLElement>("#app")!;
app.innerHTML = `
  <header class="topbar">
    <a class="brand" href="/" aria-label="Spektra Mobile home"><span class="mark">S</span><span>Spektra <i>Mobile</i></span><small id="product-version">v…</small></a>
    <div class="engine-state" id="engine-state" role="status"><span></span>Starting local engine</div>
    <div class="top-actions"><label class="quiet add-files">Open more<input id="add-input" type="file" multiple accept="image/*,.dng,.cr2,.cr3,.nef,.nrw,.arw,.raf,.orf,.rw2,.pef,.srw,.x3f,.iiq,.3fr" /></label><button class="quiet" id="undo" type="button" disabled>Undo</button><button class="quiet" id="rotate" type="button" disabled>Rotate</button><button class="quiet" id="reset-view" type="button" disabled>Reset view</button><button class="quiet" id="compare" type="button" disabled>Show original</button></div>
  </header>
  <section class="workspace">
    <div class="stage" id="drop-zone">
      <div class="empty-state" id="empty-state">
        <span class="aperture" aria-hidden="true">✦</span>
        <h1 data-i18n="title">Bring your negatives to life.</h1>
        <p data-i18n="intro">RAW development and a complete film → print → scan simulation. Your photos stay on this device.</p>
        <div class="picker-actions">
          <label class="primary-button"><span data-i18n="openPhotos">Open photos</span><input id="photo-input" type="file" multiple accept="image/*" /></label>
          <button class="primary-button" id="camera-open" type="button" data-i18n="takePhoto">Take photo</button>
          <label class="primary-button secondary-button" id="open-label"><span data-i18n="openRaw">Open RAW files</span><input id="file-input" type="file" multiple accept=".dng,.cr2,.cr3,.nef,.nrw,.arw,.raf,.orf,.rw2,.pef,.srw,.x3f,.iiq,.3fr" /></label>
        </div>
        <small>RAW · JPEG · PNG · TIFF<br />For Apple ProRAW, shoot with RAW enabled in Camera, then choose it from Photos.</small>
      </div>
      <dialog class="camera-dialog" id="camera-dialog">
        <video id="camera-preview" autoplay playsinline muted></video>
        <div><button class="primary-button" id="camera-capture" type="button">Use photo</button><button class="quiet visible-quiet" id="camera-cancel" type="button">Cancel</button></div>
      </dialog>
      <figure class="preview" id="preview" hidden>
        <img id="preview-image" alt="Current photo preview" />
        <div id="preview-status" role="status"></div>
        <div class="preview-meta" id="preview-meta" role="status"></div>
      </figure>
    </div>
    <aside class="controls" aria-label="Film controls">
      <select class="language-picker" id="language" aria-label="Language"><option value="en">English</option><option value="zh-Hant">繁體中文</option></select>
      <div class="mode-switch" role="group" aria-label="Export quality">
        <button type="button" data-mode="reference" data-i18n="reference" aria-pressed="false">Reference Quality</button>
        <button type="button" data-mode="fast" data-i18n="fast" aria-pressed="true">Fast GPU</button>
      </div>
      <section>
        <p class="eyebrow">Negative</p>
        <label>Film stock<select id="film-stock">
          <optgroup label="Kodak">
            <option value="kodak_portra_160">Portra 160</option>
            <option value="kodak_portra_400" selected>Portra 400</option>
            <option value="kodak_portra_800">Portra 800</option>
            <option value="kodak_portra_800_push1">Portra 800 — Push 1</option>
            <option value="kodak_portra_800_push2">Portra 800 — Push 2</option>
            <option value="kodak_gold_200">Gold 200</option>
            <option value="kodak_ultramax_400">Ultramax 400</option>
            <option value="kodak_ektar_100">Ektar 100</option>
            <option value="kodak_vision3_50d">Vision3 50D</option>
            <option value="kodak_vision3_200t">Vision3 200T</option>
            <option value="kodak_vision3_250d">Vision3 250D</option>
            <option value="kodak_vision3_500t">Vision3 500T</option>
            <option value="kodak_verita_200d">Verita 200D</option>
            <option value="kodak_doublex">Double-X 5222 (B&amp;W)</option>
            <option value="kodak_ektachrome_100" data-scan-target="film">Ektachrome 100 (reversal)</option>
            <option value="kodak_kodachrome_64" data-scan-target="film">Kodachrome 64 (reversal)</option>
            <option value="kodak_trix" data-scan-target="film">Tri-X 7266 (B&amp;W reversal)</option>
          </optgroup>
          <optgroup label="Fujifilm">
            <option value="fujifilm_c200">C200</option>
            <option value="fujifilm_xtra_400">X-Tra 400</option>
            <option value="fujifilm_pro_400h">Pro 400H</option>
            <option value="fujifilm_provia_100f" data-scan-target="film">Provia 100F (reversal)</option>
            <option value="fujifilm_velvia_100" data-scan-target="film">Velvia 100 (reversal)</option>
          </optgroup>
        </select></label>
        <label class="range-label"><span><b id="exposure-label">Exposure compensation</b><output id="exposure-output">0.0 EV</output></span><input id="exposure" type="range" min="-3" max="3" step="0.1" value="0" /></label>
      </section>
      <section>
        <p class="eyebrow">Print</p>
        <label>Print stock<select id="print-stock">
          <option value="none">None — scan film directly</option>
          <optgroup label="Kodak">
            <option value="kodak_portra_endura" selected>Professional Portra Endura</option>
            <option value="kodak_supra_endura">Professional Supra Endura</option>
            <option value="kodak_ultra_endura">Professional Ultra Endura</option>
            <option value="kodak_endura_premier">Professional Endura Premier</option>
            <option value="kodak_ektacolor_edge">Ektacolor Edge</option>
            <option value="kodak_2383">Vision 2383 Print Film</option>
            <option value="kodak_2393">Vision Premier 2393 Print Film</option>
            <option value="kodak_2302">2302 B&amp;W Print Film</option>
          </optgroup>
          <optgroup label="Fujifilm">
            <option value="fujifilm_crystal_archive_typeii">Crystal Archive Type II</option>
          </optgroup>
        </select></label>
        <label class="range-label"><span>Warmth <output id="warmth-output">0</output></span><input id="warmth" type="range" min="-100" max="100" value="0" /></label>
        <label class="range-label"><span>Print exposure <output>0.0 EV</output></span><input class="adjustment-control" id="print-exposure" type="range" min="-3" max="3" step="0.1" value="0" /></label>
        <label class="range-label"><span>Print contrast <output>0</output></span><input class="adjustment-control" id="print-contrast" type="range" min="-100" max="100" value="0" /></label>
      </section>
      <details>
        <summary>Advanced controls</summary>
        <p class="eyebrow">Light</p>
        <label>White balance<select id="white-balance-mode"><option value="as-shot">As Shot</option><option value="auto">Auto</option><option value="picker">Pick neutral point</option><option value="manual">Manual</option></select></label>
        <label>RAW white balance<select id="raw-white-balance"><option value="camera">Camera As Shot</option><option value="uncorrected">Uncorrected</option></select></label>
        <label>RAW demosaic<select id="raw-demosaic"><option value="ppg">PPG quality</option><option value="superpixel">Superpixel fast</option></select></label>
        <button class="quiet visible-quiet white-balance-picker" id="white-balance-picker" type="button" aria-pressed="false">Pick neutral point</button>
        <label class="range-label"><span>Temperature <output>0</output></span><input class="adjustment-control" id="temperature" type="range" min="-100" max="100" value="0" /></label>
        <label class="range-label"><span>Tint <output>0</output></span><input class="adjustment-control" id="tint" type="range" min="-100" max="100" value="0" /></label>
        <label class="range-label"><span>Contrast <output>0</output></span><input class="adjustment-control" id="contrast" type="range" min="-100" max="100" value="0" /></label>
        <label class="range-label"><span>Highlights <output>0</output></span><input class="adjustment-control" id="highlights" type="range" min="-100" max="100" value="0" /></label>
        <label class="range-label"><span>Shadows <output>0</output></span><input class="adjustment-control" id="shadows" type="range" min="-100" max="100" value="0" /></label>
        <label class="range-label"><span>Whites <output>0</output></span><input class="adjustment-control" id="whites" type="range" min="-100" max="100" value="0" /></label>
        <label class="range-label"><span>Blacks <output>0</output></span><input class="adjustment-control" id="blacks" type="range" min="-100" max="100" value="0" /></label>
        <label class="range-label"><span>Saturation <output>0</output></span><input class="adjustment-control" id="saturation" type="range" min="-100" max="100" value="0" /></label>
        <label class="range-label"><span>Vibrance <output>0</output></span><input class="adjustment-control" id="vibrance" type="range" min="-100" max="100" value="0" /></label>
        <label class="range-label"><span>Clarity <output>0</output></span><input class="adjustment-control" id="clarity" type="range" min="-100" max="100" value="0" /></label>
        <label class="range-label"><span>Dehaze <output>0</output></span><input class="adjustment-control" id="dehaze" type="range" min="-100" max="100" value="0" /></label>
        <p class="eyebrow">Film effects</p>
        <label class="check-label"><input id="auto-exposure" type="checkbox" checked /> Auto exposure</label>
        <label>Scan target<select id="scan-target"><option value="print">Printed paper</option><option value="film">Film negative</option></select></label>
        <label>Output colour<select id="output-colour"><option value="sRGB">sRGB</option><option value="ProPhoto RGB">ProPhoto RGB</option><option value="Rec. 2020">Rec. 2020</option><option value="ACES2065-1">ACES2065-1</option></select></label>
        <label class="check-label"><input id="gamut-lightness-active" type="checkbox" checked /> Gamut lightness compression</label>
        <label class="range-label"><span>Lightness threshold <output>0.7</output></span><input class="adjustment-control" id="gamut-lightness-threshold" type="range" min="0" max="1" step="0.01" value="0.7" /></label>
        <label class="range-label"><span>Lightness limit <output>1</output></span><input class="adjustment-control" id="gamut-lightness-limit" type="range" min="0" max="2" step="0.01" value="1" /></label>
        <label class="range-label"><span>Lightness power <output>2.2</output></span><input class="adjustment-control" id="gamut-lightness-power" type="range" min="0.1" max="5" step="0.1" value="2.2" /></label>
        <label class="range-label"><span>Grain <output>100%</output></span><input id="grain" type="range" min="0" max="200" value="100" /></label>
        <label class="range-label"><span>Halation <output>100%</output></span><input id="halation" type="range" min="0" max="200" value="100" /></label>
        <label class="range-label"><span>Halation size <output>100%</output></span><input class="adjustment-control" id="halation-size" type="range" min="25" max="300" value="100" /></label>
        <label class="range-label"><span>Light scatter <output>100%</output></span><input class="adjustment-control" id="scatter" type="range" min="0" max="200" value="100" /></label>
        <label class="range-label"><span>Scatter size <output>100%</output></span><input class="adjustment-control" id="scatter-size" type="range" min="25" max="300" value="100" /></label>
        <label class="range-label"><span>Highlight boost <output>0.0 EV</output></span><input class="adjustment-control" id="halation-highlight-boost" type="range" min="0" max="3" step="0.1" value="0" /></label>
        <label class="range-label"><span>Sharpness <output>70%</output></span><input id="sharpness" type="range" min="0" max="200" value="70" /></label>
        <p class="eyebrow">Composition</p>
        <label class="range-label"><span>Straighten <output>0.0°</output></span><input class="adjustment-control" id="straighten" type="range" min="-45" max="45" step="0.1" value="0" /></label>
        <label>Crop preset<select class="adjustment-control" id="crop-aspect"><option value="original">Original</option><option value="1:1">Square · Instagram</option><option value="4:5">4:5 portrait · Instagram</option><option value="5:4">5:4 landscape · Instagram</option><option value="3:2">3:2 landscape</option><option value="2:3">2:3 portrait</option><option value="16:9">16:9 landscape</option></select></label>
        <label class="range-label"><span>Crop size <output>100%</output></span><input class="adjustment-control" id="crop-scale" type="range" min="10" max="100" value="100" /></label>
        <label class="range-label"><span>Crop horizontal <output>0</output></span><input class="adjustment-control" id="crop-x" type="range" min="-100" max="100" value="0" /></label>
        <label class="range-label"><span>Crop vertical <output>0</output></span><input class="adjustment-control" id="crop-y" type="range" min="-100" max="100" value="0" /></label>
        <label class="range-label"><span>White border <output>0%</output></span><input class="adjustment-control" id="border" type="range" min="0" max="40" value="0" /></label>
        <p class="eyebrow">Post-crop vignette</p>
        <label class="range-label"><span>Amount <output>0</output></span><input class="adjustment-control" id="vignette-amount" type="range" min="-100" max="100" value="0" /></label>
        <label class="range-label"><span>Midpoint <output>50</output></span><input class="adjustment-control" id="vignette-midpoint" type="range" min="0" max="100" value="50" /></label>
        <label class="range-label"><span>Roundness <output>0</output></span><input class="adjustment-control" id="vignette-roundness" type="range" min="-100" max="100" value="0" /></label>
        <label class="range-label"><span>Feather <output>50</output></span><input class="adjustment-control" id="vignette-feather" type="range" min="0" max="100" value="50" /></label>
        <label class="range-label"><span>Highlights <output>0</output></span><input class="adjustment-control" id="vignette-highlights" type="range" min="0" max="100" value="0" /></label>
        <label>Apply adjustments<select id="adjustment-scope"><option value="all">All photos</option><option value="photo">This photo only</option></select></label>
        <details class="expert"><summary>Super advanced</summary><div id="super-advanced"></div></details>
        <div class="recipe-tools"><input id="recipe-name" type="text" value="My recipe" aria-label="Recipe name" /><button class="quiet visible-quiet" id="save-recipe" type="button">Save recipe</button><select id="saved-recipes" aria-label="Saved recipes"><option value="">Saved recipes…</option></select><button class="quiet visible-quiet" id="export-recipe" type="button">Export recipe</button><label class="quiet visible-quiet import-recipe">Import recipe<input id="import-recipe" type="file" accept="application/json,.json" /></label></div>
      </details>
      <label class="output-format"><span data-i18n="outputFormat">Output format</span><select id="output-format"><option value="tiff">16-bit TIFF</option><option value="jpeg">JPEG</option><option value="png">PNG</option></select></label>
      <label class="range-label" id="quality-label" hidden><span>JPEG quality <output>95%</output></span><input id="jpeg-quality" type="range" min="1" max="100" value="95" /></label>
      <button class="export-button" id="export" type="button" disabled>Export with Fast GPU</button>
      <button class="quiet batch-button" id="cancel-export" type="button" hidden>Cancel current export</button>
      <div class="batch-progress" id="export-progress" hidden>
        <div><span id="export-label">Preparing export…</span><strong id="export-percent">0%</strong></div>
        <progress id="export-meter" aria-label="Export progress" value="0" max="100"></progress>
      </div>
      <button class="quiet batch-button" id="export-queue" type="button" disabled>Export safe queue</button>
      <div class="batch-progress" id="batch-progress" hidden>
        <div><span id="batch-label">Preparing queue…</span><button class="quiet" id="cancel-batch" type="button">Stop after current</button></div>
        <progress id="batch-meter" value="0" max="1"></progress>
      </div>
      <section id="lightroom-panel" hidden>
        <p class="eyebrow">Lightroom</p>
        <button class="quiet batch-button" id="lightroom-signin" type="button">Connect Lightroom</button>
        <div id="lightroom-signed-in" hidden>
          <label>Album<select id="lightroom-album"><option value="">All photos (no album)</option></select></label>
          <div class="recipe-tools">
            <input id="lightroom-new-album" type="text" placeholder="New album name" aria-label="New album name" />
            <button class="quiet visible-quiet" id="lightroom-create-album" type="button">Create</button>
          </div>
          <button class="quiet batch-button" id="lightroom-upload-queue" type="button" disabled>Save finished photos to Lightroom</button>
          <button class="quiet visible-quiet" id="lightroom-signout" type="button">Disconnect</button>
        </div>
      </section>
      <p class="privacy">Files, processing, and temporary results stay on this device.</p>
    </aside>
  </section>
  <footer class="queue" id="queue" aria-label="Photo queue"></footer>
  <footer class="credits">
    Built from
    <a href="https://github.com/andreavolpato/spektrafilm" target="_blank" rel="noreferrer">Spektrafilm</a>,
    <a href="https://github.com/turbasvin/spektrafilm-rs" target="_blank" rel="noreferrer">spektrafilm-rs</a>, and
    <a href="https://github.com/mattyv/spektrafilm-web" target="_blank" rel="noreferrer">Spektra Mobile</a>.
    <a href="/third-party-notices.txt">Third-party notices</a>.
  </footer>
  <div class="toast" id="toast" role="status" aria-live="polite"></div>
`;

type Language = "en" | "zh-Hant";
const translations = {
  en: {
    title: "Bring your negatives to life.",
    intro: "RAW development and a complete film → print → scan simulation. Your photos stay on this device.",
    openPhotos: "Open photos",
    takePhoto: "Take photo",
    openRaw: "Open RAW files",
    reference: "Reference Quality",
    fast: "Fast GPU",
    outputFormat: "Output format",
  },
  "zh-Hant": {
    title: "讓底片重現生命。",
    intro: "RAW 顯影，完整模擬底片 → 相紙 → 掃描。照片只會留在此裝置。",
    openPhotos: "開啟照片",
    takePhoto: "拍攝照片",
    openRaw: "開啟 RAW 檔案",
    reference: "參考品質",
    fast: "快速 GPU",
    outputFormat: "輸出格式",
  },
} as const;

const chineseLabels: Record<string, string> = {
  "Open more": "開啟更多",
  "Open photos": "開啟照片",
  "Open RAW files": "開啟 RAW 檔案",
  Undo: "復原",
  Rotate: "旋轉",
  "Reset view": "重設檢視",
  "Use photo": "使用照片",
  Cancel: "取消",
  "Pick neutral point": "選取中性點",
  "Save recipe": "儲存配方",
  "Export recipe": "匯出配方",
  "Export with Fast GPU": "使用快速 GPU 匯出",
  "Export reference quality": "以參考品質匯出",
  "Processing full pipeline…": "正在處理完整流程…",
  "Cancel current export": "取消目前匯出",
  "Export safe queue": "匯出安全佇列",
  "Stop after current": "完成目前項目後停止",
  "Connect Lightroom": "連接 Lightroom",
  Create: "建立",
  "Save finished photos to Lightroom": "將完成照片儲存到 Lightroom",
  Disconnect: "中斷連接",
  Save: "儲存",
  Share: "分享",
  Remove: "移除",
  "Show original": "顯示原圖",
  "Show edits": "顯示效果",
  "Updating…": "更新中…",
  "Rendering preview on CPU…": "正在使用 CPU 渲染預覽…",
  "Automatic safe size": "自動使用安全尺寸",
  "Use safe": "使用安全尺寸",
  Negative: "底片",
  "Film stock": "底片種類",
  "Exposure compensation": "曝光補償",
  Exposure: "曝光",
  Print: "相紙",
  "Print stock": "相紙種類",
  Warmth: "色溫",
  "Print exposure": "相紙曝光",
  "Print contrast": "相紙對比",
  "Advanced controls": "進階控制",
  Light: "光線",
  "White balance": "白平衡",
  "RAW white balance": "RAW 白平衡",
  "RAW demosaic": "RAW 去馬賽克",
  Temperature: "溫度",
  Tint: "色調",
  Contrast: "對比",
  Highlights: "高光",
  Shadows: "陰影",
  Whites: "白色",
  Blacks: "黑色",
  Saturation: "飽和度",
  Vibrance: "自然飽和度",
  Clarity: "清晰度",
  Dehaze: "去霧",
  "Film effects": "底片效果",
  "Auto exposure": "自動曝光",
  "Scan target": "掃描目標",
  "Output colour": "輸出色彩",
  "Gamut lightness compression": "色域亮度壓縮",
  "Lightness threshold": "亮度閾值",
  "Lightness limit": "亮度上限",
  "Lightness power": "亮度強度",
  Grain: "顆粒",
  Halation: "光暈",
  "Halation size": "光暈大小",
  "Light scatter": "光線散射",
  "Scatter size": "散射大小",
  "Highlight boost": "高光增強",
  Sharpness: "銳利度",
  Composition: "構圖",
  Straighten: "校正水平",
  "Crop preset": "裁切預設",
  "Crop size": "裁切大小",
  "Crop horizontal": "水平裁切",
  "Crop vertical": "垂直裁切",
  "White border": "白色邊框",
  "Post-crop vignette": "裁切後暈影",
  Amount: "暈影量",
  Midpoint: "中點",
  Roundness: "圓度",
  Feather: "羽化",
  "Apply adjustments": "套用調整",
  "Super advanced": "專業進階",
  "Import recipe": "匯入配方",
  "Output format": "輸出格式",
  "JPEG quality": "JPEG 品質",
  Album: "相簿",
};

const originalLabelText = new WeakMap<Text, string>();
function translateLabels(language: Language) {
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      const parent = (node as Text).parentElement;
      return node.textContent?.trim() && parent?.closest("label, summary, .eyebrow, button") && !parent.closest("select, option, output")
        ? NodeFilter.FILTER_ACCEPT
        : NodeFilter.FILTER_REJECT;
    },
  });
  const nodes: Text[] = [];
  while (walker.nextNode()) nodes.push(walker.currentNode as Text);
  for (const node of nodes) {
    const original = originalLabelText.get(node) ?? node.data.trim();
    originalLabelText.set(node, original);
    const text = language === "zh-Hant" ? chineseLabels[original] ?? original : original;
    node.data = node.data.replace(node.data.trim(), text);
  }
}

function labelText(text: string) {
  return document.documentElement.lang === "zh-Hant" ? chineseLabels[text] ?? text : text;
}

const languageSelect = document.querySelector<HTMLSelectElement>("#language")!;
function applyLanguage(language: Language) {
  document.documentElement.lang = language;
  languageSelect.value = language;
  translateLabels(language);
  for (const [key, text] of Object.entries(translations[language])) {
    document.querySelectorAll<HTMLElement>(`[data-i18n="${key}"]`).forEach((element) => element.textContent = text);
  }
}

applyLanguage(localStorage.getItem("spektra-language") === "zh-Hant" ? "zh-Hant" : "en");
languageSelect.addEventListener("change", () => {
  const language = languageSelect.value === "zh-Hant" ? "zh-Hant" : "en";
  localStorage.setItem("spektra-language", language);
  applyLanguage(language);
});

let requestId = 0;
const pending = new Map<number, { resolve: (value: unknown) => void; reject: (error: Error) => void }>();

function stopEngine(message: string) {
  for (const request of pending.values()) request.reject(new Error(message));
  pending.clear();
  engineReady = false;
  state.classList.add("error");
  state.lastChild!.textContent = "Engine stopped — reload to recover";
  setEditingDisabled(true);
  const selected = queue.find((item) => item.id === selectedId);
  if (selected) renderSelected(selected);
  renderQueue();
}

function createWorker() {
  const instance = new Worker(new URL("./engine-worker.ts", import.meta.url), { type: "module" });
  instance.onmessage = ({ data }: MessageEvent<EngineResponse>) => {
    const request = pending.get(data.id);
    if (!request) return;
    pending.delete(data.id);
    data.ok ? request.resolve(data.value) : request.reject(new Error(data.error));
  };
  instance.onerror = (event) => {
    if (instance === worker) stopEngine(event.message || "Processing worker stopped");
  };
  instance.onmessageerror = () => {
    if (instance === worker) stopEngine("Worker message failed");
  };
  return instance;
}

let worker = createWorker();

function askEngine<K extends EngineRequestType>(
  message: { type: K } & EngineRequests[K],
  transfer: Transferable[] = [],
): Promise<EngineResults[K]> {
  const id = ++requestId;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve: resolve as (value: unknown) => void, reject });
    worker.postMessage({ id, ...message }, transfer);
  });
}

const state = document.querySelector<HTMLElement>("#engine-state")!;
const productVersion = document.querySelector<HTMLElement>("#product-version")!;
const input = document.querySelector<HTMLInputElement>("#file-input")!;
const photoInput = document.querySelector<HTMLInputElement>("#photo-input")!;
const cameraOpen = document.querySelector<HTMLButtonElement>("#camera-open")!;
const cameraDialog = document.querySelector<HTMLDialogElement>("#camera-dialog")!;
const cameraPreview = document.querySelector<HTMLVideoElement>("#camera-preview")!;
const cameraCapture = document.querySelector<HTMLButtonElement>("#camera-capture")!;
const cameraCancel = document.querySelector<HTMLButtonElement>("#camera-cancel")!;
const addInput = document.querySelector<HTMLInputElement>("#add-input")!;
const preview = document.querySelector<HTMLElement>("#preview")!;
const previewImage = document.querySelector<HTMLImageElement>("#preview-image")!;
const previewStatus = document.querySelector<HTMLElement>("#preview-status")!;
const previewMeta = document.querySelector<HTMLElement>("#preview-meta")!;
const empty = document.querySelector<HTMLElement>("#empty-state")!;
const queueElement = document.querySelector<HTMLElement>("#queue")!;
const exportButton = document.querySelector<HTMLButtonElement>("#export")!;
const exportProgress = document.querySelector<HTMLElement>("#export-progress")!;
const exportLabel = document.querySelector<HTMLElement>("#export-label")!;
const exportPercent = document.querySelector<HTMLElement>("#export-percent")!;
const exportMeter = document.querySelector<HTMLProgressElement>("#export-meter")!;
const exportQueueButton = document.querySelector<HTMLButtonElement>("#export-queue")!;
const batchProgress = document.querySelector<HTMLElement>("#batch-progress")!;
const batchLabel = document.querySelector<HTMLElement>("#batch-label")!;
const batchMeter = document.querySelector<HTMLProgressElement>("#batch-meter")!;
const cancelBatchButton = document.querySelector<HTMLButtonElement>("#cancel-batch")!;
const toast = document.querySelector<HTMLElement>("#toast")!;
const compareButton = document.querySelector<HTMLButtonElement>("#compare")!;
const rotateButton = document.querySelector<HTMLButtonElement>("#rotate")!;
const resetViewButton = document.querySelector<HTMLButtonElement>("#reset-view")!;
const undoButton = document.querySelector<HTMLButtonElement>("#undo")!;
const superAdvanced = document.querySelector<HTMLElement>("#super-advanced")!;
const savedRecipes = document.querySelector<HTMLSelectElement>("#saved-recipes")!;
const cancelExportButton = document.querySelector<HTMLButtonElement>("#cancel-export")!;
const whiteBalancePicker = document.querySelector<HTMLButtonElement>("#white-balance-picker")!;
const whiteBalanceMode = document.querySelector<HTMLSelectElement>("#white-balance-mode")!;
let queue: QueueItem[] = [];
let selectedId = "";
let engineReady = false;
let gpuAvailable = false;
let settings: Record<string, any> | undefined;
let configuration = Promise.resolve();
let batchRunning = false;
let importsPending = 0;
let cancelBatch = false;
let engineGeneration = 0;
let exportMode: "reference" | "fast" = "fast";
let showingAfter = false;
let previewRevision = 0;
let previewRendering = false;
let previewTimer = 0;
let sharedRecipe: Recipe | undefined;
let history: Recipe[] = [];
let restoring = false;
let cameraStream: MediaStream | undefined;
let pickingWhiteBalance = false;
let exportActivityTimer = 0;
const viewPointers = new Map<number, { x: number; y: number }>();
let viewGesture = { distance: 0, centerX: 0, centerY: 0, zoom: 1, panX: 0, panY: 0 };
const iphone = /iPhone/i.test(navigator.userAgent);
const desktop = !/Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent);
const electron = /SpektraElectron/i.test(navigator.userAgent);
const webkit = isWebKitUserAgent(navigator.userAgent);
const desktopLimits = JSON.stringify({ memoryBudgetBytes: 8 * 1024 ** 3, maxStorageBindingBytes: 2 * 1024 ** 3 });

function closeCamera() {
  for (const track of cameraStream?.getTracks() ?? []) track.stop();
  cameraStream = undefined;
  cameraPreview.srcObject = null;
  if (cameraDialog.open) cameraDialog.close();
}

cameraOpen.addEventListener("click", async () => {
  try {
    cameraStream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: "environment" } }, audio: false });
    cameraPreview.srcObject = cameraStream;
    cameraDialog.showModal();
  } catch (error) {
    notify(error instanceof Error ? error.message : String(error));
  }
});

cameraCapture.addEventListener("click", async () => {
  try {
    if (!cameraStream || !cameraPreview.videoWidth || !cameraPreview.videoHeight) throw new Error("Camera is not ready yet");
    const canvas = document.createElement("canvas");
    canvas.width = cameraPreview.videoWidth;
    canvas.height = cameraPreview.videoHeight;
    canvas.getContext("2d")!.drawImage(cameraPreview, 0, 0);
    const blob = await new Promise<Blob>((resolve, reject) => canvas.toBlob((value) => value ? resolve(value) : reject(new Error("Camera capture failed")), "image/jpeg", 0.95));
    closeCamera();
    await addFiles([new File([blob], `camera-${Date.now()}.jpg`, { type: "image/jpeg" })]);
  } catch (error) {
    notify(error instanceof Error ? error.message : String(error));
  }
});

cameraCancel.addEventListener("click", closeCamera);
cameraDialog.addEventListener("cancel", (event) => {
  event.preventDefault();
  closeCamera();
});

async function initialize(cleanup = true, ready = true) {
  const info = await askEngine({ type: "init", tryGpu: "gpu" in navigator });
  gpuAvailable = info.gpu !== null;
  document.querySelector<HTMLButtonElement>('[data-mode="fast"]')!.disabled = !gpuAvailable || batchRunning;
  if (!gpuAvailable) selectMode("reference");
  if (cleanup) await clearStoredResults().catch(() => undefined);
  settings = info.settings;
  sharedRecipe = currentRecipe("Default");
  renderSuperAdvanced();
  refreshSavedRecipes();
  engineReady = ready;
  state.classList.toggle("ready", ready);
  state.dataset.readyText = !gpuAvailable ? "Local engine · Reference only (CPU)" : `Local engine · ${info.referenceThreads} Reference ${info.referenceThreads === 1 ? "thread" : "threads"}`;
  state.lastChild!.textContent = ready ? state.dataset.readyText : "Restarting local engine";
  productVersion.textContent = `v${__APP_VERSION__}`;
}

async function restartEngine() {
  engineGeneration += 1;
  const selected = queue.find((item) => item.id === selectedId);
  const activeRecipe = selected ? recipeForItem(selected) : sharedRecipe && cloneRecipe(sharedRecipe);
  const savedSharedRecipe = sharedRecipe && cloneRecipe(sharedRecipe);
  worker.terminate();
  for (const request of pending.values()) request.reject(new Error("Export cancelled"));
  pending.clear();
  configuration = Promise.resolve();
  engineReady = false;
  state.classList.remove("ready", "error");
  state.lastChild!.textContent = "Restarting local engine";
  if (webkit) await new Promise((resolve) => window.setTimeout(resolve, 1000));
  worker = createWorker();
  await initialize(false, false);
  if (savedSharedRecipe) sharedRecipe = savedSharedRecipe;
  if (activeRecipe) {
    showRecipe(activeRecipe);
    await configuration;
  }
  engineReady = true;
  state.classList.add("ready");
  state.lastChild!.textContent = state.dataset.readyText!;
  if (selected) renderSelected(selected);
  renderQueue();
}

function notify(message: string) {
  toast.textContent = message;
  toast.classList.add("visible");
  window.setTimeout(() => toast.classList.remove("visible"), 3200);
}

function currentRecipe(name = "Current"): Recipe {
  return {
    version: 1,
    name,
    film: document.querySelector<HTMLSelectElement>("#film-stock")!.value,
    print: document.querySelector<HTMLSelectElement>("#print-stock")!.value,
    settings: structuredClone(settings ?? {}),
  };
}

function recipeForItem(item: QueueItem): Recipe {
  return cloneRecipe(item.recipe ?? sharedRecipe ?? currentRecipe());
}

function engineConfiguration(recipe: Recipe) {
  return {
    film: recipe.film,
    print: recipe.print === "none" ? "kodak_portra_endura" : recipe.print,
    settings: serializeSettings(recipe.settings),
    rawWhiteBalance: document.querySelector<HTMLSelectElement>("#raw-white-balance")!.value,
    rawDemosaic: document.querySelector<HTMLSelectElement>("#raw-demosaic")!.value,
  };
}

function queueConfiguration(recipe: Recipe) {
  configuration = configuration.catch(() => undefined).then(() => askEngine({
    type: "configure",
    ...engineConfiguration(recipe),
  })).then(() => undefined);
  void configuration.catch((error) => notify(error instanceof Error ? error.message : String(error)));
  return configuration;
}

function pushUndo() {
  if (restoring || !settings) return;
  history = pushHistory(history, currentRecipe());
  undoButton.disabled = false;
}

// Settings the engine derives, overwrites or never reads. Offering them as controls is
// worse than omitting them: editing one either does nothing at all, or is silently
// overwritten on the next render, which the user experiences as the app ignoring the
// settings they just applied.
//   - engine-derived: apply_film_specific_params rewrites the DIR coupler gammas and
//     grain.monochrome from the film profile; the neutral print filters come from the
//     filter database; browser_params pins the input colour space; configure() derives
//     normalize_print_exposure and the density-curve morph from the main sliders.
//   - never read: no render path reads these at all.
const engineControlledSettings = new Set([
  "camera.filter_uv", "camera.filter_ir",
  "film_render.dir_couplers.gamma_samelayer_rgb", "film_render.dir_couplers.gamma_interlayer_r_to_gb",
  "film_render.dir_couplers.gamma_interlayer_g_to_rb", "film_render.dir_couplers.gamma_interlayer_b_to_rg",
  "film_render.grain.monochrome", "film_render.grain.micro_structure", "film_render.grain.blur_dye_clouds_um",
  "film_render.grain.agx_particle_scale_layers", "film_render.grain.sublayers_active",
  "enlarger.c_filter_neutral", "enlarger.m_filter_neutral", "enlarger.y_filter_neutral",
  "enlarger.normalize_print_exposure",
  "print_render.density_curves_morph.active", "print_render.density_curves_morph.gamma_factor",
  "io.input_color_space", "io.input_cctf_decoding", "io.crop", "io.crop_center", "io.crop_size",
  "settings.spectral_gaussian_blur", "settings.preview_mode", "settings.use_fast_stats",
  "settings.preview_max_size", "settings.apply_hanatos2025_adaptation_surface",
]);

const coveredSettings = new Set([
  "camera.exposure_compensation_ev", "camera.auto_exposure", "enlarger.y_filter_shift", "enlarger.m_filter_shift",
  "enlarger.print_exposure", "enlarger.print_exposure_compensation", "film_render.grain.active", "film_render.grain.agx_particle_scale",
  "film_render.halation.active", "film_render.halation.halation_amount", "film_render.halation.halation_spatial_scale",
  "film_render.halation.scatter_amount", "film_render.halation.scatter_spatial_scale", "film_render.halation.boost_ev",
  "print_render.density_curve_gamma", "scanner.unsharp_mask", "io.scan_film", "io.output_color_space",
  "io.output_gamut_compress.lightness_compression",
  ...["temperature", "tint", "contrast", "highlights", "shadows", "whites", "blacks", "saturation", "vibrance", "clarity", "dehaze"].map((name) => `adjustments.${name}`),
  ...["straighten_degrees", "aspect", "crop_scale", "crop_x", "crop_y", "border", "vignette_amount", "vignette_midpoint", "vignette_roundness", "vignette_feather", "vignette_highlights"].map((name) => `composition.${name}`),
]);

const settingOptions: Record<string, string[]> = {
  "camera.auto_exposure_method": ["center_weighted", "median", "mean"],
  "camera.diffusion_filter.filter_family": ["black_pro_mist", "glimmerglass", "soft_fx"],
  "enlarger.diffusion_filter.filter_family": ["black_pro_mist", "glimmerglass", "soft_fx"],
  "settings.rgb_to_raw_method": ["hanatos2025", "mallett2019"],
  "io.input_gamut_compress.algorithm": ["xy", "off"],
  "io.output_gamut_compress.algorithm": ["cam16ucs", "off"],
};

function settingAt(path: string) {
  const parts = path.split(".");
  const key = parts.pop()!;
  const parent = parts.reduce((value, part) => value[Number.isNaN(Number(part)) ? part : Number(part)], settings as any);
  return { parent, key: Number.isNaN(Number(key)) ? key : Number(key) };
}

function renderSuperAdvanced() {
  superAdvanced.replaceChildren();
  const leaves: [string, string | number | boolean][] = [];
  const visit = (value: any, path = "") => {
    if (coveredSettings.has(path) || engineControlledSettings.has(path)) return;
    if (value && typeof value === "object") Object.entries(value).forEach(([key, child]) => visit(child, path ? `${path}.${key}` : key));
    else if (["string", "number", "boolean"].includes(typeof value)) leaves.push([path, value]);
  };
  visit(settings);
  for (const [path, value] of leaves) {
    const label = document.createElement("label");
    label.className = "super-setting";
    const title = document.createElement("span");
    title.textContent = path.replaceAll("_", " ");
    label.append(title);
    const changed = (next: string | number | boolean) => {
      pushUndo();
      const target = settingAt(path);
      target.parent[target.key] = next;
      configure();
    };
    if (typeof value === "boolean") {
      const input = document.createElement("input");
      input.type = "checkbox";
      input.checked = value;
      input.dataset.setting = path;
      input.addEventListener("change", () => changed(input.checked));
      label.classList.add("check-label");
      label.prepend(input);
    } else if (typeof value === "number") {
      const pair = document.createElement("div");
      pair.className = "super-number";
      const range = document.createElement("input");
      const exact = document.createElement("input");
      const span = Math.max(Math.abs(value) * 4, 1);
      range.type = "range";
      range.min = String(value < 0 ? -span : 0);
      range.max = String(value === 0 ? 100 : span);
      range.step = String(settingStep(path, span <= 10 ? 0.01 : 0.1));
      range.value = exact.value = String(value);
      range.defaultValue = exact.defaultValue = String(value);
      range.dataset.setting = exact.dataset.setting = path;
      exact.type = "number";
      exact.step = range.step;
      range.addEventListener("input", () => { exact.value = range.value; });
      exact.addEventListener("input", () => { range.value = exact.value; });
      const changeNumber = (input: HTMLInputElement) => {
        delete input.dataset.editing;
        const next = range.step === "1" ? Math.max(0, Math.round(Number(input.value))) : Number(input.value);
        range.value = exact.value = String(next);
        changed(next);
      };
      range.addEventListener("change", () => changeNumber(range));
      exact.addEventListener("change", () => changeNumber(exact));
      range.addEventListener("dblclick", () => {
        range.value = range.defaultValue;
        exact.value = exact.defaultValue;
        changed(Number(range.value));
      });
      pair.append(range, exact);
      label.append(pair);
    } else if (settingOptions[path]) {
      const select = document.createElement("select");
      select.dataset.setting = path;
      select.replaceChildren(...settingOptions[path].map((option) => new Option(option, option, false, option === value)));
      select.addEventListener("change", () => changed(select.value));
      label.append(select);
    } else {
      const input = document.createElement("input");
      input.type = "text";
      input.value = value;
      input.dataset.setting = path;
      input.addEventListener("change", () => changed(input.value));
      label.append(input);
    }
    superAdvanced.append(label);
  }
  translateLabels(document.documentElement.lang === "zh-Hant" ? "zh-Hant" : "en");
}

function setRange(id: string, value: number) {
  const range = document.querySelector<HTMLInputElement>(`#${id}`)!;
  range.value = String(value);
  range.closest("label")!.querySelector("output")!.textContent = rangeOutput(range);
}

function rangeOutput(range: HTMLInputElement) {
  const value = Number(range.value);
  if (["exposure", "print-exposure", "halation-highlight-boost"].includes(range.id)) return `${value.toFixed(1)} EV`;
  if (range.id === "straighten") return `${value.toFixed(1)}°`;
  if (["grain", "halation", "sharpness", "halation-size", "scatter", "scatter-size", "crop-scale", "border", "jpeg-quality"].includes(range.id)) return `${Math.round(value)}%`;
  return String(Math.round(value));
}

function setWhiteBalancePicker(active: boolean) {
  pickingWhiteBalance = active;
  whiteBalancePicker.setAttribute("aria-pressed", String(active));
  preview.classList.toggle("white-balance-picking", active);
}

async function applyAutoWhiteBalance() {
  const item = queue.find((candidate) => candidate.id === selectedId);
  if (!item?.url || !previewImage.src) return;
  await previewImage.decode();
  const canvas = document.createElement("canvas");
  const scale = Math.min(1, 256 / Math.max(previewImage.naturalWidth, previewImage.naturalHeight));
  canvas.width = Math.max(1, Math.round(previewImage.naturalWidth * scale));
  canvas.height = Math.max(1, Math.round(previewImage.naturalHeight * scale));
  const context = canvas.getContext("2d")!;
  context.drawImage(previewImage, 0, 0, canvas.width, canvas.height);
  const correction = autoWhiteBalance(context.getImageData(0, 0, canvas.width, canvas.height).data);
  setRange("temperature", correction.temperature);
  setRange("tint", correction.tint);
  configure();
}

function sampleWhiteBalance(event: MouseEvent) {
  if (!pickingWhiteBalance || !previewImage.naturalWidth) return;
  const item = queue.find((candidate) => candidate.id === selectedId);
  if (!item) return;
  const quarterTurns = item.rotation % 4;
  const canvas = document.createElement("canvas");
  canvas.width = quarterTurns % 2 ? previewImage.naturalHeight : previewImage.naturalWidth;
  canvas.height = quarterTurns % 2 ? previewImage.naturalWidth : previewImage.naturalHeight;
  const context = canvas.getContext("2d")!;
  context.translate(canvas.width / 2, canvas.height / 2);
  context.rotate(quarterTurns * Math.PI / 2);
  context.drawImage(previewImage, -previewImage.naturalWidth / 2, -previewImage.naturalHeight / 2);
  const bounds = previewImage.getBoundingClientRect();
  const x = Math.max(0, Math.min(canvas.width - 1, Math.round((event.clientX - bounds.left) / bounds.width * canvas.width)));
  const y = Math.max(0, Math.min(canvas.height - 1, Math.round((event.clientY - bounds.top) / bounds.height * canvas.height)));
  const startX = Math.max(0, x - 2);
  const startY = Math.max(0, y - 2);
  const pixels = context.getImageData(startX, startY, Math.min(5, canvas.width - startX), Math.min(5, canvas.height - startY)).data;
  let red = 0, green = 0, blue = 0;
  for (let offset = 0; offset < pixels.length; offset += 4) {
    red += pixels[offset];
    green += pixels[offset + 1];
    blue += pixels[offset + 2];
  }
  const count = pixels.length / 4;
  const correction = neutralWhiteBalance(red / count, green / count, blue / count);
  pushUndo();
  const currentTemperature = showingAfter ? Number(document.querySelector<HTMLInputElement>("#temperature")!.value) : 0;
  const currentTint = showingAfter ? Number(document.querySelector<HTMLInputElement>("#tint")!.value) : 0;
  setRange("temperature", Math.max(-100, Math.min(100, currentTemperature + correction.temperature)));
  setRange("tint", Math.max(-100, Math.min(100, currentTint + correction.tint)));
  setWhiteBalancePicker(false);
  configure();
  notify("White balance sampled.");
}

function applyView(item: QueueItem) {
  previewImage.style.scale = String(item.zoom);
  previewImage.style.translate = `${item.panX}px ${item.panY}px`;
  previewImage.style.rotate = `${item.rotation * 90}deg`;
  resetViewButton.disabled = item.zoom === 1 && item.panX === 0 && item.panY === 0;
}

function viewMetrics() {
  const pointers = [...viewPointers.values()];
  const centerX = pointers.reduce((sum, point) => sum + point.x, 0) / pointers.length;
  const centerY = pointers.reduce((sum, point) => sum + point.y, 0) / pointers.length;
  const distance = pointers.length > 1 ? Math.hypot(pointers[0].x - pointers[1].x, pointers[0].y - pointers[1].y) : 0;
  return { centerX, centerY, distance };
}

function beginViewGesture(item: QueueItem) {
  const metrics = viewMetrics();
  viewGesture = { ...metrics, zoom: item.zoom, panX: item.panX, panY: item.panY };
}

// Validate before a recipe reaches any live state. A key the contract does not know would
// otherwise be installed and then rejected later by every configure(), leaving the engine
// stranded on the last settings it accepted while the UI showed the new recipe. Callers must
// run this before assigning sharedRecipe or pushing undo, not merely before showRecipe().
function validateRecipe(recipe: Recipe) {
  if (!isRuntimeSettings(recipe.settings)) throw new Error("Not a Spektra Mobile recipe");
  serializeSettings(recipe.settings);
}

function showRecipe(recipe: Recipe) {
  validateRecipe(recipe);
  restoring = true;
  settings = structuredClone(recipe.settings);
  settings.adjustments ??= { temperature: 0, tint: 0, contrast: 0, highlights: 0, shadows: 0, whites: 0, blacks: 0, saturation: 0, vibrance: 0, clarity: 0, dehaze: 0 };
  settings.composition ??= { straighten_degrees: 0, aspect: "original", crop_scale: 100, crop_x: 0, crop_y: 0, border: 0 };
  settings.composition = { vignette_amount: 0, vignette_midpoint: 50, vignette_roundness: 0, vignette_feather: 50, vignette_highlights: 0, ...settings.composition };
  document.querySelector<HTMLSelectElement>("#film-stock")!.value = recipe.film;
  document.querySelector<HTMLSelectElement>("#print-stock")!.value = recipe.print;
  document.querySelector<HTMLInputElement>("#exposure")!.value = String(settings.camera.exposure_compensation_ev);
  document.querySelector<HTMLOutputElement>("#exposure-output")!.value = `${Number(settings.camera.exposure_compensation_ev).toFixed(1)} EV`;
  const warmth = Number(settings.enlarger.y_filter_shift) / .5;
  document.querySelector<HTMLInputElement>("#warmth")!.value = String(warmth);
  document.querySelector<HTMLOutputElement>("#warmth-output")!.value = String(Math.round(warmth));
  setRange("grain", Number(settings.film_render.grain.agx_particle_scale[0]) / 1.6 * 100);
  setRange("halation", Number(settings.film_render.halation.halation_amount) * 100);
  setRange("halation-size", Number(settings.film_render.halation.halation_spatial_scale) * 100);
  setRange("scatter", Number(settings.film_render.halation.scatter_amount) * 100);
  setRange("scatter-size", Number(settings.film_render.halation.scatter_spatial_scale) * 100);
  setRange("halation-highlight-boost", Number(settings.film_render.halation.boost_ev));
  setRange("sharpness", Number(settings.scanner.unsharp_mask[0]) * 100);
  setRange("print-exposure", Math.log2(Number(settings.enlarger.print_exposure)));
  setRange("print-contrast", (Number(settings.print_render.density_curve_gamma) - 1) * 100);
  for (const id of ["temperature", "tint", "contrast", "highlights", "shadows", "whites", "blacks", "saturation", "vibrance", "clarity", "dehaze"]) setRange(id, Number(settings.adjustments[id]));
  setRange("straighten", Number(settings.composition.straighten_degrees));
  document.querySelector<HTMLSelectElement>("#crop-aspect")!.value = settings.composition.aspect;
  for (const id of ["crop-scale", "crop-x", "crop-y", "border"]) setRange(id, Number(settings.composition[id.replace("crop-", "crop_")]));
  for (const id of ["amount", "midpoint", "roundness", "feather", "highlights"]) setRange(`vignette-${id}`, Number(settings.composition[`vignette_${id}`]));
  document.querySelector<HTMLInputElement>("#auto-exposure")!.checked = Boolean(settings.camera.auto_exposure);
  document.querySelector("#exposure-label")!.textContent = labelText(settings.camera.auto_exposure ? "Exposure compensation" : "Exposure");
  document.querySelector<HTMLSelectElement>("#scan-target")!.value = settings.io.scan_film ? "film" : "print";
  document.querySelector<HTMLSelectElement>("#output-colour")!.value = settings.io.output_color_space;
  const lightness = settings.io.output_gamut_compress.lightness_compression as number[] | null;
  document.querySelector<HTMLInputElement>("#gamut-lightness-active")!.checked = lightness !== null;
  for (const [id, value] of [
    ["gamut-lightness-threshold", lightness?.[0] ?? 0.7],
    ["gamut-lightness-limit", lightness?.[1] ?? 1],
    ["gamut-lightness-power", lightness?.[2] ?? 2.2],
  ] as const) setRange(id, value);
  setGamutLightnessEnabled(lightness !== null);
  renderSuperAdvanced();
  restoring = false;
  invalidateProcessedPreviews();
  queueConfiguration(recipe);
  scheduleLivePreview();
}

function savedRecipeList(): Recipe[] {
  try {
    const value = JSON.parse(localStorage.getItem("spektra-recipes") ?? "[]");
    return Array.isArray(value) ? value.map((recipe) => parseRecipe(JSON.stringify(recipe))) : [];
  } catch {
    return [];
  }
}

function refreshSavedRecipes() {
  savedRecipes.replaceChildren(new Option("Saved recipes…", ""), ...savedRecipeList().map((recipe, index) => new Option(recipe.name, String(index))));
}

async function addFiles(files: File[]) {
  if (!engineReady) {
    notify("The local engine is still starting. Try again in a moment.");
    return;
  }
  const additions: QueueItem[] = files.map((file) => ({ id: crypto.randomUUID(), file, url: "", rotation: 0, zoom: 1, panX: 0, panY: 0 }));
  importsPending += additions.length;
  queue.push(...additions);
  renderQueue();
  if (!selectedId && additions[0]) select(additions[0].id);

  for (const item of additions) {
    let stage = "Reading file";
    try {
      const bytes = await item.file.arrayBuffer();
      stage = "Inspecting image";
      // Keep the picker read intact until the engine identifies the source.
      const inspection = await askEngine({ type: "inspect", bytes, limits: desktop ? desktopLimits : undefined });
      if (inspection.isRaw) {
        stage = "Creating RAW preview";
        item.sourceBytes = bytes;
        const rawBytes = bytes.slice(0);
        const previewPolicy = rawPreviewPolicy(!desktop, document.querySelector<HTMLSelectElement>("#raw-demosaic")!.value, inspection.megapixels);
        const previewBytes = await askEngine({
          type: "preview",
          bytes: rawBytes,
          maximumDimension: previewPolicy.maximumDimension,
          developSensorData: previewPolicy.developSensorData,
          rawWhiteBalance: document.querySelector<HTMLSelectElement>("#raw-white-balance")!.value,
          rawDemosaic: previewPolicy.demosaic,
        }, [rawBytes]);
        item.url = URL.createObjectURL(new Blob([previewBytes], { type: "image/jpeg" }));
      } else {
        stage = "Creating photo preview";
        const preview = await photoPreview(item.file, inspection.width, inspection.height);
        item.url = preview.url;
        item.previewPreservesMetadata = preview.preserveMetadata;
      }
      item.inspection = inspection;
    } catch (error) {
      item.error = `${stage} failed (${item.file.type || "unknown type"}, ${item.file.size} bytes). ${String(error)}`;
      item.sourceBytes = undefined;
    } finally {
      importsPending -= 1;
    }
    renderQueue();
    if (item.id === selectedId) renderSelected(item);
  }
}

async function photoPreview(file: File, width: number, height: number) {
  const maximumDimension = desktop ? 2400 : 1200;
  const longest = Math.max(width, height);
  if (longest <= maximumDimension) return { url: URL.createObjectURL(file), preserveMetadata: true };
  const scale = maximumDimension / longest;
  const resizedWidth = Math.max(1, Math.round(width * scale));
  const resizedHeight = Math.max(1, Math.round(height * scale));
  const bitmap = await createImageBitmap(file, { resizeWidth: resizedWidth, resizeHeight: resizedHeight, resizeQuality: "high" });
  const canvas = document.createElement("canvas");
  canvas.width = resizedWidth;
  canvas.height = resizedHeight;
  canvas.getContext("2d")!.drawImage(bitmap, 0, 0, resizedWidth, resizedHeight);
  bitmap.close();
  const preview = await new Promise<Blob>((resolve, reject) => canvas.toBlob((blob) => blob ? resolve(blob) : reject(new Error("Photo preview failed")), "image/jpeg", .9));
  canvas.width = canvas.height = 1;
  return { url: URL.createObjectURL(preview), preserveMetadata: false };
}

function select(id: string) {
  if (id !== selectedId) {
    if (selectedId) {
      configure();
    }
    history = [];
    undoButton.disabled = true;
  }
  selectedId = id;
  showingAfter = false;
  const item = queue.find((candidate) => candidate.id === id);
  if (item) {
    document.querySelector<HTMLSelectElement>("#adjustment-scope")!.value = item.recipe ? "photo" : "all";
    showRecipe(recipeForItem(item));
    renderSelected(item);
  }
  renderQueue();
}

function renderSelected(item: QueueItem) {
  empty.hidden = true;
  preview.hidden = false;
  const displayedUrl = showingAfter ? item.processedUrl ?? item.retiredProcessedUrl ?? item.url : item.url;
  previewImage.hidden = !displayedUrl;
  previewMeta.classList.toggle("import-error", Boolean(item.error));
  if (displayedUrl) previewImage.src = displayedUrl;
  else previewImage.removeAttribute("src");
  applyView(item);
  previewImage.alt = `Preview of ${item.file.name}`;
  if (item.inspection) {
    const size = `${item.inspection.width} × ${item.inspection.height} · ${item.inspection.megapixels.toFixed(1)} MP`;
    const storageSafe = 128 * 1024 * 1024 / 12 / 1_000_000;
    const rawSafe = item.inspection.isRaw && item.inspection.megapixels > 24 ? item.inspection.megapixels / 4 : storageSafe;
    const fastSafe = safeExportMegapixels(!desktop, "fast", item.inspection.maximumSafeMegapixels, Math.min(storageSafe, rawSafe), webkit, electron);
    const referenceSafe = safeExportMegapixels(!desktop, "reference", item.inspection.maximumSafeMegapixels, Math.min(storageSafe, rawSafe), webkit, electron);
    const selectedSafe = exportMode === "fast" ? fastSafe : referenceSafe;
    previewMeta.replaceChildren();
    const message = document.createElement("span");
    message.textContent = electron
      ? `${size} · Desktop app · full resolution`
      : item.inspection.requiresResize
      ? !needsSizeChoice(item)
        ? `${size} · ${iphone ? labelText("Automatic safe size") : "Approved"} · ${gpuAvailable ? `Fast ${fastSafe.toFixed(1)} MP · ` : ""}Reference ${referenceSafe.toFixed(1)} MP`
        : `${size} · Size choice required for this device`
      : `${size} · Safe to process locally`;
    previewMeta.append(message);
    if (needsSizeChoice(item)) {
      const approve = document.createElement("button");
      approve.type = "button";
      approve.textContent = `${labelText("Use safe")} ${selectedSafe.toFixed(1)} MP`;
      approve.addEventListener("click", () => {
        item.safeSizeApproved = true;
        renderSelected(item);
        renderQueue();
      });
      previewMeta.append(approve);
    }
    previewMeta.classList.toggle("warning", !electron && item.inspection.requiresResize);
  } else {
    previewMeta.textContent = item.error ?? "Reading image locally…";
  }
  exportButton.disabled = !engineReady || batchRunning || !isProcessable(item);
  updateComparison(item);
  rotateButton.disabled = batchRunning || !isProcessable(item);
  whiteBalancePicker.disabled = batchRunning || !isProcessable(item);
  if (!item.processedUrl && isProcessable(item) && !previewRendering) scheduleLivePreview();
}

function renderQueue() {
  queueElement.replaceChildren(...queue.map((item) => {
    const card = document.createElement("div");
    card.className = `queue-item ${item.id === selectedId ? "selected" : ""} ${item.result ? "ready" : ""}`;
    const choose = document.createElement("button");
    choose.type = "button";
    choose.className = "queue-select";
    choose.ariaLabel = `Edit ${item.file.name}`;
    const thumbnail = document.createElement("img");
    if (item.url) thumbnail.src = item.url;
    thumbnail.style.rotate = `${item.rotation * 90}deg`;
    thumbnail.alt = "";
    const name = document.createElement("span");
    name.textContent = item.file.name;
    const status = document.createElement("i");
    status.textContent = item.saved ? "Saved" : item.result ? "Ready to save" : needsSizeChoice(item) ? "Choose output size" : item.inspection ? `${item.inspection.megapixels.toFixed(1)} MP` : item.error ? "Open failed" : "Reading…";
    choose.append(thumbnail, name, status);
    choose.addEventListener("click", () => select(item.id));
    card.append(choose);
    if (item.result && !item.saved) {
      const save = document.createElement("button");
      save.type = "button";
      save.className = "queue-save";
      save.textContent = labelText("Save");
      save.addEventListener("click", () => void saveStoredResult(item));
      card.append(save);
      if ("share" in navigator) {
        const share = document.createElement("button");
        share.type = "button";
        share.className = "queue-save";
        share.textContent = labelText("Share");
        share.addEventListener("click", () => void shareStoredResult(item));
        card.append(share);
      }
      if (lightroom.signedIn()) {
        const toLightroom = document.createElement("button");
        toLightroom.type = "button";
        toLightroom.className = "queue-save";
        toLightroom.textContent = "Lightroom";
        toLightroom.disabled = batchRunning || uploadingToLightroom;
        toLightroom.addEventListener("click", () => void uploadItemToLightroom(item));
        card.append(toLightroom);
      }
    }
    const discard = document.createElement("button");
    discard.type = "button";
    discard.className = "queue-discard";
    discard.ariaLabel = `Remove ${item.file.name}`;
    discard.textContent = labelText("Remove");
    discard.addEventListener("click", () => void discardItem(item));
    card.append(discard);
    return card;
  }));
  exportQueueButton.disabled = !engineReady || batchRunning || importsPending > 0 || !queue.some(isProcessable);
  renderLightroom();
}

// renderInput calculates the safe scale for the current renderer at processing time.
function needsSizeChoice(item: QueueItem) {
  return item.inspection?.requiresResize && !electron && !iphone && !item.safeSizeApproved;
}

function isProcessable(item: QueueItem) {
  return Boolean(item.inspection && !needsSizeChoice(item));
}

function outputDetails(item: QueueItem) {
  const format = document.querySelector<HTMLSelectElement>("#output-format")!.value;
  const extension = format === "jpeg" ? "jpg" : format === "tiff" ? "tif" : "png";
  return {
    format,
    downloadAs: `${item.file.name.replace(/\.[^.]+$/, "")}-spektra.${extension}`,
    mime: format === "jpeg" ? "image/jpeg" : `image/${format}`,
  };
}

function readSource(item: QueueItem) {
  return item.sourceBytes ? Promise.resolve(item.sourceBytes.slice(0)) : item.file.arrayBuffer();
}

async function renderInput(item: QueueItem, mode: typeof exportMode, preview: boolean) {
  const inspection = item.inspection!;
  // A RAW thumbnail can be a camera-rendered JPEG. Only use it for Before
  // and the queue. After must develop the same sensor data as the export.
  const previewSource = !inspection.isRaw && (preview || (!desktop && mode === "reference"));
  const bytes = previewSource ? await (await fetch(item.url)).arrayBuffer() : await readSource(item);
  const storageSafeMegapixels = 128 * 1024 * 1024 / 12 / 1_000_000;
  const rawSafeMegapixels = inspection.isRaw && inspection.megapixels > 24 ? inspection.megapixels / 4 : storageSafeMegapixels;
  const safeMegapixels = safeExportMegapixels(!desktop, mode, inspection.maximumSafeMegapixels, Math.min(storageSafeMegapixels, rawSafeMegapixels), webkit, electron);
  const longest = Math.max(inspection.width, inspection.height);
  const inputMegapixels = previewSource
    ? inspection.megapixels * Math.min(1, (desktop ? 2400 : 1200) / longest) ** 2
    : inspection.megapixels;
  let scale = exportScale(inputMegapixels, safeMegapixels);
  // Mobile Reference exports already fit the 1 MP interactive budget.
  // A second long-edge cap changes grain, blur and other spatial effects.
  if (preview && (desktop || mode !== "reference")) {
    if (mode === "reference") scale = Math.min(scale, exportScale(inputMegapixels, 1));
    if (inspection.isRaw) scale = Math.min(scale, (desktop ? 2400 : 1200) / longest);
  }
  return { bytes, scale };
}

async function processItem(item: QueueItem, progress: (value: number, label: string) => void = () => {}, recipe = recipeForItem(item)) {
  const engine = engineConfiguration(recipe);
  progress(10, "Preparing image…");
  const details = outputDetails(item);
  const mode = exportMode;
  const { bytes, scale } = await renderInput(item, mode, false);
  progress(20, "Loading pixels…");
  const quality = Number(document.querySelector<HTMLInputElement>("#jpeg-quality")!.value);
  progress(25, "Processing full pipeline…");
  const output = await askEngine({ type: "process", ...engine, bytes, format: details.format, quality, scale, mode, rotation: item.rotation }, [bytes]);
  progress(90, "Encoding output…");
  return { ...details, bytes: output.buffer };
}

function setExportProgress(value: number, label: string) {
  window.clearInterval(exportActivityTimer);
  exportActivityTimer = 0;
  if (value === 25 && exportMode === "reference") {
    exportMeter.removeAttribute("value");
    exportLabel.textContent = "Reference Quality processing locally…";
    const started = Date.now();
    const update = () => { exportPercent.textContent = `${Math.floor((Date.now() - started) / 1000)}s elapsed`; };
    update();
    exportActivityTimer = window.setInterval(update, 1000);
    return;
  }
  exportMeter.value = value;
  exportPercent.textContent = `${value}%`;
  exportLabel.textContent = label;
}

async function renderAfter(item: QueueItem, recipe = recipeForItem(item), mode = exportMode) {
  const engine = engineConfiguration(recipe);
  // TIFF is not universally displayable. Use the same renderer's lossless
  // 8-bit PNG for display, and preview JPEG compression at the chosen quality.
  const format = mode === "fast" || outputDetails(item).format === "jpeg" ? "jpeg" : "png";
  const quality = mode === "fast" ? 90 : Number(document.querySelector<HTMLInputElement>("#jpeg-quality")!.value);
  const { bytes, scale } = await renderInput(item, mode, true);
  const output = await askEngine({ type: "process", ...engine, bytes, format, quality, scale, mode, preserveMetadata: item.previewPreservesMetadata === true }, [bytes]);
  const url = URL.createObjectURL(new Blob([output], { type: `image/${format}` }));
  const image = new Image();
  await new Promise<void>((resolve, reject) => {
    image.onload = () => resolve();
    image.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error("Processed preview could not be loaded"));
    };
    image.src = url;
  });
  return url;
}

function setProcessedPreview(item: QueueItem, url: string) {
  const retired = [item.processedUrl, item.retiredProcessedUrl].filter((value): value is string => Boolean(value));
  item.processedUrl = url;
  item.retiredProcessedUrl = undefined;
  window.setTimeout(() => retired.forEach((value) => URL.revokeObjectURL(value)), 1000);
}

function invalidateProcessedPreviews() {
  previewRevision += 1;
  for (const item of queue) {
    item.retiredProcessedUrl ??= item.processedUrl;
    item.processedUrl = undefined;
  }
  showingAfter = true;
  const selected = queue.find((item) => item.id === selectedId);
  if (selected) updateComparison(selected);
}

function updateComparison(item: QueueItem) {
  compareButton.disabled = batchRunning || !item.processedUrl;
  compareButton.textContent = item.processedUrl
    ? labelText(showingAfter ? "Show original" : "Show edits")
    : labelText("Updating…");
}

function invalidateStoredResults(items = queue) {
  for (const item of items) if (item.result) void removeStoredResult(item).catch(() => undefined);
}

function scheduleLivePreview() {
  window.clearTimeout(previewTimer);
  previewTimer = window.setTimeout(() => void refreshLivePreview(), desktop ? 350 : 700);
}

async function refreshLivePreview() {
  if (previewRendering) return;
  const item = queue.find((candidate) => candidate.id === selectedId);
  if (!item || !isProcessable(item)) return;
  const revision = previewRevision;
  previewRendering = true;
  if (!gpuAvailable) previewStatus.textContent = labelText("Rendering preview on CPU…");
  try {
    await configuration;
    const url = await renderAfter(item);
    if (revision === previewRevision && item.id === selectedId) {
      setProcessedPreview(item, url);
      showingAfter = true;
      renderSelected(item);
    } else {
      URL.revokeObjectURL(url);
    }
  } catch (error) {
    notify(error instanceof Error ? error.message : String(error));
  } finally {
    previewStatus.textContent = "";
    previewRendering = false;
    if (revision !== previewRevision) scheduleLivePreview();
  }
}

async function resultsDirectory() {
  return (await navigator.storage.getDirectory()).getDirectoryHandle("spektra-results", { create: true });
}

async function storeResult(item: QueueItem, result: Awaited<ReturnType<typeof processItem>>) {
  const storedAs = nextStoredResultName(item.id, result.downloadAs);
  const file = await (await resultsDirectory()).getFileHandle(storedAs, { create: true });
  const writable = await file.createWritable();
  await writable.write(result.bytes);
  await writable.close();
  item.result = { storedAs, downloadAs: result.downloadAs, mime: result.mime };
  item.saved = false;
}

async function saveStoredResult(item: QueueItem) {
  if (!item.result) return;
  try {
    const handle = await (await resultsDirectory()).getFileHandle(item.result.storedAs);
    const file = await handle.getFile();
    download(file, item.result.downloadAs);
    // The download reads from the stored file asynchronously and reports no completion, so
    // deleting it here cancelled the download. Buffering the bytes instead would hold a
    // full-size export in memory on the path the iPhone budget guards, so the file is left
    // for discardItem and the next startup's clearStoredResults to reclaim.
    item.saved = true;
    renderQueue();
  } catch (error) {
    notify(error instanceof Error ? error.message : String(error));
  }
}

async function shareStoredResult(item: QueueItem) {
  if (!item.result) return;
  try {
    const handle = await (await resultsDirectory()).getFileHandle(item.result.storedAs);
    const stored = await handle.getFile();
    const file = new File([stored], item.result.downloadAs, { type: item.result.mime });
    if (!navigator.canShare?.({ files: [file] })) throw new Error("File sharing is unavailable in this browser");
    await navigator.share({ files: [file], title: item.result.downloadAs });
    await removeStoredResult(item);
  } catch (error) {
    notify(error instanceof Error ? error.message : String(error));
  }
}

async function removeStoredResult(item: QueueItem) {
  if (!item.result) return;
  const storedAs = item.result.storedAs;
  item.result = undefined;
  item.saved = false;
  renderQueue();
  const directory = await resultsDirectory();
  await directory.removeEntry(storedAs).catch(() => undefined);
}

async function discardItem(item: QueueItem) {
  await removeStoredResult(item);
  URL.revokeObjectURL(item.url);
  if (item.processedUrl) URL.revokeObjectURL(item.processedUrl);
  if (item.retiredProcessedUrl) URL.revokeObjectURL(item.retiredProcessedUrl);
  const index = queue.indexOf(item);
  queue.splice(index, 1);
  if (selectedId === item.id) {
    selectedId = queue[Math.min(index, queue.length - 1)]?.id ?? "";
    const selected = queue.find((candidate) => candidate.id === selectedId);
    if (selected) select(selected.id);
    else {
      preview.hidden = true;
      empty.hidden = false;
    }
  }
  renderQueue();
}

async function clearStoredResults() {
  const directory = await resultsDirectory();
  for await (const name of (directory as any).keys()) await directory.removeEntry(name, { recursive: true });
}

function download(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function setEditingDisabled(disabled: boolean) {
  document.querySelectorAll<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement | HTMLButtonElement>(
    "#film-stock,#print-stock,#exposure,#warmth,#auto-exposure,#grain,#halation,#sharpness,#scan-target,#output-colour,#adjustment-scope,#rotate,#reset-view,#compare,#white-balance-mode,#white-balance-picker,#raw-white-balance,#raw-demosaic,#gamut-lightness-active,#photo-input,#file-input,#add-input,#camera-open,#undo,#saved-recipes,#import-recipe,#output-format,#jpeg-quality,[data-mode],.adjustment-control,#super-advanced input,#super-advanced select,.queue-select,.queue-discard",
  ).forEach((control) => { control.disabled = disabled || (!gpuAvailable && control.dataset.mode === "fast"); });
}

whiteBalancePicker.addEventListener("click", () => {
  whiteBalanceMode.value = "picker";
  setWhiteBalancePicker(!pickingWhiteBalance);
});
whiteBalanceMode.addEventListener("change", () => {
  pushUndo();
  setWhiteBalancePicker(whiteBalanceMode.value === "picker");
  if (whiteBalanceMode.value === "as-shot") {
    setRange("temperature", 0);
    setRange("tint", 0);
    configure();
  } else if (whiteBalanceMode.value === "auto") {
    void applyAutoWhiteBalance().catch((error) => notify(error instanceof Error ? error.message : String(error)));
  }
});
previewImage.addEventListener("click", sampleWhiteBalance);
previewImage.addEventListener("wheel", (event) => {
  const item = queue.find((candidate) => candidate.id === selectedId);
  if (!item) return;
  event.preventDefault();
  item.zoom = Math.max(1, Math.min(8, item.zoom * Math.exp(-event.deltaY / 500)));
  if (item.zoom === 1) item.panX = item.panY = 0;
  applyView(item);
}, { passive: false });
previewImage.addEventListener("pointerdown", (event) => {
  const item = queue.find((candidate) => candidate.id === selectedId);
  if (!item) return;
  viewPointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
  beginViewGesture(item);
});
window.addEventListener("pointermove", (event) => {
  if (!viewPointers.has(event.pointerId)) return;
  const item = queue.find((candidate) => candidate.id === selectedId);
  if (!item) return;
  viewPointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
  const metrics = viewMetrics();
  if (viewPointers.size > 1) item.zoom = Math.max(1, Math.min(8, viewGesture.zoom * metrics.distance / Math.max(1, viewGesture.distance)));
  if (item.zoom > 1) {
    item.panX = viewGesture.panX + metrics.centerX - viewGesture.centerX;
    item.panY = viewGesture.panY + metrics.centerY - viewGesture.centerY;
  }
  applyView(item);
});
window.addEventListener("pointerup", (event) => {
  viewPointers.delete(event.pointerId);
  const item = queue.find((candidate) => candidate.id === selectedId);
  if (item && viewPointers.size) beginViewGesture(item);
});
resetViewButton.addEventListener("click", () => {
  const item = queue.find((candidate) => candidate.id === selectedId);
  if (!item) return;
  item.zoom = 1;
  item.panX = item.panY = 0;
  applyView(item);
});

for (const picker of [input, photoInput, addInput]) picker.addEventListener("change", () => {
  const files = Array.from(picker.files ?? []);
  picker.value = "";
  void addFiles(files);
});
window.addEventListener("dragover", (event) => event.preventDefault());
window.addEventListener("drop", (event) => event.preventDefault());
document.querySelector("#drop-zone")!.addEventListener("dragover", (event) => event.preventDefault());
document.querySelector("#drop-zone")!.addEventListener("drop", (event) => {
  event.preventDefault();
  addFiles(Array.from((event as DragEvent).dataTransfer?.files ?? []));
});

function selectMode(nextMode: "reference" | "fast") {
  const changed = nextMode !== exportMode;
  if (changed) {
    invalidateStoredResults();
    invalidateProcessedPreviews();
  }
  exportMode = nextMode;
  document.querySelectorAll<HTMLButtonElement>("[data-mode]").forEach((item) => item.setAttribute("aria-pressed", String(item.dataset.mode === nextMode)));
  exportButton.textContent = labelText(exportMode === "reference" ? "Export reference quality" : "Export with Fast GPU");
  const selected = queue.find((item) => item.id === selectedId);
  if (selected) renderSelected(selected);
  if (changed) scheduleLivePreview();
}

document.querySelectorAll<HTMLButtonElement>("[data-mode]").forEach((button) => {
  button.addEventListener("click", () => selectMode(button.dataset.mode as "reference" | "fast"));
});

document.querySelectorAll<HTMLInputElement>('input[type="range"]').forEach((range) => {
  let lastTouch = 0;
  const reset = () => {
    if (range.value === range.defaultValue) return;
    delete range.dataset.editing;
    range.value = range.defaultValue;
    range.dispatchEvent(new Event("input", { bubbles: true }));
    range.dispatchEvent(new Event("change", { bubbles: true }));
  };
  range.addEventListener("input", () => {
    if (range.id === "jpeg-quality") invalidateStoredResults();
    if (range.id !== "jpeg-quality" && !range.dataset.editing) {
      pushUndo();
      range.dataset.editing = "true";
    }
    const output = range.closest("label")?.querySelector("output");
    if (output) output.textContent = rangeOutput(range);
  });
  range.addEventListener("change", () => {
    delete range.dataset.editing;
    if (range.id === "jpeg-quality") {
      refreshOutputPreview();
    } else {
      if (range.id === "temperature" || range.id === "tint") whiteBalanceMode.value = "manual";
      configure();
    }
  });
  range.addEventListener("dblclick", reset);
  range.addEventListener("pointerup", (event) => {
    if (event.pointerType !== "touch") return;
    const now = Date.now();
    if (now - lastTouch < 400) reset();
    lastTouch = now;
  });
});

function configure() {
  if (!settings) return;
  invalidateProcessedPreviews();
  settings.camera.exposure_compensation_ev = Number(document.querySelector<HTMLInputElement>("#exposure")!.value);
  settings.enlarger.print_exposure_compensation = settings.camera.exposure_compensation_ev === 0;
  settings.camera.auto_exposure = document.querySelector<HTMLInputElement>("#auto-exposure")!.checked;
  const warmth = Number(document.querySelector<HTMLInputElement>("#warmth")!.value);
  settings.enlarger.y_filter_shift = warmth * 0.5;
  settings.enlarger.m_filter_shift = -warmth * 0.25;
  const grain = Number(document.querySelector<HTMLInputElement>("#grain")!.value) / 100;
  settings.film_render.grain.active = grain > 0;
  settings.film_render.grain.agx_particle_scale = [1.6 * grain, 1.6 * grain, 3.2 * grain];
  const halation = Number(document.querySelector<HTMLInputElement>("#halation")!.value) / 100;
  settings.film_render.halation.active = halation > 0;
  settings.film_render.halation.halation_amount = halation;
  settings.film_render.halation.halation_spatial_scale = Number(document.querySelector<HTMLInputElement>("#halation-size")!.value) / 100;
  settings.film_render.halation.scatter_amount = Number(document.querySelector<HTMLInputElement>("#scatter")!.value) / 100;
  settings.film_render.halation.scatter_spatial_scale = Number(document.querySelector<HTMLInputElement>("#scatter-size")!.value) / 100;
  settings.film_render.halation.boost_ev = Number(document.querySelector<HTMLInputElement>("#halation-highlight-boost")!.value);
  settings.scanner.unsharp_mask[0] = Number(document.querySelector<HTMLInputElement>("#sharpness")!.value) / 100;
  const printExposure = Number(document.querySelector<HTMLInputElement>("#print-exposure")!.value);
  settings.enlarger.print_exposure = 2 ** printExposure;
  settings.enlarger.normalize_print_exposure = printExposure === 0;
  const printContrast = 1 + Number(document.querySelector<HTMLInputElement>("#print-contrast")!.value) / 100;
  settings.print_render.density_curve_gamma = printContrast;
  settings.print_render.density_curves_morph.active = printContrast !== 1;
  settings.print_render.density_curves_morph.gamma_factor = printContrast;
  for (const id of ["temperature", "tint", "contrast", "highlights", "shadows", "whites", "blacks", "saturation", "vibrance", "clarity", "dehaze"]) settings.adjustments[id] = Number(document.querySelector<HTMLInputElement>(`#${id}`)!.value);
  settings.composition.straighten_degrees = Number(document.querySelector<HTMLInputElement>("#straighten")!.value);
  settings.composition.aspect = document.querySelector<HTMLSelectElement>("#crop-aspect")!.value;
  settings.composition.crop_scale = Number(document.querySelector<HTMLInputElement>("#crop-scale")!.value);
  settings.composition.crop_x = Number(document.querySelector<HTMLInputElement>("#crop-x")!.value);
  settings.composition.crop_y = Number(document.querySelector<HTMLInputElement>("#crop-y")!.value);
  settings.composition.border = Number(document.querySelector<HTMLInputElement>("#border")!.value);
  for (const id of ["amount", "midpoint", "roundness", "feather", "highlights"]) settings.composition[`vignette_${id}`] = Number(document.querySelector<HTMLInputElement>(`#vignette-${id}`)!.value);
  settings.io.scan_film = document.querySelector<HTMLSelectElement>("#scan-target")!.value === "film";
  settings.io.output_color_space = document.querySelector<HTMLSelectElement>("#output-colour")!.value;
  settings.io.output_gamut_compress.lightness_compression = document.querySelector<HTMLInputElement>("#gamut-lightness-active")!.checked
    ? ["threshold", "limit", "power"].map((name) => Number(document.querySelector<HTMLInputElement>(`#gamut-lightness-${name}`)!.value))
    : null;
  const recipe = currentRecipe();
  const selected = queue.find((item) => item.id === selectedId);
  if (document.querySelector<HTMLSelectElement>("#adjustment-scope")!.value === "photo" && selected) {
    selected.recipe = cloneRecipe(recipe);
    invalidateStoredResults([selected]);
  } else {
    if (selected) selected.recipe = undefined;
    sharedRecipe = cloneRecipe(recipe);
    invalidateStoredResults();
  }
  queueConfiguration(recipe);
  scheduleLivePreview();
  renderQueue();
}

rotateButton.addEventListener("click", () => {
  const item = queue.find((candidate) => candidate.id === selectedId);
  if (!item || !isProcessable(item)) return;
  item.rotation = (item.rotation + 1) % 4;
  invalidateStoredResults([item]);
  invalidateProcessedPreviews();
  renderSelected(item);
  renderQueue();
  scheduleLivePreview();
});

compareButton.addEventListener("click", () => {
  const item = queue.find((candidate) => candidate.id === selectedId);
  if (!item?.processedUrl) return;
  showingAfter = !showingAfter;
  renderSelected(item);
});

function setGamutLightnessEnabled(enabled: boolean) {
  for (const name of ["threshold", "limit", "power"]) document.querySelector<HTMLInputElement>(`#gamut-lightness-${name}`)!.disabled = !enabled;
}

for (const id of ["film-stock", "print-stock", "auto-exposure", "scan-target", "output-colour", "crop-aspect", "gamut-lightness-active"]) {
  document.querySelector(`#${id}`)!.addEventListener("change", () => {
    pushUndo();
    if (id === "film-stock") {
      const film = document.querySelector<HTMLSelectElement>("#film-stock")!;
      document.querySelector<HTMLSelectElement>("#scan-target")!.value =
        film.selectedOptions[0]?.dataset.scanTarget ?? "print";
    }
    if (id === "print-stock") {
      document.querySelector<HTMLSelectElement>("#scan-target")!.value =
        document.querySelector<HTMLSelectElement>("#print-stock")!.value === "none" ? "film" : "print";
    }
    if (id === "auto-exposure") {
      document.querySelector("#exposure-label")!.textContent = labelText(
        document.querySelector<HTMLInputElement>("#auto-exposure")!.checked ? "Exposure compensation" : "Exposure",
      );
    }
    if (id === "gamut-lightness-active") setGamutLightnessEnabled(document.querySelector<HTMLInputElement>("#gamut-lightness-active")!.checked);
    configure();
  });
}

for (const id of ["raw-white-balance", "raw-demosaic"]) document.querySelector(`#${id}`)!.addEventListener("change", async () => {
  try {
    const rawItems = queue.filter((candidate) => candidate.inspection?.isRaw);
    invalidateStoredResults(rawItems);
    queueConfiguration(currentRecipe());
    invalidateProcessedPreviews();
    for (const item of rawItems) {
      const bytes = item.sourceBytes!.slice(0);
      const previewPolicy = rawPreviewPolicy(!desktop, document.querySelector<HTMLSelectElement>("#raw-demosaic")!.value, item.inspection?.megapixels);
      const previewBytes = await askEngine({
        type: "preview",
        bytes,
        maximumDimension: previewPolicy.maximumDimension,
        developSensorData: previewPolicy.developSensorData,
        rawWhiteBalance: document.querySelector<HTMLSelectElement>("#raw-white-balance")!.value,
        rawDemosaic: previewPolicy.demosaic,
      }, [bytes]);
      const previousUrl = item.url;
      item.url = URL.createObjectURL(new Blob([previewBytes], { type: "image/jpeg" }));
      if (item.id === selectedId) renderSelected(item);
      if (previousUrl) setTimeout(() => URL.revokeObjectURL(previousUrl), 1000);
    }
    scheduleLivePreview();
  } catch (error) {
    notify(error instanceof Error ? error.message : String(error));
  }
});

function refreshOutputPreview() {
  if (exportMode !== "reference") return;
  invalidateProcessedPreviews();
  scheduleLivePreview();
}

document.querySelector<HTMLSelectElement>("#output-format")!.addEventListener("change", (event) => {
  invalidateStoredResults();
  refreshOutputPreview();
  document.querySelector<HTMLElement>("#quality-label")!.hidden = (event.currentTarget as HTMLSelectElement).value !== "jpeg";
});

undoButton.addEventListener("click", () => {
  const recipe = history.pop();
  if (!recipe) return;
  const selected = queue.find((item) => item.id === selectedId);
  if (document.querySelector<HTMLSelectElement>("#adjustment-scope")!.value === "photo" && selected) selected.recipe = cloneRecipe(recipe);
  else sharedRecipe = cloneRecipe(recipe);
  invalidateStoredResults(document.querySelector<HTMLSelectElement>("#adjustment-scope")!.value === "photo" && selected ? [selected] : queue);
  showRecipe(recipe);
  undoButton.disabled = history.length === 0;
});

document.querySelector("#save-recipe")!.addEventListener("click", () => {
  const recipe = currentRecipe(document.querySelector<HTMLInputElement>("#recipe-name")!.value.trim() || "Untitled recipe");
  const recipes = savedRecipeList();
  const existing = recipes.findIndex((item) => item.name === recipe.name);
  if (existing >= 0) recipes[existing] = recipe;
  else recipes.push(recipe);
  localStorage.setItem("spektra-recipes", JSON.stringify(recipes));
  refreshSavedRecipes();
  notify(`Saved ${recipe.name}.`);
});

savedRecipes.addEventListener("change", () => {
  if (!savedRecipes.value) return;
  const recipe = savedRecipeList()[Number(savedRecipes.value)];
  if (!recipe) return;
  try {
    validateRecipe(recipe);
  } catch (error) {
    notify(error instanceof Error ? error.message : String(error));
    return;
  }
  pushUndo();
  sharedRecipe = cloneRecipe(recipe);
  invalidateStoredResults();
  showRecipe(recipe);
});

document.querySelector("#export-recipe")!.addEventListener("click", () => {
  const recipe = currentRecipe(document.querySelector<HTMLInputElement>("#recipe-name")!.value.trim() || "Spektra recipe");
  download(new Blob([JSON.stringify(recipe, null, 2)], { type: "application/json" }), `${recipe.name.replace(/[^a-z0-9]+/gi, "-").toLowerCase()}.json`);
});

document.querySelector<HTMLInputElement>("#import-recipe")!.addEventListener("change", async (event) => {
  const picker = event.currentTarget as HTMLInputElement;
  const file = picker.files?.[0];
  picker.value = "";
  if (!file) return;
  try {
    const recipe = parseRecipe(await file.text());
    validateRecipe(recipe);
    pushUndo();
    sharedRecipe = cloneRecipe(recipe);
    invalidateStoredResults();
    showRecipe(recipe);
  } catch (error) {
    notify(error instanceof Error ? error.message : String(error));
  }
});

// Some touch and keyboard edits emit input without a final change. Use the
// same change handlers for those edits, including dynamically created sliders.
let editTimer = 0;
document.addEventListener("input", (event) => {
  const input = event.target;
  if (!(input instanceof HTMLInputElement) || !input.matches('input[type="range"], #super-advanced input[type="number"]')) return;
  input.dataset.editing = "true";
  window.clearTimeout(editTimer);
  editTimer = window.setTimeout(commitPendingControls, 200);
});

function commitPendingControls() {
  window.clearTimeout(editTimer);
  for (const input of document.querySelectorAll<HTMLInputElement>("input[data-editing]")) {
    if (input.value !== "") input.dispatchEvent(new Event("change", { bubbles: true }));
  }
}

exportButton.addEventListener("click", async () => {
  const item = queue.find((candidate) => candidate.id === selectedId);
  if (!item) return;
  commitPendingControls();
  const recipe = recipeForItem(item);
  window.clearTimeout(previewTimer);
  exportButton.disabled = true;
  cancelExportButton.hidden = false;
  exportProgress.hidden = false;
  setExportProgress(0, "Preparing export…");
  exportButton.textContent = labelText("Processing full pipeline…");
  const generation = engineGeneration;
  try {
    await configuration;
    if (generation !== engineGeneration) throw new Error("Export cancelled");
    const result = await processItem(item, setExportProgress, recipe);
    if (generation !== engineGeneration) throw new Error("Export cancelled");
    setExportProgress(95, "Saving file…");
    download(new Blob([result.bytes], { type: result.mime }), result.downloadAs);
    setExportProgress(100, "Complete");
    notify(`${exportMode === "fast" ? "Fast GPU" : "Reference Quality"} export complete.`);
  } catch (error) {
    notify(error instanceof Error ? error.message : String(error));
  } finally {
    window.clearInterval(exportActivityTimer);
    exportActivityTimer = 0;
    cancelExportButton.hidden = true;
    exportProgress.hidden = true;
    exportButton.textContent = labelText(exportMode === "fast" ? "Export with Fast GPU" : "Export reference quality");
    if (generation === engineGeneration) {
      if (webkit) {
        const selected = queue.find((candidate) => candidate.id === selectedId);
        if (selected) renderSelected(selected);
      } else {
        await restartEngine().catch((error) => notify(String(error)));
      }
    }
    renderQueue();
  }
});

cancelExportButton.addEventListener("click", () => {
  cancelExportButton.disabled = true;
  const restarting = restartEngine();
  notify("Export cancelled.");
  void restarting.catch((error) => notify(String(error))).finally(() => {
    cancelExportButton.disabled = false;
  });
});

cancelBatchButton.addEventListener("click", () => {
  cancelBatch = true;
  cancelBatchButton.disabled = true;
  batchLabel.textContent = "Stopping after current photo…";
});

exportQueueButton.addEventListener("click", async () => {
  const items = queue.filter(isProcessable);
  if (!items.length) return;
  commitPendingControls();
  window.clearTimeout(previewTimer);
  batchRunning = true;
  setEditingDisabled(true);
  cancelBatch = false;
  exportQueueButton.disabled = true;
  exportButton.disabled = true;
  cancelBatchButton.disabled = false;
  batchProgress.hidden = false;
  batchMeter.max = items.length;
  batchMeter.value = 0;
  let completed = 0;
  let wakeLock: WakeLockSentinel | undefined;
  try {
    wakeLock = await navigator.wakeLock?.request("screen").catch(() => undefined);
    await configuration;
    for (const item of items) {
      if (cancelBatch) break;
      batchLabel.textContent = `${completed + 1} of ${items.length} · ${item.file.name}`;
      await storeResult(item, await processItem(item));
      completed += 1;
      batchMeter.value = completed;
      renderQueue();
      setEditingDisabled(true);
    }
    notify(cancelBatch ? `Stopped after ${completed} file${completed === 1 ? "" : "s"}.` : `${completed} files ready to save.`);
  } catch (error) {
    notify(error instanceof Error ? error.message : String(error));
  } finally {
    await wakeLock?.release();
    batchRunning = false;
    setEditingDisabled(false);
    batchProgress.hidden = true;
    const selected = queue.find((item) => item.id === selectedId);
    if (selected) renderSelected(selected);
    renderQueue();
  }
});
/* ---------------------------------------------------------------- Lightroom */

const lightroomPanel = document.querySelector<HTMLElement>("#lightroom-panel")!;
const lightroomSignIn = document.querySelector<HTMLButtonElement>("#lightroom-signin")!;
const lightroomSignedIn = document.querySelector<HTMLElement>("#lightroom-signed-in")!;
const lightroomAlbum = document.querySelector<HTMLSelectElement>("#lightroom-album")!;
const lightroomNewAlbum = document.querySelector<HTMLInputElement>("#lightroom-new-album")!;
const lightroomCreateAlbum = document.querySelector<HTMLButtonElement>("#lightroom-create-album")!;
const lightroomUploadQueue = document.querySelector<HTMLButtonElement>("#lightroom-upload-queue")!;
const lightroomSignOut = document.querySelector<HTMLButtonElement>("#lightroom-signout")!;

let uploadingToLightroom = false;

function renderLightroom() {
  lightroomPanel.hidden = !lightroom.lightroomConfigured();
  const connected = lightroom.signedIn();
  lightroomSignIn.hidden = connected;
  lightroomSignedIn.hidden = !connected;
  lightroomUploadQueue.disabled = uploadingToLightroom || batchRunning || !queue.some((item) => item.result);
}

async function refreshAlbums() {
  const albums = await lightroom.listAlbums();
  const chosen = lightroomAlbum.value;
  lightroomAlbum.replaceChildren(new Option("All photos (no album)", ""));
  for (const album of albums) lightroomAlbum.append(new Option(album.name, album.id));
  lightroomAlbum.value = albums.some((a) => a.id === chosen) ? chosen : "";
}

/** Reads a finished result back out of OPFS as a File, ready to upload. */
async function storedFile(item: QueueItem) {
  const handle = await (await resultsDirectory()).getFileHandle(item.result!.storedAs);
  const stored = await handle.getFile();
  return new File([stored], item.result!.downloadAs, { type: item.result!.mime });
}

async function uploadItemToLightroom(item: QueueItem) {
  if (!item.result) return;
  try {
    await lightroom.uploadAsset(await storedFile(item), lightroomAlbum.value || undefined);
    notify(`Saved ${item.result.downloadAs} to Lightroom`);
    await removeStoredResult(item);
  } catch (error) {
    notify(error instanceof Error ? error.message : String(error));
  }
  renderLightroom();
}

async function uploadQueueToLightroom() {
  const pending = queue.filter((item) => item.result);
  if (!pending.length) return;
  uploadingToLightroom = true;
  setEditingDisabled(true);
  renderLightroom();
  let done = 0;
  let failed = 0;
  try {
    for (const item of pending) {
      if (!item.result) continue;
      try {
        await lightroom.uploadAsset(await storedFile(item), lightroomAlbum.value || undefined);
        await removeStoredResult(item);
        done++;
      } catch (error) {
        // One bad photo must not abandon the rest of the queue.
        failed++;
        notify(error instanceof Error ? error.message : String(error));
      }
      lightroomUploadQueue.textContent = `Saving to Lightroom… ${done + failed}/${pending.length}`;
    }
  } finally {
    uploadingToLightroom = false;
    lightroomUploadQueue.textContent = labelText("Save finished photos to Lightroom");
    setEditingDisabled(false);
    renderLightroom();
    renderQueue();
  }
  notify(failed ? `Saved ${done} to Lightroom, ${failed} failed` : `Saved ${done} to Lightroom`);
}

lightroomSignIn.addEventListener("click", () => {
  lightroom.beginSignIn().catch((error) => notify(String(error)));
});
lightroomSignOut.addEventListener("click", () => {
  lightroom.signOut();
  renderLightroom();
});
lightroomCreateAlbum.addEventListener("click", () => {
  const name = lightroomNewAlbum.value.trim();
  if (!name) return notify("Give the album a name first");
  void lightroom
    .createAlbum(name)
    .then(async (album) => {
      lightroomNewAlbum.value = "";
      await refreshAlbums();
      lightroomAlbum.value = album.id;
      notify(`Created album “${album.name}”`);
    })
    .catch((error) => notify(error instanceof Error ? error.message : String(error)));
});
lightroomUploadQueue.addEventListener("click", () => void uploadQueueToLightroom());

lightroom
  .completeSignIn()
  .then(async (justSignedIn) => {
    renderLightroom();
    if (lightroom.signedIn()) await refreshAlbums();
    if (justSignedIn) notify("Lightroom connected");
  })
  .catch((error) => {
    renderLightroom();
    notify(error instanceof Error ? error.message : String(error));
  });

initialize().catch((error) => {
  state.classList.add("error");
  state.lastChild!.textContent = "Engine failed to start";
  notify(String(error));
});

/* c8 ignore start -- platform registration is covered by the offline production-browser test. */
if ("serviceWorker" in navigator) {
  if (import.meta.env.PROD) {
    navigator.serviceWorker.register("/sw.js", { updateViaCache: "none" }).catch((error) => notify(`Offline install failed: ${error}`));
  } else if (["localhost", "127.0.0.1"].includes(location.hostname)) {
    Promise.all([
      navigator.serviceWorker.getRegistrations().then((registrations) => Promise.all(registrations.map((registration) => registration.unregister()))),
      caches.keys().then((names) => Promise.all(names.filter((name) => name.startsWith("spektra-mobile-")).map((name) => caches.delete(name)))),
    ]).catch((error) => notify(`Local cache cleanup failed: ${error}`));
  }
}
/* c8 ignore stop */
