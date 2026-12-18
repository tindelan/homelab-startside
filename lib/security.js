import crypto from 'node:crypto';

const TRUST_PROXY = process.env.TRUST_PROXY === 'true';

const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self' data:",
  "connect-src 'self'",
  "font-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "frame-ancestors 'none'",
  "form-action 'self'"
].join('; ');

export function applySecurityHeaders(res, { noStore = true } = {}) {
  res.setHeader('Content-Security-Policy', CSP);
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  if (noStore) {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
    res.setHeader('Pragma', 'no-cache');
  }
}

export function getClientIp(req) {
  let raw = req.socket?.remoteAddress || 'unknown';
  if (TRUST_PROXY) {
    const xff = req.headers['x-forwarded-for'];
    if (typeof xff === 'string' && xff.trim()) {
      raw = xff.split(',')[0].trim();
    }
  }
  return raw.replace(/^::ffff:/, '');
}

export function isSecureRequest(req) {
  if (req.socket?.encrypted) return true;
  if (TRUST_PROXY && req.headers['x-forwarded-proto'] === 'https') return true;
  return false;
}

export function parseCookies(req) {
  const header = req.headers.cookie;
  const out = Object.create(null);
  if (typeof header !== 'string' || !header || header.length > 8192) return out;
  const parts = header.split(';');
  const limit = Math.min(parts.length, 50);
  for (let i = 0; i < limit; i++) {
    const part = parts[i];
    const eq = part.indexOf('=');
    if (eq <= 0) continue;
    const key = part.slice(0, eq).trim();
    const val = part.slice(eq + 1).trim();
    if (!key || key === '__proto__' || key === 'constructor' || key === 'prototype') continue;
    out[key] = val;
  }
  return out;
}

export function safeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

export function verifySameOrigin(req) {
  const secFetchSite = req.headers['sec-fetch-site'];
  if (typeof secFetchSite === 'string' && secFetchSite !== 'same-origin' && secFetchSite !== 'none') {
    return false;
  }
  const host = req.headers.host;
  const origin = req.headers.origin;
  if (typeof origin === 'string' && origin.length > 0) {
    if (!host) return false;
    try {
      const parsed = new URL(origin);
      if (parsed.host !== host) return false;
    } catch {
      return false;
    }
    return true;
  }
  // Safari 10.1 kan utelate både Sec-Fetch-Site og Origin på samme-vert XHR, men sender Referer
  const referer = req.headers.referer;
  if (typeof referer === 'string' && referer.length > 0) {
    if (!host) return false;
    try {
      const parsed = new URL(referer);
      if (parsed.host !== host) return false;
    } catch {
      return false;
    }
  }
  return true;
}

export async function readJsonBody(req, maxBytes = 32768) {
  const ct = String(req.headers['content-type'] || '').toLowerCase();
  if (!ct.startsWith('application/json')) {
    const err = new Error('Forventet application/json');
    err.statusCode = 415;
    throw err;
  }
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > maxBytes) {
      const err = new Error('Forespørselen er for stor');
      err.statusCode = 413;
      throw err;
    }
    chunks.push(chunk);
  }
  const text = Buffer.concat(chunks).toString('utf8');
  if (!text.trim()) return {};
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    const err = new Error('Ugyldig JSON');
    err.statusCode = 400;
    throw err;
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    const err = new Error('Ugyldig JSON-objekt');
    err.statusCode = 400;
    throw err;
  }
  return data;
}

export function sendJson(res, status, payload, extraHeaders = {}) {
  applySecurityHeaders(res, { noStore: true });
  for (const [k, v] of Object.entries(extraHeaders)) {
    res.setHeader(k, v);
  }
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body)
  });
  res.end(body);
}

export function sendRedirect(res, location, status = 302) {
  applySecurityHeaders(res, { noStore: true });
  res.writeHead(status, { Location: location });
  res.end();
}
