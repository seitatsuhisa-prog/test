"use strict";

const DIRECTIONS = [
  { key: "front", label: "正面" },
  { key: "back", label: "背面" },
  { key: "side", label: "側面" },
  { key: "top", label: "上面" },
];

const MAX_EDGE = 1456; // Claude の画像最適サイズに合わせて長辺を縮小
const JPEG_QUALITY = 0.85;

const images = {}; // key -> data URL

const uploadGrid = document.getElementById("uploadGrid");
const analyzeBtn = document.getElementById("analyzeBtn");
const hintText = document.getElementById("hintText");
const loading = document.getElementById("loading");
const loadingMsg = document.getElementById("loadingMsg");
const errorBox = document.getElementById("errorBox");
const errorMsg = document.getElementById("errorMsg");
const results = document.getElementById("results");

const LOADING_MESSAGES = [
  "木目を読み取っています…",
  "導管の見え方から樹種をあたっています…",
  "エッジの積層を確かめています…",
  "金物と仕口を確認しています…",
  "寸法をあたっています…",
  "図面を起こしています…",
  "寸法線を引いています…",
];

let loadingTimer = null;

// ---- アップロードタイル生成 ----

for (const dir of DIRECTIONS) {
  const tile = document.createElement("label");
  tile.className = "upload-tile";
  tile.dataset.key = dir.key;
  tile.innerHTML = `
    <span class="tile-badge">${dir.label}</span>
    <span class="tile-label">${dir.label}</span>
    <span class="tile-hint">タップまたはドラッグで追加</span>
    <button type="button" class="tile-clear" title="削除">×</button>
    <input type="file" accept="image/*" capture="environment">
  `;
  uploadGrid.appendChild(tile);

  const input = tile.querySelector("input");
  input.addEventListener("change", () => {
    if (input.files && input.files[0]) setImage(dir.key, input.files[0], tile);
  });

  tile.querySelector(".tile-clear").addEventListener("click", (e) => {
    e.preventDefault();
    e.stopPropagation();
    clearImage(dir.key, tile, dir.label);
  });

  tile.addEventListener("dragover", (e) => {
    e.preventDefault();
    tile.classList.add("dragover");
  });
  tile.addEventListener("dragleave", () => tile.classList.remove("dragover"));
  tile.addEventListener("drop", (e) => {
    e.preventDefault();
    tile.classList.remove("dragover");
    const file = e.dataTransfer.files && e.dataTransfer.files[0];
    if (file && file.type.startsWith("image/")) setImage(dir.key, file, tile);
  });
}

async function setImage(key, file, tile) {
  try {
    const dataUrl = await resizeToDataUrl(file);
    images[key] = dataUrl;

    let preview = tile.querySelector(".tile-preview");
    if (!preview) {
      preview = document.createElement("img");
      preview.className = "tile-preview";
      preview.alt = "";
      tile.prepend(preview);
    }
    preview.src = dataUrl;
    tile.classList.add("filled");
  } catch {
    showError("画像の読み込みに失敗しました。別の写真をお試しください。");
  }
  updateState();
}

function clearImage(key, tile) {
  delete images[key];
  const preview = tile.querySelector(".tile-preview");
  if (preview) preview.remove();
  tile.classList.remove("filled");
  tile.querySelector("input").value = "";
  updateState();
}

function resizeToDataUrl(file) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    const url = URL.createObjectURL(file);
    img.onload = () => {
      URL.revokeObjectURL(url);
      const scale = Math.min(1, MAX_EDGE / Math.max(img.width, img.height));
      const w = Math.round(img.width * scale);
      const h = Math.round(img.height * scale);
      const canvas = document.createElement("canvas");
      canvas.width = w;
      canvas.height = h;
      canvas.getContext("2d").drawImage(img, 0, 0, w, h);
      resolve(canvas.toDataURL("image/jpeg", JPEG_QUALITY));
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error("image load failed"));
    };
    img.src = url;
  });
}

function updateState() {
  const count = DIRECTIONS.filter((d) => images[d.key]).length;
  analyzeBtn.disabled = count < 4;
  hintText.textContent =
    count < 4 ? `あと ${4 - count} 枚で解析できます` : "準備が整いました";
}

// ---- 解析 ----

analyzeBtn.addEventListener("click", async () => {
  hideError();
  results.classList.add("hidden");
  loading.classList.remove("hidden");
  analyzeBtn.disabled = true;
  startLoadingMessages();

  try {
    const res = await fetch("/api/analyze", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ images }),
    });

    if (!res.ok) {
      let detail = "解析に失敗しました。";
      try {
        const err = await res.json();
        if (err.detail) detail = err.detail;
      } catch { /* JSONでないエラー応答 */ }
      throw new Error(detail);
    }

    renderResults(await res.json());
  } catch (e) {
    showError(e.message || "通信に失敗しました。再試行してください。");
  } finally {
    stopLoadingMessages();
    loading.classList.add("hidden");
    analyzeBtn.disabled = false;
    updateState();
  }
});

function startLoadingMessages() {
  let i = 0;
  loadingMsg.textContent = LOADING_MESSAGES[0];
  loadingTimer = setInterval(() => {
    i = (i + 1) % LOADING_MESSAGES.length;
    loadingMsg.textContent = LOADING_MESSAGES[i];
  }, 7000);
}

function stopLoadingMessages() {
  if (loadingTimer) clearInterval(loadingTimer);
  loadingTimer = null;
}

function showError(msg) {
  errorMsg.textContent = msg;
  errorBox.classList.remove("hidden");
}

function hideError() {
  errorBox.classList.add("hidden");
}

// ---- 結果表示 ----

let lastSvg = "";

function renderResults(data) {
  document.getElementById("furnitureType").textContent = data.furniture_type;
  document.getElementById("styleNotes").textContent = data.style_notes;

  const d = data.overall_dimensions;
  document.getElementById("dims").innerHTML = `
    <span>幅 <b>${fmt(d.width_mm)}</b> mm</span>
    <span>奥行 <b>${fmt(d.depth_mm)}</b> mm</span>
    <span>高さ <b>${fmt(d.height_mm)}</b> mm</span>
  `;
  document.getElementById("dimsBasis").textContent = `寸法の根拠: ${d.basis}`;

  const tbody = document.getElementById("materialsBody");
  tbody.innerHTML = "";
  for (const m of data.materials) {
    const tr = document.createElement("tr");
    tr.appendChild(td(m.part));
    tr.appendChild(td(m.material));
    const confTd = document.createElement("td");
    const span = document.createElement("span");
    span.className = `conf conf-${m.confidence}`;
    span.textContent = m.confidence;
    confTd.appendChild(span);
    tr.appendChild(confTd);
    tr.appendChild(td(m.evidence));
    tr.appendChild(td(m.finish));
    tbody.appendChild(tr);
  }

  renderList("hardwareList", data.hardware, (h) => [h.name, h.location, h.notes]);
  renderList("joineryList", data.joinery, (j) => [j.technique, j.location, j.notes]);

  lastSvg = data.drawing_svg;
  const frame = document.getElementById("drawingFrame");
  frame.innerHTML = sanitizeSvg(lastSvg);

  document.getElementById("craftsmanNotes").textContent = data.craftsman_notes;
  document.getElementById("metaInfo").textContent =
    `解析モデル: ${data.model} ／ 入力 ${data.usage.input_tokens.toLocaleString()} トークン・出力 ${data.usage.output_tokens.toLocaleString()} トークン`;

  results.classList.remove("hidden");
  results.scrollIntoView({ behavior: "smooth", block: "start" });
}

function td(text) {
  const el = document.createElement("td");
  el.textContent = text;
  return el;
}

function renderList(id, items, pick) {
  const ul = document.getElementById(id);
  ul.innerHTML = "";
  if (!items.length) {
    const li = document.createElement("li");
    li.textContent = "確認できる該当箇所はありません";
    ul.appendChild(li);
    return;
  }
  for (const item of items) {
    const [main, loc, notes] = pick(item);
    const li = document.createElement("li");
    const b = document.createElement("b");
    b.textContent = main;
    li.appendChild(b);
    li.appendChild(document.createTextNode(`（${loc}）`));
    if (notes) {
      const sub = document.createElement("span");
      sub.className = "sub";
      sub.textContent = notes;
      li.appendChild(sub);
    }
    ul.appendChild(li);
  }
}

// SVG を DOM として解釈し、スクリプト類を除去して埋め込む
function sanitizeSvg(svgText) {
  const doc = new DOMParser().parseFromString(svgText, "image/svg+xml");
  const svg = doc.querySelector("svg");
  if (!svg || doc.querySelector("parsererror")) return "<p>図面の表示に失敗しました</p>";
  for (const el of svg.querySelectorAll("script, foreignObject")) el.remove();
  for (const el of svg.querySelectorAll("*")) {
    for (const attr of [...el.attributes]) {
      if (/^on/i.test(attr.name) || /javascript:/i.test(attr.value)) {
        el.removeAttribute(attr.name);
      }
    }
  }
  return svg.outerHTML;
}

document.getElementById("downloadSvg").addEventListener("click", () => {
  if (!lastSvg) return;
  const blob = new Blob([lastSvg], { type: "image/svg+xml" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = "三面図.svg";
  a.click();
  URL.revokeObjectURL(url);
});

function fmt(n) {
  return Math.round(n).toLocaleString();
}
