(function () {
  const ALLOWED_COLORS = new Set(['cyan', 'pink', 'purple', 'green', 'amber']);
  const t = (k, vars) => (window.I18N ? window.I18N.t(k, vars) : k);

  const state = {
    csrfToken: '',
    username: '',
    siteTitle: 'Homelab Startpage',
    promptHost: 'homelab',
    refreshSec: 30,
    language: 'en',
    lanHost: '',
    tsHost: '',
    netMode: 'lan',
    editMode: false,
    filterText: '',
    groups: [],
    widgets: null,
    powerDay: 'today',
    editingLinkId: null,
    editingGroupId: null,
    selectedColor: 'cyan',
    pendingDelete: null
  };

  const pad = (n) => String(n).padStart(2, '0');
  const fmtDec = (n, d = 2) => {
    if (typeof n !== 'number') return '--';
    const s = n.toFixed(d);
    return state.language === 'no' ? s.replace('.', ',') : s;
  };
  const fmtNum = (n) => (typeof n === 'number' ? n.toLocaleString(state.language === 'no' ? 'nb-NO' : 'en-US') : '--');

  function stepClass(prefix, pct, min = 0) {
    const clamped = Math.max(min, Math.min(100, Math.round((Number(pct) || 0) / 5) * 5));
    return prefix + '-' + clamped;
  }

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function isSafeHttpUrl(urlStr) {
    try {
      const u = new URL(urlStr);
      return u.protocol === 'http:' || u.protocol === 'https:';
    } catch {
      return false;
    }
  }

  function resolveLinkUrl(link) {
    const base = link?.url || '';
    if (state.netMode === 'ts' && state.tsHost) {
      if (link?.tsUrl && isSafeHttpUrl(link.tsUrl)) return link.tsUrl;
      if (isSafeHttpUrl(base) && state.lanHost) {
        try {
          const u = new URL(base);
          if (u.hostname === state.lanHost) {
            u.hostname = state.tsHost;
            return u.toString();
          }
        } catch {
          // ignore
        }
      }
    }
    return isSafeHttpUrl(base) ? base : '#';
  }

  function getServiceUrl(serviceKey) {
    const host = (state.netMode === 'ts' && state.tsHost) ? state.tsHost : (state.lanHost || window.location.hostname || 'localhost');
    const defaults = {
      ha: `http://${host}:8123`,
      plex: `http://${host}:32400/web`,
      jellyfin: `http://${host}:5000`,
      overseerr: `http://${host}:5055`,
      sonarr: `http://${host}:8989`,
      radarr: `http://${host}:7878`,
      qbittorrent: `http://${host}:8080`,
      jackett: `http://${host}:9117`,
      portainer: `https://${host}:9443`,
      custom: '#'
    };
    const matchNames = {
      ha: 'home assistant',
      plex: 'plex',
      jellyfin: 'jellyfin',
      overseerr: 'overseerr',
      sonarr: 'sonarr',
      radarr: 'radarr',
      qbittorrent: 'qbittorrent',
      jackett: 'jackett',
      portainer: 'portainer',
      custom: (state.widgets?.custom?.name || '').toLowerCase()
    };
    const targetName = matchNames[serviceKey];
    if (targetName) {
      for (const g of state.groups) {
        for (const l of g.links) {
          if (l.title.toLowerCase() === targetName) {
            const resolved = resolveLinkUrl(l);
            if (resolved !== '#') return resolved;
          }
        }
      }
    }
    return defaults[serviceKey] || '#';
  }

  function formatShortDate(iso) {
    if (!iso) return '';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '';
    const days = window.I18N?.getDict()?.daysShort || ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
    return days[d.getDay()] + ' ' + pad(d.getDate()) + '.' + pad(d.getMonth() + 1);
  }

  // ---------- Clock ----------
  const clockBig = document.getElementById('clockBig');
  const mobClock = document.getElementById('mobClock');
  const dateSub = document.getElementById('dateSub');

  function tick() {
    const d = new Date();
    const dict = window.I18N?.getDict() || {};
    const days = Array.isArray(dict.daysShort) ? dict.daysShort : ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
    const months = Array.isArray(dict.monthsShort) ? dict.monthsShort : ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    const hh = pad(d.getHours());
    const mm = pad(d.getMinutes());
    const ss = pad(d.getSeconds());
    clockBig.textContent = hh + ':' + mm + ':' + ss;
    mobClock.textContent = hh + ':' + mm;
    dateSub.textContent = days[d.getDay()] + ' ' + d.getDate() + '. ' + months[d.getMonth()] + ' ' + d.getFullYear();
  }
  tick();
  setInterval(tick, 1000);

  // ---------- Mobile drawer ----------
  const setNav = (open) => document.body.classList.toggle('nav-open', open);
  document.getElementById('openSide').addEventListener('click', () => setNav(true));
  document.getElementById('closeSide').addEventListener('click', () => setNav(false));
  document.getElementById('backdrop').addEventListener('click', () => setNav(false));

  // ---------- LAN / Tailscale ----------
  function detectInitialNetMode() {
    const h = window.location.hostname || '';
    if ((state.tsHost && h === state.tsHost) || h.startsWith('100.')) return 'ts';
    return 'lan';
  }

  function updateNetButtons() {
    document.getElementById('netLanBtn').classList.toggle('active', state.netMode === 'lan');
    document.getElementById('netTsBtn').classList.toggle('active', state.netMode === 'ts');
    const netLabel = state.netMode === 'ts'
      ? ('tailscale' + (state.tsHost ? ' (' + state.tsHost + ')' : ''))
      : ('lan' + (state.lanHost ? ' (' + state.lanHost + ')' : ''));
    document.getElementById('cmdEcho').textContent = '$ status --host=' + state.promptHost + ' --net=' + netLabel;
    updateCardUrls();
  }

  function updateCardUrls() {
    document.getElementById('haCard').href = getServiceUrl('ha');
    document.getElementById('qbitCard').href = getServiceUrl('qbittorrent');
    document.getElementById('customCard').href = getServiceUrl('custom');
    document.getElementById('portainerCard').href = getServiceUrl('portainer');
  }

  document.getElementById('netLanBtn').addEventListener('click', () => {
    state.netMode = 'lan';
    updateNetButtons();
    renderTree();
    renderWidgets();
  });
  document.getElementById('netTsBtn').addEventListener('click', () => {
    state.netMode = 'ts';
    updateNetButtons();
    renderTree();
    renderWidgets();
  });

  // ---------- API helper ----------
  async function apiRequest(url, method = 'GET', body = null) {
    const headers = {};
    const opts = { method, credentials: 'same-origin', headers };
    if (method !== 'GET' && method !== 'HEAD') {
      headers['X-CSRF-Token'] = state.csrfToken;
      if (body !== null) {
        headers['Content-Type'] = 'application/json';
        opts.body = JSON.stringify(body);
      }
    }
    const res = await fetch(url, opts);
    if (res.status === 401) {
      window.location.replace('/login');
      throw new Error('Unauthorized');
    }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || 'Error (' + res.status + ')');
    return data;
  }

  function statusLabel(st) {
    if (st === 'ok') return t('status.ok');
    if (st === 'down') return t('status.down');
    if (st === 'disabled') return t('status.disabled');
    return t('status.unconfigured');
  }

  function liveNoteForTitle(title) {
    const w = state.widgets;
    if (!w) return null;
    const low = title.toLowerCase();
    if (low === 'plex' && w.plex?.status === 'ok') return String(w.plex.activeStreams);
    if (low === 'jellyfin' && w.jellyfin?.status === 'ok') return String(w.jellyfin.activeStreams);
    if (low === 'overseerr' && w.overseerr?.status === 'ok') return String(w.overseerr.pending);
    if (low === 'sonarr' && w.sonarr?.status === 'ok') return String(w.sonarr.seriesCount);
    if (low === 'radarr' && w.radarr?.status === 'ok') return String(w.radarr.moviesCount);
    if (low === 'qbittorrent' && w.qbittorrent?.status === 'ok') return fmtDec(w.qbittorrent.dlSpeedMBs, 1) + ' MB/s';
    if (low === 'jackett' && w.jackett?.status === 'ok') return w.jackett.indexersOk + ' OK';
    if (low === 'home assistant' && w.ha?.status === 'ok') return w.ha.peopleHome + ' ' + t('card.haPeopleUnit');
    if (low === 'portainer' && w.portainer?.status === 'ok') return w.portainer.running + '/' + w.portainer.total;
    if (w.custom?.status === 'ok' && w.custom.name && low === w.custom.name.toLowerCase() && w.custom.online !== null) {
      return String(w.custom.online);
    }
    return null;
  }

  // ---------- Sidebar tree rendering ----------
  const treeNav = document.getElementById('treeNav');
  const sideCount = document.getElementById('sideCount');

  function makeMiniBtn(label, title, extraClass, disabled, onClick) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'mini-btn' + (extraClass ? ' ' + extraClass : '');
    btn.textContent = label;
    btn.title = title;
    btn.disabled = Boolean(disabled);
    btn.addEventListener('click', onClick);
    return btn;
  }

  function renderTree() {
    treeNav.replaceChildren();
    const q = state.filterText.trim().toLowerCase();
    const totalLinks = state.groups.reduce((sum, g) => sum + g.links.length, 0);
    sideCount.textContent = (state.language === 'no' ? '~/tjenester/ (' : '~/services/ (') + totalLinks + ')';

    if (state.groups.length === 0) {
      treeNav.appendChild(el('div', 'empty-hint', state.editMode ? t('nav.emptyNoGroupsEdit') : t('nav.emptyNoGroups')));
      return;
    }

    let renderedGroups = 0;

    state.groups.forEach((group, gIdx) => {
      const visibleLinks = q
        ? group.links.filter((l) => (l.title + ' ' + (l.note || '') + ' ' + group.name).toLowerCase().includes(q))
        : group.links;

      if (q && visibleLinks.length === 0) return;
      renderedGroups++;

      const gWrap = el('div', 'tree-group');
      const dirRow = el('div', 'dir-row');
      dirRow.appendChild(el('div', 'dir-name', '▸ ' + group.name + '/'));

      if (state.editMode) {
        const gActs = el('div', 'mini-actions');
        gActs.appendChild(makeMiniBtn('↑', 'Up', '', gIdx === 0, () => moveGroup(group.id, 'up')));
        gActs.appendChild(makeMiniBtn('↓', 'Down', '', gIdx === state.groups.length - 1, () => moveGroup(group.id, 'down')));
        gActs.appendChild(makeMiniBtn('+', '+', '', false, () => openLinkModal(null, group.id)));
        gActs.appendChild(makeMiniBtn('✎', 'Edit', '', false, () => openGroupModal(group)));
        gActs.appendChild(makeMiniBtn('✕', 'Delete', 'danger', false, () => openDeleteConfirm('group', group)));
        dirRow.appendChild(gActs);
      }

      gWrap.appendChild(dirRow);
      const list = el('div', 'tree-list');

      if (visibleLinks.length === 0) {
        list.appendChild(el('div', 'empty-hint', t('nav.emptyGroup')));
      } else {
        visibleLinks.forEach((link, lIdx) => {
          const row = el('div', 'tree-row');
          const colorClass = ALLOWED_COLORS.has(link.color) ? 'c-' + link.color : 'c-cyan';
          const a = el('a', 'tree-item ' + colorClass);
          const resolved = resolveLinkUrl(link);
          a.href = resolved;
          if (resolved !== '#') {
            a.target = '_blank';
            a.rel = 'noopener noreferrer';
          }

          const left = el('span', 'tree-l');
          left.appendChild(el('span', 'branch', lIdx === visibleLinks.length - 1 ? '└─' : '├─'));
          left.appendChild(el('span', 't-dot'));
          left.appendChild(el('span', 't-name', link.title));
          a.appendChild(left);

          if (!state.editMode) {
            const noteText = liveNoteForTitle(link.title) || link.note;
            if (noteText) a.appendChild(el('span', 't-stat', noteText));
          }

          row.appendChild(a);

          if (state.editMode) {
            const origIdx = group.links.findIndex((x) => x.id === link.id);
            const lActs = el('div', 'mini-actions');
            lActs.appendChild(makeMiniBtn('↑', 'Up', '', origIdx <= 0, () => moveLink(link.id, 'up')));
            lActs.appendChild(makeMiniBtn('↓', 'Down', '', origIdx === group.links.length - 1, () => moveLink(link.id, 'down')));
            lActs.appendChild(makeMiniBtn('✎', 'Edit', '', false, () => openLinkModal(link, group.id)));
            lActs.appendChild(makeMiniBtn('✕', 'Delete', 'danger', false, () => openDeleteConfirm('link', link)));
            row.appendChild(lActs);
          }

          list.appendChild(row);
        });
      }

      gWrap.appendChild(list);
      treeNav.appendChild(gWrap);
    });

    if (q && renderedGroups === 0) {
      treeNav.appendChild(el('div', 'empty-hint', t('nav.noMatches', { q: state.filterText.trim() })));
    }
  }

  // ---------- Widget rendering ----------
  function renderStateMessage(container, statusObj, unconfHint) {
    container.replaceChildren();
    const isDown = statusObj?.status === 'down';
    const badge = el('span', 'state-pill ' + (isDown ? 'state-down' : 'state-off'), statusLabel(statusObj?.status));
    container.appendChild(badge);
    container.appendChild(el('p', 'muted', isDown ? t('status.downDetail') : (unconfHint || t('status.unconfiguredDetail'))));
  }

  function renderHtop(sys, portainer) {
    const badge = document.getElementById('htopBadge');
    if (portainer?.status === 'ok') {
      badge.textContent = portainer.running + '/' + portainer.total + ' UP';
      badge.className = portainer.stopped > 0 ? 'warn-txt' : 'ok-txt';
    } else {
      badge.textContent = sys?.status === 'ok' ? 'UP' : 'DOWN';
      badge.className = sys?.status === 'ok' ? 'ok-txt' : 'warn-txt';
    }

    if (sys?.status !== 'ok') return;

    document.getElementById('cpuBar').className = 'bar-cyan ' + stepClass('w', sys.cpuPct, 5);
    document.getElementById('cpuVal').textContent = sys.cpuPct + ' %';

    document.getElementById('ramBar').className = 'bar-purple ' + stepClass('w', sys.ramPct, 5);
    document.getElementById('ramVal').textContent = fmtDec(sys.ramUsedGb, 1) + '/' + sys.ramTotalGb.toFixed(0) + 'G';

    document.getElementById('diskBar').className = 'bar-pink ' + stepClass('w', sys.diskPct, 5);
    const diskVal = document.getElementById('diskVal');
    diskVal.textContent = sys.diskPct + ' %';
    diskVal.className = 'h-val' + (sys.diskPct >= 75 ? ' warn-txt' : '');

    document.getElementById('htopMeta').textContent = t('nav.diskMeta', {
      used: fmtDec(sys.diskUsedGb, 1),
      total: sys.diskTotalGb.toFixed(0),
      up: sys.uptimeText
    });
  }

  function renderPower(p) {
    const panel = document.getElementById('powerPanel');
    const body = document.getElementById('powerBody');
    const title = document.getElementById('powerTitle');
    const sub = document.getElementById('powerSub');

    if (p?.status === 'disabled') {
      panel.hidden = true;
      return;
    }
    panel.hidden = false;

    if (!p || p.status !== 'ok') {
      title.textContent = t('card.powerDefaultTitle');
      sub.textContent = statusLabel(p?.status);
      return renderStateMessage(body, p, t('card.powerSetup'));
    }

    title.textContent = t('card.powerTitle', { zone: p.zone });
    sub.textContent = p.inclVat ? t('card.powerVat') : 'hvakosterstrommen.no';

    const hasTomorrow = Boolean(p.tomorrow && Array.isArray(p.tomorrow.hours) && p.tomorrow.hours.length > 0);
    if (state.powerDay === 'tomorrow' && !hasTomorrow) state.powerDay = 'today';
    const dayData = state.powerDay === 'tomorrow' ? p.tomorrow : p.today;

    body.replaceChildren();

    const head = el('div', 'price-head');
    const big = el('div', 'p-big');
    big.appendChild(document.createTextNode(fmtDec(p.currentPrice, 2) + ' '));
    big.appendChild(el('small', '', t('card.powerNow', { from: pad(p.currentHour), to: pad((p.currentHour + 1) % 24) })));
    head.appendChild(big);

    const tabs = el('div', 'tabs');
    const btnToday = el('button', 'tab-btn' + (state.powerDay === 'today' ? ' active' : ''), t('card.today'));
    btnToday.type = 'button';
    btnToday.addEventListener('click', () => { state.powerDay = 'today'; renderPower(p); });
    const btnTom = el('button', 'tab-btn' + (state.powerDay === 'tomorrow' ? ' active' : ''), hasTomorrow ? t('card.tomorrow') : t('card.tomorrowWait'));
    btnTom.type = 'button';
    btnTom.disabled = !hasTomorrow;
    btnTom.addEventListener('click', () => { state.powerDay = 'tomorrow'; renderPower(p); });
    tabs.appendChild(btnToday);
    tabs.appendChild(btnTom);
    head.appendChild(tabs);
    body.appendChild(head);

    const chips = el('div', 'p-chips');
    chips.appendChild(el('span', 'ok-txt', t('card.min', { val: fmtDec(dayData.min.price, 2), h: pad(dayData.min.hour) })));
    chips.appendChild(el('span', 'pink-txt', t('card.max', { val: fmtDec(dayData.max.price, 2), h: pad(dayData.max.hour) })));
    chips.appendChild(el('span', 'muted-txt', t('card.avg', { val: fmtDec(dayData.avg, 2) })));
    body.appendChild(chips);

    const chartWrap = el('div', 'chart-wrap');
    const bars = el('div', 'bars');
    const note = el('div', 'p-note', t('card.powerHint'));

    const maxPrice = Math.max(0.1, dayData.max.price);
    dayData.hours.forEach((hObj) => {
      const col = el('div', 'b-col');
      if (hObj.hour === dayData.min.hour) col.classList.add('min');
      else if (hObj.hour === dayData.max.hour) col.classList.add('max');
      if (state.powerDay === 'today' && hObj.hour === p.currentHour) col.classList.add('now');

      const pct = Math.max(10, Math.round((hObj.price / (maxPrice * 1.06)) * 100));
      col.appendChild(el('i', stepClass('h', pct, 10)));
      const lbl = (state.powerDay === 'today' ? t('card.today') : t('card.tomorrow')) +
        ' ' + pad(hObj.hour) + ':00–' + pad((hObj.hour + 1) % 24) + ':00 → ' + fmtDec(hObj.price, 2) + ' kr/kWh (' + p.zone + ')';
      col.title = lbl;
      const show = () => { note.textContent = lbl; };
      col.addEventListener('mouseenter', show);
      col.addEventListener('click', show);
      bars.appendChild(col);
    });

    chartWrap.appendChild(bars);
    const axis = el('div', 'axis');
    ['00', '06', '12', '18', '23'].forEach((tm) => axis.appendChild(el('span', '', tm)));
    chartWrap.appendChild(axis);
    body.appendChild(chartWrap);
    body.appendChild(note);
  }

  function renderWeather(w) {
    const body = document.getElementById('weatherBody');
    const title = document.getElementById('weatherTitle');
    const sub = document.getElementById('weatherSub');

    if (!w || w.status !== 'ok') {
      title.textContent = t('card.weatherDefaultTitle');
      sub.textContent = statusLabel(w?.status);
      return renderStateMessage(body, w, t('card.weatherSetup'));
    }

    title.textContent = t('card.weatherTitle', { place: w.place });
    sub.textContent = 'MET / Yr';
    body.replaceChildren();

    const hero = el('div', 'wx-hero');
    const left = el('div', 'wx-left');
    left.appendChild(el('span', 'wx-ico', w.now.icon || '☁'));
    const leftTxt = el('div');
    leftTxt.appendChild(el('div', 'wx-temp', (w.now.temp !== null ? w.now.temp : '--') + ' °C'));
    leftTxt.appendChild(el('div', 'muted', w.now.text || ''));
    left.appendChild(leftTxt);
    hero.appendChild(left);

    const right = el('div', 'wx-right');
    const r1 = el('div');
    r1.appendChild(document.createTextNode(t('card.precip')));
    r1.appendChild(el('b', '', fmtDec(w.now.precip, 1) + ' mm'));
    const r2 = el('div');
    r2.appendChild(document.createTextNode(t('card.wind')));
    r2.appendChild(el('b', '', (w.now.wind !== null ? w.now.wind : '--') + ' m/s ' + (w.now.windDir || '')));
    right.appendChild(r1);
    right.appendChild(r2);
    hero.appendChild(right);
    body.appendChild(hero);

    if (Array.isArray(w.hours) && w.hours.length > 0) {
      const strip = el('div', 'wx-strip');
      w.hours.forEach((h) => {
        const cell = el('div', 'wx-cell');
        cell.appendChild(el('div', 't', h.time));
        cell.appendChild(el('div', 'v', (h.icon || '') + ' ' + (h.temp !== null ? h.temp + '°' : '--')));
        cell.appendChild(el('div', 'r', fmtDec(h.precip, 1) + ' mm · ' + (h.wind ?? '--') + ' m/s'));
        strip.appendChild(cell);
      });
      body.appendChild(strip);
    }

    if (Array.isArray(w.days) && w.days.length > 0) {
      const table = el('table', 'wx-table');
      const thead = el('thead');
      const trH = el('tr');
      [t('card.colDay'), t('card.colWeather'), t('card.colTemp'), t('card.colPrecipWind')].forEach((h) => trH.appendChild(el('th', '', h)));
      thead.appendChild(trH);
      table.appendChild(thead);

      const tbody = el('tbody');
      w.days.forEach((d) => {
        const tr = el('tr');
        tr.appendChild(el('td', '', d.day));
        tr.appendChild(el('td', '', (d.icon || '') + ' ' + (d.text || '')));
        tr.appendChild(el('td', '', (d.minTemp ?? '--') + '° / ' + (d.maxTemp ?? '--') + '°'));
        tr.appendChild(el('td', '', fmtDec(d.precip, 1) + ' mm · ' + (d.wind ?? '--') + ' m/s'));
        tbody.appendChild(tr);
      });
      table.appendChild(tbody);
      body.appendChild(table);
    }
  }

  function renderHa(ha) {
    const panel = document.getElementById('haPanel');
    const body = document.getElementById('haBody');
    const status = document.getElementById('haStatus');
    if (ha?.status === 'disabled') {
      panel.hidden = true;
      return;
    }
    panel.hidden = false;
    status.textContent = ha?.status === 'ok'
      ? t('card.haLightsStatus', { on: ha.lightsOn, total: ha.lightsTotal })
      : statusLabel(ha?.status);
    if (!ha || ha.status !== 'ok') {
      return renderStateMessage(body, ha);
    }
    body.replaceChildren();

    const grid = el('div', 'kpi-4');
    const items = [
      [t('card.haHome'), ha.peopleHome + (ha.peopleTotal ? '/' + ha.peopleTotal : '') + ' ' + t('card.haPeopleUnit'), ''],
      [t('card.haLights'), ha.lightsOn + '/' + ha.lightsTotal, 'amber-txt'],
      [ha.indoorName || t('card.haIndoor'), ha.indoorTemp !== null ? fmtDec(ha.indoorTemp, 1) + ' °C' : '--', 'cyan-txt'],
      [t('card.haOutdoor'), ha.outdoorTemp !== null ? fmtDec(ha.outdoorTemp, 1) + ' °C' : (ha.powerW !== null ? fmtNum(ha.powerW) + ' W' : '--'), 'cyan-txt']
    ];
    items.forEach(([k, v, cls]) => {
      const box = el('div', 'kpi');
      box.appendChild(el('small', '', k));
      box.appendChild(el('b', cls, v));
      grid.appendChild(box);
    });
    body.appendChild(grid);

    if (Array.isArray(ha.people) && ha.people.length > 0) {
      const pRow = el('div', 'people-row');
      ha.people.forEach((p) => {
        pRow.appendChild(el('span', 'person-chip' + (p.home ? ' home' : ''), (p.home ? '● ' : '○ ') + p.name));
      });
      if (ha.powerW !== null && ha.outdoorTemp !== null) {
        pRow.appendChild(el('span', 'person-chip amber-txt', '⚡ ' + fmtNum(ha.powerW) + ' W'));
      }
      body.appendChild(pRow);
    }

    if (Array.isArray(ha.lights) && ha.lights.length > 0) {
      const swGrid = el('div', 'sw-grid');
      ha.lights.forEach((l) => {
        const btn = el('button', 'sw-btn' + (l.on ? ' on' : ''));
        btn.type = 'button';
        btn.disabled = !l.available;
        btn.appendChild(el('span', 'sw-name', l.label));
        btn.appendChild(el('span', '', l.on ? '[ON]' : '[OFF]'));
        btn.addEventListener('click', async () => {
          btn.disabled = true;
          try {
            const res = await apiRequest('/api/ha/light/toggle', 'POST', { entityId: l.entityId, action: 'toggle' });
            if (res.ha && state.widgets) {
              state.widgets.ha = res.ha;
              renderHa(res.ha);
              renderTree();
              document.getElementById('statusRight').textContent = t('nav.lightUpdated');
            }
          } catch (err) {
            document.getElementById('statusRight').textContent = err.message;
            btn.disabled = false;
          }
        });
        swGrid.appendChild(btn);
      });
      body.appendChild(swGrid);
    } else {
      const pickBtn = el('button', 'ha-pick-btn', t('card.haPickLights'));
      pickBtn.type = 'button';
      pickBtn.addEventListener('click', () => document.getElementById('haConfigBtn').click());
      body.appendChild(pickBtn);
    }
  }

  function renderQbit(q) {
    const card = document.getElementById('qbitCard');
    const body = document.getElementById('qbitBody');
    const status = document.getElementById('qbitStatus');
    if (q?.status === 'disabled') {
      card.hidden = true;
      return;
    }
    card.hidden = false;
    status.textContent = q?.status === 'ok' ? (q.leeching + ' leech / ' + q.seeding + ' seed') : statusLabel(q?.status);
    if (!q || q.status !== 'ok') {
      return renderStateMessage(body, q);
    }
    body.replaceChildren();

    const grid = el('div', 'kpi-grid');
    const dlBox = el('div', 'kpi');
    dlBox.appendChild(el('small', '', t('card.qbitDl')));
    dlBox.appendChild(el('b', 'cyan-txt', '↓ ' + fmtDec(q.dlSpeedMBs, 1) + ' MB/s'));
    const ulBox = el('div', 'kpi');
    ulBox.appendChild(el('small', '', t('card.qbitUl')));
    ulBox.appendChild(el('b', 'pink-txt', '↑ ' + fmtDec(q.ulSpeedMBs, 1) + ' MB/s'));
    grid.appendChild(dlBox);
    grid.appendChild(ulBox);
    body.appendChild(grid);

    if (Array.isArray(q.active) && q.active.length > 0) {
      q.active.forEach((tr) => {
        const box = el('div', 'kpi');
        const top = el('div', 'kv');
        top.appendChild(el('span', 'k', tr.name));
        top.appendChild(el('span', 'v', tr.progressPct + '%'));
        box.appendChild(top);
        const track = el('div', 'bar-track');
        track.appendChild(el('i', 'bar-cyan ' + stepClass('w', tr.progressPct, 0)));
        box.appendChild(track);
        body.appendChild(box);
      });
    } else {
      body.appendChild(el('p', 'muted', t('card.qbitNone', { seed: q.seeding })));
    }
  }

  function makeServiceSubCard(serviceKey, label, colorClass, statusObj) {
    const a = el('a', 'sub-link');
    a.href = getServiceUrl(serviceKey);
    a.target = '_blank';
    a.rel = 'noopener noreferrer';

    const head = el('div', 'sub-head');
    head.appendChild(el('b', colorClass, label + ' ↗'));
    const badgeClass = statusObj?.status === 'ok' ? 'state-ok' : statusObj?.status === 'down' ? 'state-down' : 'state-off';
    head.appendChild(el('span', 'state-pill ' + badgeClass, statusLabel(statusObj?.status)));
    a.appendChild(head);
    return a;
  }

  function renderMedia(plex, jelly, over) {
    const panel = document.getElementById('mediaPanel');
    const body = document.getElementById('mediaBody');
    const status = document.getElementById('mediaStatus');
    const anyEnabled = plex?.status !== 'disabled' || jelly?.status !== 'disabled' || over?.status !== 'disabled';
    panel.hidden = !anyEnabled;
    if (!anyEnabled) return;

    const totalStreams = (plex?.status === 'ok' ? plex.activeStreams : 0) + (jelly?.status === 'ok' ? jelly.activeStreams : 0);
    status.textContent = totalStreams > 0 ? t('card.mediaStreams', { n: totalStreams }) : t('card.mediaNoStreams');
    body.replaceChildren();

    if (plex?.status !== 'disabled') {
      const pCard = makeServiceSubCard('plex', 'PLEX', 'amber-txt', plex);
      if (plex?.status === 'ok') {
        if (plex.streams.length > 0) {
          plex.streams.forEach((s) => {
            const r = el('div', 'kv');
            r.appendChild(el('span', 'k', s.user + ' → ' + s.title));
            r.appendChild(el('span', 'v', s.progressPct + '%'));
            pCard.appendChild(r);
          });
        } else {
          pCard.appendChild(el('div', 'muted', t('card.mediaIdle')));
        }
        pCard.appendChild(el('div', 'muted', t('card.mediaMoviesShows', { m: fmtNum(plex.movies), s: fmtNum(plex.shows) })));
      } else {
        pCard.appendChild(el('div', 'muted', plex?.status === 'down' ? t('status.down') : t('status.unconfiguredDetail')));
      }
      body.appendChild(pCard);
    }

    if (jelly?.status !== 'disabled') {
      const jCard = makeServiceSubCard('jellyfin', 'JELLYFIN', 'purple-txt', jelly);
      if (jelly?.status === 'ok') {
        if (jelly.streams.length > 0) {
          jelly.streams.forEach((s) => {
            const r = el('div', 'kv');
            r.appendChild(el('span', 'k', s.user + ' → ' + s.title));
            r.appendChild(el('span', 'v', s.progressPct + '%'));
            jCard.appendChild(r);
          });
        } else {
          jCard.appendChild(el('div', 'muted', t('card.mediaIdle')));
        }
        jCard.appendChild(el('div', 'muted', t('card.mediaJellyCounts', { m: fmtNum(jelly.movies), s: fmtNum(jelly.series), e: fmtNum(jelly.episodes) })));
      } else {
        jCard.appendChild(el('div', 'muted', jelly?.status === 'down' ? t('status.down') : t('status.unconfiguredDetail')));
      }
      body.appendChild(jCard);
    }

    if (over?.status !== 'disabled') {
      const oCard = makeServiceSubCard('overseerr', 'OVERSEERR', 'cyan-txt', over);
      if (over?.status === 'ok') {
        const r = el('div', 'kv');
        r.appendChild(el('span', 'k', t('card.overRequests')));
        r.appendChild(el('span', 'v', t('card.overSummary', { p: over.pending, a: over.approved, v: over.available })));
        oCard.appendChild(r);
        if (over.latestTitle) {
          const r2 = el('div', 'kv');
          r2.appendChild(el('span', 'k', t('card.overLatest')));
          r2.appendChild(el('span', 'v', over.latestTitle));
          oCard.appendChild(r2);
        }
      } else {
        oCard.appendChild(el('div', 'muted', over?.status === 'down' ? t('status.down') : t('status.unconfiguredDetail')));
      }
      body.appendChild(oCard);
    }
  }

  function renderArr(sonarr, radarr, jackett) {
    const panel = document.getElementById('arrPanel');
    const body = document.getElementById('arrBody');
    const status = document.getElementById('arrStatus');
    const anyEnabled = sonarr?.status !== 'disabled' || radarr?.status !== 'disabled' || jackett?.status !== 'disabled';
    panel.hidden = !anyEnabled;
    if (!anyEnabled) return;

    status.textContent = jackett?.status === 'ok' ? ('Jackett ' + jackett.indexersOk + ' OK') : statusLabel(jackett?.status);
    body.replaceChildren();

    if (sonarr?.status !== 'disabled') {
      const sCard = makeServiceSubCard('sonarr', 'SONARR', 'cyan-txt', sonarr);
      if (sonarr?.status === 'ok') {
        const r = el('div', 'kv');
        r.appendChild(el('span', 'k', t('card.arrSeries', { n: fmtNum(sonarr.seriesCount) })));
        r.appendChild(el('span', 'v', t('card.arrQueueMiss', { q: sonarr.queueCount, m: sonarr.missingCount })));
        sCard.appendChild(r);
        sonarr.upcoming.slice(0, 3).forEach((ep) => {
          const row = el('div', 'kv');
          row.appendChild(el('span', 'k', formatShortDate(ep.date)));
          row.appendChild(el('span', 'v', ep.title));
          sCard.appendChild(row);
        });
      } else {
        sCard.appendChild(el('div', 'muted', sonarr?.status === 'down' ? t('status.down') : t('status.unconfiguredDetail')));
      }
      body.appendChild(sCard);
    }

    if (radarr?.status !== 'disabled') {
      const rCard = makeServiceSubCard('radarr', 'RADARR', 'amber-txt', radarr);
      if (radarr?.status === 'ok') {
        const r = el('div', 'kv');
        r.appendChild(el('span', 'k', t('card.arrMovies', { n: fmtNum(radarr.moviesCount) })));
        r.appendChild(el('span', 'v', t('card.arrQueueMiss', { q: radarr.queueCount, m: radarr.missingCount })));
        rCard.appendChild(r);
        radarr.upcoming.slice(0, 2).forEach((m) => {
          const row = el('div', 'kv');
          row.appendChild(el('span', 'k', formatShortDate(m.date)));
          row.appendChild(el('span', 'v', m.title));
          rCard.appendChild(row);
        });
      } else {
        rCard.appendChild(el('div', 'muted', radarr?.status === 'down' ? t('status.down') : t('status.unconfiguredDetail')));
      }
      body.appendChild(rCard);
    }

    if (jackett?.status !== 'disabled') {
      const jCard = makeServiceSubCard('jackett', 'JACKETT', 'ok-txt', jackett);
      if (jackett?.status === 'ok') {
        jCard.appendChild(el('div', 'muted', t('card.arrIndexers', { n: jackett.indexersOk })));
      } else {
        jCard.appendChild(el('div', 'muted', jackett?.status === 'down' ? t('status.down') : t('status.unconfiguredDetail')));
      }
      body.appendChild(jCard);
    }
  }

  function renderCustom(c) {
    const card = document.getElementById('customCard');
    const body = document.getElementById('customBody');
    const status = document.getElementById('customStatus');
    const title = document.getElementById('customTitle');
    if (!c || c.status === 'disabled') {
      card.hidden = true;
      return;
    }
    card.hidden = false;
    title.textContent = c.name || 'Custom Service';
    status.textContent = statusLabel(c.status);
    if (c.status !== 'ok') {
      return renderStateMessage(body, c);
    }
    body.replaceChildren();
    if (typeof c.online === 'number') {
      const big = el('div', 'bua-big');
      big.appendChild(el('span', 'bua-num', String(c.online)));
      big.appendChild(el('span', 'muted', t('card.customOnline', { n: '' }).trim()));
      body.appendChild(big);
    }
    body.appendChild(el('p', 'muted', t('card.customHint', { name: c.name || 'service' })));
  }

  function renderPortainer(p) {
    const card = document.getElementById('portainerCard');
    const body = document.getElementById('portainerBody');
    const status = document.getElementById('portainerStatus');
    if (p?.status === 'disabled') {
      card.hidden = true;
      return;
    }
    card.hidden = false;
    status.textContent = p?.status === 'ok'
      ? t('card.portainerUp', { run: p.running, total: p.total })
      : statusLabel(p?.status);
    if (!p || p.status !== 'ok') {
      return renderStateMessage(body, p);
    }
    body.replaceChildren();
    const grid = el('div', 'ctr-grid');
    p.containers.forEach((c) => {
      const item = el('div', 'ctr-item' + (c.running ? '' : ' stopped'));
      item.appendChild(el('span', 'ctr-name', c.name));
      item.appendChild(el('span', c.running ? 'ok-txt' : 'pink-txt', c.running ? t('status.ok') : t('status.stopped')));
      grid.appendChild(item);
    });
    body.appendChild(grid);
  }

  function renderWidgets() {
    const w = state.widgets;
    if (!w) return;
    renderHtop(w.system, w.portainer);
    renderPower(w.power);
    renderWeather(w.weather);
    renderHa(w.ha);
    renderQbit(w.qbittorrent);
    renderMedia(w.plex, w.jellyfin, w.overseerr);
    renderArr(w.sonarr, w.radarr, w.jackett);
    renderCustom(w.custom);
    renderPortainer(w.portainer);

    document.getElementById('rowTop').hidden = document.getElementById('powerPanel').hidden && document.getElementById('weatherPanel').hidden;
    document.getElementById('rowMid1').hidden = document.getElementById('haPanel').hidden && document.getElementById('qbitCard').hidden;
    document.getElementById('rowMid2').hidden = document.getElementById('mediaPanel').hidden && document.getElementById('arrPanel').hidden;
    document.getElementById('rowBottom').hidden = document.getElementById('customCard').hidden && document.getElementById('portainerCard').hidden;

    const parts = [];
    if (w.power?.status === 'ok' && w.power.zone) parts.push(w.power.zone);
    if (w.weather?.status === 'ok' && w.weather.place) parts.push(w.weather.place);
    document.getElementById('sbMeta').textContent = parts.join(' · ') || 'ok';
    updateCardUrls();
  }

  const refreshBtn = document.getElementById('refreshBtn');
  async function loadWidgets(force = false) {
    if (force) refreshBtn.disabled = true;
    try {
      const url = force ? '/api/widgets?refresh=1' : '/api/widgets';
      state.widgets = await apiRequest(url, 'GET');
      renderWidgets();
      renderTree();
      const d = new Date(state.widgets.fetchedAt || Date.now());
      document.getElementById('statusRight').textContent = t('nav.updatedAt', {
        time: pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds())
      });
    } catch {
      document.getElementById('statusRight').textContent = t('nav.refreshError');
    } finally {
      refreshBtn.disabled = false;
    }
  }

  refreshBtn.addEventListener('click', () => loadWidgets(true));

  // ---------- Edit mode & search ----------
  const editToggleBtn = document.getElementById('editToggleBtn');
  const editToolbar = document.getElementById('editToolbar');

  editToggleBtn.addEventListener('click', () => {
    state.editMode = !state.editMode;
    editToggleBtn.classList.toggle('active', state.editMode);
    editToggleBtn.setAttribute('aria-pressed', String(state.editMode));
    editToggleBtn.textContent = state.editMode ? t('nav.done') : t('nav.edit');
    editToolbar.hidden = !state.editMode;
    renderTree();
  });

  document.getElementById('sideSearch').addEventListener('input', (e) => {
    state.filterText = e.target.value;
    renderTree();
  });

  // ---------- Modals ----------
  function closeAllModals() {
    document.getElementById('linkModal').hidden = true;
    document.getElementById('groupModal').hidden = true;
    document.getElementById('confirmModal').hidden = true;
    document.getElementById('haModal').hidden = true;
    state.pendingDelete = null;
  }

  document.querySelectorAll('[data-close-modal]').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.getElementById(btn.dataset.closeModal).hidden = true;
    });
  });

  ['linkModal', 'groupModal', 'confirmModal', 'haModal'].forEach((id) => {
    const modal = document.getElementById(id);
    modal.addEventListener('click', (e) => {
      if (e.target === modal) modal.hidden = true;
    });
  });

  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    const anyModal = !document.getElementById('linkModal').hidden ||
      !document.getElementById('groupModal').hidden ||
      !document.getElementById('confirmModal').hidden ||
      !document.getElementById('haModal').hidden;
    if (anyModal) closeAllModals();
    else if (document.body.classList.contains('nav-open')) setNav(false);
  });

  // ---------- Home Assistant config modal ----------
  const haModal = document.getElementById('haModal');
  const haError = document.getElementById('haError');
  const haPersonList = document.getElementById('haPersonList');
  const haLightList = document.getElementById('haLightList');
  const haIndoorSel = document.getElementById('haIndoorSel');
  const haOutdoorSel = document.getElementById('haOutdoorSel');
  const haPowerSel = document.getElementById('haPowerSel');

  function fillSelect(sel, options, selectedVal) {
    sel.replaceChildren();
    const autoOpt = document.createElement('option');
    autoOpt.value = '';
    autoOpt.textContent = t('modal.haAuto');
    sel.appendChild(autoOpt);
    options.forEach((o) => {
      const opt = document.createElement('option');
      opt.value = o.entityId;
      opt.textContent = o.name + ' (' + o.entityId + ')';
      sel.appendChild(opt);
    });
    sel.value = selectedVal || '';
  }

  document.getElementById('haConfigBtn').addEventListener('click', async () => {
    haError.hidden = true;
    haError.textContent = '';
    haPersonList.replaceChildren(el('div', 'muted', t('nav.loading')));
    haLightList.replaceChildren(el('div', 'muted', t('nav.loading')));
    haModal.hidden = false;
    try {
      const data = await apiRequest('/api/ha/config', 'GET');
      const cfg = data.config || {};
      const av = data.available || {};

      haPersonList.replaceChildren();
      const selectedPersons = new Set(cfg.persons || []);
      (av.persons || []).forEach((p) => {
        const lbl = el('label', 'check-item');
        const cb = document.createElement('input');
        cb.type = 'checkbox';
        cb.value = p.entityId;
        cb.checked = selectedPersons.has(p.entityId);
        lbl.appendChild(cb);
        lbl.appendChild(document.createTextNode(p.name + ' (' + p.entityId + ')'));
        haPersonList.appendChild(lbl);
      });
      if ((av.persons || []).length === 0) {
        haPersonList.appendChild(el('div', 'muted', '—'));
      }

      fillSelect(haIndoorSel, av.temps || [], cfg.indoorTempEntity);
      fillSelect(haOutdoorSel, av.temps || [], cfg.outdoorTempEntity);
      fillSelect(haPowerSel, av.powers || [], cfg.powerEntity);

      haLightList.replaceChildren();
      const selectedLights = new Set((cfg.lights || []).map((x) => x.entityId));
      (av.lights || []).forEach((l) => {
        const lbl = el('label', 'check-item');
        const cb = document.createElement('input');
        cb.type = 'checkbox';
        cb.value = l.entityId;
        cb.checked = selectedLights.has(l.entityId);
        lbl.appendChild(cb);
        lbl.appendChild(document.createTextNode(l.name + (l.on ? ' [ON]' : ' [OFF]')));
        haLightList.appendChild(lbl);
      });
      if ((av.lights || []).length === 0) {
        haLightList.appendChild(el('div', 'muted', '—'));
      }
    } catch (err) {
      haError.textContent = err.message;
      haError.hidden = false;
    }
  });

  document.getElementById('haForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    haError.hidden = true;
    const persons = Array.from(haPersonList.querySelectorAll('input[type="checkbox"]:checked')).map((c) => c.value);
    const lights = Array.from(haLightList.querySelectorAll('input[type="checkbox"]:checked')).slice(0, 8).map((c) => ({
      entityId: c.value,
      label: ''
    }));
    const payload = {
      persons,
      indoorTempEntity: haIndoorSel.value,
      outdoorTempEntity: haOutdoorSel.value,
      powerEntity: haPowerSel.value,
      lights
    };
    const btn = document.getElementById('haSaveBtn');
    btn.disabled = true;
    try {
      const res = await apiRequest('/api/ha/config', 'PUT', payload);
      if (res.ha && state.widgets) {
        state.widgets.ha = res.ha;
        renderHa(res.ha);
        renderTree();
      }
      haModal.hidden = true;
      document.getElementById('statusRight').textContent = t('nav.haSaved');
    } catch (err) {
      haError.textContent = err.message;
      haError.hidden = false;
    } finally {
      btn.disabled = false;
    }
  });

  // ---------- Link / group modals ----------
  const colorChips = document.querySelectorAll('#colorPicker .color-chip');
  function setColorChoice(color) {
    state.selectedColor = ALLOWED_COLORS.has(color) ? color : 'cyan';
    colorChips.forEach((chip) => chip.classList.toggle('active', chip.dataset.color === state.selectedColor));
  }
  colorChips.forEach((chip) => chip.addEventListener('click', () => setColorChoice(chip.dataset.color)));

  const linkModal = document.getElementById('linkModal');
  const linkError = document.getElementById('linkError');
  const fGroup = document.getElementById('fGroup');
  const fTitle = document.getElementById('fTitle');
  const fUrl = document.getElementById('fUrl');
  const fTsUrl = document.getElementById('fTsUrl');
  const fNote = document.getElementById('fNote');

  function openLinkModal(link, defaultGroupId) {
    if (state.groups.length === 0) {
      openGroupModal(null);
      return;
    }
    fGroup.replaceChildren();
    state.groups.forEach((g) => {
      const opt = document.createElement('option');
      opt.value = g.id;
      opt.textContent = g.name;
      fGroup.appendChild(opt);
    });
    state.editingLinkId = link ? link.id : null;
    document.getElementById('linkModalTitle').textContent = link ? t('modal.editLink') : t('modal.newLink');
    fGroup.value = defaultGroupId || state.groups[0].id;
    fTitle.value = link ? link.title : '';
    fUrl.value = link ? link.url : '';
    fTsUrl.value = link ? (link.tsUrl || '') : '';
    fNote.value = link ? (link.note || '') : '';
    setColorChoice(link ? link.color : 'cyan');
    linkError.hidden = true;
    linkError.textContent = '';
    linkModal.hidden = false;
    fTitle.focus();
  }

  document.getElementById('addLinkBtn').addEventListener('click', () => openLinkModal(null, null));

  document.getElementById('linkForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    linkError.hidden = true;
    const payload = {
      groupId: fGroup.value,
      title: fTitle.value.trim(),
      url: fUrl.value.trim(),
      tsUrl: fTsUrl.value.trim(),
      note: fNote.value.trim(),
      color: state.selectedColor
    };
    const btn = document.getElementById('linkSaveBtn');
    btn.disabled = true;
    try {
      const data = state.editingLinkId
        ? await apiRequest('/api/links/items/' + encodeURIComponent(state.editingLinkId), 'PUT', payload)
        : await apiRequest('/api/links/items', 'POST', payload);
      state.groups = data.groups;
      updateCardUrls();
      renderTree();
      linkModal.hidden = true;
      document.getElementById('statusRight').textContent = t('nav.savedLink');
    } catch (err) {
      linkError.textContent = err.message;
      linkError.hidden = false;
    } finally {
      btn.disabled = false;
    }
  });

  const groupModal = document.getElementById('groupModal');
  const groupError = document.getElementById('groupError');
  const fGroupName = document.getElementById('fGroupName');

  function openGroupModal(group) {
    state.editingGroupId = group ? group.id : null;
    document.getElementById('groupModalTitle').textContent = group ? t('modal.renameGroup') : t('modal.newGroup');
    fGroupName.value = group ? group.name : '';
    groupError.hidden = true;
    groupError.textContent = '';
    groupModal.hidden = false;
    fGroupName.focus();
  }

  document.getElementById('addGroupBtn').addEventListener('click', () => openGroupModal(null));

  document.getElementById('groupForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    groupError.hidden = true;
    const payload = { name: fGroupName.value.trim() };
    const btn = document.getElementById('groupSaveBtn');
    btn.disabled = true;
    try {
      const data = state.editingGroupId
        ? await apiRequest('/api/links/groups/' + encodeURIComponent(state.editingGroupId), 'PUT', payload)
        : await apiRequest('/api/links/groups', 'POST', payload);
      state.groups = data.groups;
      renderTree();
      groupModal.hidden = true;
      document.getElementById('statusRight').textContent = t('nav.savedGroup');
    } catch (err) {
      groupError.textContent = err.message;
      groupError.hidden = false;
    } finally {
      btn.disabled = false;
    }
  });

  async function moveGroup(groupId, direction) {
    try {
      const data = await apiRequest('/api/links/groups/' + encodeURIComponent(groupId) + '/move', 'POST', { direction });
      state.groups = data.groups;
      renderTree();
    } catch (err) {
      document.getElementById('statusRight').textContent = err.message;
    }
  }

  async function moveLink(itemId, direction) {
    try {
      const data = await apiRequest('/api/links/items/' + encodeURIComponent(itemId) + '/move', 'POST', { direction });
      state.groups = data.groups;
      renderTree();
    } catch (err) {
      document.getElementById('statusRight').textContent = err.message;
    }
  }

  const confirmModal = document.getElementById('confirmModal');
  const confirmError = document.getElementById('confirmError');

  function openDeleteConfirm(kind, obj) {
    state.pendingDelete = { kind, id: obj.id };
    confirmError.hidden = true;
    confirmError.textContent = '';
    const txt = document.getElementById('confirmText');
    if (kind === 'group') {
      const n = obj.links.length;
      txt.textContent = n > 0
        ? t('modal.deleteGroupText', { name: obj.name, n })
        : t('modal.deleteEmptyGroupText', { name: obj.name });
    } else {
      txt.textContent = t('modal.deleteLinkText', { name: obj.title });
    }
    confirmModal.hidden = false;
  }

  document.getElementById('confirmDeleteBtn').addEventListener('click', async () => {
    if (!state.pendingDelete) return;
    const { kind, id } = state.pendingDelete;
    const btn = document.getElementById('confirmDeleteBtn');
    btn.disabled = true;
    confirmError.hidden = true;
    try {
      const path = kind === 'group'
        ? '/api/links/groups/' + encodeURIComponent(id)
        : '/api/links/items/' + encodeURIComponent(id);
      const data = await apiRequest(path, 'DELETE');
      state.groups = data.groups;
      updateCardUrls();
      renderTree();
      confirmModal.hidden = true;
      state.pendingDelete = null;
      document.getElementById('statusRight').textContent = t('nav.deleted');
    } catch (err) {
      confirmError.textContent = err.message;
      confirmError.hidden = false;
    } finally {
      btn.disabled = false;
    }
  });

  // ---------- Boot ----------
  const logoutBtn = document.getElementById('logoutBtn');

  async function init() {
    try {
      const me = await apiRequest('/api/auth/me', 'GET');
      state.csrfToken = me.csrfToken || '';
      state.username = me.username || 'admin';
      logoutBtn.disabled = !state.csrfToken;
      document.getElementById('sideUser').textContent = state.username;

      if (me.ui) {
        state.language = me.ui.language === 'no' ? 'no' : 'en';
        if (window.I18N) await window.I18N.load(state.language);
        if (me.ui.siteTitle) {
          state.siteTitle = me.ui.siteTitle;
          document.title = state.siteTitle;
        }
        if (me.ui.promptHost) {
          state.promptHost = me.ui.promptHost;
          document.getElementById('sideHost').textContent = state.promptHost;
          document.getElementById('mobHost').textContent = state.promptHost;
          document.getElementById('htopTitle').textContent = 'htop :: ' + state.promptHost;
          document.getElementById('sbHost').textContent = '[0] ' + state.promptHost;
        }
        state.lanHost = me.ui.lanHost || '';
        state.tsHost = me.ui.tsHost || '';
        if (me.ui.refreshSec) state.refreshSec = me.ui.refreshSec;
      } else if (window.I18N) {
        await window.I18N.load('en');
      }
      tick();

      const linksData = await apiRequest('/api/links', 'GET');
      state.groups = Array.isArray(linksData.groups) ? linksData.groups : [];
      if (linksData.lanHost !== undefined) state.lanHost = linksData.lanHost;
      if (linksData.tsHost !== undefined) state.tsHost = linksData.tsHost;
      state.netMode = detectInitialNetMode();
      updateNetButtons();
      renderTree();

      await loadWidgets(false);
      const intervalMs = Math.max(10, Math.min(300, state.refreshSec || 30)) * 1000;
      setInterval(() => {
        if (!document.hidden) loadWidgets(false);
      }, intervalMs);
    } catch {
      document.getElementById('statusRight').textContent = t('nav.offline');
    }
  }
  init();

  logoutBtn.addEventListener('click', async () => {
    if (!state.csrfToken) return;
    logoutBtn.disabled = true;
    try {
      await apiRequest('/api/auth/logout', 'POST', {});
    } finally {
      window.location.replace('/login');
    }
  });
})();
