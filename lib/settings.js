import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR } from './auth.js';

const SETTINGS_FILE = path.join(DATA_DIR, 'settings.json');
const CTRL_RE = /[\u0000-\u001f\u007f]/;
const HOST_RE = /^[a-z0-9.-]{0,120}$/i;
const PROMPT_HOST_RE = /^[a-z0-9._-]{1,32}$/i;
const ENDPOINT_RE = /^[0-9a-z_-]{0,24}$/i;
const IGNORE_RE = /^[a-z0-9._,\s-]{0,200}$/i;
const PRICE_ZONES = new Set(['', 'NO1', 'NO2', 'NO3', 'NO4', 'NO5']);
const LANGUAGES = new Set(['no', 'en']);

export const SERVICE_DEFS = [
  { key: 'ha', label: 'Home Assistant', envUrl: 'HA_URL', envSecret: 'HA_TOKEN', secretLabel: 'Long-Lived Token', supportsSecret: true },
  { key: 'plex', label: 'Plex', envUrl: 'PLEX_URL', envSecret: 'PLEX_TOKEN', secretLabel: 'X-Plex-Token', supportsSecret: true },
  { key: 'jellyfin', label: 'Jellyfin', envUrl: 'JELLYFIN_URL', envSecret: 'JELLYFIN_API_KEY', secretLabel: 'API Key', supportsSecret: true },
  { key: 'overseerr', label: 'Overseerr', envUrl: 'OVERSEERR_URL', envSecret: 'OVERSEERR_API_KEY', secretLabel: 'API Key', supportsSecret: true },
  { key: 'sonarr', label: 'Sonarr', envUrl: 'SONARR_URL', envSecret: 'SONARR_API_KEY', secretLabel: 'API Key', supportsSecret: true },
  { key: 'radarr', label: 'Radarr', envUrl: 'RADARR_URL', envSecret: 'RADARR_API_KEY', secretLabel: 'API Key', supportsSecret: true },
  { key: 'qbittorrent', label: 'qBittorrent', envUrl: 'QBIT_URL', envUser: 'QBIT_USER', envSecret: 'QBIT_PASS', secretLabel: 'Password', supportsSecret: true, hasUser: true },
  { key: 'jackett', label: 'Jackett', envUrl: 'JACKETT_URL', envSecret: 'JACKETT_API_KEY', secretLabel: 'API Key', supportsSecret: true },
  { key: 'portainer', label: 'Portainer', envUrl: 'PORTAINER_URL', envSecret: 'PORTAINER_API_KEY', envEndpoint: 'PORTAINER_ENDPOINT_ID', envIgnore: 'IGNORE_STOPPED_CONTAINERS', secretLabel: 'API Key', supportsSecret: true, hasEndpointId: true, hasIgnoreStopped: true },
  { key: 'custom', label: 'Custom Service', envUrl: 'CUSTOM_SERVICE_URL', envName: 'CUSTOM_SERVICE_NAME', secretLabel: '', supportsSecret: false, hasCustomName: true, defaultEnabled: false }
];

const SERVICE_MAP = new Map(SERVICE_DEFS.map((d) => [d.key, d]));

export function isDemoMode() {
  return process.env.DEMO === '1' || process.env.DEMO === 'true';
}

function httpError(statusCode, message) {
  const err = new Error(message);
  err.statusCode = statusCode;
  return err;
}

function envStr(key, fallback = '') {
  const v = process.env[key];
  return typeof v === 'string' && v.trim() ? v.trim() : fallback;
}

export function auditLog(username, action, meta = {}) {
  const safeUser = String(username || 'unknown').replace(/[^a-z0-9._-]/gi, '');
  const parts = [`[audit] user=${safeUser}`, `action=${action}`];
  for (const [k, v] of Object.entries(meta)) {
    const cleanVal = String(v).replace(/[^a-z0-9._,:/-]/gi, '');
    parts.push(`${k}=${cleanVal}`);
  }
  console.log(parts.join(' '));
}

export function getUrlOrigin(u) {
  if (typeof u !== 'string' || !u.trim()) return '';
  try {
    return new URL(u.trim()).origin;
  } catch {
    return '';
  }
}

export function validateHttpUrl(value, { required = false, label = 'URL' } = {}) {
  if (value === undefined || value === null || value === '') {
    if (required) throw httpError(400, `${label} is required`);
    return '';
  }
  if (typeof value !== 'string') {
    throw httpError(400, `${label} must be text`);
  }
  const trimmed = value.trim();
  if (!trimmed) {
    if (required) throw httpError(400, `${label} is required`);
    return '';
  }
  if (trimmed.length > 512) {
    throw httpError(400, `${label} is too long (max 512 chars)`);
  }
  if (CTRL_RE.test(trimmed) || /\s/.test(trimmed)) {
    throw httpError(400, `${label} contains invalid characters or whitespace`);
  }
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw httpError(400, `${label} must be a valid http:// or https:// URL`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw httpError(400, `${label} must use http:// or https://`);
  }
  if (!parsed.hostname) {
    throw httpError(400, `${label} is missing a hostname`);
  }
  if (parsed.username || parsed.password) {
    throw httpError(400, `${label} cannot include credentials`);
  }
  return trimmed.replace(/\/+$/, '');
}

function validateCoord(val, min, max, label) {
  if (val === undefined || val === null || val === '') return null;
  const num = Number(val);
  if (!Number.isFinite(num) || num < min || num > max) {
    throw httpError(400, `${label} must be between ${min} and ${max}`);
  }
  return Math.round(num * 100) / 100;
}

function defaultStoredSettings() {
  const services = {};
  for (const def of SERVICE_DEFS) {
    services[def.key] = {};
  }
  return { version: 1, general: {}, services };
}

function writeAtomic(data) {
  fs.mkdirSync(path.dirname(SETTINGS_FILE), { recursive: true, mode: 0o700 });
  const tmp = `${SETTINGS_FILE}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n', { mode: 0o600 });
  fs.chmodSync(tmp, 0o600);
  fs.renameSync(tmp, SETTINGS_FILE);
}

let store = null;

function loadRawSettings() {
  if (store) return store;
  try {
    const raw = JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf8'));
    if (raw && typeof raw === 'object') {
      const base = defaultStoredSettings();
      if (raw.general && typeof raw.general === 'object') {
        base.general = { ...raw.general };
      }
      if (raw.services && typeof raw.services === 'object') {
        for (const def of SERVICE_DEFS) {
          const s = raw.services[def.key];
          if (s && typeof s === 'object') {
            base.services[def.key] = { ...s };
          }
        }
      }
      store = base;
      return store;
    }
  } catch {
    // No settings.json yet
  }
  store = defaultStoredSettings();
  return store;
}

export function getEffectiveGeneral() {
  const g = loadRawSettings().general || {};
  const demo = isDemoMode();

  const envLatRaw = envStr('WEATHER_LAT', '');
  const envLonRaw = envStr('WEATHER_LON', '');
  const envLat = envLatRaw !== '' && Number.isFinite(Number(envLatRaw)) ? Math.round(Number(envLatRaw) * 100) / 100 : null;
  const envLon = envLonRaw !== '' && Number.isFinite(Number(envLonRaw)) ? Math.round(Number(envLonRaw) * 100) / 100 : null;

  const siteTitle = typeof g.siteTitle === 'string' && g.siteTitle.trim()
    ? g.siteTitle.trim()
    : envStr('SITE_TITLE', demo ? 'Homelab Startpage (Demo)' : 'Homelab Startpage');

  const promptHost = typeof g.promptHost === 'string' && PROMPT_HOST_RE.test(g.promptHost)
    ? g.promptHost
    : envStr('PROMPT_HOST', 'homelab');

  const lanHost = typeof g.lanHost === 'string' && HOST_RE.test(g.lanHost)
    ? g.lanHost
    : envStr('LAN_HOST', demo ? '192.168.1.10' : '');

  const tsHost = typeof g.tsHost === 'string' && HOST_RE.test(g.tsHost)
    ? g.tsHost
    : envStr('TS_HOST', demo ? '100.64.0.10' : '');

  const weatherPlace = g.weatherPlace !== undefined
    ? String(g.weatherPlace || '')
    : envStr('WEATHER_PLACE', demo ? 'Demo City' : '');

  const weatherLat = g.weatherLat !== undefined ? g.weatherLat : (demo ? 59.91 : envLat);
  const weatherLon = g.weatherLon !== undefined ? g.weatherLon : (demo ? 10.75 : envLon);

  const envZone = envStr('PRICE_ZONE', demo ? 'NO1' : '').toUpperCase();
  const priceZone = g.priceZone !== undefined && PRICE_ZONES.has(g.priceZone)
    ? g.priceZone
    : (PRICE_ZONES.has(envZone) ? envZone : '');

  const refreshSec = Number.isInteger(g.refreshSec) && g.refreshSec >= 10 && g.refreshSec <= 300
    ? g.refreshSec
    : 30;

  const envLang = envStr('LANGUAGE', 'en').toLowerCase();
  const language = LANGUAGES.has(g.language)
    ? g.language
    : (LANGUAGES.has(envLang) ? envLang : 'en');

  return {
    siteTitle,
    promptHost,
    lanHost,
    tsHost,
    weatherPlace,
    weatherLat,
    weatherLon,
    priceZone,
    refreshSec,
    language
  };
}

export function getEffectiveService(key) {
  const def = SERVICE_MAP.get(key);
  if (!def) return null;
  const saved = loadRawSettings().services?.[key] || {};
  const demo = isDemoMode();

  const envUrl = def.envUrl ? envStr(def.envUrl, '') : '';
  const url = saved.url !== undefined ? String(saved.url || '') : envUrl;

  let enabled;
  if (typeof saved.enabled === 'boolean') {
    enabled = saved.enabled;
  } else if (def.defaultEnabled === false) {
    enabled = Boolean(url) || demo;
  } else {
    enabled = true;
  }

  let secret = '';
  let secretSource = 'none';
  if (def.supportsSecret) {
    if (typeof saved.secret === 'string' && saved.secret.length > 0) {
      secret = saved.secret;
      secretSource = 'settings';
    } else if (saved.secret === null) {
      secret = '';
      secretSource = 'none';
    } else if (def.envSecret) {
      const envVal = envStr(def.envSecret);
      if (envVal) {
        secret = envVal;
        secretSource = 'env';
      }
    }
  }

  const out = {
    key: def.key,
    label: def.label,
    enabled,
    url: url.replace(/\/+$/, ''),
    secret,
    secretSource
  };

  if (def.hasUser) {
    const envUser = def.envUser ? envStr(def.envUser) : '';
    out.user = saved.user !== undefined ? String(saved.user || '') : envUser;
  }
  if (def.hasEndpointId) {
    const envEp = def.envEndpoint ? envStr(def.envEndpoint) : '';
    out.endpointId = saved.endpointId !== undefined ? String(saved.endpointId || '') : envEp;
  }
  if (def.hasIgnoreStopped) {
    const envIgn = def.envIgnore ? envStr(def.envIgnore) : '';
    out.ignoreStopped = saved.ignoreStopped !== undefined ? String(saved.ignoreStopped || '') : envIgn;
  }
  if (def.hasCustomName) {
    const envName = def.envName ? envStr(def.envName) : '';
    out.customName = saved.customName !== undefined
      ? String(saved.customName || '')
      : (envName || (demo ? 'Game Hub' : 'Custom Service'));
  }
  return out;
}

export function getPublicUiConfig() {
  const general = getEffectiveGeneral();
  const enabledServices = {};
  for (const def of SERVICE_DEFS) {
    enabledServices[def.key] = getEffectiveService(def.key).enabled;
  }
  return {
    siteTitle: general.siteTitle,
    promptHost: general.promptHost,
    lanHost: general.lanHost,
    tsHost: general.tsHost,
    refreshSec: general.refreshSec,
    language: general.language,
    demo: isDemoMode(),
    enabledServices
  };
}

// Never returns saved secrets to the browser – only hasSecret + secretSource!
export function getAdminSettingsForClient(activeSessions = 1) {
  const general = getEffectiveGeneral();
  const services = SERVICE_DEFS.map((def) => {
    const eff = getEffectiveService(def.key);
    const saved = loadRawSettings().services?.[def.key] || {};
    const entry = {
      key: def.key,
      label: def.label,
      enabled: eff.enabled,
      url: eff.url,
      urlSource: saved.url !== undefined ? 'settings' : (eff.url ? 'env' : 'none'),
      supportsSecret: def.supportsSecret,
      secretLabel: def.secretLabel,
      hasSecret: def.supportsSecret ? Boolean(eff.secret) : false,
      secretSource: def.supportsSecret ? eff.secretSource : 'none'
    };
    if (def.hasUser) entry.user = eff.user || '';
    if (def.hasEndpointId) entry.endpointId = eff.endpointId || '';
    if (def.hasIgnoreStopped) entry.ignoreStopped = eff.ignoreStopped || '';
    if (def.hasCustomName) entry.customName = eff.customName || '';
    return entry;
  });

  return { general, services, activeSessions };
}

export function updateGeneralSettings(input, username) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw httpError(400, 'Invalid settings payload');
  }
  const raw = loadRawSettings();
  const next = { ...raw.general };
  const changed = [];

  if (input.siteTitle !== undefined) {
    if (typeof input.siteTitle !== 'string') throw httpError(400, 'Page title must be text');
    const t = input.siteTitle.trim();
    if (!t || t.length > 48 || CTRL_RE.test(t)) throw httpError(400, 'Page title must be 1–48 chars');
    next.siteTitle = t;
    changed.push('siteTitle');
  }
  if (input.promptHost !== undefined) {
    if (typeof input.promptHost !== 'string') throw httpError(400, 'Hostname must be text');
    const h = input.promptHost.trim();
    if (!PROMPT_HOST_RE.test(h)) throw httpError(400, 'Hostname must be 1–32 chars (a-z, 0-9, ., _, -)');
    next.promptHost = h;
    changed.push('promptHost');
  }
  if (input.lanHost !== undefined) {
    if (typeof input.lanHost !== 'string') throw httpError(400, 'LAN host must be text');
    const h = input.lanHost.trim();
    if (!HOST_RE.test(h)) throw httpError(400, 'Invalid LAN host');
    next.lanHost = h;
    changed.push('lanHost');
  }
  if (input.tsHost !== undefined) {
    if (typeof input.tsHost !== 'string') throw httpError(400, 'Tailscale host must be text');
    const h = input.tsHost.trim();
    if (!HOST_RE.test(h)) throw httpError(400, 'Invalid Tailscale host');
    next.tsHost = h;
    changed.push('tsHost');
  }
  if (input.weatherPlace !== undefined) {
    if (typeof input.weatherPlace !== 'string') throw httpError(400, 'Location name must be text');
    const p = input.weatherPlace.trim();
    if (p.length > 48 || CTRL_RE.test(p)) throw httpError(400, 'Location name max 48 chars');
    next.weatherPlace = p;
    changed.push('weatherPlace');
  }
  if (input.weatherLat !== undefined) {
    next.weatherLat = validateCoord(input.weatherLat, -90, 90, 'Latitude');
    changed.push('weatherLat');
  }
  if (input.weatherLon !== undefined) {
    next.weatherLon = validateCoord(input.weatherLon, -180, 180, 'Longitude');
    changed.push('weatherLon');
  }
  if (input.priceZone !== undefined) {
    const z = typeof input.priceZone === 'string' ? input.priceZone.trim().toUpperCase() : '';
    if (!PRICE_ZONES.has(z)) throw httpError(400, 'Price zone must be NO1–NO5 or empty');
    next.priceZone = z;
    changed.push('priceZone');
  }
  if (input.refreshSec !== undefined) {
    const n = Number(input.refreshSec);
    if (!Number.isInteger(n) || n < 10 || n > 300) {
      throw httpError(400, 'Refresh interval must be 10–300 seconds');
    }
    next.refreshSec = n;
    changed.push('refreshSec');
  }
  if (input.language !== undefined) {
    if (typeof input.language !== 'string' || !LANGUAGES.has(input.language)) {
      throw httpError(400, 'Language must be "en" or "no"');
    }
    next.language = input.language;
    changed.push('language');
  }

  raw.general = next;
  writeAtomic(raw);
  auditLog(username, 'update_general', { fields: changed.join(',') || 'none' });
  return getEffectiveGeneral();
}

export function updateServiceSettings(key, input, username) {
  const def = SERVICE_MAP.get(key);
  if (!def) throw httpError(404, 'Unknown service');
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw httpError(400, 'Invalid service payload');
  }

  const raw = loadRawSettings();
  const prevEff = getEffectiveService(key);
  const prevOrigin = getUrlOrigin(prevEff.url);
  const prev = raw.services[key] || {};
  const next = { ...prev };
  let secretActionLog = 'unchanged';

  if (input.enabled !== undefined) {
    if (typeof input.enabled !== 'boolean') throw httpError(400, 'enabled must be boolean');
    next.enabled = input.enabled;
  }

  let originChanged = false;
  if (input.url !== undefined) {
    const cleanUrl = validateHttpUrl(input.url, { required: false, label: `${def.label} URL` });
    const newOrigin = getUrlOrigin(cleanUrl);
    originChanged = newOrigin !== prevOrigin;
    next.url = cleanUrl;
  }

  if (def.hasUser && input.user !== undefined) {
    if (typeof input.user !== 'string') throw httpError(400, 'Username must be text');
    const u = input.user.trim();
    if (u.length > 64 || CTRL_RE.test(u)) throw httpError(400, 'Username max 64 chars');
    next.user = u;
  }

  if (def.hasEndpointId && input.endpointId !== undefined) {
    if (typeof input.endpointId !== 'string') throw httpError(400, 'Endpoint ID must be text');
    const ep = input.endpointId.trim();
    if (!ENDPOINT_RE.test(ep)) throw httpError(400, 'Invalid Endpoint ID');
    next.endpointId = ep;
  }

  if (def.hasIgnoreStopped && input.ignoreStopped !== undefined) {
    if (typeof input.ignoreStopped !== 'string') throw httpError(400, 'Invalid ignoreStopped');
    const ign = input.ignoreStopped.trim();
    if (!IGNORE_RE.test(ign)) throw httpError(400, 'Invalid container names in ignoreStopped');
    next.ignoreStopped = ign;
  }

  if (def.hasCustomName && input.customName !== undefined) {
    if (typeof input.customName !== 'string') throw httpError(400, 'Display name must be text');
    const cn = input.customName.trim();
    if (cn.length > 36 || CTRL_RE.test(cn)) throw httpError(400, 'Display name max 36 chars');
    next.customName = cn;
  }

  if (def.supportsSecret) {
    if (input.secretAction === 'clear') {
      next.secret = null;
      secretActionLog = 'cleared';
    } else if (typeof input.secret === 'string' && input.secret.length > 0) {
      if (input.secret.length > 512 || CTRL_RE.test(input.secret)) {
        throw httpError(400, 'Invalid or too long secret (max 512 chars)');
      }
      next.secret = input.secret;
      secretActionLog = 'updated';
    } else if (originChanged && prevEff.secret) {
      // Origin-binding: never send a saved secret (settings/.env) to a new origin
      next.secret = null;
      secretActionLog = 'cleared_origin_change';
    }
  }

  raw.services[key] = next;
  writeAtomic(raw);
  auditLog(username, 'update_service', {
    service: key,
    enabled: getEffectiveService(key).enabled,
    url_set: Boolean(next.url),
    secret: secretActionLog
  });
  return getEffectiveService(key);
}

// Export WITHOUT secrets
export function getExportableSettings() {
  const general = getEffectiveGeneral();
  const services = {};
  for (const def of SERVICE_DEFS) {
    const eff = getEffectiveService(def.key);
    const item = { enabled: eff.enabled, url: eff.url };
    if (def.hasUser) item.user = eff.user || '';
    if (def.hasEndpointId) item.endpointId = eff.endpointId || '';
    if (def.hasIgnoreStopped) item.ignoreStopped = eff.ignoreStopped || '';
    if (def.hasCustomName) item.customName = eff.customName || '';
    services[def.key] = item;
  }
  return { general, services };
}

// Import settings (always ignores any secret fields in the imported JSON)
export function importSettingsWithoutSecrets(data, username) {
  if (!data || typeof data !== 'object') return;
  if (data.general && typeof data.general === 'object') {
    updateGeneralSettings(data.general, username);
  }
  if (data.services && typeof data.services === 'object') {
    for (const def of SERVICE_DEFS) {
      const s = data.services[def.key];
      if (!s || typeof s !== 'object') continue;
      const safeInput = {};
      if (typeof s.enabled === 'boolean') safeInput.enabled = s.enabled;
      if (typeof s.url === 'string') safeInput.url = s.url;
      if (def.hasUser && typeof s.user === 'string') safeInput.user = s.user;
      if (def.hasEndpointId && typeof s.endpointId === 'string') safeInput.endpointId = s.endpointId;
      if (def.hasIgnoreStopped && typeof s.ignoreStopped === 'string') safeInput.ignoreStopped = s.ignoreStopped;
      if (def.hasCustomName && typeof s.customName === 'string') safeInput.customName = s.customName;
      updateServiceSettings(def.key, safeInput, username);
    }
  }
}

export function isKnownService(key) {
  return SERVICE_MAP.has(key);
}
