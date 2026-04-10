const stateEl = document.getElementById("state");
const periodEl = document.getElementById("period");
const refreshBtnEl = document.getElementById("refreshBtn");
const switchTileBtnEl = document.getElementById("switchTileBtn");
const toggleGlobeBtnEl = document.getElementById("toggleGlobeBtn");
const customControlsEl = document.getElementById("customControls");
const startTimeInputEl = document.getElementById("startTimeInput");
const endTimeInputEl = document.getElementById("endTimeInput");
const playBtnEl = document.getElementById("playBtn");
const speedBtnEl = document.getElementById("speedBtn");
const timelinePanelEl = document.getElementById("timelinePanel");
const timelineRangeEl = document.getElementById("timelineRange");
const playCurrentTimeEl = document.getElementById("playCurrentTime");
const playProgressEl = document.getElementById("playProgress");
const playStartTimeEl = document.getElementById("playStartTime");
const playEndTimeEl = document.getElementById("playEndTime");
const updatedAtEl = document.getElementById("updatedAt");
const cacheHitEl = document.getElementById("cacheHit");
const totalCountEl = document.getElementById("totalCount");
const tileProviderNameEl = document.getElementById("tileProviderName");
const eventListEl = document.getElementById("eventList");
const globeCardEl = document.getElementById("globe-card");
const globeCardContentEl = document.getElementById("globe-card-content");
const globeCardCloseEl = document.getElementById("globe-card-close");
const globeDayNightBtnEl    = document.getElementById("globeDayNightBtn");
const globeHeatmapBtnEl     = document.getElementById("globeHeatmapBtn");
const globeAutoRotateBtnEl  = document.getElementById("globeAutoRotateBtn");
const magMinSelectEl        = document.getElementById("magMinSelect");
const magMaxSelectEl        = document.getElementById("magMaxSelect");

// ─── IndexedDB 持久化层 ─────────────────────────────────────────────────────
const IDB_NAME = "EarthquakeDataViewer";
const IDB_VERSION = 1;
const IDB_STORE_EVENTS = "events";
const IDB_STORE_META = "syncMeta";

function openIDB() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(IDB_NAME, IDB_VERSION);
    req.onupgradeneeded = (e) => {
      const db = e.target.result;
      if (!db.objectStoreNames.contains(IDB_STORE_EVENTS)) {
        db.createObjectStore(IDB_STORE_EVENTS, { keyPath: "event_id" });
      }
      if (!db.objectStoreNames.contains(IDB_STORE_META)) {
        db.createObjectStore(IDB_STORE_META);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function idbGetAllEvents() {
  try {
    const db = await openIDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(IDB_STORE_EVENTS, "readonly");
      const store = tx.objectStore(IDB_STORE_EVENTS);
      const req = store.getAll();
      req.onsuccess = () => resolve(req.result || []);
      req.onerror = () => reject(req.error);
    });
  } catch {
    return [];
  }
}

const IDB_EVENT_KEYS = [
  "event_id", "occurred_at", "latitude", "longitude", "magnitude",
  "depth", "location", "source", "source_url", "_updated_at",
];

function sanitizeEventForIDB(event) {
  const clean = {};
  for (const k of IDB_EVENT_KEYS) {
    if (event[k] !== undefined) clean[k] = event[k];
  }
  return clean;
}

async function idbPutEvents(events) {
  if (!events || events.length === 0) return;
  try {
    const db = await openIDB();
    const tx = db.transaction(IDB_STORE_EVENTS, "readwrite");
    const store = tx.objectStore(IDB_STORE_EVENTS);
    for (const event of events) {
      if (event.event_id) store.put(sanitizeEventForIDB(event));
    }
    return new Promise((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch (e) {
    console.warn("[IDB] putEvents failed:", e.message || e);
  }
}

async function idbGetMeta(key) {
  try {
    const db = await openIDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(IDB_STORE_META, "readonly");
      const store = tx.objectStore(IDB_STORE_META);
      const req = store.get(key);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => reject(req.error);
    });
  } catch {
    return null;
  }
}

async function idbSetMeta(key, value) {
  try {
    const db = await openIDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(IDB_STORE_META, "readwrite");
      const store = tx.objectStore(IDB_STORE_META);
      store.put(value, key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch (e) {
    console.warn("[IDB] setMeta failed:", e.message || e);
  }
}

async function idbClearOldEvents(maxAgeDays = 35) {
  try {
    const cutoff = Date.now() - maxAgeDays * 24 * 60 * 60 * 1000;
    const db = await openIDB();
    const tx = db.transaction(IDB_STORE_EVENTS, "readwrite");
    const store = tx.objectStore(IDB_STORE_EVENTS);
    const req = store.openCursor();
    req.onsuccess = (e) => {
      const cursor = e.target.result;
      if (!cursor) return;
      const event = cursor.value;
      const ts = new Date(event.occurred_at).getTime();
      if (Number.isFinite(ts) && ts < cutoff) {
        cursor.delete();
      }
      cursor.continue();
    };
    return new Promise((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch (e) {
    console.warn("[IDB] clearOld failed:", e.message || e);
  }
}

// ─── 常量 ────────────────────────────────────────────────────────────────────
const TILE_BOOT_TIMEOUT_MS = 7000;
const TILE_ERROR_THRESHOLD = 8;
const PLAYBACK_BASE_DURATION_MS = 30 * 1000;
const PLAYBACK_TICK_MS = 200;
const CUSTOM_EVENTS_CACHE_TTL_MS = 5 * 60 * 1000;
const GENERAL_EVENTS_CACHE_TTL_MS = 5 * 60 * 1000;
const MAX_RENDER_POINTS_BY_PERIOD = {
  "1h": 800,
  "24h": 1200,
  "7d": 2200,
  "30d": 3200,
  "365d": 3800,
  "3y": 5000,
  "5y": 6000,
  "10y": 8000,
  "30y": 10000,
  custom: 5000,
  all: 5000,
};
const buildSecondLayerData =
  globalThis.EnrichmentLinks?.buildSecondLayerData ||
  (() => ({ keyword: { zh: "", en: "" }, links: [] }));

const map = L.map("map", {
  worldCopyJump: true,
  zoomControl: false,
  minZoom: 2,
  maxZoom: 13,
}).setView([20, 0], 2);

// 将缩放控件移到右上角，避免与左上角信息面板重叠
L.control.zoom({ position: "topright" }).addTo(map);

// Prefer providers that are generally reachable from mainland China.
const TILE_PROVIDERS = [
  {
    name: "高德地图（国内）",
    url: "https://webrd0{s}.is.autonavi.com/appmaptile?lang=zh_cn&size=1&scale=1&style=8&x={x}&y={y}&z={z}",
    options: {
      subdomains: ["1", "2", "3", "4"],
      maxZoom: 18,
      attribution: '&copy; [AutoNavi](https://www.amap.com/)',
    },
  },
  {
    name: "OpenStreetMap",
    url: "https://tile.openstreetmap.org/{z}/{x}/{y}.png",
    options: {
      maxZoom: 19,
      attribution: "&copy; OpenStreetMap contributors",
    },
  },
  {
    name: "CARTO Light",
    url: "https://basemaps.cartocdn.com/light_all/{z}/{x}/{y}.png",
    options: {
      maxZoom: 20,
      attribution:
        '&copy; OpenStreetMap contributors &copy; <a href="https://carto.com/attributions">CARTO</a>',
    },
  },
];

let currentTileIndex = -1;
let currentTileLayer = null;
let tileErrorCount = 0;
let tileLoadedOnce = false;
let tileBootTimer = null;
let autoTried = new Set();
let playbackTimer = null;
let playbackSpeed = 1;
let customEventsCache = [];
let customEventTimesCache = [];
let customEventsCacheFetchedAt = 0;
let customRangeMs = null;
let customRangeEventsAsc = [];
let customRangeEventsDesc = [];
let customRangeEventTimesAsc = [];
let currentPlaybackMs = null;
let timelineInputRafId = null;
let timelinePendingSliderValue = null;
let latestPulseMeta = null;
let globalEventsDescCache = [];
let globalEventTimesDescCache = [];
let globalEventsMetaCache = null;
let globalEventsCacheFetchedAt = 0;
let globalEventsFetchPromise = null;
let lastRenderedEvents = [];
let lastKnownLatestEventMs = null;
let _loadGeneration = 0;
let hasBaselineForNewEventAlert = false;
let audioCtx = null;
let audioUnlocked = false;

function setTileProviderLabel(text) {
  tileProviderNameEl.textContent = text;
}

function clearTileBootTimer() {
  if (tileBootTimer) {
    clearTimeout(tileBootTimer);
    tileBootTimer = null;
  }
}

function mountTileProvider(index, reason = "init") {
  const provider = TILE_PROVIDERS[index];
  if (!provider) return;

  if (currentTileLayer) {
    currentTileLayer.off();
    map.removeLayer(currentTileLayer);
  }

  if (reason !== "auto") {
    autoTried = new Set();
  }
  autoTried.add(index);
  currentTileIndex = index;
  tileErrorCount = 0;
  tileLoadedOnce = false;
  clearTileBootTimer();
  setTileProviderLabel(provider.name);

  const layer = L.tileLayer(provider.url, {
    ...provider.options,
    keepBuffer: 6,
    updateWhenZooming: true, // 缩放动画期间持续更新瓦片，确保与地震层同步（触摸板 pinch zoom 关键）
    updateWhenIdle: false,   // 拖动时持续补加载，不等松手才加载
  });

  layer.on("tileload", () => {
    tileLoadedOnce = true;
    clearTileBootTimer();
  });

  layer.on("load", () => {
    tileLoadedOnce = true;
    clearTileBootTimer();
  });

  layer.on("tileerror", () => {
    tileErrorCount += 1;
    if (!tileLoadedOnce && tileErrorCount >= TILE_ERROR_THRESHOLD) {
      setState("error", `底图 ${provider.name} 不可用，自动切换中...`);
      switchToNextProvider("auto");
    }
  });

  currentTileLayer = layer.addTo(map);

  tileBootTimer = setTimeout(() => {
    if (!tileLoadedOnce) {
      setState("error", `底图 ${provider.name} 超时，自动切换中...`);
      switchToNextProvider("auto");
    }
  }, TILE_BOOT_TIMEOUT_MS);
}

function fallbackNoBaseMap() {
  clearTileBootTimer();
  if (currentTileLayer) {
    currentTileLayer.off();
    map.removeLayer(currentTileLayer);
    currentTileLayer = null;
  }
  setTileProviderLabel("无底图（仅地震图层）");
  setState("error", "底图服务暂不可用，已降级为仅地震图层");
}

function switchToNextProvider(reason = "manual") {
  if (reason === "manual") {
    const next = (currentTileIndex + 1 + TILE_PROVIDERS.length) % TILE_PROVIDERS.length;
    mountTileProvider(next, "manual");
    setState("loading", `已切换到底图：${TILE_PROVIDERS[next].name}`);
    return;
  }

  for (let step = 1; step <= TILE_PROVIDERS.length; step += 1) {
    const next = (currentTileIndex + step) % TILE_PROVIDERS.length;
    if (!autoTried.has(next)) {
      mountTileProvider(next, "auto");
      return;
    }
  }
  fallbackNoBaseMap();
}

const defaultTileIndex = Math.max(
  0,
  TILE_PROVIDERS.findIndex((p) => p.name === "CARTO Light")
);
mountTileProvider(defaultTileIndex, "init");

// zoomend 后只需更新脉冲标记尺寸（底图由 Leaflet 原生处理，不需要 redraw）
map.on("zoomend", renderLatestPulseMarker);

if ("serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("/sw.js").catch(() => {});
  });
}

const areaLayer = L.layerGroup().addTo(map);
const centerLayer = L.layerGroup().addTo(map);
const pulseLayer = L.layerGroup().addTo(map);
// 播放动画专用图层：临时的 divIcon 入场动画标记，动画结束自动移除
const animLayer = L.layerGroup().addTo(map);
const mapCircleRenderer = L.canvas({ padding: 0.5 });
let hasFitted = false;

function stopPlayback() {
  if (playbackTimer) {
    clearInterval(playbackTimer);
    playbackTimer = null;
  }
  playBtnEl.textContent = "播放";
  animLayer.clearLayers();
  _animatedEventIds.clear();
  _pendingAnimationIds.clear();
}

function fmtTime(iso) {
  if (!iso) return "--";
  return new Date(iso).toLocaleString("zh-CN", { hour12: false });
}

function fmtCoord(lat, lon) {
  if (lat == null || lon == null) return "--";
  return `${Number(lat).toFixed(3)}, ${Number(lon).toFixed(3)}`;
}

function fmtMag(mag) {
  if (mag == null || Number.isNaN(Number(mag))) return "--";
  return `M ${Number(mag).toFixed(1)}`;
}

function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function buildPopupHtml(item, lat, lon) {
  const latNum = lat ?? Number(item.latitude);
  const lonNum = lon ?? Number(item.longitude);
  return `
    <div class="popup-title">${escapeHtml(fmtMag(item.magnitude))} ${escapeHtml(item.location || "--")}</div>
    <div>时间：${escapeHtml(fmtTime(item.occurred_at))}</div>
    <div>坐标：${escapeHtml(fmtCoord(latNum, lonNum))}</div>
    <div>来源：${escapeHtml(item.source || "--")}</div>
    ${buildSecondLayerHtml(item)}
  `;
}

function buildSecondLayerHtml(item) {
  const secondLayer = buildSecondLayerData(item);
  const linkRows = secondLayer.links
    .map(
      (link) => `
      <a class="popup-link popup-link-${escapeHtml(link.type)}"
         href="${escapeHtml(link.url)}"
         target="_blank"
         rel="noopener noreferrer"
      >${escapeHtml(link.label)}</a>
    `
    )
    .join("");
  const keywords = [secondLayer.keyword?.zh, secondLayer.keyword?.en].filter(Boolean).join(" | ");
  return `
    <div class="popup-enrichment">
      <div class="popup-subtitle">延伸检索</div>
      <div class="popup-keywords">${escapeHtml(keywords || "--")}</div>
      <div class="popup-links">${linkRows || "<span>暂无链接</span>"}</div>
    </div>
  `;
}

function magToColor(mag) {
  const m = Number.isFinite(Number(mag)) ? Number(mag) : 0;
  const clamped = Math.max(2, Math.min(8, m));
  const ratio = (clamped - 2) / 6;
  const hue = Math.round(120 * (1 - ratio));
  return `hsl(${hue}, 85%, 47%)`;
}

function magToRadiusMeters(mag) {
  const m = Number.isFinite(Number(mag)) ? Number(mag) : 2;
  const base = 22000 * Math.pow(2, Math.max(0, m - 2));
  return Math.max(30000, Math.min(1000000, base));
}

function metersPerPixelAt(lat, lon) {
  const center = L.latLng(lat, lon);
  const p1 = map.latLngToLayerPoint(center);
  const p2 = L.point(p1.x + 1, p1.y);
  const latLng2 = map.layerPointToLatLng(p2);
  const mpp = map.distance(center, latLng2);
  return Number.isFinite(mpp) && mpp > 0 ? mpp : null;
}

function calcPulseDiameterPx(lat, lon, radiusMeters) {
  const mpp = metersPerPixelAt(lat, lon);
  if (!mpp) return 24;
  const radiusPx = radiusMeters / mpp;
  return Math.max(20, Math.min(1800, radiusPx * 2));
}

function renderLatestPulseMarker() {
  pulseLayer.clearLayers();
  if (!latestPulseMeta) return;

  const diameterPx = calcPulseDiameterPx(
    latestPulseMeta.lat,
    latestPulseMeta.lon,
    latestPulseMeta.radiusMeters
  );
  const corePx = Math.max(10, Math.min(28, Math.round(diameterPx * 0.07)));
  const iconHtml = `
    <div class="pulse-wrapper" style="--pulse-size:${diameterPx}px;--pulse-color:${latestPulseMeta.color};--pulse-core-size:${corePx}px;">
      <span class="pulse-core"></span>
      <span class="pulse-ring pulse-ring-1"></span>
      <span class="pulse-ring pulse-ring-2"></span>
      <span class="pulse-ring pulse-ring-3"></span>
    </div>
  `;
  L.marker([latestPulseMeta.lat, latestPulseMeta.lon], {
    icon: L.divIcon({
      className: "quake-pulse-icon",
      html: iconHtml,
      iconSize: [diameterPx, diameterPx],
      iconAnchor: [diameterPx / 2, diameterPx / 2],
    }),
    interactive: false,
  }).addTo(pulseLayer);
}

function setState(type, text) {
  stateEl.className = `state ${type}`;
  stateEl.textContent = text;
}

function getEventTimeMs(item) {
  const t = new Date(item.occurred_at).getTime();
  return Number.isFinite(t) ? t : null;
}

function lowerBound(sortedNums, target) {
  let l = 0;
  let r = sortedNums.length;
  while (l < r) {
    const m = Math.floor((l + r) / 2);
    if (sortedNums[m] < target) l = m + 1;
    else r = m;
  }
  return l;
}

function upperBound(sortedNums, target) {
  let l = 0;
  let r = sortedNums.length;
  while (l < r) {
    const m = Math.floor((l + r) / 2);
    if (sortedNums[m] <= target) l = m + 1;
    else r = m;
  }
  return l;
}

function getPeriodWindowMs(period) {
  const ONE_HOUR_MS = 60 * 60 * 1000;
  const ONE_DAY_MS = 24 * ONE_HOUR_MS;
  const windows = {
    "1h": ONE_HOUR_MS,
    "24h": ONE_DAY_MS,
    "7d": 7 * ONE_DAY_MS,
    "30d": 30 * ONE_DAY_MS,
    "365d": 365 * ONE_DAY_MS,
    "3y": 3 * 365 * ONE_DAY_MS,
    "5y": 5 * 365 * ONE_DAY_MS,
    "10y": 10 * 365 * ONE_DAY_MS,
    "30y": 30 * 365 * ONE_DAY_MS,
  };
  return windows[period] || windows["30d"];
}

function getMagRange() {
  const min = parseFloat(magMinSelectEl.value) || 0;
  const max = parseFloat(magMaxSelectEl.value) || 10;
  return { min, max };
}

function applyMagFilter(events) {
  if (!Array.isArray(events)) return [];
  const { min, max } = getMagRange();
  if (min <= 0 && max >= 10) return events;
  return events.filter((e) => {
    const m = Number(e.magnitude) || 0;
    return m >= min && m <= max;
  });
}

function isMagFilterActive() {
  const { min, max } = getMagRange();
  return min > 0 || max < 10;
}

function limitEventsForRender(period, eventsDesc) {
  const list = Array.isArray(eventsDesc) ? eventsDesc : [];
  const maxCount = MAX_RENDER_POINTS_BY_PERIOD[period] || 3000;
  if (list.length <= maxCount) return list;

  // Keep recent events dense, sample older tail evenly.
  const keepRecent = Math.min(1200, maxCount);
  const selected = list.slice(0, keepRecent);
  const remainSlots = maxCount - keepRecent;
  if (remainSlots <= 0) return selected;

  const tail = list.slice(keepRecent);
  const step = tail.length / remainSlots;
  for (let i = 0; i < remainSlots; i += 1) {
    const idx = Math.min(tail.length - 1, Math.floor(i * step));
    if (idx >= 0) selected.push(tail[idx]);
  }
  return selected;
}

function toLocalInputValue(dateObj) {
  const pad = (n) => String(n).padStart(2, "0");
  const y = dateObj.getFullYear();
  const m = pad(dateObj.getMonth() + 1);
  const d = pad(dateObj.getDate());
  const hh = pad(dateObj.getHours());
  const mm = pad(dateObj.getMinutes());
  return `${y}-${m}-${d}T${hh}:${mm}`;
}

function setTimelineUi(ms) {
  if (!customRangeMs || !Number.isFinite(ms)) return;
  const [startMs, endMs] = customRangeMs;
  const clamped = Math.max(startMs, Math.min(endMs, ms));
  const ratio = (clamped - startMs) / Math.max(1, endMs - startMs);
  const sliderValue = Math.round(ratio * 1000);
  timelineRangeEl.value = String(sliderValue);
  playCurrentTimeEl.textContent = fmtTime(new Date(clamped).toISOString());
  playProgressEl.textContent = `${Math.round(ratio * 100)}%`;
}

function renderAtTimeMs(ms) {
  if (!customRangeMs) return;
  const [startMs, endMs] = customRangeMs;
  const clamped = Math.max(startMs, Math.min(endMs, ms));

  // 记录上一帧可见数量，用于找出本帧新增的地震点（仅播放时使用）
  const prevCount = currentPlaybackMs !== null
    ? upperBound(customRangeEventTimesAsc, currentPlaybackMs)
    : 0;

  currentPlaybackMs = clamped;
  const visibleCount = upperBound(customRangeEventTimesAsc, clamped);
  const desc = customRangeEventsAsc.slice(0, visibleCount).reverse();
  const renderDesc = limitEventsForRender("custom", desc);
  const magFiltered = applyMagFilter(renderDesc);

  renderBoth(magFiltered);
  renderList(magFiltered);
  totalCountEl.textContent = String(isMagFilterActive() ? magFiltered.length : desc.length);
  setTimelineUi(clamped);

  // 播放期间，为首次出现的地震点触发入场动画（3D/2D 各自使用对应实现）
  if (playbackTimer && visibleCount > prevCount) {
    const newEvents = customRangeEventsAsc.slice(prevCount, visibleCount);
    if (isGlobeMode && globeInstance) {
      scheduleGlobeEqAnimation(newEvents);
    } else if (!isGlobeMode) {
      scheduleMapEqAnimation(newEvents);
    }
  }
}

/**
 * 启动单个 animInner 元素的 easeOutCirc 弹入动画（rAF 驱动，~450ms）
 */
function _runGlobeEqAnimation(animEl) {
  const ANIM_DURATION = 450;
  const animStart = performance.now();

  (function tick(now) {
    if (!animEl.isConnected) {
      animEl.style.transform = "";
      animEl.style.opacity   = "";
      return;
    }
    const t       = Math.min(1, (now - animStart) / ANIM_DURATION);
    const scale   = easeOutCirc(t);
    const opacity = Math.min(1, t * 2.5); // 前 40% 完成淡入，避免缩放中途半透明
    animEl.style.transform = `scale(${scale.toFixed(4)})`;
    animEl.style.opacity   = opacity.toFixed(4);
    if (t < 1) {
      requestAnimationFrame(tick);
    } else {
      animEl.style.transform = "";
      animEl.style.opacity   = "";
    }
  })(performance.now());
}

/**
 * 为首次出现的地震点触发 easeOutCirc 弹入动画（~450ms）。
 *
 * 核心设计：
 * ─ 动画施加在 animInner（wrapper 的第一个子元素），而非 wrapper 本身。
 *   Globe.gl CSS3DRenderer 直接往 wrapper.style.transform 写入 matrix3d(...)，
 *   对 wrapper 做 transform 动画会被每帧覆盖；
 *   清理时清除 wrapper.style.transform="" 会抹掉 Globe.gl 定位矩阵，造成闪烁 bug。
 * ─ _pendingAnimationIds：在 scheduleGlobeEqAnimation 调用时立即标记，
 *   makeGlobeEqElement 创建元素时发现标记就预隐藏（opacity:0 scale:0），
 *   从源头消除"元素先以全尺寸显示 80ms 再突然跳回 0"的跳变感。
 * ─ rAF 驱动而非 CSS @keyframes：避免 DOM 重插时 CSS 动画自动重播导致批量消失 bug。
 * ─ _animatedEventIds 保证每次播放每个地震点只动画一次。
 */
function scheduleGlobeEqAnimation(newEvents) {
  if (!newEvents.length || !globeInstance) return;
  const toAnimate = newEvents.filter(e => e.event_id && !_animatedEventIds.has(e.event_id));
  if (!toAnimate.length) return;

  const container = document.getElementById("globe");
  if (!container) return;

  // 立即标记为"待动画"——makeGlobeEqElement 创建时会预隐藏这些元素，
  // 从而消除 80ms 等待期间的全尺寸闪现跳变
  for (const e of toAnimate) {
    if (e.event_id) _pendingAnimationIds.add(e.event_id);
  }

  // 等 Globe.gl 完成当前帧渲染（~80ms）再找 DOM 元素并启动动画
  setTimeout(() => {
    for (const event of toAnimate) {
      const id = event.event_id;
      if (!id || _animatedEventIds.has(id)) continue;

      _pendingAnimationIds.delete(id); // 无论是否找到元素都清除标记

      const el     = container.querySelector(`[data-event-id="${CSS.escape(id)}"]`);
      const animEl = el?.firstElementChild; // animInner div（Globe.gl 不管理此层）
      if (!el || !animEl) continue;

      _animatedEventIds.add(id);
      _runGlobeEqAnimation(animEl);
    }
  }, 80);
}

/** 同步渲染地图层和 Globe（两者只有一个可见，但都更新确保切换后数据正确） */
function renderBoth(events) {
  renderMap(events);
  if (isGlobeMode) {
    if (!globeInstance) {
      initGlobe();
      globeInstance?.width(window.innerWidth).height(window.innerHeight);
    }
    if (!globeInstance) return;
    if (_globeReady) {
      renderGlobe(events);
    } else {
      _globePendingEvents = events;
    }
  }
}

function fitMapToEvents(events) {
  if (isGlobeMode) return;  // Globe 模式不做 2D fitBounds
  const pts = events
    .map((e) => [Number(e.latitude), Number(e.longitude)])
    .filter(([lat, lon]) => Number.isFinite(lat) && Number.isFinite(lon));
  if (pts.length > 0) {
    map.fitBounds(pts, { padding: [40, 40], maxZoom: 6 });
  }
}

function renderList(events) {
  const top = events.slice(0, 8);
  lastRenderedEvents = events;
  eventListEl.innerHTML = top
    .map(
      (item, idx) => `
      <li data-event-idx="${idx}" title="点击定位到地图中心">
        <div class="row1">
          <span class="mag">${fmtMag(item.magnitude)}</span>
          <span>${fmtTime(item.occurred_at)}</span>
        </div>
        <div class="row2">${item.location || "--"} (${item.source || "--"})</div>
      </li>
    `
    )
    .join("");
}

function flyToEvent(event) {
  if (!event) return;
  const lat = Number(event.latitude);
  const lon = Number(event.longitude);
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return;
  const nextZoom = Math.max(map.getZoom(), 6);
  map.flyTo([lat, lon], nextZoom, { duration: 0.8 });
  setState("success", `已定位到：${fmtMag(event.magnitude)} ${event.location || "--"}`);
}

function getAudioContext() {
  if (audioCtx) return audioCtx;
  const Ctx = window.AudioContext || window.webkitAudioContext;
  if (!Ctx) return null;
  audioCtx = new Ctx();
  return audioCtx;
}

function unlockAudio() {
  if (audioUnlocked) return;
  const ctx = getAudioContext();
  if (!ctx) return;
  ctx.resume().catch(() => {});
  audioUnlocked = true;
}

function playBubbleAlert() {
  const ctx = getAudioContext();
  if (!ctx) return;
  if (ctx.state === "suspended") {
    ctx.resume().catch(() => {});
  }

  [0, 0.35].forEach((d) => {
    const t = ctx.currentTime + d;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = "sine";
    osc.frequency.setValueAtTime(880, t);
    osc.frequency.exponentialRampToValueAtTime(660, t + 0.8);
    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.exponentialRampToValueAtTime(0.08, t + 0.015);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.9);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(t);
    osc.stop(t + 0.95);
  });
}

function detectAndNotifyNewEvent(data, trigger) {
  if (!data || !Array.isArray(data.events) || data.events.length === 0) return;
  const latest = data.events[0];
  const latestMs = getEventTimeMs(latest);
  if (latestMs == null) return;

  if (!hasBaselineForNewEventAlert) {
    hasBaselineForNewEventAlert = true;
    lastKnownLatestEventMs = latestMs;
    return;
  }

  const shouldCheck = trigger === "manual_refresh" || trigger === "auto_refresh";
  if (shouldCheck && latestMs > (lastKnownLatestEventMs || 0)) {
    playBubbleAlert();
    autoFocusNewEvent(latest);
  }

  if (latestMs > (lastKnownLatestEventMs || 0)) {
    lastKnownLatestEventMs = latestMs;
  }
}

function autoFocusNewEvent(event) {
  if (!event) return;
  const lat = Number(event.latitude);
  const lon = Number(event.longitude);
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return;

  const magStr = fmtMag(event.magnitude);
  const locStr = event.location || "--";
  setState("success", `检测到新地震：${magStr} ${locStr}（${fmtTime(event.occurred_at)}），自动聚焦中…`);

  if (isGlobeMode && globeInstance) {
    hideGlobeCard();
    globeInstance.pointOfView({ lat, lng: lon, altitude: 1.2 }, 1200);
    setTimeout(() => {
      showGlobeCard(event, {
        clientX: window.innerWidth / 2,
        clientY: window.innerHeight / 2,
      });
    }, 1300);
  } else {
    const nextZoom = Math.max(map.getZoom(), 5);
    map.flyTo([lat, lon], nextZoom, { duration: 1.2 });
  }
}

function renderMap(events) {
  areaLayer.clearLayers();
  centerLayer.clearLayers();

  const bounds = [];
  let latestPulse = null;

  for (const item of events) {
    const lat = Number(item.latitude);
    const lon = Number(item.longitude);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;

    const color = magToColor(item.magnitude);
    const radius = magToRadiusMeters(item.magnitude);

    const popup = buildPopupHtml(item, lat, lon);

    L.circle([lat, lon], {
      renderer: mapCircleRenderer,
      radius,
      color,
      weight: 1.2,
      fillColor: color,
      fillOpacity: 0.22,
    })
      .bindPopup(popup)
      .addTo(areaLayer);

    L.circleMarker([lat, lon], {
      renderer: mapCircleRenderer,
      radius: 3.5,
      color: "#ffffff",
      weight: 1.5,
      fillColor: color,
      fillOpacity: 1,
    })
      .bindPopup(popup)
      .addTo(centerLayer);

    const eventMs = getEventTimeMs(item);
    if (eventMs != null && (!latestPulse || eventMs > latestPulse.ms)) {
      latestPulse = { ms: eventMs, lat, lon, color, radiusMeters: radius };
    }

    bounds.push([lat, lon]);
  }

  // Only the latest earthquake in current query range has pulse effect.
  latestPulseMeta = latestPulse;
  renderLatestPulseMarker();

  if (!hasFitted && bounds.length > 0) {
    hasFitted = true;
    map.fitBounds(bounds, { padding: [40, 40], maxZoom: 4 });
  }
}

/**
 * 2D 地图播放入场动画：为首次出现的地震点在 animLayer 上叠加临时 divIcon 标记，
 * 用 easeOutCirc + rAF 驱动从 scale(0)/opacity(0) 展开，动画结束后自动移除标记。
 * 与 scheduleGlobeEqAnimation 共享 _animatedEventIds / _pendingAnimationIds / _runGlobeEqAnimation。
 */
function scheduleMapEqAnimation(newEvents) {
  if (!newEvents.length) return;
  const toAnimate = newEvents.filter(e => e.event_id && !_animatedEventIds.has(e.event_id));
  if (!toAnimate.length) return;

  for (const event of toAnimate) {
    const id = event.event_id;
    if (!id) continue;

    _animatedEventIds.add(id);

    const lat = Number(event.latitude);
    const lon = Number(event.longitude);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;

    const color    = magToColor(event.magnitude);
    const mag      = Number(event.magnitude) || 2;
    // 点尺寸与震级挂钩（对应 circleMarker 3.5px 半径的视觉感），单位 px
    const dotSize  = Math.max(8, Math.min(20, 5 + mag * 1.8)) | 0;
    const half     = dotSize / 2;
    const glow     = Math.round(dotSize * 0.9);

    const icon = L.divIcon({
      className: "", // 清除 Leaflet 默认 white-bg + border 样式
      html: `<div data-map-eq-anim style="
        width:${dotSize}px;height:${dotSize}px;
        border-radius:50%;
        background:${color};
        border:1.5px solid rgba(255,255,255,0.85);
        box-shadow:0 0 ${glow}px ${color}cc;
        transform-origin:center;
        opacity:0;
        transform:scale(0);
      "></div>`,
      iconSize:   [dotSize, dotSize],
      iconAnchor: [half,    half],
    });

    const marker = L.marker([lat, lon], { icon, interactive: false, zIndexOffset: 900 });
    marker.addTo(animLayer);

    // 取到 divIcon 里 data-map-eq-anim 元素，复用 Globe 的 rAF 动画函数
    const dotEl = marker.getElement()?.querySelector("[data-map-eq-anim]");
    if (!dotEl) {
      animLayer.removeLayer(marker);
      continue;
    }

    _runGlobeEqAnimation(dotEl);

    // 动画完成（450ms）后再等 60ms 移除标记，避免清 inline-style 瞬间闪烁
    setTimeout(() => animLayer.removeLayer(marker), 510);
  }
}

function render(data) {
  updatedAtEl.textContent = fmtTime(data.meta?.cached_at) || "--";
  cacheHitEl.textContent = data.meta?.cache_hit ? "是" : "否";
  totalCountEl.textContent = String(data.total || 0);
  const returnedCount = Number(
    data.returned || (Array.isArray(data.events) ? data.events.length : 0)
  );

  if (!Array.isArray(data.events) || data.events.length === 0) {
    renderBoth([]);
    eventListEl.innerHTML = "";
    setState("empty", "当前时间范围内暂无数据。");
    return;
  }

  const filtered = applyMagFilter(data.events);
  const magSuffix = isMagFilterActive()
    ? `（震级过滤后 ${filtered.length} / ${data.events.length}）`
    : "";

  if (filtered.length === 0) {
    renderBoth([]);
    eventListEl.innerHTML = "";
    setState("empty", `震级过滤后无匹配数据${magSuffix}。`);
    return;
  }

  renderBoth(filtered);
  renderList(filtered);
  if (returnedCount > data.events.length) {
    setState(
      "success",
      `已渲染 ${filtered.length} / ${returnedCount}（当前范围共 ${data.total}）个地震点${magSuffix}`
    );
  } else {
    setState("success", `已渲染 ${filtered.length} / ${data.total} 个地震点${magSuffix}`);
  }
}

async function fetchAllSourceEvents(forceRefresh = false) {
  const qs = new URLSearchParams({
    period: "all",
    limit: "50000",
    refresh: forceRefresh ? "1" : "0",
    slim: "1",
  });
  const res = await fetch(`/api/earthquakes?${qs.toString()}`);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const data = await res.json();
  return {
    events: Array.isArray(data.events) ? data.events : [],
    meta: data.meta || null,
  };
}

async function fetchIncrementalEvents(sinceIso) {
  const qs = new URLSearchParams({
    period: "all",
    limit: "50000",
    refresh: "1",
    slim: "1",
    since: sinceIso,
    include_updated: "120",
  });
  const res = await fetch(`/api/earthquakes?${qs.toString()}`);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const data = await res.json();
  return {
    events: Array.isArray(data.events) ? data.events : [],
    meta: data.meta || null,
    incremental: Boolean(data.incremental),
  };
}

function compactMinMag(period) {
  if (period === "30y") return 5.0;
  if (period === "10y") return 4.5;
  if (period === "5y")  return 4.0;
  return 0;
}

function expandCompactEvents(events) {
  return events.map((e) => ({
    occurred_at: e.t,
    latitude:    e.la,
    longitude:   e.lo,
    magnitude:   e.m,
    location:    e.l || "--",
    source:      e.s || "",
  }));
}

async function fetchPeriodEvents(period, limit) {
  const useCompact = ["5y", "10y", "30y"].includes(period);
  const qs = new URLSearchParams({
    period,
    limit: String(limit),
    refresh: "0",
  });
  if (useCompact) {
    qs.set("compact", "1");
    const mm = compactMinMag(period);
    if (mm > 0) qs.set("minmag", String(mm));
  }
  const res = await fetch(`/api/earthquakes?${qs.toString()}`);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const data = await res.json();
  if (data.compact && Array.isArray(data.events)) {
    data.events = expandCompactEvents(data.events);
    if (data.latest) {
      const l = data.latest;
      data.latest = { occurred_at: l.t, latitude: l.la, longitude: l.lo, magnitude: l.m, location: l.l || "--", source: l.s || "" };
    }
  }
  return data;
}

function syncCustomIndexFromGlobalDesc() {
  if (globalEventsDescCache.length === 0) {
    customEventsCache = [];
    customEventTimesCache = [];
    customEventsCacheFetchedAt = 0;
    return;
  }
  customEventsCache = [...globalEventsDescCache].reverse();
  customEventTimesCache = [...globalEventTimesDescCache].reverse();
  customEventsCacheFetchedAt = globalEventsCacheFetchedAt;
}

function sliceGlobalEventsByPeriodDesc(period, limitCount) {
  const safeLimit = Math.max(1, Number(limitCount) || 3000);
  if (period === "all") {
    const totalAll = globalEventsDescCache.length;
    return {
      total: totalAll,
      returned: Math.min(totalAll, safeLimit),
      events: globalEventsDescCache.slice(0, safeLimit),
    };
  }

  const cutoff = Date.now() - getPeriodWindowMs(period);
  let end = 0;
  while (end < globalEventTimesDescCache.length && globalEventTimesDescCache[end] >= cutoff) {
    end += 1;
  }
  const total = end;
  const returned = Math.min(total, safeLimit);
  return {
    total,
    returned,
    events: globalEventsDescCache.slice(0, returned),
  };
}

function applyEventsToGlobalCache(events, meta) {
  const normalized = events
    .map((event) => ({ event, ts: getEventTimeMs(event) }))
    .filter((row) => row.ts != null)
    .sort((a, b) => b.ts - a.ts);

  globalEventsDescCache = normalized.map((row) => row.event);
  globalEventTimesDescCache = normalized.map((row) => row.ts);
  globalEventsMetaCache = meta || null;
  globalEventsCacheFetchedAt = Date.now();
  syncCustomIndexFromGlobalDesc();
}

let _idbBootstrapDone = false;

async function bootstrapFromIDB() {
  if (_idbBootstrapDone) return false;
  _idbBootstrapDone = true;
  try {
    const events = await idbGetAllEvents();
    if (!events || events.length === 0) return false;
    const meta = await idbGetMeta("last_sync");
    applyEventsToGlobalCache(events, meta ? { cached_at: meta.synced_at, cache_hit: true, source: "indexeddb" } : null);
    if (meta?.synced_at) _lastSyncIso = meta.synced_at;
    return true;
  } catch {
    return false;
  }
}

async function persistToIDB(events, meta) {
  try {
    await idbPutEvents(events);
    await idbSetMeta("last_sync", {
      synced_at: meta?.cached_at || new Date().toISOString(),
      total_events: events.length,
    });
    idbClearOldEvents(35).catch(() => {});
  } catch (e) {
    console.warn("[IDB] persist failed:", e.message || e);
  }
}

function mergeIncrementalIntoGlobalCache(newEvents) {
  if (!newEvents || newEvents.length === 0) return 0;
  const byId = new Map();
  for (const e of globalEventsDescCache) {
    if (e.event_id) byId.set(e.event_id, e);
  }
  let added = 0;
  for (const e of newEvents) {
    if (!e.event_id) continue;
    if (!byId.has(e.event_id)) added++;
    byId.set(e.event_id, e);
  }
  const all = [...byId.values()]
    .map((event) => ({ event, ts: getEventTimeMs(event) }))
    .filter((row) => row.ts != null)
    .sort((a, b) => b.ts - a.ts);
  globalEventsDescCache = all.map((row) => row.event);
  globalEventTimesDescCache = all.map((row) => row.ts);
  globalEventsCacheFetchedAt = Date.now();
  syncCustomIndexFromGlobalDesc();
  return added;
}

async function ensureGlobalBaseEvents(forceFetch = false) {
  const cacheAgeMs = Date.now() - globalEventsCacheFetchedAt;
  const canReuse =
    !forceFetch &&
    globalEventsDescCache.length > 0 &&
    Number.isFinite(cacheAgeMs) &&
    cacheAgeMs < GENERAL_EVENTS_CACHE_TTL_MS;
  if (canReuse) return;

  if (globalEventsFetchPromise) {
    await globalEventsFetchPromise;
    return;
  }

  globalEventsFetchPromise = (async () => {
    const { events, meta } = await fetchAllSourceEvents(forceFetch);
    applyEventsToGlobalCache(events, meta);
    persistToIDB(events, meta).catch(() => {});
    _lastSyncIso = meta?.cached_at || new Date().toISOString();
    _lastFullSyncAt = Date.now();
  })()
    .finally(() => {
      globalEventsFetchPromise = null;
    });

  await globalEventsFetchPromise;
}

async function ensureCustomBaseEvents(forceFetch = false) {
  const cacheAgeMs = Date.now() - customEventsCacheFetchedAt;
  const canReuse =
    !forceFetch &&
    customEventsCache.length > 0 &&
    Number.isFinite(cacheAgeMs) &&
    cacheAgeMs < CUSTOM_EVENTS_CACHE_TTL_MS;
  if (canReuse) return;
  await ensureGlobalBaseEvents(forceFetch);
}

function getCustomRangeMs() {
  const s = startTimeInputEl.value ? new Date(startTimeInputEl.value).getTime() : null;
  const e = endTimeInputEl.value ? new Date(endTimeInputEl.value).getTime() : null;
  if (!Number.isFinite(s) || !Number.isFinite(e)) return null;
  if (s >= e) return null;
  return [s, e];
}

function sliceCustomEventsByRange(rangeMs) {
  const [startMs, endMs] = rangeMs;
  const startIdx = lowerBound(customEventTimesCache, startMs);
  const endIdx = upperBound(customEventTimesCache, endMs);
  return {
    eventsAsc: customEventsCache.slice(startIdx, endIdx),
    timesAsc: customEventTimesCache.slice(startIdx, endIdx),
  };
}

async function loadCustomRange(forceFetch = false) {
  const rangeMs = getCustomRangeMs();
  if (!rangeMs) {
    setState("empty", "请先输入合法的起始和结束时间。");
    renderBoth([]);
    eventListEl.innerHTML = "";
    totalCountEl.textContent = "0";
    return;
  }

  stopPlayback();
  setState("loading", "正在从缓存检索自定义时间范围...");

  try {
    await ensureCustomBaseEvents(forceFetch);
    updatedAtEl.textContent = fmtTime(globalEventsMetaCache?.cached_at) || "--";
    cacheHitEl.textContent = globalEventsMetaCache?.cache_hit ? "是" : "否";
    const { eventsAsc: filteredAsc, timesAsc: filteredTimesAsc } = sliceCustomEventsByRange(rangeMs);
    const filteredDesc = [...filteredAsc].reverse();
    const renderDesc = limitEventsForRender("custom", filteredDesc);
    customRangeMs = rangeMs;
    customRangeEventsAsc = filteredAsc;
    customRangeEventTimesAsc = filteredTimesAsc;
    customRangeEventsDesc = filteredDesc;
    playStartTimeEl.textContent = fmtTime(new Date(rangeMs[0]).toISOString());
    playEndTimeEl.textContent = fmtTime(new Date(rangeMs[1]).toISOString());
    totalCountEl.textContent = String(filteredDesc.length);

    if (filteredDesc.length === 0) {
      renderBoth([]);
      eventListEl.innerHTML = "";
      setState("empty", "该时间范围内无地震数据。");
      return;
    }

    const magFiltered = applyMagFilter(renderDesc);
    const magSuffix = isMagFilterActive()
      ? `（震级过滤后 ${magFiltered.length} / ${filteredDesc.length}）`
      : "";

    if (magFiltered.length === 0) {
      renderBoth([]);
      eventListEl.innerHTML = "";
      setState("empty", `震级过滤后无匹配数据${magSuffix}。`);
    } else {
      renderBoth(magFiltered);
      renderList(magFiltered);
      fitMapToEvents(magFiltered);
      currentPlaybackMs = rangeMs[1];
      setTimelineUi(currentPlaybackMs);
      if (renderDesc.length < filteredDesc.length) {
        setState(
          "success",
          `已加载自定义范围 ${magFiltered.length} / ${filteredDesc.length} 个地震点（性能模式）${magSuffix}`
        );
      } else {
        setState("success", `已加载自定义范围 ${magFiltered.length} 个地震点${magSuffix}`);
      }
    }
  } catch (err) {
    renderBoth([]);
    eventListEl.innerHTML = "";
    setState("error", `自定义检索失败：${err.message}`);
  }
}

function startPlayback() {
  const rangeMs = getCustomRangeMs();
  if (!rangeMs) {
    setState("error", "请先设置合法的起始和结束时间。");
    return;
  }

  const eventsAsc = customRangeEventsAsc;
  if (eventsAsc.length === 0) {
    setState("empty", "该时间范围内无可播放地震数据。");
    return;
  }

  stopPlayback();
  _animatedEventIds.clear();   // 新播放会话：每个点重新获得入场动画机会
  _pendingAnimationIds.clear(); // 清除上次遗留的预标记（防止新元素被错误预隐藏）
  const [startMs, endMs] = rangeMs;
  const totalDuration = PLAYBACK_BASE_DURATION_MS / playbackSpeed;
  const startedAt = Date.now();
  renderAtTimeMs(startMs);
  fitMapToEvents(eventsAsc);
  playBtnEl.textContent = "停止";
  setState("loading", `播放中（${playbackSpeed}x）...`);

  // 播放时自动开启 Globe 自转（沿用拖拽暂停 / 5s 恢复逻辑）
  if (isGlobeMode && globeInstance) {
    enableGlobeAutoRotate();
  }

  playbackTimer = setInterval(() => {
    const elapsed = Date.now() - startedAt;
    const progress = Math.min(1, elapsed / totalDuration);
    const virtualMs = startMs + (endMs - startMs) * progress;
    renderAtTimeMs(virtualMs);

    if (progress >= 1) {
      stopPlayback();
      setState("success", `播放完成，共展示 ${eventsAsc.length} 个地震点`);
    }
  }, PLAYBACK_TICK_MS);
}

async function load(forceRefresh = false, trigger = "manual_load") {
  const period = periodEl.value || "30d";
  const limitByPeriod = {
    "1h": 800,
    "24h": 1500,
    "7d": 3000,
    "30d": 5000,
    "365d": 5000,
    "3y": 20000,
    "5y": 8000,
    "10y": 10000,
    "30y": 10000,
  };
  const limit = limitByPeriod[period] || 3000;

  const isLongRange = ["5y", "10y", "30y"].includes(period);
  setState("loading", forceRefresh ? "刷新中..." : (isLongRange ? "加载历史数据中（首次可能较慢）..." : "加载中..."));

  const gen = ++_loadGeneration;
  const isStale = () => _loadGeneration !== gen;

  try {
    // 已有全量缓存且不强刷时，直接本地切片渲染（最快路径）
    // 长周期（5y/10y/30y）需要服务端 USGS 历史数据，不走本地缓存快路径
    if (!forceRefresh && !isLongRange && globalEventsDescCache.length > 0) {
      const sliced = sliceGlobalEventsByPeriodDesc(period, limit);
      const renderEvents = limitEventsForRender(period, sliced.events);
      render({
        period,
        total: sliced.total,
        returned: sliced.returned,
        events: renderEvents,
        meta: globalEventsMetaCache || { cached_at: null, cache_hit: true },
      });
      return;
    }

    // 尝试从 IndexedDB 冷启动（不等网络，立即展示本地数据）
    if (!forceRefresh && globalEventsDescCache.length === 0) {
      const hasLocal = await bootstrapFromIDB();
      if (isStale()) return;
      if (hasLocal && globalEventsDescCache.length > 0) {
        const sliced = sliceGlobalEventsByPeriodDesc(period, limit);
        const renderEvents = limitEventsForRender(period, sliced.events);
        render({
          period,
          total: sliced.total,
          returned: sliced.returned,
          events: renderEvents,
          meta: globalEventsMetaCache || { cached_at: null, cache_hit: true, source: "indexeddb" },
        });
        setState("loading", `已从本地缓存加载 ${sliced.total} 条数据，后台同步最新数据中…`);
        ensureGlobalBaseEvents(true)
          .then(() => {
            if (isStale()) return;
            const freshSliced = sliceGlobalEventsByPeriodDesc(period, limit);
            const freshRender = limitEventsForRender(period, freshSliced.events);
            render({
              period,
              total: freshSliced.total,
              returned: freshSliced.returned,
              events: freshRender,
              meta: globalEventsMetaCache || { cached_at: null, cache_hit: false },
            });
            detectAndNotifyNewEvent({ events: globalEventsDescCache }, trigger);
            setState("success", `数据已更新，共 ${freshSliced.total} 个地震点`);
          })
          .catch(() => {
            if (!isStale()) setState("success", `使用本地缓存数据，网络同步暂时失败`);
          });
        return;
      }
    }

    // 首次加载或强刷：先用 period 接口快速渲染，再后台拉全量
    const quickData = await fetchPeriodEvents(period, limit);
    if (isStale()) return;
    render(quickData);
    setState("loading", "数据已显示，后台加载完整历史缓存中…");

    ensureGlobalBaseEvents(forceRefresh)
      .then(() => {
        if (isStale()) return;
        const sliced = sliceGlobalEventsByPeriodDesc(period, limit);
        const renderEvents = limitEventsForRender(period, sliced.events);
        render({
          period,
          total: sliced.total,
          returned: sliced.returned,
          events: renderEvents,
          meta: globalEventsMetaCache || { cached_at: null, cache_hit: true },
        });
        detectAndNotifyNewEvent({ events: globalEventsDescCache }, trigger);
        setState(
          "success",
          `完整缓存已就绪，已渲染 ${renderEvents.length} / ${sliced.total} 个地震点`
        );
      })
      .catch(() => {});
  } catch (err) {
    // 网络请求失败时尝试从 IndexedDB 回退
    const hasLocal = await bootstrapFromIDB();
    if (hasLocal && globalEventsDescCache.length > 0) {
      const sliced = sliceGlobalEventsByPeriodDesc(period, limit);
      const renderEvents = limitEventsForRender(period, sliced.events);
      render({
        period,
        total: sliced.total,
        returned: sliced.returned,
        events: renderEvents,
        meta: globalEventsMetaCache || { cached_at: null, cache_hit: true, source: "indexeddb" },
      });
      setState("error", `网络加载失败，已使用本地缓存数据（${sliced.total} 条）`);
    } else {
      renderBoth([]);
      eventListEl.innerHTML = "";
      setState("error", `加载失败：${err.message}`);
    }
  }
}

// ─── Globe.gl 3D 地球仪模式 ──────────────────────────────────────────────────

let globeInstance = null;
let isGlobeMode   = true;
let globeIsNight  = false;
let isHexBinMode = false;
let _globeReady = false;
let _globePendingEvents = null;

// 自动旋转状态
let _globeAutoRotateEnabled = false;  // 用户开关偏好
let _autoRotateResumeTimer  = null;   // 5s 无操作后恢复计时器

// 播放动画：已播放过入场动画的 event_id 集合（每次播放重置）
let _animatedEventIds = new Set();

// 待入场动画的 event_id 集合：makeGlobeEqElement 创建时即预隐藏，消除 80ms 全尺寸闪现
let _pendingAnimationIds = new Set();

// 当前应显示的 event_id 集合（由 renderGlobe 维护，null 表示不限制）
// updateGlobeOcclusion 用此 Set 过滤：不在其中的元素强制 visibility:hidden，
// 避免 Globe.gl 异步移除 DOM 元素期间 occlusion 把旧元素重置为可见
let _currentGlobeVisibleIds = null;

/**
 * 背面剔除：CSS3D HTML 元素不参与 WebGL 深度测试，需手动隐藏背面的点。
 *
 * 旧方案（_globeElemRefs 数组）存在两个无法绕过的 bug：
 *   1. Globe.gl 的 htmlElement() 回调在自己的 rAF 渲染循环里异步执行，
 *      导致 htmlElementsData() 刚调用时 refs 还是空的。
 *   2. Globe.gl 按数据对象引用缓存 CSS3D 元素——切换时段时同一批事件对象
 *      会被复用，htmlElement() 不再被调用，refs 永远填不满。
 *
 * 新方案：在 makeGlobeEqElement 里给 wrapper 打上 data-globe-eq 标记，
 * 并将预计算的弧度值存为 JS 属性。updateGlobeOcclusion 直接查当前 DOM，
 * 无论 Globe.gl 有没有复用元素，在场景里的元素必然在 DOM 里，不存在漏查。
 */
let _occlusionRafId = null;
let _occlusionRetryTimer = null;

/** 根据当前相机方向，更新背面点的 visibility */
function updateGlobeOcclusion() {
  _occlusionRafId = null;
  if (!globeInstance) return;
  const container = document.getElementById("globe");
  if (!container) return;

  const pov = globeInstance.pointOfView();
  const camLat = pov.lat * Math.PI / 180;
  const camLng = pov.lng * Math.PI / 180;
  // 相机方向单位向量（球心 → 相机）
  const cx = Math.cos(camLat) * Math.cos(camLng);
  const cy = Math.cos(camLat) * Math.sin(camLng);
  const cz = Math.sin(camLat);

  // 查询所有当前在 DOM 里的 Globe.gl HTML 元素（打过 data-globe-eq 标记的）
  const elems = container.querySelectorAll("[data-globe-eq]");
  for (let i = 0; i < elems.length; i++) {
    const el = elems[i];
    // 弧度值在 makeGlobeEqElement 创建时存为 JS 属性（不依赖回调时序）
    const px = Math.cos(el._latR) * Math.cos(el._lngR);
    const py = Math.cos(el._latR) * Math.sin(el._lngR);
    const pz = Math.sin(el._latR);
    const frontFacing = (cx * px + cy * py + cz * pz) > 0.05;
    // 同时检查此 event 是否在当前时间窗口内应该可见：
    // _currentGlobeVisibleIds === null 表示全量显示（非播放模式），否则按 Set 过滤
    const inCurrentSet = _currentGlobeVisibleIds === null
      || _currentGlobeVisibleIds.has(el.dataset.eventId || "");
    el.style.visibility = (frontFacing && inCurrentSet) ? "" : "hidden";
  }
}

function scheduleOcclusion() {
  if (_occlusionRafId) return;
  _occlusionRafId = requestAnimationFrame(updateGlobeOcclusion);
}

/**
 * 在 htmlElementsData 更新后调用：
 * Globe.gl 的 htmlElement() 回调是异步的，立即查 DOM 可能找不到新元素；
 * 用 setTimeout 保证 Globe.gl 至少完成一次渲染后再执行遮挡剔除。
 */
function scheduleOcclusionAfterRender() {
  if (_occlusionRetryTimer) clearTimeout(_occlusionRetryTimer);
  _occlusionRetryTimer = setTimeout(() => {
    _occlusionRetryTimer = null;
    updateGlobeOcclusion();
  }, 120); // 120ms 覆盖 Globe.gl 至少 2 帧的渲染窗口（60fps → 16ms/帧）
}

// ─── Globe 自动旋转控制 ──────────────────────────────────────────────────────

/** 启用自动旋转（更新状态 + 按钮 UI + 开始旋转） */
function enableGlobeAutoRotate() {
  _globeAutoRotateEnabled = true;
  globeAutoRotateBtnEl.classList.add("active");
  globeAutoRotateBtnEl.textContent = "停转";
  if (globeInstance) globeInstance.controls().autoRotate = true;
}

/** 禁用自动旋转（更新状态 + 按钮 UI + 停止旋转） */
function disableGlobeAutoRotate() {
  _globeAutoRotateEnabled = false;
  if (_autoRotateResumeTimer) {
    clearTimeout(_autoRotateResumeTimer);
    _autoRotateResumeTimer = null;
  }
  globeAutoRotateBtnEl.classList.remove("active");
  globeAutoRotateBtnEl.textContent = "自转";
  if (globeInstance) globeInstance.controls().autoRotate = false;
}

/**
 * 临时暂停自动旋转，并在 5 秒无操作后恢复。
 * 用于拖拽和聚焦地震点时调用。
 */
function pauseGlobeAutoRotateTemporarily() {
  if (!_globeAutoRotateEnabled || !globeInstance) return;
  globeInstance.controls().autoRotate = false;
  if (_autoRotateResumeTimer) clearTimeout(_autoRotateResumeTimer);
  _autoRotateResumeTimer = setTimeout(() => {
    _autoRotateResumeTimer = null;
    if (_globeAutoRotateEnabled && globeInstance) {
      globeInstance.controls().autoRotate = true;
    }
  }, 5000);
}

const GLOBE_TEX = {
  day: {
    globe: "https://cdn.jsdelivr.net/npm/three-globe/example/img/earth-blue-marble.jpg",
    bump:  "https://cdn.jsdelivr.net/npm/three-globe/example/img/earth-topology.png",
    bg:    "https://cdn.jsdelivr.net/npm/three-globe/example/img/night-sky.png",
  },
  night: {
    globe: "https://cdn.jsdelivr.net/npm/three-globe/example/img/earth-night.jpg",
    bump:  "",
    bg:    "https://cdn.jsdelivr.net/npm/three-globe/example/img/night-sky.png",
  },
};

// Globe.gl 的 pointsData 层（WebGL）在数据量大→小切换时存在旧点残留 bug，
// 已改用纯 htmlElementsData 方案：M≥4.5 发光样式，M<4.5 极简圆点（无 box-shadow）。
// 以下 GLOBE_POINTS_MAX 保留供备用，当前仅用 GLOBE_HTML_MAX 控制总上限。
const GLOBE_POINTS_MAX = 2000; // 备用

// HTML 层只保留重要地震（M≥4.5），DOM 节点从 800 → 通常 <200
const GLOBE_HTML_MAG_MIN = 4.5;
const GLOBE_HTML_MAX = 300;

/**
 * WebGL 点的角度半径（单位：度，1° ≈ 111km）
 * 比 HTML 元素小一档，作为背景散点层
 * M2→0.10°  M3→0.17°  M4→0.30°  M5→0.52°（上限 0.6°）
 */
function magToPointRadius(mag) {
  const m = Number.isFinite(Number(mag)) ? Number(mag) : 2;
  return Math.max(0.10, Math.min(0.60, 0.05 * Math.pow(1.72, Math.max(0, m - 1))));
}

/**
 * WebGL 点的颜色（与 magToColor 色调一致，但带 alpha 透明度）
 * 小震透明度低，大震趋向不透明
 */
function magToPointColor(magnitude) {
  const m = Math.max(0, Math.min(1, (Number(magnitude) - 2) / 6));
  const r = Math.round(50 + m * 205);
  const g = Math.round(200 - m * 160);
  const b = 50;
  const mag = Number(magnitude) || 2;
  const alpha = Math.min(0.85, 0.40 + (mag - 1) * 0.10);
  return `rgba(${r},${g},${b},${alpha})`;
}

/**
 * 将震级映射为 HTML 圆点像素尺寸
 * M2 → 8px，M5 → 18px，M7+ → 32px
 */
function magToEqSizePx(mag) {
  const m = Number.isFinite(Number(mag)) ? Number(mag) : 2;
  return Math.max(8, Math.min(32, 3.8 * Math.pow(1.48, Math.max(0, m - 1.5))));
}

/**
 * 构建城市风格 HTML 圆点元素（无 z-fighting，CSS 完全可控）
 * 参考：https://globe.gl/example/world-cities/
 *
 * 结构：wrapper（Globe.gl 管理其 3D transform）
 *         └── animInner（入场动画目标；Globe.gl 不管理此层 transform）
 *               ├── dot
 *               └── lbl（M≥4.5）
 *
 * 将动画施加在 animInner 而非 wrapper，可以完全避免与 Globe.gl CSS3DRenderer
 * 直接往 wrapper.style.transform 写入矩阵造成的冲突。
 */
function makeGlobeEqElement(d, onClickFn) {
  const mag  = Number(d.magnitude) || 2;
  const color = magToColor(d.magnitude);
  const sz   = magToEqSizePx(mag);
  const glow = Math.round(sz * 0.8);

  // 外层容器：负 margin 让圆心对准坐标点（Globe.gl 锚定左上角）
  const wrapper = document.createElement("div");
  wrapper.style.cssText = [
    `position:relative`,
    `width:${sz}px`,
    `height:${sz}px`,
    `margin-left:${-sz / 2}px`,
    `margin-top:${-sz / 2}px`,
    `cursor:pointer`,
    `pointer-events:auto`,
  ].join(";");

  // 动画内层容器：填满 wrapper，仅用于入场动画，Globe.gl 不触碰此元素
  const animInner = document.createElement("div");
  animInner.style.cssText = "position:absolute;inset:0;overflow:visible;";
  wrapper.appendChild(animInner);

  // 主圆点：M≥4.5 全样式（发光+边框），M<4.5 极简实心圆（无 box-shadow）
  const dot = document.createElement("div");
  if (mag >= 4.5) {
    dot.style.cssText = [
      `width:100%`, `height:100%`, `border-radius:50%`,
      `background:${color}`, `opacity:0.72`,
      `border:1.5px solid rgba(255,255,255,0.42)`,
      `box-shadow:0 0 ${glow}px ${color},0 0 ${glow * 2}px ${color}55`,
      `box-sizing:border-box`,
    ].join(";");
  } else {
    dot.style.cssText = [
      `width:100%`, `height:100%`, `border-radius:50%`,
      `background:${color}`, `opacity:0.55`,
      `box-sizing:border-box`,
    ].join(";");
  }
  animInner.appendChild(dot);

  // M4.5+ 显示震级文字标签
  if (mag >= 4.5) {
    const fs = Math.max(9, Math.min(13, sz * 0.43));
    const lbl = document.createElement("div");
    lbl.style.cssText = [
      `position:absolute`,
      `top:50%`,
      `left:calc(100% + 5px)`,
      `transform:translateY(-50%)`,
      `color:rgba(255,255,255,0.95)`,
      `font-size:${fs}px`,
      `font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif`,
      `font-weight:700`,
      `white-space:nowrap`,
      `text-shadow:0 1px 4px rgba(0,0,0,1),0 0 6px rgba(0,0,0,0.9)`,
      `pointer-events:none`,
      `user-select:none`,
    ].join(";");
    lbl.textContent = fmtMag(mag);
    animInner.appendChild(lbl);
  }

  // 点击事件（stopPropagation 防止触发地球背景点击关闭卡片）
  wrapper.addEventListener("click", (ev) => {
    ev.stopPropagation();
    onClickFn(d, ev);
  });

  // 打标记 + 预存弧度，供 updateGlobeOcclusion 通过 DOM 查询使用。
  wrapper.dataset.globeEq = "1";
  wrapper.dataset.eventId = d.event_id || "";
  wrapper._latR = Number(d.latitude)  * Math.PI / 180;
  wrapper._lngR = Number(d.longitude) * Math.PI / 180;

  // 若此 event 已被 scheduleGlobeEqAnimation 标记为"待入场动画"，
  // 则 animInner 立刻预隐藏——消除 80ms 等待期间的全尺寸闪现跳变感
  if (d.event_id && _pendingAnimationIds.has(d.event_id)) {
    animInner.style.opacity   = "0";
    animInner.style.transform = "scale(0)";
  }

  return wrapper;
}

/**
 * easeOutCirc 缓动函数：平滑减速，无超调，比 easeOutBack 更柔和
 * t ∈ [0,1] → 值域 [0,1]
 */
function easeOutCirc(t) {
  return Math.sqrt(1 - Math.pow(t - 1, 2));
}

/**
 * HexBin 柱状图颜色：地震次数 → YlOrRd 渐变（黄→橙→红→深红）
 * 参照 d3-scale-chromatic interpolateYlOrRd 的 5 级简化版
 */
function hexBinColor(count) {
  const t = Math.min(1, count / 12);
  if (t < 0.25) {
    const p = t / 0.25;
    return `rgb(${Math.round(255)},${Math.round(237 - p * 30)},${Math.round(160 - p * 80)})`;
  }
  if (t < 0.5) {
    const p = (t - 0.25) / 0.25;
    return `rgb(${Math.round(255)},${Math.round(207 - p * 60)},${Math.round(80 - p * 50)})`;
  }
  if (t < 0.75) {
    const p = (t - 0.5) / 0.25;
    return `rgb(${Math.round(255 - p * 30)},${Math.round(147 - p * 80)},${Math.round(30 - p * 15)})`;
  }
  const p = (t - 0.75) / 0.25;
  return `rgb(${Math.round(225 - p * 65)},${Math.round(67 - p * 47)},${Math.round(15 - p * 10)})`;
}

/**
 * 将环的 rgba 颜色生成器（震级映射到绿→橙→红渐变，随扩散淡出）
 */
function makeRingColorFn(mag) {
  const m = Math.max(0, Math.min(1, (Number(mag) - 2) / 6));
  const r = Math.round(50 + m * 205);
  const g = Math.round(200 - m * 160);
  const b = 50;
  return (t) => `rgba(${r},${g},${b},${(1 - t) * 0.9})`;
}

/** 初始化 Globe 实例（懒加载，首次切换时创建） */
function initGlobe() {
  if (globeInstance) return;
  if (typeof Globe !== "function") {
    setState("error", "Globe.gl 库加载失败，请检查网络后重试");
    return;
  }

  _globeReady = false;
  const container = document.getElementById("globe");

  const tex = GLOBE_TEX[globeIsNight ? "night" : "day"];
  globeInstance = Globe({ animateIn: true })(container)
    .width(window.innerWidth)
    .height(window.innerHeight)
    .globeImageUrl(tex.globe)
    .bumpImageUrl(tex.bump)
    .backgroundImageUrl(tex.bg)
    .htmlElementsData([])
    .htmlLat("latitude")
    .htmlLng("longitude")
    .htmlAltitude(0.012)
    .htmlElement((d) => makeGlobeEqElement(d, showGlobeCard))
    .ringsData([])
    .ringLat("latitude")
    .ringLng("longitude")
    .ringColor((d) => makeRingColorFn(d.magnitude))
    .ringMaxRadius((d) => Math.max(2.5, magToEqSizePx(d.magnitude) * 0.22))
    .ringPropagationSpeed(0.9)
    .ringRepeatPeriod(1400)
    .hexBinPointsData([])
    .hexBinPointLat("latitude")
    .hexBinPointLng("longitude")
    .hexBinPointWeight(() => 1)
    .hexBinResolution(4)
    .hexBinMerge(true)
    .hexAltitude(d => Math.min(d.sumWeight * 0.06, 1.5))
    .hexTopColor(d => hexBinColor(d.sumWeight))
    .hexSideColor(d => hexBinColor(d.sumWeight))
    .hexLabel(d => `<div style="color:#fff;font-size:12px;background:rgba(0,0,0,.7);padding:4px 8px;border-radius:4px">${d.points.length} 次地震</div>`)
    .enablePointerInteraction(false)
    .onGlobeReady(() => {
      _globeReady = true;
      if (_globePendingEvents) {
        const pending = _globePendingEvents;
        _globePendingEvents = null;
        renderGlobe(pending);
        setState("success", `3D 地球仪就绪，已显示 ${pending.length} 个地震点`);
      }
    });

  globeInstance.pointOfView({ lat: 28, lng: 110, altitude: 2.0 }, 1000);

  const controls = globeInstance.controls();
  controls.autoRotateSpeed = 0.5;
  controls.addEventListener("change", scheduleOcclusion);

  // 拖拽开始：立即暂停自转并取消待恢复计时器
  controls.addEventListener("start", () => {
    if (!_globeAutoRotateEnabled || !globeInstance) return;
    globeInstance.controls().autoRotate = false;
    if (_autoRotateResumeTimer) {
      clearTimeout(_autoRotateResumeTimer);
      _autoRotateResumeTimer = null;
    }
  });

  // 拖拽结束：5 秒后恢复自转
  controls.addEventListener("end", () => {
    if (!_globeAutoRotateEnabled || !globeInstance) return;
    if (_autoRotateResumeTimer) clearTimeout(_autoRotateResumeTimer);
    _autoRotateResumeTimer = setTimeout(() => {
      _autoRotateResumeTimer = null;
      if (_globeAutoRotateEnabled && globeInstance) {
        globeInstance.controls().autoRotate = true;
      }
    }, 5000);
  });

  // 根据当前用户偏好应用自转状态
  if (_globeAutoRotateEnabled) controls.autoRotate = true;
}

/**
 * 强制隐藏 Globe 容器内所有残留的 HTML 地震元素。
 * Globe.gl 的 htmlElementsData([]) 在其 rAF 循环中异步清除 DOM，
 * 在这个间隙内遮挡剔除回调可能把旧元素的 visibility 重置为可见，
 * 导致点无法消失。此函数在数据层清除后同步隐藏 DOM，消除竞态。
 */
function forceHideGlobeHtmlElements() {
  const container = document.getElementById("globe");
  if (!container) return;
  const elems = container.querySelectorAll("[data-globe-eq]");
  for (let i = 0; i < elems.length; i++) {
    elems[i].style.visibility = "hidden";
  }
}

/** 将地震数据渲染到 Globe（双层混合：WebGL 全量 + CSS3D 重要地震）*/
function renderGlobe(events) {
  if (!globeInstance) return;
  const valid = events.filter((e) => {
    const lat = Number(e.latitude);
    const lng = Number(e.longitude);
    return Number.isFinite(lat) && Number.isFinite(lng);
  });

  if (isHexBinMode) {
    globeInstance.htmlElementsData([]);
    _currentGlobeVisibleIds = new Set();
    if (_occlusionRetryTimer) { clearTimeout(_occlusionRetryTimer); _occlusionRetryTimer = null; }
    forceHideGlobeHtmlElements();
    globeInstance.hexBinPointsData(valid);
    globeInstance.enablePointerInteraction(true);
    const sixHoursAgo = Date.now() - 6 * 60 * 60 * 1000;
    const bigRecent = valid.filter((e) => {
      const t = getEventTimeMs(e);
      return t != null && t > sixHoursAgo && Number(e.magnitude) >= 4.0;
    }).slice(0, 6);
    globeInstance.ringsData(bigRecent.length > 0 ? bigRecent : []);
  } else {
    globeInstance.hexBinPointsData([]).enablePointerInteraction(true);

    // M≥4.5：发光样式；M<4.5：极简实心圆（无 box-shadow，GPU 开销极低）
    // 超出上限时：优先保留 M≥4.5，再按震级补充小震
    let forHtml = valid;
    if (forHtml.length > GLOBE_HTML_MAX) {
      const bigOnes = valid.filter((e) => Number(e.magnitude) >= GLOBE_HTML_MAG_MIN);
      const smallOnes = valid
        .filter((e) => Number(e.magnitude) < GLOBE_HTML_MAG_MIN)
        .slice(0, Math.max(0, GLOBE_HTML_MAX - bigOnes.length));
      forHtml = [...bigOnes, ...smallOnes].sort(
        (a, b) => (getEventTimeMs(b) || 0) - (getEventTimeMs(a) || 0)
      );
    }

    if (forHtml.length === 0) {
      globeInstance.htmlElementsData([]);
      _currentGlobeVisibleIds = new Set();
      if (_occlusionRetryTimer) { clearTimeout(_occlusionRetryTimer); _occlusionRetryTimer = null; }
      forceHideGlobeHtmlElements();
      globeInstance.ringsData([]);
      return;
    }

    globeInstance.htmlElementsData(forHtml);
    _currentGlobeVisibleIds = new Set(forHtml.map(e => e.event_id).filter(Boolean));
    scheduleOcclusionAfterRender();

    // 脉冲环：最近 6 小时，上限 10 个；无则取最新 1 条
    const sixHoursAgo = Date.now() - 6 * 60 * 60 * 1000;
    const recentRings = valid
      .filter((e) => {
        const t = getEventTimeMs(e);
        return t != null && t > sixHoursAgo;
      })
      .slice(0, 10);
    globeInstance.ringsData(recentRings.length > 0 ? recentRings : valid.slice(0, 1));
  }
}

/** 显示 Globe 信息卡 */
function showGlobeCard(point, event) {
  pauseGlobeAutoRotateTemporarily();
  const lat = Number(point.latitude);
  const lon = Number(point.longitude);
  globeCardContentEl.innerHTML = buildPopupHtml(point, lat, lon);
  globeCardEl.classList.remove("hidden");

  // 定位卡片，避免超出屏幕边界
  const cardW = 300;
  const cardH = 220;
  let x = event.clientX + 14;
  let y = event.clientY - 14;
  if (x + cardW > window.innerWidth - 10) x = event.clientX - cardW - 14;
  if (y + cardH > window.innerHeight - 10) y = window.innerHeight - cardH - 10;
  globeCardEl.style.left = `${x}px`;
  globeCardEl.style.top = `${y}px`;
}

/** 隐藏 Globe 信息卡 */
function hideGlobeCard() {
  globeCardEl.classList.add("hidden");
}

/** 销毁并重置 Globe 实例（用于热更新配置） */
function destroyGlobe() {
  if (!globeInstance) return;
  try { globeInstance.controls().removeEventListener("change", scheduleOcclusion); } catch (_) {}
  try { globeInstance._destructor?.(); } catch (_) {}
  const container = document.getElementById("globe");
  container.innerHTML = "";
  globeInstance = null;
  _globeReady = false;
  _globePendingEvents = null;
  if (_occlusionRafId) { cancelAnimationFrame(_occlusionRafId); _occlusionRafId = null; }
  if (_occlusionRetryTimer) { clearTimeout(_occlusionRetryTimer); _occlusionRetryTimer = null; }
  if (_autoRotateResumeTimer) { clearTimeout(_autoRotateResumeTimer); _autoRotateResumeTimer = null; }
  _currentGlobeVisibleIds = null;
}

/** 切换 2D/3D 模式 */
function toggleGlobeMode() {
  isGlobeMode = !isGlobeMode;
  document.body.classList.toggle("globe-mode", isGlobeMode);
  toggleGlobeBtnEl.textContent = isGlobeMode ? "2D 地图" : "3D 地球";

  const subEl = document.querySelector(".sub");
  if (subEl) {
    subEl.textContent = isGlobeMode
      ? "3D 地球仪 / Globe.gl / CENC + HKO"
      : "Mercator 地图 / CENC + HKO / 强度圆面片";
  }

  if (isGlobeMode) {
    hideGlobeCard();
    setState("loading", "正在加载 3D 地球仪...");
    requestAnimationFrame(() => requestAnimationFrame(() => {
      initGlobe();
      globeInstance?.width(window.innerWidth).height(window.innerHeight);
      if (_globeReady) {
        renderGlobe(lastRenderedEvents);
        if (lastRenderedEvents.length > 0) {
          setState("success", `3D 地球仪就绪，已显示 ${lastRenderedEvents.length} 个地震点`);
        }
      } else {
        _globePendingEvents = lastRenderedEvents;
      }
    }));
  } else {
    hideGlobeCard();
    map.invalidateSize();
  }
}

// Globe 信息卡关闭按钮
globeCardCloseEl.addEventListener("click", hideGlobeCard);

// Globe 模式下点击地球以外的区域关闭卡片
document.getElementById("globe").addEventListener("click", (ev) => {
  if (!ev.target.closest(".globe-card") && !globeCardEl.classList.contains("hidden")) {
    // 点击的是 canvas（非卡片），关闭
    hideGlobeCard();
  }
});

// 窗口缩放时同步 Globe 尺寸
window.addEventListener("resize", () => {
  if (isGlobeMode && globeInstance) {
    globeInstance.width(window.innerWidth).height(window.innerHeight);
  }
});

toggleGlobeBtnEl.addEventListener("click", toggleGlobeMode);

/** 柱状图 / 圆点图切换 */
globeHeatmapBtnEl.addEventListener("click", () => {
  isHexBinMode = !isHexBinMode;
  globeHeatmapBtnEl.textContent = isHexBinMode ? "圆点图" : "柱状图";
  if (globeInstance) {
    renderGlobe(lastRenderedEvents);
  }
});

/** 自动旋转开关 */
globeAutoRotateBtnEl.addEventListener("click", () => {
  if (_globeAutoRotateEnabled) {
    disableGlobeAutoRotate();
  } else {
    enableGlobeAutoRotate();
  }
});

/** 日/夜纹理切换 */
globeDayNightBtnEl.addEventListener("click", () => {
  globeIsNight = !globeIsNight;
  globeDayNightBtnEl.textContent = globeIsNight ? "日间" : "夜间";
  globeDayNightBtnEl.style.background = globeIsNight ? "#0369a1" : "#b45309";
  if (globeInstance) {
    const tex = GLOBE_TEX[globeIsNight ? "night" : "day"];
    globeInstance.globeImageUrl(tex.globe).bumpImageUrl(tex.bump);
  }
});

// ─── 其他事件监听 ────────────────────────────────────────────────────────────

refreshBtnEl.addEventListener("click", () => {
  if (periodEl.value === "custom") {
    loadCustomRange(true);
    return;
  }
  load(true, "manual_refresh");
});
switchTileBtnEl.addEventListener("click", () => switchToNextProvider("manual"));
window.addEventListener("pointerdown", unlockAudio, { once: true });
let _listPopup = null;
eventListEl.addEventListener("click", (ev) => {
  const li = ev.target.closest("li[data-event-idx]");
  if (!li) return;
  const idx = Number(li.dataset.eventIdx);
  if (!Number.isInteger(idx)) return;
  const topEvents = lastRenderedEvents.slice(0, 8);
  const event = topEvents[idx];
  if (!event) return;

  const lat = Number(event.latitude);
  const lon = Number(event.longitude);
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return;

  // ── 3D Globe 模式 ──────────────────────────────────────
  if (isGlobeMode && globeInstance) {
    hideGlobeCard();
    // 旋转地球飞到目标位置，altitude 0.8 ≈ 近距离俯视
    globeInstance.pointOfView({ lat, lng: lon, altitude: 0.7 }, 900);
    // 动画结束后在屏幕中央弹出信息卡
    setTimeout(() => {
      showGlobeCard(event, {
        clientX: window.innerWidth / 2,
        clientY: window.innerHeight / 2,
      });
    }, 950);
    setState("success", `已定位到：${fmtMag(event.magnitude)} ${event.location || "--"}`);
    return;
  }

  // ── 2D Leaflet 模式 ────────────────────────────────────
  if (_listPopup) {
    _listPopup.remove();
    _listPopup = null;
  }

  flyToEvent(event);

  // 飞行动画结束后弹出信息卡片
  map.once("moveend", () => {
    _listPopup = L.popup({ maxWidth: 280, className: "list-popup" })
      .setLatLng([lat, lon])
      .setContent(buildPopupHtml(event, lat, lon))
      .openOn(map);
  });
});
startTimeInputEl.addEventListener("change", () => {
  if (periodEl.value === "custom") loadCustomRange();
});
endTimeInputEl.addEventListener("change", () => {
  if (periodEl.value === "custom") loadCustomRange();
});
playBtnEl.addEventListener("click", () => {
  if (playbackTimer) {
    stopPlayback();
    setState("success", "播放已停止。");
    return;
  }
  startPlayback();
});
speedBtnEl.addEventListener("click", () => {
  const speeds = [0.5, 1, 2, 4];
  const idx = speeds.indexOf(playbackSpeed);
  playbackSpeed = speeds[(idx + 1) % speeds.length];
  speedBtnEl.textContent = `${playbackSpeed}x`;
  if (playbackTimer) {
    stopPlayback();
    startPlayback();
  } else {
    setState("success", `播放速度已调整为 ${playbackSpeed}x`);
  }
});
timelineRangeEl.addEventListener("input", () => {
  if (periodEl.value !== "custom" || !customRangeMs) return;
  timelinePendingSliderValue = Number(timelineRangeEl.value);
  if (timelineInputRafId != null) return;

  timelineInputRafId = requestAnimationFrame(() => {
    timelineInputRafId = null;
    const value = timelinePendingSliderValue;
    timelinePendingSliderValue = null;
    if (value == null || !customRangeMs) return;
    stopPlayback(); // 内部已调 animLayer.clearLayers()
    // 滑杆手动定位时清除动画跟踪和预标记，确保下次播放时地震点可重新动画入场
    _animatedEventIds.clear();
    _pendingAnimationIds.clear();
    const [startMs, endMs] = customRangeMs;
    const ratio = value / 1000;
    const targetMs = startMs + (endMs - startMs) * ratio;
    renderAtTimeMs(targetMs);
    setState("success", `已定位到 ${fmtTime(new Date(targetMs).toISOString())}`);
  });
});

periodEl.addEventListener("change", () => {
  stopPlayback();
  const isCustom = periodEl.value === "custom";
  customControlsEl.classList.toggle("hidden", !isCustom);
  timelinePanelEl.classList.toggle("hidden", !isCustom);
  if (isCustom) {
    if (!startTimeInputEl.value || !endTimeInputEl.value) {
      const now = new Date();
      const before = new Date(now.getTime() - 24 * 60 * 60 * 1000);
      startTimeInputEl.value = toLocalInputValue(before);
      endTimeInputEl.value = toLocalInputValue(now);
    }
    loadCustomRange();
  } else {
    customRangeMs = null;
    customRangeEventsAsc = [];
    customRangeEventsDesc = [];
    customRangeEventTimesAsc = [];
    currentPlaybackMs = null;
    if (timelineInputRafId != null) {
      cancelAnimationFrame(timelineInputRafId);
      timelineInputRafId = null;
      timelinePendingSliderValue = null;
    }
    load(false, "period_change");
  }
});

// ─── 震级过滤变更：从内存缓存重新渲染，无需重新请求 ──────────────────────────

function reRenderWithMagFilter() {
  const period = periodEl.value;
  if (period === "custom") {
    if (customRangeEventsDesc && customRangeEventsDesc.length > 0) {
      const renderDesc = limitEventsForRender("custom", customRangeEventsDesc);
      const magFiltered = applyMagFilter(renderDesc);
      const magSuffix = isMagFilterActive()
        ? `（震级过滤后 ${magFiltered.length} / ${customRangeEventsDesc.length}）`
        : "";
      if (magFiltered.length === 0) {
        renderBoth([]);
        eventListEl.innerHTML = "";
        setState("empty", `震级过滤后无匹配数据${magSuffix}。`);
      } else {
        renderBoth(magFiltered);
        renderList(magFiltered);
        setState("success", `已显示 ${magFiltered.length} 个地震点${magSuffix}`);
      }
      totalCountEl.textContent = String(magFiltered.length);
    }
    return;
  }
  if (globalEventsDescCache.length === 0) return;
  const limitByPeriod = { "1h": 800, "24h": 1500, "7d": 3000, "30d": 5000, "365d": 5000, "3y": 20000, "5y": 8000, "10y": 10000, "30y": 10000 };
  const limit = limitByPeriod[period] || 3000;
  const sliced = sliceGlobalEventsByPeriodDesc(period, limit);
  const renderEvents = limitEventsForRender(period, sliced.events);
  render({ period, total: sliced.total, returned: sliced.returned, events: renderEvents, meta: globalEventsMetaCache });
}

magMinSelectEl.addEventListener("change", reRenderWithMagFilter);
magMaxSelectEl.addEventListener("change", reRenderWithMagFilter);

let _lastSyncIso = null;
let _lastFullSyncAt = 0;
const FULL_SYNC_INTERVAL_MS = 30 * 60 * 1000;

async function incrementalRefresh() {
  const period = periodEl.value || "30d";
  const limitByPeriod = { "1h": 800, "24h": 1500, "7d": 3000, "30d": 5000, "365d": 5000, "3y": 20000, "5y": 8000, "10y": 10000, "30y": 10000 };
  const limit = limitByPeriod[period] || 3000;

  const needFullSync = !_lastSyncIso || (Date.now() - _lastFullSyncAt > FULL_SYNC_INTERVAL_MS);
  if (needFullSync) {
    load(true, "auto_refresh");
    return;
  }

  try {
    const { events: newEvents, meta } = await fetchIncrementalEvents(_lastSyncIso);

    let added = 0;
    if (newEvents.length > 0) {
      added = mergeIncrementalIntoGlobalCache(newEvents);
      persistToIDB(newEvents, meta).catch(() => {});
    }
    if (meta?.cached_at) {
      _lastSyncIso = meta.cached_at;
      globalEventsMetaCache = meta;
    }

    const currentPeriod = periodEl.value;
    if (currentPeriod !== "custom" && currentPeriod === period && globalEventsDescCache.length > 0) {
      const sliced = sliceGlobalEventsByPeriodDesc(currentPeriod, limit);
      const renderEvents = limitEventsForRender(currentPeriod, sliced.events);
      render({
        period: currentPeriod,
        total: sliced.total,
        returned: sliced.returned,
        events: renderEvents,
        meta: globalEventsMetaCache || { cached_at: null, cache_hit: true },
      });
      if (added > 0) {
        detectAndNotifyNewEvent({ events: globalEventsDescCache }, "auto_refresh");
        setState("success", `增量更新 ${newEvents.length} 条（新增 ${added}），共 ${sliced.total} 个地震点`);
      }
    }
  } catch (err) {
    console.warn("[incremental refresh]", err.message || err);
  }
}

// ─── 断线重连补偿 ─────────────────────────────────────────────────────────────
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible" && _lastSyncIso && periodEl.value !== "custom") {
    incrementalRefresh();
  }
});
window.addEventListener("online", () => {
  if (_lastSyncIso && periodEl.value !== "custom") {
    incrementalRefresh();
  }
});

load(false, "initial");
setInterval(() => {
  if (periodEl.value === "custom") {
    if (!playbackTimer) loadCustomRange();
  } else {
    incrementalRefresh();
  }
}, 60 * 1000);
