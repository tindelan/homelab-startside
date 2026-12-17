import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR } from './auth.js';
import { getEffectiveGeneral, isDemoMode } from './settings.js';

const LINKS_FILE = path.join(DATA_DIR, 'links.json');

const MAX_GROUPS = 20;
const MAX_LINKS_TOTAL = 120;
const ALLOWED_COLORS = new Set(['cyan', 'pink', 'purple', 'green', 'amber']);
const CTRL_RE = /[\u0000-\u001f\u007f]/;
const ID_RE = /^[a-z0-9_-]{1,32}$/i;

export function getLanHost() {
  return getEffectiveGeneral().lanHost || '';
}

export function getTsHost() {
  return getEffectiveGeneral().tsHost || '';
}

function httpError(statusCode, message) {
  const err = new Error(message);
  err.statusCode = statusCode;
  return err;
}

function makeId(prefix) {
  return `${prefix}_${crypto.randomBytes(6).toString('hex')}`;
}

export function validateId(id) {
  return typeof id === 'string' && ID_RE.test(id);
}

function validateText(value, { min = 1, max = 48, label = 'Felt' } = {}) {
  if (typeof value !== 'string') {
    throw httpError(400, `${label} må være tekst`);
  }
  const trimmed = value.trim();
  if (CTRL_RE.test(trimmed)) {
    throw httpError(400, `${label} inneholder ugyldige kontrolltegn`);
  }
  if (trimmed.length < min) {
    throw httpError(400, `${label} kan ikke være tomt`);
  }
  if (trimmed.length > max) {
    throw httpError(400, `${label} kan være maks ${max} tegn`);
  }
  return trimmed;
}

export function validateUrl(value, { required = true, label = 'Adresse' } = {}) {
  if (value === undefined || value === null) {
    if (required) throw httpError(400, `${label} må fylles ut`);
    return '';
  }
  if (typeof value !== 'string') {
    throw httpError(400, `${label} må være tekst`);
  }
  const trimmed = value.trim();
  if (!trimmed) {
    if (required) throw httpError(400, `${label} må fylles ut`);
    return '';
  }
  if (trimmed.length > 512) {
    throw httpError(400, `${label} er for lang (maks 512 tegn)`);
  }
  if (CTRL_RE.test(trimmed) || /\s/.test(trimmed)) {
    throw httpError(400, `${label} inneholder ugyldige tegn eller mellomrom`);
  }
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw httpError(400, `${label} er ikke en gyldig nettadresse (må starte med http:// eller https://)`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw httpError(400, `${label} må bruke http:// eller https://`);
  }
  if (!parsed.hostname) {
    throw httpError(400, `${label} mangler vertsnavn`);
  }
  if (parsed.username || parsed.password) {
    throw httpError(400, `${label} kan ikke inneholde brukernavn eller passord`);
  }
  return trimmed;
}

function validateColor(value) {
  if (value === undefined || value === null || value === '') return 'cyan';
  if (typeof value !== 'string' || !ALLOWED_COLORS.has(value)) {
    throw httpError(400, 'Ugyldig fargevalg');
  }
  return value;
}

function defaultSeed() {
  const lan = getLanHost() || '192.168.1.10';
  const ts = getTsHost();
  return {
    version: 1,
    groups: [
      {
        id: 'grp_media',
        name: 'media',
        links: [
          { id: 'lnk_plex', title: 'Plex', url: `http://${lan}:32400/web`, tsUrl: '', note: ':32400', color: 'amber' },
          { id: 'lnk_jellyfin', title: 'Jellyfin', url: `http://${lan}:5000`, tsUrl: '', note: ':5000', color: 'purple' },
          { id: 'lnk_overseerr', title: 'Overseerr', url: `http://${lan}:5055`, tsUrl: '', note: ':5055', color: 'cyan' }
        ]
      },
      {
        id: 'grp_arr',
        name: 'downloads',
        links: [
          { id: 'lnk_sonarr', title: 'Sonarr', url: `http://${lan}:8989`, tsUrl: '', note: ':8989', color: 'cyan' },
          { id: 'lnk_radarr', title: 'Radarr', url: `http://${lan}:7878`, tsUrl: '', note: ':7878', color: 'amber' },
          { id: 'lnk_qbit', title: 'qBittorrent', url: `http://${lan}:8080`, tsUrl: '', note: ':8080', color: 'pink' },
          { id: 'lnk_jackett', title: 'Jackett', url: `http://${lan}:9117`, tsUrl: '', note: ':9117', color: 'green' }
        ]
      },
      {
        id: 'grp_home',
        name: 'home',
        links: [
          { id: 'lnk_ha', title: 'Home Assistant', url: `http://${lan}:8123`, tsUrl: ts ? `http://${ts}:8123` : '', note: ':8123', color: 'cyan' }
        ]
      },
      {
        id: 'grp_ops',
        name: 'admin',
        links: [
          { id: 'lnk_portainer', title: 'Portainer', url: `https://${lan}:9443`, tsUrl: '', note: ':9443', color: 'green' }
        ]
      }
    ]
  };
}

function writeAtomic(data) {
  fs.mkdirSync(path.dirname(LINKS_FILE), { recursive: true, mode: 0o700 });
  const tmp = `${LINKS_FILE}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n', { mode: 0o600 });
  fs.chmodSync(tmp, 0o600);
  fs.renameSync(tmp, LINKS_FILE);
}

function sanitizeLoadedData(raw) {
  if (!raw || !Array.isArray(raw.groups)) return null;
  const groups = [];
  for (const g of raw.groups.slice(0, MAX_GROUPS)) {
    if (!g || !validateId(g.id) || typeof g.name !== 'string') continue;
    const links = [];
    if (Array.isArray(g.links)) {
      for (const l of g.links) {
        if (!l || !validateId(l.id)) continue;
        try {
          links.push({
            id: l.id,
            title: validateText(l.title, { min: 1, max: 48, label: 'Navn' }),
            url: validateUrl(l.url, { required: true, label: 'Adresse' }),
            tsUrl: validateUrl(l.tsUrl || '', { required: false, label: 'Tailscale-adresse' }),
            note: typeof l.note === 'string' ? l.note.trim().slice(0, 40) : '',
            color: ALLOWED_COLORS.has(l.color) ? l.color : 'cyan'
          });
        } catch {
          // Hopp over korrupte rader
        }
      }
    }
    groups.push({
      id: g.id,
      name: g.name.trim().slice(0, 40) || 'gruppe',
      links
    });
  }
  return { version: 1, groups };
}

let store = null;

function ensureLoaded() {
  if (store) return store;
  try {
    const raw = JSON.parse(fs.readFileSync(LINKS_FILE, 'utf8'));
    const clean = sanitizeLoadedData(raw);
    if (clean) {
      store = clean;
      return store;
    }
  } catch {
    // Første oppstart – opprett standardliste
  }
  store = defaultSeed();
  try {
    writeAtomic(store);
  } catch (err) {
    console.error('[links] Klarte ikke skrive standardlenker:', err.message);
  }
  return store;
}

function countAllLinks(data) {
  return data.groups.reduce((sum, g) => sum + g.links.length, 0);
}

function persist(data) {
  writeAtomic(data);
  return structuredClone(data.groups);
}

export function getLinksPayload() {
  if (isDemoMode() && !store) {
    return {
      groups: defaultSeed().groups,
      lanHost: getLanHost(),
      tsHost: getTsHost()
    };
  }
  const data = ensureLoaded();
  return {
    groups: structuredClone(data.groups),
    lanHost: getLanHost(),
    tsHost: getTsHost()
  };
}

export function createGroup({ name }) {
  const data = ensureLoaded();
  if (data.groups.length >= MAX_GROUPS) {
    throw httpError(400, `Maks ${MAX_GROUPS} grupper tillatt`);
  }
  const cleanName = validateText(name, { min: 1, max: 40, label: 'Gruppenavn' });
  const group = { id: makeId('grp'), name: cleanName, links: [] };
  data.groups.push(group);
  return { group: structuredClone(group), groups: persist(data) };
}

export function renameGroup(groupId, { name }) {
  if (!validateId(groupId)) throw httpError(400, 'Ugyldig gruppe-ID');
  const data = ensureLoaded();
  const group = data.groups.find((g) => g.id === groupId);
  if (!group) throw httpError(404, 'Fant ikke gruppen');
  group.name = validateText(name, { min: 1, max: 40, label: 'Gruppenavn' });
  return { group: structuredClone(group), groups: persist(data) };
}

export function moveGroup(groupId, { direction }) {
  if (!validateId(groupId)) throw httpError(400, 'Ugyldig gruppe-ID');
  if (direction !== 'up' && direction !== 'down') {
    throw httpError(400, 'Retning må være "up" eller "down"');
  }
  const data = ensureLoaded();
  const idx = data.groups.findIndex((g) => g.id === groupId);
  if (idx === -1) throw httpError(404, 'Fant ikke gruppen');
  const target = direction === 'up' ? idx - 1 : idx + 1;
  if (target >= 0 && target < data.groups.length) {
    const [moved] = data.groups.splice(idx, 1);
    data.groups.splice(target, 0, moved);
  }
  return { groups: persist(data) };
}

export function deleteGroup(groupId) {
  if (!validateId(groupId)) throw httpError(400, 'Ugyldig gruppe-ID');
  const data = ensureLoaded();
  const idx = data.groups.findIndex((g) => g.id === groupId);
  if (idx === -1) throw httpError(404, 'Fant ikke gruppen');
  data.groups.splice(idx, 1);
  return { groups: persist(data) };
}

export function createLink({ groupId, title, url, tsUrl = '', note = '', color = 'cyan' }) {
  if (!validateId(groupId)) throw httpError(400, 'Ugyldig gruppe-ID');
  const data = ensureLoaded();
  if (countAllLinks(data) >= MAX_LINKS_TOTAL) {
    throw httpError(400, `Maks ${MAX_LINKS_TOTAL} lenker tillatt`);
  }
  const group = data.groups.find((g) => g.id === groupId);
  if (!group) throw httpError(404, 'Fant ikke gruppen');

  const item = {
    id: makeId('lnk'),
    title: validateText(title, { min: 1, max: 48, label: 'Navn' }),
    url: validateUrl(url, { required: true, label: 'Adresse' }),
    tsUrl: validateUrl(tsUrl, { required: false, label: 'Tailscale-adresse' }),
    note: note === undefined || note === null || note === ''
      ? ''
      : validateText(note, { min: 0, max: 40, label: 'Kort tekst' }),
    color: validateColor(color)
  };
  group.links.push(item);
  return { item: structuredClone(item), groups: persist(data) };
}

export function updateLink(itemId, body) {
  if (!validateId(itemId)) throw httpError(400, 'Ugyldig lenke-ID');
  const data = ensureLoaded();
  let srcGroup = null;
  let srcIdx = -1;
  for (const g of data.groups) {
    const idx = g.links.findIndex((l) => l.id === itemId);
    if (idx !== -1) {
      srcGroup = g;
      srcIdx = idx;
      break;
    }
  }
  if (!srcGroup) throw httpError(404, 'Fant ikke lenken');

  const current = srcGroup.links[srcIdx];
  const updated = {
    id: current.id,
    title: body.title !== undefined ? validateText(body.title, { min: 1, max: 48, label: 'Navn' }) : current.title,
    url: body.url !== undefined ? validateUrl(body.url, { required: true, label: 'Adresse' }) : current.url,
    tsUrl: body.tsUrl !== undefined ? validateUrl(body.tsUrl, { required: false, label: 'Tailscale-adresse' }) : current.tsUrl,
    note: body.note !== undefined
      ? (body.note === '' ? '' : validateText(body.note, { min: 0, max: 40, label: 'Kort tekst' }))
      : current.note,
    color: body.color !== undefined ? validateColor(body.color) : current.color
  };

  if (body.groupId !== undefined && body.groupId !== srcGroup.id) {
    if (!validateId(body.groupId)) throw httpError(400, 'Ugyldig gruppe-ID');
    const dstGroup = data.groups.find((g) => g.id === body.groupId);
    if (!dstGroup) throw httpError(404, 'Fant ikke målgruppen');
    srcGroup.links.splice(srcIdx, 1);
    dstGroup.links.push(updated);
  } else {
    srcGroup.links[srcIdx] = updated;
  }

  return { item: structuredClone(updated), groups: persist(data) };
}

export function moveLink(itemId, { direction }) {
  if (!validateId(itemId)) throw httpError(400, 'Ugyldig lenke-ID');
  if (direction !== 'up' && direction !== 'down') {
    throw httpError(400, 'Retning må være "up" eller "down"');
  }
  const data = ensureLoaded();
  for (const g of data.groups) {
    const idx = g.links.findIndex((l) => l.id === itemId);
    if (idx !== -1) {
      const target = direction === 'up' ? idx - 1 : idx + 1;
      if (target >= 0 && target < g.links.length) {
        const [moved] = g.links.splice(idx, 1);
        g.links.splice(target, 0, moved);
      }
      return { groups: persist(data) };
    }
  }
  throw httpError(404, 'Fant ikke lenken');
}

export function deleteLink(itemId) {
  if (!validateId(itemId)) throw httpError(400, 'Ugyldig lenke-ID');
  const data = ensureLoaded();
  for (const g of data.groups) {
    const idx = g.links.findIndex((l) => l.id === itemId);
    if (idx !== -1) {
      g.links.splice(idx, 1);
      return { groups: persist(data) };
    }
  }
  throw httpError(404, 'Fant ikke lenken');
}

export function replaceAllGroups(rawGroups) {
  if (!Array.isArray(rawGroups)) {
    throw httpError(400, 'Lenke-listen må være en tabell av grupper');
  }
  if (rawGroups.length > MAX_GROUPS) {
    throw httpError(400, `Maks ${MAX_GROUPS} grupper tillatt`);
  }
  const cleanGroups = [];
  let totalLinks = 0;
  for (const g of rawGroups) {
    if (!g || typeof g !== 'object') throw httpError(400, 'Ugyldig gruppe i import');
    const name = validateText(g.name, { min: 1, max: 40, label: 'Gruppenavn' });
    const linksIn = Array.isArray(g.links) ? g.links : [];
    const cleanLinks = [];
    for (const l of linksIn) {
      totalLinks++;
      if (totalLinks > MAX_LINKS_TOTAL) {
        throw httpError(400, `Maks ${MAX_LINKS_TOTAL} lenker tillatt`);
      }
      if (!l || typeof l !== 'object') throw httpError(400, 'Ugyldig lenke i import');
      cleanLinks.push({
        id: validateId(l.id) ? l.id : makeId('lnk'),
        title: validateText(l.title, { min: 1, max: 48, label: 'Navn' }),
        url: validateUrl(l.url, { required: true, label: 'Adresse' }),
        tsUrl: validateUrl(l.tsUrl || '', { required: false, label: 'Tailscale-adresse' }),
        note: l.note === undefined || l.note === null || l.note === ''
          ? ''
          : validateText(String(l.note), { min: 0, max: 40, label: 'Kort tekst' }),
        color: validateColor(l.color)
      });
    }
    cleanGroups.push({
      id: validateId(g.id) ? g.id : makeId('grp'),
      name,
      links: cleanLinks
    });
  }
  store = { version: 1, groups: cleanGroups };
  return persist(store);
}
