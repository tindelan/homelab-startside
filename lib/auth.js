import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { isSecureRequest, parseCookies, safeEqual } from './security.js';

export const DATA_DIR = process.env.DATA_DIR || '/data';
const AUTH_FILE = path.join(DATA_DIR, 'auth.json');
const SESSIONS_FILE = path.join(DATA_DIR, 'sessions.json');
export const SESSION_COOKIE = 'startside_sid';

const SCRYPT_N = 16384;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const SCRYPT_KEYLEN = 64;

const SESSION_DAYS = Math.min(90, Math.max(1, Number(process.env.SESSION_DAYS) || 30));
const SESSION_TTL_MS = SESSION_DAYS * 24 * 60 * 60 * 1000;
const MAX_SESSIONS = 20;

const RATE_WINDOW_MS = 15 * 60 * 1000;
const RATE_LOCK_MS = 15 * 60 * 1000;
const RATE_MAX_ATTEMPTS = 5;
const RATE_MAX_IPS = 5000;

// Dummy-hash brukt for konstant tidsbruk når bruker mangler / passord ikke er satt
const DUMMY_HASH =
  'scrypt$16384$8$1$' +
  '0123456789abcdef0123456789abcdef$' +
  'a'.repeat(128);

function scryptAsync(password, saltBuf, n, r, p, keylen) {
  return new Promise((resolve, reject) => {
    crypto.scrypt(password, saltBuf, keylen, { N: n, r, p, maxmem: 64 * 1024 * 1024 }, (err, derived) => {
      if (err) reject(err);
      else resolve(derived);
    });
  });
}

export async function hashPassword(password) {
  if (typeof password !== 'string' || password.length < 10 || password.length > 128) {
    throw new Error('Passordet må være mellom 10 og 128 tegn');
  }
  const salt = crypto.randomBytes(16);
  const derived = await scryptAsync(password, salt, SCRYPT_N, SCRYPT_R, SCRYPT_P, SCRYPT_KEYLEN);
  return `scrypt$${SCRYPT_N}$${SCRYPT_R}$${SCRYPT_P}$${salt.toString('hex')}$${derived.toString('hex')}`;
}

export async function verifyPassword(password, storedHash) {
  const candidate = typeof password === 'string' ? password : '';
  let validFormat = false;
  let n = SCRYPT_N, r = SCRYPT_R, p = SCRYPT_P;
  let saltBuf = Buffer.from('0123456789abcdef0123456789abcdef', 'hex');
  let expectedBuf = Buffer.from('a'.repeat(128), 'hex');

  const source = typeof storedHash === 'string' && storedHash.startsWith('scrypt$') ? storedHash : DUMMY_HASH;
  const parts = source.split('$');
  if (parts.length === 6 && parts[0] === 'scrypt') {
    const pn = Number(parts[1]);
    const pr = Number(parts[2]);
    const pp = Number(parts[3]);
    if (
      Number.isInteger(pn) && pn >= 1024 && pn <= 131072 &&
      Number.isInteger(pr) && pr >= 1 && pr <= 32 &&
      Number.isInteger(pp) && pp >= 1 && pp <= 8 &&
      /^[0-9a-f]{16,128}$/i.test(parts[4]) &&
      /^[0-9a-f]{64,256}$/i.test(parts[5])
    ) {
      n = pn; r = pr; p = pp;
      saltBuf = Buffer.from(parts[4], 'hex');
      expectedBuf = Buffer.from(parts[5], 'hex');
      validFormat = source === storedHash;
    }
  }

  const derived = await scryptAsync(candidate, saltBuf, n, r, p, expectedBuf.length);
  const matched = derived.length === expectedBuf.length && crypto.timingSafeEqual(derived, expectedBuf);
  return validFormat && matched;
}

function writeJsonAtomic(filePath, data) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true, mode: 0o700 });
  const tmp = `${filePath}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`;
  const payload = JSON.stringify(data, null, 2) + '\n';
  fs.writeFileSync(tmp, payload, { mode: 0o600 });
  fs.chmodSync(tmp, 0o600);
  fs.renameSync(tmp, filePath);
}

let cachedAuth = null;
let cachedAuthMtime = -1;

export function loadAuthConfig() {
  try {
    const st = fs.statSync(AUTH_FILE);
    if (cachedAuth && st.mtimeMs === cachedAuthMtime) return cachedAuth;
    const raw = JSON.parse(fs.readFileSync(AUTH_FILE, 'utf8'));
    if (
      raw &&
      typeof raw.username === 'string' && raw.username.length > 0 &&
      typeof raw.passwordHash === 'string' && raw.passwordHash.startsWith('scrypt$')
    ) {
      cachedAuth = {
        username: raw.username,
        passwordHash: raw.passwordHash,
        updatedAt: typeof raw.updatedAt === 'number' ? raw.updatedAt : Math.floor(st.mtimeMs)
      };
      cachedAuthMtime = st.mtimeMs;
      return cachedAuth;
    }
  } catch {
    // Ikke konfigurert ennå
  }
  cachedAuth = null;
  cachedAuthMtime = -1;
  return null;
}

export function saveAuthConfig(username, passwordHash) {
  const cleanUser = String(username || '').trim().toLowerCase();
  if (!/^[a-z0-9._-]{2,32}$/.test(cleanUser)) {
    throw new Error('Brukernavn må være 2–32 tegn (a-z, 0-9, ., _, -)');
  }
  const now = Date.now();
  const data = { username: cleanUser, passwordHash, updatedAt: now };
  writeJsonAtomic(AUTH_FILE, data);
  // Nullstill eksisterende sesjoner ved passordbytte
  writeJsonAtomic(SESSIONS_FILE, { sessions: [] });
  cachedAuth = data;
  cachedAuthMtime = -1;
  return data;
}

function sha256Hex(str) {
  return crypto.createHash('sha256').update(str, 'utf8').digest('hex');
}

// ---------- Sesjonslager ----------
const sessions = new Map();

function loadSessionsFromDisk() {
  sessions.clear();
  try {
    const raw = JSON.parse(fs.readFileSync(SESSIONS_FILE, 'utf8'));
    const list = Array.isArray(raw?.sessions) ? raw.sessions : [];
    const now = Date.now();
    const auth = loadAuthConfig();
    for (const s of list) {
      if (
        s &&
        typeof s.tokenHash === 'string' && /^[0-9a-f]{64}$/.test(s.tokenHash) &&
        typeof s.csrfToken === 'string' && /^[0-9a-f]{64}$/.test(s.csrfToken) &&
        typeof s.username === 'string' &&
        typeof s.expiresAt === 'number' && s.expiresAt > now &&
        (!auth || s.authUpdatedAt === auth.updatedAt)
      ) {
        sessions.set(s.tokenHash, s);
      }
    }
  } catch {
    // Første oppstart uten sessions.json
  }
}

function saveSessionsToDisk() {
  const now = Date.now();
  const auth = loadAuthConfig();
  const out = [];
  for (const [hash, s] of sessions.entries()) {
    if (s.expiresAt <= now || (auth && s.authUpdatedAt !== auth.updatedAt)) {
      sessions.delete(hash);
    } else {
      out.push(s);
    }
  }
  try {
    writeJsonAtomic(SESSIONS_FILE, { sessions: out });
  } catch (err) {
    console.error('[auth] Klarte ikke lagre sesjoner:', err.message);
  }
}

loadSessionsFromDisk();

export function createSession(username, authUpdatedAt) {
  const now = Date.now();
  // Rydd utløpte sesjoner først
  for (const [h, s] of sessions.entries()) {
    if (s.expiresAt <= now) sessions.delete(h);
  }
  while (sessions.size >= MAX_SESSIONS) {
    const oldestKey = sessions.keys().next().value;
    if (!oldestKey) break;
    sessions.delete(oldestKey);
  }

  const rawToken = crypto.randomBytes(32).toString('hex');
  const tokenHash = sha256Hex(rawToken);
  const csrfToken = crypto.randomBytes(32).toString('hex');
  const session = {
    tokenHash,
    csrfToken,
    username,
    authUpdatedAt,
    createdAt: now,
    expiresAt: now + SESSION_TTL_MS
  };
  sessions.set(tokenHash, session);
  saveSessionsToDisk();
  return { rawToken, session };
}

export function getSessionFromRequest(req) {
  const cookies = parseCookies(req);
  const rawToken = cookies[SESSION_COOKIE];
  if (typeof rawToken !== 'string' || !/^[0-9a-f]{64}$/.test(rawToken)) {
    return null;
  }
  const tokenHash = sha256Hex(rawToken);
  const session = sessions.get(tokenHash);
  if (!session) return null;

  const now = Date.now();
  const auth = loadAuthConfig();
  if (session.expiresAt <= now || !auth || session.authUpdatedAt !== auth.updatedAt) {
    sessions.delete(tokenHash);
    saveSessionsToDisk();
    return null;
  }
  return session;
}

export function destroySession(tokenHash) {
  if (sessions.delete(tokenHash)) {
    saveSessionsToDisk();
  }
}

export function countActiveSessions() {
  const now = Date.now();
  const auth = loadAuthConfig();
  let count = 0;
  let dirty = false;
  for (const [h, s] of sessions.entries()) {
    if (s.expiresAt <= now || !auth || s.authUpdatedAt !== auth.updatedAt) {
      sessions.delete(h);
      dirty = true;
    } else {
      count++;
    }
  }
  if (dirty) saveSessionsToDisk();
  return count;
}

export function destroyOtherSessions(keepTokenHash) {
  let revoked = 0;
  for (const h of Array.from(sessions.keys())) {
    if (h !== keepTokenHash) {
      sessions.delete(h);
      revoked++;
    }
  }
  if (revoked > 0) saveSessionsToDisk();
  return revoked;
}

export async function changeAdminPassword(currentPassword, newPassword) {
  const auth = loadAuthConfig();
  const storedHash = auth ? auth.passwordHash : DUMMY_HASH;
  const currentOk = await verifyPassword(currentPassword, storedHash);
  if (!auth || !currentOk) {
    const err = new Error('Nåværende passord er feil');
    err.statusCode = 400;
    throw err;
  }
  if (typeof newPassword !== 'string' || newPassword.length < 10 || newPassword.length > 128) {
    const err = new Error('Nytt passord må være mellom 10 og 128 tegn');
    err.statusCode = 400;
    throw err;
  }
  const newHash = await hashPassword(newPassword);
  const saved = saveAuthConfig(auth.username, newHash);
  sessions.clear();
  return createSession(saved.username, saved.updatedAt);
}

export function setSessionCookie(res, rawToken, req) {
  const maxAge = Math.floor(SESSION_TTL_MS / 1000);
  const parts = [
    `${SESSION_COOKIE}=${rawToken}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Strict',
    `Max-Age=${maxAge}`
  ];
  if (isSecureRequest(req)) parts.push('Secure');
  res.setHeader('Set-Cookie', parts.join('; '));
}

export function clearSessionCookie(res, req) {
  const parts = [
    `${SESSION_COOKIE}=`,
    'Path=/',
    'HttpOnly',
    'SameSite=Strict',
    'Max-Age=0'
  ];
  if (isSecureRequest(req)) parts.push('Secure');
  res.setHeader('Set-Cookie', parts.join('; '));
}

export function verifyCsrfToken(req, session) {
  if (!session) return false;
  const headerToken = req.headers['x-csrf-token'];
  return typeof headerToken === 'string' && safeEqual(headerToken, session.csrfToken);
}

// ---------- Rate limiting for login ----------
const rateMap = new Map();

function pruneRateMap(now) {
  if (rateMap.size <= 1000) return;
  for (const [ip, rec] of rateMap.entries()) {
    const active = rec.fails.filter(t => now - t < RATE_WINDOW_MS);
    if (active.length === 0 && rec.lockedUntil <= now) {
      rateMap.delete(ip);
    } else {
      rec.fails = active;
    }
  }
  while (rateMap.size > RATE_MAX_IPS) {
    const oldest = rateMap.keys().next().value;
    if (!oldest) break;
    rateMap.delete(oldest);
  }
}

export function checkLoginRateLimit(ip) {
  const now = Date.now();
  const rec = rateMap.get(ip);
  if (!rec) return { allowed: true };
  if (rec.lockedUntil > now) {
    return {
      allowed: false,
      retryAfterSec: Math.max(1, Math.ceil((rec.lockedUntil - now) / 1000))
    };
  }
  rec.fails = rec.fails.filter(t => now - t < RATE_WINDOW_MS);
  if (rec.fails.length === 0) rateMap.delete(ip);
  return { allowed: true };
}

export function recordLoginFailure(ip) {
  const now = Date.now();
  pruneRateMap(now);
  let rec = rateMap.get(ip);
  if (!rec) {
    rec = { fails: [], lockedUntil: 0 };
    rateMap.set(ip, rec);
  }
  rec.fails = rec.fails.filter(t => now - t < RATE_WINDOW_MS);
  rec.fails.push(now);
  if (rec.fails.length >= RATE_MAX_ATTEMPTS) {
    rec.lockedUntil = now + RATE_LOCK_MS;
    rec.fails = [];
  }
}

export function clearLoginFailures(ip) {
  rateMap.delete(ip);
}

// ---------- Rate limiting for passordbytte (5 feil / 15 min per IP) ----------
const pwRateMap = new Map();

export function checkPasswordChangeRateLimit(ip) {
  const now = Date.now();
  const rec = pwRateMap.get(ip);
  if (!rec) return { allowed: true };
  if (rec.lockedUntil > now) {
    return {
      allowed: false,
      retryAfterSec: Math.max(1, Math.ceil((rec.lockedUntil - now) / 1000))
    };
  }
  rec.fails = rec.fails.filter(t => now - t < RATE_WINDOW_MS);
  if (rec.fails.length === 0) pwRateMap.delete(ip);
  return { allowed: true };
}

export function recordPasswordChangeFailure(ip) {
  const now = Date.now();
  if (pwRateMap.size > 1000) {
    for (const [k, r] of pwRateMap.entries()) {
      if (r.lockedUntil <= now && r.fails.every(t => now - t >= RATE_WINDOW_MS)) pwRateMap.delete(k);
    }
  }
  let rec = pwRateMap.get(ip);
  if (!rec) {
    rec = { fails: [], lockedUntil: 0 };
    pwRateMap.set(ip, rec);
  }
  rec.fails = rec.fails.filter(t => now - t < RATE_WINDOW_MS);
  rec.fails.push(now);
  if (rec.fails.length >= RATE_MAX_ATTEMPTS) {
    rec.lockedUntil = now + RATE_LOCK_MS;
    rec.fails = [];
  }
}

export function clearPasswordChangeFailures(ip) {
  pwRateMap.delete(ip);
}

// ---------- Rate limiting for «Test tilkobling» (maks 10 / min per IP) ----------
const TEST_WINDOW_MS = 60 * 1000;
const TEST_MAX_REQ = 10;
const testRateMap = new Map();

export function checkServiceTestRateLimit(ip) {
  const now = Date.now();
  if (testRateMap.size > 1000) {
    for (const [k, arr] of testRateMap.entries()) {
      const kept = arr.filter(t => now - t < TEST_WINDOW_MS);
      if (kept.length === 0) testRateMap.delete(k);
      else testRateMap.set(k, kept);
    }
  }
  const hits = (testRateMap.get(ip) || []).filter(t => now - t < TEST_WINDOW_MS);
  if (hits.length >= TEST_MAX_REQ) {
    const oldest = hits[0];
    const retryAfterSec = Math.max(1, Math.ceil((oldest + TEST_WINDOW_MS - now) / 1000));
    testRateMap.set(ip, hits);
    return { allowed: false, retryAfterSec };
  }
  hits.push(now);
  testRateMap.set(ip, hits);
  return { allowed: true };
}

export async function authenticateUser(username, password) {
  const auth = loadAuthConfig();
  const cleanUser = typeof username === 'string' ? username.trim().toLowerCase() : '';
  const storedHash = auth ? auth.passwordHash : DUMMY_HASH;

  // Kjør alltid scrypt for lik tidsbruk uavhengig av om bruker finnes
  const passwordOk = await verifyPassword(password, storedHash);
  const userOk = Boolean(auth) && safeEqual(cleanUser, auth.username);

  if (auth && userOk && passwordOk) {
    return { ok: true, username: auth.username, authUpdatedAt: auth.updatedAt };
  }
  return { ok: false };
}
