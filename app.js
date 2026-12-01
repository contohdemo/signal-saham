/* =========================================================
   call you — STAR GROUP | Main Application Logic (app.js)
   Anti-Flicker Live Chart + Dynamic Live % + Validated TP/SL
   Live Macro (IHSG, USD/IDR, Gold) + Live News + Auto History
   Pure GitHub Pages + Firebase RTDB Live Engine
   ========================================================= */

const FIREBASE_WEB_API_KEY = "AIzaSyD8QSMhRk9Unxab2kzND-e8AG6AcO2QIbM";
const ADMIN_EMAIL = "bintanggggariiii0000@gmail.com";
const ADMIN_WA_NUMBER = "6289531789261"; // 0895-3178-9261
const WIB_OFFSET_SEC = 7 * 3600;

let currentUser = null;
let isAdminUser = false;
let listenersStarted = false;
let activeUserRef = null;
let expiryCheckTimer = null;
let isLoggingOut = false;
let lastLoggedUid = null;
let maxHargaFilter = 0;
let deferredInstallPrompt = null;

let activeTvChart = null;
let activeTvSeries = null;
let activeTvResizeObserver = null;
let activeModalChartMeta = null;
let modalLivePollTimer = null;
let lastClientSyncMs = 0;
let isClientSyncRunning = false;
let initialClientSyncDone = false;
let lastNewsSyncClientMs = 0;
let isNewsSyncRunning = false;

const renderedOnceFlags = {
  bpjs: false,
  scalp: false,
  inv: false
};

const expandedCards = new Set();
const chartSignalRegistry = {};
const clientLiveCache = {};
const liveTickBuffer = {};
const persistedHistoryKeys = new Set();
let clientFetchedNews = [];

let appState = {
  tanggal_bursa: "-",
  updated_at: "-",
  shock_halt: false,
  shock_reason: "",
  shock_headline: "",
  daftar_sinyal: [],
  funnel_tahap1: [],
  alasan_seleksi_ai: ""
};

let scalpState = {
  updated_at: "-",
  updated_wib: "-",
  tanggal: "-",
  session_code: "CLOSED",
  session_label: "MENUNGGU SESI BURSA",
  daftar_scalping: []
};

let investmentState = {
  tanggal_bursa: "-",
  updated_at: "-",
  shock_halt: false,
  macro_regime: "NORMAL",
  macro_risk_score: 3,
  ringkasan_strategi: "Seleksi saham berpotensi +50% hingga multibagger berbasis katalis akuisisi/backdoor, rights issue injeksi aset, dan pertumbuhan EPS.",
  katalis_berita_terdeteksi: [],
  daftar_investment: []
};

let newsState = {
  macro_quotes: [],
  risk_score: 3,
  shock_halt: false,
  regime: "NORMAL",
  headline_utama: "Menunggu pembaruan data makro...",
  ringkasan_makro: "-",
  berita_valid: []
};

let metaState = {
  ia_used_today: 0,
  ia_limit_daily: 5,
  groq_calls_today: 0,
  last_news_sync: "-",
  last_signal_sync: "-"
};

let historyRawData = null;
let serverErrorsRaw = null;
let clientRuntimeErrors = [];

/* ----------------- HELPER, FRAKSI BEI & FORMATTER ----------------- */

function setElText(id, text) {
  const el = document.getElementById(id);
  if (el) el.textContent = text;
  return el;
}

function setElHtml(id, html) {
  const el = document.getElementById(id);
  if (el) el.innerHTML = html;
  return el;
}

function escapeHtmlAttr(str) {
  return String(str || "")
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function formatIdr(angka) {
  return "Rp " + Math.round(Number(angka || 0)).toLocaleString("id-ID");
}

function formatAngkaLokal(angka) {
  return Math.round(Number(angka || 0)).toLocaleString("id-ID");
}

function formatMacroPrice(name, price) {
  const num = Number(price || 0);
  if (num <= 0 || Number.isNaN(num)) return "-";
  const upper = String(name || "").toUpperCase();
  if (upper.includes("IHSG") || upper.includes("IDR") || upper.includes("KURS") || num >= 1000) {
    return num.toLocaleString("id-ID", { maximumFractionDigits: 2 });
  }
  return num.toLocaleString("id-ID", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function formatPersenDinamis(pct) {
  const num = Number(pct || 0);
  const clean = Math.abs(num) < 0.005 ? 0 : Number(num.toFixed(2));
  const prefix = clean > 0 ? "+" : "";
  return `${prefix}${clean.toFixed(2)}%`;
}

function getIdxTick(price) {
  const p = Number(price || 0);
  if (p < 200) return 1;
  if (p < 500) return 2;
  if (p < 2000) return 5;
  if (p < 5000) return 10;
  return 25;
}

function roundToIdxTick(price, mode = "nearest") {
  const p = Math.max(50, Number(price || 50));
  const tick = getIdxTick(p);
  if (mode === "ceil") return Math.ceil(p / tick) * tick;
  if (mode === "floor") return Math.floor(p / tick) * tick;
  return Math.round(p / tick) * tick;
}

function kalibrasiLevelTpsl(rawEntry, rawTp, rawSl, mode = "BPJS") {
  const entry = roundToIdxTick(Math.max(50, Number(rawEntry || 50)), "ceil");
  const tick = getIdxTick(entry);

  if (mode === "INVESTMENT") {
    const cleanTp = roundToIdxTick(Number(rawTp || 0), "ceil");
    const cleanSl = roundToIdxTick(Number(rawSl || 0), "floor");
    return {
      entry,
      tp: cleanTp > entry ? cleanTp : roundToIdxTick(entry * 1.5, "ceil"),
      sl: cleanSl > 0 && cleanSl < entry ? cleanSl : roundToIdxTick(entry * 0.88, "floor")
    };
  }

  let sl = roundToIdxTick(Number(rawSl || 0), "floor");
  const defaultSlPct = mode === "SCALPING" ? 0.985 : 0.98;
  if (sl <= 0 || sl >= entry || (entry - sl) < tick * 2) {
    sl = roundToIdxTick(entry * defaultSlPct, "floor");
    if (sl >= entry) sl = Math.max(50, entry - tick * 2);
  }

  const risk = Math.max(tick * 2, entry - sl);
  const minPctRate = mode === "SCALPING" ? 0.02 : 0.03;
  const rrMultiplier = mode === "SCALPING" ? 1.4 : 1.25;

  const minRewardByPct = Math.ceil((entry * minPctRate) / tick) * tick;
  const minRewardByRr = Math.ceil((risk * rrMultiplier) / tick) * tick;
  const minRequiredReward = Math.max(tick * 3, minRewardByPct, minRewardByRr);

  let tp = roundToIdxTick(Number(rawTp || 0), "ceil");
  if (tp <= entry || (tp - entry) < minRequiredReward) {
    tp = entry + minRequiredReward;
  }

  return { entry, tp, sl };
}

function deteksiHitTpslKronologis(intraSeries, tp, sl, highToday = 0, lowToday = 0, fallbackStatus = "") {
  if (Array.isArray(intraSeries) && intraSeries.length > 0) {
    for (const bar of intraSeries) {
      const bHigh = typeof bar === "object" && bar !== null
        ? Number(bar.high ?? bar.price ?? bar.close ?? 0)
        : Number(bar || 0);
      const bLow = typeof bar === "object" && bar !== null
        ? Number(bar.low ?? bar.price ?? bar.close ?? 0)
        : Number(bar || 0);

      if (tp > 0 && bHigh >= tp) return "HIT TP";
      if (sl > 0 && bLow > 0 && bLow <= sl) return "HIT SL";
    }
  }

  if (tp > 0 && highToday >= tp) return "HIT TP";
  if (sl > 0 && lowToday > 0 && lowToday <= sl) return "HIT SL";
  return fallbackStatus;
}

function getWIBDate(dateObj = new Date()) {
  return new Date(dateObj.toLocaleString("en-US", { timeZone: "Asia/Jakarta" }));
}

function getWIBDateStr(dateObj = new Date()) {
  return dateObj.toLocaleDateString("en-CA", { timeZone: "Asia/Jakarta" });
}

function isMarketOpenWIB() {
  const wib = getWIBDate();
  const day = wib.getDay(); // 1..5 = Senin..Jumat
  if (day === 0 || day === 6) return false;
  const mins = wib.getHours() * 60 + wib.getMinutes();
  // Sesi 1: 09:00 - 12:00 (540 - 720), Sesi 2: 13:30 - 15:50 (810 - 950)
  return (mins >= 540 && mins <= 720) || (mins >= 810 && mins <= 950);
}

function isAfterMarketOpenTodayWIB() {
  const wib = getWIBDate();
  const day = wib.getDay();
  if (day === 0 || day === 6) return false;
  return wib.getHours() >= 9;
}

function formatWaktuWIB(isoStr) {
  if (!isoStr || isoStr === "-") return "08:00 WIB";
  const d = new Date(isoStr);
  if (isNaN(d.getTime())) return String(isoStr);
  return d.toLocaleTimeString("id-ID", {
    timeZone: "Asia/Jakarta",
    hour: "2-digit",
    minute: "2-digit"
  }) + " WIB";
}

function formatTanggalJamWIB(val) {
  if (!val || val === "-") return "-";
  const d = new Date(val);
  if (isNaN(d.getTime())) return String(val);
  const tgl = d.toLocaleDateString("id-ID", {
    timeZone: "Asia/Jakarta",
    day: "2-digit",
    month: "short",
    year: "numeric"
  });
  const jam = d.toLocaleTimeString("id-ID", {
    timeZone: "Asia/Jakarta",
    hour: "2-digit",
    minute: "2-digit"
  });
  return `${tgl}, ${jam} WIB`;
}

function updateClockWIB() {
  const wib = getWIBDate();
  const str = `${String(wib.getHours()).padStart(2, "0")}:${String(wib.getMinutes()).padStart(2, "0")} WIB`;
  setElText("clock-wib", str);
}

function showToast(pesan, tipe = "info") {
  const box = document.getElementById("toast-box");
  if (!box) return;
  const el = document.createElement("div");
  const warna = tipe === "ok"
    ? "bg-surface border-[#00D67E]/60 text-[#00D67E]"
    : tipe === "err"
    ? "bg-surface border-rose-500/50 text-rose-300"
    : "bg-surface border-stroke text-slate-200";
  el.className = `pointer-events-auto border ${warna} px-4 py-2.5 rounded-2xl text-xs font-medium shadow-2xl animate-card`;
  el.textContent = pesan;
  box.appendChild(el);
  setTimeout(() => el.remove(), 4000);
}

/* ----------------- AUTO-PERSIST HIT TP/SL KE FIREBASE HISTORY ----------------- */

function sinkronkanHitKeFirebaseHistory(payload) {
  if (!currentUser || !firebase.apps.length || isLoggingOut) return;
  if (!payload || !payload.ticker) return;
  const statusUpper = String(payload.hasil || "").toUpperCase();
  if (!statusUpper.includes("TP") && !statusUpper.includes("SL")) return;

  const tgl = String(payload.tanggal_call || getWIBDateStr()).replace(/[^a-zA-Z0-9_-]/g, "-");
  const tk = String(payload.ticker).toUpperCase().replace(/[^A-Z0-9]/g, "");
  const strat = String(payload.strategi || "BPJS").toUpperCase().replace(/[^A-Z0-9]/g, "");
  const key = `${tgl}_${tk}_${strat}`;

  if (persistedHistoryKeys.has(key)) return;
  persistedHistoryKeys.add(key);

  const record = {
    ticker: tk,
    strategi: strat,
    sinyal: payload.sinyal || "CALL",
    tanggal_call: payload.tanggal_call || getWIBDateStr(),
    jam_call: payload.jam_call || formatWaktuWIB(new Date().toISOString()),
    harga_entry: Number(payload.harga_entry || 0),
    max_beli_pagi: Number(payload.max_beli_pagi || payload.harga_entry || 0),
    target_tp: Number(payload.target_tp || 0),
    cut_loss: Number(payload.cut_loss || 0),
    harga_exit: Number(payload.harga_exit || 0),
    hasil: statusUpper.includes("TP") ? "KENA TP" : "KENA SL",
    alasan: payload.alasan || "-",
    hit_at_wib: formatTanggalJamWIB(Date.now()),
    updated_at: Date.now()
  };

  try {
    firebase.database().ref(`bpjs_history/${key}`).update(record).catch(() => {});
  } catch (_) {}
}

/* ----------------- LIVE DATA MERGER & MARKET FETCHER ----------------- */

function rekamTickLokal(ticker, price, tsSec = Math.floor(Date.now() / 1000)) {
  const tk = String(ticker || "").toUpperCase();
  const px = Math.round(Number(price || 0));
  if (!tk || px <= 0) return [];

  if (!Array.isArray(liveTickBuffer[tk])) {
    liveTickBuffer[tk] = [];
  }
  const buf = liveTickBuffer[tk];
  const jamStr = new Date(tsSec * 1000).toLocaleTimeString("id-ID", {
    timeZone: "Asia/Jakarta",
    hour: "2-digit",
    minute: "2-digit"
  });

  const last = buf[buf.length - 1];
  if (!last || last.price !== px || tsSec - last.ts >= 30) {
    buf.push({
      time: jamStr,
      ts: last && tsSec <= last.ts ? last.ts + 15 : tsSec,
      price: px,
      high: px,
      low: px
    });
    if (buf.length > 90) buf.shift();
  }
  return buf;
}

function bangunDataLiveDariYahooChart(ticker, r0, fallbackClose = 0) {
  if (!r0 || !r0.meta) return null;
  const meta = r0.meta;
  const timestamps = r0.timestamp || [];
  const quote = r0.indicators?.quote?.[0] || {};
  const opens = quote.open || [];
  const closes = quote.close || [];
  const highs = quote.high || [];
  const lows = quote.low || [];

  const todayWIB = getWIBDateStr();
  const todayIntraday = [];
  const allIntraday = [];
  let firstOpenToday = 0;
  let highToday = 0;
  let lowToday = 0;

  for (let i = 0; i < timestamps.length; i++) {
    const cClose = Number(closes[i] || 0);
    if (cClose <= 0 || Number.isNaN(cClose)) continue;

    const cOpen = Number(opens[i] || cClose);
    const cHigh = Number(highs[i] || cClose);
    const cLow = Number(lows[i] || cClose);
    const dStr = getWIBDateStr(new Date(timestamps[i] * 1000));
    const jamStr = new Date(timestamps[i] * 1000).toLocaleTimeString("id-ID", {
      timeZone: "Asia/Jakarta",
      hour: "2-digit",
      minute: "2-digit"
    });

    const barObj = {
      time: jamStr,
      ts: timestamps[i],
      price: Math.round(cClose),
      high: Math.round(cHigh),
      low: Math.round(cLow)
    };
    allIntraday.push(barObj);

    if (dStr === todayWIB) {
      if (firstOpenToday <= 0 && cOpen > 0) firstOpenToday = Math.round(cOpen);
      if (cHigh > highToday) highToday = Math.round(cHigh);
      if (cLow > 0 && (lowToday === 0 || cLow < lowToday)) lowToday = Math.round(cLow);
      todayIntraday.push(barObj);
    }
  }

  const rawLive = Number(meta.regularMarketPrice || 0) ||
    (allIntraday.length > 0 ? allIntraday[allIntraday.length - 1].price : fallbackClose);
  if (rawLive <= 0) return null;

  const metaDate = meta.regularMarketTime ? getWIBDateStr(new Date(meta.regularMarketTime * 1000)) : "";
  const isTodayFeed = metaDate === todayWIB || todayIntraday.length > 0;

  const yahooPrevClose = Number(meta.chartPreviousClose || meta.previousClose || 0);
  const basePrev = (isTodayFeed && fallbackClose > 0)
    ? fallbackClose
    : (yahooPrevClose > 0 ? yahooPrevClose : (fallbackClose > 0 ? fallbackClose : rawLive));

  const persenLive = basePrev > 0
    ? Number((((rawLive - basePrev) / basePrev) * 100).toFixed(2))
    : Number(meta.regularMarketChangePercent || 0);

  const rawOpenToday = isTodayFeed
    ? (Number(meta.regularMarketOpen || 0) || firstOpenToday)
    : 0;

  const localTicks = rekamTickLokal(ticker, rawLive, Number(meta.regularMarketTime || Math.floor(Date.now() / 1000)));

  let finalSeries = [];
  if (todayIntraday.length >= 2) {
    finalSeries = todayIntraday.slice(-120);
  } else if (allIntraday.length >= 2) {
    finalSeries = allIntraday.slice(-80);
    if (isTodayFeed && finalSeries[finalSeries.length - 1].price !== Math.round(rawLive)) {
      finalSeries.push({
        time: formatWaktuWIB(new Date().toISOString()).replace(" WIB", ""),
        ts: Math.floor(Date.now() / 1000),
        price: Math.round(rawLive),
        high: Math.round(rawLive),
        low: Math.round(rawLive)
      });
    }
  } else {
    finalSeries = localTicks;
  }

  const feedTimeSec = Number(meta.regularMarketTime || (finalSeries.length ? finalSeries[finalSeries.length - 1].ts : Math.floor(Date.now() / 1000)));
  const feedClockWIB = new Date(feedTimeSec * 1000).toLocaleTimeString("id-ID", {
    timeZone: "Asia/Jakarta",
    hour: "2-digit",
    minute: "2-digit"
  }) + " WIB";

  return {
    prev_close: Math.round(basePrev),
    harga_open: isAfterMarketOpenTodayWIB() && rawOpenToday > 0 ? Math.round(rawOpenToday) : null,
    harga_live: Math.round(rawLive),
    persen_live: persenLive,
    high_today: highToday > 0 ? Math.max(highToday, Math.round(rawLive)) : Math.round(rawLive),
    low_today: lowToday > 0 ? Math.min(lowToday, Math.round(rawLive)) : Math.round(rawLive),
    intraday_series: finalSeries,
    feed_ts: feedTimeSec,
    feed_clock_wib: feedClockWIB,
    live_updated_wib: formatWaktuWIB(new Date().toISOString())
  };
}

async function fetchSingleGoogleQuote(gSymbol, fallbackClose = 0, cacheKey = "") {
  const cb = Date.now();
  const gUrl = `https://www.google.com/finance/quote/${encodeURIComponent(gSymbol)}?_cb=${cb}`;
  const htmlProxies = [
    `https://api.allorigins.win/raw?url=${encodeURIComponent(gUrl)}`,
    `https://api.codetabs.com/v1/proxy?quest=${encodeURIComponent(gUrl)}`,
    `https://corsproxy.org/?${encodeURIComponent(gUrl)}`
  ];

  const attempts = htmlProxies.map(async (proxyUrl) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 4500);
    try {
      const res = await fetch(proxyUrl, { signal: controller.signal, cache: "no-store" });
      if (!res.ok) throw new Error("HTTP " + res.status);
      const html = await res.text();
      const lastMatch = html.match(/data-last-price="([0-9.]+)"/);
      const prevMatch = html.match(/data-previous-close="([0-9.]+)"/);
      const rawLive = Number(lastMatch?.[1] || 0);
      if (rawLive <= 0) throw new Error("No price");
      const gPrev = Number(prevMatch?.[1] || 0);
      const basePrev = fallbackClose > 0 ? fallbackClose : (gPrev > 0 ? gPrev : rawLive);
      const persenLive = basePrev > 0
        ? Number((((rawLive - basePrev) / basePrev) * 100).toFixed(2))
        : 0;
      return { rawLive, basePrev, persenLive, cacheKey };
    } finally {
      clearTimeout(timer);
    }
  });

  try {
    return await Promise.any(attempts);
  } catch (_) {
    return null;
  }
}

async function fetchSingleYahooChart(yahooSymbol, fallbackClose = 0, intervalParam = "5m") {
  const cb = Date.now();
  const targetUrl1 = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(yahooSymbol)}?range=1d&interval=${intervalParam}&_cb=${cb}`;
  const targetUrl2 = `https://query2.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(yahooSymbol)}?range=1d&interval=${intervalParam}&_cb=${cb}`;

  const fallbackCandidates = [
    { url: `https://api.allorigins.win/get?url=${encodeURIComponent(targetUrl1)}`, wrapped: true },
    { url: `https://api.codetabs.com/v1/proxy?quest=${encodeURIComponent(targetUrl1)}`, wrapped: false },
    { url: `https://corsproxy.org/?${encodeURIComponent(targetUrl2)}`, wrapped: false }
  ];

  const attempts = fallbackCandidates.map(async (item) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 4500);
    try {
      const res = await fetch(item.url, { signal: controller.signal, cache: "no-store" });
      if (!res.ok) throw new Error("HTTP " + res.status);
      let json = await res.json();
      if (item.wrapped && typeof json?.contents === "string") {
        json = JSON.parse(json.contents);
      }
      const r0 = json?.chart?.result?.[0];
      const parsed = bangunDataLiveDariYahooChart(yahooSymbol, r0, fallbackClose);
      if (!parsed) throw new Error("No chart data");
      return parsed;
    } finally {
      clearTimeout(timer);
    }
  });

  try {
    return await Promise.any(attempts);
  } catch (_) {
    return null;
  }
}

async function fetchYahooLiveBrowser(ticker, fallbackClose = 0, highResolution1m = false) {
  const tk = String(ticker || "").replace(".JK", "").toUpperCase();
  if (!tk) return null;

  const intervalParam = highResolution1m ? "1m" : "5m";

  // 1. Jalur Utama Paralel: Google Finance IDX (Anti-Crumb & Anti-Block)
  const gRes = await fetchSingleGoogleQuote(`${tk}:IDX`, fallbackClose, tk);
  if (gRes && gRes.rawLive > 0) {
    const nowSec = Math.floor(Date.now() / 1000);
    const localTicks = rekamTickLokal(tk, gRes.rawLive, nowSec);
    const oldCache = clientLiveCache[tk];

    const openPx = isAfterMarketOpenTodayWIB()
      ? (Number(oldCache?.harga_open || 0) || Math.round(gRes.rawLive))
      : null;
    const highToday = Math.max(Math.round(gRes.rawLive), Number(oldCache?.high_today || 0));
    const lowCandidates = [Math.round(gRes.rawLive), Number(oldCache?.low_today || 0)].filter(v => v > 0);
    const lowToday = lowCandidates.length > 0 ? Math.min(...lowCandidates) : Math.round(gRes.rawLive);

    const feedClockWIB = new Date(nowSec * 1000).toLocaleTimeString("id-ID", {
      timeZone: "Asia/Jakarta",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit"
    }) + " WIB";

    return {
      prev_close: Math.round(gRes.basePrev),
      harga_open: openPx,
      harga_live: Math.round(gRes.rawLive),
      persen_live: gRes.persenLive,
      high_today: highToday,
      low_today: lowToday,
      intraday_series: localTicks,
      feed_ts: nowSec,
      feed_clock_wib: feedClockWIB,
      live_updated_wib: formatWaktuWIB(new Date().toISOString())
    };
  }

  // 2. Jalur Cadangan Paralel: Yahoo Finance via Multi-Proxy
  const yParsed = await fetchSingleYahooChart(`${tk}.JK`, fallbackClose, intervalParam);
  if (yParsed) return yParsed;

  return null;
}

function resolveMacroSymbols(q) {
  const name = String(q?.name || "").toUpperCase();
  const sym = String(q?.symbol || "").trim();

  if (name.includes("IHSG") || sym === "^JKSE") {
    return { gSym: "COMPOSITE:IDX", ySym: "^JKSE" };
  }
  if (name.includes("LQ45") || sym === "^JKLQ45") {
    return { gSym: "LQ45:IDX", ySym: "^JKLQ45" };
  }
  if (name.includes("IDR") || name.includes("USD") || name.includes("KURS") || sym === "IDR=X") {
    return { gSym: "USD-IDR", ySym: "IDR=X" };
  }
  if (name.includes("EMAS") || name.includes("GOLD") || name.includes("XAU") || sym === "GC=F") {
    return { gSym: "GCW00:COMEX", ySym: "GC=F" };
  }
  if (name.includes("BRENT") || sym === "BZ=F") {
    return { gSym: "BZ00:NYMEX", ySym: "BZ=F" };
  }
  if (name.includes("OIL") || name.includes("MINYAK") || name.includes("WTI") || sym === "CL=F") {
    return { gSym: "CLW00:NYMEX", ySym: "CL=F" };
  }
  if (name.includes("BTC") || name.includes("BITCOIN") || sym === "BTC-USD") {
    return { gSym: "BTC-USD", ySym: "BTC-USD" };
  }
  if (name.includes("DOW") || sym === "^DJI") {
    return { gSym: ".DJI:INDEXDJX", ySym: "^DJI" };
  }
  if (name.includes("S&P") || name.includes("SPX") || sym === "^GSPC") {
    return { gSym: ".INX:INDEXSP", ySym: "^GSPC" };
  }
  if (name.includes("NASDAQ") || sym === "^IXIC") {
    return { gSym: ".IXIC:INDEXNASDAQ", ySym: "^IXIC" };
  }
  if (name.includes("NIKKEI") || sym === "^N225") {
    return { gSym: "NI225:INDEXNIKKEI", ySym: "^N225" };
  }
  if (name.includes("HANG SENG") || name.includes("HSI") || sym === "^HSI") {
    return { gSym: "HSI:INDEXHANGSENG", ySym: "^HSI" };
  }
  return { gSym: sym || "", ySym: sym || "" };
}

async function fetchMacroQuoteLive(q) {
  const { gSym, ySym } = resolveMacroSymbols(q);
  const oldPrice = Number(q?.price || 0);
  const oldPct = Number(q?.change_pct || 0);
  const inferredPrev = (oldPrice > 0 && (1 + oldPct / 100) !== 0)
    ? oldPrice / (1 + oldPct / 100)
    : 0;

  if (gSym) {
    const gRes = await fetchSingleGoogleQuote(gSym, inferredPrev, q?.name || gSym);
    if (gRes && gRes.rawLive > 0) {
      return {
        ...q,
        price: Number(gRes.rawLive.toFixed(2)),
        change_pct: gRes.persenLive
      };
    }
  }

  if (ySym) {
    const cb = Date.now();
    const targetUrl = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(ySym)}?range=1d&interval=5m&_cb=${cb}`;
    const proxyUrls = [
      `https://api.allorigins.win/raw?url=${encodeURIComponent(targetUrl)}`,
      `https://api.codetabs.com/v1/proxy?quest=${encodeURIComponent(targetUrl)}`,
      `https://corsproxy.org/?${encodeURIComponent(targetUrl)}`
    ];

    try {
      const result = await Promise.any(
        proxyUrls.map(async (u) => {
          const controller = new AbortController();
          const timer = setTimeout(() => controller.abort(), 4500);
          try {
            const res = await fetch(u, { signal: controller.signal, cache: "no-store" });
            if (!res.ok) throw new Error("HTTP " + res.status);
            const json = await res.json();
            const meta = json?.chart?.result?.[0]?.meta;
            const live = Number(meta?.regularMarketPrice || 0);
            if (live <= 0) throw new Error("No meta price");
            const prev = Number(meta?.chartPreviousClose || meta?.previousClose || inferredPrev || live);
            const pct = prev > 0 ? Number((((live - prev) / prev) * 100).toFixed(2)) : 0;
            return {
              ...q,
              price: Number(live.toFixed(2)),
              change_pct: pct
            };
          } finally {
            clearTimeout(timer);
          }
        })
      );
      if (result) return result;
    } catch (_) {}
  }

  return null;
}

async function sinkronkanMacroQuotesClient() {
  let currentQuotes = Array.isArray(newsState.macro_quotes) ? [...newsState.macro_quotes] : [];
  if (currentQuotes.length === 0) {
    currentQuotes = [
      { name: "IHSG", symbol: "^JKSE", price: 0, change_pct: 0 },
      { name: "USD/IDR", symbol: "IDR=X", price: 0, change_pct: 0 },
      { name: "EMAS (XAU)", symbol: "GC=F", price: 0, change_pct: 0 },
      { name: "MINYAK WTI", symbol: "CL=F", price: 0, change_pct: 0 }
    ];
  }

  let macroChanged = false;
  const updatedQuotes = await Promise.all(
    currentQuotes.map(async (q) => {
      const fresh = await fetchMacroQuoteLive(q);
      if (fresh && fresh.price > 0) {
        if (fresh.price !== Number(q.price || 0) || fresh.change_pct !== Number(q.change_pct || 0)) {
          macroChanged = true;
        }
        return fresh;
      }
      return q;
    })
  );

  const validQuotes = updatedQuotes.filter(q => Number(q.price || 0) > 0);
  if (macroChanged && validQuotes.length > 0) {
    newsState.macro_quotes = validQuotes;
    perbaruiTampilanBeritaDanMakro();
  }
}

function getMergedLiveSignal(item, modeOverride = null) {
  if (!item || !item.ticker) return item;
  const tk = String(item.ticker).toUpperCase();
  const cached = clientLiveCache[tk];
  const mode = modeOverride || item.strategyType || "BPJS";

  const fbOpen = Number(item.harga_open || 0);
  const fbLive = Number(item.harga_live || 0);
  const cOpen = Number(cached?.harga_open || 0);
  const cLive = Number(cached?.harga_live || 0);

  const openPx = cOpen > 0 ? cOpen : fbOpen;
  const closePrev = Number(item.harga_close || item.prev_close || cached?.prev_close || 0);
  const livePx = cLive > 0 ? cLive : (fbLive > 0 ? fbLive : closePrev);

  const rawMaxEntry = Number(item.max_beli_pagi || item.area_beli_max || item.area_akumulasi_max || closePrev);
  const rawTp = Number(item.target_tp || item.target_tp1 || item.target_tp_50 || 0);
  const rawSl = Number(item.cut_loss || item.batas_invalidasi_sl || 0);
  const { entry: maxEntry, tp, sl } = kalibrasiLevelTpsl(rawMaxEntry, rawTp, rawSl, mode);

  let persenLive = Number(item.persen_naik || item.persen_harian || 0);
  if (typeof cached?.persen_live === "number" && (cLive > 0 || cached.persen_live !== 0)) {
    persenLive = cached.persen_live;
  } else if (livePx > 0 && closePrev > 0 && (cLive > 0 || fbLive > 0) && livePx !== closePrev) {
    persenLive = Number((((livePx - closePrev) / closePrev) * 100).toFixed(2));
  } else if (typeof item.persen_live === "number" && item.persen_live !== 0) {
    persenLive = item.persen_live;
  }

  let statusGap = item.status_gap || "MENUNGGU OPEN 09:00";
  let selisihGapPersen = Number(item.selisih_gap_persen || 0);

  if (openPx > 0 && closePrev > 0) {
    selisihGapPersen = Number((((openPx - closePrev) / closePrev) * 100).toFixed(2));
    statusGap = openPx <= maxEntry ? "LAYAK BELI" : "LEWATI GAP";
  }

  const cachedSeries = Array.isArray(cached?.intraday_series) ? cached.intraday_series : [];
  const fbSeries = Array.isArray(item.intraday_series) ? item.intraday_series : [];
  const intraSeries = cachedSeries.length >= fbSeries.length && cachedSeries.length >= 1
    ? cachedSeries
    : fbSeries;

  const highPx = Math.max(livePx, Number(cached?.high_today || 0), Number(item.high_today || 0));
  const lowCandidates = [livePx, Number(cached?.low_today || 0), Number(item.low_today || 0)].filter(v => v > 0);
  const lowPx = lowCandidates.length > 0 ? Math.min(...lowCandidates) : livePx;

  let statusLiveTpsl = item.status_live_tpsl || "MENUNGGU SESI";
  if (openPx > 0 || livePx > 0) {
    const defaultActive = isMarketOpenWIB() ? "LIVE MARKET" : "SESI AKTIF";
    statusLiveTpsl = deteksiHitTpslKronologis(intraSeries, tp, sl, highPx, lowPx, defaultActive);
  }

  const histSeries = (Array.isArray(cached?.riwayat_harga) && cached.riwayat_harga.length >= 2)
    ? cached.riwayat_harga
    : (Array.isArray(item.riwayat_harga) ? item.riwayat_harga : null);

  return {
    ...item,
    max_beli_pagi: maxEntry,
    target_tp: tp,
    cut_loss: sl,
    harga_open: openPx > 0 ? openPx : null,
    harga_live: livePx,
    high_today: highPx,
    low_today: lowPx,
    persen_live: persenLive,
    selisih_gap_persen: selisihGapPersen,
    status_gap: statusGap,
    status_live_tpsl: statusLiveTpsl,
    live_updated_wib: cached?.live_updated_wib || item.live_updated_wib || "",
    intraday_series: intraSeries,
    ...(histSeries ? { riwayat_harga: histSeries } : {})
  };
}

function getMergedLiveScalp(s) {
  if (!s || !s.ticker) return s;
  const tk = String(s.ticker).toUpperCase();
  const cached = clientLiveCache[tk];

  const basePrice = Number(s.harga_sekarang || 0);
  const cLive = Number(cached?.harga_live || 0);
  const livePx = cLive > 0 ? cLive : basePrice;

  const initPct = Number(s.persen_harian || 0);
  const inferredPrevClose = Number(s.prev_close || s.harga_close || cached?.prev_close || 0) > 0
    ? Number(s.prev_close || s.harga_close || cached?.prev_close)
    : (basePrice > 0 && (1 + initPct / 100) !== 0 ? Math.round(basePrice / (1 + initPct / 100)) : basePrice);

  let persenHarian = initPct;
  if (typeof cached?.persen_live === "number" && (cLive > 0 || cached.persen_live !== 0)) {
    persenHarian = cached.persen_live;
  } else if (cLive > 0 && inferredPrevClose > 0 && cLive !== inferredPrevClose) {
    persenHarian = Number((((cLive - inferredPrevClose) / inferredPrevClose) * 100).toFixed(2));
  }

  let lonjakan5m = Number(s.lonjakan_5m || 0);
  const cachedSeries = Array.isArray(cached?.intraday_series) ? cached.intraday_series : [];
  const fbSeries = Array.isArray(s.intraday_series) ? s.intraday_series : [];
  const intra = cachedSeries.length >= fbSeries.length && cachedSeries.length >= 2
    ? cachedSeries
    : fbSeries;

  if (intra.length >= 2) {
    const prevBar = Number(intra[intra.length - 2]?.price || intra[intra.length - 2] || 0);
    const lastBar = Number(intra[intra.length - 1]?.price || intra[intra.length - 1] || 0);
    if (prevBar > 0 && lastBar > 0) {
      lonjakan5m = Number((((lastBar - prevBar) / prevBar) * 100).toFixed(2));
    }
  }

  const rawEntry = Number(s.area_beli_max || livePx || basePrice);
  const { entry, tp: tp1, sl } = kalibrasiLevelTpsl(rawEntry, s.target_tp1, s.cut_loss, "SCALPING");
  const tick = getIdxTick(entry);
  const risk = Math.max(tick * 2, entry - sl);

  let tp2 = roundToIdxTick(Number(s.target_tp2 || 0), "ceil");
  if (tp2 <= tp1) {
    tp2 = tp1 + Math.max(tick * 2, Math.ceil((risk * 1.0) / tick) * tick);
  }

  const highPx = Math.max(livePx, Number(cached?.high_today || 0), Number(s.high_today || 0));
  const lowCandidates = [livePx, Number(cached?.low_today || 0), Number(s.low_today || 0)].filter(v => v > 0);
  const lowPx = lowCandidates.length > 0 ? Math.min(...lowCandidates) : livePx;
  const statusLiveTpsl = deteksiHitTpslKronologis(
    intra,
    tp1,
    sl,
    highPx,
    lowPx,
    isMarketOpenWIB() ? "LIVE MARKET" : "SESI AKTIF"
  );

  return {
    ...s,
    prev_close: inferredPrevClose,
    harga_sekarang: livePx,
    harga_open: Number(cached?.harga_open || s.harga_open || 0),
    high_today: highPx,
    low_today: lowPx,
    persen_harian: persenHarian,
    lonjakan_5m: lonjakan5m,
    area_beli_max: entry,
    target_tp1: tp1,
    target_tp2: tp2,
    cut_loss: sl,
    status_live_tpsl: statusLiveTpsl,
    live_updated_wib: cached?.live_updated_wib || s.live_updated_wib || "",
    intraday_series: intra
  };
}

async function sinkronkanLiveMarketClient(force = false) {
  if (!currentUser || !listenersStarted || isClientSyncRunning) return;

  const now = Date.now();
  if (!force && initialClientSyncDone && now - lastClientSyncMs < 10000) return;

  const tickerMap = new Map();
  (appState.daftar_sinyal || []).slice(0, 12).forEach(sig => {
    if (sig?.ticker) tickerMap.set(String(sig.ticker).toUpperCase(), Number(sig.harga_close || 0));
  });
  (scalpState.daftar_scalping || []).slice(0, 12).forEach(sc => {
    if (sc?.ticker && !tickerMap.has(String(sc.ticker).toUpperCase())) {
      const p = Number(sc.harga_sekarang || 0);
      const pct = Number(sc.persen_harian || 0);
      const prev = Number(sc.prev_close || sc.harga_close || 0) || (p > 0 && (1 + pct / 100) !== 0 ? Math.round(p / (1 + pct / 100)) : p);
      tickerMap.set(String(sc.ticker).toUpperCase(), prev);
    }
  });
  (investmentState.daftar_investment || []).slice(0, 12).forEach(inv => {
    if (inv?.ticker && !tickerMap.has(String(inv.ticker).toUpperCase())) {
      tickerMap.set(String(inv.ticker).toUpperCase(), Number(inv.harga_close || 0));
    }
  });

  isClientSyncRunning = true;
  lastClientSyncMs = now;
  initialClientSyncDone = true;

  try {
    // Sinkronkan IHSG, USD/IDR, Emas, & Minyak secara paralel
    const macroPromise = sinkronkanMacroQuotesClient();

    let anyChanged = false;
    const entries = Array.from(tickerMap.entries());

    // Pecah per 5 emiten agar cepat & aman dari rate-limit proxy
    for (let i = 0; i < entries.length; i += 5) {
      const batch = entries.slice(i, i + 5);
      await Promise.all(
        batch.map(async ([tk, prevClose]) => {
          const fresh = await fetchYahooLiveBrowser(tk, prevClose, false);
          if (fresh) {
            const old = clientLiveCache[tk];
            if (
              !old ||
              old.harga_live !== fresh.harga_live ||
              old.persen_live !== fresh.persen_live ||
              old.harga_open !== fresh.harga_open ||
              (fresh.intraday_series?.length || 0) !== (old.intraday_series?.length || 0)
            ) {
              anyChanged = true;
            }
            clientLiveCache[tk] = fresh;
          }
        })
      );
    }

    await macroPromise;

    if (anyChanged) {
      renderKartu(true);
      renderScalping(true);
      renderInvestment(true);
      renderHistory();
      perbaruiModalChartLive();
    }
  } finally {
    isClientSyncRunning = false;
  }
}

/* ----------------- LIVE NEWS CLIENT FETCHER ----------------- */

function klasifikasiSentimenBerita(judul, desc) {
  const txt = `${judul} ${desc}`.toLowerCase();
  const shockWords = [
    "anjlok", "ambruk", "krisis", "perang", "crash", "resesi", "suspend",
    "gagal bayar", "default", "inflasi melonjak", "suku bunga naik", "kebakaran",
    "rugi bersih", "ditahan", "merugi", "terpuruk", "jatuh tajam"
  ];
  const posWords = [
    "menguat", "rekor", "akumulasi", "dividen", "laba naik", "laba bersih tumbuh",
    "ekspansi", "bullish", "net buy", "melonjak", "akuisisi", "rights issue",
    "injeksi aset", "ihsg hijau", "surplus", "kinerja moncer", "tumbuh positif"
  ];
  if (shockWords.some(w => txt.includes(w))) return "GUNCANGAN";
  if (posWords.some(w => txt.includes(w))) return "POSITIF";
  return "NETRAL";
}

function bersihkanHtmlTeks(htmlStr) {
  if (!htmlStr) return "";
  const tmp = document.createElement("div");
  tmp.innerHTML = htmlStr;
  return (tmp.textContent || tmp.innerText || "").replace(/\s+/g, " ").trim();
}

function ekstrakGambarDariItemXml(itemEl, rawDesc) {
  const mediaContent = itemEl.getElementsByTagName("media:content")[0] || itemEl.getElementsByTagName("enclosure")[0];
  if (mediaContent) {
    const u = mediaContent.getAttribute("url");
    if (u && u.startsWith("http")) return u;
  }
  const imgMatch = String(rawDesc || "").match(/<img[^>]+src=["']([^"']+)["']/i);
  if (imgMatch && imgMatch[1]?.startsWith("http")) return imgMatch[1];
  return "";
}

async function fetchRssFeedViaProxy(feedUrl, sourceLabel) {
  const cb = Date.now();
  const urlWithCb = `${feedUrl}${feedUrl.includes("?") ? "&" : "?"}_cb=${cb}`;
  const proxyUrls = [
    `https://api.allorigins.win/raw?url=${encodeURIComponent(urlWithCb)}`,
    `https://api.codetabs.com/v1/proxy?quest=${encodeURIComponent(urlWithCb)}`
  ];

  try {
    const xmlText = await Promise.any(
      proxyUrls.map(async (pUrl) => {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 5000);
        try {
          const res = await fetch(pUrl, { signal: controller.signal, cache: "no-store" });
          if (!res.ok) throw new Error("HTTP " + res.status);
          const txt = await res.text();
          if (!txt || !txt.includes("<item")) throw new Error("Invalid RSS");
          return txt;
        } finally {
          clearTimeout(timer);
        }
      })
    );

    const parser = new DOMParser();
    const doc = parser.parseFromString(xmlText, "text/xml");
    const items = Array.from(doc.querySelectorAll("item")).slice(0, 6);

    return items.map(it => {
      const judul = bersihkanHtmlTeks(it.querySelector("title")?.textContent || "");
      const link = (it.querySelector("link")?.textContent || "").trim();
      const rawDesc = it.querySelector("description")?.textContent || "";
      const ringkasan = bersihkanHtmlTeks(rawDesc).slice(0, 220) || "Klik baca sumber untuk detail laporan pasar terkini.";
      const pubDateRaw = it.querySelector("pubDate")?.textContent || "";
      const sumberNode = it.querySelector("source")?.textContent?.trim();
      const gambar = ekstrakGambarDariItemXml(it, rawDesc);

      let waktuStr = "Terkini";
      let tsMs = Date.now();
      if (pubDateRaw) {
        const d = new Date(pubDateRaw);
        if (!isNaN(d.getTime())) {
          tsMs = d.getTime();
          waktuStr = formatTanggalJamWIB(tsMs);
        }
      }

      return {
        judul,
        ringkasan,
        link,
        sumber: sumberNode || sourceLabel,
        waktu: waktuStr,
        timestamp: tsMs,
        gambar,
        dampak: klasifikasiSentimenBerita(judul, ringkasan)
      };
    }).filter(x => x.judul && x.link);
  } catch (_) {
    return [];
  }
}

async function sinkronkanBeritaLiveClient(force = false) {
  if (!currentUser || isNewsSyncRunning) return;
  const now = Date.now();
  if (!force && clientFetchedNews.length > 0 && now - lastNewsSyncClientMs < 180000) return;

  isNewsSyncRunning = true;
  lastNewsSyncClientMs = now;

  try {
    const feeds = [
      { url: "https://www.cnbcindonesia.com/market/rss", label: "CNBC Indonesia" },
      { url: "https://investasi.kontan.co.id/rss", label: "Kontan Investasi" },
      { url: "https://news.google.com/rss/search?q=IHSG+saham+BEI+emiten&hl=id&gl=ID&ceid=ID:id", label: "Google News IDX" }
    ];

    const results = await Promise.all(feeds.map(f => fetchRssFeedViaProxy(f.url, f.label)));
    const combined = results.flat().sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0));

    if (combined.length > 0) {
      const seenTitles = new Set();
      const deduped = [];
      for (const art of combined) {
        const key = art.judul.toLowerCase().slice(0, 55);
        if (!seenTitles.has(key)) {
          seenTitles.add(key);
          deduped.push(art);
        }
      }
      clientFetchedNews = deduped.slice(0, 14);
      perbaruiTampilanBeritaDanMakro();
    }
  } finally {
    isNewsSyncRunning = false;
  }
}

/* ----------------- KONTAK ADMIN WHATSAPP ----------------- */

function hubungiAdminWA(konteks = "bantuan") {
  const email = currentUser?.email || "-";
  const nama = currentUser?.displayName || "Pengguna";
  let pesan = "";

  if (konteks === "aktivasi") {
    pesan = `Halo Admin STAR GROUP, saya ingin aktivasi akses aplikasi *call you*.\n\nNama: ${nama}\nEmail Google: ${email}\nPilihan Paket: (Minggu / Bulan / Tahun)`;
  } else if (konteks === "perpanjang") {
    pesan = `Halo Admin STAR GROUP, masa aktif akun *call you* saya telah berakhir dan saya ingin memperpanjang.\n\nNama: ${nama}\nEmail Google: ${email}\nPerpanjangan: (Minggu / Bulan / Tahun)`;
  } else {
    pesan = `Halo Admin STAR GROUP, saya pengguna *call you* (${email}) membutuhkan bantuan.`;
  }

  window.open(`https://wa.me/${ADMIN_WA_NUMBER}?text=${encodeURIComponent(pesan)}`, "_blank", "noopener");
}

/* ----------------- SPARKLINE & MODAL CHART TP/SL ----------------- */

function extractSeriesArray(rawSeries) {
  if (!Array.isArray(rawSeries) || rawSeries.length === 0) return [];
  return rawSeries
    .map(v => typeof v === "object" && v !== null ? Number(v.close ?? v.price ?? v.value ?? 0) : Number(v))
    .filter(n => !isNaN(n) && n > 0);
}

function buatChartSinyalSVG(uidKey, opts = {}) {
  const ticker = String(opts.ticker || "IDX");
  const pct = Number(opts.pct || 0);
  const tone = opts.tone || (pct < -0.5 ? "rose" : "mint");
  const heightClass = opts.compact ? "h-16" : "h-24";
  const marketOpen = isMarketOpenWIB();
  const intraVals = extractSeriesArray(opts.intradaySeries);
  const externalSeries = intraVals.length >= 2 ? intraVals : extractSeriesArray(opts.series);

  if (opts.signalPayload) {
    chartSignalRegistry[uidKey] = opts.signalPayload;
  }

  const strokeColor = tone === "rose" ? "#FB7185" : tone === "amber" ? "#FBBF24" : "#00D67E";
  const stopTop = tone === "rose" ? "rgba(251,113,133,0.34)" : tone === "amber" ? "rgba(251,191,36,0.30)" : "rgba(0,214,126,0.36)";
  const stopBot = "rgba(8,13,11,0.0)";

  const numPts = 24;
  const W = 320;
  const H = 84;
  const padTop = 10;
  const padBot = 10;

  let rawVals = [];

  if (externalSeries.length >= 2) {
    const sliced = externalSeries.slice(-numPts);
    while (sliced.length < numPts) sliced.unshift(sliced[0]);
    rawVals = sliced;
  } else {
    let seed = 0;
    const seedStr = `${ticker}_${opts.price || 100}_${pct}`;
    for (let i = 0; i < seedStr.length; i++) {
      seed = (seed * 31 + seedStr.charCodeAt(i)) % 10007;
    }
    const nextRand = () => {
      seed = (seed * 16807) % 2147483647;
      return (seed - 1) / 2147483646;
    };

    let cur = pct >= 0 ? 34 : 62;
    const trendStep = pct >= 2 ? 2.4 : pct >= 0 ? 1.6 : -1.5;

    for (let i = 0; i < numPts; i++) {
      const wave = (nextRand() - 0.44) * 18;
      cur = Math.max(12, Math.min(88, cur + trendStep + wave));
      rawVals.push(cur);
    }

    rawVals[numPts - 1] = pct >= 0
      ? Math.max(66, Math.min(86, rawVals[numPts - 2] + 6))
      : Math.max(16, Math.min(38, rawVals[numPts - 2] - 5));
  }

  const minV = Math.min(...rawVals);
  const maxV = Math.max(...rawVals);
  const span = Math.max(1, maxV - minV);

  const coords = rawVals.map((v, idx) => {
    const x = (idx / (numPts - 1)) * W;
    const norm = (v - minV) / span;
    const y = H - padBot - norm * (H - padTop - padBot);
    return { x: Number(x.toFixed(1)), y: Number(y.toFixed(1)) };
  });

  let linePath = `M ${coords[0].x} ${coords[0].y}`;
  for (let i = 0; i < coords.length - 1; i++) {
    const p0 = coords[i];
    const p1 = coords[i + 1];
    const cx = ((p0.x + p1.x) / 2).toFixed(1);
    linePath += ` C ${cx} ${p0.y}, ${cx} ${p1.y}, ${p1.x} ${p1.y}`;
  }

  const lastPt = coords[coords.length - 1];
  const areaPath = `${linePath} L ${W} ${H} L 0 ${H} Z`;
  const gradId = `cg_${uidKey.replace(/[^a-zA-Z0-9_-]/g, "_")}`;
  const midY = (H * 0.56).toFixed(1);
  const liveTag = marketOpen ? ` • LIVE` : "";

  return `
    <div onclick="bukaModalChartByKey('${escapeHtmlAttr(uidKey)}')" title="Ketuk untuk melihat garis Entry, TP & SL" class="sparkline-trigger relative w-full ${heightClass} rounded-xl bg-canvas/70 border border-stroke/70 overflow-hidden px-1 pt-1 group">
      <span class="absolute top-1.5 right-2 z-10 px-2 py-0.5 rounded-full bg-surface/90 border border-stroke text-[9px] font-mono ${marketOpen ? 'text-[#00D67E] border-[#00D67E]/40' : 'text-slate-300'} group-hover:text-[#00D67E] group-hover:border-[#00D67E]/40 transition">
        Garis TP/SL${liveTag} ⤢
      </span>
      <svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" class="w-full h-full overflow-visible">
        <defs>
          <linearGradient id="${gradId}" x1="0%" y1="0%" x2="0%" y2="100%">
            <stop offset="0%" stop-color="${stopTop}" />
            <stop offset="100%" stop-color="${stopBot}" />
          </linearGradient>
        </defs>
        <line x1="0" y1="${midY}" x2="${W}" y2="${midY}" stroke="rgba(148,163,184,0.14)" stroke-width="1" stroke-dasharray="4 4" />
        <path d="${areaPath}" fill="url(#${gradId})" />
        <path d="${linePath}" fill="none" stroke="${strokeColor}" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" />
        <circle cx="${lastPt.x}" cy="${lastPt.y}" r="3.5" fill="${strokeColor}" />
        <circle cx="${lastPt.x}" cy="${lastPt.y}" r="7" fill="${strokeColor}" fill-opacity="0.24" />
      </svg>
    </div>`;
}

function bukaModalChartByKey(uidKey) {
  const payload = chartSignalRegistry[uidKey];
  if (payload) {
    bukaModalChart(payload);
  }
}

function terapkanBadgeStatusModal(statusTpsl, defaultBadgeText) {
  const badgeEl = document.getElementById("chart-modal-badge");
  if (!badgeEl) return;

  if (statusTpsl === "HIT TP") {
    badgeEl.textContent = "HIT TP ✓";
    badgeEl.className = "px-2.5 py-0.5 rounded-lg bg-[#00D67E] text-[#05140E] text-[10px] font-mono font-extrabold";
  } else if (statusTpsl === "HIT SL") {
    badgeEl.textContent = "HIT SL ✕";
    badgeEl.className = "px-2.5 py-0.5 rounded-lg bg-rose-500 text-white text-[10px] font-mono font-extrabold";
  } else {
    badgeEl.textContent = defaultBadgeText || "BUY";
    badgeEl.className = "px-2.5 py-0.5 rounded-lg bg-[#00D67E] text-[#05140E] text-[10px] font-mono font-extrabold";
  }
}

function perbaruiModalChartLive() {
  if (!activeTvSeries || !activeModalChartMeta) return;
  const modal = document.getElementById("modal-signal-chart");
  if (!modal || modal.classList.contains("hidden")) return;

  const tk = activeModalChartMeta.ticker;
  const stratMode = activeModalChartMeta.strategyType || "BPJS";
  const cached = clientLiveCache[tk];

  const liveObj = getMergedLiveSignal(
    {
      ticker: tk,
      strategyType: stratMode,
      harga_close: activeModalChartMeta.close,
      harga_live: activeModalChartMeta.live,
      harga_open: activeModalChartMeta.open,
      persen_naik: activeModalChartMeta.pct,
      max_beli_pagi: activeModalChartMeta.entry,
      target_tp: activeModalChartMeta.tp,
      cut_loss: activeModalChartMeta.sl,
      high_today: activeModalChartMeta.highToday,
      low_today: activeModalChartMeta.lowToday,
      intraday_series: activeModalChartMeta.intradaySeries
    },
    stratMode
  );

  const liveVal = Math.max(1, Number(liveObj.harga_live || activeModalChartMeta.close || 100));
  const livePct = Number(liveObj.persen_live ?? activeModalChartMeta.pct ?? 0);
  const openPrice = Number(liveObj.harga_open || activeModalChartMeta.open || 0);

  let targetWibTime = activeModalChartMeta.lastTime;
  const intraArr = Array.isArray(liveObj.intraday_series) ? liveObj.intraday_series : [];
  if (intraArr.length > 0) {
    const lastItem = intraArr[intraArr.length - 1];
    if (typeof lastItem === "object" && lastItem !== null && Number(lastItem.ts) > 0) {
      const candidateTime = Number(lastItem.ts) + WIB_OFFSET_SEC;
      if (candidateTime > targetWibTime) {
        targetWibTime = candidateTime;
      }
    }
  } else if (Number(cached?.feed_ts) > 0) {
    const candidateTime = Number(cached.feed_ts) + WIB_OFFSET_SEC;
    if (candidateTime > targetWibTime) {
      targetWibTime = candidateTime;
    }
  }

  const safeTime = Math.max(activeModalChartMeta.lastTime, targetWibTime);
  if (activeModalChartMeta.lastRenderedVal !== liveVal || safeTime > activeModalChartMeta.lastTime) {
    activeModalChartMeta.lastRenderedVal = liveVal;
    activeModalChartMeta.lastTime = safeTime;
    try {
      activeTvSeries.update({
        time: safeTime,
        value: liveVal
      });
    } catch (_) {}
  }

  const statusAktual = deteksiHitTpslKronologis(
    intraArr,
    activeModalChartMeta.tp,
    activeModalChartMeta.sl,
    Math.max(liveVal, Number(liveObj.high_today || 0)),
    Math.min(liveVal, Number(liveObj.low_today || liveVal)),
    liveObj.status_live_tpsl
  );
  terapkanBadgeStatusModal(statusAktual, activeModalChartMeta.baseBadge);

  const subEl = document.getElementById("chart-modal-subtitle");
  if (subEl) {
    const pctText = formatPersenDinamis(livePct);
    const pctColor = livePct >= 0 ? "text-[#00D67E]" : "text-rose-400";
    const openInfo = openPrice > 0 ? ` • Open: ${formatIdr(openPrice)}` : "";
    const feedInfo = cached?.feed_clock_wib ? ` • Feed ${cached.feed_clock_wib}` : "";
    const prefixLabel = isMarketOpenWIB() ? "LIVE" : "LAST";
    subEl.innerHTML = `${prefixLabel} <strong class="text-white">${formatIdr(liveVal)}</strong> <span class="${pctColor} font-bold">(${pctText})</span>${openInfo}${feedInfo} • ${escapeHtmlAttr(activeModalChartMeta.baseSubtitle)}`;
  }
}

function bukaModalChart(sinyal) {
  const ticker = String(sinyal.ticker || "IDX").replace("IDX:", "").toUpperCase();
  const modeStrat = String(
    sinyal.strategyType || (String(sinyal.badge || "").includes("SCALP") ? "SCALPING" : "BPJS")
  ).toUpperCase();

  const cal = kalibrasiLevelTpsl(
    sinyal.entry || sinyal.close || 100,
    sinyal.tp,
    sinyal.sl,
    modeStrat
  );

  const merged = getMergedLiveSignal(
    {
      ticker,
      strategyType: modeStrat,
      harga_close: sinyal.close,
      harga_live: sinyal.live,
      harga_open: sinyal.open,
      persen_naik: sinyal.pct,
      max_beli_pagi: cal.entry,
      target_tp: cal.tp,
      cut_loss: cal.sl,
      intraday_series: sinyal.intradaySeries,
      riwayat_harga: sinyal.series
    },
    modeStrat
  );

  const entry = cal.entry;
  const tp = cal.tp;
  const sl = cal.sl;
  const closePrice = Number(merged.harga_live || sinyal.close || entry);
  const openPrice = Number(merged.harga_open || sinyal.open || 0);
  const livePct = Number(merged.persen_live ?? sinyal.pct ?? 0);
  const badgeText = sinyal.badge || "BUY";
  const baseSubtitle = sinyal.subtitle || "Garis Level Entry, Target TP, & Cut Loss SL";

  setElText("chart-modal-ticker", `IDX:${ticker}`);
  terapkanBadgeStatusModal(merged.status_live_tpsl, badgeText);

  const pctText = formatPersenDinamis(livePct);
  const pctColor = livePct >= 0 ? "text-[#00D67E]" : "text-rose-400";
  const cached = clientLiveCache[ticker];
  const feedInfo = cached?.feed_clock_wib ? ` • Feed ${cached.feed_clock_wib}` : "";
  setElHtml(
    "chart-modal-subtitle",
    `${isMarketOpenWIB() ? "LIVE" : "LAST"} <strong class="text-white">${formatIdr(closePrice)}</strong> <span class="${pctColor} font-bold">(${pctText})</span>${openPrice > 0 ? ` • Open: ${formatIdr(openPrice)}` : ""}${feedInfo} • ${escapeHtmlAttr(baseSubtitle)}`
  );

  setElText("chart-modal-tp", formatIdr(tp));
  setElText("chart-modal-entry", formatIdr(entry));
  setElText("chart-modal-sl", formatIdr(sl));
  setElText("chart-modal-reason", sinyal.reason || "Level eksekusi terukur berdasarkan analisis aliran dana & volatilitas.");

  const tvLinkEl = document.getElementById("chart-modal-tv-link");
  if (tvLinkEl) tvLinkEl.href = `https://www.tradingview.com/chart/?symbol=IDX:${ticker}`;

  const copyBtnEl = document.getElementById("chart-modal-copy-btn");
  if (copyBtnEl) {
    copyBtnEl.onclick = () => {
      const teks = `IDX:${ticker} [${badgeText}] | Max Entry: ${formatIdr(entry)} | Target TP: ${formatIdr(tp)} | Cut Loss SL: ${formatIdr(sl)}`;
      navigator.clipboard.writeText(teks);
      showToast(`Plan ${ticker} disalin!`, "ok");
    };
  }

  const modal = document.getElementById("modal-signal-chart");
  if (modal) modal.classList.remove("hidden");

  const container = document.getElementById("tv-lightweight-container");
  if (!container) return;

  container.innerHTML = "";
  if (activeTvResizeObserver) {
    try { activeTvResizeObserver.disconnect(); } catch (_) {}
    activeTvResizeObserver = null;
  }
  if (activeTvChart) {
    try { activeTvChart.remove(); } catch (_) {}
    activeTvChart = null;
    activeTvSeries = null;
  }

  if (window.LightweightCharts) {
    const chart = LightweightCharts.createChart(container, {
      width: container.clientWidth || 560,
      height: container.clientHeight || 270,
      layout: {
        background: { color: "#080D0B" },
        textColor: "#94A3B8"
      },
      grid: {
        vertLines: { color: "#16221E" },
        horzLines: { color: "#16221E" }
      },
      rightPriceScale: { borderColor: "#1F302A" },
      timeScale: { borderColor: "#1F302A", timeVisible: true, secondsVisible: false }
    });
    activeTvChart = chart;

    if (typeof ResizeObserver !== "undefined") {
      activeTvResizeObserver = new ResizeObserver((entries) => {
        if (!activeTvChart || !entries[0]) return;
        const { width, height } = entries[0].contentRect;
        if (width > 0 && height > 0) {
          try {
            activeTvChart.applyOptions({ width: Math.floor(width), height: Math.floor(height) });
          } catch (_) {}
        }
      });
      activeTvResizeObserver.observe(container);
    }

    const areaOptions = {
      lineColor: "#00D67E",
      topColor: "rgba(0, 214, 126, 0.28)",
      bottomColor: "rgba(0, 214, 126, 0.0)",
      lineWidth: 2
    };

    const areaSeries = typeof chart.addAreaSeries === "function"
      ? chart.addAreaSeries(areaOptions)
      : chart.addSeries(LightweightCharts.AreaSeries, areaOptions);
    activeTvSeries = areaSeries;

    const nowWibSec = Math.floor(Date.now() / 1000) + WIB_OFFSET_SEC;
    const intraRaw = Array.isArray(merged.intraday_series) ? merged.intraday_series : [];
    const hasObjectTimestamps = intraRaw.length >= 2 && typeof intraRaw[0] === "object" && Number(intraRaw[0]?.ts) > 0;

    let points = [];

    if (hasObjectTimestamps) {
      const sliced = intraRaw.slice(-120);
      let prevT = 0;
      for (const bar of sliced) {
        let t = Number(bar.ts) + WIB_OFFSET_SEC;
        if (t <= prevT) t = prevT + 60;
        prevT = t;
        points.push({
          time: t,
          value: Math.max(1, Math.round(Number(bar.price || bar.close || closePrice)))
        });
      }
      if (points.length > 0) {
        points[points.length - 1].value = Math.max(1, Math.round(closePrice));
      }
    } else {
      const externalSeries = intraRaw.length >= 2
        ? extractSeriesArray(intraRaw)
        : extractSeriesArray(merged.riwayat_harga || sinyal.series);

      if (externalSeries.length >= 2) {
        const sliced = externalSeries.slice(-40);
        points = sliced.map((val, i) => ({
          time: nowWibSec - (sliced.length - 1 - i) * 60,
          value: Math.max(1, Math.round(val))
        }));
        points[points.length - 1].value = Math.max(1, Math.round(closePrice));
      } else {
        let seed = 0;
        for (let i = 0; i < ticker.length; i++) seed = (seed * 31 + ticker.charCodeAt(i)) % 9973;
        const rangeStep = Math.max(1, Math.abs(entry - sl) * 0.35);
        let p = sl + (closePrice - sl) * 0.45;

        for (let i = 24; i >= 1; i--) {
          seed = (seed * 16807) % 2147483647;
          const noise = (((seed - 1) / 2147483646) - 0.46) * rangeStep;
          p = p + (closePrice - p) * 0.16 + noise;
          points.push({
            time: nowWibSec - i * 60,
            value: Math.max(1, Math.round(p))
          });
        }
        points.push({ time: nowWibSec, value: Math.max(1, Math.round(closePrice)) });
      }
    }

    areaSeries.setData(points);

    activeModalChartMeta = {
      ticker,
      strategyType: modeStrat,
      close: Number(sinyal.close || closePrice),
      live: closePrice,
      open: openPrice,
      pct: livePct,
      entry,
      tp,
      sl,
      highToday: Number(merged.high_today || closePrice),
      lowToday: Number(merged.low_today || closePrice),
      intradaySeries: intraRaw,
      baseBadge: badgeText,
      baseSubtitle,
      lastTime: points[points.length - 1]?.time || nowWibSec,
      lastRenderedVal: Math.max(1, Math.round(closePrice))
    };

    areaSeries.createPriceLine({
      price: tp,
      color: "#00D67E",
      lineWidth: 2,
      lineStyle: LightweightCharts.LineStyle.Dashed,
      axisLabelVisible: true,
      title: `TP (${formatAngkaLokal(tp)})`
    });

    areaSeries.createPriceLine({
      price: entry,
      color: "#38BDF8",
      lineWidth: 2,
      lineStyle: LightweightCharts.LineStyle.Solid,
      axisLabelVisible: true,
      title: `ENTRY (${formatAngkaLokal(entry)})`
    });

    if (openPrice > 0) {
      areaSeries.createPriceLine({
        price: openPrice,
        color: "#FBBF24",
        lineWidth: 1,
        lineStyle: LightweightCharts.LineStyle.Dotted,
        axisLabelVisible: true,
        title: `OPEN (${formatAngkaLokal(openPrice)})`
      });
    }

    areaSeries.createPriceLine({
      price: sl,
      color: "#FB7185",
      lineWidth: 2,
      lineStyle: LightweightCharts.LineStyle.Dashed,
      axisLabelVisible: true,
      title: `SL (${formatAngkaLokal(sl)})`
    });

    chart.timeScale().fitContent();
  }

  if (modalLivePollTimer) {
    clearInterval(modalLivePollTimer);
    modalLivePollTimer = null;
  }
  const pollActiveTicker = async () => {
    if (!activeModalChartMeta || document.getElementById("modal-signal-chart")?.classList.contains("hidden")) return;
    const prevClose = Number(activeModalChartMeta.close || 0);
    const fresh = await fetchYahooLiveBrowser(ticker, prevClose, true);
    if (fresh && activeModalChartMeta && activeModalChartMeta.ticker === ticker) {
      clientLiveCache[ticker] = fresh;
      activeModalChartMeta.live = fresh.harga_live;
      activeModalChartMeta.open = fresh.harga_open || activeModalChartMeta.open;
      activeModalChartMeta.pct = fresh.persen_live;
      activeModalChartMeta.highToday = fresh.high_today;
      activeModalChartMeta.lowToday = fresh.low_today;
      activeModalChartMeta.intradaySeries = fresh.intraday_series;

      if (activeTvSeries && Array.isArray(fresh.intraday_series) && fresh.intraday_series.length >= 2) {
        let prevT = 0;
        const updatedPoints = fresh.intraday_series.slice(-120).map(bar => {
          let t = Number(bar.ts || Math.floor(Date.now() / 1000)) + WIB_OFFSET_SEC;
          if (t <= prevT) t = prevT + 60;
          prevT = t;
          return {
            time: t,
            value: Math.max(1, Math.round(Number(bar.price || fresh.harga_live)))
          };
        });
        if (updatedPoints.length >= 2) {
          try {
            activeTvSeries.setData(updatedPoints);
            activeModalChartMeta.lastTime = updatedPoints[updatedPoints.length - 1].time;
            activeModalChartMeta.lastRenderedVal = updatedPoints[updatedPoints.length - 1].value;
          } catch (_) {}
        }
      }

      perbaruiModalChartLive();
      renderKartu(true);
      renderScalping(true);
      renderInvestment(true);
      renderHistory();
    }
  };
  pollActiveTicker();
  modalLivePollTimer = setInterval(pollActiveTicker, 5000);
}

function tutupModalChart() {
  if (modalLivePollTimer) {
    clearInterval(modalLivePollTimer);
    modalLivePollTimer = null;
  }
  const modal = document.getElementById("modal-signal-chart");
  if (modal) modal.classList.add("hidden");
  if (activeTvResizeObserver) {
    try { activeTvResizeObserver.disconnect(); } catch (_) {}
    activeTvResizeObserver = null;
  }
  if (activeTvChart) {
    try { activeTvChart.remove(); } catch (_) {}
    activeTvChart = null;
    activeTvSeries = null;
    activeModalChartMeta = null;
  }
}

/* ----------------- ERROR & LISTENER MANAGEMENT ----------------- */

function catatClientError(modul, pesan, detail = "") {
  if (isLoggingOut || !currentUser || !firebase.apps.length || !firebase.auth().currentUser) {
    return;
  }
  const now = new Date();
  const waktuWib = now.toLocaleTimeString("id-ID", {
    timeZone: "Asia/Jakarta",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit"
  }) + " WIB";
  clientRuntimeErrors.unshift({
    id: "client_" + Date.now() + "_" + Math.random().toString(36).slice(2, 6),
    level: "ERROR",
    modul,
    pesan,
    detail,
    waktu_wib: waktuWib,
    timestamp: Date.now(),
    source: "client"
  });
  if (clientRuntimeErrors.length > 10) clientRuntimeErrors.length = 10;
  if (isAdminUser) renderAdminMonitor();
}

function matikanRealtimeDatabaseListeners() {
  if (activeUserRef) {
    try { activeUserRef.off(); } catch (_) {}
    activeUserRef = null;
  }
  if (expiryCheckTimer) {
    clearInterval(expiryCheckTimer);
    expiryCheckTimer = null;
  }
  if (firebase.apps.length) {
    const db = firebase.database();
    [
      "bpjs_signals",
      "scalping_signals",
      "investment_signals",
      "bpjs_history",
      "bpjs_news",
      "bpjs_meta",
      "bpjs_users",
      "bpjs_errors"
    ].forEach(node => {
      try { db.ref(node).off(); } catch (_) {}
    });
  }
  listenersStarted = false;
  initialClientSyncDone = false;
}

/* ----------------- PWA INSTALLER ----------------- */

function isStandalonePWA() {
  return (
    window.matchMedia("(display-mode: standalone)").matches ||
    window.matchMedia("(display-mode: fullscreen)").matches ||
    window.matchMedia("(display-mode: minimal-ui)").matches ||
    window.navigator.standalone === true ||
    document.referrer.startsWith("android-app://")
  );
}

function sinkronkanStatusPWA() {
  const sudahTerpasang = isStandalonePWA();
  document.querySelectorAll(".pwa-install-only").forEach(el => {
    if (sudahTerpasang) {
      el.classList.add("hidden");
      el.style.display = "none";
    }
  });
}

function initPWAManager() {
  sinkronkanStatusPWA();

  const mq = window.matchMedia("(display-mode: standalone)");
  if (mq && mq.addEventListener) {
    mq.addEventListener("change", sinkronkanStatusPWA);
  }

  window.addEventListener("beforeinstallprompt", (e) => {
    e.preventDefault();
    deferredInstallPrompt = e;
    const directBox = document.getElementById("modal-direct-install-box");
    if (directBox) directBox.classList.remove("hidden");
  });

  window.addEventListener("appinstalled", () => {
    deferredInstallPrompt = null;
    tutupModalInstall();
    document.querySelectorAll(".pwa-install-only").forEach(el => {
      el.classList.add("hidden");
      el.style.display = "none";
    });
    showToast("Aplikasi call you — STAR GROUP berhasil dipasang.", "ok");
  });

  if ("serviceWorker" in navigator) {
    window.addEventListener("load", () => {
      navigator.serviceWorker.register("./sw.js").catch(() => {});
    });
    let refreshing = false;
    navigator.serviceWorker.addEventListener("controllerchange", () => {
      if (!refreshing) {
        refreshing = true;
        window.location.reload();
      }
    });
  }
}

async function jalankanNativePrompt() {
  if (!deferredInstallPrompt) {
    bukaModalInstall();
    return;
  }
  deferredInstallPrompt.prompt();
  const { outcome } = await deferredInstallPrompt.userChoice;
  deferredInstallPrompt = null;
  const directBox = document.getElementById("modal-direct-install-box");
  if (directBox) directBox.classList.add("hidden");
  if (outcome === "accepted") {
    tutupModalInstall();
  }
}

function triggerInstallPWA() {
  if (isStandalonePWA()) return;
  if (deferredInstallPrompt) {
    jalankanNativePrompt();
  } else {
    bukaModalInstall();
  }
}

function bukaModalInstall() {
  if (isStandalonePWA()) return;
  const modal = document.getElementById("modal-install-pwa");
  if (modal) modal.classList.remove("hidden");
}

function tutupModalInstall() {
  const modal = document.getElementById("modal-install-pwa");
  if (modal) modal.classList.add("hidden");
}

/* ----------------- FILTER HARGA ----------------- */

function setFilterHarga(nominal) {
  maxHargaFilter = Number(nominal) || 0;
  const inBpjs = document.getElementById("input-max-harga-bpjs");
  const inScalp = document.getElementById("input-max-harga-scalp");
  const inInv = document.getElementById("input-max-harga-inv");
  if (inBpjs) inBpjs.value = maxHargaFilter > 0 ? maxHargaFilter : "";
  if (inScalp) inScalp.value = maxHargaFilter > 0 ? maxHargaFilter : "";
  if (inInv) inInv.value = maxHargaFilter > 0 ? maxHargaFilter : "";
  perbaruiTampilanFilterHarga();
  renderKartu();
  renderScalping();
  renderInvestment();
}

function onInputMaxHarga(val) {
  const num = Number(val);
  maxHargaFilter = num > 0 ? num : 0;
  const inBpjs = document.getElementById("input-max-harga-bpjs");
  const inScalp = document.getElementById("input-max-harga-scalp");
  const inInv = document.getElementById("input-max-harga-inv");
  if (inBpjs && Number(inBpjs.value) !== maxHargaFilter) inBpjs.value = maxHargaFilter > 0 ? maxHargaFilter : "";
  if (inScalp && Number(inScalp.value) !== maxHargaFilter) inScalp.value = maxHargaFilter > 0 ? maxHargaFilter : "";
  if (inInv && Number(inInv.value) !== maxHargaFilter) inInv.value = maxHargaFilter > 0 ? maxHargaFilter : "";
  perbaruiTampilanFilterHarga();
  renderKartu();
  renderScalping();
  renderInvestment();
}

function perbaruiTampilanFilterHarga() {
  const labelText = maxHargaFilter > 0
    ? `Filter: ≤ ${formatIdr(maxHargaFilter)} (±${formatIdr(maxHargaFilter * 100)}/lot)`
    : "Filter: Semua Harga";
  setElText("label-aktif-harga-bpjs", labelText);
  setElText("label-aktif-harga-scalp", labelText);
  setElText("label-aktif-harga-inv", labelText);

  document.querySelectorAll(".price-preset-btn").forEach(btn => {
    const btnVal = Number(btn.getAttribute("data-price-btn"));
    const isActive = btnVal === maxHargaFilter;
    btn.className = isActive
      ? "price-preset-btn shrink-0 rounded-full px-4 py-1.5 text-xs font-extrabold bg-[#00D67E] text-[#05140E] border border-[#00D67E] transition"
      : "price-preset-btn shrink-0 rounded-full px-4 py-1.5 text-xs font-semibold bg-surface hover:bg-elevated text-slate-300 border border-stroke transition";
  });
}

/* ----------------- SCORING & EVALUASI ----------------- */

function getStatistikWinrateEmiten(ticker) {
  const allHist = normalizeHistoryItems();
  const finished = allHist.filter(
    h => h.ticker === ticker && (h.status_kategori === "TP" || h.status_kategori === "SL")
  );
  const tp = finished.filter(h => h.status_kategori === "TP").length;
  const sl = finished.filter(h => h.status_kategori === "SL").length;
  const total = tp + sl;
  if (total === 0) {
    return { hasHistory: false, winrate: null, tp: 0, sl: 0, total: 0 };
  }
  return {
    hasHistory: true,
    winrate: Math.round((tp / total) * 100),
    tp,
    sl,
    total
  };
}

function evaluasiKelayakanBPJS(item) {
  const wrStat = getStatistikWinrateEmiten(item.ticker);
  const isAvoid = String(item.sinyal || "").toUpperCase() === "AVOID";

  let ptsWinrate = 24;
  if (wrStat.hasHistory) {
    ptsWinrate = (wrStat.winrate / 100) * 40;
  }

  const dom = Number(item.dominasi_top3 || 0);
  const ptsBandar = dom >= 45
    ? Math.min(30, 22 + ((dom - 45) / 25) * 8)
    : Math.max(0, (dom / 45) * 18);

  const selisih = Number(item.selisih_modal_persen ?? 0);
  let ptsModal = 0;
  if (selisih <= 0) ptsModal = 20;
  else if (selisih <= 3) ptsModal = 20 - (selisih / 3) * 5;
  else ptsModal = Math.max(0, 10 - (selisih - 3) * 3);

  const valM = Number(item.nilai_transaksi_miliar || 0);
  const ptsLikuiditas = valM >= 5
    ? Math.min(10, 7 + ((valM - 5) / 20) * 3)
    : Math.max(0, (valM / 5) * 4);

  const skor = Math.round(ptsWinrate + ptsBandar + ptsModal + ptsLikuiditas);
  const lolosWinrate = !wrStat.hasHistory || wrStat.winrate >= 70;
  const layak = !isAvoid && lolosWinrate && skor >= 75;

  return { skor, layak, wrStat };
}

function evaluasiKelayakanScalp(s) {
  const wrStat = getStatistikWinrateEmiten(s.ticker);
  const lonjakan5m = Number(s.lonjakan_5m || 0);
  const persenHarian = Number(s.persen_harian || 0);

  const momentumValid = lonjakan5m > 0 && persenHarian >= -0.5;

  let ptsWinrate = 24;
  if (wrStat.hasHistory) {
    ptsWinrate = (wrStat.winrate / 100) * 40;
  }

  const relVol = Number(s.lonjakan_volume || 0);
  const statusUpper = String(s.status_scalp || "").toUpperCase();
  const statusBonus = statusUpper === "HOT BREAKOUT" ? 12 : statusUpper === "SCALP READY" ? 9 : 4;
  const volPts = relVol >= 2.0
    ? Math.min(18, 13 + ((relVol - 2.0) / 3.0) * 5)
    : Math.max(0, (relVol / 2.0) * 9);
  const ptsMomentum = momentumValid ? (statusBonus + volPts) : 0;

  const ptsVwap = s.above_vwap ? 20 : 5;

  const valM = Number(s.nilai_transaksi_miliar || 0);
  const ptsLikuiditas = valM >= 1.5
    ? Math.min(10, 7 + ((valM - 1.5) / 8.5) * 3)
    : Math.max(0, (valM / 1.5) * 4);

  const skor = Math.round(ptsWinrate + ptsMomentum + ptsVwap + ptsLikuiditas);
  const lolosWinrate = !wrStat.hasHistory || wrStat.winrate >= 70;
  const layak = momentumValid && lolosWinrate && skor >= 75;

  return { skor, layak, wrStat };
}

/* ----------------- FIREBASE AUTH & SUBSCRIPTION GATE ----------------- */

function tampilkanGatePending(email) {
  document.getElementById("main-app")?.classList.add("hidden");
  document.getElementById("auth-gate")?.classList.remove("hidden");
  document.getElementById("auth-state-login")?.classList.add("hidden");
  document.getElementById("auth-state-expired")?.classList.add("hidden");
  document.getElementById("auth-state-pending")?.classList.remove("hidden");
  setElText("pending-user-email", email);
}

function tampilkanGateExpired(email, expiresAt) {
  document.getElementById("main-app")?.classList.add("hidden");
  document.getElementById("auth-gate")?.classList.remove("hidden");
  document.getElementById("auth-state-login")?.classList.add("hidden");
  document.getElementById("auth-state-pending")?.classList.add("hidden");
  document.getElementById("auth-state-expired")?.classList.remove("hidden");
  setElText("expired-user-email", email);
  setElText("expired-date-label", formatTanggalJamWIB(expiresAt));
}

function evaluasiAksesMember(user, uData) {
  const status = String(uData?.status || "pending");
  const expiresAt = Number(uData?.expires_at || 0);
  const now = Date.now();

  if (status === "approved" && (expiresAt === 0 || expiresAt > now)) {
    bukaTerminalUtama(user, uData);
    return;
  }

  matikanRealtimeDatabaseListeners();

  const userRef = firebase.database().ref(`bpjs_users/${user.uid}`);
  activeUserRef = userRef;
  userRef.on("value", (snap) => {
    if (isLoggingOut || !currentUser) return;
    const latest = snap.val() || {};
    const st = String(latest.status || "pending");
    const exp = Number(latest.expires_at || 0);
    if (st === "approved" && (exp === 0 || exp > Date.now())) {
      evaluasiAksesMember(user, latest);
    } else if (st === "approved" && exp > 0 && exp <= Date.now()) {
      tampilkanGateExpired(user.email, exp);
    } else {
      tampilkanGatePending(user.email);
    }
  });

  if (status === "approved" && expiresAt > 0 && expiresAt <= now) {
    tampilkanGateExpired(user.email, expiresAt);
  } else {
    tampilkanGatePending(user.email);
  }
}

function initFirebaseApp() {
  if (!firebase.apps.length) {
    firebase.initializeApp({
      apiKey: FIREBASE_WEB_API_KEY,
      authDomain: "signalsaham-9826a.firebaseapp.com",
      databaseURL: "https://signalsaham-9826a-default-rtdb.asia-southeast1.firebasedatabase.app",
      projectId: "signalsaham-9826a"
    });
  }

  firebase.auth().getRedirectResult().catch((err) => {
    if (err && err.code) {
      showToast("Login gagal (" + err.code + "). Pastikan domain terdaftar.", "err");
    }
  });

  firebase.auth().onAuthStateChanged(async (user) => {
    document.getElementById("boot-loader")?.classList.add("hidden");
    sinkronkanStatusPWA();

    if (!user) {
      matikanRealtimeDatabaseListeners();
      currentUser = null;
      isAdminUser = false;
      lastLoggedUid = null;
      clientRuntimeErrors = [];
      serverErrorsRaw = null;
      isLoggingOut = false;

      tutupModalSettings();
      tutupModalChart();
      gantiMenu("sinyal");
      document.getElementById("main-app")?.classList.add("hidden");
      document.getElementById("btn-admin-settings")?.classList.add("hidden");
      document.getElementById("nav-admin")?.classList.add("hidden");
      document.getElementById("view-admin")?.classList.add("hidden");
      document.getElementById("admin-sidebar-card")?.classList.add("hidden");
      document.getElementById("admin-only-modal-panel")?.classList.add("hidden");
      document.getElementById("auth-gate")?.classList.remove("hidden");
      document.getElementById("auth-state-login")?.classList.remove("hidden");
      document.getElementById("auth-state-pending")?.classList.add("hidden");
      document.getElementById("auth-state-expired")?.classList.add("hidden");
      return;
    }

    if (lastLoggedUid && lastLoggedUid !== user.uid) {
      matikanRealtimeDatabaseListeners();
      clientRuntimeErrors = [];
      serverErrorsRaw = null;
    }
    lastLoggedUid = user.uid;
    isLoggingOut = false;
    currentUser = user;

    const emailLower = (user.email || "").toLowerCase();
    isAdminUser = emailLower === ADMIN_EMAIL.toLowerCase();
    const userRef = firebase.database().ref(`bpjs_users/${user.uid}`);

    if (isAdminUser) {
      try {
        await userRef.update({
          email: user.email,
          name: user.displayName || "Admin STAR GROUP",
          status: "approved",
          role: "admin",
          last_login: Date.now()
        });
      } catch (_) {}
      bukaTerminalUtama(user, { role: "admin", status: "approved" });
      return;
    }

    try {
      const snap = await userRef.once("value");
      if (!snap.exists()) {
        const initialData = {
          email: user.email,
          name: user.displayName || "Pengguna",
          status: "pending",
          role: "member",
          expires_at: 0,
          package_label: "Menunggu Aktivasi",
          requested_at: Date.now(),
          last_login: Date.now()
        };
        await userRef.set(initialData);
        evaluasiAksesMember(user, initialData);
        return;
      } else {
        await userRef.update({ last_login: Date.now() });
        evaluasiAksesMember(user, snap.val() || {});
      }
    } catch (dbErr) {
      console.warn("Info sinkronisasi user:", dbErr.message);
      evaluasiAksesMember(user, { status: "pending" });
    }
  });
}

async function loginDenganGoogle() {
  const provider = new firebase.auth.GoogleAuthProvider();
  provider.setCustomParameters({ prompt: "select_account" });
  try {
    await firebase.auth().signInWithPopup(provider);
  } catch (err) {
    if (err.code === "auth/popup-blocked" || err.code === "auth/operation-not-supported-in-this-environment") {
      await firebase.auth().signInWithRedirect(provider);
    } else if (err.code === "auth/unauthorized-domain") {
      showToast("Domain belum terdaftar di Firebase Authorized Domains.", "err");
    } else {
      showToast("Login Google dibatalkan (" + (err.code || "error") + ").", "err");
    }
  }
}

async function logoutGoogle() {
  isLoggingOut = true;
  matikanRealtimeDatabaseListeners();
  clientRuntimeErrors = [];
  serverErrorsRaw = null;
  if (firebase.apps.length) {
    try {
      await firebase.auth().signOut();
    } catch (_) {}
  }
}

function bukaTerminalUtama(user, uData = {}) {
  document.getElementById("boot-loader")?.classList.add("hidden");
  document.getElementById("auth-gate")?.classList.add("hidden");
  const mainApp = document.getElementById("main-app");
  if (mainApp) {
    mainApp.classList.remove("hidden");
    mainApp.classList.add("flex");
  }
  setElText("logged-user-label", user.email);
  sinkronkanStatusPWA();

  const expiryBadge = document.getElementById("user-expiry-badge");
  const expiresAt = Number(uData.expires_at || 0);
  if (expiryBadge) {
    if (!isAdminUser && expiresAt > Date.now()) {
      const tglExp = new Date(expiresAt).toLocaleDateString("id-ID", {
        timeZone: "Asia/Jakarta",
        day: "2-digit",
        month: "short",
        year: "numeric"
      });
      expiryBadge.textContent = `Aktif s/d ${tglExp}`;
      expiryBadge.classList.remove("hidden");
    } else {
      expiryBadge.classList.add("hidden");
    }
  }

  const roleBadge = document.getElementById("role-badge");
  const navAdmin = document.getElementById("nav-admin");
  const btnAdminSettings = document.getElementById("btn-admin-settings");
  if (isAdminUser) {
    if (roleBadge) roleBadge.innerHTML = `<span class="h-1.5 w-1.5 rounded-full bg-[#00D67E] animate-pulse"></span> ADMIN`;
    if (btnAdminSettings) btnAdminSettings.classList.remove("hidden");
    document.getElementById("admin-only-modal-panel")?.classList.remove("hidden");
    document.getElementById("admin-sidebar-card")?.classList.remove("hidden");
    if (navAdmin) {
      navAdmin.classList.remove("hidden");
      navAdmin.classList.add("inline-flex");
    }
  } else {
    if (roleBadge) roleBadge.innerHTML = `<span class="h-1.5 w-1.5 rounded-full bg-[#00D67E] animate-pulse"></span> LIVE`;
    if (btnAdminSettings) btnAdminSettings.classList.add("hidden");
    document.getElementById("admin-only-modal-panel")?.classList.add("hidden");
    document.getElementById("admin-sidebar-card")?.classList.add("hidden");
    document.getElementById("view-admin")?.classList.add("hidden");
    if (navAdmin) {
      navAdmin.classList.add("hidden");
      navAdmin.classList.remove("inline-flex");
    }
  }

  if (!listenersStarted) {
    mulaiRealtimeDatabaseListeners(user);
  }
  sinkronkanLiveMarketClient(true);
  sinkronkanBeritaLiveClient(true);
  if (isAdminUser) renderAdminMonitor();
}

function mulaiRealtimeDatabaseListeners(user) {
  matikanRealtimeDatabaseListeners();
  listenersStarted = true;
  const db = firebase.database();

  if (!isAdminUser && user) {
    const userRef = db.ref(`bpjs_users/${user.uid}`);
    activeUserRef = userRef;
    userRef.on("value", (snap) => {
      if (isLoggingOut || !currentUser) return;
      const latest = snap.val() || {};
      const st = String(latest.status || "pending");
      const exp = Number(latest.expires_at || 0);
      if (st !== "approved" || (exp > 0 && exp <= Date.now())) {
        evaluasiAksesMember(user, latest);
      } else {
        const expiryBadge = document.getElementById("user-expiry-badge");
        if (expiryBadge && exp > Date.now()) {
          const tglExp = new Date(exp).toLocaleDateString("id-ID", {
            timeZone: "Asia/Jakarta",
            day: "2-digit",
            month: "short",
            year: "numeric"
          });
          expiryBadge.textContent = `Aktif s/d ${tglExp}`;
          expiryBadge.classList.remove("hidden");
        }
      }
    });

    expiryCheckTimer = setInterval(async () => {
      if (isLoggingOut || !currentUser || isAdminUser) return;
      try {
        const s = await userRef.once("value");
        const latest = s.val() || {};
        const exp = Number(latest.expires_at || 0);
        if (latest.status !== "approved" || (exp > 0 && exp <= Date.now())) {
          evaluasiAksesMember(user, latest);
        }
      } catch (_) {}
    }, 30000);
  }

  db.ref("bpjs_signals").on("value", (snap) => {
    if (isLoggingOut || !currentUser) return;
    const data = snap.val();
    if (data) {
      appState = data;
      perbaruiTampilanSinyal();
      renderHistory();
      sinkronkanLiveMarketClient(!initialClientSyncDone);
      if (isAdminUser) renderAdminMonitor();
    }
  }, (err) => {
    if (isLoggingOut || !currentUser || !firebase.auth().currentUser) return;
    catatClientError("BPJS", "Gagal membaca node bpjs_signals", err.message);
  });

  db.ref("scalping_signals").on("value", (snap) => {
    if (isLoggingOut || !currentUser) return;
    const data = snap.val();
    if (data) {
      scalpState = data;
    }
    renderScalping();
    renderHistory();
    sinkronkanLiveMarketClient(!initialClientSyncDone);
    if (isAdminUser) renderAdminMonitor();
  }, (err) => {
    if (isLoggingOut || !currentUser || !firebase.auth().currentUser) return;
    catatClientError("SCALPING", "Gagal membaca node scalping_signals", err.message);
  });

  db.ref("investment_signals").on("value", (snap) => {
    if (isLoggingOut || !currentUser) return;
    const data = snap.val();
    if (data) {
      investmentState = data;
    }
    renderInvestment();
    renderHistory();
    sinkronkanLiveMarketClient(!initialClientSyncDone);
    if (isAdminUser) renderAdminMonitor();
  }, (err) => {
    if (isLoggingOut || !currentUser || !firebase.auth().currentUser) return;
    catatClientError("INVESTMENT", "Gagal membaca node investment_signals", err.message);
  });

  db.ref("bpjs_history").on("value", (snap) => {
    if (isLoggingOut || !currentUser) return;
    historyRawData = snap.val();
    renderHistory();
    renderKartu(true);
    renderScalping(true);
  }, (err) => {
    if (isLoggingOut || !currentUser || !firebase.auth().currentUser) return;
    catatClientError("BPJS", "Gagal membaca node bpjs_history", err.message);
  });

  db.ref("bpjs_news").on("value", (snap) => {
    if (isLoggingOut || !currentUser) return;
    const data = snap.val();
    if (data) {
      newsState = data;
      perbaruiTampilanBeritaDanMakro();
      perbaruiTampilanSinyal();
      renderScalping(true);
      renderInvestment(true);
      sinkronkanMacroQuotesClient();
      if (isAdminUser) renderAdminMonitor();
    }
  }, (err) => {
    if (isLoggingOut || !currentUser || !firebase.auth().currentUser) return;
    catatClientError("NEWS", "Gagal membaca node bpjs_news", err.message);
  });

  if (isAdminUser) {
    db.ref("bpjs_meta").on("value", (snap) => {
      if (isLoggingOut || !currentUser || !isAdminUser) return;
      const data = snap.val();
      if (data) {
        metaState = data;
        perbaruiTampilanKuotaAdmin();
        renderAdminMonitor();
      }
    }, (err) => {
      if (isLoggingOut || !currentUser || !firebase.auth().currentUser) return;
      catatClientError("API", "Gagal membaca node bpjs_meta", err.message);
    });

    db.ref("bpjs_users").on("value", (snap) => {
      if (isLoggingOut || !currentUser || !isAdminUser) return;
      renderDaftarUserAdmin(snap.val() || {});
    });

    db.ref("bpjs_errors").limitToLast(25).on("value", (snap) => {
      if (isLoggingOut || !currentUser || !isAdminUser) return;
      serverErrorsRaw = snap.val();
      renderAdminMonitor();
    }, (err) => {
      if (isLoggingOut || !currentUser || !firebase.auth().currentUser) return;
      catatClientError("FIREBASE", "Gagal membaca node bpjs_errors", err.message);
    });
  }
}

/* ----------------- ADMIN: ATUR DURASI MINGGU / BULAN / TAHUN ----------------- */

async function terapkanDurasiUser(uid, mode = "set", prefix = "studio") {
  if (!isAdminUser) return;
  const qtyEl = document.getElementById(`${prefix}-dur-qty-${uid}`);
  const unitEl = document.getElementById(`${prefix}-dur-unit-${uid}`);
  const qty = Math.max(1, parseInt(qtyEl?.value || "1", 10));
  const unit = unitEl?.value || "month";

  const msPerUnit = unit === "week"
    ? 7 * 24 * 60 * 60 * 1000
    : unit === "year"
    ? 365 * 24 * 60 * 60 * 1000
    : 30 * 24 * 60 * 60 * 1000;

  const unitText = unit === "week" ? "Minggu" : unit === "year" ? "Tahun" : "Bulan";
  const tambahanMs = qty * msPerUnit;

  try {
    const snap = await firebase.database().ref(`bpjs_users/${uid}/expires_at`).once("value");
    const existingExp = Number(snap.val() || 0);
    const baseTime = (mode === "extend" && existingExp > Date.now()) ? existingExp : Date.now();
    const newExpiresAt = baseTime + tambahanMs;

    await firebase.database().ref(`bpjs_users/${uid}`).update({
      status: "approved",
      expires_at: newExpiresAt,
      package_label: `${qty} ${unitText}`,
      updated_at: Date.now()
    });

    showToast(
      mode === "extend"
        ? `Masa aktif diperpanjang +${qty} ${unitText}.`
        : `Akses diaktifkan (${qty} ${unitText}).`,
      "ok"
    );
  } catch (err) {
    showToast("Gagal memperbarui durasi user (" + err.code + ").", "err");
  }
}

async function cabutAksesUser(uid) {
  if (!isAdminUser) return;
  try {
    await firebase.database().ref(`bpjs_users/${uid}`).update({
      status: "pending",
      expires_at: 0,
      package_label: "Nonaktif",
      updated_at: Date.now()
    });
    showToast("Izin akses pengguna dicabut.", "ok");
  } catch (err) {
    showToast("Gagal mencabut akses (" + err.code + ").", "err");
  }
}

function renderDaftarUserAdmin(usersObj) {
  if (!isAdminUser) return;
  const modalContainer = document.getElementById("admin-users-list");
  const studioContainer = document.getElementById("admin-studio-users-list");
  const entries = Object.entries(usersObj).filter(([, u]) => (u.email || "").toLowerCase() !== ADMIN_EMAIL.toLowerCase());
  const now = Date.now();
  const hasPending = entries.some(([, u]) => {
    const exp = Number(u.expires_at || 0);
    return u.status !== "approved" || (exp > 0 && exp <= now);
  });

  document.getElementById("pending-dot")?.classList.toggle("hidden", !hasPending);

  if (entries.length === 0) {
    const emptyHtml = `<div class="bg-surface border border-stroke rounded-2xl p-4 text-xs text-slate-400 text-center">Belum ada akun Google lain yang meminta akses.</div>`;
    if (modalContainer) modalContainer.innerHTML = emptyHtml;
    if (studioContainer) studioContainer.innerHTML = emptyHtml;
    return;
  }

  const buatKartuUserHtml = (uid, u, prefix) => {
    const isApproved = u.status === "approved";
    const exp = Number(u.expires_at || 0);
    const isExpired = isApproved && exp > 0 && exp <= now;
    const isActive = isApproved && !isExpired;

    const statusBadge = isActive
      ? `<span class="px-2 py-0.5 rounded-full bg-[#0D2B20] border border-[#1B4B39] text-[10px] font-mono font-bold text-[#00D67E]">AKTIF${u.package_label ? ` • ${escapeHtmlAttr(u.package_label)}` : ""}</span>`
      : isExpired
      ? `<span class="px-2 py-0.5 rounded-full bg-rose-500/15 border border-rose-500/40 text-[10px] font-mono font-bold text-rose-400">EXPIRED</span>`
      : `<span class="px-2 py-0.5 rounded-full bg-amber-500/15 border border-amber-500/40 text-[10px] font-mono font-bold text-amber-300">PENDING</span>`;

    const expInfo = exp > 0
      ? `Berakhir: <strong class="${isExpired ? 'text-rose-400' : 'text-slate-200'}">${formatTanggalJamWIB(exp)}</strong>`
      : `Belum diatur batas waktu`;

    return `
      <div class="bg-surface border border-stroke rounded-2xl p-3.5 sm:p-4 space-y-3 animate-card">
        <div class="flex items-start justify-between gap-2.5 flex-wrap">
          <div class="min-w-0">
            <div class="flex items-center gap-2 flex-wrap">
              <p class="text-xs sm:text-sm font-bold text-white truncate">${escapeHtmlAttr(u.name || "Pengguna")}</p>
              ${statusBadge}
            </div>
            <p class="text-[11px] font-mono text-slate-400 truncate mt-0.5">${escapeHtmlAttr(u.email)}</p>
            <p class="text-[10px] font-mono text-slate-400 mt-0.5">${expInfo}</p>
          </div>
          ${isActive
            ? `<button type="button" onclick="cabutAksesUser('${uid}')" class="bg-rose-500/15 hover:bg-rose-500/25 border border-rose-500/40 text-rose-400 text-[10px] font-bold px-3 py-1.5 rounded-full transition shrink-0">Cabut Akses</button>`
            : ""
          }
        </div>

        <div class="flex flex-wrap items-center gap-2 pt-2 border-t border-stroke">
          <input id="${prefix}-dur-qty-${uid}" type="number" min="1" max="60" value="1"
            class="w-16 bg-canvas border border-stroke focus:border-[#00D67E] rounded-xl px-2.5 py-1.5 text-xs font-mono font-bold text-white outline-none text-center" />
          <select id="${prefix}-dur-unit-${uid}" class="bg-canvas border border-stroke rounded-xl px-2.5 py-1.5 text-xs font-semibold text-slate-200 outline-none">
            <option value="week">Minggu</option>
            <option value="month" selected>Bulan</option>
            <option value="year">Tahun</option>
          </select>
          <button type="button" onclick="terapkanDurasiUser('${uid}', 'set', '${prefix}')" class="bg-[#00D67E] hover:bg-[#00E889] text-[#05140E] text-[11px] font-extrabold px-3.5 py-1.5 rounded-xl transition active:scale-95">
            ${isActive ? "Reset Durasi" : "Aktifkan"}
          </button>
          ${isActive
            ? `<button type="button" onclick="terapkanDurasiUser('${uid}', 'extend', '${prefix}')" class="bg-elevated hover:bg-stroke border border-stroke text-[#00D67E] text-[11px] font-bold px-3 py-1.5 rounded-xl transition">
                + Perpanjang
              </button>`
            : ""
          }
        </div>
      </div>`;
  };

  if (modalContainer) {
    modalContainer.innerHTML = entries.map(([uid, u]) => buatKartuUserHtml(uid, u, "modal")).join("");
  }
  if (studioContainer) {
    studioContainer.innerHTML = entries.map(([uid, u]) => buatKartuUserHtml(uid, u, "studio")).join("");
  }
}

/* ----------------- ADMIN STUDIO TELEMETRY ----------------- */

function perbaruiTampilanKuotaAdmin() {
  if (!isAdminUser) return;
  const used = metaState.ia_used_today || 0;
  const limit = metaState.ia_limit_daily || 5;
  const sisa = Math.max(0, limit - used);
  const groqCalls = metaState.groq_calls_today || 0;

  setElText("meta-ia-quota", `Tersisa ${sisa} / ${limit} req`);
  setElText("meta-groq-calls", `${groqCalls} panggilan hari ini`);
  setElText("sidebar-ia-quota", `${sisa} / ${limit}`);
  setElText("sidebar-groq-calls", `${groqCalls} hari ini`);

  if (metaState.last_news_sync && metaState.last_news_sync !== "-") {
    const jamNews = new Date(metaState.last_news_sync).toLocaleTimeString("id-ID", {
      timeZone: "Asia/Jakarta",
      hour: "2-digit",
      minute: "2-digit"
    });
    setElText("meta-sync-info", `Update berita terakhir: ${jamNews} WIB`);
  }
}

function normalizeAdminErrors() {
  const list = [...clientRuntimeErrors];
  if (serverErrorsRaw) {
    if (Array.isArray(serverErrorsRaw)) {
      serverErrorsRaw.forEach((item, idx) => {
        if (item && typeof item === "object") {
          list.push({
            id: item.id || `srv_${idx}`,
            level: String(item.level || "ERROR").toUpperCase(),
            modul: String(item.modul || "SYSTEM").toUpperCase(),
            pesan: item.pesan || item.message || "Terjadi kesalahan pada proses server.",
            detail: item.detail || "",
            waktu_wib: item.waktu_wib || formatTanggalJamWIB(item.updated_at || item.timestamp),
            timestamp: Number(item.timestamp || 0),
            source: "server"
          });
        }
      });
    } else if (typeof serverErrorsRaw === "object") {
      Object.entries(serverErrorsRaw).forEach(([key, item]) => {
        if (item && typeof item === "object") {
          list.push({
            id: key,
            level: String(item.level || "ERROR").toUpperCase(),
            modul: String(item.modul || "SYSTEM").toUpperCase(),
            pesan: item.pesan || item.message || "Terjadi kesalahan pada proses server.",
            detail: item.detail || "",
            waktu_wib: item.waktu_wib || formatTanggalJamWIB(item.updated_at || item.timestamp),
            timestamp: Number(item.timestamp || 0),
            source: "server"
          });
        }
      });
    }
  }
  return list.sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0));
}

async function bersihkanLogErrorAdmin() {
  if (!isAdminUser) return;
  clientRuntimeErrors = [];
  try {
    await firebase.database().ref("bpjs_errors").remove();
    serverErrorsRaw = null;
    renderAdminMonitor();
    showToast("Seluruh log error sistem berhasil dibersihkan.", "ok");
  } catch (err) {
    showToast("Gagal menghapus log di Firebase (" + err.code + ").", "err");
  }
}

function renderAdminMonitor() {
  if (!isAdminUser) return;

  const allErrors = normalizeAdminErrors();
  const hardErrorCount = allErrors.filter(e => e.level === "ERROR").length;
  const warnCount = allErrors.filter(e => e.level === "WARNING").length;

  const badgeTab = document.getElementById("badge-admin-err");
  if (badgeTab) {
    if (hardErrorCount > 0) {
      badgeTab.textContent = `${hardErrorCount} ERR`;
      badgeTab.className = "px-1.5 py-0.2 rounded-full bg-rose-500/20 text-[10px] font-mono font-bold text-rose-400 border border-rose-500/40";
    } else if (warnCount > 0) {
      badgeTab.textContent = `${warnCount} WARN`;
      badgeTab.className = "px-1.5 py-0.2 rounded-full bg-amber-500/20 text-[10px] font-mono font-bold text-amber-300 border border-amber-500/40";
    } else {
      badgeTab.textContent = "OK";
      badgeTab.className = "px-1.5 py-0.2 rounded-full bg-elevated text-[10px] font-mono font-bold text-[#00D67E] border border-stroke";
    }
  }

  const bpjsSignals = Array.isArray(appState.daftar_sinyal) ? appState.daftar_sinyal : [];
  const bpjsFunnel = Array.isArray(appState.funnel_tahap1) ? appState.funnel_tahap1 : [];
  const bpjsValidCount = bpjsSignals.filter(s => s.sinyal === "VALID BPJS").length;
  const bpjsSyncStr = formatTanggalJamWIB(metaState.last_signal_sync || appState.updated_at);
  const bpjsStatus = appState.shock_halt ? "HALT GUARD" : bpjsSignals.length > 0 ? "AKTIF" : "STANDBY";

  const updateLbl = document.getElementById("admin-last-update-label");
  if (updateLbl) {
    updateLbl.textContent = `Status update: ${bpjsSyncStr !== "-" ? bpjsSyncStr : (scalpState.updated_wib || "-")}`;
  }

  const scalpList = Array.isArray(scalpState.daftar_scalping) ? scalpState.daftar_scalping : [];
  const isScalpLive = scalpState.session_code === "SESI_1" || scalpState.session_code === "SESI_2";
  const scalpStatus = isScalpLive ? "BERJALAN" : "STANDBY";

  const newsList = Array.isArray(newsState.berita_valid) ? newsState.berita_valid : [];
  const newsWithImg = newsList.filter(b => String(b.gambar || b.image || "").startsWith("http")).length;
  const newsSyncStr = formatTanggalJamWIB(metaState.last_news_sync || newsState.updated_at);

  const iaUsed = metaState.ia_used_today || 0;
  const iaLimit = metaState.ia_limit_daily || 5;
  const iaSisa = Math.max(0, iaLimit - iaUsed);
  const iaPct = Math.round((iaSisa / Math.max(1, iaLimit)) * 100);
  const groqCalls = metaState.groq_calls_today || 0;

  const invList = Array.isArray(investmentState.daftar_investment) ? investmentState.daftar_investment : [];
  const isBroadcastOn = !(appState.shock_halt || newsState.shock_halt);

  const healthEl = document.getElementById("admin-health-cards");
  if (healthEl) {
    healthEl.innerHTML = `
      <div class="bg-surface border border-stroke rounded-2xl p-4 space-y-2.5">
        <span class="text-xs sm:text-sm font-bold text-white block">Mesin BPJS</span>
        <div class="flex items-center justify-between gap-2">
          <span class="px-3 py-1 rounded-full text-[10px] font-mono font-bold border ${appState.shock_halt ? 'border-rose-500/50 text-rose-400 bg-rose-500/10' : 'border-[#00D67E]/60 text-[#00D67E] bg-[#0D2B20]'}">${bpjsStatus}</span>
          <span class="h-2.5 w-2.5 rounded-full ${appState.shock_halt ? 'bg-rose-400' : 'bg-[#00D67E]'}"></span>
        </div>
        <p class="text-[11px] font-mono text-slate-400 pt-1">Valid: <strong class="text-white">${bpjsValidCount}/${bpjsSignals.length}</strong> • EOD ${appState.tanggal_bursa || "-"}</p>
      </div>

      <div class="bg-surface border border-stroke rounded-2xl p-4 space-y-2.5">
        <span class="text-xs sm:text-sm font-bold text-white block">Radar Scalping</span>
        <div>
          <span class="px-3 py-1 rounded-full text-[10px] font-mono font-bold border ${isScalpLive ? 'border-[#00D67E]/60 text-[#00D67E] bg-[#0D2B20]' : 'border-amber-400/50 text-amber-300 bg-amber-500/10'}">${scalpStatus}</span>
        </div>
        <div class="text-[11px] font-mono text-slate-400 space-y-0.5 pt-0.5">
          <p>Kandidat Lolos: <strong class="text-white">${scalpList.length}</strong></p>
          <p>Heartbeat: <strong class="text-slate-200">${scalpState.updated_wib || "-"}</strong></p>
        </div>
      </div>

      <div class="bg-surface border border-stroke rounded-2xl p-4 space-y-2">
        <span class="text-xs sm:text-sm font-bold text-white block">Kuota API</span>
        <div class="w-full h-2 rounded-full bg-canvas border border-stroke overflow-hidden">
          <div class="h-full bg-[#00D67E] rounded-full transition-all" style="width: ${iaPct}%"></div>
        </div>
        <div class="pt-0.5">
          <span class="text-xl font-mono font-extrabold text-[#00D67E] block leading-none">${iaPct}%</span>
          <span class="text-[10px] font-mono font-bold text-[#00D67E] uppercase tracking-wider mt-1 block">
            ${iaSisa > 0 ? `AMAN (${iaSisa}/${iaLimit} REQ • GROQ ${groqCalls}X)` : "QUOTA HABIS"}
          </span>
        </div>
      </div>`;
  }

  const siaranEl = document.getElementById("admin-siaran-card");
  if (siaranEl) {
    siaranEl.innerHTML = `
      <div class="bg-surface border border-stroke rounded-2xl p-4 flex items-center justify-between gap-3">
        <div>
          <span class="text-sm font-bold text-white block">Siaran Sinyal</span>
          <span class="text-xs font-mono font-bold ${isBroadcastOn ? 'text-[#00D67E]' : 'text-rose-400'} mt-0.5 block">
            ${isBroadcastOn ? 'AKTIF (ON)' : 'DITAHAN MACRO GUARD (OFF)'}
          </span>
        </div>
        <div class="w-14 h-8 rounded-full p-1 flex items-center transition ${isBroadcastOn ? 'bg-[#00D67E] justify-end mint-glow' : 'bg-canvas border border-stroke justify-start'}">
          <span class="w-6 h-6 rounded-full ${isBroadcastOn ? 'bg-[#05140E]' : 'bg-slate-500'} shadow"></span>
        </div>
      </div>`;
  }

  const bpjsPanel = document.getElementById("admin-bpjs-transparency");
  if (bpjsPanel) {
    const terpilihTickers = bpjsFunnel.filter(x => x.dipilih_ai).map(x => x.ticker);
    const brokerChecks = metaState.bpjs_telemetry?.broker_checks || bpjsSignals.map(s => ({
      ticker: s.ticker,
      status: (s.top_buyers && s.top_buyers.length > 0) ? "OK" : "KOSONG",
      dom3: s.dominasi_top3 || 0,
      sinyal: s.sinyal || "-"
    }));

    bpjsPanel.innerHTML = `
      <div class="flex items-center justify-between gap-2 border-b border-stroke pb-3">
        <div>
          <h3 class="text-sm font-bold text-white">Alur Kerja Mesin BPJS</h3>
          <p class="text-[11px] text-slate-400">Scanner → AI → Bandarmologi Index Alpha</p>
        </div>
        <span class="text-[10px] font-mono px-2.5 py-0.5 rounded-full bg-elevated text-slate-200 border border-stroke">EOD ${appState.tanggal_bursa || "-"}</span>
      </div>

      <div class="space-y-2 text-xs font-mono">
        <div class="bg-canvas border border-stroke rounded-xl p-3 flex items-center justify-between">
          <span class="text-slate-400">Tahap 1 • Scanner</span>
          <strong class="text-white">${bpjsFunnel.length} kandidat likuid</strong>
        </div>
        <div class="bg-canvas border border-stroke rounded-xl p-3 flex items-center justify-between gap-2">
          <span class="text-slate-400 shrink-0">Tahap 2 • Pilihan AI</span>
          <strong class="text-white text-right">${terpilihTickers.length > 0 ? terpilihTickers.join(", ") : (bpjsSignals.map(x => x.ticker).join(", ") || "-")}</strong>
        </div>
        <div class="bg-canvas border border-stroke rounded-xl p-3 flex items-center justify-between">
          <span class="text-slate-400">Tahap 3 • Macro Risk Guard</span>
          <strong class="${appState.shock_halt ? 'text-rose-400' : 'text-[#00D67E]'}">${appState.shock_halt ? "AKTIF (DITAHAN)" : `AMAN (Risk ${newsState.risk_score || 3}/10)`}</strong>
        </div>
      </div>

      <div class="space-y-2">
        <span class="text-[11px] font-bold text-slate-300 block">Status Broksum per Emiten:</span>
        ${brokerChecks.length === 0
          ? `<p class="text-[11px] text-slate-500 bg-canvas border border-stroke rounded-xl p-3">Belum ada data penarikan broksum hari ini.</p>`
          : `<div class="space-y-1.5">
              ${brokerChecks.map(b => `
                <div class="bg-canvas border border-stroke rounded-xl px-3 py-2 flex items-center justify-between text-xs font-mono">
                  <div class="flex items-center gap-2">
                    <strong class="text-white">${b.ticker}</strong>
                    <span class="text-[10px] text-slate-400">Dom Top 3: ${b.dom3}%</span>
                  </div>
                  <div class="flex items-center gap-2">
                    <span class="text-[10px] text-slate-300">${b.sinyal}</span>
                    <span class="px-2 py-0.5 rounded-full text-[10px] font-bold ${b.status === 'OK' ? 'bg-[#0D2B20] text-[#00D67E]' : 'bg-rose-500/15 text-rose-400'}">${b.status}</span>
                  </div>
                </div>`).join("")}
            </div>`
        }
      </div>`;
  }

  const scalpNewsPanel = document.getElementById("admin-scalp-news-transparency");
  if (scalpNewsPanel) {
    const hotCount = scalpList.filter(s => s.status_scalp === "HOT BREAKOUT").length;
    const readyCount = scalpList.filter(s => s.status_scalp === "SCALP READY").length;
    const watchCount = scalpList.filter(s => s.status_scalp === "MOMENTUM WATCH").length;
    const aboveVwapCount = scalpList.filter(s => s.above_vwap).length;
    const telScalp = scalpState.admin_telemetry || {};
    const telNews = metaState.news_telemetry || {};

    const sumberAktif = Array.isArray(telNews.sources) && telNews.sources.length > 0
      ? telNews.sources.map(src => `${src.name} (${src.count})`).join(", ")
      : ([...new Set(newsList.map(b => b.sumber).filter(Boolean))].join(", ") || "-");

    scalpNewsPanel.innerHTML = `
      <div class="flex items-center justify-between gap-2 border-b border-stroke pb-3">
        <div>
          <h3 class="text-sm font-bold text-white">Scalping, Investment & Berita</h3>
          <p class="text-[11px] text-slate-400">Heartbeat intraday, katalis multibagger, & kurasi berita</p>
        </div>
        <span class="text-[10px] font-mono px-2.5 py-0.5 rounded-full bg-elevated text-slate-200 border border-stroke">${scalpState.tanggal || "-"}</span>
      </div>

      <div class="space-y-2 text-xs font-mono">
        <div class="bg-canvas border border-stroke rounded-xl p-3 space-y-1.5">
          <div class="flex items-center justify-between">
            <span class="text-slate-400">Sesi & Heartbeat</span>
            <strong class="text-white">${scalpState.session_label || "CLOSED"} (${scalpState.updated_wib || "-"})</strong>
          </div>
          <div class="flex items-center justify-between text-[11px]">
            <span class="text-slate-400">Komposisi Sinyal</span>
            <span class="text-slate-200">Hot: <strong class="text-[#00D67E]">${hotCount}</strong> • Ready: <strong class="text-white">${readyCount}</strong> • Watch: <strong class="text-amber-300">${watchCount}</strong></span>
          </div>
          <div class="flex items-center justify-between text-[11px]">
            <span class="text-slate-400">Di Atas VWAP</span>
            <strong class="text-[#00D67E]">${aboveVwapCount} / ${scalpList.length} emiten</strong>
          </div>
          <div class="flex items-center justify-between text-[11px]">
            <span class="text-slate-400">Kandidat +50%</span>
            <strong class="text-white">${invList.length} emiten (${invList.map(x => x.ticker).join(", ") || "-"})</strong>
          </div>
          ${telScalp.scanned_total ? `
            <div class="flex items-center justify-between text-[11px]">
              <span class="text-slate-400">Corong Scan</span>
              <strong class="text-white">${telScalp.scanned_total} dipindai → ${scalpList.length} lolos</strong>
            </div>` : ""}
        </div>

        <div class="bg-canvas border border-stroke rounded-xl p-3 space-y-1.5">
          <div class="flex items-center justify-between">
            <span class="text-slate-400">Berita Bergambar</span>
            <strong class="text-white">${newsWithImg} dari ${newsList.length} artikel</strong>
          </div>
          <div class="flex items-center justify-between text-[11px]">
            <span class="text-slate-400">Sync Berita</span>
            <strong class="text-white">${newsSyncStr}</strong>
          </div>
          <div class="text-[11px] pt-1 border-t border-stroke">
            <span class="text-slate-400 block">Sumber Aktif:</span>
            <span class="text-slate-200 font-sans text-xs">${escapeHtmlAttr(sumberAktif)}</span>
          </div>
        </div>
      </div>`;
  }

  const levelFilter = document.getElementById("filter-admin-error-level")?.value || "ALL";
  const filteredErrors = allErrors.filter(e => levelFilter === "ALL" || e.level === levelFilter);

  setElText("admin-error-total-pill", `${filteredErrors.length} catatan`);

  const errContainer = document.getElementById("admin-error-list");
  if (!errContainer) return;

  if (filteredErrors.length === 0) {
    errContainer.innerHTML = `
      <div class="bg-canvas border border-stroke rounded-2xl p-6 text-center space-y-1">
        <p class="text-xs font-bold text-[#00D67E]">✓ Tidak Ada Error Sistem Tercatat</p>
        <p class="text-[11px] text-slate-400">Seluruh modul berjalan normal.</p>
      </div>`;
    return;
  }

  errContainer.innerHTML = filteredErrors.map(err => {
    const isErr = err.level === "ERROR";
    const badgeLevel = isErr
      ? "bg-rose-500/15 text-rose-400 border-rose-500/40"
      : "bg-amber-500/15 text-amber-300 border-amber-500/40";
    return `
      <div class="bg-canvas border ${isErr ? 'border-rose-500/40' : 'border-amber-500/35'} rounded-2xl p-3.5 space-y-1.5">
        <div class="flex items-center justify-between gap-2 flex-wrap">
          <div class="flex items-center gap-2">
            <span class="px-2 py-0.5 rounded-full text-[10px] font-mono font-bold border ${badgeLevel}">${err.level}</span>
            <span class="px-2 py-0.5 rounded-full bg-elevated border border-stroke text-[10px] font-mono font-bold text-slate-200">${escapeHtmlAttr(err.modul)}</span>
          </div>
          <span class="text-[10px] font-mono text-slate-400">${escapeHtmlAttr(err.waktu_wib || "-")}</span>
        </div>
        <p class="text-xs font-bold text-white">${escapeHtmlAttr(err.pesan)}</p>
        ${err.detail ? `<p class="text-[11px] font-mono text-slate-400 bg-surface border border-stroke rounded-xl px-2.5 py-1.5 break-all">${escapeHtmlAttr(err.detail)}</p>` : ""}
      </div>`;
  }).join("");
}

/* ----------------- RENDER: INVESTMENT (+50%) ----------------- */

function renderInvestment(silentUpdate = false) {
  const container = document.getElementById("container-investment");
  const badgeEl = document.getElementById("badge-investment");
  const tglEl = document.getElementById("inv-tanggal-bursa");
  const regimeEl = document.getElementById("inv-regime-badge");
  const stratEl = document.getElementById("inv-ringkasan-strategi");
  const katalisBox = document.getElementById("box-katalis-korporasi");
  if (!container) return;

  const animClass = !silentUpdate && !renderedOnceFlags.inv ? " animate-card" : "";
  const listRaw = Array.isArray(investmentState.daftar_investment) ? investmentState.daftar_investment : [];
  if (badgeEl) badgeEl.textContent = String(listRaw.length);

  if (tglEl) {
    const jamInv = formatWaktuWIB(investmentState.updated_at);
    tglEl.textContent = investmentState.tanggal_bursa && investmentState.tanggal_bursa !== "-"
      ? `Acuan: ${investmentState.tanggal_bursa} • ${jamInv}`
      : "Acuan: -";
  }

  if (regimeEl) {
    const reg = investmentState.macro_regime || newsState.regime || "NORMAL";
    const rScore = investmentState.macro_risk_score || newsState.risk_score || 3;
    regimeEl.textContent = `${reg} • RISK ${rScore}/10`;
    regimeEl.className = (investmentState.shock_halt || newsState.shock_halt)
      ? "self-start sm:self-center px-3 py-1 rounded-full text-[10px] font-mono font-bold bg-rose-500/15 text-rose-400 border border-rose-500/40 shrink-0"
      : "self-start sm:self-center px-3 py-1 rounded-full text-[10px] font-mono font-bold bg-[#0D2B20] text-[#00D67E] border border-[#1B4B39] shrink-0";
  }

  if (stratEl) {
    stratEl.textContent = investmentState.ringkasan_strategi || "Seleksi saham berpotensi +50% hingga multibagger berbasis katalis akuisisi/backdoor, rights issue injeksi aset, dan pertumbuhan EPS.";
  }

  const pilarFilter = document.getElementById("filter-inv-pilar")?.value || "ALL";
  const statusFilter = document.getElementById("filter-inv-status")?.value || "ALL";

  const mergedList = listRaw.map(rawItem => getMergedLiveSignal(rawItem, "INVESTMENT"));

  const filtered = mergedList.filter(item => {
    const harga = Number(item.harga_live || item.harga_close || 0);
    const matchHarga = maxHargaFilter === 0 || (harga > 0 && harga <= maxHargaFilter);
    const matchPilar = pilarFilter === "ALL" || String(item.pilar_utama || "").toUpperCase() === pilarFilter;
    const matchStatus = statusFilter === "ALL" || String(item.status_kelayakan || "").toUpperCase() === statusFilter;
    return matchHarga && matchPilar && matchStatus;
  });

  setElText("count-investment-list", `${filtered.length} emiten`);

  if (investmentState.shock_halt || newsState.shock_halt) {
    container.innerHTML = `
      <div class="md:col-span-2 bg-surface border border-rose-500/40 rounded-2xl p-8 text-center space-y-2">
        <span class="inline-block px-3 py-1 rounded-full bg-rose-500/15 text-rose-400 border border-rose-500/30 text-[10px] font-mono font-bold">AKUMULASI DITAHAN — MACRO RISK GUARD</span>
        <p class="text-sm font-bold text-white">Rencana Akumulasi Jangka Menengah Ditunda Sementara</p>
        <p class="text-xs text-slate-400 max-w-lg mx-auto">${newsState.ringkasan_makro || "Terdeteksi volatilitas atau tekanan makro."}</p>
      </div>`;
  } else if (filtered.length === 0) {
    container.innerHTML = `
      <div class="md:col-span-2 bg-surface border border-stroke rounded-2xl p-10 text-center space-y-2">
        <p class="text-sm font-bold text-slate-200">
          ${maxHargaFilter > 0 ? `Tidak Ada Kandidat Investment dengan Harga ≤ ${formatIdr(maxHargaFilter)}` : "Belum Ada Kandidat Investment (+50% / Multibagger)"}
        </p>
        <p class="text-xs text-slate-400 max-w-md mx-auto leading-relaxed">
          Ubah filter pilar/harga atau tunggu pembaruan jadwal berikutnya.
        </p>
      </div>`;
  } else {
    renderedOnceFlags.inv = true;
    container.innerHTML = filtered.map((item, idx) => {
      const isHigh = String(item.status_kelayakan || "").toUpperCase().includes("HIGH");
      const isHitTp = item.status_live_tpsl === "HIT TP";
      const isHitSl = item.status_live_tpsl === "HIT SL";

      const badgeKelayakan = isHitTp
        ? "bg-[#00D67E] text-[#05140E] border-[#00D67E]"
        : isHitSl
        ? "bg-rose-500 text-white border-rose-500"
        : isHigh
        ? "bg-[#00D67E] text-[#05140E] border-[#00D67E]"
        : "bg-[#0D2B20] text-[#00D67E] border-[#1B4B39]";

      const badgeLabel = isHitTp
        ? "HIT TP ✓"
        : isHitSl
        ? "HIT SL ✕"
        : (isHigh ? "BUY +50%" : "ACCUMULATE");

      const ret1mStr = typeof item.ret_1m_pct === "number"
        ? `<span class="${item.ret_1m_pct >= 0 ? 'text-[#00D67E]' : 'text-rose-400'} font-bold">${item.ret_1m_pct >= 0 ? '+' : ''}${item.ret_1m_pct}%</span>`
        : `<span class="text-slate-400">-</span>`;
      const ret3mStr = typeof item.ret_3m_pct === "number"
        ? `<span class="${item.ret_3m_pct >= 0 ? 'text-[#00D67E]' : 'text-rose-400'} font-bold">${item.ret_3m_pct >= 0 ? '+' : ''}${item.ret_3m_pct}%</span>`
        : `<span class="text-slate-400">-</span>`;

      const series = item.riwayat_harga || null;
      const intradaySeries = item.intraday_series || item.series_intraday || null;
      const livePx = Number(item.harga_live || item.harga_close || 0);
      const closePrev = Number(item.harga_close || 0);

      let livePct = Number(item.persen_live ?? 0);
      if (livePx > 0 && closePrev > 0 && livePx !== closePrev && livePct === 0) {
        livePct = Number((((livePx - closePrev) / closePrev) * 100).toFixed(2));
      } else if (livePct === 0 && typeof item.persen_naik === "number" && item.persen_naik !== 0) {
        livePct = item.persen_naik;
      }

      const chartHtml = buatChartSinyalSVG(`inv_${item.ticker}_${idx}`, {
        ticker: item.ticker,
        price: livePx,
        pct: livePct,
        tone: isHitSl || livePct < -0.5 ? "rose" : "mint",
        series,
        intradaySeries,
        signalPayload: {
          ticker: item.ticker,
          strategyType: "INVESTMENT",
          badge: badgeLabel,
          subtitle: `${item.label_pilar || "Katalis Korporasi"} • ${item.horizon_estimasi || "2 - 6 Bulan"}`,
          close: item.harga_close,
          live: livePx,
          open: item.harga_open || 0,
          pct: livePct,
          entry: item.area_akumulasi_max || item.harga_close,
          tp: item.target_tp_50,
          sl: item.batas_invalidasi_sl,
          reason: item.katalis_korporasi || "-",
          series,
          intradaySeries
        }
      });

      return `
        <article class="signal-card bg-surface border border-stroke rounded-2xl p-4 sm:p-5 space-y-3.5${animClass} flex flex-col justify-between">
          <div class="space-y-3.5">
            <div class="flex items-start justify-between gap-2.5">
              <div class="flex items-center gap-3 min-w-0">
                <div class="h-10 w-10 shrink-0 rounded-xl bg-white text-[#080D0B] font-mono font-extrabold text-xs flex items-center justify-center shadow-sm">
                  ${escapeHtmlAttr(item.ticker)}
                </div>
                <div class="min-w-0">
                  <div class="flex items-center gap-2 flex-wrap">
                    <h3 class="text-lg font-extrabold font-mono text-white tracking-tight">${item.ticker}</h3>
                    <span class="text-xs font-mono font-bold ${livePct >= 0 ? 'text-[#00D67E]' : 'text-rose-400'}">${formatPersenDinamis(livePct)}</span>
                    <span class="px-2 py-0.5 rounded-full bg-elevated border border-stroke text-[10px] font-mono text-slate-200">${formatIdr(livePx)}</span>
                    <span class="px-2 py-0.5 rounded-full bg-elevated border border-stroke text-[10px] font-mono font-bold text-[#00D67E]">SKOR ${item.skor_multibagger || 75}/100</span>
                  </div>
                  <p class="text-[11px] text-slate-400 truncate mt-0.5">${escapeHtmlAttr(item.label_pilar || "Katalis Korporasi")} • ${escapeHtmlAttr(item.horizon_estimasi || "2 - 6 Bulan")}</p>
                </div>
              </div>
              <span class="px-3 py-1 text-[10px] font-mono font-extrabold rounded-lg border shrink-0 ${badgeKelayakan}">${badgeLabel}</span>
            </div>

            ${chartHtml}

            <div class="grid grid-cols-3 gap-2 text-xs font-mono">
              <div class="bg-canvas border border-stroke rounded-xl p-2.5">
                <span class="text-[10px] text-slate-400 block">Akumulasi</span>
                <strong class="text-white text-xs block mt-0.5">${formatIdr(item.area_akumulasi_max || item.harga_close)}</strong>
                <span class="text-[9px] text-[#00D67E] block">Live ${formatIdr(livePx)}</span>
              </div>
              <div class="bg-[#0D2B20] border border-[#184E3A] rounded-xl p-2.5">
                <span class="text-[10px] text-slate-300 block">Target +50%</span>
                <strong class="text-[#00E58B] text-xs block mt-0.5">${formatIdr(item.target_tp_50)}</strong>
                <span class="text-[9px] text-[#00D67E]/80">+25%: ${formatIdr(item.target_tp_25)}</span>
              </div>
              <div class="bg-[#2B1218] border border-[#4C1D28] rounded-xl p-2.5">
                <span class="text-[10px] text-slate-300 block">Cut Loss SL</span>
                <strong class="text-rose-400 text-xs block mt-0.5">${formatIdr(item.batas_invalidasi_sl)}</strong>
                <span class="text-[9px] text-rose-300/80">1B ${ret1mStr} • 3B ${ret3mStr}</span>
              </div>
            </div>

            <div class="bg-canvas border border-stroke px-3.5 py-3 rounded-xl space-y-1.5">
              <div>
                <span class="text-[10px] font-mono uppercase tracking-wider text-[#00D67E] font-bold block">Katalis Korporasi</span>
                <p class="text-xs text-slate-200 leading-relaxed">${item.katalis_korporasi || "-"}</p>
              </div>
              <div class="pt-1 border-t border-stroke">
                <span class="text-[10px] font-mono uppercase tracking-wider text-slate-400 font-bold block">Risiko Utama</span>
                <p class="text-[11px] text-slate-300 leading-relaxed">${item.risiko_utama || "-"}</p>
              </div>
            </div>
          </div>

          <div class="flex flex-wrap items-center justify-between gap-2 pt-3 border-t border-stroke text-xs">
            <button type="button" onclick="salinPlanInvestment('${item.ticker}')" class="bg-elevated hover:bg-stroke border border-stroke text-slate-200 font-semibold px-3.5 py-1.5 rounded-full transition">
              Salin Plan
            </button>
            <div class="flex items-center gap-2.5 font-mono text-[11px]">
              <a href="https://www.tradingview.com/chart/?symbol=IDX:${item.ticker}" target="_blank" rel="noopener" class="text-slate-300 hover:text-[#00D67E] hover:underline">TradingView ↗</a>
              <span class="text-slate-600">|</span>
              <a href="https://stockbit.com/symbol/${item.ticker}" target="_blank" rel="noopener" class="text-slate-300 hover:text-[#00D67E] hover:underline">Stockbit ↗</a>
            </div>
          </div>
        </article>`;
    }).join("");
  }

  if (katalisBox) {
    const newsCorp = Array.isArray(investmentState.katalis_berita_terdeteksi) ? investmentState.katalis_berita_terdeteksi : [];
    katalisBox.innerHTML = `
      <div class="flex items-center justify-between gap-2 border-b border-stroke pb-2.5">
        <div>
          <h3 class="text-xs sm:text-sm font-bold text-white">Berita Katalis Korporasi</h3>
          <p class="text-[11px] text-slate-400">Akuisisi, rights issue / injeksi aset, & pertumbuhan laba</p>
        </div>
        <span class="text-[10px] font-mono text-slate-400">${newsCorp.length} berita</span>
      </div>
      ${newsCorp.length === 0
        ? `<p class="text-xs text-slate-400 py-2">Belum ada berita katalis korporasi khusus pada siklus terakhir.</p>`
        : `<div class="grid grid-cols-1 md:grid-cols-2 gap-2.5">
            ${newsCorp.map(n => `
              <div class="bg-canvas border border-stroke rounded-xl p-3 flex flex-col justify-between gap-2">
                <div>
                  <p class="text-xs font-bold text-white leading-snug">${escapeHtmlAttr(n.judul || "-")}</p>
                  <p class="text-[11px] text-slate-400 mt-1 line-clamp-2">${escapeHtmlAttr(n.desc || "")}</p>
                </div>
                <div class="flex items-center justify-between text-[10px] font-mono text-slate-400 pt-1 border-t border-stroke">
                  <span>${escapeHtmlAttr(n.sumber || "Berita")} • ${escapeHtmlAttr(n.waktu || "")}</span>
                  ${n.link ? `<a href="${escapeHtmlAttr(n.link)}" target="_blank" rel="noopener" class="text-[#00D67E] hover:underline">Sumber ↗</a>` : ""}
                </div>
              </div>`).join("")}
          </div>`
      }`;
  }
}

function salinPlanInvestment(ticker) {
  const raw = (investmentState.daftar_investment || []).find(x => x.ticker === ticker);
  if (!raw) return;
  const item = getMergedLiveSignal(raw, "INVESTMENT");
  const teks = [
    `INVESTMENT (+50% / MULTIBAGGER) — call you (STAR GROUP)`,
    `Tanggal Call: ${item.tanggal_call || investmentState.tanggal_bursa || '-'} (${item.jam_call || '-'})`,
    `Emiten: ${item.ticker} [${item.status_kelayakan || 'ACCUMULATE WATCH'} • Skor ${item.skor_multibagger || 75}/100]`,
    `Pilar Katalis: ${item.label_pilar || item.pilar_utama || '-'}`,
    `Harga Live / Acuan: ${formatIdr(item.harga_live || item.harga_close)} (${formatPersenDinamis(item.persen_live)}) | EPS: ${item.eps_status || '-'}`,
    `Area Akumulasi Bertahap: ${formatIdr(item.area_akumulasi_min)} – ${formatIdr(item.area_akumulasi_max)}`,
    `Target Bertahap: +25% (${formatIdr(item.target_tp_25)}) | +50% (${formatIdr(item.target_tp_50)}) | Multibagger (${formatIdr(item.target_multibagger)})`,
    `Batas Invalidasi / SL: ${formatIdr(item.batas_invalidasi_sl)} | Horizon: ${item.horizon_estimasi || '2 - 6 Bulan'}`,
    `Katalis: ${item.katalis_korporasi || '-'}`,
    `Risiko: ${item.risiko_utama || '-'}`
  ].join("\n");
  navigator.clipboard.writeText(teks);
  showToast(`Plan Investment ${ticker} disalin.`, "ok");
}

/* ----------------- RENDER: BERITA & MAKRO ----------------- */

function buatBannerFallbackBerita(isShock, isPos, sumberText, hiddenAwal = false) {
  const accentColor = isShock ? "text-rose-400" : isPos ? "text-[#00D67E]" : "text-slate-300";
  const labelKategori = isShock ? "MARKET RISK ALERT" : isPos ? "BULLISH CATALYST" : "MARKET BRIEF";
  const iconSvg = isShock
    ? `<svg class="w-7 h-7 text-rose-400/80" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="1.8" d="M13 17h8m0 0V9m0 8l-8-8-4 4-6-6"/></svg>`
    : isPos
    ? `<svg class="w-7 h-7 text-[#00D67E]/80" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="1.8" d="M13 7h8m0 0v8m0-8l-8 8-4-4-6 6"/></svg>`
    : `<svg class="w-7 h-7 text-slate-400" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="1.8" d="M19 20H5a2 2 0 01-2-2V6a2 2 0 012-2h10a2 2 0 012 2v1m2 13a2 2 0 01-2-2V7m2 13a2 2 0 002-2V9a2 2 0 00-2-2h-2m-4-3H9M7 16h6M7 8h6v4H7V8z"/></svg>`;

  return `
    <div class="${hiddenAwal ? 'hidden ' : ''}w-full h-full bg-canvas flex flex-col items-center justify-center p-4 text-center relative">
      <div class="p-2.5 rounded-xl bg-surface border border-stroke mb-2">
        ${iconSvg}
      </div>
      <span class="text-[10px] font-mono font-bold tracking-widest uppercase ${accentColor}">${labelKategori}</span>
      <span class="text-[11px] font-medium text-slate-400 mt-0.5">${escapeHtmlAttr(sumberText)}</span>
    </div>`;
}

function perbaruiTampilanBeritaDanMakro() {
  const strip = document.getElementById("macro-strip");
  const quotes = newsState.macro_quotes || [];
  if (strip) {
    strip.innerHTML = quotes.map(q => {
      const pct = Number(q.change_pct || 0);
      const up = pct >= 0;
      return `
        <div class="shrink-0 bg-surface border border-stroke rounded-xl px-3.5 py-2 flex items-center justify-between gap-2.5">
          <span class="text-[11px] font-bold text-slate-300 uppercase">${escapeHtmlAttr(q.name)}</span>
          <div class="flex items-center gap-1.5 font-mono">
            <span class="text-xs font-bold text-white">${formatMacroPrice(q.name, q.price)}</span>
            <span class="text-[11px] font-bold ${up ? 'text-[#00D67E]' : 'text-rose-400'}">(${up ? '+' : ''}${pct.toFixed(2)}%)</span>
          </div>
        </div>`;
    }).join("");
  }

  const score = newsState.risk_score || 3;
  const badgeRisk = document.getElementById("badge-risk");
  if (badgeRisk) {
    badgeRisk.textContent = `Risk ${score}/10`;
    badgeRisk.className = score >= 8
      ? "ml-1 px-1.5 py-0.2 rounded-full bg-rose-500/20 text-[10px] font-mono text-rose-400 border border-rose-500/40"
      : "ml-1 px-1.5 py-0.2 rounded-full bg-elevated text-[10px] font-mono text-slate-300 border border-stroke";
  }

  const bellDot = document.getElementById("header-bell-dot");
  if (bellDot) {
    bellDot.className = score >= 7 || newsState.shock_halt
      ? "absolute top-1.5 right-1.5 h-2 w-2 rounded-full bg-rose-500 animate-ping"
      : "absolute top-1.5 right-1.5 h-2 w-2 rounded-full bg-[#00D67E]";
  }

  const regimeBadge = document.getElementById("news-regime-badge");
  if (regimeBadge) {
    regimeBadge.textContent = `${newsState.regime || "NORMAL"} • RISK ${score}/10`;
    regimeBadge.className = newsState.shock_halt
      ? "px-3 py-1 rounded-full text-[11px] font-mono font-bold bg-rose-500/15 text-rose-400 border border-rose-500/40"
      : "px-3 py-1 rounded-full text-[11px] font-mono font-bold bg-[#0D2B20] text-[#00D67E] border border-[#1B4B39]";
  }

  const serverBerita = Array.isArray(newsState.berita_valid) ? newsState.berita_valid : [];
  const mergedBerita = [...serverBerita];
  const existingTitles = new Set(serverBerita.map(b => String(b.judul || "").toLowerCase().slice(0, 50)));

  for (const liveArt of clientFetchedNews) {
    const key = String(liveArt.judul || "").toLowerCase().slice(0, 50);
    if (!existingTitles.has(key)) {
      existingTitles.add(key);
      mergedBerita.push(liveArt);
    }
  }

  const headlineUtama = (newsState.headline_utama && newsState.headline_utama !== "Menunggu pembaruan data makro...")
    ? newsState.headline_utama
    : (mergedBerita[0]?.judul || "Menunggu pembaruan data makro...");

  const ringkasanMakro = (newsState.ringkasan_makro && newsState.ringkasan_makro !== "-")
    ? newsState.ringkasan_makro
    : (mergedBerita[0]?.ringkasan || "-");

  setElText("news-headline-utama", headlineUtama);
  setElText("news-ringkasan-makro", ringkasanMakro);
  setElText("sidebar-macro-headline", headlineUtama);

  const sideBadge = document.getElementById("sidebar-risk-badge");
  if (sideBadge) {
    sideBadge.textContent = `RISK ${score}/10`;
    sideBadge.className = score >= 8
      ? "text-[10px] font-mono font-bold px-2.5 py-0.5 rounded-full bg-rose-500/15 text-rose-400 border border-rose-500/40"
      : "text-[10px] font-mono font-bold px-2.5 py-0.5 rounded-full bg-elevated text-[#00D67E] border border-stroke";
  }

  const banner = document.getElementById("macro-guard-banner");
  if (banner) {
    if (newsState.shock_halt || appState.shock_halt) {
      banner.classList.remove("hidden");
      banner.className = "bg-rose-950/35 border border-rose-500/50 rounded-2xl p-4 sm:p-5 space-y-1.5 animate-card";
      banner.innerHTML = `
        <div class="flex items-center justify-between gap-2">
          <span class="text-xs font-mono font-extrabold text-rose-400 uppercase tracking-wider">⚠ MACRO RISK GUARD — SINYAL DITAHAN</span>
          <span class="text-[11px] font-mono font-bold px-2.5 py-0.5 rounded-full bg-rose-500/20 text-rose-300">RISK ${score}/10</span>
        </div>
        <p class="text-sm font-bold text-white">${headlineUtama || appState.shock_headline}</p>
        <p class="text-xs text-slate-300 leading-relaxed">${ringkasanMakro || appState.shock_reason}</p>
      `;
    } else if (newsState.regime === "BULLISH_CATALYST") {
      banner.classList.remove("hidden");
      banner.className = "bg-surface border border-[#1B4B39] rounded-2xl p-4 space-y-1 animate-card";
      banner.innerHTML = `
        <span class="text-[11px] font-mono font-bold text-[#00D67E] uppercase">KATALIS MAKRO POSITIF</span>
        <p class="text-xs font-semibold text-white">${headlineUtama}</p>
      `;
    } else {
      banner.classList.add("hidden");
    }
  }

  const newsContainer = document.getElementById("container-berita");
  if (!newsContainer) return;

  if (mergedBerita.length === 0) {
    newsContainer.innerHTML = `<div class="md:col-span-2 bg-surface border border-stroke rounded-2xl p-8 text-center text-xs text-slate-400">Memuat kurasi berita pasar modal terkini...</div>`;
    return;
  }

  newsContainer.innerHTML = mergedBerita.map(b => {
    const isShock = b.dampak === "GUNCANGAN";
    const isPos = b.dampak === "POSITIF";
    const tagStyle = isShock
      ? "bg-canvas/90 text-rose-400 border-rose-500/40"
      : isPos
      ? "bg-canvas/90 text-[#00D67E] border-[#00D67E]/40"
      : "bg-canvas/90 text-slate-300 border-stroke";

    const sumberText = b.sumber || "Media Finansial";
    const imgUrl = String(b.gambar || b.image || "").trim();
    const hasImg = imgUrl.startsWith("http");

    const mediaHeaderHtml = hasImg
      ? `<img src="${escapeHtmlAttr(imgUrl)}"
              alt="${escapeHtmlAttr(b.judul)}"
              loading="lazy"
              referrerpolicy="no-referrer"
              onerror="this.style.display='none';if(this.nextElementSibling){this.nextElementSibling.classList.remove('hidden');}"
              class="w-full h-full object-cover transition-transform duration-300 group-hover:scale-105" />
         ${buatBannerFallbackBerita(isShock, isPos, sumberText, true)}`
      : buatBannerFallbackBerita(isShock, isPos, sumberText, false);

    return `
      <article class="group bg-surface border border-stroke rounded-2xl overflow-hidden flex flex-col justify-between">
        <div>
          <div class="relative h-44 w-full bg-canvas border-b border-stroke overflow-hidden">
            ${mediaHeaderHtml}
            <div class="pointer-events-none absolute inset-x-0 bottom-0 h-16 bg-gradient-to-t from-canvas/90 via-canvas/35 to-transparent"></div>
            <span class="absolute top-3 right-3 px-2.5 py-0.5 text-[10px] font-mono font-bold rounded-full border backdrop-blur-sm ${tagStyle}">
              ${b.dampak || "NETRAL"}
            </span>
            <span class="absolute bottom-2.5 left-3.5 px-2.5 py-0.5 rounded-full bg-canvas/85 border border-stroke text-[10px] font-mono font-semibold text-slate-200">
              ${escapeHtmlAttr(sumberText)}
            </span>
          </div>

          <div class="p-4 sm:p-5 space-y-2">
            <h3 class="text-sm font-bold text-white leading-snug">${escapeHtmlAttr(b.judul)}</h3>
            <p class="text-xs text-slate-300 leading-relaxed">${escapeHtmlAttr(b.ringkasan)}</p>
          </div>
        </div>

        <div class="px-4 sm:px-5 pb-4 pt-2.5 border-t border-stroke flex items-center justify-between gap-2">
          <span class="text-[10px] font-mono text-slate-400 truncate">${escapeHtmlAttr(b.waktu || "Terkini")}</span>
          <a href="${escapeHtmlAttr(b.link)}" target="_blank" rel="noopener" class="text-[11px] font-mono font-semibold text-[#00D67E] hover:underline shrink-0">Baca Sumber ↗</a>
        </div>
      </article>`;
  }).join("");
}

/* ----------------- RENDER: SINYAL 09:00 & SCALPING ----------------- */

function perbaruiTampilanSinyal() {
  const isHalted = Boolean(appState.shock_halt || newsState.shock_halt);
  const validCount = isHalted ? 0 : (appState.daftar_sinyal || []).filter(s => s.sinyal === "VALID BPJS").length;
  const avgDom = (!isHalted && (appState.daftar_sinyal || []).length > 0)
    ? (appState.daftar_sinyal.reduce((acc, s) => acc + (s.dominasi_top3 || 0), 0) / appState.daftar_sinyal.length).toFixed(1)
    : 0;

  const statValid = document.getElementById("stat-valid");
  if (statValid) {
    if (isHalted) {
      statValid.textContent = "HALT";
      statValid.className = "text-lg sm:text-2xl font-mono font-bold text-rose-400";
      setElText("stat-valid-sub", "Risk Guard");
    } else {
      statValid.textContent = validCount;
      statValid.className = "text-lg sm:text-2xl font-mono font-bold text-[#00D67E]";
      setElText("stat-valid-sub", "Siap 09:00");
    }
  }

  setElText("stat-dom", `${avgDom}%`);
  setElText("label-eod", appState.tanggal_bursa || "-");

  renderKartu();
  renderFunnel();
}

function renderRekomendasiScalping(listByPrice, animClass = "") {
  const box = document.getElementById("box-rekomendasi-scalp");
  if (!box) return;

  const isHalted = Boolean(appState.shock_halt || newsState.shock_halt);
  const riskScore = Number(newsState.risk_score || 3);

  if (isHalted || riskScore >= 7) {
    box.innerHTML = `
      <div class="bg-surface border border-stroke rounded-2xl p-4 sm:p-5 space-y-2">
        <div class="flex items-center justify-between gap-2 flex-wrap">
          <span class="text-xs font-extrabold text-white uppercase tracking-wider">Rekomendasi Utama Scalping</span>
          <span class="px-2.5 py-0.5 rounded-full bg-rose-500/15 border border-rose-500/40 text-[10px] font-mono font-bold text-rose-400">STANDBY • RISK ${riskScore}/10</span>
        </div>
        <p class="text-xs text-slate-400">Rekomendasi utama dikosongkan sementara karena risiko makro level ${riskScore}/10.</p>
      </div>`;
    return;
  }

  const candidates = listByPrice
    .map(s => ({ item: s, eval: evaluasiKelayakanScalp(s) }))
    .filter(x => x.eval.layak)
    .sort((a, b) => b.eval.skor - a.eval.skor || (b.item.lonjakan_volume || 0) - (a.item.lonjakan_volume || 0))
    .slice(0, 2);

  if (candidates.length === 0) {
    box.innerHTML = "";
    return;
  }

  const callDate = scalpState.tanggal && scalpState.tanggal !== "-" ? scalpState.tanggal : "-";
  const callTime = scalpState.updated_wib && scalpState.updated_wib !== "-" ? scalpState.updated_wib : "-";

  box.innerHTML = `
    <div class="flex items-end justify-between px-1">
      <div>
        <h3 class="text-base font-extrabold text-white">Rekomendasi Utama Scalping</h3>
        <p class="text-xs text-slate-400">Setup Intraday Skor ≥ 75/100 (R:R ≥ 1 : 1,4)</p>
      </div>
      <span class="px-2.5 py-0.5 rounded-full bg-[#0D2B20] border border-[#1B4B39] text-[10px] font-mono font-bold text-[#00D67E]">
        ${candidates.length} PILIHAN
      </span>
    </div>
    <div class="grid grid-cols-1 md:grid-cols-2 gap-4">
      ${candidates.map(({ item: s, eval: ev }, idx) => {
        const wrLabel = ev.wrStat.hasHistory
          ? `WR ${ev.wrStat.winrate}% (${ev.wrStat.tp}/${ev.wrStat.total})`
          : `Skor ${ev.skor}/100`;
        const itemCallDate = s.tanggal_call || callDate;
        const itemCallTime = s.jam_call || callTime;
        const series = s.series_intraday || s.riwayat_harga || null;
        const livePct = Number(s.persen_harian || 0);
        const isHitTp = s.status_live_tpsl === "HIT TP";
        const isHitSl = s.status_live_tpsl === "HIT SL";
        const badgeLabel = isHitTp ? "HIT TP ✓" : isHitSl ? "HIT SL ✕" : "BUY";
        const badgeClass = isHitSl
          ? "bg-rose-500 text-white"
          : "bg-[#00D67E] text-[#05140E]";

        const chartHtml = buatChartSinyalSVG(`scalp_rec_${s.ticker}_${idx}`, {
          ticker: s.ticker,
          price: s.harga_sekarang,
          pct: livePct,
          tone: isHitSl || livePct < 0 ? "rose" : "mint",
          compact: true,
          series,
          intradaySeries: s.intraday_series || s.series_intraday || null,
          signalPayload: {
            ticker: s.ticker,
            strategyType: "SCALPING",
            badge: "BUY SCALP",
            subtitle: `Radar Scalping • ${itemCallDate} ${itemCallTime} • Vol ${s.lonjakan_volume}x`,
            close: s.prev_close || s.harga_sekarang,
            live: s.harga_sekarang,
            open: s.harga_open || 0,
            pct: livePct,
            entry: s.area_beli_max,
            tp: s.target_tp1,
            sl: s.cut_loss,
            reason: s.catatan || "-",
            series,
            intradaySeries: s.intraday_series || s.series_intraday || null
          }
        });
        return `
          <div class="signal-card bg-surface border border-[#1E4A39] rounded-2xl p-4 space-y-3${animClass}">
            <div class="flex items-start justify-between gap-2.5">
              <div class="flex items-center gap-3 min-w-0">
                <div class="h-10 w-10 shrink-0 rounded-xl bg-white text-[#080D0B] font-mono font-extrabold text-xs flex items-center justify-center">
                  ${escapeHtmlAttr(s.ticker)}
                </div>
                <div class="min-w-0">
                  <div class="flex items-center gap-2 flex-wrap">
                    <span class="text-lg font-extrabold font-mono text-white">${s.ticker}</span>
                    <span class="text-xs font-mono font-bold ${livePct >= 0 ? 'text-[#00D67E]' : 'text-rose-400'}">${formatPersenDinamis(livePct)}</span>
                    <span class="px-2 py-0.5 rounded-full bg-elevated border border-stroke text-[10px] font-mono text-[#00D67E]">${wrLabel}</span>
                  </div>
                  <p class="text-[11px] font-mono text-slate-400 truncate">${itemCallDate} • ${itemCallTime} • Vol ${s.lonjakan_volume}x</p>
                </div>
              </div>
              <span class="px-3 py-1 rounded-lg ${badgeClass} text-[11px] font-mono font-extrabold shrink-0">${badgeLabel}</span>
            </div>

            ${chartHtml}

            <div class="grid grid-cols-3 gap-2 text-xs font-mono items-end">
              <div>
                <span class="text-[11px] text-slate-400 block">Entry</span>
                <strong class="text-white text-sm font-extrabold block mt-0.5">${formatIdr(s.area_beli_max)}</strong>
              </div>
              <div>
                <span class="text-[11px] text-slate-400 block mb-1">Target TP</span>
                <span class="inline-block w-full text-center bg-[#0D2B20] border border-[#184E3A] text-[#00E58B] font-bold py-1 px-2 rounded-lg text-xs">${formatIdr(s.target_tp1)}</span>
              </div>
              <div>
                <span class="text-[11px] text-slate-400 block mb-1">Cut Loss SL</span>
                <span class="inline-block w-full text-center bg-[#2B1218] border border-[#4C1D28] text-rose-400 font-bold py-1 px-2 rounded-lg text-xs">${formatIdr(s.cut_loss)}</span>
              </div>
            </div>
          </div>`;
      }).join("")}
    </div>`;
}

function renderScalping(silentUpdate = false) {
  const container = document.getElementById("container-scalping");
  const badgeSession = document.getElementById("scalp-session-badge");
  const updatedEl = document.getElementById("scalp-updated-wib");
  const badgePill = document.getElementById("badge-scalp");
  const navDot = document.getElementById("scalp-nav-dot");
  const liveDot = document.getElementById("scalp-live-dot");
  if (!container) return;

  const animClass = !silentUpdate && !renderedOnceFlags.scalp ? " animate-card" : "";
  const isLive = scalpState.session_code === "SESI_1" || scalpState.session_code === "SESI_2";
  const listRaw = Array.isArray(scalpState.daftar_scalping)
    ? scalpState.daftar_scalping.map(getMergedLiveScalp)
    : [];

  if (badgeSession) {
    badgeSession.textContent = scalpState.session_label || "MENUNGGU SESI BURSA";
    badgeSession.className = isLive
      ? "px-3 py-1 rounded-full text-[10px] font-mono font-bold bg-[#0D2B20] text-[#00D67E] border border-[#1B4B39]"
      : "px-3 py-1 rounded-full text-[10px] font-mono font-bold bg-elevated text-amber-300 border border-stroke";
  }

  if (badgePill) {
    badgePill.textContent = listRaw.length > 0 ? `${listRaw.length}` : (isLive ? "LIVE" : "STANDBY");
  }

  if (navDot) {
    navDot.className = isLive
      ? "h-2 w-2 rounded-full bg-[#00D67E] animate-pulse"
      : "h-2 w-2 rounded-full bg-amber-400";
  }

  if (liveDot) {
    liveDot.className = isLive
      ? "h-2.5 w-2.5 rounded-full bg-[#00D67E] animate-ping"
      : "h-2.5 w-2.5 rounded-full bg-amber-400";
  }

  const callDate = scalpState.tanggal && scalpState.tanggal !== "-" ? scalpState.tanggal : "-";
  const callTime = scalpState.updated_wib && scalpState.updated_wib !== "-" ? scalpState.updated_wib : "-";

  if (updatedEl) {
    updatedEl.textContent = callTime !== "-"
      ? `Call Signal: ${callDate} • ${callTime}`
      : "Menunggu pemindaian sesi aktif...";
  }

  const listByPrice = listRaw.filter(s => {
    const harga = Number(s.harga_sekarang || 0);
    return maxHargaFilter === 0 || (harga > 0 && harga <= maxHargaFilter);
  });

  renderRekomendasiScalping(listByPrice, animClass);

  const filterVal = document.getElementById("filter-scalp-status")?.value || "ALL";
  const list = listByPrice.filter(s => filterVal === "ALL" || s.status_scalp === filterVal);

  setElText("count-reguler-scalp", `${list.length} emiten`);

  if (list.length === 0) {
    container.innerHTML = `
      <div class="md:col-span-2 bg-surface border border-stroke rounded-2xl p-10 text-center space-y-2">
        <p class="text-sm font-bold text-slate-200">
          ${maxHargaFilter > 0 ? `Tidak Ada Sinyal Scalping dengan Harga ≤ ${formatIdr(maxHargaFilter)}` : "Belum Ada Lonjakan Intraday Terdeteksi"}
        </p>
        <p class="text-xs text-slate-400 max-w-md mx-auto leading-relaxed">
          Radar memindai arus transaksi 5 menit dan rasio volume selama sesi BEI (09:00 – 15:50 WIB).
        </p>
      </div>`;
    return;
  }

  renderedOnceFlags.scalp = true;
  container.innerHTML = list.map((s, idx) => {
    const isHot = s.status_scalp === "HOT BREAKOUT";
    const isReady = s.status_scalp === "SCALP READY";
    const ev = evaluasiKelayakanScalp(s);
    const isHitTp = s.status_live_tpsl === "HIT TP";
    const isHitSl = s.status_live_tpsl === "HIT SL";

    const badgeStyle = isHitTp
      ? "bg-[#00D67E] text-[#05140E] border-[#00D67E]"
      : isHitSl
      ? "bg-rose-500 text-white border-rose-500"
      : !ev.layak
      ? "bg-rose-500/15 text-rose-400 border-rose-500/40"
      : isHot
      ? "bg-[#00D67E] text-[#05140E] border-[#00D67E]"
      : isReady
      ? "bg-[#0D2B20] text-[#00D67E] border-[#1B4B39]"
      : "bg-elevated text-amber-300 border-stroke";

    const badgeText = isHitTp
      ? "HIT TP ✓"
      : isHitSl
      ? "HIT SL ✕"
      : !ev.layak
      ? "HOLD / WAIT"
      : (isHot ? "BUY HOT" : s.status_scalp);

    const harga = Number(s.harga_sekarang || 1);
    const livePct = Number(s.persen_harian || 0);
    const m5Pct = Number(s.lonjakan_5m || 0);
    const m5Label = `${m5Pct >= 0 ? "+" : ""}${m5Pct.toFixed(2)}%`;
    const itemCallDate = s.tanggal_call || callDate;
    const itemCallTime = s.jam_call || callTime;
    const series = s.series_intraday || s.riwayat_harga || null;

    const chartHtml = buatChartSinyalSVG(`scalp_${s.ticker}_${idx}`, {
      ticker: s.ticker,
      price: harga,
      pct: livePct,
      tone: isHitSl || livePct < 0 ? "rose" : (isHitTp || isHot || isReady ? "mint" : "amber"),
      series,
      intradaySeries: s.intraday_series || s.series_intraday || null,
      signalPayload: {
        ticker: s.ticker,
        strategyType: "SCALPING",
        badge: badgeText,
        subtitle: `Scalping Intraday • Vol ${s.lonjakan_volume}x • VWAP ${s.vwap}`,
        close: s.prev_close || harga,
        live: harga,
        open: s.harga_open || 0,
        pct: livePct,
        entry: s.area_beli_max,
        tp: s.target_tp1,
        sl: s.cut_loss,
        reason: s.catatan || "-",
        series,
        intradaySeries: s.intraday_series || s.series_intraday || null
      }
    });

    return `
      <article class="signal-card bg-surface border border-stroke rounded-2xl p-4 sm:p-5 space-y-3.5${animClass}">
        <div class="flex justify-between items-start gap-2.5">
          <div class="flex items-center gap-3 min-w-0">
            <div class="h-10 w-10 shrink-0 rounded-xl bg-white text-[#080D0B] font-mono font-extrabold text-xs flex items-center justify-center shadow-sm">
              ${escapeHtmlAttr(s.ticker)}
            </div>
            <div class="min-w-0">
              <div class="flex items-center gap-2 flex-wrap">
                <h3 class="text-lg font-extrabold font-mono text-white tracking-tight">${s.ticker}</h3>
                <span class="text-xs font-mono font-bold ${livePct >= 0 ? 'text-[#00D67E]' : 'text-rose-400'}">${formatPersenDinamis(livePct)}</span>
                <span class="px-2 py-0.5 rounded-full bg-elevated border border-stroke text-[10px] font-mono text-slate-200">${formatIdr(harga)}</span>
              </div>
              <p class="text-[11px] font-mono text-slate-400 truncate mt-0.5">
                5m: <span class="${m5Pct >= 0 ? 'text-[#00D67E]' : 'text-rose-400'}">${m5Label}</span> • Vol ${s.lonjakan_volume}x • VWAP ${s.vwap}
              </p>
            </div>
          </div>
          <span class="px-3 py-1 text-[10px] font-mono font-extrabold rounded-lg border shrink-0 ${badgeStyle}">${badgeText}</span>
        </div>

        ${chartHtml}

        <div class="grid grid-cols-3 gap-2 text-xs font-mono items-end">
          <div>
            <span class="text-[11px] text-slate-400 block">Entry (Max)</span>
            <strong class="text-white text-sm font-extrabold block mt-0.5">${formatIdr(s.area_beli_max)}</strong>
            <span class="text-[9px] text-slate-400">Live ${formatIdr(harga)}</span>
          </div>
          <div>
            <span class="text-[11px] text-slate-400 block mb-1">Target TP</span>
            <span class="inline-block w-full text-center bg-[#0D2B20] border border-[#184E3A] text-[#00E58B] font-bold py-1.5 px-2 rounded-lg text-xs">${formatIdr(s.target_tp1)}</span>
            <span class="text-[9px] text-slate-400 block text-center mt-0.5">TP2: ${formatIdr(s.target_tp2)}</span>
          </div>
          <div>
            <span class="text-[11px] text-slate-400 block mb-1">Cut Loss SL</span>
            <span class="inline-block w-full text-center bg-[#2B1218] border border-[#4C1D28] text-rose-400 font-bold py-1.5 px-2 rounded-lg text-xs">${formatIdr(s.cut_loss)}</span>
            <span class="text-[9px] text-slate-400 block text-center mt-0.5">Skor ${ev.skor}/100</span>
          </div>
        </div>

        <div class="bg-canvas border border-stroke px-3.5 py-2.5 rounded-xl">
          <p class="text-xs text-slate-300 leading-relaxed">${s.catatan || "-"}</p>
        </div>

        <div class="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-stroke text-xs">
          <div class="flex items-center gap-2">
            <button type="button" onclick="salinSinyalScalping('${s.ticker}')" class="bg-elevated hover:bg-stroke border border-stroke text-slate-200 font-semibold px-3.5 py-1.5 rounded-full transition">
              Salin Sinyal
            </button>
            <span class="text-[10px] font-mono text-slate-500">${itemCallDate} • ${itemCallTime}</span>
          </div>
          <div class="flex items-center gap-2.5 font-mono text-[11px]">
            <a href="https://www.tradingview.com/chart/?symbol=IDX:${s.ticker}" target="_blank" rel="noopener" class="text-slate-300 hover:text-[#00D67E] hover:underline">TradingView ↗</a>
            <span class="text-slate-600">|</span>
            <a href="https://stockbit.com/symbol/${s.ticker}" target="_blank" rel="noopener" class="text-slate-300 hover:text-[#00D67E] hover:underline">Stockbit ↗</a>
          </div>
        </div>
      </article>`;
  }).join("");
}

function salinSinyalScalping(ticker) {
  const raw = (scalpState.daftar_scalping || []).find(x => x.ticker === ticker);
  if (!raw) return;
  const s = getMergedLiveScalp(raw);
  const ev = evaluasiKelayakanScalp(s);
  const tpPct = s.area_beli_max > 0 ? (((s.target_tp1 - s.area_beli_max) / s.area_beli_max) * 100).toFixed(2) : "0.00";
  const slPct = s.area_beli_max > 0 ? (((s.cut_loss - s.area_beli_max) / s.area_beli_max) * 100).toFixed(2) : "0.00";
  const teks = [
    `RADAR SCALPING LIVE — call you (STAR GROUP)`,
    `Tanggal Call: ${s.tanggal_call || scalpState.tanggal || '-'} (${s.jam_call || scalpState.updated_wib || '-'})`,
    `Emiten: ${s.ticker} [${s.status_scalp} • ${s.status_live_tpsl} • Skor ${ev.skor}/100]`,
    `Harga Live: ${formatIdr(s.harga_sekarang)} (${formatPersenDinamis(s.persen_harian)} | 5m: ${s.lonjakan_5m >= 0 ? '+' : ''}${s.lonjakan_5m}% | Vol: ${s.lonjakan_volume}x)`,
    `Batas Max Beli: ${formatIdr(s.area_beli_max)}`,
    `TP1 (+${tpPct}%): ${formatIdr(s.target_tp1)} | TP2: ${formatIdr(s.target_tp2)}`,
    `Cut Loss / SL (${slPct}%): ${formatIdr(s.cut_loss)}`,
    `Catatan: ${s.catatan}`
  ].join("\n");
  navigator.clipboard.writeText(teks);
  showToast(`Sinyal scalping ${ticker} disalin.`, "ok");
}

/* ----------------- RENDER: HISTORY ----------------- */

function normalizeHistoryItems() {
  const items = [];
  const seenKeys = new Set();

  const pushNormalized = (raw, fallbackDate = "-", fallbackType = "BPJS") => {
    if (!raw || !raw.ticker) return;
    const tanggalCall = raw.tanggal_call || raw.tanggal_bursa || raw.tanggal || fallbackDate || "-";
    const jamCall = raw.jam_call || (fallbackType === "BPJS" ? "08:00 WIB" : "-");
    const entry = Number(raw.harga_entry || raw.harga_close || raw.harga_sekarang || raw.entry || 0);
    const maxBeli = Number(raw.max_beli_pagi || raw.area_beli_max || raw.area_akumulasi_max || entry);
    const cal = kalibrasiLevelTpsl(
      maxBeli || entry,
      raw.target_tp || raw.target_tp1 || raw.target_tp_50 || raw.tp,
      raw.cut_loss || raw.batas_invalidasi_sl || raw.sl,
      fallbackType
    );
    const tp = cal.tp;
    const sl = cal.sl;
    const exitPrice = Number(raw.harga_exit || raw.exit_price || raw.close_aktual || 0);
    const rawStatus = String(raw.hasil || raw.status_hasil || raw.status_exit || raw.status_live_tpsl || raw.status || "").toUpperCase();

    let statusKategori = "ACTIVE";
    let statusLabel = "CALL AKTIF";

    if (rawStatus.includes("TP") || rawStatus.includes("PROFIT") || rawStatus.includes("WIN") || (exitPrice > 0 && tp > 0 && exitPrice >= tp)) {
      statusKategori = "TP";
      statusLabel = "KENA TP ✓";
    } else if (rawStatus.includes("SL") || rawStatus.includes("CUT") || rawStatus.includes("LOSS") || (exitPrice > 0 && sl > 0 && exitPrice <= sl)) {
      statusKategori = "SL";
      statusLabel = "KENA SL ✕";
    } else if (rawStatus.includes("EXIT") || rawStatus.includes("SELESAI") || rawStatus.includes("CLOSE") || rawStatus.includes("EXPIRED")) {
      statusKategori = "TP";
      statusLabel = rawStatus;
    }

    const key = `${tanggalCall}_${String(raw.ticker).toUpperCase()}_${fallbackType}`;
    if (seenKeys.has(key)) return;
    seenKeys.add(key);

    items.push({
      ticker: String(raw.ticker).toUpperCase(),
      strategi: raw.strategi || fallbackType,
      sinyal: raw.sinyal || raw.status_scalp || "CALL",
      tanggal_call: tanggalCall,
      jam_call: jamCall,
      entry: cal.entry || entry,
      max_beli: cal.entry,
      tp,
      sl,
      exit_price: exitPrice,
      status_kategori: statusKategori,
      status_label: statusLabel,
      alasan: raw.alasan || raw.catatan || raw.katalis_korporasi || "-"
    });
  };

  // 1. Gabungkan Sinyal BPJS Live (termasuk yang baru HIT TP / HIT SL)
  if (Array.isArray(appState.daftar_sinyal) && appState.daftar_sinyal.length > 0) {
    const jamBpjs = formatWaktuWIB(appState.updated_at);
    appState.daftar_sinyal.forEach(s => {
      const merged = getMergedLiveSignal(s, "BPJS");
      const liveHit = merged.status_live_tpsl === "HIT TP" ? "KENA TP" : merged.status_live_tpsl === "HIT SL" ? "KENA SL" : "";
      const payload = {
        ...merged,
        strategi: "BPJS",
        tanggal_call: merged.tanggal_call || appState.tanggal_bursa,
        jam_call: merged.jam_call || jamBpjs,
        hasil: merged.hasil || liveHit,
        harga_exit: merged.harga_exit || (liveHit ? merged.harga_live : 0)
      };
      if (liveHit) sinkronkanHitKeFirebaseHistory(payload);
      pushNormalized(payload, appState.tanggal_bursa, "BPJS");
    });
  }

  // 2. Gabungkan Radar Scalping Live (yang sudah HIT TP / HIT SL langsung masuk Riwayat)
  if (Array.isArray(scalpState.daftar_scalping) && scalpState.daftar_scalping.length > 0) {
    const tglScalp = scalpState.tanggal && scalpState.tanggal !== "-" ? scalpState.tanggal : getWIBDateStr();
    const jamScalp = scalpState.updated_wib && scalpState.updated_wib !== "-" ? scalpState.updated_wib : formatWaktuWIB(new Date().toISOString());
    scalpState.daftar_scalping.forEach(s => {
      const merged = getMergedLiveScalp(s);
      const liveHit = merged.status_live_tpsl === "HIT TP" ? "KENA TP" : merged.status_live_tpsl === "HIT SL" ? "KENA SL" : "";
      if (liveHit || merged.hasil) {
        const payload = {
          ...merged,
          strategi: "SCALPING",
          sinyal: merged.status_scalp || "SCALP",
          tanggal_call: merged.tanggal_call || tglScalp,
          jam_call: merged.jam_call || jamScalp,
          harga_entry: merged.area_beli_max || merged.harga_sekarang,
          max_beli_pagi: merged.area_beli_max,
          target_tp: merged.target_tp1,
          cut_loss: merged.cut_loss,
          hasil: merged.hasil || liveHit,
          harga_exit: merged.harga_exit || merged.harga_sekarang,
          alasan: merged.catatan || "-"
        };
        if (liveHit) sinkronkanHitKeFirebaseHistory(payload);
        pushNormalized(payload, tglScalp, "SCALPING");
      }
    });
  }

  // 3. Gabungkan Investment (+50%) Live jika menyentuh TP atau SL
  if (Array.isArray(investmentState.daftar_investment) && investmentState.daftar_investment.length > 0) {
    const tglInv = investmentState.tanggal_bursa && investmentState.tanggal_bursa !== "-" ? investmentState.tanggal_bursa : getWIBDateStr();
    investmentState.daftar_investment.forEach(s => {
      const merged = getMergedLiveSignal(s, "INVESTMENT");
      const liveHit = merged.status_live_tpsl === "HIT TP" ? "KENA TP" : merged.status_live_tpsl === "HIT SL" ? "KENA SL" : "";
      if (liveHit || merged.hasil) {
        const payload = {
          ...merged,
          strategi: "INVESTMENT",
          sinyal: merged.status_kelayakan || "INVEST",
          tanggal_call: merged.tanggal_call || tglInv,
          jam_call: merged.jam_call || formatWaktuWIB(investmentState.updated_at),
          harga_entry: merged.area_akumulasi_max || merged.harga_close,
          target_tp: merged.target_tp_50,
          cut_loss: merged.batas_invalidasi_sl,
          hasil: merged.hasil || liveHit,
          harga_exit: merged.harga_exit || merged.harga_live,
          alasan: merged.katalis_korporasi || "-"
        };
        if (liveHit) sinkronkanHitKeFirebaseHistory(payload);
        pushNormalized(payload, tglInv, "INVESTMENT");
      }
    });
  }

  // 4. Gabungkan Riwayat Permanen dari Firebase bpjs_history
  if (historyRawData) {
    if (Array.isArray(historyRawData)) {
      historyRawData.forEach(entry => {
        if (Array.isArray(entry?.daftar_sinyal)) {
          entry.daftar_sinyal.forEach(s => pushNormalized(s, entry.tanggal_bursa || entry.tanggal, "BPJS"));
        } else {
          pushNormalized(entry, entry?.tanggal_bursa || entry?.tanggal, entry?.strategi || "BPJS");
        }
      });
    } else if (typeof historyRawData === "object") {
      Object.entries(historyRawData).forEach(([k, val]) => {
        if (val && Array.isArray(val.daftar_sinyal)) {
          val.daftar_sinyal.forEach(s => pushNormalized(s, val.tanggal_bursa || val.tanggal || k, "BPJS"));
        } else if (val && Array.isArray(val.daftar_scalping)) {
          val.daftar_scalping.forEach(s => pushNormalized(s, val.tanggal || k, "SCALPING"));
        } else if (val && typeof val === "object") {
          pushNormalized(val, val.tanggal_bursa || val.tanggal || k, val.strategi || "BPJS");
        }
      });
    }
  }

  return items.sort((a, b) => String(b.tanggal_call).localeCompare(String(a.tanggal_call)));
}

function renderHistory() {
  const container = document.getElementById("container-history");
  if (!container) return;

  const allItems = normalizeHistoryItems();
  const totalCount = allItems.length;
  const tpCount = allItems.filter(x => x.status_kategori === "TP").length;
  const slCount = allItems.filter(x => x.status_kategori === "SL").length;

  setElText("badge-history", String(totalCount));
  setElText("hist-total", String(totalCount));
  setElText("hist-tp", String(tpCount));
  setElText("hist-sl", String(slCount));

  const query = (document.getElementById("search-history")?.value || "").trim().toUpperCase();
  const statusFilter = document.getElementById("filter-history-status")?.value || "ALL";

  const filtered = allItems.filter(item => {
    const matchQuery = !query || item.ticker.toUpperCase().includes(query) || String(item.tanggal_call).toUpperCase().includes(query);
    const matchStatus = statusFilter === "ALL" || item.status_kategori === statusFilter;
    return matchQuery && matchStatus;
  });

  if (filtered.length === 0) {
    container.innerHTML = `
      <div class="md:col-span-2 bg-surface border border-stroke rounded-2xl p-10 text-center space-y-2">
        <p class="text-sm font-bold text-slate-200">Belum Ada Riwayat Call Signal</p>
        <p class="text-xs text-slate-400 max-w-md mx-auto leading-relaxed">
          Riwayat call beserta status TP / SL akan tampil di sini.
        </p>
      </div>`;
    return;
  }

  container.innerHTML = filtered.map(item => {
    const isTp = item.status_kategori === "TP";
    const isSl = item.status_kategori === "SL";
    const badgeClass = isTp
      ? "bg-[#0D2B20] text-[#00D67E] border-[#1B4B39]"
      : isSl
      ? "bg-rose-500/15 text-rose-400 border-rose-500/40"
      : "bg-elevated text-slate-300 border-stroke";

    return `
      <article class="bg-surface border border-stroke rounded-2xl p-4 sm:p-5 space-y-3">
        <div class="flex items-start justify-between gap-2">
          <div class="flex items-center gap-3">
            <div class="h-9 w-9 shrink-0 rounded-xl bg-white text-[#080D0B] font-mono font-extrabold text-[11px] flex items-center justify-center">
              ${escapeHtmlAttr(item.ticker)}
            </div>
            <div>
              <div class="flex items-center gap-2 flex-wrap">
                <h3 class="text-base font-extrabold font-mono text-white">${item.ticker}</h3>
                <span class="px-2 py-0.5 rounded-full bg-elevated border border-stroke text-[10px] font-mono text-slate-300">${item.strategi}</span>
              </div>
              <p class="text-[11px] font-mono text-slate-400 mt-0.5">
                Call: <strong class="text-white">${item.tanggal_call}</strong> • ${item.jam_call}
              </p>
            </div>
          </div>
          <span class="px-2.5 py-1 text-[10px] font-mono font-bold rounded-full border shrink-0 ${badgeClass}">
            ${item.status_label}
          </span>
        </div>

        <div class="grid grid-cols-3 gap-2 text-xs font-mono">
          <div class="bg-canvas border border-stroke rounded-xl p-2.5">
            <span class="text-[10px] text-slate-400 block">Entry</span>
            <strong class="text-white text-xs block mt-0.5">${formatIdr(item.entry)}</strong>
          </div>
          <div class="bg-[#0D2B20] border border-[#184E3A] rounded-xl p-2.5">
            <span class="text-[10px] text-slate-300 block">Target TP</span>
            <strong class="text-[#00E58B] text-xs block mt-0.5">${formatIdr(item.tp)}</strong>
          </div>
          <div class="bg-[#2B1218] border border-[#4C1D28] rounded-xl p-2.5">
            <span class="text-[10px] text-slate-300 block">Cut Loss SL</span>
            <strong class="text-rose-400 text-xs block mt-0.5">${formatIdr(item.sl)}</strong>
          </div>
        </div>

        ${item.exit_price > 0 ? `
          <div class="bg-canvas border border-stroke rounded-xl px-3 py-2 flex items-center justify-between text-xs font-mono">
            <span class="text-slate-400">Harga Aktual:</span>
            <strong class="${isTp ? 'text-[#00D67E]' : isSl ? 'text-rose-400' : 'text-white'}">${formatIdr(item.exit_price)}</strong>
          </div>
        ` : ""}

        <p class="text-xs text-slate-300 leading-relaxed bg-canvas px-3 py-2.5 rounded-xl border border-stroke">
          ${item.alasan}
        </p>
      </article>`;
  }).join("");
}

/* ----------------- NAVIGATION & MODAL ----------------- */

function gantiMenu(tab) {
  if (tab === "admin" && !isAdminUser) return;
  ["sinyal", "scalping", "investment", "history", "berita", "funnel", "admin"].forEach(t => {
    const viewEl = document.getElementById(`view-${t}`);
    if (!viewEl) return;
    viewEl.classList.toggle("hidden", t !== tab);

    const btn = document.getElementById(`nav-${t}`);
    if (!btn) return;
    if (t === "admin" && !isAdminUser) {
      btn.classList.add("hidden");
      return;
    }
    const extraFlex = (t === "scalping" || t === "investment" || t === "admin") ? " inline-flex items-center gap-1.5" : "";
    btn.className = t === tab
      ? `nav-tab border-b-2 border-[#00D67E] text-[#00D67E] text-xs font-bold px-3.5 py-2.5 whitespace-nowrap${extraFlex}`
      : `nav-tab border-b-2 border-transparent text-slate-400 hover:text-slate-200 text-xs font-semibold px-3.5 py-2.5 whitespace-nowrap${extraFlex}`;

    const bnav = document.getElementById(`bnav-${t}`);
    if (bnav) {
      const oldIndicator = bnav.querySelector(".bnav-indicator");
      if (oldIndicator) oldIndicator.remove();
      if (t === tab) {
        bnav.className = "bnav-item relative flex flex-col items-center gap-0.5 px-2.5 py-2 text-[#00D67E]";
        const ind = document.createElement("span");
        ind.className = "bnav-indicator absolute top-0 inset-x-2 h-0.5 bg-[#00D67E] rounded-full";
        bnav.prepend(ind);
      } else {
        bnav.className = "bnav-item relative flex flex-col items-center gap-0.5 px-2.5 py-2 text-slate-400";
      }
    }
  });
  if (tab === "investment") {
    renderInvestment(true);
    sinkronkanLiveMarketClient(true);
  }
  if (tab === "history") renderHistory();
  if (tab === "berita") {
    perbaruiTampilanBeritaDanMakro();
    sinkronkanBeritaLiveClient(true);
  }
  if (tab === "admin" && isAdminUser) renderAdminMonitor();
}

function bukaModalSettings() {
  if (!isAdminUser) return;
  document.getElementById("modal-settings")?.classList.remove("hidden");
}

function tutupModalSettings() {
  document.getElementById("modal-settings")?.classList.add("hidden");
}

function toggleDetailEmiten(ticker) {
  if (expandedCards.has(ticker)) {
    expandedCards.delete(ticker);
  } else {
    expandedCards.add(ticker);
  }
  renderKartu(true);
}

function salinPlanEmiten(ticker) {
  const rawItem = (appState.daftar_sinyal || []).find(s => s.ticker === ticker);
  if (!rawItem) return;
  const item = getMergedLiveSignal(rawItem, "BPJS");
  const tanggalCall = item.tanggal_call || appState.tanggal_bursa || "-";
  const jamCall = formatWaktuWIB(appState.updated_at);
  const ev = evaluasiKelayakanBPJS(item);
  const tpPct = item.max_beli_pagi > 0 ? (((item.target_tp - item.max_beli_pagi) / item.max_beli_pagi) * 100).toFixed(2) : "0.00";
  const slPct = item.max_beli_pagi > 0 ? (((item.cut_loss - item.max_beli_pagi) / item.max_beli_pagi) * 100).toFixed(2) : "0.00";
  const openLine = item.harga_open > 0
    ? `Open 09:00 WIB: ${formatIdr(item.harga_open)} (${item.status_gap} • Gap ${item.selisih_gap_persen >= 0 ? '+' : ''}${item.selisih_gap_persen}%)`
    : `Open 09:00 WIB: Menunggu Sesi Buka`;

  const teks = [
    `call you — STAR GROUP`,
    `Tanggal Call: ${tanggalCall} (${jamCall})`,
    `Emiten: ${item.ticker} (${item.sinyal} • ${item.status_live_tpsl} • Skor ${ev.skor}/100)`,
    `Status Akumulasi: ${item.status_bandar} (Dominasi Top 3: ${item.dominasi_top3}%)`,
    `Close / Avg Bandar: ${formatIdr(item.harga_close)} / Rp ${item.buy_avg_bandar}`,
    openLine,
    `Batas Max Beli 09:00: ${formatIdr(item.max_beli_pagi)}`,
    `Target TP (+${tpPct}%): ${formatIdr(item.target_tp)}`,
    `Cut Loss / SL (${slPct}%): ${formatIdr(item.cut_loss)}`,
    `Analisis: ${item.alasan}`,
    `Disclaimer: "Kita akan kaya bersama" — Jika TP bersyukur, jika SL disiplin risiko & jangan menghina kami.`
  ].join("\n");
  navigator.clipboard.writeText(teks);
  showToast(`Rencana trading ${ticker} disalin.`, "ok");
}

function salinSemuaValid() {
  if (appState.shock_halt || newsState.shock_halt) {
    showToast("Sinyal sedang ditahan oleh sistem proteksi makro.", "err");
    return;
  }
  const validList = (appState.daftar_sinyal || [])
    .filter(s => s.sinyal === "VALID BPJS" || s.sinyal === "WATCHLIST")
    .map(s => getMergedLiveSignal(s, "BPJS"));
  if (validList.length === 0) {
    showToast("Belum ada sinyal Valid atau Watchlist untuk disalin.", "err");
    return;
  }
  const header = `WATCHLIST EKSEKUSI 09:00 WIB — call you | STAR GROUP (Call ${appState.tanggal_bursa})\n\n`;
  const body = validList.map(i =>
    `${i.ticker} [${i.sinyal} • ${i.status_live_tpsl}] | Max Beli: ${i.max_beli_pagi} | TP: ${i.target_tp} | SL: ${i.cut_loss} | Dom Top 3: ${i.dominasi_top3}%`
  ).join("\n");
  navigator.clipboard.writeText(header + body);
  showToast(`${validList.length} sinyal berhasil disalin.`, "ok");
}

function cekGapOpen() {
  sinkronkanLiveMarketClient(true);
  showToast("Menyinkronkan harga pembukaan 09:00 WIB secara otomatis...", "info");
}

/* ----------------- RENDER: BPJS KARTU & FUNNEL ----------------- */

function renderRekomendasiBPJS(listByPrice, animClass = "") {
  const box = document.getElementById("box-rekomendasi-bpjs");
  if (!box) return;

  const isHalted = Boolean(appState.shock_halt || newsState.shock_halt);
  const riskScore = Number(newsState.risk_score || 3);

  if (isHalted || riskScore >= 7) {
    box.innerHTML = `
      <div class="bg-surface border border-stroke rounded-2xl p-4 sm:p-5 space-y-2">
        <div class="flex items-center justify-between gap-2 flex-wrap">
          <span class="text-xs font-extrabold text-white uppercase tracking-wider">Rekomendasi Utama</span>
          <span class="px-2.5 py-0.5 rounded-full bg-rose-500/15 border border-rose-500/40 text-[10px] font-mono font-bold text-rose-400">STANDBY • RISK ${riskScore}/10</span>
        </div>
        <p class="text-xs text-slate-400">Rekomendasi utama dikosongkan sementara karena risiko makro level ${riskScore}/10.</p>
      </div>`;
    return;
  }

  const candidates = listByPrice
    .map(item => ({ item: getMergedLiveSignal(item, "BPJS"), eval: evaluasiKelayakanBPJS(item) }))
    .filter(x => x.eval.layak)
    .sort((a, b) => b.eval.skor - a.eval.skor || (b.item.dominasi_top3 || 0) - (a.item.dominasi_top3 || 0))
    .slice(0, 2);

  if (candidates.length === 0) {
    box.innerHTML = "";
    return;
  }

  const jamUpdateWIB = formatWaktuWIB(appState.updated_at);

  box.innerHTML = `
    <div class="flex items-end justify-between px-1">
      <div>
        <h2 class="text-base sm:text-lg font-extrabold text-white tracking-tight">Rekomendasi Utama</h2>
        <p class="text-xs text-slate-400">Prioritas Akumulasi Bandar Terbaik (Skor ≥ 75/100)</p>
      </div>
      <span class="px-2.5 py-1 rounded-full bg-[#0D2B20] border border-[#1B4B39] text-[10px] font-mono font-bold text-[#00D67E]">
        ${candidates.length} PILIHAN
      </span>
    </div>
    <div class="grid grid-cols-1 md:grid-cols-2 gap-4">
      ${candidates.map(({ item, eval: ev }, idx) => {
        const tanggalCall = item.tanggal_call || appState.tanggal_bursa || "-";
        const wrLabel = ev.wrStat.hasHistory
          ? `WR ${ev.wrStat.winrate}% (${ev.wrStat.tp}/${ev.wrStat.total})`
          : `Skor ${ev.skor}/100`;
        const series = item.riwayat_harga || null;
        const intradaySeries = item.intraday_series || null;
        const livePx = Number(item.harga_live || item.harga_close || 0);
        const openPx = Number(item.harga_open || 0);
        const livePct = Number(item.persen_live ?? item.persen_naik ?? 0);
        const isHitTp = item.status_live_tpsl === "HIT TP";
        const isHitSl = item.status_live_tpsl === "HIT SL";
        const badgeLabel = isHitTp ? "HIT TP ✓" : isHitSl ? "HIT SL ✕" : "BUY";
        const badgeClass = isHitSl
          ? "bg-rose-500 text-white"
          : "bg-[#00D67E] text-[#05140E]";

        const chartHtml = buatChartSinyalSVG(`bpjs_rec_${item.ticker}_${idx}`, {
          ticker: item.ticker,
          price: livePx,
          pct: livePct,
          tone: isHitSl || livePct < 0 ? "rose" : "mint",
          compact: true,
          series,
          intradaySeries,
          signalPayload: {
            ticker: item.ticker,
            strategyType: "BPJS",
            badge: "BUY PRIORITAS",
            subtitle: `${item.status_bandar || "Akumulasi Bandar"} • Dom Top 3: ${item.dominasi_top3}%`,
            close: item.harga_close,
            live: livePx,
            open: openPx,
            pct: livePct,
            entry: item.max_beli_pagi,
            tp: item.target_tp,
            sl: item.cut_loss,
            reason: item.alasan || "-",
            series,
            intradaySeries
          }
        });
        return `
          <div class="signal-card bg-surface border border-[#1F4E3C] rounded-2xl p-4 sm:p-5 space-y-3.5${animClass}">
            <div class="flex items-start justify-between gap-2.5">
              <div class="flex items-center gap-3 min-w-0">
                <div class="h-10 w-10 shrink-0 rounded-xl bg-white text-[#080D0B] font-mono font-extrabold text-xs flex items-center justify-center shadow-sm">
                  ${escapeHtmlAttr(item.ticker)}
                </div>
                <div class="min-w-0">
                  <div class="flex items-center gap-2 flex-wrap">
                    <span class="text-lg font-extrabold font-mono text-white">${item.ticker}</span>
                    <span class="text-xs font-mono font-bold ${livePct >= 0 ? 'text-[#00D67E]' : 'text-rose-400'}">${formatPersenDinamis(livePct)}</span>
                    <span class="px-2 py-0.5 rounded-full bg-elevated border border-stroke text-[10px] font-mono text-[#00D67E]">${wrLabel}</span>
                  </div>
                  <p class="text-[11px] text-slate-400 truncate mt-0.5">
                    ${escapeHtmlAttr(item.status_bandar || "Akumulasi Bandar")} • Dom ${item.dominasi_top3}%
                  </p>
                </div>
              </div>
              <span class="px-3 py-1 rounded-lg ${badgeClass} text-[11px] font-mono font-extrabold shrink-0">${badgeLabel}</span>
            </div>

            ${chartHtml}

            <div class="grid grid-cols-3 gap-2 text-xs font-mono items-end">
              <div>
                <span class="text-[11px] text-slate-400 block">Entry</span>
                <strong class="text-white text-sm font-extrabold block mt-0.5">${formatAngkaLokal(item.max_beli_pagi)}</strong>
                ${openPx > 0 ? `<span class="text-[9px] text-[#00D67E] block">Open ${formatAngkaLokal(openPx)}</span>` : ""}
              </div>
              <div>
                <span class="text-[11px] text-slate-400 block mb-1">Target TP</span>
                <span class="inline-block w-full text-center bg-[#0D2B20] border border-[#184E3A] text-[#00E58B] font-bold py-1 px-2 rounded-lg text-xs">${formatAngkaLokal(item.target_tp)}</span>
              </div>
              <div>
                <span class="text-[11px] text-slate-400 block mb-1">Cut Loss SL</span>
                <span class="inline-block w-full text-center bg-[#2B1218] border border-[#4C1D28] text-rose-400 font-bold py-1 px-2 rounded-lg text-xs">${formatAngkaLokal(item.cut_loss)}</span>
              </div>
            </div>

            <div class="flex items-center justify-between pt-2 border-t border-stroke text-[11px] font-mono text-slate-400">
              <span>Call: ${tanggalCall} • ${jamUpdateWIB}</span>
              <button type="button" onclick="salinPlanEmiten('${item.ticker}')" class="text-[#00D67E] font-bold hover:underline">Salin Plan</button>
            </div>
          </div>`;
      }).join("")}
    </div>`;
}

function renderKartu(silentUpdate = false) {
  const container = document.getElementById("container-sinyal");
  if (!container) return;

  const isHalted = Boolean(appState.shock_halt || newsState.shock_halt);
  const animClass = !silentUpdate && !renderedOnceFlags.bpjs ? " animate-card" : "";

  const listByPrice = (appState.daftar_sinyal || []).filter(item => {
    const harga = Number(item.harga_close || 0);
    return maxHargaFilter === 0 || (harga > 0 && harga <= maxHargaFilter);
  });

  renderRekomendasiBPJS(listByPrice, animClass);

  if (isHalted) {
    setElText("count-reguler-bpjs", "0 emiten (HALT)");
    container.innerHTML = `
      <div class="bg-surface border border-rose-500/40 rounded-2xl p-8 text-center space-y-3">
        <span class="inline-block px-3 py-1 rounded-full bg-rose-500/15 text-rose-400 border border-rose-500/30 text-xs font-mono font-bold">
          ENTRY PAGI DINONAKTIFKAN SEMENTARA
        </span>
        <h3 class="text-base font-bold text-white">${newsState.headline_utama || appState.shock_headline || "Terdeteksi Guncangan Ekonomi / Pasar"}</h3>
        <p class="text-xs text-slate-300 max-w-lg mx-auto leading-relaxed">
          ${newsState.ringkasan_makro || appState.shock_reason || "Sistem proteksi makro menahan sinyal beli."}
        </p>
        <div class="pt-2">
          <button type="button" onclick="gantiMenu('berita')" class="bg-elevated hover:bg-stroke border border-stroke text-white text-xs font-semibold px-4 py-2 rounded-full transition">
            Lihat Berita & Makro →
          </button>
        </div>
      </div>`;
    return;
  }

  const filterStatus = document.getElementById("filter-status")?.value || "ALL";
  const list = listByPrice.filter(item =>
    filterStatus === "ALL" || item.sinyal === filterStatus
  );

  setElText("count-reguler-bpjs", `${list.length} emiten`);

  if (list.length === 0) {
    container.innerHTML = `
      <div class="bg-surface border border-stroke rounded-2xl p-10 text-center space-y-2">
        <p class="text-sm font-bold text-slate-200">
          ${maxHargaFilter > 0 ? `Tidak Ada Sinyal dengan Harga ≤ ${formatIdr(maxHargaFilter)}` : "Menunggu Pembaruan Otomatis 08:00 WIB"}
        </p>
        <p class="text-xs text-slate-400">
          ${maxHargaFilter > 0 ? "Naikkan batas filter harga atau pilih Semua." : "Sinyal diperbarui otomatis sebelum pembukaan pasar."}
        </p>
      </div>`;
    return;
  }

  renderedOnceFlags.bpjs = true;
  const jamUpdateWIB = formatWaktuWIB(appState.updated_at);

  container.innerHTML = list.map((rawItem, idx) => {
    const item = getMergedLiveSignal(rawItem, "BPJS");
    const isValid = item.sinyal === "VALID BPJS";
    const isWatch = item.sinyal === "WATCHLIST";
    const isAvoid = item.sinyal === "AVOID";
    const isHitTp = item.status_live_tpsl === "HIT TP";
    const isHitSl = item.status_live_tpsl === "HIT SL";

    const badgeStyle = isHitTp
      ? "bg-[#00D67E] text-[#05140E] border-[#00D67E]"
      : isHitSl
      ? "bg-rose-500 text-white border-rose-500"
      : isValid
      ? "bg-[#00D67E] text-[#05140E] border-[#00D67E]"
      : isWatch
      ? "bg-amber-400/15 text-amber-300 border-amber-400/40"
      : "bg-rose-500/15 text-rose-400 border-rose-500/40";

    const badgeLabel = isHitTp
      ? "HIT TP ✓"
      : isHitSl
      ? "HIT SL ✕"
      : (isValid ? "BUY" : item.sinyal);

    const tanggalCall = item.tanggal_call || appState.tanggal_bursa || "-";
    const ev = evaluasiKelayakanBPJS(item);
    const wrText = ev.wrStat.hasHistory ? `WR ${ev.wrStat.winrate}% (${ev.wrStat.tp}/${ev.wrStat.total})` : `Skor ${ev.skor}/100`;
    const isOpenDetail = expandedCards.has(item.ticker);
    const series = item.riwayat_harga || null;
    const intradaySeries = item.intraday_series || null;

    const openPx = Number(item.harga_open || 0);
    const livePx = Number(item.harga_live || item.harga_close || 0);
    const displayPct = Number(item.persen_live ?? item.persen_naik ?? 0);
    const chartTone = isHitSl || isAvoid || displayPct < 0 ? "rose" : isWatch ? "amber" : "mint";

    let gapBadgeClass = "bg-elevated text-slate-300 border-stroke";
    let gapBadgeText = "MENUNGGU 09:00";
    let gapDescText = "Otomatis terisi saat pembukaan bursa 09:00 WIB.";

    if (openPx > 0 || livePx !== Number(item.harga_close || 0)) {
      const gapPctStr = `${item.selisih_gap_persen >= 0 ? "+" : ""}${item.selisih_gap_persen}%`;
      if (item.status_gap === "LAYAK BELI" || openPx === 0) {
        gapBadgeClass = isHitSl
          ? "bg-rose-500/15 text-rose-400 border-rose-500/40"
          : "bg-[#0D2B20] text-[#00D67E] border-[#1B4B39]";
        gapBadgeText = isHitTp ? "HIT TP ✓" : isHitSl ? "HIT SL ✕" : (openPx > 0 ? "LAYAK BELI" : "LIVE TRACKING");
        gapDescText = openPx > 0
          ? `Open 09:00: ${formatIdr(openPx)} (Gap ${gapPctStr}) • Live: ${formatIdr(livePx)} (${item.status_live_tpsl})`
          : `Harga Live: ${formatIdr(livePx)} (${formatPersenDinamis(displayPct)}) • ${item.status_live_tpsl}`;
      } else {
        gapBadgeClass = "bg-rose-500/15 text-rose-400 border-rose-500/40";
        gapBadgeText = "LEWATI GAP";
        gapDescText = `Open 09:00: ${formatIdr(openPx)} (Gap ${gapPctStr}) melewati Max Entry ${formatIdr(item.max_beli_pagi)}.`;
      }
    }

    const chartHtml = buatChartSinyalSVG(`bpjs_main_${item.ticker}_${idx}`, {
      ticker: item.ticker,
      price: livePx,
      pct: displayPct,
      tone: chartTone,
      series,
      intradaySeries,
      signalPayload: {
        ticker: item.ticker,
        strategyType: "BPJS",
        badge: isValid ? "BUY" : item.sinyal,
        subtitle: `${item.status_bandar || "Akumulasi Bandar"} • Dom Top 3: ${item.dominasi_top3}%`,
        close: item.harga_close,
        live: livePx,
        open: openPx,
        pct: displayPct,
        entry: item.max_beli_pagi,
        tp: item.target_tp,
        sl: item.cut_loss,
        reason: item.alasan || "-",
        series,
        intradaySeries
      }
    });

    const buyersHtml = (item.top_buyers || []).map(b => `
      <div class="flex justify-between items-center text-[11px] py-1.5 border-b border-stroke/60 last:border-0">
        <span class="font-mono font-bold text-[#00D67E]">${b.kode} <span class="text-slate-400 font-normal">@${b.buy_avg} (${b.avg_order_juta || 0}jt)</span></span>
        <span class="font-mono text-slate-200">+${b.net_miliar}M</span>
      </div>`).join("") || `<p class="text-[11px] text-slate-500 py-2">-</p>`;

    const sellersHtml = (item.top_sellers || []).map(s => `
      <div class="flex justify-between items-center text-[11px] py-1.5 border-b border-stroke/60 last:border-0">
        <span class="font-mono font-bold text-rose-400">${s.kode}</span>
        <span class="font-mono text-slate-300">${s.net_miliar}M</span>
      </div>`).join("") || `<p class="text-[11px] text-slate-500 py-2">-</p>`;

    return `
      <article class="signal-card bg-surface border border-stroke rounded-2xl p-4 sm:p-5 space-y-3.5${animClass}">
        <div class="flex justify-between items-start gap-2.5">
          <div class="flex items-center gap-3 min-w-0">
            <div class="h-10 w-10 shrink-0 rounded-xl bg-white text-[#080D0B] font-mono font-extrabold text-xs flex items-center justify-center shadow-sm">
              ${escapeHtmlAttr(item.ticker)}
            </div>
            <div class="min-w-0">
              <div class="flex items-center gap-2 flex-wrap">
                <h2 class="text-lg sm:text-xl font-extrabold font-mono text-white tracking-tight">${item.ticker}</h2>
                <span class="text-xs font-mono font-bold ${displayPct >= 0 ? 'text-[#00D67E]' : 'text-rose-400'}">${formatPersenDinamis(displayPct)}</span>
                <span class="px-2 py-0.5 rounded-full bg-elevated border border-stroke text-[10px] font-mono text-slate-200">${formatIdr(livePx)}</span>
                <span class="px-2 py-0.5 rounded-full bg-elevated border border-stroke text-[10px] font-mono text-slate-300">${wrText}</span>
              </div>
              <p class="text-xs text-slate-400 truncate mt-0.5">
                ${escapeHtmlAttr(item.nama_perusahaan || item.status_bandar || "Akumulasi Bandar")} • Dom Top 3: <span class="text-white font-mono">${item.dominasi_top3}%</span>
              </p>
            </div>
          </div>
          <span class="px-3.5 py-1 text-xs font-mono font-extrabold rounded-lg border shrink-0 ${badgeStyle}">${badgeLabel}</span>
        </div>

        ${chartHtml}

        <div class="grid grid-cols-3 gap-2.5 text-xs font-mono items-end">
          <div>
            <span class="text-[11px] text-slate-400 block">Entry</span>
            <strong class="text-white text-base sm:text-lg font-extrabold block mt-0.5">${formatAngkaLokal(item.max_beli_pagi)}</strong>
            <span class="text-[9px] text-slate-400 block">Close ${formatAngkaLokal(item.harga_close)}</span>
          </div>
          <div>
            <span class="text-[11px] text-slate-400 block mb-1">Target TP</span>
            <span class="inline-block w-full text-center bg-[#0D2B20] border border-[#184E3A] text-[#00E58B] font-extrabold py-1.5 px-2 rounded-lg text-sm">
              ${formatAngkaLokal(item.target_tp)}
            </span>
            <span class="text-[9px] text-slate-500 block text-center mt-0.5">Avg ${item.buy_avg_bandar}</span>
          </div>
          <div>
            <span class="text-[11px] text-slate-400 block mb-1">Cut Loss SL</span>
            <span class="inline-block w-full text-center bg-[#2B1218] border border-[#4C1D28] text-rose-400 font-extrabold py-1.5 px-2 rounded-lg text-sm">
              ${formatAngkaLokal(item.cut_loss)}
            </span>
            <span class="text-[9px] text-slate-500 block text-center mt-0.5">Val ${item.nilai_transaksi_miliar}M</span>
          </div>
        </div>

        <div class="bg-canvas border border-stroke rounded-xl px-3.5 py-2.5">
          <div class="flex items-center justify-between gap-2">
            <div class="flex items-center gap-2 min-w-0">
              <span class="text-[11px] font-semibold text-slate-200">Open 09:00 WIB:</span>
              <strong class="text-xs font-mono ${openPx > 0 ? 'text-white' : 'text-slate-400'}">${openPx > 0 ? formatIdr(openPx) : '-'}</strong>
            </div>
            <span class="text-[10px] font-mono px-2.5 py-0.5 rounded-full border font-bold shrink-0 ${gapBadgeClass}">
              ${gapBadgeText}
            </span>
          </div>
          <p class="text-[11px] font-mono ${openPx > 0 ? (item.status_gap === 'LAYAK BELI' && !isHitSl ? 'text-[#00D67E]' : 'text-rose-400') : 'text-slate-400'} mt-1">
            ${gapDescText}
          </p>
        </div>

        <div class="${isOpenDetail ? 'space-y-3 pt-1' : 'hidden'}">
          <div class="grid grid-cols-1 sm:grid-cols-2 gap-3 bg-canvas p-3.5 rounded-xl border border-stroke">
            <div>
              <span class="text-[10px] font-bold uppercase tracking-wider text-[#00D67E] block mb-1.5">Top 5 Net Buyer</span>
              ${buyersHtml}
            </div>
            <div>
              <span class="text-[10px] font-bold uppercase tracking-wider text-rose-400 block mb-1.5">Top 5 Net Seller</span>
              ${sellersHtml}
            </div>
          </div>

          <div class="bg-canvas border border-stroke px-3.5 py-3 rounded-xl">
            <span class="text-[10px] font-mono uppercase tracking-wider text-slate-400 font-bold block mb-0.5">Analisis (${tanggalCall} • ${jamUpdateWIB})</span>
            <p class="text-xs text-slate-200 leading-relaxed">${item.alasan}</p>
          </div>
        </div>

        <div class="flex flex-wrap items-center justify-between gap-2 pt-2.5 border-t border-stroke text-xs">
          <div class="flex items-center gap-2">
            <button type="button" onclick="toggleDetailEmiten('${item.ticker}')" class="bg-elevated hover:bg-stroke border border-stroke text-white font-semibold px-3.5 py-1.5 rounded-full transition">
              ${isOpenDetail ? 'Tutup Detail ▲' : 'Detail & Broksum ▼'}
            </button>
            <button type="button" onclick="salinPlanEmiten('${item.ticker}')" class="bg-canvas hover:bg-elevated border border-stroke text-slate-300 font-semibold px-3.5 py-1.5 rounded-full transition">
              Salin
            </button>
          </div>
          <div class="flex items-center gap-2.5 font-mono text-[11px]">
            <button type="button" onclick="bukaModalChartByKey('bpjs_main_${item.ticker}_${idx}')" class="text-[#00D67E] font-bold hover:underline">Chart TP/SL ⤢</button>
            <span class="text-slate-600">|</span>
            <a href="https://www.tradingview.com/chart/?symbol=IDX:${item.ticker}" target="_blank" rel="noopener" class="text-slate-300 hover:text-[#00D67E] hover:underline">TradingView ↗</a>
          </div>
        </div>
      </article>`;
  }).join("");
}

function renderFunnel() {
  setElText("ai-funnel-reason", appState.alasan_seleksi_ai || "Belum ada ringkasan seleksi.");
  const tbody = document.getElementById("tabel-funnel");
  if (!tbody) return;

  const list = appState.funnel_tahap1 || [];
  if (list.length === 0) {
    tbody.innerHTML = `<tr><td colspan="5" class="py-6 text-center text-slate-500">Belum ada data penyaringan pasar.</td></tr>`;
    return;
  }

  tbody.innerHTML = list.map(s => `
    <tr class="${s.dipilih_ai ? 'bg-[#0D2B20]/40' : ''}">
      <td class="py-2.5 px-4 font-bold text-white">${s.ticker}</td>
      <td class="py-2.5 px-4 text-slate-300">${s.harga_close || '-'}</td>
      <td class="py-2.5 px-4 ${s.persen_naik >= 0 ? 'text-[#00D67E]' : 'text-rose-400'}">${s.persen_naik >= 0 ? '+' : ''}${s.persen_naik}%</td>
      <td class="py-2.5 px-4 text-slate-300">${s.nilai_transaksi_miliar}M</td>
      <td class="py-2.5 px-4">
        ${s.dipilih_ai
          ? '<span class="px-2.5 py-0.5 rounded-full bg-[#0D2B20] text-[#00D67E] border border-[#1B4B39] text-[10px] font-bold">TERPILIH</span>'
          : '<span class="text-slate-500 text-[10px]">Cadangan</span>'}
      </td>
    </tr>`).join("");
}

/* ----------------- BOOTSTRAP APP ----------------- */

updateClockWIB();
setInterval(() => {
  updateClockWIB();
  if (currentUser && listenersStarted) {
    sinkronkanLiveMarketClient(!initialClientSyncDone);
    sinkronkanBeritaLiveClient(false);
  }
}, 5000);
initPWAManager();
initFirebaseApp();
