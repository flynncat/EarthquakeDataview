(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory();
    return;
  }
  root.EnrichmentLinks = factory();
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  function safeText(value) {
    return String(value || "").trim();
  }

  function formatDateForQuery(iso) {
    const d = new Date(iso);
    if (!Number.isFinite(d.getTime())) return "";
    const yyyy = d.getFullYear();
    const mm = String(d.getMonth() + 1).padStart(2, "0");
    const dd = String(d.getDate()).padStart(2, "0");
    return `${yyyy}-${mm}-${dd}`;
  }

  function formatMagnitude(magnitude) {
    const m = Number(magnitude);
    if (!Number.isFinite(m)) return "";
    return `M${m.toFixed(1)}`;
  }

  function resolveLocation(event) {
    const location = safeText(event?.location);
    if (location && location !== "--") return location;
    const lat = Number(event?.latitude);
    const lon = Number(event?.longitude);
    if (Number.isFinite(lat) && Number.isFinite(lon)) {
      return `${lat.toFixed(3)},${lon.toFixed(3)}`;
    }
    return "地震";
  }

  function buildKeywords(event) {
    const location = resolveLocation(event);
    const mag = formatMagnitude(event?.magnitude);
    const date = formatDateForQuery(event?.occurred_at);
    const zhParts = [date, location, mag, "地震"].filter(Boolean);
    const enParts = [location, "earthquake", mag, date].filter(Boolean);
    return {
      zh: zhParts.join(" "),
      en: enParts.join(" "),
    };
  }

  function splitUrls(urlText) {
    return safeText(urlText)
      .split(",")
      .map((u) => u.trim())
      .filter(Boolean);
  }

  function makeSearchUrl(base, keyword) {
    return `${base}${encodeURIComponent(keyword)}`;
  }

  function buildSecondLayerData(event) {
    const keyword = buildKeywords(event);
    const links = [
      {
        id: "news_google",
        type: "news",
        provider: "google",
        label: "Google 搜索",
        url: makeSearchUrl("https://www.google.com/search?q=", keyword.zh),
      },
      {
        id: "news_baidu",
        type: "news",
        provider: "baidu",
        label: "Baidu 搜索",
        url: makeSearchUrl("https://www.baidu.com/s?wd=", keyword.zh),
      },
      {
        id: "video_youtube",
        type: "video",
        provider: "youtube",
        label: "YouTube 视频",
        url: makeSearchUrl("https://www.youtube.com/results?search_query=", keyword.en),
      },
      {
        id: "video_bilibili",
        type: "video",
        provider: "bilibili",
        label: "Bilibili 视频",
        url: makeSearchUrl("https://search.bilibili.com/all?keyword=", keyword.zh),
      },
    ];

    const officialLinks = splitUrls(event?.source_url).map((url, idx) => ({
      id: `official_${idx + 1}`,
      type: "official",
      provider: "official",
      label: `${safeText(event?.source) || "官方"}来源 ${idx + 1}`,
      url,
    }));

    return {
      version: 1,
      keyword,
      links: [...links, ...officialLinks],
    };
  }

  return {
    buildSecondLayerData,
    buildKeywords,
  };
});
