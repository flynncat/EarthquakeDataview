const http = require("http");
const fs = require("fs/promises");
const path = require("path");
const zlib = require("zlib");
const { promisify } = require("util");
const gzip = promisify(zlib.gzip);

const PORT = process.env.PORT || 3000;
const PUBLIC_DIR = path.join(__dirname, "public");
const CACHE_DIR = path.join(__dirname, ".cache");
const CACHE_FILE = path.join(CACHE_DIR, "earthquake-cache.json");
const LOCAL_IMPORT_FILE = path.join(CACHE_DIR, "local-import-events.json");
const BACKUP_CACHE_FILE = path.join(
  PUBLIC_DIR,
  "bootstrap-cache",
  "earthquake-cache.backup.json"
);

const CACHE_TTL_MS = 60 * 1000;
const ONE_YEAR_MS = 365 * 24 * 60 * 60 * 1000;
const THREE_YEARS_MS = 3 * ONE_YEAR_MS;
const FIVE_YEARS_MS = 5 * ONE_YEAR_MS;
const TEN_YEARS_MS = 10 * ONE_YEAR_MS;
const TWENTY_YEARS_MS = 20 * ONE_YEAR_MS;
const THIRTY_YEARS_MS = 30 * ONE_YEAR_MS;
const THIRTY_DAYS_MS = 30 * 24 * 60 * 60 * 1000;
const HISTORICAL_DIR = path.join(__dirname, ".cache", "historical");
const CENC_ENDPOINT = "https://www.cenc.ac.cn/prodlaunch-web-backend/open/data/catalogs";
const HKO_XML_ENDPOINT = "https://www.hko.gov.hk/gts/QEM/eq_app-30d_uc.xml";
const HKO_TS_ENDPOINT = "https://www.hko.gov.hk/gts/QEM/app_timestamp_c.txt";

async function ensureCacheDir() {
  await fs.mkdir(CACHE_DIR, { recursive: true });
}

async function ensureBackupDir() {
  await fs.mkdir(path.dirname(BACKUP_CACHE_FILE), { recursive: true });
}

// ─── 服务端内存缓存（避免每次请求都读盘+解析大 JSON） ───────────────────────
let _memCache = null;

function getMemCache() {
  return _memCache;
}

function setMemCache(cache) {
  _memCache = cache;
}

async function readCache() {
  if (_memCache && Array.isArray(_memCache.events) && _memCache.events.length > 0) {
    return _memCache;
  }
  try {
    const raw = await fs.readFile(CACHE_FILE, "utf8");
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed?.events) && parsed.events.length > 0) {
      _memCache = parsed;
    }
    return parsed;
  } catch {
    return null;
  }
}

async function readBackupCache() {
  try {
    const raw = await fs.readFile(BACKUP_CACHE_FILE, "utf8");
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

async function readLocalImportEvents() {
  try {
    const raw = await fs.readFile(LOCAL_IMPORT_FILE, "utf8");
    const parsed = JSON.parse(raw);
    const events = Array.isArray(parsed) ? parsed : parsed?.events;
    return Array.isArray(events) ? events : [];
  } catch {
    return [];
  }
}

async function writeCache(cache) {
  setMemCache(cache);
  await ensureCacheDir();
  // 不用 null,2 美化格式，减少序列化耗时和文件体积
  await fs.writeFile(CACHE_FILE, JSON.stringify(cache), "utf8");
  await ensureBackupDir();
  await fs.writeFile(BACKUP_CACHE_FILE, JSON.stringify(cache), "utf8");
}

async function syncBackupFromCache(cacheMaybe) {
  const cache = cacheMaybe || (await readCache());
  if (!Array.isArray(cache?.events) || cache.events.length === 0) return false;
  await ensureBackupDir();
  await fs.writeFile(BACKUP_CACHE_FILE, JSON.stringify(cache), "utf8");
  return true;
}

async function restoreCacheFromBackupIfNeeded() {
  const current = await readCache();
  if (Array.isArray(current?.events) && current.events.length > 0) {
    return { restored: false, cache: current };
  }

  const backup = await readBackupCache();
  if (Array.isArray(backup?.events) && backup.events.length > 0) {
    await ensureCacheDir();
    await fs.writeFile(CACHE_FILE, JSON.stringify(backup), "utf8");
    setMemCache(backup);
    return { restored: true, cache: backup };
  }

  return { restored: false, cache: current };
}

function toIsoFromCst(datetimeStr) {
  // CENC returns local CN time text like "2026-03-13 08:35:15".
  // Treat it as UTC+8 to get a stable ISO value.
  return new Date(`${datetimeStr.replace(" ", "T")}+08:00`).toISOString();
}

function toIsoFromHko(dateStr, timeStr) {
  const y = dateStr.slice(0, 4);
  const m = dateStr.slice(4, 6);
  const d = dateStr.slice(6, 8);
  const hh = timeStr.slice(0, 2);
  const mm = timeStr.slice(2, 4);
  return new Date(`${y}-${m}-${d}T${hh}:${mm}:00+08:00`).toISOString();
}

function parseTag(block, tagName) {
  const reg = new RegExp(`<${tagName}>([\\s\\S]*?)<\\/${tagName}>`);
  const m = block.match(reg);
  return m ? m[1].trim() : "";
}

function parseHkoEvents(xmlText) {
  const events = [];
  const blocks = xmlText.match(/<Event>[\s\S]*?<\/Event>/g) || [];

  for (const block of blocks) {
    const id = parseTag(block, "EventId");
    const date = parseTag(block, "HKTDate");
    const time = parseTag(block, "HKTTime");
    const lat = parseFloat(parseTag(block, "Lat"));
    const lon = parseFloat(parseTag(block, "Lon"));
    const mag = parseFloat(parseTag(block, "Mag"));
    const region = parseTag(block, "Region");
    const city = parseTag(block, "City");

    if (!id || !date || !time || Number.isNaN(lat) || Number.isNaN(lon)) {
      continue;
    }

    events.push({
      event_id: `HKO-${id}`,
      occurred_at: toIsoFromHko(date, time),
      latitude: lat,
      longitude: lon,
      magnitude: Number.isNaN(mag) ? null : Number(mag.toFixed(1)),
      location: [region, city].filter(Boolean).join(" / ") || "--",
      source: "HKO",
      source_url: "https://www.hko.gov.hk/sc/gts/equake/quake-info.htm",
    });
  }

  return events;
}

function parseCencEvents(cencJson) {
  const records = Array.isArray(cencJson?.data)
    ? cencJson.data
    : cencJson?.data?.records || [];

  const parseOccurredAt = (row) => {
    const raw = row?.oriTime ?? row?.oriTimeStr;
    if (raw == null) return null;

    let d = null;
    if (typeof raw === "number") {
      d = new Date(raw);
    } else if (/^\d{13}$/.test(String(raw))) {
      d = new Date(Number(raw));
    } else if (/^\d{10}$/.test(String(raw))) {
      d = new Date(Number(raw) * 1000);
    } else if (typeof raw === "string" && raw.includes(" ")) {
      d = new Date(`${raw.replace(" ", "T")}+08:00`);
    } else {
      d = new Date(raw);
    }

    if (!Number.isFinite(d.getTime())) return null;
    return d.toISOString();
  };

  return records
    .map((row) => {
      const lat = Number(row.epiLat);
      const lon = Number(row.epiLon);
      const mag = Number(row.magnitude);
      const occurredAt = parseOccurredAt(row);

      if (!row.uniEventId || Number.isNaN(lat) || Number.isNaN(lon) || !occurredAt) {
        return null;
      }

      return {
        event_id: `CENC-${row.uniEventId}`,
        occurred_at: occurredAt,
        latitude: lat,
        longitude: lon,
        magnitude: Number.isNaN(mag) ? null : Number(mag.toFixed(1)),
        location: row.locName || "--",
        source: "CENC",
        source_url: "https://www.cenc.ac.cn/earthquake-manage-publish-web/search",
      };
    })
    .filter(Boolean);
}

function normalizeSourceText(sourceText) {
  return String(sourceText || "")
    .split("+")
    .map((s) => s.trim())
    .filter(Boolean);
}

function mergeEvent(existing, incoming) {
  const sourceSet = new Set([
    ...normalizeSourceText(existing.source),
    ...normalizeSourceText(incoming.source),
  ]);
  const urlSet = new Set(
    [existing.source_url, incoming.source_url].flatMap((url) =>
      String(url || "")
        .split(",")
        .map((u) => u.trim())
        .filter(Boolean)
    )
  );

  const incomingMag = incoming.magnitude != null ? Number(incoming.magnitude) : NaN;
  const existingMag = existing.magnitude != null ? Number(existing.magnitude) : NaN;

  return {
    ...existing,
    occurred_at: incoming.occurred_at || existing.occurred_at,
    magnitude: Number.isFinite(incomingMag) ? incomingMag : (Number.isFinite(existingMag) ? existingMag : null),
    latitude: Number.isFinite(Number(incoming.latitude)) ? incoming.latitude : existing.latitude,
    longitude: Number.isFinite(Number(incoming.longitude)) ? incoming.longitude : existing.longitude,
    location: (incoming.location && incoming.location !== "--") ? incoming.location : existing.location,
    _updated_at: incoming._updated_at || existing._updated_at || null,
    source: [...sourceSet].sort().join("+"),
    source_url: [...urlSet].join(","),
  };
}

function sourceSet(event) {
  return new Set(normalizeSourceText(event.source));
}

function hasSourceIntersection(a, b) {
  for (const s of a) {
    if (b.has(s)) return true;
  }
  return false;
}

function haversineKm(lat1, lon1, lat2, lon2) {
  const toRad = (n) => (n * Math.PI) / 180;
  const R = 6371;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) *
      Math.cos(toRad(lat2)) *
      Math.sin(dLon / 2) *
      Math.sin(dLon / 2);
  return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function shouldMergeCrossSource(a, b) {
  const aSet = sourceSet(a);
  const bSet = sourceSet(b);
  if (hasSourceIntersection(aSet, bSet)) return false;

  const aTs = new Date(a.occurred_at).getTime();
  const bTs = new Date(b.occurred_at).getTime();
  if (!Number.isFinite(aTs) || !Number.isFinite(bTs)) return false;
  if (Math.abs(aTs - bTs) > 15 * 60 * 1000) return false;

  const distance = haversineKm(
    Number(a.latitude),
    Number(a.longitude),
    Number(b.latitude),
    Number(b.longitude)
  );
  if (!Number.isFinite(distance) || distance > 80) return false;

  const aMag = Number(a.magnitude);
  const bMag = Number(b.magnitude);
  if (Number.isFinite(aMag) && Number.isFinite(bMag) && Math.abs(aMag - bMag) > 0.8) {
    return false;
  }

  return true;
}

// 时间戳已预计算的快速版本（供 dedupeCrossSource 内层循环使用）
function shouldMergeCrossSourceFast(a, b, aTs, bTs) {
  if (hasSourceIntersection(sourceSet(a), sourceSet(b))) return false;

  const distance = haversineKm(
    Number(a.latitude),
    Number(a.longitude),
    Number(b.latitude),
    Number(b.longitude)
  );
  if (!Number.isFinite(distance) || distance > 80) return false;

  const aMag = Number(a.magnitude);
  const bMag = Number(b.magnitude);
  if (Number.isFinite(aMag) && Number.isFinite(bMag) && Math.abs(aMag - bMag) > 0.8) {
    return false;
  }

  return true;
}

function dedupeCrossSource(events) {
  const MERGE_WINDOW_MS = 15 * 60 * 1000;

  // 预计算时间戳，避免内层循环重复 new Date() 解析
  const rows = events
    .map((e) => ({ e, ts: new Date(e.occurred_at).getTime() }))
    .filter((r) => Number.isFinite(r.ts));

  // 按时间升序排列，让相近事件相邻，缩小比较窗口
  rows.sort((a, b) => a.ts - b.ts);

  const used = new Uint8Array(rows.length);
  const result = [];

  for (let i = 0; i < rows.length; i++) {
    if (used[i]) continue;
    let current = rows[i].e;
    const iTs = rows[i].ts;

    // 只向后扫描 15 分钟窗口内的事件（O(k) 而非 O(n)）
    for (let j = i + 1; j < rows.length && rows[j].ts - iTs <= MERGE_WINDOW_MS; j++) {
      if (used[j]) continue;
      // 时间已满足，仅需检查来源、距离和震级
      if (shouldMergeCrossSourceFast(current, rows[j].e, iTs, rows[j].ts)) {
        current = mergeEvent(current, rows[j].e);
        used[j] = 1;
      }
    }
    result.push(current);
  }

  return result;
}

// 完整去重：event_id 哈希合并 + 跨来源模糊匹配（仅用于小规模集合）
function mergeAndDedupe(eventsA, eventsB) {
  const byEventId = new Map();
  for (const item of [...eventsA, ...eventsB]) {
    if (!item.event_id) continue;
    if (!byEventId.has(item.event_id)) {
      byEventId.set(item.event_id, item);
    } else {
      byEventId.set(item.event_id, mergeEvent(byEventId.get(item.event_id), item));
    }
  }

  const merged = dedupeCrossSource([...byEventId.values()]);
  return merged.sort(
    (a, b) => new Date(b.occurred_at) - new Date(a.occurred_at)
  );
}

function eventContentChanged(a, b) {
  return a.magnitude !== b.magnitude ||
    a.latitude !== b.latitude ||
    a.longitude !== b.longitude ||
    a.occurred_at !== b.occurred_at ||
    a.location !== b.location;
}

function mergeIntoCache(newEvents, existingEvents) {
  const byId = new Map();
  for (const e of existingEvents) {
    if (e.event_id) byId.set(e.event_id, e);
  }
  for (const e of newEvents) {
    if (!e.event_id) continue;
    if (byId.has(e.event_id)) {
      const old = byId.get(e.event_id);
      if (eventContentChanged(old, e)) {
        byId.set(e.event_id, mergeEvent(old, e));
      } else {
        // 内容未变化，保留旧的 _updated_at
        byId.set(e.event_id, { ...mergeEvent(old, e), _updated_at: old._updated_at || e._updated_at });
      }
    } else {
      byId.set(e.event_id, e);
    }
  }
  return [...byId.values()].sort(
    (a, b) => new Date(b.occurred_at) - new Date(a.occurred_at)
  );
}

function filterByPeriod(events, period) {
  if (period === "all") return events;
  const now = Date.now();
  const msMap = {
    "1h": 60 * 60 * 1000,
    "24h": 24 * 60 * 60 * 1000,
    "7d": 7 * 24 * 60 * 60 * 1000,
    "30d": THIRTY_DAYS_MS,
    "365d": ONE_YEAR_MS,
    "3y": THREE_YEARS_MS,
    "5y": FIVE_YEARS_MS,
    "10y": TEN_YEARS_MS,
    "30y": THIRTY_YEARS_MS,
  };
  const windowMs = msMap[period] || msMap["30d"];
  return events.filter((e) => now - new Date(e.occurred_at).getTime() <= windowMs);
}

// ─── USGS 历史数据按需加载 ────────────────────────────────────────────────────
let _historicalCache = new Map();

async function loadHistoricalYear(year) {
  if (_historicalCache.has(year)) return _historicalCache.get(year);
  const filePath = path.join(HISTORICAL_DIR, `usgs-${year}.json`);
  try {
    const raw = await fs.readFile(filePath, "utf8");
    const data = JSON.parse(raw);
    const events = Array.isArray(data.events) ? data.events : [];
    _historicalCache.set(year, events);
    return events;
  } catch {
    _historicalCache.set(year, []);
    return [];
  }
}

async function loadHistoricalRange(fromYear, toYear) {
  const tasks = [];
  for (let y = fromYear; y <= toYear; y++) tasks.push(loadHistoricalYear(y));
  const results = await Promise.all(tasks);
  return results.flat();
}

function needsHistoricalData(period) {
  return ["5y", "10y", "30y"].includes(period);
}

function historicalYearRange(period) {
  const currentYear = new Date().getFullYear();
  if (period === "5y") return { from: currentYear - 5, to: currentYear };
  if (period === "10y") return { from: currentYear - 10, to: currentYear };
  if (period === "30y") return { from: currentYear - 30, to: currentYear };
  return { from: currentYear - 3, to: currentYear };
}

async function fetchCenc() {
  const cutoff = Date.now() - TWENTY_YEARS_MS;
  const res = await fetch(CENC_ENDPOINT, {
    headers: { Accept: "application/json" },
  });
  if (!res.ok) {
    throw new Error(`CENC HTTP ${res.status}`);
  }
  const all = parseCencEvents(await res.json());
  return all.filter((e) => new Date(e.occurred_at).getTime() >= cutoff);
}

async function fetchHko() {
  const [xmlRes, tsRes] = await Promise.all([
    fetch(HKO_XML_ENDPOINT),
    fetch(HKO_TS_ENDPOINT),
  ]);
  if (!xmlRes.ok) {
    throw new Error(`HKO XML HTTP ${xmlRes.status}`);
  }
  const xmlText = await xmlRes.text();
  const updatedAtText = tsRes.ok ? (await tsRes.text()).trim() : null;
  return { events: parseHkoEvents(xmlText), updatedAtText };
}

function withCacheMeta(cache, extraMeta = {}) {
  return {
    events: Array.isArray(cache?.events) ? cache.events : [],
    meta: {
      ...(cache?.meta || {}),
      ...extraMeta,
    },
  };
}

function isCacheStale(cache) {
  const cacheTime = cache?.meta?.cached_at ? new Date(cache.meta.cached_at).getTime() : 0;
  if (!cacheTime) return true;
  return Date.now() - cacheTime >= CACHE_TTL_MS;
}

async function fetchAndBuildCacheSnapshot(previousCache = {}) {
  const cache = previousCache || {};
  const existingEvents = Array.isArray(cache?.events) ? cache.events : [];
  const localImportedEvents = await readLocalImportEvents();

  const sourceErrors = [];
  let cencEvents = [];
  let hkoEvents = [];
  let hkoUpdatedAt = null;

  const [cencResult, hkoResult] = await Promise.allSettled([fetchCenc(), fetchHko()]);

  if (cencResult.status === "fulfilled") {
    cencEvents = cencResult.value;
  } else {
    sourceErrors.push({ source: "CENC", message: cencResult.reason?.message || "fetch failed" });
    cencEvents = cache?.sources?.cenc?.events || [];
  }

  if (hkoResult.status === "fulfilled") {
    hkoEvents = hkoResult.value.events;
    hkoUpdatedAt = hkoResult.value.updatedAtText;
  } else {
    sourceErrors.push({ source: "HKO", message: hkoResult.reason?.message || "fetch failed" });
    hkoEvents = cache?.sources?.hko?.events || [];
    hkoUpdatedAt = cache?.sources?.hko?.updated_at_text || null;
  }

  const now = new Date().toISOString();
  const stampUpdatedAt = (events) => events.map((e) => ({ ...e, _updated_at: now }));
  const mergedNetwork = mergeAndDedupe(stampUpdatedAt(cencEvents), stampUpdatedAt(hkoEvents));
  const mergedWithLocalImport = mergeAndDedupe(mergedNetwork, stampUpdatedAt(localImportedEvents));
  const merged = mergeIntoCache(mergedWithLocalImport, existingEvents);
  return {
    meta: {
      cached_at: new Date().toISOString(),
      cache_ttl_ms: CACHE_TTL_MS,
      cache_hit: false,
      source_errors: sourceErrors,
      source_count: {
        cenc: cencEvents.length,
        hko: hkoEvents.length,
        local_import: localImportedEvents.length,
        existing_cache: existingEvents.length,
      },
    },
    sources: {
      cenc: { events: cencEvents },
      hko: { events: hkoEvents, updated_at_text: hkoUpdatedAt },
      local_import: { events: localImportedEvents, file: LOCAL_IMPORT_FILE },
    },
    events: merged,
  };
}

let refreshPromise = null;
async function refreshCacheInBackground(previousCache = {}) {
  if (refreshPromise) return refreshPromise;
  refreshPromise = (async () => {
    const newCache = await fetchAndBuildCacheSnapshot(previousCache);
    await writeCache(newCache);
    return newCache;
  })()
    .catch((err) => {
      console.warn("Background cache refresh failed:", err?.message || err);
      throw err;
    })
    .finally(() => {
      refreshPromise = null;
    });
  return refreshPromise;
}

async function getEarthquakes({ forceRefresh = false } = {}) {
  const restored = await restoreCacheFromBackupIfNeeded();
  const cache = restored?.cache || {};
  const hasCache = Array.isArray(cache.events) && cache.events.length > 0;
  const stale = isCacheStale(cache);

  if (forceRefresh) {
    try {
      const fresh = await refreshCacheInBackground(cache);
      return withCacheMeta(fresh, {
        cache_hit: false,
        stale_cache: false,
        refresh_in_background: false,
      });
    } catch (err) {
      if (hasCache) {
        return withCacheMeta(cache, {
          cache_hit: true,
          stale_cache: true,
          refresh_in_background: false,
          source_errors: [
            ...(cache?.meta?.source_errors || []),
            { source: "refresh", message: err.message || "force refresh failed" },
          ],
        });
      }
      throw err;
    }
  }

  // Cache-first: always return local cache first when available.
  if (hasCache) {
    if (stale) {
      refreshCacheInBackground(cache).catch(() => {});
    }
    return withCacheMeta(cache, {
      cache_hit: true,
      stale_cache: stale,
      refresh_in_background: stale,
      bootstrap_from_backup: Boolean(restored?.restored),
    });
  }

  // No local cache yet, fetch network immediately.
  const fresh = await refreshCacheInBackground(cache);
  return withCacheMeta(fresh, {
    cache_hit: false,
    stale_cache: false,
    refresh_in_background: false,
    bootstrap_from_backup: Boolean(restored?.restored),
  });
}

function getContentType(filePath) {
  if (filePath.endsWith(".html")) return "text/html; charset=utf-8";
  if (filePath.endsWith(".css")) return "text/css; charset=utf-8";
  if (filePath.endsWith(".js")) return "application/javascript; charset=utf-8";
  if (filePath.endsWith(".json")) return "application/json; charset=utf-8";
  return "text/plain; charset=utf-8";
}

const COMPRESSIBLE_RE = /\.(html|css|js|json|xml|txt|svg)$/;

async function serveStatic(req, res) {
  const urlPath = req.url === "/" ? "/index.html" : req.url;
  const safePath = path.normalize(urlPath).replace(/^(\.\.[/\\])+/, "");
  const filePath = path.join(PUBLIC_DIR, safePath);

  try {
    const stat = await fs.stat(filePath);
    if (!stat.isFile()) throw new Error("not file");
    const content = await fs.readFile(filePath);
    const headers = { "Content-Type": getContentType(filePath) };
    if (/\.(png|jpg|jpeg|webp|ico)$/.test(filePath)) {
      headers["Cache-Control"] = "public, max-age=86400";
    } else {
      headers["Cache-Control"] = "no-cache";
    }

    const acceptEncoding = (req.headers["accept-encoding"] || "");
    if (COMPRESSIBLE_RE.test(filePath) && acceptEncoding.includes("gzip") && content.length > 1024) {
      const compressed = await gzip(content, { level: zlib.Z_BEST_SPEED });
      headers["Content-Encoding"] = "gzip";
      headers["Vary"] = "Accept-Encoding";
      res.writeHead(200, headers);
      res.end(compressed);
    } else {
      res.writeHead(200, headers);
      res.end(content);
    }
  } catch {
    res.writeHead(404, { "Content-Type": "application/json; charset=utf-8" });
    res.end(JSON.stringify({ error: "Not Found" }));
  }
}

async function sendJson(res, status, data, req) {
  try {
    if (res.headersSent) return;
    const json = JSON.stringify(data);
    const acceptEncoding = (req && req.headers && req.headers["accept-encoding"]) || "";
    if (acceptEncoding.includes("gzip") && json.length > 1024) {
      const compressed = await gzip(Buffer.from(json, "utf8"), { level: zlib.Z_BEST_SPEED });
      res.writeHead(status, {
        "Content-Type": "application/json; charset=utf-8",
        "Content-Encoding": "gzip",
        "Cache-Control": "no-store",
        "Vary": "Accept-Encoding",
      });
      res.end(compressed);
    } else {
      res.writeHead(status, {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "no-store",
      });
      res.end(json);
    }
  } catch (e) {
    if (e.code !== "EPIPE" && e.code !== "ERR_HTTP_HEADERS_SENT" && e.code !== "ECONNRESET") {
      console.warn("[sendJson error]", e.code, e.message);
    }
  }
}

// 全局兜底：防止未捕获异常 / Promise rejection 导致进程退出
process.on("uncaughtException", (err) => {
  if (err.code === "EPIPE" || err.code === "ECONNRESET") return; // 客户端断开，忽略
  console.error("[uncaughtException]", err.message || err);
});
process.on("unhandledRejection", (reason) => {
  const msg = reason instanceof Error ? reason.message : String(reason);
  console.warn("[unhandledRejection]", msg);
});

const server = http.createServer(async (req, res) => {
  // 客户端中途断开时静默，不触发未捕获异常
  req.on("error", () => {});
  res.on("error", () => {});

  try {
    const reqUrl = new URL(req.url, `http://${req.headers.host}`);

    if (reqUrl.pathname === "/api/earthquakes" && req.method === "GET") {
      const period = reqUrl.searchParams.get("period") || "30d";
      const limit = Math.max(1, Math.min(50000, Number(reqUrl.searchParams.get("limit")) || 1000));
      const refresh = reqUrl.searchParams.get("refresh") === "1";
      const slim = reqUrl.searchParams.get("slim") === "1";
      const compact = reqUrl.searchParams.get("compact") === "1";
      const minmag = Number(reqUrl.searchParams.get("minmag")) || 0;
      const sinceParam = reqUrl.searchParams.get("since");
      const includeUpdatedMin = Number(reqUrl.searchParams.get("include_updated")) || 0;

      const data = await getEarthquakes({ forceRefresh: refresh });
      let allEvents = data.events;

      if (needsHistoricalData(period)) {
        const { from, to } = historicalYearRange(period);
        const historical = await loadHistoricalRange(from, to);
        if (historical.length > 0) {
          const byId = new Map();
          for (const e of allEvents) { if (e.event_id) byId.set(e.event_id, e); }
          for (const e of historical) {
            if (e.event_id && !byId.has(e.event_id)) byId.set(e.event_id, e);
          }
          allEvents = [...byId.values()].sort(
            (a, b) => new Date(b.occurred_at) - new Date(a.occurred_at)
          );
        }
      }

      let periodFiltered = filterByPeriod(allEvents, period);

      const isIncremental = Boolean(sinceParam);
      if (isIncremental) {
        const sinceMs = new Date(sinceParam).getTime();
        if (!Number.isFinite(sinceMs)) {
          return sendJson(res, 400, { error: "Invalid 'since' timestamp" }, req);
        }
        const updatedCutoffMs = includeUpdatedMin > 0
          ? Date.now() - includeUpdatedMin * 60 * 1000
          : 0;
        periodFiltered = periodFiltered.filter((e) => {
          const occurredMs = new Date(e.occurred_at).getTime();
          if (occurredMs > sinceMs) return true;
          if (updatedCutoffMs > 0 && e._updated_at) {
            const updMs = new Date(e._updated_at).getTime();
            if (Number.isFinite(updMs) && updMs >= updatedCutoffMs) return true;
          }
          return false;
        });
      }

      if (minmag > 0) {
        periodFiltered = periodFiltered.filter(
          (e) => (Number(e.magnitude) || 0) >= minmag
        );
      }

      const filtered = periodFiltered.slice(0, limit);

      let eventsOut;
      if (compact) {
        eventsOut = filtered.map((e) => ({
          t: e.occurred_at,
          la: e.latitude,
          lo: e.longitude,
          m: e.magnitude,
          l: e.location || "",
          s: e.source || "",
        }));
      } else if (slim) {
        eventsOut = filtered.map(({ source_url: _drop, ...rest }) => rest);
      } else {
        eventsOut = filtered;
      }

      return sendJson(res, 200, {
        period,
        limit,
        total: periodFiltered.length,
        returned: filtered.length,
        compact: compact || undefined,
        latest: eventsOut[0] || null,
        events: eventsOut,
        incremental: isIncremental,
        meta: data.meta,
      }, req);
    }

    if (reqUrl.pathname === "/api/health" && req.method === "GET") {
      return sendJson(res, 200, { ok: true, time: new Date().toISOString() }, req);
    }

    if (reqUrl.pathname === "/api/cache/bootstrap" && req.method === "GET") {
      const restored = await restoreCacheFromBackupIfNeeded();
      const cache = restored?.cache || {};
      return sendJson(res, 200, {
        restored: Boolean(restored?.restored),
        has_cache: Array.isArray(cache?.events) && cache.events.length > 0,
        total: Array.isArray(cache?.events) ? cache.events.length : 0,
        backup_file: "/bootstrap-cache/earthquake-cache.backup.json",
      }, req);
    }

    await serveStatic(req, res);
  } catch (err) {
    if (err.code === "EPIPE" || err.code === "ECONNRESET") return;
    sendJson(res, 500, { error: err.message || "Internal Server Error" }, req);
  }
});

// 显式绑定 IPv4，避免部分环境下仅监听 IPv6 导致 Chrome 用 127.0.0.1 无法访问
server.listen(PORT, "0.0.0.0", () => {
  console.log(`Earthquake preview running: http://127.0.0.1:${PORT} 或 http://localhost:${PORT}`);
  syncBackupFromCache().catch((err) => {
    console.warn("Backup sync from cache failed:", err?.message || err);
  });
  restoreCacheFromBackupIfNeeded()
    .then((r) => {
      if (r?.restored) {
        console.log("Cache restored from deploy backup.");
      }
    })
    .catch((err) => {
      console.warn("Backup restore check failed:", err?.message || err);
    });
});
