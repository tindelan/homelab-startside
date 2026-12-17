import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import os from 'node:os';
import { getHomeAssistantWidget } from './ha.js';
import {
  getEffectiveGeneral,
  getEffectiveService,
  getUrlOrigin,
  isDemoMode,
  isKnownService,
  SERVICE_DEFS,
  validateHttpUrl
} from './settings.js';

const TIMEOUT_MS = 4500;
const TEST_TIMEOUT_MS = 5000;
const WEATHER_TTL_MS = 30 * 60 * 1000;
const SERVICE_TTL_MS = 45 * 1000;
const SYSTEM_TTL_MS = 5 * 1000;
const MET_USER_AGENT = 'homelab-startside/1.0';

// Egen Agent med rejectUnauthorized:false KUN for Portainer (selvsignert lokalt sertifikat)
const portainerHttpsAgent = new https.Agent({
  rejectUnauthorized: false,
  keepAlive: false
});

const cache = new Map();
let lastForcedRefresh = 0;

function stripSlash(url) {
  return String(url || '').replace(/\/+$/, '');
}

export function invalidateWidgetCache(key) {
  cache.delete(key);
  if (key === 'qbittorrent') qbitCookie = '';
  if (key === 'portainer') cachedEndpointId = '';
}

export function invalidateAllWidgetCache() {
  cache.clear();
  qbitCookie = '';
  cachedEndpointId = '';
}

async function cached(key, ttlMs, loader, { force = false } = {}) {
  const now = Date.now();
  const entry = cache.get(key);
  if (!force && entry && entry.expiresAt > now) {
    return entry.value;
  }
  if (entry && entry.inflight) {
    return entry.inflight;
  }
  const promise = (async () => {
    try {
      const value = await loader();
      const dynamicTtl = typeof value?.__ttlMs === 'number' ? value.__ttlMs : ttlMs;
      if (value && typeof value === 'object' && '__ttlMs' in value) {
        delete value.__ttlMs;
      }
      cache.set(key, { value, expiresAt: Date.now() + dynamicTtl, inflight: null });
      return value;
    } catch {
      const fallback = { status: 'down', label: 'nede' };
      cache.set(key, { value: fallback, expiresAt: Date.now() + Math.min(ttlMs, 20000), inflight: null });
      return fallback;
    }
  })();
  cache.set(key, { value: entry?.value || null, expiresAt: entry?.expiresAt || 0, inflight: promise });
  return promise;
}

async function fetchJson(url, { headers = {}, method = 'GET', body, timeoutMs = TIMEOUT_MS } = {}) {
  const res = await fetch(url, {
    method,
    headers,
    body,
    redirect: 'error',
    signal: AbortSignal.timeout(timeoutMs)
  });
  if (!res.ok) {
    const err = new Error(`HTTP ${res.status}`);
    err.httpStatus = res.status;
    throw err;
  }
  return res.json();
}

async function fetchText(url, { headers = {}, timeoutMs = TIMEOUT_MS } = {}) {
  const res = await fetch(url, {
    headers,
    redirect: 'error',
    signal: AbortSignal.timeout(timeoutMs)
  });
  if (!res.ok) {
    const err = new Error(`HTTP ${res.status}`);
    err.httpStatus = res.status;
    throw err;
  }
  return res.text();
}

function fetchPortainerJson(urlStr, headers = {}, timeoutMs = TIMEOUT_MS) {
  return new Promise((resolve, reject) => {
    let parsed;
    try {
      parsed = new URL(urlStr);
    } catch {
      return reject(new Error('Ugyldig Portainer-URL'));
    }
    const isHttps = parsed.protocol === 'https:';
    const lib = isHttps ? https : http;
    const req = lib.request(
      parsed,
      {
        method: 'GET',
        headers: { Accept: 'application/json', ...headers },
        agent: isHttps ? portainerHttpsAgent : undefined,
        timeout: timeoutMs
      },
      (res) => {
        const chunks = [];
        let total = 0;
        res.on('data', (c) => {
          total += c.length;
          if (total <= 2 * 1024 * 1024) chunks.push(c);
        });
        res.on('end', () => {
          if (res.statusCode < 200 || res.statusCode >= 300) {
            const err = new Error(`HTTP ${res.statusCode}`);
            err.httpStatus = res.statusCode;
            return reject(err);
          }
          try {
            resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
          } catch {
            reject(new Error('Ugyldig JSON'));
          }
        });
      }
    );
    req.on('timeout', () => {
      const err = new Error('Timeout');
      err.name = 'TimeoutError';
      req.destroy(err);
    });
    req.on('error', reject);
    req.end();
  });
}

// ---------- Oslo-tidshjelpere ----------
function osloParts(date = new Date()) {
  const fmt = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Europe/Oslo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    hour12: false
  });
  const parts = Object.create(null);
  for (const p of fmt.formatToParts(date)) {
    if (p.type !== 'literal') parts[p.type] = p.value;
  }
  const hour = Number(parts.hour) % 24;
  return {
    year: parts.year,
    month: parts.month,
    day: parts.day,
    dateKey: `${parts.year}-${parts.month}-${parts.day}`,
    hour
  };
}

function formatShortDay(isoDateKey, tomorrowKey) {
  if (isoDateKey === tomorrowKey) return 'I morgen';
  const d = new Date(`${isoDateKey}T12:00:00Z`);
  const names = ['Søndag', 'Mandag', 'Tirsdag', 'Onsdag', 'Torsdag', 'Fredag', 'Lørdag'];
  return names[d.getUTCDay()] || isoDateKey;
}

// ---------- 1. System (fra /proc + statfs) ----------
let prevCpu = null;

function readCpuSample() {
  const firstLine = fs.readFileSync('/proc/stat', 'utf8').split('\n')[0] || '';
  const nums = firstLine.trim().split(/\s+/).slice(1).map(Number);
  if (nums.length < 4 || nums.some(Number.isNaN)) return null;
  const idle = nums[3] + (nums[4] || 0);
  const total = nums.reduce((a, b) => a + b, 0);
  return { idle, total };
}

try {
  prevCpu = readCpuSample();
} catch {
  prevCpu = null;
}

function loadSystem() {
  const cores = os.cpus().length || 1;
  const loadParts = fs.readFileSync('/proc/loadavg', 'utf8').trim().split(/\s+/);
  const load1 = Number(loadParts[0]) || 0;

  let cpuPct = Math.min(100, Math.round((load1 / cores) * 100));
  try {
    const sample = readCpuSample();
    if (sample && prevCpu && sample.total > prevCpu.total) {
      const dTotal = sample.total - prevCpu.total;
      const dIdle = sample.idle - prevCpu.idle;
      cpuPct = Math.max(0, Math.min(100, Math.round(((dTotal - dIdle) / dTotal) * 100)));
    }
    if (sample) prevCpu = sample;
  } catch {
    // behold load-estimat
  }

  const memLines = fs.readFileSync('/proc/meminfo', 'utf8').split('\n');
  let memTotalKb = 0;
  let memAvailKb = 0;
  for (const line of memLines) {
    if (line.startsWith('MemTotal:')) memTotalKb = Number(line.split(/\s+/)[1]) || 0;
    else if (line.startsWith('MemAvailable:')) memAvailKb = Number(line.split(/\s+/)[1]) || 0;
  }
  const ramTotalGb = +(memTotalKb / (1024 * 1024)).toFixed(1);
  const ramUsedGb = +((memTotalKb - memAvailKb) / (1024 * 1024)).toFixed(1);
  const ramPct = memTotalKb > 0 ? Math.round(((memTotalKb - memAvailKb) / memTotalKb) * 100) : 0;

  const st = fs.statfsSync('/');
  const bsize = Number(st.bsize) || 4096;
  const blocks = Number(st.blocks) || 0;
  const bfree = Number(st.bfree) || 0;
  const bavail = Number(st.bavail) || 0;
  const usedBlocks = Math.max(0, blocks - bfree);
  const diskTotalGb = +((blocks * bsize) / (1024 ** 3)).toFixed(1);
  const diskUsedGb = +((usedBlocks * bsize) / (1024 ** 3)).toFixed(1);
  const denom = usedBlocks + bavail;
  const diskPct = denom > 0 ? Math.round((usedBlocks / denom) * 100) : 0;

  const upSec = Math.floor(Number(fs.readFileSync('/proc/uptime', 'utf8').trim().split(/\s+/)[0]) || 0);
  const upDays = Math.floor(upSec / 86400);
  const upHours = Math.floor((upSec % 86400) / 3600);
  const upMins = Math.floor((upSec % 3600) / 60);
  const uptimeText = upDays > 0 ? `${upDays}d ${upHours}t` : `${upHours}t ${upMins}m`;

  return {
    status: 'ok',
    label: 'oppe',
    cpuPct,
    cores,
    load1: +load1.toFixed(2),
    ramUsedGb,
    ramTotalGb,
    ramPct,
    diskUsedGb,
    diskTotalGb,
    diskPct,
    uptimeText
  };
}

// ---------- 2. Strømpris (hvakosterstrommen.no) ----------
function summarizeDayPrices(rawList, inclVat) {
  if (!Array.isArray(rawList) || rawList.length === 0) return null;
  const mult = inclVat ? 1.25 : 1;
  const byHour = new Map();
  for (const item of rawList) {
    if (typeof item?.NOK_per_kWh !== 'number' || typeof item?.time_start !== 'string') continue;
    const h = osloParts(new Date(item.time_start)).hour;
    if (!byHour.has(h)) byHour.set(h, +(item.NOK_per_kWh * mult).toFixed(2));
  }
  const clean = [];
  for (let h = 0; h < 24; h++) {
    if (byHour.has(h)) clean.push({ hour: h, price: byHour.get(h) });
  }
  if (clean.length === 0) return null;

  let min = clean[0];
  let max = clean[0];
  let sum = 0;
  for (const x of clean) {
    if (x.price < min.price) min = x;
    if (x.price > max.price) max = x;
    sum += x.price;
  }
  return { hours: clean, min, max, avg: +(sum / clean.length).toFixed(2) };
}

async function loadPowerPrice() {
  const zone = getEffectiveGeneral().priceZone;
  if (!zone) return { status: 'disabled', label: 'avslått' };
  const safeZone = /^NO[1-5]$/.test(zone) ? zone : 'NO1';
  const inclVat = safeZone !== 'NO4';

  const now = new Date();
  const today = osloParts(now);
  const tom = osloParts(new Date(now.getTime() + 24 * 60 * 60 * 1000));

  const todayUrl = `https://www.hvakosterstrommen.no/api/v1/prices/${today.year}/${today.month}-${today.day}_${safeZone}.json`;
  const tomUrl = `https://www.hvakosterstrommen.no/api/v1/prices/${tom.year}/${tom.month}-${tom.day}_${safeZone}.json`;

  const todayRaw = await fetchJson(todayUrl, { headers: { Accept: 'application/json' } });
  const todaySummary = summarizeDayPrices(todayRaw, inclVat);
  if (!todaySummary) throw new Error('Ingen prisdata');

  let tomorrowSummary = null;
  try {
    const tomRaw = await fetchJson(tomUrl, { headers: { Accept: 'application/json' } });
    tomorrowSummary = summarizeDayPrices(tomRaw, inclVat);
  } catch {
    tomorrowSummary = null;
  }

  const curEntry = todaySummary.hours.find((x) => x.hour === today.hour) || todaySummary.hours[0];
  const ttlMs = tomorrowSummary ? 60 * 60 * 1000 : 15 * 60 * 1000;

  return {
    status: 'ok',
    label: 'oppe',
    zone: safeZone,
    inclVat,
    dateKey: today.dateKey,
    currentHour: today.hour,
    currentPrice: curEntry ? curEntry.price : null,
    today: todaySummary,
    tomorrow: tomorrowSummary,
    __ttlMs: ttlMs
  };
}

// ---------- 3. Værmelding (MET/Yr) ----------
function mapWeatherSymbol(code) {
  const base = String(code || '').replace(/_(day|night|polartwilight)$/, '');
  if (base === 'clearsky') return { icon: '☀', text: 'Klarvær' };
  if (base === 'fair') return { icon: '☀', text: 'Lettskyet' };
  if (base === 'partlycloudy') return { icon: '☀☁', text: 'Delvis skyet' };
  if (base === 'cloudy') return { icon: '☁', text: 'Skyet' };
  if (base === 'fog') return { icon: '≈', text: 'Tåke' };
  if (base.includes('thunder')) return { icon: '⚡', text: 'Torden' };
  if (base.includes('snow')) return { icon: '❄', text: 'Snø' };
  if (base.includes('sleet')) return { icon: '❄☂', text: 'Sludd' };
  if (base.includes('rain')) return { icon: '☂', text: 'Regn' };
  return { icon: '☁', text: 'Skiftende' };
}

function compassDir(deg) {
  if (typeof deg !== 'number' || Number.isNaN(deg)) return '';
  const dirs = ['N', 'NØ', 'Ø', 'SØ', 'S', 'SV', 'V', 'NV'];
  return dirs[Math.round((((deg % 360) + 360) % 360) / 45) % 8];
}

async function loadWeather() {
  const g = getEffectiveGeneral();
  if (!g.weatherPlace || g.weatherLat === null || g.weatherLon === null) {
    return { status: 'unconfigured', label: 'ikke satt opp' };
  }

  const url = `https://api.met.no/weatherapi/locationforecast/2.0/compact?lat=${g.weatherLat.toFixed(2)}&lon=${g.weatherLon.toFixed(2)}`;
  const raw = await fetchJson(url, {
    headers: { 'User-Agent': MET_USER_AGENT, Accept: 'application/json' }
  });

  const series = raw?.properties?.timeseries;
  if (!Array.isArray(series) || series.length === 0) throw new Error('Tom værdata');

  const first = series[0];
  const inst = first?.data?.instant?.details || {};
  const next1 = first?.data?.next_1_hours || first?.data?.next_6_hours || {};
  const sym = mapWeatherSymbol(next1?.summary?.symbol_code);

  const nowBlock = {
    temp: typeof inst.air_temperature === 'number' ? Math.round(inst.air_temperature) : null,
    wind: typeof inst.wind_speed === 'number' ? Math.round(inst.wind_speed) : null,
    windDir: compassDir(inst.wind_from_direction),
    precip: typeof next1?.details?.precipitation_amount === 'number' ? +next1.details.precipitation_amount.toFixed(1) : 0,
    icon: sym.icon,
    text: sym.text
  };

  const nowMs = Date.now();
  const hours = [];
  for (const offsetH of [3, 6, 9, 12]) {
    const targetMs = nowMs + offsetH * 3600 * 1000;
    let best = null;
    let bestDiff = Infinity;
    for (const item of series) {
      const diff = Math.abs(Date.parse(item.time) - targetMs);
      if (diff < bestDiff) {
        bestDiff = diff;
        best = item;
      }
    }
    if (best) {
      const p = osloParts(new Date(best.time));
      const dInst = best.data?.instant?.details || {};
      const n1 = best.data?.next_1_hours || best.data?.next_6_hours || {};
      const s = mapWeatherSymbol(n1?.summary?.symbol_code);
      hours.push({
        time: `${String(p.hour).padStart(2, '0')}:00`,
        temp: typeof dInst.air_temperature === 'number' ? Math.round(dInst.air_temperature) : null,
        precip: typeof n1?.details?.precipitation_amount === 'number' ? +n1.details.precipitation_amount.toFixed(1) : 0,
        wind: typeof dInst.wind_speed === 'number' ? Math.round(dInst.wind_speed) : null,
        icon: s.icon
      });
    }
  }

  const todayKey = osloParts(new Date()).dateKey;
  const tomorrowKey = osloParts(new Date(Date.now() + 86400 * 1000)).dateKey;
  const dayBuckets = new Map();
  for (const item of series) {
    const p = osloParts(new Date(item.time));
    if (p.dateKey <= todayKey) continue;
    let bucket = dayBuckets.get(p.dateKey);
    if (!bucket) {
      if (dayBuckets.size >= 3) continue;
      bucket = { dateKey: p.dateKey, temps: [], winds: [], precip: 0, midSym: null, midDist: 99 };
      dayBuckets.set(p.dateKey, bucket);
    }
    const dInst = item.data?.instant?.details || {};
    if (typeof dInst.air_temperature === 'number') bucket.temps.push(dInst.air_temperature);
    if (typeof dInst.wind_speed === 'number') bucket.winds.push(dInst.wind_speed);
    const p1 = item.data?.next_1_hours?.details?.precipitation_amount;
    if (typeof p1 === 'number') bucket.precip += p1;
    const symCode = item.data?.next_6_hours?.summary?.symbol_code || item.data?.next_1_hours?.summary?.symbol_code;
    const dist = Math.abs(p.hour - 13);
    if (symCode && dist < bucket.midDist) {
      bucket.midDist = dist;
      bucket.midSym = symCode;
    }
  }

  const days = [];
  for (const b of dayBuckets.values()) {
    const s = mapWeatherSymbol(b.midSym);
    days.push({
      day: formatShortDay(b.dateKey, tomorrowKey),
      minTemp: b.temps.length ? Math.round(Math.min(...b.temps)) : null,
      maxTemp: b.temps.length ? Math.round(Math.max(...b.temps)) : null,
      precip: +b.precip.toFixed(1),
      wind: b.winds.length ? Math.round(Math.max(...b.winds)) : null,
      icon: s.icon,
      text: s.text
    });
  }

  return { status: 'ok', label: 'oppe', place: g.weatherPlace, now: nowBlock, hours, days };
}

// ---------- 4. Home Assistant ----------
async function loadHomeAssistant() {
  return getHomeAssistantWidget();
}

// ---------- 5. Plex ----------
async function loadPlex() {
  const svc = getEffectiveService('plex');
  if (!svc.enabled) return { status: 'disabled', label: 'avslått' };
  if (!svc.url || !svc.secret) return { status: 'unconfigured', label: 'ikke koblet' };

  const base = stripSlash(svc.url);
  const headers = { 'X-Plex-Token': svc.secret, Accept: 'application/json' };
  const [sessData, secData] = await Promise.all([
    fetchJson(`${base}/status/sessions`, { headers }),
    fetchJson(`${base}/library/sections`, { headers })
  ]);

  const rawSessions = sessData?.MediaContainer?.Metadata || [];
  const streams = rawSessions.slice(0, 3).map((m) => {
    const user = m?.User?.title || 'Bruker';
    const title = m?.type === 'episode'
      ? `${m.grandparentTitle || ''} S${String(m.parentIndex || 0).padStart(2, '0')}E${String(m.index || 0).padStart(2, '0')}`.trim()
      : (m?.title || 'Ukjent');
    const dur = Number(m?.duration) || 0;
    const off = Number(m?.viewOffset) || 0;
    const progressPct = dur > 0 ? Math.min(100, Math.round((off / dur) * 100)) : 0;
    return { user, title, progressPct };
  });

  const dirs = secData?.MediaContainer?.Directory || [];
  let movies = 0;
  let shows = 0;
  await Promise.all(
    dirs.slice(0, 6).map(async (d) => {
      if (d.type !== 'movie' && d.type !== 'show') return;
      try {
        const res = await fetchJson(
          `${base}/library/sections/${encodeURIComponent(d.key)}/all?X-Plex-Container-Start=0&X-Plex-Container-Size=0`,
          { headers }
        );
        const total = Number(res?.MediaContainer?.totalSize) || 0;
        if (d.type === 'movie') movies += total;
        if (d.type === 'show') shows += total;
      } catch {
        // hopp over seksjon
      }
    })
  );

  return { status: 'ok', label: 'oppe', activeStreams: rawSessions.length, streams, movies, shows };
}

// ---------- 6. Jellyfin ----------
async function loadJellyfin() {
  const svc = getEffectiveService('jellyfin');
  if (!svc.enabled) return { status: 'disabled', label: 'avslått' };
  if (!svc.url || !svc.secret) return { status: 'unconfigured', label: 'ikke koblet' };

  const base = stripSlash(svc.url);
  const headers = { Authorization: `MediaBrowser Token="${svc.secret}"`, Accept: 'application/json' };
  const [sessions, counts] = await Promise.all([
    fetchJson(`${base}/Sessions`, { headers }),
    fetchJson(`${base}/Items/Counts`, { headers })
  ]);

  const playing = (Array.isArray(sessions) ? sessions : []).filter((s) => s && s.NowPlayingItem);
  const streams = playing.slice(0, 3).map((s) => {
    const item = s.NowPlayingItem;
    const user = s.UserName || 'Bruker';
    const title = item.Type === 'Episode'
      ? `${item.SeriesName || ''} S${String(item.ParentIndexNumber || 0).padStart(2, '0')}E${String(item.IndexNumber || 0).padStart(2, '0')}`.trim()
      : (item.Name || 'Ukjent');
    const dur = Number(item.RunTimeTicks) || 0;
    const pos = Number(s.PlayState?.PositionTicks) || 0;
    const progressPct = dur > 0 ? Math.min(100, Math.round((pos / dur) * 100)) : 0;
    return { user, title, progressPct };
  });

  return {
    status: 'ok',
    label: 'oppe',
    activeStreams: playing.length,
    streams,
    movies: Number(counts?.MovieCount) || 0,
    series: Number(counts?.SeriesCount) || 0,
    episodes: Number(counts?.EpisodeCount) || 0
  };
}

// ---------- 7. Overseerr ----------
async function loadOverseerr() {
  const svc = getEffectiveService('overseerr');
  if (!svc.enabled) return { status: 'disabled', label: 'avslått' };
  if (!svc.url || !svc.secret) return { status: 'unconfigured', label: 'ikke koblet' };

  const base = stripSlash(svc.url);
  const headers = { 'X-Api-Key': svc.secret, Accept: 'application/json' };
  const [counts, recent] = await Promise.all([
    fetchJson(`${base}/api/v1/request/count`, { headers }),
    fetchJson(`${base}/api/v1/request?take=1&sort=added`, { headers }).catch(() => null)
  ]);

  let latestTitle = '';
  const firstReq = recent?.results?.[0];
  if (firstReq?.media) {
    latestTitle = firstReq.media.title || firstReq.media.name || `${firstReq.type || 'ønske'} #${firstReq.id}`;
  }

  return {
    status: 'ok',
    label: 'oppe',
    pending: Number(counts?.pending) || 0,
    approved: Number(counts?.approved) || 0,
    available: Number(counts?.available) || 0,
    latestTitle
  };
}

// ---------- 8. Sonarr ----------
async function loadSonarr() {
  const svc = getEffectiveService('sonarr');
  if (!svc.enabled) return { status: 'disabled', label: 'avslått' };
  if (!svc.url || !svc.secret) return { status: 'unconfigured', label: 'ikke koblet' };

  const base = stripSlash(svc.url);
  const headers = { 'X-Api-Key': svc.secret, Accept: 'application/json' };
  const start = new Date().toISOString();
  const end = new Date(Date.now() + 7 * 86400 * 1000).toISOString();

  const [series, queue, missing, calendar] = await Promise.all([
    fetchJson(`${base}/api/v3/series`, { headers }),
    fetchJson(`${base}/api/v3/queue?pageSize=1`, { headers }),
    fetchJson(`${base}/api/v3/wanted/missing?pageSize=1`, { headers }),
    fetchJson(`${base}/api/v3/calendar?start=${encodeURIComponent(start)}&end=${encodeURIComponent(end)}&includeSeries=true`, { headers })
  ]);

  const upcoming = (Array.isArray(calendar) ? calendar : []).slice(0, 4).map((ep) => ({
    title: `${ep.series?.title || 'Serie'} S${String(ep.seasonNumber || 0).padStart(2, '0')}E${String(ep.episodeNumber || 0).padStart(2, '0')}`,
    date: typeof ep.airDateUtc === 'string' ? ep.airDateUtc : ''
  }));

  return {
    status: 'ok',
    label: 'oppe',
    seriesCount: Array.isArray(series) ? series.length : 0,
    queueCount: Number(queue?.totalRecords) || 0,
    missingCount: Number(missing?.totalRecords) || 0,
    upcoming
  };
}

// ---------- 9. Radarr ----------
async function loadRadarr() {
  const svc = getEffectiveService('radarr');
  if (!svc.enabled) return { status: 'disabled', label: 'avslått' };
  if (!svc.url || !svc.secret) return { status: 'unconfigured', label: 'ikke koblet' };

  const base = stripSlash(svc.url);
  const headers = { 'X-Api-Key': svc.secret, Accept: 'application/json' };
  const start = new Date().toISOString();
  const end = new Date(Date.now() + 30 * 86400 * 1000).toISOString();

  const [movies, queue, calendar] = await Promise.all([
    fetchJson(`${base}/api/v3/movie`, { headers }),
    fetchJson(`${base}/api/v3/queue?pageSize=1`, { headers }),
    fetchJson(`${base}/api/v3/calendar?start=${encodeURIComponent(start)}&end=${encodeURIComponent(end)}`, { headers })
  ]);

  const list = Array.isArray(movies) ? movies : [];
  const missingCount = list.filter((m) => m && m.monitored && !m.hasFile).length;
  const upcoming = (Array.isArray(calendar) ? calendar : []).slice(0, 3).map((m) => ({
    title: m.title || 'Film',
    date: m.digitalRelease || m.physicalRelease || m.inCinemas || ''
  }));

  return {
    status: 'ok',
    label: 'oppe',
    moviesCount: list.length,
    queueCount: Number(queue?.totalRecords) || 0,
    missingCount,
    upcoming
  };
}

// ---------- 10. qBittorrent ----------
let qbitCookie = '';

async function qbitLogin(base, user, pass, timeoutMs = TIMEOUT_MS) {
  const body = new URLSearchParams({ username: user, password: pass }).toString();
  const res = await fetch(`${base}/api/v2/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body,
    redirect: 'error',
    signal: AbortSignal.timeout(timeoutMs)
  });
  const text = await res.text();
  if (!res.ok || !text.includes('Ok')) {
    const err = new Error('qBit login feilet');
    err.httpStatus = res.status === 200 ? 401 : res.status;
    throw err;
  }
  const sc = res.headers.get('set-cookie') || '';
  return sc.split(';')[0] || '';
}

async function loadQbittorrent() {
  const svc = getEffectiveService('qbittorrent');
  if (!svc.enabled) return { status: 'disabled', label: 'avslått' };
  if (!svc.url || !svc.user || !svc.secret) return { status: 'unconfigured', label: 'ikke koblet' };

  const base = stripSlash(svc.url);
  if (!qbitCookie) qbitCookie = await qbitLogin(base, svc.user, svc.secret);

  const tryFetch = async () => {
    const headers = { Cookie: qbitCookie, Accept: 'application/json' };
    const [info, torrents] = await Promise.all([
      fetchJson(`${base}/api/v2/transfer/info`, { headers }),
      fetchJson(`${base}/api/v2/torrents/info`, { headers })
    ]);
    return { info, torrents };
  };

  let data;
  try {
    data = await tryFetch();
  } catch {
    qbitCookie = await qbitLogin(base, svc.user, svc.secret);
    data = await tryFetch();
  }

  const list = Array.isArray(data.torrents) ? data.torrents : [];
  const dlStates = new Set(['downloading', 'forcedDL', 'metaDL', 'stalledDL', 'checkingDL', 'queuedDL']);
  const upStates = new Set(['uploading', 'forcedUP', 'stalledUP', 'queuedUP']);
  const leechingList = list.filter((t) => dlStates.has(t.state));
  const seedingCount = list.filter((t) => upStates.has(t.state)).length;

  const active = leechingList.slice(0, 3).map((t) => ({
    name: String(t.name || '').slice(0, 60),
    progressPct: Math.min(100, Math.max(0, Math.round((Number(t.progress) || 0) * 100))),
    etaSec: Number(t.eta) || 0
  }));

  return {
    status: 'ok',
    label: 'oppe',
    dlSpeedMBs: +((Number(data.info?.dl_info_speed) || 0) / (1024 * 1024)).toFixed(1),
    ulSpeedMBs: +((Number(data.info?.up_info_speed) || 0) / (1024 * 1024)).toFixed(1),
    leeching: leechingList.length,
    seeding: seedingCount,
    active
  };
}

// ---------- 11. Jackett ----------
async function loadJackett() {
  const svc = getEffectiveService('jackett');
  if (!svc.enabled) return { status: 'disabled', label: 'avslått' };
  if (!svc.url || !svc.secret) return { status: 'unconfigured', label: 'ikke koblet' };

  const base = stripSlash(svc.url);
  const xml = await fetchText(
    `${base}/api/v2.0/indexers/all/results/torznab/api?apikey=${encodeURIComponent(svc.secret)}&t=indexers&configured=true`
  );
  const matches = xml.match(/<indexer\b[^>]*configured="true"/gi) || [];
  return { status: 'ok', label: 'oppe', indexersOk: matches.length };
}

// ---------- 12. Portainer (kun read-only, egen https.Agent) ----------
let cachedEndpointId = '';

async function loadPortainer() {
  const svc = getEffectiveService('portainer');
  if (!svc.enabled) return { status: 'disabled', label: 'avslått' };
  if (!svc.url || !svc.secret) return { status: 'unconfigured', label: 'ikke koblet' };

  const base = stripSlash(svc.url);
  const headers = { 'X-API-Key': svc.secret };

  let eid = svc.endpointId || cachedEndpointId;
  if (!eid) {
    const endpoints = await fetchPortainerJson(`${base}/api/endpoints`, headers);
    if (!Array.isArray(endpoints) || endpoints.length === 0) throw new Error('Ingen endepunkter');
    eid = String(endpoints[0].Id);
    cachedEndpointId = eid;
  }

  const rawContainers = await fetchPortainerJson(
    `${base}/api/endpoints/${encodeURIComponent(eid)}/docker/containers/json?all=1`,
    headers
  );
  if (!Array.isArray(rawContainers)) throw new Error('Ugyldig containerliste');

  const ignoreList = String(svc.ignoreStopped || '')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);

  const containers = [];
  let running = 0;
  let stopped = 0;

  for (const c of rawContainers) {
    const rawName = Array.isArray(c.Names) && c.Names[0] ? c.Names[0].replace(/^\//, '') : 'unknown';
    const low = rawName.toLowerCase();
    const isRunning = c.State === 'running';
    if (!isRunning && ignoreList.some((pat) => low.includes(pat))) continue;
    if (isRunning) running++;
    else stopped++;
    containers.push({ name: rawName, running: isRunning });
  }

  containers.sort((a, b) => a.name.localeCompare(b.name));
  return { status: 'ok', label: 'oppe', running, stopped, total: containers.length, containers };
}

// ---------- 13. Optional Custom Service ----------
async function loadCustomService() {
  const svc = getEffectiveService('custom');
  if (!svc.enabled) return { status: 'disabled', label: 'avslått' };
  const name = svc.customName || 'Custom Service';
  if (!svc.url) return { status: 'unconfigured', label: 'ikke koblet', name };

  const base = stripSlash(svc.url);
  // Try /api/health or /api/chat?since=999999999 (if JSON includes numeric "online", display it)
  try {
    const data = await fetchJson(`${base}/api/chat?since=999999999`, {
      headers: { Accept: 'application/json' }
    });
    if (typeof data?.online === 'number') {
      return { status: 'ok', label: 'oppe', name, online: Math.max(0, data.online) };
    }
  } catch {
    // Fallback to /api/health or root HTTP check
  }
  const res = await fetch(`${base}/api/health`, {
    redirect: 'error',
    signal: AbortSignal.timeout(TIMEOUT_MS)
  }).catch(() => fetch(base, { redirect: 'error', signal: AbortSignal.timeout(TIMEOUT_MS) }));
  if (!res || !res.ok) throw new Error('Custom service down');
  return { status: 'ok', label: 'oppe', name, online: null };
}

// ---------- Test tilkobling for én tjeneste (Admin) ----------
function genericErrorReason(err) {
  if (err?.name === 'TimeoutError' || err?.name === 'AbortError') return 'Tidsavbrudd (5 s)';
  const st = err?.httpStatus;
  if (st === 401 || st === 403) return 'Avvist – sjekk nøkkel eller innlogging';
  if (st === 404) return 'Fant ikke endepunktet (404) – sjekk adressen';
  if (typeof st === 'number' && st >= 400) return `Tjenesten svarte med feilkode ${st}`;
  return 'Fikk ikke kontakt med tjenesten';
}

export async function testServiceConnection(key, override = {}) {
  if (!isKnownService(key)) {
    const err = new Error('Ukjent tjeneste');
    err.statusCode = 404;
    throw err;
  }

  const def = SERVICE_DEFS.find((d) => d.key === key);
  const saved = getEffectiveService(key);
  const url = override.url !== undefined && override.url !== ''
    ? validateHttpUrl(override.url, { required: true, label: 'Adresse' })
    : saved.url;

  if (!url) return { ok: false, reason: 'Mangler adresse (URL)' };

  const savedOrigin = getUrlOrigin(saved.url);
  const targetOrigin = getUrlOrigin(url);
  const sameOrigin = Boolean(savedOrigin) && targetOrigin === savedOrigin;
  const hasOverrideSecret = typeof override.secret === 'string' && override.secret.length > 0;

  let secret = '';
  if (def?.supportsSecret) {
    if (hasOverrideSecret) {
      secret = override.secret;
    } else if (override.secretAction === 'clear') {
      secret = '';
    } else if (sameOrigin) {
      secret = saved.secret;
    } else {
      // Aldri send lagret nøkkel til ny/endret origin!
      return { ok: false, reason: 'Oppgi nøkkel når du tester ny adresse' };
    }
  }

  const user = override.user !== undefined && override.user !== '' ? String(override.user).trim() : (saved.user || '');
  const endpointId = override.endpointId !== undefined && override.endpointId !== '' ? String(override.endpointId).trim() : (saved.endpointId || '');
  const base = stripSlash(url);

  try {
    if (key === 'ha') {
      if (!secret) return { ok: false, reason: 'Mangler token' };
      await fetchJson(`${base}/api/`, {
        headers: { Authorization: `Bearer ${secret}`, Accept: 'application/json' },
        timeoutMs: TEST_TIMEOUT_MS
      });
      return { ok: true, reason: 'Tilkobling OK' };
    }
    if (key === 'plex') {
      if (!secret) return { ok: false, reason: 'Mangler X-Plex-Token' };
      await fetchJson(`${base}/status/sessions`, {
        headers: { 'X-Plex-Token': secret, Accept: 'application/json' },
        timeoutMs: TEST_TIMEOUT_MS
      });
      return { ok: true, reason: 'Tilkobling OK' };
    }
    if (key === 'jellyfin') {
      if (!secret) return { ok: false, reason: 'Mangler API-nøkkel' };
      await fetchJson(`${base}/Items/Counts`, {
        headers: { Authorization: `MediaBrowser Token="${secret}"`, Accept: 'application/json' },
        timeoutMs: TEST_TIMEOUT_MS
      });
      return { ok: true, reason: 'Tilkobling OK' };
    }
    if (key === 'overseerr') {
      if (!secret) return { ok: false, reason: 'Mangler API-nøkkel' };
      await fetchJson(`${base}/api/v1/request/count`, {
        headers: { 'X-Api-Key': secret, Accept: 'application/json' },
        timeoutMs: TEST_TIMEOUT_MS
      });
      return { ok: true, reason: 'Tilkobling OK' };
    }
    if (key === 'sonarr') {
      if (!secret) return { ok: false, reason: 'Mangler API-nøkkel' };
      await fetchJson(`${base}/api/v3/system/status`, {
        headers: { 'X-Api-Key': secret, Accept: 'application/json' },
        timeoutMs: TEST_TIMEOUT_MS
      });
      return { ok: true, reason: 'Tilkobling OK' };
    }
    if (key === 'radarr') {
      if (!secret) return { ok: false, reason: 'Mangler API-nøkkel' };
      await fetchJson(`${base}/api/v3/system/status`, {
        headers: { 'X-Api-Key': secret, Accept: 'application/json' },
        timeoutMs: TEST_TIMEOUT_MS
      });
      return { ok: true, reason: 'Tilkobling OK' };
    }
    if (key === 'qbittorrent') {
      if (!user || !secret) return { ok: false, reason: 'Mangler brukernavn eller passord' };
      const sid = await qbitLogin(base, user, secret, TEST_TIMEOUT_MS);
      await fetchText(`${base}/api/v2/app/version`, {
        headers: { Cookie: sid },
        timeoutMs: TEST_TIMEOUT_MS
      });
      return { ok: true, reason: 'Tilkobling OK' };
    }
    if (key === 'jackett') {
      if (!secret) return { ok: false, reason: 'Mangler API-nøkkel' };
      await fetchText(
        `${base}/api/v2.0/indexers/all/results/torznab/api?apikey=${encodeURIComponent(secret)}&t=indexers&configured=true`,
        { timeoutMs: TEST_TIMEOUT_MS }
      );
      return { ok: true, reason: 'Tilkobling OK' };
    }
    if (key === 'portainer') {
      if (!secret) return { ok: false, reason: 'Mangler API-nøkkel' };
      const headers = { 'X-API-Key': secret };
      const target = endpointId
        ? `${base}/api/endpoints/${encodeURIComponent(endpointId)}/docker/containers/json?all=1`
        : `${base}/api/endpoints`;
      await fetchPortainerJson(target, headers, TEST_TIMEOUT_MS);
      return { ok: true, reason: 'Tilkobling OK' };
    }
    if (key === 'custom') {
      const res = await fetch(`${base}/api/health`, {
        redirect: 'error',
        signal: AbortSignal.timeout(TEST_TIMEOUT_MS)
      }).catch(() => fetch(base, { redirect: 'error', signal: AbortSignal.timeout(TEST_TIMEOUT_MS) }));
      if (!res || !res.ok) {
        const err = new Error('HTTP error');
        err.httpStatus = res?.status;
        throw err;
      }
      return { ok: true, reason: 'Tilkobling OK' };
    }
    return { ok: false, reason: 'Ukjent tjeneste' };
  } catch (err) {
    return { ok: false, reason: genericErrorReason(err) };
  }
}

// ---------- Demo-data for DEMO=1 (skjermbilder og forhåndsvisning) ----------
async function getDemoWidgets() {
  const todayPrices = [0.74, 0.68, 0.64, 0.62, 0.65, 0.79, 1.05, 1.38, 1.52, 1.34, 1.21, 1.16, 1.15, 1.18, 1.24, 1.41, 1.69, 1.84, 1.72, 1.48, 1.26, 1.08, 0.94, 0.82];
  const tomPrices = [0.69, 0.61, 0.56, 0.54, 0.58, 0.72, 0.98, 1.29, 1.44, 1.28, 1.12, 1.05, 1.01, 1.04, 1.11, 1.31, 1.56, 1.68, 1.59, 1.36, 1.15, 0.99, 0.86, 0.75];
  const makeDay = (arr) => {
    const hours = arr.map((price, hour) => ({ hour, price }));
    const min = hours.reduce((a, b) => (b.price < a.price ? b : a));
    const max = hours.reduce((a, b) => (b.price > a.price ? b : a));
    const avg = +(arr.reduce((a, b) => a + b, 0) / arr.length).toFixed(2);
    return { hours, min, max, avg };
  };
  const curH = osloParts().hour;
  const g = getEffectiveGeneral();
  const ha = await getHomeAssistantWidget();
  const customSvc = getEffectiveService('custom');

  return {
    fetchedAt: Date.now(),
    system: {
      status: 'ok',
      label: 'oppe',
      cpuPct: 18,
      cores: 8,
      load1: 0.42,
      ramUsedGb: 6.4,
      ramTotalGb: 16.0,
      ramPct: 40,
      diskUsedGb: 48.2,
      diskTotalGb: 120.0,
      diskPct: 40,
      uptimeText: '14d 6t'
    },
    power: g.priceZone
      ? {
          status: 'ok',
          label: 'oppe',
          zone: g.priceZone,
          inclVat: g.priceZone !== 'NO4',
          dateKey: osloParts().dateKey,
          currentHour: curH,
          currentPrice: todayPrices[curH] ?? 1.18,
          today: makeDay(todayPrices),
          tomorrow: makeDay(tomPrices)
        }
      : { status: 'disabled', label: 'avslått' },
    weather: g.weatherPlace
      ? {
          status: 'ok',
          label: 'oppe',
          place: g.weatherPlace,
          now: { temp: 4, wind: 4, windDir: 'NW', precip: 0, icon: '☀☁', text: 'Partly cloudy' },
          hours: [
            { time: '15:00', temp: 4, precip: 0, wind: 4, icon: '☀☁' },
            { time: '18:00', temp: 2, precip: 0, wind: 3, icon: '☁' },
            { time: '21:00', temp: 0, precip: 0.4, wind: 4, icon: '☂' },
            { time: '00:00', temp: -1, precip: 0, wind: 2, icon: '☁' }
          ],
          days: [
            { day: 'Tomorrow', minTemp: -2, maxTemp: 3, precip: 1.2, wind: 5, icon: '❄', text: 'Light snow' },
            { day: 'Saturday', minTemp: -4, maxTemp: 1, precip: 0, wind: 2, icon: '☀', text: 'Clear sky' },
            { day: 'Sunday', minTemp: -1, maxTemp: 4, precip: 0.6, wind: 4, icon: '☀☁', text: 'Partly cloudy' }
          ]
        }
      : { status: 'unconfigured', label: 'ikke satt opp' },
    ha,
    plex: {
      status: 'ok',
      label: 'oppe',
      activeStreams: 1,
      streams: [{ user: 'Alex', title: 'Sci-Fi Show S02E04', progressPct: 65 }],
      movies: 420,
      shows: 64
    },
    jellyfin: {
      status: 'ok',
      label: 'oppe',
      activeStreams: 1,
      streams: [{ user: 'Guest', title: 'Animated Series S01E08', progressPct: 40 }],
      movies: 420,
      series: 64,
      episodes: 1840
    },
    overseerr: {
      status: 'ok',
      label: 'oppe',
      pending: 2,
      approved: 5,
      available: 84,
      latestTitle: 'Space Odyssey (2025)'
    },
    sonarr: {
      status: 'ok',
      label: 'oppe',
      seriesCount: 64,
      queueCount: 1,
      missingCount: 3,
      upcoming: [
        { title: 'Sci-Fi Show S02E05', date: new Date(Date.now() + 86400_000).toISOString() },
        { title: 'Mystery Drama S03E02', date: new Date(Date.now() + 2 * 86400_000).toISOString() }
      ]
    },
    radarr: {
      status: 'ok',
      label: 'oppe',
      moviesCount: 420,
      queueCount: 1,
      missingCount: 2,
      upcoming: [
        { title: 'Space Odyssey (2025)', date: new Date(Date.now() + 4 * 86400_000).toISOString() }
      ]
    },
    qbittorrent: {
      status: 'ok',
      label: 'oppe',
      dlSpeedMBs: 38.4,
      ulSpeedMBs: 5.2,
      leeching: 2,
      seeding: 12,
      active: [
        { name: 'Linux-Distro-24.04-LTS.iso', progressPct: 78, etaSec: 120 },
        { name: 'Open-Movie-4K-CreativeCommons.mkv', progressPct: 42, etaSec: 540 }
      ]
    },
    jackett: { status: 'ok', label: 'oppe', indexersOk: 6 },
    portainer: {
      status: 'ok',
      label: 'oppe',
      running: 9,
      stopped: 0,
      total: 9,
      containers: [
        { name: 'dashboard', running: true },
        { name: 'jackett', running: true },
        { name: 'jellyfin', running: true },
        { name: 'overseerr', running: true },
        { name: 'plex', running: true },
        { name: 'portainer', running: true },
        { name: 'qbittorrent', running: true },
        { name: 'radarr', running: true },
        { name: 'sonarr', running: true }
      ]
    },
    custom: customSvc.enabled
      ? { status: 'ok', label: 'oppe', name: customSvc.customName || 'Game Hub', online: 3 }
      : { status: 'disabled', label: 'avslått' }
  };
}

// ---------- Samlet dashboard-payload ----------
export async function getAllWidgets({ force = false } = {}) {
  if (isDemoMode()) {
    return getDemoWidgets();
  }
  const now = Date.now();
  const allowForce = force && (now - lastForcedRefresh > 10000);
  if (allowForce) lastForcedRefresh = now;

  const todayKey = osloParts().dateKey;
  const cachedPower = cache.get('power');
  const powerDayChanged = Boolean(cachedPower?.value?.dateKey && cachedPower.value.dateKey !== todayKey);

  const [
    system,
    power,
    weather,
    ha,
    plex,
    jellyfin,
    overseerr,
    sonarr,
    radarr,
    qbittorrent,
    jackett,
    portainer,
    custom
  ] = await Promise.all([
    cached('system', SYSTEM_TTL_MS, async () => loadSystem(), { force: allowForce }),
    cached('power', 15 * 60 * 1000, loadPowerPrice, { force: powerDayChanged }),
    cached('weather', WEATHER_TTL_MS, loadWeather, { force: false }),
    cached('ha', SERVICE_TTL_MS, loadHomeAssistant, { force: allowForce }),
    cached('plex', SERVICE_TTL_MS, loadPlex, { force: allowForce }),
    cached('jellyfin', SERVICE_TTL_MS, loadJellyfin, { force: allowForce }),
    cached('overseerr', SERVICE_TTL_MS, loadOverseerr, { force: allowForce }),
    cached('sonarr', SERVICE_TTL_MS, loadSonarr, { force: allowForce }),
    cached('radarr', SERVICE_TTL_MS, loadRadarr, { force: allowForce }),
    cached('qbittorrent', SERVICE_TTL_MS, loadQbittorrent, { force: allowForce }),
    cached('jackett', SERVICE_TTL_MS, loadJackett, { force: allowForce }),
    cached('portainer', SERVICE_TTL_MS, loadPortainer, { force: allowForce }),
    cached('custom', SERVICE_TTL_MS, loadCustomService, { force: allowForce })
  ]);

  return {
    fetchedAt: Date.now(),
    system,
    power,
    weather,
    ha,
    plex,
    jellyfin,
    overseerr,
    sonarr,
    radarr,
    qbittorrent,
    jackett,
    portainer,
    custom
  };
}
