import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR } from './auth.js';
import { isSecureRequest, parseCookies, safeEqual } from './security.js';
import { auditLog, getEffectiveService, isDemoMode } from './settings.js';

const PANEL_CONFIG_FILE = path.join(DATA_DIR, 'panel.json');
const PANEL_SESSIONS_FILE = path.join(DATA_DIR, 'panel-sessions.json');
export const PANEL_COOKIE = 'startside_panel';

const PANEL_TTL_MS = 365 * 24 * 60 * 60 * 1000;
const PAIR_TTL_MS = 10 * 60 * 1000;
const MAX_PANEL_SESSIONS = 30;
const MAX_PENDING_PAIRS = 20;
const MAX_TILES = 60;
const MAX_SECTIONS = 6;
const TIMEOUT_MS = 4500;
const STATE_CACHE_MS = 2000;

const PAIR_RATE_WINDOW_MS = 15 * 60 * 1000;
const PAIR_RATE_LOCK_MS = 15 * 60 * 1000;
const PAIR_RATE_MAX = 5;

const ALARM_RATE_WINDOW_MS = 5 * 60 * 1000;
const ALARM_RATE_LOCK_MS = 15 * 60 * 1000;
const ALARM_RATE_MAX = 5;

const CTRL_RE = /[\u0000-\u001f\u007f]/;
const ID_RE = /^[a-z0-9_-]{1,32}$/i;
const SECTION_ID_RE = /^[a-z0-9_-]{1,24}$/i;
const ALARM_CODE_RE = /^\d{4,8}$/;
const PAIR_CODE_RE = /^\d{8}$/;

const DOMAIN_FOR_TYPE = {
  alarm: 'alarm_control_panel',
  lock: 'lock',
  light: 'light',
  all_lights_off: 'all',
  input_boolean: 'input_boolean',
  button: 'button',
  script: 'script',
  media_player: 'media_player'
};

const VALID_TYPES = new Set(Object.keys(DOMAIN_FOR_TYPE));

function httpError(statusCode, message) {
  const err = new Error(message);
  err.statusCode = statusCode;
  return err;
}

function sha256Hex(str) {
  return crypto.createHash('sha256').update(str, 'utf8').digest('hex');
}

function stripSlash(url) {
  return String(url || '').replace(/\/+$/, '');
}

function writeJsonAtomic(filePath, data) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true, mode: 0o700 });
  const tmp = `${filePath}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n', { mode: 0o600 });
  fs.chmodSync(tmp, 0o600);
  fs.renameSync(tmp, filePath);
}

// ---------- LAN / Private IP restriction ----------
export function isAllowedPanelIp(rawIp, allowTailscale = false) {
  if (typeof rawIp !== 'string' || !rawIp.trim()) return false;
  const ip = rawIp.trim().replace(/^::ffff:/i, '').toLowerCase();
  if (ip === '::1' || ip === 'localhost') return true;
  if (ip.startsWith('fe80:') || ip.startsWith('fc') || ip.startsWith('fd')) return true;

  const m = ip.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!m) return false;
  const o = m.slice(1).map(Number);
  if (o.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return false;

  // Loopback 127.0.0.0/8
  if (o[0] === 127) return true;
  // RFC 1918 private LAN ranges
  if (o[0] === 10) return true;
  if (o[0] === 172 && o[1] >= 16 && o[1] <= 31) return true;
  if (o[0] === 192 && o[1] === 168) return true;
  // Optional Tailscale CGNAT 100.64.0.0/10
  if (allowTailscale && o[0] === 100 && o[1] >= 64 && o[1] <= 127) return true;

  return false;
}

// ---------- Panel configuration (/data/panel.json) ----------
function defaultPanelConfig() {
  return {
    version: 1,
    title: 'Wall Panel',
    allowTailscale: false,
    sections: [
      { id: 'main', label: 'Hallway' },
      { id: 'lounge', label: 'Kitchen' }
    ],
    tiles: []
  };
}

function validateEntityForType(type, entityId) {
  if (type === 'all_lights_off') return 'all';
  if (typeof entityId !== 'string') throw httpError(400, 'Entity ID is required');
  const trimmed = entityId.trim();
  const domain = DOMAIN_FOR_TYPE[type];
  const re = new RegExp(`^${domain}\\.[a-z0-9_]{1,80}$`);
  if (!re.test(trimmed)) {
    throw httpError(400, `Entity ID must start with ${domain}.`);
  }
  return trimmed;
}

function validateText(val, { min = 1, max = 40, label = 'Field' } = {}) {
  if (typeof val !== 'string') throw httpError(400, `${label} must be text`);
  const t = val.trim();
  if (CTRL_RE.test(t)) throw httpError(400, `${label} contains invalid characters`);
  if (t.length < min || t.length > max) {
    throw httpError(400, `${label} must be ${min}-${max} chars`);
  }
  return t;
}

function sanitizePanelConfig(raw, { strict = false } = {}) {
  const base = defaultPanelConfig();
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    if (strict) throw httpError(400, 'Invalid panel config');
    return base;
  }

  let title = base.title;
  if (raw.title !== undefined) {
    if (strict) title = validateText(raw.title, { min: 1, max: 40, label: 'Panel title' });
    else if (typeof raw.title === 'string' && raw.title.trim()) title = raw.title.trim().slice(0, 40);
  }

  const allowTailscale = typeof raw.allowTailscale === 'boolean' ? raw.allowTailscale : false;

  let sections = base.sections;
  if (Array.isArray(raw.sections) && raw.sections.length > 0) {
    if (strict && raw.sections.length > MAX_SECTIONS) {
      throw httpError(400, `Max ${MAX_SECTIONS} sections allowed`);
    }
    const cleanSections = [];
    const seenSec = new Set();
    for (const s of raw.sections.slice(0, MAX_SECTIONS)) {
      if (!s || typeof s !== 'object') {
        if (strict) throw httpError(400, 'Invalid section');
        continue;
      }
      const sid = typeof s.id === 'string' && SECTION_ID_RE.test(s.id) ? s.id : '';
      if (!sid || seenSec.has(sid)) {
        if (strict) throw httpError(400, 'Invalid or duplicate section ID');
        continue;
      }
      seenSec.add(sid);
      const slabel = strict
        ? validateText(s.label, { min: 1, max: 32, label: 'Section label' })
        : (typeof s.label === 'string' && s.label.trim() ? s.label.trim().slice(0, 32) : sid);
      cleanSections.push({ id: sid, label: slabel });
    }
    if (cleanSections.length > 0) sections = cleanSections;
  }

  const validSectionIds = new Set(sections.map((s) => s.id));
  const defaultSecId = sections[0].id;

  const tiles = [];
  if (Array.isArray(raw.tiles)) {
    if (strict && raw.tiles.length > MAX_TILES) {
      throw httpError(400, `Max ${MAX_TILES} tiles allowed`);
    }
    const seenTileIds = new Set();
    for (const item of raw.tiles.slice(0, MAX_TILES)) {
      if (!item || typeof item !== 'object') {
        if (strict) throw httpError(400, 'Invalid tile');
        continue;
      }
      const type = typeof item.type === 'string' ? item.type : '';
      if (!VALID_TYPES.has(type)) {
        if (strict) throw httpError(400, `Invalid tile type: ${type}`);
        continue;
      }
      let entityId;
      try {
        entityId = validateEntityForType(type, item.entityId);
      } catch (err) {
        if (strict) throw err;
        continue;
      }
      let name;
      try {
        name = validateText(item.name, { min: 1, max: 40, label: 'Tile name' });
      } catch (err) {
        if (strict) throw err;
        continue;
      }
      let id = typeof item.id === 'string' && ID_RE.test(item.id)
        ? item.id
        : `tile_${crypto.randomBytes(5).toString('hex')}`;
      while (seenTileIds.has(id)) {
        id = `tile_${crypto.randomBytes(5).toString('hex')}`;
      }
      seenTileIds.add(id);

      let icon = '';
      if (typeof item.icon === 'string') {
        const cleanIco = item.icon.trim();
        if (strict && (cleanIco.length > 4 || CTRL_RE.test(cleanIco))) {
          throw httpError(400, 'Icon must be max 4 chars');
        }
        icon = CTRL_RE.test(cleanIco) ? '' : cleanIco.slice(0, 4);
      }

      const sec = typeof item.section === 'string' && validSectionIds.has(item.section)
        ? item.section
        : defaultSecId;
      const confirm = Boolean(item.confirm);

      tiles.push({ id, section: sec, type, name, entityId, icon, confirm });
    }
  }

  return { version: 1, title, allowTailscale, sections, tiles };
}

let cachedPanelConfig = null;

export function loadPanelConfig() {
  if (cachedPanelConfig) return structuredClone(cachedPanelConfig);
  try {
    const raw = JSON.parse(fs.readFileSync(PANEL_CONFIG_FILE, 'utf8'));
    cachedPanelConfig = sanitizePanelConfig(raw, { strict: false });
    return structuredClone(cachedPanelConfig);
  } catch {
    cachedPanelConfig = defaultPanelConfig();
    try {
      writeJsonAtomic(PANEL_CONFIG_FILE, cachedPanelConfig);
    } catch (err) {
      console.error('[panel] Could not write default panel.json:', err.message);
    }
    return structuredClone(cachedPanelConfig);
  }
}

export function savePanelConfig(input, username) {
  const clean = sanitizePanelConfig(input, { strict: true });
  writeJsonAtomic(PANEL_CONFIG_FILE, clean);
  cachedPanelConfig = clean;
  invalidatePanelStateCache();
  auditLog(username, 'update_panel_config', {
    tiles: clean.tiles.length,
    allowTailscale: clean.allowTailscale
  });
  return structuredClone(clean);
}

// ---------- Pairing codes (one-time 8-digit, 10 min) & Panel sessions ----------
const pendingPairs = new Map(); // codeHash -> { id, name, expiresAt }
const panelSessions = new Map(); // tokenHash -> { id, name, tokenHash, csrfToken, createdAt, expiresAt, lastSeenAt, lastIp }
let lastSessionFlush = 0;

function loadPanelSessionsFromDisk() {
  panelSessions.clear();
  try {
    const raw = JSON.parse(fs.readFileSync(PANEL_SESSIONS_FILE, 'utf8'));
    const list = Array.isArray(raw?.panels) ? raw.panels : [];
    const now = Date.now();
    for (const s of list) {
      if (
        s &&
        typeof s.id === 'string' && ID_RE.test(s.id) &&
        typeof s.name === 'string' &&
        typeof s.tokenHash === 'string' && /^[0-9a-f]{64}$/.test(s.tokenHash) &&
        typeof s.csrfToken === 'string' && /^[0-9a-f]{64}$/.test(s.csrfToken) &&
        typeof s.expiresAt === 'number' && s.expiresAt > now
      ) {
        panelSessions.set(s.tokenHash, s);
      }
    }
  } catch {
    // First boot
  }
}

function savePanelSessionsToDisk() {
  const now = Date.now();
  const out = [];
  for (const [h, s] of panelSessions.entries()) {
    if (s.expiresAt <= now) panelSessions.delete(h);
    else out.push(s);
  }
  try {
    writeJsonAtomic(PANEL_SESSIONS_FILE, { panels: out });
    lastSessionFlush = now;
  } catch (err) {
    console.error('[panel] Could not save panel sessions:', err.message);
  }
}

loadPanelSessionsFromDisk();

function prunePendingPairs(now = Date.now()) {
  for (const [h, p] of pendingPairs.entries()) {
    if (p.expiresAt <= now) pendingPairs.delete(h);
  }
}

export function createPairingCode(name, adminUser) {
  const cleanName = validateText(name, { min: 1, max: 40, label: 'Panel name' });
  const now = Date.now();
  prunePendingPairs(now);
  while (pendingPairs.size >= MAX_PENDING_PAIRS) {
    const oldest = pendingPairs.keys().next().value;
    if (!oldest) break;
    pendingPairs.delete(oldest);
  }
  const code = String(crypto.randomInt(0, 100000000)).padStart(8, '0');
  const codeHash = sha256Hex(code);
  const entry = {
    id: `pair_${crypto.randomBytes(5).toString('hex')}`,
    name: cleanName,
    expiresAt: now + PAIR_TTL_MS
  };
  pendingPairs.set(codeHash, entry);
  auditLog(adminUser, 'panel_pair_created', { id: entry.id });
  return { code, id: entry.id, name: entry.name, expiresAt: entry.expiresAt };
}

export function listPairedPanels() {
  const now = Date.now();
  prunePendingPairs(now);
  const panels = [];
  for (const [h, s] of panelSessions.entries()) {
    if (s.expiresAt <= now) {
      panelSessions.delete(h);
      continue;
    }
    panels.push({
      id: s.id,
      name: s.name,
      createdAt: s.createdAt,
      lastSeenAt: s.lastSeenAt,
      lastIp: s.lastIp,
      expiresAt: s.expiresAt
    });
  }
  const pending = [];
  for (const p of pendingPairs.values()) {
    pending.push({ id: p.id, name: p.name, expiresAt: p.expiresAt });
  }
  return { devices: panels, pending };
}

export function revokePairedPanel(panelId, adminUser) {
  if (typeof panelId !== 'string' || !ID_RE.test(panelId)) {
    throw httpError(400, 'Invalid panel ID');
  }
  let removed = false;
  for (const [h, s] of panelSessions.entries()) {
    if (s.id === panelId) {
      panelSessions.delete(h);
      removed = true;
      break;
    }
  }
  if (!removed) {
    for (const [h, p] of pendingPairs.entries()) {
      if (p.id === panelId) {
        pendingPairs.delete(h);
        removed = true;
        break;
      }
    }
  }
  if (!removed) throw httpError(404, 'Panel not found');
  savePanelSessionsToDisk();
  auditLog(adminUser, 'panel_revoked', { id: panelId });
  return listPairedPanels();
}

// ---------- Pairing rate-limit (5 fails / 15 min per IP) ----------
const pairRateMap = new Map();

function checkLimiter(map, key, windowMs) {
  const now = Date.now();
  const rec = map.get(key);
  if (!rec) return { allowed: true };
  if (rec.lockedUntil > now) {
    return { allowed: false, retryAfterSec: Math.max(1, Math.ceil((rec.lockedUntil - now) / 1000)) };
  }
  rec.fails = rec.fails.filter((t) => now - t < windowMs);
  if (rec.fails.length === 0) map.delete(key);
  return { allowed: true };
}

function recordLimiterFailure(map, key, windowMs, lockMs, maxAttempts) {
  const now = Date.now();
  if (map.size > 1000) {
    for (const [k, r] of map.entries()) {
      if (r.lockedUntil <= now && r.fails.every((t) => now - t >= windowMs)) map.delete(k);
    }
  }
  let rec = map.get(key);
  if (!rec) {
    rec = { fails: [], lockedUntil: 0 };
    map.set(key, rec);
  }
  rec.fails = rec.fails.filter((t) => now - t < windowMs);
  rec.fails.push(now);
  if (rec.fails.length >= maxAttempts) {
    rec.lockedUntil = now + lockMs;
    rec.fails = [];
  }
}

export function checkPairRateLimit(ip) {
  return checkLimiter(pairRateMap, ip, PAIR_RATE_WINDOW_MS);
}

export function claimPairingCode(code, ip) {
  const now = Date.now();
  prunePendingPairs(now);
  const cleanCode = typeof code === 'string' ? code.replace(/\s+/g, '') : '';
  if (!PAIR_CODE_RE.test(cleanCode)) {
    recordLimiterFailure(pairRateMap, ip, PAIR_RATE_WINDOW_MS, PAIR_RATE_LOCK_MS, PAIR_RATE_MAX);
    return { ok: false };
  }

  const candidateHash = sha256Hex(cleanCode);
  let matchedKey = null;
  for (const h of pendingPairs.keys()) {
    if (safeEqual(h, candidateHash)) {
      matchedKey = h;
      break;
    }
  }

  if (!matchedKey) {
    recordLimiterFailure(pairRateMap, ip, PAIR_RATE_WINDOW_MS, PAIR_RATE_LOCK_MS, PAIR_RATE_MAX);
    return { ok: false };
  }

  const entry = pendingPairs.get(matchedKey);
  pendingPairs.delete(matchedKey);
  pairRateMap.delete(ip);

  // Prune expired / enforce max panel sessions
  for (const [h, s] of panelSessions.entries()) {
    if (s.expiresAt <= now) panelSessions.delete(h);
  }
  while (panelSessions.size >= MAX_PANEL_SESSIONS) {
    const oldest = panelSessions.keys().next().value;
    if (!oldest) break;
    panelSessions.delete(oldest);
  }

  const rawToken = crypto.randomBytes(32).toString('hex');
  const tokenHash = sha256Hex(rawToken);
  const csrfToken = crypto.randomBytes(32).toString('hex');
  const panelSession = {
    id: `pnl_${crypto.randomBytes(5).toString('hex')}`,
    name: entry.name,
    tokenHash,
    csrfToken,
    createdAt: now,
    expiresAt: now + PANEL_TTL_MS,
    lastSeenAt: now,
    lastIp: ip
  };
  panelSessions.set(tokenHash, panelSession);
  savePanelSessionsToDisk();
  auditLog(`panel:${panelSession.id}`, 'panel_paired', { ip });
  return { ok: true, rawToken, session: panelSession };
}

export function getPanelSessionFromRequest(req, ip) {
  const cookies = parseCookies(req);
  const rawToken = cookies[PANEL_COOKIE];
  if (typeof rawToken !== 'string' || !/^[0-9a-f]{64}$/.test(rawToken)) {
    return null;
  }
  const tokenHash = sha256Hex(rawToken);
  const session = panelSessions.get(tokenHash);
  if (!session) return null;

  const now = Date.now();
  if (session.expiresAt <= now) {
    panelSessions.delete(tokenHash);
    savePanelSessionsToDisk();
    return null;
  }
  session.lastSeenAt = now;
  if (ip) session.lastIp = ip;
  if (now - lastSessionFlush > 60000) {
    savePanelSessionsToDisk();
  }
  return session;
}

export function setPanelCookie(res, rawToken, req) {
  const maxAge = Math.floor(PANEL_TTL_MS / 1000);
  const parts = [
    `${PANEL_COOKIE}=${rawToken}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Strict',
    `Max-Age=${maxAge}`
  ];
  if (isSecureRequest(req)) parts.push('Secure');
  res.setHeader('Set-Cookie', parts.join('; '));
}

export function clearPanelCookie(res, req) {
  const parts = [
    `${PANEL_COOKIE}=`,
    'Path=/',
    'HttpOnly',
    'SameSite=Strict',
    'Max-Age=0'
  ];
  if (isSecureRequest(req)) parts.push('Secure');
  res.setHeader('Set-Cookie', parts.join('; '));
}

export function destroyPanelSession(panelSession) {
  if (!panelSession || !panelSession.tokenHash) return false;
  const removed = panelSessions.delete(panelSession.tokenHash);
  if (removed) {
    savePanelSessionsToDisk();
    auditLog(`panel:${panelSession.name || 'unknown'}`, 'panel_unpaired', { id: panelSession.id || '' });
  }
  return removed;
}

// ---------- Alarm code rate-limit (5 fails / 5 min per panel -> 15 min lock) ----------
const alarmRateMap = new Map();

export function checkAlarmRateLimit(rateKey) {
  return checkLimiter(alarmRateMap, rateKey, ALARM_RATE_WINDOW_MS);
}

// ---------- Demo state for DEMO=1 ----------
const demoPanelConfig = {
  version: 1,
  title: 'Wall Panel (Demo)',
  allowTailscale: false,
  sections: [
    { id: 'main', label: 'Hallway' },
    { id: 'lounge', label: 'Kitchen / Lounge' }
  ],
  tiles: [
    { id: 'demo_alarm', section: 'main', type: 'alarm', name: 'Alarm', entityId: 'alarm_control_panel.home', icon: '!', confirm: false },
    { id: 'demo_lock', section: 'main', type: 'lock', name: 'Unlock EV Charger', entityId: 'lock.ev_charger_cable', icon: '⚡', confirm: true },
    { id: 'demo_all_off', section: 'main', type: 'all_lights_off', name: 'All Lights Off', entityId: 'all', icon: '○', confirm: true },
    { id: 'demo_away', section: 'main', type: 'input_boolean', name: 'Away Mode', entityId: 'input_boolean.away_mode', icon: '→', confirm: false },
    { id: 'demo_lounge_light', section: 'lounge', type: 'light', name: 'Lounge Light', entityId: 'light.lounge', icon: '☀', confirm: false },
    { id: 'demo_vac', section: 'lounge', type: 'button', name: 'Start Vacuum', entityId: 'button.vacuum_clean_floor', icon: '◎', confirm: true },
    { id: 'demo_fire', section: 'lounge', type: 'input_boolean', name: 'Fireplace Mode', entityId: 'input_boolean.fireplace_mode', icon: '▲', confirm: false },
    { id: 'demo_media', section: 'lounge', type: 'media_player', name: 'Lounge Speaker', entityId: 'media_player.lounge', icon: '♪', confirm: false },
    { id: 'demo_s1', section: 'lounge', type: 'script', name: 'Lounge Music', entityId: 'script.lounge_music', icon: '♪', confirm: false },
    { id: 'demo_s2', section: 'lounge', type: 'script', name: 'Synthwave Playlist', entityId: 'script.synthwave_playlist', icon: '♪', confirm: false },
    { id: 'demo_r1', section: 'lounge', type: 'script', name: 'Radio 1', entityId: 'script.radio_1', icon: '◉', confirm: false },
    { id: 'demo_r2', section: 'lounge', type: 'script', name: 'Radio 2', entityId: 'script.radio_2', icon: '◉', confirm: false },
    { id: 'demo_r3', section: 'lounge', type: 'script', name: 'Radio 3', entityId: 'script.radio_3', icon: '◉', confirm: false },
    { id: 'demo_r4', section: 'lounge', type: 'script', name: 'Radio 4', entityId: 'script.radio_4', icon: '◉', confirm: false },
    { id: 'demo_stop', section: 'lounge', type: 'script', name: 'Stop Media', entityId: 'script.stop_lounge_media', icon: '■', confirm: false }
  ]
};

const demoState = {
  alarm: 'disarmed',
  lock: 'locked',
  away: 'off',
  loungeLight: 'on',
  loungeBrightness: 180,
  fireplace: 'off',
  mediaState: 'playing',
  mediaTitle: 'Sunset Drive',
  mediaArtist: 'Demo Artist',
  mediaVolume: 0.45,
  lightsOn: 4
};

function getEffectivePanelConfig() {
  if (isDemoMode()) return demoPanelConfig;
  return loadPanelConfig();
}

// ---------- Home Assistant state cache & calls ----------
let stateCache = { expiresAt: 0, states: null, ok: false };

export function invalidatePanelStateCache() {
  stateCache = { expiresAt: 0, states: null, ok: false };
}

async function fetchHaAllStatesCached() {
  const now = Date.now();
  if (stateCache.states && stateCache.expiresAt > now) {
    return stateCache.states;
  }
  const svc = getEffectiveService('ha');
  if (!svc?.enabled || !svc?.url || !svc?.secret) {
    return null;
  }
  const res = await fetch(`${stripSlash(svc.url)}/api/states`, {
    headers: { Authorization: `Bearer ${svc.secret}`, Accept: 'application/json' },
    redirect: 'error',
    signal: AbortSignal.timeout(TIMEOUT_MS)
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const list = await res.json();
  if (!Array.isArray(list)) throw new Error('Invalid HA response');
  stateCache = { expiresAt: Date.now() + STATE_CACHE_MS, states: list, ok: true };
  return list;
}

async function fetchHaEntityState(entityId) {
  const svc = getEffectiveService('ha');
  if (!svc?.enabled || !svc?.url || !svc?.secret) return null;
  try {
    const res = await fetch(`${stripSlash(svc.url)}/api/states/${encodeURIComponent(entityId)}`, {
      headers: { Authorization: `Bearer ${svc.secret}`, Accept: 'application/json' },
      redirect: 'error',
      signal: AbortSignal.timeout(TIMEOUT_MS)
    });
    if (res.ok) {
      const obj = await res.json();
      if (obj && typeof obj.state === 'string') return obj.state;
    }
  } catch {
    // fall back to full state list below
  }
  invalidatePanelStateCache();
  const all = await fetchHaAllStatesCached().catch(() => null);
  const found = Array.isArray(all) ? all.find((s) => s && s.entity_id === entityId) : null;
  return found ? String(found.state || '') : null;
}

export async function getPanelHaEntities() {
  if (isDemoMode()) {
    return {
      alarm_control_panel: [{ entityId: 'alarm_control_panel.home', name: 'Home Alarm' }],
      lock: [{ entityId: 'lock.ev_charger_cable', name: 'EV Charger Cable Lock' }],
      light: [{ entityId: 'light.lounge', name: 'Lounge Light' }],
      input_boolean: [
        { entityId: 'input_boolean.away_mode', name: 'Away Mode' },
        { entityId: 'input_boolean.fireplace_mode', name: 'Fireplace Mode' }
      ],
      button: [{ entityId: 'button.vacuum_clean_floor', name: 'Vacuum Full Clean' }],
      script: [
        { entityId: 'script.lounge_music', name: 'Lounge Music' },
        { entityId: 'script.stop_lounge_media', name: 'Stop Media' }
      ],
      media_player: [{ entityId: 'media_player.lounge', name: 'Lounge Speaker' }]
    };
  }
  const grouped = {
    alarm_control_panel: [],
    lock: [],
    light: [],
    input_boolean: [],
    button: [],
    script: [],
    media_player: []
  };
  let states;
  try {
    states = await fetchHaAllStatesCached();
  } catch {
    return grouped;
  }
  if (!states) return grouped;

  for (const s of states) {
    const id = String(s?.entity_id || '');
    const dot = id.indexOf('.');
    if (dot <= 0) continue;
    const dom = id.slice(0, dot);
    if (!Object.prototype.hasOwnProperty.call(grouped, dom)) continue;
    const name = String(s.attributes?.friendly_name || id).slice(0, 48);
    grouped[dom].push({ entityId: id, name });
  }
  for (const dom of Object.keys(grouped)) {
    grouped[dom].sort((a, b) => a.name.localeCompare(b.name));
  }
  return grouped;
}

export async function getPanelStatePayload(actor) {
  const cfg = getEffectivePanelConfig();
  if (isDemoMode()) {
    const tiles = cfg.tiles.map((t) => {
      if (t.type === 'alarm') return { ...t, state: demoState.alarm, codeArmRequired: true };
      if (t.type === 'lock') return { ...t, state: demoState.lock };
      if (t.type === 'all_lights_off') return { ...t, state: demoState.lightsOn > 0 ? 'on' : 'off', lightsOn: demoState.lightsOn, lightsTotal: 12 };
      if (t.type === 'input_boolean') return { ...t, state: t.id === 'demo_away' ? demoState.away : demoState.fireplace };
      if (t.type === 'light') return { ...t, state: demoState.loungeLight, brightness: demoState.loungeBrightness };
      if (t.type === 'media_player') {
        return {
          ...t,
          state: demoState.mediaState,
          mediaTitle: demoState.mediaTitle,
          mediaArtist: demoState.mediaArtist,
          source: 'Demo',
          volumeLevel: demoState.mediaVolume
        };
      }
      return { ...t, state: 'idle' };
    });
    return {
      ok: true,
      haConnected: true,
      panelName: actor.label,
      title: cfg.title,
      sections: cfg.sections,
      tiles,
      serverTime: Date.now()
    };
  }

  let states = null;
  let haConnected = false;
  try {
    states = await fetchHaAllStatesCached();
    haConnected = Array.isArray(states);
  } catch {
    haConnected = false;
  }

  const byId = new Map();
  let lightsOn = 0;
  let lightsTotal = 0;
  if (Array.isArray(states)) {
    for (const s of states) {
      if (!s || typeof s.entity_id !== 'string') continue;
      byId.set(s.entity_id, s);
      if (s.entity_id.startsWith('light.') && s.state !== 'unavailable' && s.state !== 'unknown') {
        lightsTotal++;
        if (s.state === 'on') lightsOn++;
      }
    }
  }

  const tiles = cfg.tiles.map((t) => {
    if (t.type === 'all_lights_off') {
      return {
        ...t,
        state: haConnected ? (lightsOn > 0 ? 'on' : 'off') : 'unavailable',
        lightsOn,
        lightsTotal
      };
    }
    const e = byId.get(t.entityId);
    if (!e) {
      return { ...t, state: 'unavailable' };
    }
    const attrs = e.attributes || {};
    if (t.type === 'alarm') {
      return {
        ...t,
        state: String(e.state || 'unknown'),
        codeArmRequired: attrs.code_arm_required !== false
      };
    }
    if (t.type === 'light') {
      const br = typeof attrs.brightness === 'number' ? Math.max(0, Math.min(255, Math.round(attrs.brightness))) : null;
      return { ...t, state: String(e.state || 'off'), brightness: br };
    }
    if (t.type === 'media_player') {
      const vol = typeof attrs.volume_level === 'number' ? Math.max(0, Math.min(1, +attrs.volume_level.toFixed(2))) : null;
      return {
        ...t,
        state: String(e.state || 'idle'),
        mediaTitle: typeof attrs.media_title === 'string' ? attrs.media_title.slice(0, 64) : '',
        mediaArtist: typeof attrs.media_artist === 'string' ? attrs.media_artist.slice(0, 48) : '',
        source: typeof attrs.source === 'string' ? attrs.source.slice(0, 32) : '',
        volumeLevel: vol
      };
    }
    return { ...t, state: String(e.state || 'unknown') };
  });

  return {
    ok: true,
    haConnected,
    panelName: actor.label,
    title: cfg.title,
    sections: cfg.sections,
    tiles,
    serverTime: Date.now()
  };
}

// ---------- Strict allowlisted action executor ----------
async function callHaService(domain, service, payload) {
  const svc = getEffectiveService('ha');
  if (!svc?.enabled || !svc?.url || !svc?.secret) {
    throw httpError(503, 'Home Assistant er ikke koblet');
  }
  let res;
  try {
    res = await fetch(`${stripSlash(svc.url)}/api/services/${domain}/${service}`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${svc.secret}`,
        'Content-Type': 'application/json',
        Accept: 'application/json'
      },
      body: JSON.stringify(payload),
      redirect: 'error',
      signal: AbortSignal.timeout(TIMEOUT_MS)
    });
  } catch {
    throw httpError(502, 'Fikk ikke kontakt med Home Assistant');
  }
  return res;
}

export async function executePanelAction(body, actor) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw httpError(400, 'Ugyldig forespørsel');
  }
  const tileId = typeof body.tileId === 'string' ? body.tileId.trim() : '';
  const action = typeof body.action === 'string' ? body.action.trim() : '';
  if (!ID_RE.test(tileId)) throw httpError(400, 'Ugyldig flis-ID');

  const cfg = getEffectivePanelConfig();
  const tile = cfg.tiles.find((t) => t.id === tileId);
  if (!tile) throw httpError(404, 'Flisen finnes ikke i panel.json');

  // --- ALARM ---
  if (tile.type === 'alarm') {
    const allowedAlarm = {
      arm_away: 'alarm_arm_away',
      arm_home: 'alarm_arm_home',
      arm_night: 'alarm_arm_night',
      disarm: 'alarm_disarm'
    };
    const haService = allowedAlarm[action];
    if (!haService) throw httpError(400, 'Ugyldig alarm-handling');

    const rl = checkAlarmRateLimit(actor.rateKey);
    if (!rl.allowed) {
      const err = httpError(429, 'For mange feilforsøk på alarmkode. Prøv igjen senere.');
      err.retryAfterSec = rl.retryAfterSec;
      throw err;
    }

    const code = typeof body.code === 'string' ? body.code.trim() : '';
    if (!ALARM_CODE_RE.test(code)) {
      throw httpError(400, 'Alarmkoden må være 4–8 siffer');
    }

    if (isDemoMode()) {
      if (code !== '1234') {
        recordLimiterFailure(alarmRateMap, actor.rateKey, ALARM_RATE_WINDOW_MS, ALARM_RATE_LOCK_MS, ALARM_RATE_MAX);
        auditLog(actor.auditName, `alarm_${action}`, { ok: false });
        throw httpError(403, 'Feil kode');
      }
      alarmRateMap.delete(actor.rateKey);
      demoState.alarm = action === 'disarm' ? 'disarmed' : (action === 'arm_away' ? 'armed_away' : action === 'arm_home' ? 'armed_home' : 'armed_night');
      auditLog(actor.auditName, `alarm_${action}`, { ok: true });
      return getPanelStatePayload(actor);
    }

    const expectedStates = {
      arm_away: new Set(['armed_away', 'arming', 'pending']),
      arm_home: new Set(['armed_home', 'arming', 'pending']),
      arm_night: new Set(['armed_night', 'arming', 'pending']),
      disarm: new Set(['disarmed'])
    }[action];

    const prevState = await fetchHaEntityState(tile.entityId);

    const res = await callHaService('alarm_control_panel', haService, {
      entity_id: tile.entityId,
      code
    });

    let confirmed = false;
    if (res.ok) {
      // HA/Alarmo returnerer ofte HTTP 200 med [] ved feil PIN – avgjør suksess KUN ved faktisk tilstandsendring!
      const bodyList = await res.json().catch(() => null);
      if (Array.isArray(bodyList)) {
        const changed = bodyList.find((s) => s && s.entity_id === tile.entityId);
        if (changed && expectedStates.has(String(changed.state || ''))) {
          confirmed = true;
        }
      }
      const deadline = Date.now() + 3000;
      let firstCheck = true;
      while (!confirmed) {
        if (!firstCheck) {
          const remaining = deadline - Date.now();
          if (remaining <= 0) break;
          await new Promise((r) => setTimeout(r, Math.min(300, remaining)));
        }
        firstCheck = false;
        const curState = await fetchHaEntityState(tile.entityId);
        if (curState && expectedStates.has(curState) && curState !== prevState) {
          confirmed = true;
          break;
        }
        if (Date.now() >= deadline) break;
      }
    }

    if (!confirmed) {
      // HA/Alarmo avviste koden (4xx/5xx eller 200 [] uten tilstandsendring) – aldri logg koden!
      recordLimiterFailure(alarmRateMap, actor.rateKey, ALARM_RATE_WINDOW_MS, ALARM_RATE_LOCK_MS, ALARM_RATE_MAX);
      auditLog(actor.auditName, `alarm_${action}`, { ok: false });
      throw httpError(403, 'Feil kode');
    }

    alarmRateMap.delete(actor.rateKey);
    auditLog(actor.auditName, `alarm_${action}`, { ok: true });
    invalidatePanelStateCache();
    return getPanelStatePayload(actor);
  }

  // --- NON-ALARM TYPES ---
  let domain = '';
  let service = '';
  let payload = { entity_id: tile.entityId };

  if (tile.type === 'lock') {
    if (action !== 'unlock' && action !== 'lock') throw httpError(400, 'Ugyldig lås-handling');
    domain = 'lock';
    service = action;
  } else if (tile.type === 'light') {
    if (action !== 'turn_on' && action !== 'turn_off' && action !== 'toggle') {
      throw httpError(400, 'Ugyldig lys-handling');
    }
    domain = 'light';
    service = action;
    if (action === 'turn_on' && body.brightness !== undefined) {
      const br = Number(body.brightness);
      if (!Number.isInteger(br) || br < 0 || br > 255) {
        throw httpError(400, 'Lysstyrke må være 0–255');
      }
      payload.brightness = br;
    }
  } else if (tile.type === 'all_lights_off') {
    if (action !== 'turn_off') throw httpError(400, 'Kun turn_off er tillatt for alle lys av');
    domain = 'light';
    service = 'turn_off';
    payload = { entity_id: 'all' };
  } else if (tile.type === 'input_boolean') {
    if (action !== 'turn_on' && action !== 'turn_off' && action !== 'toggle') {
      throw httpError(400, 'Ugyldig bryter-handling');
    }
    domain = 'input_boolean';
    service = action;
  } else if (tile.type === 'button') {
    if (action !== 'press') throw httpError(400, 'Kun press er tillatt for knapp');
    domain = 'button';
    service = 'press';
  } else if (tile.type === 'script') {
    if (action !== 'turn_on') throw httpError(400, 'Kun turn_on er tillatt for skript');
    domain = 'script';
    service = 'turn_on';
  } else if (tile.type === 'media_player') {
    const allowedMedia = new Set([
      'media_play_pause',
      'media_next_track',
      'media_previous_track',
      'volume_up',
      'volume_down',
      'volume_set'
    ]);
    if (!allowedMedia.has(action)) throw httpError(400, 'Ugyldig media-handling');
    domain = 'media_player';
    service = action;
    if (action === 'volume_set') {
      const vol = Number(body.volume);
      if (!Number.isFinite(vol) || vol < 0 || vol > 1) {
        throw httpError(400, 'Volum må være mellom 0 og 1');
      }
      payload.volume_level = +vol.toFixed(2);
    }
  } else {
    throw httpError(400, 'Ikke støttet flistype');
  }

  if (isDemoMode()) {
    if (tile.type === 'lock') demoState.lock = action === 'unlock' ? 'unlocked' : 'locked';
    if (tile.type === 'all_lights_off') { demoState.lightsOn = 0; demoState.loungeLight = 'off'; }
    if (tile.type === 'input_boolean') {
      const k = tile.id === 'demo_away' ? 'away' : 'fireplace';
      demoState[k] = action === 'turn_on' ? 'on' : action === 'turn_off' ? 'off' : (demoState[k] === 'on' ? 'off' : 'on');
    }
    if (tile.type === 'light') {
      if (action === 'turn_on') {
        demoState.loungeLight = 'on';
        if (payload.brightness !== undefined) demoState.loungeBrightness = payload.brightness;
      } else if (action === 'turn_off') {
        demoState.loungeLight = 'off';
      } else {
        demoState.loungeLight = demoState.loungeLight === 'on' ? 'off' : 'on';
      }
    }
    if (tile.type === 'media_player') {
      if (action === 'media_play_pause') demoState.mediaState = demoState.mediaState === 'playing' ? 'paused' : 'playing';
      if (action === 'volume_up') demoState.mediaVolume = Math.min(1, +(demoState.mediaVolume + 0.05).toFixed(2));
      if (action === 'volume_down') demoState.mediaVolume = Math.max(0, +(demoState.mediaVolume - 0.05).toFixed(2));
      if (action === 'volume_set') demoState.mediaVolume = payload.volume_level;
    }
    if (tile.type === 'script' && tile.id === 'demo_stop') demoState.mediaState = 'idle';
    auditLog(actor.auditName, 'panel_action', { tile: tile.id, type: tile.type, op: action, ok: true });
    return getPanelStatePayload(actor);
  }

  const res = await callHaService(domain, service, payload);
  if (!res.ok) {
    auditLog(actor.auditName, 'panel_action', { tile: tile.id, type: tile.type, op: action, ok: false });
    throw httpError(502, 'Home Assistant avviste handlingen');
  }

  auditLog(actor.auditName, 'panel_action', { tile: tile.id, type: tile.type, op: action, ok: true });
  invalidatePanelStateCache();
  return getPanelStatePayload(actor);
}
