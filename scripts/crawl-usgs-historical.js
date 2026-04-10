/**
 * USGS 30-year historical earthquake data crawler
 *
 * Fetches M4.0+ earthquakes from USGS FDSNWS Event API, year by year,
 * and stores them as per-year JSON files in .cache/historical/.
 *
 * Usage:  node scripts/crawl-usgs-historical.js [--from 1996] [--to 2026] [--min-mag 4.0]
 *
 * Rate limiting: 1.5s delay between requests to be respectful to USGS servers.
 */

const fs = require("fs/promises");
const path = require("path");

const HISTORICAL_DIR = path.join(__dirname, "..", ".cache", "historical");
const USGS_API = "https://earthquake.usgs.gov/fdsnws/event/1/query";
const DELAY_MS = 1500;
const MAX_PER_REQUEST = 20000;

function parseArgs() {
  const args = process.argv.slice(2);
  const opts = { from: 1996, to: new Date().getFullYear(), minMag: 4.0 };
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--from" && args[i + 1]) opts.from = Number(args[++i]);
    if (args[i] === "--to" && args[i + 1]) opts.to = Number(args[++i]);
    if (args[i] === "--min-mag" && args[i + 1]) opts.minMag = Number(args[++i]);
  }
  return opts;
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function parseUsgsGeoJson(geojson) {
  if (!geojson?.features) return [];
  return geojson.features
    .map((f) => {
      const p = f.properties || {};
      const coords = f.geometry?.coordinates || [];
      const lon = coords[0];
      const lat = coords[1];
      const depth = coords[2];
      if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
      const occurredAt = p.time ? new Date(p.time).toISOString() : null;
      if (!occurredAt) return null;
      return {
        event_id: `USGS-${f.id || p.code || p.ids?.replace(/,/g, "") || ""}`,
        occurred_at: occurredAt,
        latitude: lat,
        longitude: lon,
        depth: Number.isFinite(depth) ? depth : null,
        magnitude: Number.isFinite(p.mag) ? Number(p.mag.toFixed(1)) : null,
        location: p.place || "--",
        source: "USGS",
        source_url: p.url || "https://earthquake.usgs.gov",
      };
    })
    .filter(Boolean);
}

async function fetchYear(year, minMag) {
  const starttime = `${year}-01-01`;
  const endtime = `${year + 1}-01-01`;
  const url =
    `${USGS_API}?format=geojson&starttime=${starttime}&endtime=${endtime}` +
    `&minmagnitude=${minMag}&orderby=time&limit=${MAX_PER_REQUEST}`;

  console.log(`  Fetching ${year} (M${minMag}+)...`);
  const res = await fetch(url);
  if (!res.ok) {
    throw new Error(`USGS HTTP ${res.status} for year ${year}: ${await res.text().catch(() => "")}`);
  }
  const geojson = await res.json();
  const events = parseUsgsGeoJson(geojson);
  console.log(`  ${year}: ${events.length} events (metadata count: ${geojson.metadata?.count || "?"})`);

  if (geojson.metadata?.count > MAX_PER_REQUEST) {
    console.warn(`  ⚠ Year ${year} has ${geojson.metadata.count} events, exceeding limit ${MAX_PER_REQUEST}. Consider splitting into half-years.`);
    const midUrl =
      `${USGS_API}?format=geojson&starttime=${year}-07-01&endtime=${endtime}` +
      `&minmagnitude=${minMag}&orderby=time&limit=${MAX_PER_REQUEST}`;
    await sleep(DELAY_MS);
    const midRes = await fetch(midUrl);
    if (midRes.ok) {
      const midGeo = await midRes.json();
      const midEvents = parseUsgsGeoJson(midGeo);
      const byId = new Map();
      for (const e of [...events, ...midEvents]) byId.set(e.event_id, e);
      return [...byId.values()].sort(
        (a, b) => new Date(b.occurred_at) - new Date(a.occurred_at)
      );
    }
  }
  return events.sort((a, b) => new Date(b.occurred_at) - new Date(a.occurred_at));
}

async function main() {
  const { from, to, minMag } = parseArgs();
  console.log(`\nUSGS Historical Earthquake Crawler`);
  console.log(`Range: ${from} – ${to}, Min magnitude: M${minMag}`);
  console.log(`Output: ${HISTORICAL_DIR}\n`);

  await fs.mkdir(HISTORICAL_DIR, { recursive: true });

  let totalEvents = 0;
  for (let year = to; year >= from; year--) {
    const outFile = path.join(HISTORICAL_DIR, `usgs-${year}.json`);

    try {
      const stat = await fs.stat(outFile);
      if (stat.size > 100) {
        const existing = JSON.parse(await fs.readFile(outFile, "utf8"));
        if (Array.isArray(existing.events) && existing.events.length > 0) {
          console.log(`  ${year}: skip (${existing.events.length} events already cached)`);
          totalEvents += existing.events.length;
          continue;
        }
      }
    } catch {}

    try {
      const events = await fetchYear(year, minMag);
      await fs.writeFile(
        outFile,
        JSON.stringify({
          year,
          min_magnitude: minMag,
          crawled_at: new Date().toISOString(),
          count: events.length,
          events,
        }),
        "utf8"
      );
      totalEvents += events.length;
      console.log(`  ✓ Saved ${outFile} (${events.length} events)`);
    } catch (err) {
      console.error(`  ✗ Failed ${year}: ${err.message}`);
    }

    await sleep(DELAY_MS);
  }

  console.log(`\nDone. Total: ${totalEvents} events across ${to - from + 1} years.\n`);
}

main().catch((err) => {
  console.error("Fatal:", err);
  process.exit(1);
});
