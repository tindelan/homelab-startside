import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR } from './auth.js';
import { getEffectiveService, isDemoMode } from './settings.js';

const HA_CONFIG_FILE = path.join(DATA_DIR, 'ha.json');
const TIMEOUT_MS = 4500;

const LIGHT_ID_RE = /^light\.[a-z0-9_]{1,80}$/;
const PERSON_ID_RE = /^person\.[a-z0-9_]{1,80}$/;
const SENSOR_ID_RE = /^(?:sensor|weather)\.[a-z0-9_]{1,80}$/;
const CTRL_RE = /[\u0000-\u001f\u007f]/;

function httpError(statusCode, message) {
  const err = new Error(message);
  err.statusCode = statusCode;
  return err;
}

function envStr(key) {
  const v = process.env[key];
  return typeof v === 'string' && v.trim() ? v.trim() : '';
}

function stripSlash(url) {
  return url.replace(/\/+$/, '');
}

function defaultHaConfig() {
  return {
    version: 1,
    persons: [],
    ignorePersons: [],
    indoorTempEntity: '',
    outdoorTempEntity: '',
    powerEntity: '',
    lights: []
  };
}

// In-memory demo lights for DEMO=1 screenshots & preview
const demoLights = [
  { entityId: 'light.living_room', label: 'Living Room', on: true, available: true },
  { entityId: 'light.kitchen', label: 'Kitchen', on: true, available: true },
  { entityId: 'light.office', label: 'Office', on: false, available: true },
  { entityId: 'light.porch', label: 'Porch', on: true, available: true }
];

function writeAtomic(data) {
  fs.mkdirSync(path.dirname(HA_CONFIG_FILE), { recursive: true, mode: 0o700 });
  const tmp = `${HA_CONFIG_FILE}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n', { mode: 0o600 });
  fs.chmodSync(tmp, 0o600);
  fs.renameSync(tmp, HA_CONFIG_FILE);
}

function sanitizeConfig(raw) {
  const base = defaultHaConfig();
  if (!raw || typeof raw !== 'object') return base;

  const persons = Array.isArray(raw.persons)
    ? raw.persons.filter((id) => typeof id === 'string' && PERSON_ID_RE.test(id)).slice(0, 12)
    : base.persons;

  const ignorePersons = Array.isArray(raw.ignorePersons)
    ? raw.ignorePersons.filter((id) => typeof id === 'string' && PERSON_ID_RE.test(id)).slice(0, 12)
    : base.ignorePersons;

  const indoorTempEntity = typeof raw.indoorTempEntity === 'string' && SENSOR_ID_RE.test(raw.indoorTempEntity)
    ? raw.indoorTempEntity
    : '';

  const outdoorTempEntity = typeof raw.outdoorTempEntity === 'string' && SENSOR_ID_RE.test(raw.outdoorTempEntity)
    ? raw.outdoorTempEntity
    : '';

  const powerEntity = typeof raw.powerEntity === 'string' && SENSOR_ID_RE.test(raw.powerEntity)
    ? raw.powerEntity
    : '';

  const lights = [];
  if (Array.isArray(raw.lights)) {
    const seen = new Set();
    for (const item of raw.lights.slice(0, 8)) {
      const entityId = typeof item === 'string' ? item : item?.entityId;
      if (typeof entityId !== 'string' || !LIGHT_ID_RE.test(entityId) || seen.has(entityId)) continue;
      seen.add(entityId);
      const rawLabel = typeof item === 'object' && typeof item?.label === 'string' ? item.label.trim() : '';
      const label = CTRL_RE.test(rawLabel) ? '' : rawLabel.slice(0, 32);
      lights.push({ entityId, label });
    }
  }

  return {
    version: 1,
    persons,
    ignorePersons,
    indoorTempEntity,
    outdoorTempEntity,
    powerEntity,
    lights
  };
}

let cachedConfig = null;

export function loadHaConfig() {
  if (cachedConfig) return structuredClone(cachedConfig);
  try {
    const raw = JSON.parse(fs.readFileSync(HA_CONFIG_FILE, 'utf8'));
    cachedConfig = sanitizeConfig(raw);
    return structuredClone(cachedConfig);
  } catch {
    cachedConfig = defaultHaConfig();
    try {
      writeAtomic(cachedConfig);
    } catch (err) {
      console.error('[ha] Klarte ikke skrive standard ha.json:', err.message);
    }
    return structuredClone(cachedConfig);
  }
}

export function saveHaConfig(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw httpError(400, 'Ugyldig HA-innstilling');
  }
  const current = loadHaConfig();
  const merged = {
    ...current,
    ...(input.persons !== undefined ? { persons: input.persons } : {}),
    ...(input.ignorePersons !== undefined ? { ignorePersons: input.ignorePersons } : {}),
    ...(input.indoorTempEntity !== undefined ? { indoorTempEntity: input.indoorTempEntity } : {}),
    ...(input.outdoorTempEntity !== undefined ? { outdoorTempEntity: input.outdoorTempEntity } : {}),
    ...(input.powerEntity !== undefined ? { powerEntity: input.powerEntity } : {}),
    ...(input.lights !== undefined ? { lights: input.lights } : {})
  };

  // Valider eksplisitt for tydelige feilmeldinger
  if (merged.indoorTempEntity && !SENSOR_ID_RE.test(merged.indoorTempEntity)) {
    throw httpError(400, 'Ugyldig innetemp-entitet');
  }
  if (merged.outdoorTempEntity && !SENSOR_ID_RE.test(merged.outdoorTempEntity)) {
    throw httpError(400, 'Ugyldig utetemp-entitet');
  }
  if (merged.powerEntity && !SENSOR_ID_RE.test(merged.powerEntity)) {
    throw httpError(400, 'Ugyldig effekt-entitet');
  }
  if (Array.isArray(merged.lights)) {
    for (const item of merged.lights) {
      const eid = typeof item === 'string' ? item : item?.entityId;
      if (typeof eid !== 'string' || !LIGHT_ID_RE.test(eid)) {
        throw httpError(400, 'Kun light.*-entiteter kan velges som lys');
      }
    }
  }

  const clean = sanitizeConfig(merged);
  writeAtomic(clean);
  cachedConfig = clean;
  return structuredClone(clean);
}

function getHaCredentials() {
  const svc = getEffectiveService('ha');
  return {
    enabled: Boolean(svc?.enabled),
    url: svc?.url || '',
    token: svc?.secret || ''
  };
}

async function fetchHaStates() {
  const { enabled, url, token } = getHaCredentials();
  if (!enabled || !url || !token) return null;

  const res = await fetch(`${stripSlash(url)}/api/states`, {
    headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
    redirect: 'error',
    signal: AbortSignal.timeout(TIMEOUT_MS)
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const states = await res.json();
  if (!Array.isArray(states)) throw new Error('Ugyldig HA-svar');
  return states;
}

function readTempFromEntity(entity) {
  if (!entity) return null;
  if (String(entity.entity_id || '').startsWith('weather.')) {
    const t = Number(entity.attributes?.temperature);
    return Number.isFinite(t) ? +t.toFixed(1) : null;
  }
  const v = Number(entity.state);
  return Number.isFinite(v) ? +v.toFixed(1) : null;
}

function readPowerFromEntity(entity) {
  if (!entity) return null;
  const v = Number(entity.state);
  if (!Number.isFinite(v) || v < 0) return null;
  const unit = String(entity.attributes?.unit_of_measurement || 'W').toLowerCase();
  return unit === 'kw' ? Math.round(v * 1000) : Math.round(v);
}

export async function getHomeAssistantWidget() {
  if (isDemoMode()) {
    const lightsOn = demoLights.filter((l) => l.on).length + 1;
    return {
      status: 'ok',
      label: 'oppe',
      people: [
        { entityId: 'person.alex', name: 'Alex', home: true },
        { entityId: 'person.sam', name: 'Sam', home: true }
      ],
      peopleHome: 2,
      peopleTotal: 2,
      lightsOn,
      lightsTotal: 12,
      lights: demoLights.map((l) => ({ ...l })),
      indoorTemp: 21.5,
      indoorName: 'Living Room',
      outdoorTemp: 3.2,
      powerW: 1840
    };
  }
  const { enabled, url, token } = getHaCredentials();
  if (!enabled) return { status: 'disabled', label: 'avslått' };
  if (!url || !token) return { status: 'unconfigured', label: 'ikke koblet' };

  const states = await fetchHaStates();
  const byId = new Map();
  for (const s of states) {
    if (s && typeof s.entity_id === 'string') byId.set(s.entity_id, s);
  }

  const cfg = loadHaConfig();
  const ignoreSet = new Set(cfg.ignorePersons);

  // Personer: bruk valgte personer fra ha.json hvis de finnes i HA, ellers alle person.* unntatt ignorePersons
  let personEntities = cfg.persons
    .filter((id) => !ignoreSet.has(id) && byId.has(id))
    .map((id) => byId.get(id));

  if (personEntities.length === 0) {
    personEntities = states.filter(
      (s) => typeof s?.entity_id === 'string' && s.entity_id.startsWith('person.') && !ignoreSet.has(s.entity_id)
    );
  }

  const people = personEntities.map((p) => ({
    entityId: p.entity_id,
    name: String(p.attributes?.friendly_name || p.entity_id.replace('person.', '')).slice(0, 24),
    home: p.state === 'home'
  }));
  const peopleHome = people.filter((p) => p.home).length;

  // Lys totalt (ekskluder unavailable/unknown)
  const allLights = states.filter(
    (s) =>
      typeof s?.entity_id === 'string' &&
      s.entity_id.startsWith('light.') &&
      s.state !== 'unavailable' &&
      s.state !== 'unknown'
  );
  const lightsTotal = allLights.length;
  const lightsOn = allLights.filter((s) => s.state === 'on').length;

  // Valgte lys for brytere – KUN lys som eksplisitt står i ha.json kan vises og styres
  const pickedLights = [];
  for (const item of cfg.lights) {
    const s = byId.get(item.entityId);
    if (!s) continue;
    pickedLights.push({
      entityId: s.entity_id,
      label: (item.label || String(s.attributes?.friendly_name || s.entity_id.replace('light.', ''))).slice(0, 28),
      on: s.state === 'on',
      available: s.state !== 'unavailable' && s.state !== 'unknown'
    });
  }

  // Temperatur inne / ute
  let indoorTemp = null;
  let indoorName = 'Inne';
  if (cfg.indoorTempEntity && byId.has(cfg.indoorTempEntity)) {
    const e = byId.get(cfg.indoorTempEntity);
    indoorTemp = readTempFromEntity(e);
    indoorName = String(e.attributes?.friendly_name || 'Inne').slice(0, 24);
  }

  let outdoorTemp = null;
  if (cfg.outdoorTempEntity && byId.has(cfg.outdoorTempEntity)) {
    outdoorTemp = readTempFromEntity(byId.get(cfg.outdoorTempEntity));
  }

  if (indoorTemp === null || outdoorTemp === null) {
    const tempSensors = states.filter(
      (s) =>
        typeof s?.entity_id === 'string' &&
        s.entity_id.startsWith('sensor.') &&
        s.attributes?.device_class === 'temperature' &&
        Number.isFinite(Number(s.state))
    );
    if (indoorTemp === null) {
      const cand =
        tempSensors.find((s) => /stue|living|inne|indoor/i.test(s.entity_id + ' ' + (s.attributes?.friendly_name || ''))) ||
        tempSensors.find((s) => !/ute|outdoor|outside|cpu|disk|battery|gpu/i.test(s.entity_id + ' ' + (s.attributes?.friendly_name || '')));
      if (cand) {
        indoorTemp = readTempFromEntity(cand);
        indoorName = String(cand.attributes?.friendly_name || 'Inne').slice(0, 24);
      }
    }
    if (outdoorTemp === null) {
      const outCand =
        tempSensors.find((s) => /ute|outdoor|outside|veranda|terrasse/i.test(s.entity_id + ' ' + (s.attributes?.friendly_name || ''))) ||
        byId.get('weather.forecast_home');
      if (outCand) outdoorTemp = readTempFromEntity(outCand);
    }
  }

  // Strømforbruk (W)
  let powerW = null;
  if (cfg.powerEntity && byId.has(cfg.powerEntity)) {
    powerW = readPowerFromEntity(byId.get(cfg.powerEntity));
  } else {
    for (const s of states) {
      if (typeof s?.entity_id === 'string' && s.entity_id.startsWith('sensor.') && s.attributes?.device_class === 'power') {
        const w = readPowerFromEntity(s);
        if (w !== null && w > 0 && (powerW === null || w > powerW)) {
          powerW = w;
        }
      }
    }
  }

  return {
    status: 'ok',
    label: 'oppe',
    people,
    peopleHome,
    peopleTotal: people.length,
    lightsOn,
    lightsTotal,
    lights: pickedLights,
    indoorTemp,
    indoorName,
    outdoorTemp,
    powerW
  };
}

export async function getHaOptionsForEditor() {
  const cfg = loadHaConfig();
  const { enabled, url, token } = getHaCredentials();
  if (!enabled || !url || !token) {
    return { config: cfg, available: { lights: [], temps: [], powers: [], persons: [] } };
  }

  const states = await fetchHaStates();
  const lights = [];
  const temps = [];
  const powers = [];
  const persons = [];

  for (const s of states) {
    const id = String(s?.entity_id || '');
    const name = String(s?.attributes?.friendly_name || id).slice(0, 40);
    if (id.startsWith('light.') && s.state !== 'unavailable' && s.state !== 'unknown') {
      lights.push({ entityId: id, name, on: s.state === 'on' });
    } else if (id.startsWith('person.')) {
      persons.push({ entityId: id, name });
    } else if (id.startsWith('sensor.') && s.attributes?.device_class === 'temperature') {
      temps.push({ entityId: id, name });
    } else if (id === 'weather.forecast_home') {
      temps.push({ entityId: id, name: name + ' (vær)' });
    } else if (id.startsWith('sensor.') && s.attributes?.device_class === 'power') {
      powers.push({ entityId: id, name });
    }
  }

  lights.sort((a, b) => a.name.localeCompare(b.name));
  temps.sort((a, b) => a.name.localeCompare(b.name));
  powers.sort((a, b) => a.name.localeCompare(b.name));
  persons.sort((a, b) => a.name.localeCompare(b.name));

  return {
    config: cfg,
    available: { lights, temps, powers, persons }
  };
}

export async function toggleHaLight({ entityId, action = 'toggle' }) {
  if (typeof entityId !== 'string' || !LIGHT_ID_RE.test(entityId)) {
    throw httpError(400, 'Invalid light entity (only light.* allowed)');
  }
  if (isDemoMode()) {
    const hit = demoLights.find((l) => l.entityId === entityId);
    if (!hit) throw httpError(403, 'Light is not allowlisted');
    if (action === 'on') hit.on = true;
    else if (action === 'off') hit.on = false;
    else hit.on = !hit.on;
    return { ok: true, entityId, action };
  }
  const cfg = loadHaConfig();
  const allowed = new Set(cfg.lights.map((item) => item.entityId));
  if (!allowed.has(entityId)) {
    throw httpError(403, 'Dette lyset er ikke godkjent i ha.json');
  }
  const serviceMap = { on: 'turn_on', off: 'turn_off', toggle: 'toggle' };
  const service = serviceMap[action];
  if (!service) {
    throw httpError(400, 'Ugyldig handling (bruk on, off eller toggle)');
  }

  const { enabled, url, token } = getHaCredentials();
  if (!enabled) {
    throw httpError(403, 'Home Assistant er slått av i innstillingene');
  }
  if (!url || !token) {
    throw httpError(503, 'Home Assistant er ikke koblet');
  }

  const res = await fetch(`${stripSlash(url)}/api/services/light/${service}`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      Accept: 'application/json'
    },
    body: JSON.stringify({ entity_id: entityId }),
    redirect: 'error',
    signal: AbortSignal.timeout(TIMEOUT_MS)
  });
  if (!res.ok) {
    throw httpError(502, 'Home Assistant avviste lys-kommandoen');
  }
  return { ok: true, entityId, action };
}
