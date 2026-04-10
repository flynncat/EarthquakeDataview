const test = require("node:test");
const assert = require("node:assert/strict");
const { buildSecondLayerData, buildKeywords } = require("../public/enrichment-links.js");

test("buildKeywords should include date, location and magnitude", () => {
  const keyword = buildKeywords({
    occurred_at: "2026-03-15T12:34:56.000Z",
    location: "台湾海峡",
    magnitude: 5.21,
  });

  assert.equal(keyword.zh, "2026-03-15 台湾海峡 M5.2 地震");
  assert.equal(keyword.en, "台湾海峡 earthquake M5.2 2026-03-15");
});

test("buildKeywords should fallback to coordinates when location missing", () => {
  const keyword = buildKeywords({
    occurred_at: "2026-03-15T12:34:56.000Z",
    latitude: 24.12345,
    longitude: 121.98765,
    magnitude: 4.01,
    location: "--",
  });

  assert.equal(keyword.zh, "2026-03-15 24.123,121.988 M4.0 地震");
});

test("buildSecondLayerData should append official links", () => {
  const secondLayer = buildSecondLayerData({
    occurred_at: "2026-03-15T12:34:56.000Z",
    location: "福建沿海",
    magnitude: 4.8,
    source: "CENC+HKO",
    source_url: "https://example-a.com, https://example-b.com",
  });

  assert.equal(secondLayer.version, 1);
  assert.equal(secondLayer.links.length, 6);
  assert.equal(secondLayer.links.at(-1).type, "official");
  assert.equal(secondLayer.links.at(-1).url, "https://example-b.com");
});
