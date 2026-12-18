import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  applySecurityHeaders,
  getClientIp,
  readJsonBody,
  safeEqual,
  sendJson,
  sendRedirect,
  verifySameOrigin
} from './lib/security.js';
import {
  authenticateUser,
  changeAdminPassword,
  checkLoginRateLimit,
  checkPasswordChangeRateLimit,
  checkServiceTestRateLimit,
  clearLoginFailures,
  clearPasswordChangeFailures,
  clearSessionCookie,
  countActiveSessions,
  createSession,
  destroyOtherSessions,
  destroySession,
  getSessionFromRequest,
  loadAuthConfig,
  recordLoginFailure,
  recordPasswordChangeFailure,
  setSessionCookie,
  verifyCsrfToken
} from './lib/auth.js';
import {
  createGroup,
  createLink,
  deleteGroup,
  deleteLink,
  getLinksPayload,
  moveGroup,
  moveLink,
  renameGroup,
  replaceAllGroups,
  updateLink
} from './lib/links.js';
import {
  getAllWidgets,
  invalidateAllWidgetCache,
  invalidateWidgetCache,
  testServiceConnection
} from './lib/widgets.js';
import {
  getHaOptionsForEditor,
  getHomeAssistantWidget,
  loadHaConfig,
  saveHaConfig,
  toggleHaLight
} from './lib/ha.js';
import {
  auditLog,
  getAdminSettingsForClient,
  getEffectiveGeneral,
  getExportableSettings,
  getPublicUiConfig,
  importSettingsWithoutSecrets,
  updateGeneralSettings,
  updateServiceSettings
} from './lib/settings.js';
import {
  checkPairRateLimit,
  claimPairingCode,
  clearPanelCookie,
  createPairingCode,
  destroyPanelSession,
  executePanelAction,
  getPanelHaEntities,
  getPanelSessionFromRequest,
  getPanelStatePayload,
  isAllowedPanelIp,
  listPairedPanels,
  loadPanelConfig,
  revokePairedPanel,
  savePanelConfig,
  setPanelCookie
} from './lib/panel.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(__dirname, 'public');
const PORT = Math.min(65535, Math.max(1, Number(process.env.PORT) || 8088));

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png'
};

const PUBLIC_FILES = new Set(['login.html', 'setup.html', 'login.css', 'login.js', 'i18n.js', 'favicon.svg', 'i18n/en.json', 'i18n/no.json']);
const PANEL_FILES = new Set(['panel.html', 'panel.css', 'panel.js', 'panel-icon.png']);
const AUTH_FILES = new Set(['index.html', 'app.css', 'app.js', 'admin.html', 'admin.css', 'admin.js']);

function serveStatic(req, res, filename, { noStore = true } = {}) {
  const fullPath = path.resolve(PUBLIC_DIR, filename);
  if (!fullPath.startsWith(PUBLIC_DIR + path.sep)) {
    return sendJson(res, 403, { error: 'Ingen tilgang' });
  }
  let buf;
  try {
    buf = fs.readFileSync(fullPath);
  } catch {
    return sendJson(res, 404, { error: 'Ikke funnet' });
  }
  const ext = path.extname(filename);
  applySecurityHeaders(res, { noStore });
  res.writeHead(200, {
    'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
    'Content-Length': buf.length
  });
  if (req.method === 'HEAD') res.end();
  else res.end(buf);
}

async function handleLinksApi(req, res, method, pathname) {
  try {
    if (pathname === '/api/links' && method === 'GET') {
      return sendJson(res, 200, getLinksPayload());
    }
    if (pathname === '/api/links/groups' && method === 'POST') {
      const body = await readJsonBody(req, 4096);
      return sendJson(res, 201, { ok: true, ...createGroup(body) });
    }
    let m = pathname.match(/^\/api\/links\/groups\/([^/]+)$/);
    if (m) {
      const groupId = decodeURIComponent(m[1]);
      if (method === 'PUT') return sendJson(res, 200, { ok: true, ...renameGroup(groupId, await readJsonBody(req, 4096)) });
      if (method === 'DELETE') return sendJson(res, 200, { ok: true, ...deleteGroup(groupId) });
      return sendJson(res, 405, { error: 'Metode ikke tillatt' });
    }
    m = pathname.match(/^\/api\/links\/groups\/([^/]+)\/move$/);
    if (m) {
      if (method !== 'POST') return sendJson(res, 405, { error: 'Metode ikke tillatt' });
      return sendJson(res, 200, { ok: true, ...moveGroup(decodeURIComponent(m[1]), await readJsonBody(req, 1024)) });
    }
    if (pathname === '/api/links/items' && method === 'POST') {
      return sendJson(res, 201, { ok: true, ...createLink(await readJsonBody(req, 8192)) });
    }
    m = pathname.match(/^\/api\/links\/items\/([^/]+)$/);
    if (m) {
      const itemId = decodeURIComponent(m[1]);
      if (method === 'PUT') return sendJson(res, 200, { ok: true, ...updateLink(itemId, await readJsonBody(req, 8192)) });
      if (method === 'DELETE') return sendJson(res, 200, { ok: true, ...deleteLink(itemId) });
      return sendJson(res, 405, { error: 'Metode ikke tillatt' });
    }
    m = pathname.match(/^\/api\/links\/items\/([^/]+)\/move$/);
    if (m) {
      if (method !== 'POST') return sendJson(res, 405, { error: 'Metode ikke tillatt' });
      return sendJson(res, 200, { ok: true, ...moveLink(decodeURIComponent(m[1]), await readJsonBody(req, 1024)) });
    }
    return sendJson(res, 404, { error: 'Ukjent lenke-endepunkt' });
  } catch (err) {
    if (err instanceof URIError) return sendJson(res, 400, { error: 'Ugyldig tegnkoding i adresse' });
    if (err && typeof err.statusCode === 'number') return sendJson(res, err.statusCode, { error: err.message });
    throw err;
  }
}

async function handleAdminApi(req, res, method, pathname, session) {
  try {
    if (pathname === '/api/admin/settings' && method === 'GET') {
      return sendJson(res, 200, getAdminSettingsForClient(countActiveSessions()));
    }

    if (pathname === '/api/admin/general' && method === 'PUT') {
      const body = await readJsonBody(req, 8192);
      const general = updateGeneralSettings(body, session.username);
      invalidateAllWidgetCache();
      return sendJson(res, 200, { ok: true, general });
    }

    let m = pathname.match(/^\/api\/admin\/services\/([a-z0-9_-]+)$/);
    if (m) {
      if (method !== 'PUT') return sendJson(res, 405, { error: 'Metode ikke tillatt' });
      const key = m[1];
      const body = await readJsonBody(req, 8192);
      updateServiceSettings(key, body, session.username);
      invalidateWidgetCache(key);
      return sendJson(res, 200, { ok: true, settings: getAdminSettingsForClient(countActiveSessions()) });
    }

    m = pathname.match(/^\/api\/admin\/services\/([a-z0-9_-]+)\/test$/);
    if (m) {
      if (method !== 'POST') return sendJson(res, 405, { error: 'Metode ikke tillatt' });
      const ip = getClientIp(req);
      const rl = checkServiceTestRateLimit(ip);
      if (!rl.allowed) {
        return sendJson(
          res,
          429,
          { error: 'For mange tilkoblingstester. Vent litt og prøv igjen.' },
          { 'Retry-After': String(rl.retryAfterSec) }
        );
      }
      const key = m[1];
      const body = await readJsonBody(req, 4096);
      const result = await testServiceConnection(key, body);
      auditLog(session.username, 'test_service', { service: key, ok: result.ok });
      return sendJson(res, 200, result);
    }

    if (pathname === '/api/admin/account/password' && method === 'POST') {
      const ip = getClientIp(req);
      const rl = checkPasswordChangeRateLimit(ip);
      if (!rl.allowed) {
        return sendJson(
          res,
          429,
          { error: 'For mange feilforsøk på passordbytte. Vent litt og prøv igjen.' },
          { 'Retry-After': String(rl.retryAfterSec) }
        );
      }
      const body = await readJsonBody(req, 4096);
      const currentPassword = typeof body.currentPassword === 'string' ? body.currentPassword : '';
      const newPassword = typeof body.newPassword === 'string' ? body.newPassword : '';
      const confirmPassword = typeof body.confirmPassword === 'string' ? body.confirmPassword : '';
      if (newPassword !== confirmPassword) {
        return sendJson(res, 400, { error: 'De nye passordene er ikke like' });
      }
      let rotated;
      try {
        rotated = await changeAdminPassword(currentPassword, newPassword);
      } catch (err) {
        if (err && err.statusCode === 400 && String(err.message).includes('Nåværende')) {
          recordPasswordChangeFailure(ip);
        }
        throw err;
      }
      clearPasswordChangeFailures(ip);
      const { rawToken, session: newSession } = rotated;
      setSessionCookie(res, rawToken, req);
      auditLog(session.username, 'change_password', {});
      return sendJson(res, 200, { ok: true, csrfToken: newSession.csrfToken, activeSessions: countActiveSessions() });
    }

    if (pathname === '/api/admin/account/logout-others' && method === 'POST') {
      const revoked = destroyOtherSessions(session.tokenHash);
      auditLog(session.username, 'logout_other_sessions', { revoked });
      return sendJson(res, 200, { ok: true, revoked, activeSessions: countActiveSessions() });
    }

    if (pathname === '/api/admin/export' && method === 'GET') {
      const payload = {
        version: 1,
        exportedAt: new Date().toISOString(),
        ...getExportableSettings(),
        links: getLinksPayload().groups,
        ha: loadHaConfig(),
        panel: loadPanelConfig()
      };
      auditLog(session.username, 'export_backup', { groups: payload.links.length });
      return sendJson(res, 200, payload, {
        'Content-Disposition': 'attachment; filename="startside-backup.json"'
      });
    }

    if (pathname === '/api/admin/import' && method === 'POST') {
      const body = await readJsonBody(req, 131072);
      if (body.general !== undefined || body.services !== undefined) {
        importSettingsWithoutSecrets({ general: body.general, services: body.services }, session.username);
      }
      if (body.links !== undefined) {
        replaceAllGroups(body.links);
      }
      if (body.ha !== undefined) {
        saveHaConfig(body.ha);
      }
      if (body.panel !== undefined) {
        savePanelConfig(body.panel, session.username);
      }
      invalidateAllWidgetCache();
      auditLog(session.username, 'import_backup', {
        hasGeneral: Boolean(body.general),
        hasServices: Boolean(body.services),
        hasLinks: Array.isArray(body.links),
        hasHa: Boolean(body.ha),
        hasPanel: Boolean(body.panel)
      });
      return sendJson(res, 200, { ok: true, settings: getAdminSettingsForClient(countActiveSessions()) });
    }

    if (pathname === '/api/admin/panel') {
      if (method === 'GET') {
        const entities = await getPanelHaEntities();
        return sendJson(res, 200, {
          config: loadPanelConfig(),
          ...listPairedPanels(),
          entities
        });
      }
      if (method === 'PUT') {
        const body = await readJsonBody(req, 32768);
        const config = savePanelConfig(body, session.username);
        return sendJson(res, 200, { ok: true, config });
      }
      return sendJson(res, 405, { error: 'Metode ikke tillatt' });
    }

    if (pathname === '/api/admin/panel/pair' && method === 'POST') {
      const body = await readJsonBody(req, 2048);
      const created = createPairingCode(body.name, session.username);
      return sendJson(res, 201, { ok: true, ...created, ...listPairedPanels() });
    }

    m = pathname.match(/^\/api\/admin\/panel\/devices\/([^/]+)$/);
    if (m) {
      if (method !== 'DELETE') return sendJson(res, 405, { error: 'Metode ikke tillatt' });
      const panelId = decodeURIComponent(m[1]);
      const lists = revokePairedPanel(panelId, session.username);
      return sendJson(res, 200, { ok: true, ...lists });
    }

    return sendJson(res, 404, { error: 'Ukjent admin-endepunkt' });
  } catch (err) {
    if (err instanceof URIError) {
      return sendJson(res, 400, { error: 'Ugyldig tegnkoding i adresse' });
    }
    if (err && typeof err.statusCode === 'number') {
      return sendJson(res, err.statusCode, { error: err.message });
    }
    throw err;
  }
}

async function handlePanelRequest(req, res, method, pathname, adminSession) {
  const ip = getClientIp(req);
  const cfg = loadPanelConfig();
  if (!isAllowedPanelIp(ip, cfg.allowTailscale)) {
    return sendJson(res, 403, { error: 'Veggpanelet er kun tilgjengelig på lokalt nettverk' });
  }

  // Statiske panel-ressurser (bak LAN-sperre)
  if (pathname === '/panel' && (method === 'GET' || method === 'HEAD')) {
    return serveStatic(req, res, 'panel.html', { noStore: true });
  }
  if ((pathname === '/panel.css' || pathname === '/panel.js' || pathname === '/panel-icon.png') && (method === 'GET' || method === 'HEAD')) {
    const file = pathname.slice(1);
    if (PANEL_FILES.has(file)) {
      return serveStatic(req, res, file, { noStore: file === 'panel.js' || file === 'panel.css' });
    }
  }

  // Paring med 8-sifret engangskode (bak LAN-sperre + rate-limit)
  if (pathname === '/api/panel/pair') {
    if (method !== 'POST') return sendJson(res, 405, { error: 'Metode ikke tillatt' });
    if (!verifySameOrigin(req)) return sendJson(res, 403, { error: 'Ugyldig opprinnelse' });
    const rl = checkPairRateLimit(ip);
    if (!rl.allowed) {
      return sendJson(
        res,
        429,
        { error: 'For mange feilforsøk. Vent litt og prøv igjen.' },
        { 'Retry-After': String(rl.retryAfterSec) }
      );
    }
    let body;
    try {
      body = await readJsonBody(req, 1024);
    } catch (err) {
      return sendJson(res, err.statusCode || 400, { error: err.message });
    }
    const result = claimPairingCode(body.code, ip);
    if (!result.ok) {
      return sendJson(res, 401, { error: 'Ugyldig eller utløpt paringskode' });
    }
    const lang = getEffectiveGeneral().language === 'no' ? 'no' : 'en';
    setPanelCookie(res, result.rawToken, req);
    return sendJson(res, 200, {
      ok: true,
      panelName: result.session.name,
      csrfToken: result.session.csrfToken,
      language: lang
    });
  }

  // Autentisert panel-API: godtar enten begrenset panel-cookie ELLER vanlig admin-økt
  const panelSession = getPanelSessionFromRequest(req, ip);
  let actor = null;
  if (panelSession) {
    actor = {
      kind: 'panel',
      csrfToken: panelSession.csrfToken,
      label: panelSession.name,
      auditName: `panel:${panelSession.name}`,
      rateKey: `pnl:${panelSession.id}`
    };
  } else if (adminSession) {
    actor = {
      kind: 'admin',
      csrfToken: adminSession.csrfToken,
      label: adminSession.username,
      auditName: `admin:${adminSession.username}`,
      rateKey: `adm:${ip}`
    };
  }

  const panelLang = getEffectiveGeneral().language === 'no' ? 'no' : 'en';
  if (!actor) {
    return sendJson(res, 401, { error: 'Panelet er ikke paret', language: panelLang });
  }

  // CSRF-sjekk på alle endringer i panel-API
  if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(method)) {
    const hdr = req.headers['x-csrf-token'];
    const csrfOk = typeof hdr === 'string' && safeEqual(hdr, actor.csrfToken);
    if (!verifySameOrigin(req) || !csrfOk) {
      return sendJson(res, 403, { error: 'Ugyldig sikkerhetstoken (CSRF)' });
    }
  }

  if (pathname === '/api/panel/me' && method === 'GET') {
    return sendJson(res, 200, {
      ok: true,
      kind: actor.kind,
      panelName: actor.label,
      csrfToken: actor.csrfToken,
      language: panelLang
    });
  }

  if (pathname === '/api/panel/state' && method === 'GET') {
    return sendJson(res, 200, await getPanelStatePayload(actor));
  }

  if (pathname === '/api/panel/action' && method === 'POST') {
    try {
      const body = await readJsonBody(req, 4096);
      const state = await executePanelAction(body, actor);
      return sendJson(res, 200, state);
    } catch (err) {
      if (err && typeof err.statusCode === 'number') {
        const extra = err.retryAfterSec ? { 'Retry-After': String(err.retryAfterSec) } : {};
        return sendJson(res, err.statusCode, { error: err.message }, extra);
      }
      throw err;
    }
  }

  if (pathname === '/api/panel/unpair' && method === 'POST') {
    if (panelSession) {
      destroyPanelSession(panelSession);
    }
    clearPanelCookie(res, req);
    return sendJson(res, 200, { ok: true });
  }

  return sendJson(res, 404, { error: 'Ukjent panel-endepunkt' });
}

async function handleRequest(req, res) {
  const method = req.method || 'GET';
  let pathname;
  let searchParams;
  try {
    const u = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    pathname = u.pathname;
    searchParams = u.searchParams;
  } catch {
    return sendJson(res, 400, { error: 'Ugyldig adresse' });
  }

  if (!['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE'].includes(method)) {
    return sendJson(res, 405, { error: 'Metode ikke tillatt' });
  }

  if ((pathname === '/favicon.svg' || pathname === '/favicon.ico') && (method === 'GET' || method === 'HEAD')) {
    return serveStatic(req, res, 'favicon.svg', { noStore: false });
  }

  const session = getSessionFromRequest(req);

  // ---------- Veggpanel-ruter (/panel og /api/panel/* – egen LAN-sperre og begrenset cookie) ----------
  if (
    pathname === '/panel' ||
    pathname === '/panel.css' ||
    pathname === '/panel.js' ||
    pathname === '/panel-icon.png' ||
    pathname.startsWith('/api/panel/')
  ) {
    return handlePanelRequest(req, res, method, pathname, session);
  }

  // ---------- Uautentiserte ruter (KUN login/oppsett-side og login-POST) ----------
  if (pathname === '/login' && (method === 'GET' || method === 'HEAD')) {
    if (session) return sendRedirect(res, '/', 302);
    if (!loadAuthConfig()) {
      return serveStatic(req, res, 'setup.html', { noStore: true });
    }
    return serveStatic(req, res, 'login.html', { noStore: true });
  }
  if ((pathname === '/login.css' || pathname === '/login.js' || pathname === '/i18n.js') && (method === 'GET' || method === 'HEAD')) {
    const file = pathname.slice(1);
    if (PUBLIC_FILES.has(file)) return serveStatic(req, res, file, { noStore: false });
  }
  if ((pathname === '/i18n/en.json' || pathname === '/i18n/no.json' || pathname === '/i18n/current.json') && (method === 'GET' || method === 'HEAD')) {
    if (pathname === '/i18n/current.json') {
      const lang = getEffectiveGeneral().language === 'no' ? 'no' : 'en';
      return serveStatic(req, res, `i18n/${lang}.json`, { noStore: true });
    }
    return serveStatic(req, res, pathname.slice(1), { noStore: false });
  }

  if (pathname === '/api/auth/login') {
    if (method !== 'POST') return sendJson(res, 405, { error: 'Metode ikke tillatt' });
    if (!verifySameOrigin(req)) return sendJson(res, 403, { error: 'Ugyldig opprinnelse' });
    const ip = getClientIp(req);
    const rl = checkLoginRateLimit(ip);
    if (!rl.allowed) {
      return sendJson(
        res,
        429,
        { error: 'For mange mislykkede forsøk. Vent litt og prøv igjen.' },
        { 'Retry-After': String(rl.retryAfterSec) }
      );
    }
    let body;
    try {
      body = await readJsonBody(req, 4096);
    } catch (err) {
      return sendJson(res, err.statusCode || 400, { error: err.message });
    }

    const username = typeof body.username === 'string' ? body.username : '';
    const password = typeof body.password === 'string' ? body.password : '';
    const result = await authenticateUser(username, password);

    if (!result.ok) {
      recordLoginFailure(ip);
      return sendJson(res, 401, { error: 'Feil brukernavn eller passord.' });
    }

    clearLoginFailures(ip);
    const { rawToken, session: newSession } = createSession(result.username, result.authUpdatedAt);
    setSessionCookie(res, rawToken, req);
    return sendJson(res, 200, {
      ok: true,
      username: newSession.username,
      csrfToken: newSession.csrfToken
    });
  }

  // ---------- Alt annet krever innlogging ----------
  if (!session) {
    if (pathname.startsWith('/api/')) return sendJson(res, 401, { error: 'Ikke innlogget' });
    if (method === 'GET' || method === 'HEAD') return sendRedirect(res, '/login', 302);
    return sendJson(res, 401, { error: 'Ikke innlogget' });
  }

  // ---------- CSRF-sjekk på alle endringer ----------
  if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(method)) {
    if (!verifySameOrigin(req) || !verifyCsrfToken(req, session)) {
      return sendJson(res, 403, { error: 'Ugyldig sikkerhetstoken (CSRF)' });
    }
  }

  // ---------- Innloggede API-ruter ----------
  if (pathname === '/api/auth/me' && method === 'GET') {
    return sendJson(res, 200, {
      username: session.username,
      csrfToken: session.csrfToken,
      expiresAt: session.expiresAt,
      ui: getPublicUiConfig()
    });
  }

  if (pathname === '/api/auth/logout' && method === 'POST') {
    destroySession(session.tokenHash);
    clearSessionCookie(res, req);
    return sendJson(res, 200, { ok: true });
  }

  if (pathname === '/api/health' && method === 'GET') {
    return sendJson(res, 200, {
      ok: true,
      phase: 7,
      version: '1.1.0',
      uptimeSec: Math.floor(process.uptime())
    });
  }

  if (pathname === '/api/widgets' && method === 'GET') {
    const force = searchParams.get('refresh') === '1';
    return sendJson(res, 200, await getAllWidgets({ force }));
  }

  if (pathname === '/api/ha/config') {
    try {
      if (method === 'GET') return sendJson(res, 200, await getHaOptionsForEditor());
      if (method === 'PUT') {
        const body = await readJsonBody(req, 8192);
        const config = saveHaConfig(body);
        invalidateWidgetCache('ha');
        auditLog(session.username, 'update_ha_config', { lights: config.lights.length });
        const ha = await getHomeAssistantWidget().catch(() => ({ status: 'down', label: 'nede' }));
        return sendJson(res, 200, { ok: true, config, ha });
      }
      return sendJson(res, 405, { error: 'Metode ikke tillatt' });
    } catch (err) {
      if (err && typeof err.statusCode === 'number') return sendJson(res, err.statusCode, { error: err.message });
      return sendJson(res, 502, { error: 'Klarte ikke oppdatere Home Assistant-innstillinger' });
    }
  }

  if (pathname === '/api/ha/light/toggle') {
    if (method !== 'POST') return sendJson(res, 405, { error: 'Metode ikke tillatt' });
    try {
      const body = await readJsonBody(req, 2048);
      await toggleHaLight(body);
      invalidateWidgetCache('ha');
      const ha = await getHomeAssistantWidget().catch(() => ({ status: 'down', label: 'nede' }));
      return sendJson(res, 200, { ok: true, ha });
    } catch (err) {
      if (err && typeof err.statusCode === 'number') return sendJson(res, err.statusCode, { error: err.message });
      return sendJson(res, 502, { error: 'Klarte ikke styre lyset' });
    }
  }

  if (pathname === '/api/links' || pathname.startsWith('/api/links/')) {
    return handleLinksApi(req, res, method, pathname);
  }

  if (pathname.startsWith('/api/admin/')) {
    return handleAdminApi(req, res, method, pathname, session);
  }

  if (pathname.startsWith('/api/')) {
    return sendJson(res, 404, { error: 'Ukjent endepunkt' });
  }

  // ---------- Innloggede statiske sider/ressurser ----------
  if (pathname === '/' && (method === 'GET' || method === 'HEAD')) {
    return serveStatic(req, res, 'index.html', { noStore: true });
  }
  if (pathname === '/admin' && (method === 'GET' || method === 'HEAD')) {
    return serveStatic(req, res, 'admin.html', { noStore: true });
  }
  if ((pathname === '/app.css' || pathname === '/app.js' || pathname === '/admin.css' || pathname === '/admin.js') && (method === 'GET' || method === 'HEAD')) {
    const file = pathname.slice(1);
    if (AUTH_FILES.has(file)) return serveStatic(req, res, file, { noStore: true });
  }

  return sendJson(res, 404, { error: 'Ikke funnet' });
}

const server = http.createServer((req, res) => {
  handleRequest(req, res).catch((err) => {
    console.error('[server] Uventet feil:', err);
    if (!res.headersSent) {
      sendJson(res, 500, { error: 'Intern serverfeil' });
    } else if (!res.writableEnded) {
      res.end();
    }
  });
});

server.headersTimeout = 15000;
server.requestTimeout = 20000;
server.keepAliveTimeout = 5000;

server.listen(PORT, '0.0.0.0', () => {
  const auth = loadAuthConfig();
  console.log(`[startside] Listening on port ${PORT}`);
  if (!auth) {
    console.log('[startside] No admin password set yet. Run: docker compose exec startside node set-password.js');
  }
});

function shutdown(sig) {
  console.log(`[startside] Mottok ${sig}, avslutter pent...`);
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(1), 5000).unref();
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
