/* Wall Panel Client — STRICT ES5 ONLY for iPad 4 (iOS 10.3.3, Safari 10.1)
   No const/let, no arrow functions, no template literals, no fetch, no async/await,
   no optional chaining, no nullish coalescing, no innerHTML, no inline styles. */
(function () {
  'use strict';

  var STRINGS = {
    en: {
      pairTitle: 'PAIR WALL PANEL',
      pairHint: 'Enter the 8-digit pairing code created in Admin > Panel.',
      connect: 'Connect',
      connecting: 'Connecting ...',
      pairNeed8: 'Enter all 8 digits',
      pairErrDefault: 'Invalid or expired pairing code',
      offlineServer: 'DISCONNECTED — Cannot reach server',
      offlineHa: 'DISCONNECTED — Home Assistant is unreachable',
      emptyPanel: 'No tiles configured yet. Open Admin > Panel to add controls.',
      alarmDisarmed: 'DISARMED',
      alarmArmedAway: 'ARMED AWAY',
      alarmArmedHome: 'ARMED HOME',
      alarmArmedNight: 'ARMED NIGHT',
      alarmArming: 'ARMING ...',
      alarmPending: 'PENDING ...',
      alarmTriggered: 'TRIGGERED!',
      alarmUnknown: 'UNKNOWN',
      btnAway: 'Away',
      btnHome: 'Home',
      btnNight: 'Night',
      btnDisarm: 'Disarm',
      alarmModalTitle: 'Enter alarm code',
      alarmTargetPrefix: 'Action: ',
      alarmNeedCode: 'Enter 4 to 8 digits',
      alarmWrongCode: 'Wrong code',
      cancel: 'Cancel',
      confirmTitle: 'Are you sure?',
      confirmYes: 'Yes',
      confirmNo: 'No',
      stateOn: 'ON',
      stateOff: 'OFF',
      stateLocked: 'LOCKED',
      stateUnlocked: 'UNLOCKED',
      stateUnavailable: 'N/A',
      statePlaying: 'PLAYING',
      statePaused: 'PAUSED',
      stateIdle: 'IDLE',
      lightsOnCount: ' lights on',
      allLightsOff: 'All lights off',
      lightTurnOn: 'Turn ON',
      lightTurnOff: 'Turn OFF',
      nothingPlaying: 'Nothing playing',
      actionSent: 'Sent: ',
      actionFailed: 'Action failed'
    },
    no: {
      pairTitle: 'PAR VEGGPANEL',
      pairHint: 'Skriv inn den 8-sifrede paringskoden laget i Admin > Panel.',
      connect: 'Koble til',
      connecting: 'Kobler til ...',
      pairNeed8: 'Skriv inn alle 8 sifrene',
      pairErrDefault: 'Ugyldig eller utl\u00f8pt paringskode',
      offlineServer: 'FRAKOBLET \u2013 F\u00e5r ikke kontakt med serveren',
      offlineHa: 'FRAKOBLET \u2013 Home Assistant svarer ikke',
      emptyPanel: 'Ingen fliser lagt til enn\u00e5. \u00c5pne Admin > Panel for \u00e5 legge til knapper.',
      alarmDisarmed: 'AV',
      alarmArmedAway: 'BORTE',
      alarmArmedHome: 'HJEMME',
      alarmArmedNight: 'NATT',
      alarmArming: 'AKTIVERER ...',
      alarmPending: 'VENTER ...',
      alarmTriggered: 'UTL\u00d8ST!',
      alarmUnknown: 'UKJENT',
      btnAway: 'Borte',
      btnHome: 'Hjemme',
      btnNight: 'Natt',
      btnDisarm: 'Av',
      alarmModalTitle: 'Skriv inn alarmkode',
      alarmTargetPrefix: 'Handling: ',
      alarmNeedCode: 'Skriv inn 4\u20138 siffer',
      alarmWrongCode: 'Feil kode',
      cancel: 'Avbryt',
      confirmTitle: 'Er du sikker?',
      confirmYes: 'Ja',
      confirmNo: 'Nei',
      stateOn: 'P\u00c5',
      stateOff: 'AV',
      stateLocked: 'L\u00c5ST',
      stateUnlocked: '\u00c5PEN',
      stateUnavailable: 'NEDE',
      statePlaying: 'SPILLER',
      statePaused: 'PAUSE',
      stateIdle: 'STILLE',
      lightsOnCount: ' lys p\u00e5',
      allLightsOff: 'Alle lys av',
      lightTurnOn: 'Sl\u00e5 P\u00c5',
      lightTurnOff: 'Sl\u00e5 AV',
      nothingPlaying: 'Ingenting spilles',
      actionSent: 'Utf\u00f8rt: ',
      actionFailed: 'Handlingen feilet'
    }
  };

  var state = {
    lang: 'en',
    csrfToken: '',
    authenticated: false,
    activeSection: '',
    panelData: null,
    pollTimer: null,
    pollInFlight: false,
    busy: false,
    pairCode: '',
    alarmTileId: '',
    alarmAction: '',
    alarmCode: '',
    confirmFn: null,
    toastTimer: null
  };

  // DOM references
  var elOfflineBanner = document.getElementById('offlineBanner');
  var elOfflineText = document.getElementById('offlineText');
  var elToastBar = document.getElementById('toastBar');

  var elPairView = document.getElementById('pairView');
  var elPairTitle = document.getElementById('pairTitle');
  var elPairHint = document.getElementById('pairHint');
  var elPairCodeDisplay = document.getElementById('pairCodeDisplay');
  var elPairError = document.getElementById('pairError');
  var elPairKeypad = document.getElementById('pairKeypad');
  var elPairClearBtn = document.getElementById('pairClearBtn');
  var elPairBackBtn = document.getElementById('pairBackBtn');
  var elPairSubmitBtn = document.getElementById('pairSubmitBtn');

  var elPanelView = document.getElementById('panelView');
  var elPanelTitle = document.getElementById('panelTitle');
  var elSectionTabs = document.getElementById('sectionTabs');
  var elConnDot = document.getElementById('connDot');
  var elClockText = document.getElementById('clockText');
  var elTileArea = document.getElementById('tileArea');

  var elAlarmModal = document.getElementById('alarmModal');
  var elAlarmModalTitle = document.getElementById('alarmModalTitle');
  var elAlarmTargetBadge = document.getElementById('alarmTargetBadge');
  var elAlarmCodeDisplay = document.getElementById('alarmCodeDisplay');
  var elAlarmError = document.getElementById('alarmError');
  var elAlarmKeypad = document.getElementById('alarmKeypad');
  var elAlarmBackBtn = document.getElementById('alarmBackBtn');
  var elAlarmOkBtn = document.getElementById('alarmOkBtn');
  var elAlarmCancelBtn = document.getElementById('alarmCancelBtn');
  var elAlarmCancelTop = document.getElementById('alarmCancelTop');

  var elConfirmModal = document.getElementById('confirmModal');
  var elConfirmTitle = document.getElementById('confirmTitle');
  var elConfirmDesc = document.getElementById('confirmDesc');
  var elConfirmYesBtn = document.getElementById('confirmYesBtn');
  var elConfirmNoBtn = document.getElementById('confirmNoBtn');

  function t(key) {
    var dict = STRINGS[state.lang] || STRINGS.en;
    if (dict[key] !== undefined) return dict[key];
    return STRINGS.en[key] || key;
  }

  function clearNode(node) {
    while (node.firstChild) {
      node.removeChild(node.firstChild);
    }
  }

  function hasClass(el, cls) {
    return (' ' + el.className + ' ').indexOf(' ' + cls + ' ') !== -1;
  }

  function addClass(el, cls) {
    if (!hasClass(el, cls)) {
      el.className = el.className ? (el.className + ' ' + cls) : cls;
    }
  }

  function removeClass(el, cls) {
    if (hasClass(el, cls)) {
      el.className = (' ' + el.className + ' ').replace(' ' + cls + ' ', ' ').replace(/^\s+|\s+$/g, '');
    }
  }

  function setHidden(el, hidden) {
    if (hidden) {
      addClass(el, 'is-hidden');
    } else {
      removeClass(el, 'is-hidden');
    }
  }

  function createEl(tag, className, text) {
    var el = document.createElement(tag);
    if (className) el.className = className;
    if (text !== undefined && text !== null) el.textContent = String(text);
    return el;
  }

  function roundStep5(pct) {
    var n = Math.round(pct / 5) * 5;
    if (n < 0) n = 0;
    if (n > 100) n = 100;
    return n;
  }

  function setLanguage(lang) {
    state.lang = (lang === 'no') ? 'no' : 'en';
    document.documentElement.lang = state.lang;
    elPairTitle.textContent = t('pairTitle');
    elPairHint.textContent = t('pairHint');
    elPairSubmitBtn.textContent = t('connect');
    elAlarmModalTitle.textContent = t('alarmModalTitle');
    elAlarmCancelBtn.textContent = t('cancel');
    elConfirmTitle.textContent = t('confirmTitle');
    elConfirmYesBtn.textContent = t('confirmYes');
    elConfirmNoBtn.textContent = t('confirmNo');
  }

  function showToast(msg, isErr) {
    if (state.toastTimer) {
      clearTimeout(state.toastTimer);
      state.toastTimer = null;
    }
    elToastBar.textContent = msg;
    if (isErr) {
      addClass(elToastBar, 'toast-err');
    } else {
      removeClass(elToastBar, 'toast-err');
    }
    setHidden(elToastBar, false);
    state.toastTimer = setTimeout(function () {
      setHidden(elToastBar, true);
      state.toastTimer = null;
    }, 2600);
  }

  function setOffline(mode) {
    if (!mode) {
      setHidden(elOfflineBanner, true);
      removeClass(elConnDot, 'conn-bad');
      addClass(elConnDot, 'conn-ok');
      return;
    }
    elOfflineText.textContent = (mode === 'ha') ? t('offlineHa') : t('offlineServer');
    setHidden(elOfflineBanner, false);
    removeClass(elConnDot, 'conn-ok');
    addClass(elConnDot, 'conn-bad');
  }

  function xhrJson(method, url, body, cb) {
    var xhr = new XMLHttpRequest();
    xhr.open(method, url, true);
    xhr.timeout = 8000;
    xhr.setRequestHeader('Accept', 'application/json');
    if (method !== 'GET' && method !== 'HEAD') {
      xhr.setRequestHeader('Content-Type', 'application/json');
      if (state.csrfToken) {
        xhr.setRequestHeader('X-CSRF-Token', state.csrfToken);
      }
    }
    xhr.onreadystatechange = function () {
      if (xhr.readyState !== 4) return;
      var parsed = null;
      try {
        parsed = xhr.responseText ? JSON.parse(xhr.responseText) : null;
      } catch (e) {
        parsed = null;
      }
      cb(xhr.status, parsed);
    };
    xhr.onerror = function () {
      cb(0, null);
    };
    xhr.ontimeout = function () {
      cb(0, null);
    };
    if (body !== null && body !== undefined) {
      xhr.send(JSON.stringify(body));
    } else {
      xhr.send();
    }
  }

  // ---------- Clock ----------
  function updateClock() {
    var now = new Date();
    var hh = String(now.getHours());
    var mm = String(now.getMinutes());
    if (hh.length < 2) hh = '0' + hh;
    if (mm.length < 2) mm = '0' + mm;
    elClockText.textContent = hh + ':' + mm;
  }

  // ---------- Pairing Screen ----------
  function renderPairCode() {
    var chars = [];
    var i;
    for (i = 0; i < 8; i++) {
      chars.push(i < state.pairCode.length ? state.pairCode.charAt(i) : '_');
    }
    elPairCodeDisplay.textContent = chars.slice(0, 4).join(' ') + '   ' + chars.slice(4, 8).join(' ');
  }

  function showPairError(msg) {
    if (!msg) {
      setHidden(elPairError, true);
      elPairError.textContent = '';
    } else {
      elPairError.textContent = msg;
      setHidden(elPairError, false);
    }
  }

  function showPairView() {
    stopPolling();
    state.authenticated = false;
    state.csrfToken = '';
    state.pairCode = '';
    closeAlarmModal();
    closeConfirmModal();
    renderPairCode();
    showPairError('');
    setOffline(null);
    setHidden(elPanelView, true);
    setHidden(elPairView, false);
  }

  function showPanelView() {
    setHidden(elPairView, true);
    setHidden(elPanelView, false);
    state.authenticated = true;
    fetchState(true);
    startPolling();
  }

  function submitPairCode() {
    if (state.pairCode.length !== 8) {
      showPairError(t('pairNeed8'));
      return;
    }
    showPairError('');
    elPairSubmitBtn.disabled = true;
    elPairSubmitBtn.textContent = t('connecting');

    var codeToSend = state.pairCode;
    state.pairCode = '';
    renderPairCode();

    xhrJson('POST', '/api/panel/pair', { code: codeToSend }, function (status, data) {
      elPairSubmitBtn.disabled = false;
      elPairSubmitBtn.textContent = t('connect');
      if (status === 200 && data && data.ok) {
        if (data.language) setLanguage(data.language);
        state.csrfToken = data.csrfToken || '';
        showPanelView();
        return;
      }
      if (status === 0) {
        showPairError(t('offlineServer'));
        return;
      }
      showPairError((data && data.error) ? data.error : t('pairErrDefault'));
    });
  }

  // ---------- Alarm Modal ----------
  function renderAlarmCode() {
    var dots = [];
    var len = state.alarmCode.length;
    var total = len > 4 ? len : 4;
    var i;
    for (i = 0; i < total; i++) {
      dots.push(i < len ? '\u25cf' : '_');
    }
    elAlarmCodeDisplay.textContent = dots.join(' ');
  }

  function showAlarmError(msg) {
    if (!msg) {
      setHidden(elAlarmError, true);
      elAlarmError.textContent = '';
    } else {
      elAlarmError.textContent = msg;
      setHidden(elAlarmError, false);
    }
  }

  function openAlarmModal(tileId, action, label) {
    state.alarmTileId = tileId;
    state.alarmAction = action;
    state.alarmCode = '';
    elAlarmTargetBadge.textContent = t('alarmTargetPrefix') + label;
    renderAlarmCode();
    showAlarmError('');
    elAlarmOkBtn.disabled = false;
    setHidden(elAlarmModal, false);
  }

  function closeAlarmModal() {
    state.alarmCode = '';
    state.alarmTileId = '';
    state.alarmAction = '';
    renderAlarmCode();
    showAlarmError('');
    setHidden(elAlarmModal, true);
  }

  function submitAlarmCode() {
    if (state.alarmCode.length < 4 || state.alarmCode.length > 8) {
      showAlarmError(t('alarmNeedCode'));
      return;
    }
    var payload = {
      tileId: state.alarmTileId,
      action: state.alarmAction,
      code: state.alarmCode
    };
    // Clear code from memory immediately
    state.alarmCode = '';
    renderAlarmCode();
    showAlarmError('');
    elAlarmOkBtn.disabled = true;

    xhrJson('POST', '/api/panel/action', payload, function (status, data) {
      payload.code = '';
      elAlarmOkBtn.disabled = false;
      if (status === 200 && data && data.ok) {
        closeAlarmModal();
        applyPanelState(data);
        return;
      }
      if (status === 401) {
        showPairView();
        return;
      }
      if (status === 0) {
        showAlarmError(t('offlineServer'));
        return;
      }
      showAlarmError((data && data.error) ? data.error : t('alarmWrongCode'));
    });
  }

  // ---------- Confirmation Modal ----------
  function openConfirmModal(descText, onConfirm) {
    state.confirmFn = onConfirm;
    elConfirmDesc.textContent = descText;
    setHidden(elConfirmModal, false);
  }

  function closeConfirmModal() {
    state.confirmFn = null;
    setHidden(elConfirmModal, true);
  }

  // ---------- Execute Non-Alarm Action ----------
  function sendAction(payload, feedbackLabel) {
    if (state.busy) return;
    state.busy = true;
    xhrJson('POST', '/api/panel/action', payload, function (status, data) {
      state.busy = false;
      if (status === 200 && data && data.ok) {
        applyPanelState(data);
        if (feedbackLabel) {
          showToast(t('actionSent') + feedbackLabel, false);
        }
        return;
      }
      if (status === 401) {
        showPairView();
        return;
      }
      if (status === 0) {
        setOffline('server');
        showToast(t('offlineServer'), true);
        return;
      }
      showToast((data && data.error) ? data.error : t('actionFailed'), true);
    });
  }

  // ---------- Polling ----------
  function fetchState(isInitial) {
    if (!state.authenticated || state.pollInFlight) return;
    state.pollInFlight = true;
    xhrJson('GET', '/api/panel/state', null, function (status, data) {
      state.pollInFlight = false;
      if (status === 200 && data && data.ok) {
        applyPanelState(data);
        return;
      }
      if (status === 401) {
        showPairView();
        return;
      }
      if (status === 0 || status >= 500 || isInitial) {
        setOffline('server');
      }
    });
  }

  function startPolling() {
    stopPolling();
    state.pollTimer = setInterval(function () {
      fetchState(false);
    }, 3000);
  }

  function stopPolling() {
    if (state.pollTimer) {
      clearInterval(state.pollTimer);
      state.pollTimer = null;
    }
  }

  // ---------- Rendering ----------
  function applyPanelState(data) {
    state.panelData = data;
    setOffline(data.haConnected ? null : 'ha');
    elPanelTitle.textContent = data.title || 'Wall Panel';
    document.title = data.title || 'Wall Panel';

    var sections = data.sections || [];
    var hasActive = false;
    var i;
    for (i = 0; i < sections.length; i++) {
      if (sections[i].id === state.activeSection) {
        hasActive = true;
        break;
      }
    }
    if (!hasActive && sections.length > 0) {
      state.activeSection = sections[0].id;
    }

    renderSectionTabs(sections);
    renderTiles(data.tiles || []);
  }

  function makeTabHandler(secId) {
    return function () {
      state.activeSection = secId;
      if (state.panelData) {
        renderSectionTabs(state.panelData.sections || []);
        renderTiles(state.panelData.tiles || []);
      }
    };
  }

  function renderSectionTabs(sections) {
    clearNode(elSectionTabs);
    if (sections.length <= 1) return;
    var i, sec, btn;
    for (i = 0; i < sections.length; i++) {
      sec = sections[i];
      btn = createEl('button', 'sec-tab' + (sec.id === state.activeSection ? ' is-active' : ''), sec.label);
      btn.type = 'button';
      btn.addEventListener('click', makeTabHandler(sec.id));
      elSectionTabs.appendChild(btn);
    }
  }

  function alarmStateMeta(st) {
    if (st === 'disarmed') return { label: t('alarmDisarmed'), cardCls: 'alarm-disarmed', badgeCls: 'st-disarmed' };
    if (st === 'armed_away') return { label: t('alarmArmedAway'), cardCls: 'alarm-armed', badgeCls: 'st-armed' };
    if (st === 'armed_home') return { label: t('alarmArmedHome'), cardCls: 'alarm-armed', badgeCls: 'st-armed' };
    if (st === 'armed_night') return { label: t('alarmArmedNight'), cardCls: 'alarm-armed', badgeCls: 'st-armed' };
    if (st === 'arming') return { label: t('alarmArming'), cardCls: 'alarm-pending', badgeCls: 'st-pending' };
    if (st === 'pending') return { label: t('alarmPending'), cardCls: 'alarm-pending', badgeCls: 'st-pending' };
    if (st === 'triggered') return { label: t('alarmTriggered'), cardCls: 'alarm-triggered', badgeCls: 'st-triggered' };
    return { label: t('alarmUnknown'), cardCls: '', badgeCls: '' };
  }

  function makeAlarmBtnHandler(tileId, action, label) {
    return function () {
      openAlarmModal(tileId, action, label);
    };
  }

  function buildAlarmTile(tile) {
    var wrap = createEl('div', 'tile-wrap-wide');
    var meta = alarmStateMeta(tile.state);
    var card = createEl('section', 'tile-card alarm-card ' + meta.cardCls);

    var head = createEl('div', 'card-head-row');
    var left = createEl('div', 'card-title-group');
    left.appendChild(createEl('span', 'tile-icon', tile.icon || '!'));
    left.appendChild(createEl('span', 'card-title', tile.name));
    head.appendChild(left);
    head.appendChild(createEl('span', 'alarm-status-badge ' + meta.badgeCls, meta.label));
    card.appendChild(head);

    var row = createEl('div', 'alarm-btn-row');
    var buttons = [
      { action: 'arm_away', label: t('btnAway'), activeState: 'armed_away', extra: '' },
      { action: 'arm_home', label: t('btnHome'), activeState: 'armed_home', extra: '' },
      { action: 'arm_night', label: t('btnNight'), activeState: 'armed_night', extra: '' },
      { action: 'disarm', label: t('btnDisarm'), activeState: 'disarmed', extra: ' act-disarm' }
    ];
    var i, item, b, cls;
    for (i = 0; i < buttons.length; i++) {
      item = buttons[i];
      cls = 'alarm-act-btn' + item.extra + (tile.state === item.activeState ? ' is-current' : '');
      b = createEl('button', cls, item.label);
      b.type = 'button';
      b.addEventListener('click', makeAlarmBtnHandler(tile.id, item.action, item.label));
      row.appendChild(b);
    }
    card.appendChild(row);
    wrap.appendChild(card);
    return wrap;
  }

  function makeLightToggleHandler(tile) {
    return function () {
      var act = (tile.state === 'on') ? 'turn_off' : 'turn_on';
      var run = function () {
        sendAction({ tileId: tile.id, action: act }, tile.name);
      };
      if (tile.confirm) {
        openConfirmModal(tile.name, run);
      } else {
        run();
      }
    };
  }

  function makeLightStepHandler(tile, deltaPct) {
    return function () {
      var curBr = (typeof tile.brightness === 'number') ? tile.brightness : (tile.state === 'on' ? 255 : 0);
      var curPct = Math.round((curBr / 255) * 100);
      var nextPct = curPct + deltaPct;
      if (nextPct < 10) nextPct = 10;
      if (nextPct > 100) nextPct = 100;
      var nextBr = Math.round((nextPct / 100) * 255);
      sendAction({ tileId: tile.id, action: 'turn_on', brightness: nextBr }, null);
    };
  }

  function buildLightTile(tile) {
    var isOn = (tile.state === 'on');
    var pct = 0;
    if (isOn) {
      pct = (typeof tile.brightness === 'number') ? Math.round((tile.brightness / 255) * 100) : 100;
    }
    var wrap = createEl('div', 'tile-wrap-half');
    var card = createEl('section', 'tile-card light-card' + (isOn ? ' state-on' : ''));

    var head = createEl('div', 'card-head-row');
    var left = createEl('div', 'card-title-group');
    left.appendChild(createEl('span', 'tile-icon', tile.icon || '\u2600'));
    left.appendChild(createEl('span', 'card-title', tile.name));
    head.appendChild(left);
    head.appendChild(createEl('span', 'tile-pill ' + (isOn ? 'pill-on' : ''), isOn ? (t('stateOn') + ' ' + pct + '%') : t('stateOff')));
    card.appendChild(head);

    var row = createEl('div', 'ctrl-row');
    var btnToggle = createEl('button', 'ctrl-btn ctrl-btn-wide' + (isOn ? ' ctrl-btn-active' : ''), isOn ? t('lightTurnOff') : t('lightTurnOn'));
    btnToggle.type = 'button';
    btnToggle.addEventListener('click', makeLightToggleHandler(tile));

    var btnDown = createEl('button', 'ctrl-btn', '\u2212');
    btnDown.type = 'button';
    btnDown.addEventListener('click', makeLightStepHandler(tile, -15));

    var btnUp = createEl('button', 'ctrl-btn', '+');
    btnUp.type = 'button';
    btnUp.addEventListener('click', makeLightStepHandler(tile, 15));

    row.appendChild(btnToggle);
    row.appendChild(btnDown);
    row.appendChild(btnUp);
    card.appendChild(row);

    var barWrap = createEl('div', 'bar-wrap');
    var track = createEl('div', 'bar-track');
    track.appendChild(createEl('div', 'bar-fill w-' + roundStep5(pct)));
    barWrap.appendChild(track);
    barWrap.appendChild(createEl('span', 'bar-label', pct + '%'));
    card.appendChild(barWrap);

    wrap.appendChild(card);
    return wrap;
  }

  function makeMediaHandler(tileId, action, extra) {
    return function () {
      var payload = { tileId: tileId, action: action };
      if (extra && extra.volume !== undefined) payload.volume = extra.volume;
      sendAction(payload, null);
    };
  }

  function buildMediaTile(tile) {
    var playing = (tile.state === 'playing');
    var paused = (tile.state === 'paused');
    var pillText = playing ? t('statePlaying') : (paused ? t('statePaused') : t('stateIdle'));
    var pillCls = playing ? 'pill-on' : (paused ? 'pill-warn' : '');
    var volPct = (typeof tile.volumeLevel === 'number') ? Math.round(tile.volumeLevel * 100) : 0;

    var wrap = createEl('div', 'tile-wrap-wide');
    var card = createEl('section', 'tile-card media-card' + (playing ? ' state-playing' : ''));

    var head = createEl('div', 'card-head-row');
    var left = createEl('div', 'card-title-group');
    left.appendChild(createEl('span', 'tile-icon', tile.icon || '\u266a'));
    left.appendChild(createEl('span', 'card-title', tile.name));
    head.appendChild(left);
    head.appendChild(createEl('span', 'tile-pill ' + pillCls, pillText));
    card.appendChild(head);

    var meta = createEl('div', 'media-meta');
    meta.appendChild(createEl('div', 'media-track', tile.mediaTitle || t('nothingPlaying')));
    var subParts = [];
    if (tile.mediaArtist) subParts.push(tile.mediaArtist);
    if (tile.source) subParts.push(tile.source);
    meta.appendChild(createEl('div', 'media-artist', subParts.join(' \u00b7 ')));
    card.appendChild(meta);

    var row = createEl('div', 'ctrl-row');
    var bPrev = createEl('button', 'ctrl-btn', '\u00ab');
    bPrev.type = 'button';
    bPrev.addEventListener('click', makeMediaHandler(tile.id, 'media_previous_track', null));

    var bPlay = createEl('button', 'ctrl-btn ctrl-btn-wide' + (playing ? ' ctrl-btn-active' : ''), playing ? '\u2016' : '\u25ba');
    bPlay.type = 'button';
    bPlay.addEventListener('click', makeMediaHandler(tile.id, 'media_play_pause', null));

    var bNext = createEl('button', 'ctrl-btn', '\u00bb');
    bNext.type = 'button';
    bNext.addEventListener('click', makeMediaHandler(tile.id, 'media_next_track', null));

    var bVolDown = createEl('button', 'ctrl-btn', 'Vol \u2212');
    bVolDown.type = 'button';
    bVolDown.addEventListener('click', makeMediaHandler(tile.id, 'volume_down', null));

    var bVolUp = createEl('button', 'ctrl-btn', 'Vol +');
    bVolUp.type = 'button';
    bVolUp.addEventListener('click', makeMediaHandler(tile.id, 'volume_up', null));

    row.appendChild(bPrev);
    row.appendChild(bPlay);
    row.appendChild(bNext);
    row.appendChild(bVolDown);
    row.appendChild(bVolUp);
    card.appendChild(row);

    var barWrap = createEl('div', 'bar-wrap');
    var track = createEl('div', 'bar-track');
    track.appendChild(createEl('div', 'bar-fill bar-pink w-' + roundStep5(volPct)));
    barWrap.appendChild(track);
    barWrap.appendChild(createEl('span', 'bar-label', volPct + '%'));
    card.appendChild(barWrap);

    wrap.appendChild(card);
    return wrap;
  }

  function makeStandardTileHandler(tile, actionName, confirmLabel) {
    return function () {
      var run = function () {
        sendAction({ tileId: tile.id, action: actionName }, tile.name);
      };
      if (tile.confirm) {
        openConfirmModal(confirmLabel || tile.name, run);
      } else {
        run();
      }
    };
  }

  function buildStandardTile(tile) {
    var wrap = createEl('div', 'tile-wrap');
    var btnCls = 'tile-btn state-off';
    var pillText = '';
    var pillCls = '';
    var subText = '';
    var actionName = 'press';

    if (tile.type === 'lock') {
      var locked = (tile.state === 'locked');
      var unlocked = (tile.state === 'unlocked');
      actionName = unlocked ? 'lock' : 'unlock';
      btnCls = 'tile-btn ' + (unlocked ? 'state-warn' : 'state-off');
      pillText = locked ? t('stateLocked') : (unlocked ? t('stateUnlocked') : t('stateUnavailable'));
      pillCls = locked ? 'pill-ok' : (unlocked ? 'pill-warn' : 'pill-bad');
    } else if (tile.type === 'all_lights_off') {
      actionName = 'turn_off';
      var cnt = (typeof tile.lightsOn === 'number') ? tile.lightsOn : 0;
      btnCls = 'tile-btn ' + (cnt > 0 ? 'state-danger' : 'state-off');
      pillText = cnt > 0 ? (cnt + t('lightsOnCount')) : t('allLightsOff');
      pillCls = cnt > 0 ? 'pill-warn' : 'pill-ok';
    } else if (tile.type === 'input_boolean') {
      actionName = 'toggle';
      var on = (tile.state === 'on');
      btnCls = 'tile-btn ' + (on ? 'state-on' : 'state-off');
      pillText = on ? t('stateOn') : (tile.state === 'off' ? t('stateOff') : t('stateUnavailable'));
      pillCls = on ? 'pill-on' : '';
    } else if (tile.type === 'button') {
      actionName = 'press';
      btnCls = 'tile-btn state-off';
      pillText = '';
    } else if (tile.type === 'script') {
      actionName = 'turn_on';
      btnCls = 'tile-btn state-off';
      pillText = '';
    }

    var btn = createEl('button', btnCls);
    btn.type = 'button';

    var top = createEl('div', 'tile-top');
    top.appendChild(createEl('span', 'tile-icon', tile.icon || '\u25c9'));
    if (pillText) {
      top.appendChild(createEl('span', 'tile-pill ' + pillCls, pillText));
    }
    btn.appendChild(top);

    btn.appendChild(createEl('div', 'tile-name', tile.name));
    if (subText) {
      btn.appendChild(createEl('div', 'tile-sub', subText));
    }

    btn.addEventListener('click', makeStandardTileHandler(tile, actionName, tile.name));
    wrap.appendChild(btn);
    return wrap;
  }

  function renderTiles(allTiles) {
    clearNode(elTileArea);
    var list = [];
    var i;
    for (i = 0; i < allTiles.length; i++) {
      if (!state.activeSection || allTiles[i].section === state.activeSection) {
        list.push(allTiles[i]);
      }
    }

    if (list.length === 0) {
      elTileArea.appendChild(createEl('div', 'empty-panel', t('emptyPanel')));
      return;
    }

    var grid = createEl('div', 'tile-grid');
    var tile, node;
    for (i = 0; i < list.length; i++) {
      tile = list[i];
      if (tile.type === 'alarm') {
        node = buildAlarmTile(tile);
      } else if (tile.type === 'light') {
        node = buildLightTile(tile);
      } else if (tile.type === 'media_player') {
        node = buildMediaTile(tile);
      } else {
        node = buildStandardTile(tile);
      }
      grid.appendChild(node);
    }
    elTileArea.appendChild(grid);
  }

  // ---------- Event Wiring ----------
  function wireEvents() {
    elPairKeypad.addEventListener('click', function (ev) {
      var target = ev.target;
      if (!target || !target.getAttribute) return;
      var d = target.getAttribute('data-digit');
      if (d !== null && state.pairCode.length < 8) {
        state.pairCode += d;
        renderPairCode();
        showPairError('');
      }
    });

    elPairClearBtn.addEventListener('click', function () {
      state.pairCode = '';
      renderPairCode();
      showPairError('');
    });

    elPairBackBtn.addEventListener('click', function () {
      if (state.pairCode.length > 0) {
        state.pairCode = state.pairCode.slice(0, state.pairCode.length - 1);
        renderPairCode();
      }
    });

    elPairSubmitBtn.addEventListener('click', submitPairCode);

    elAlarmKeypad.addEventListener('click', function (ev) {
      var target = ev.target;
      if (!target || !target.getAttribute) return;
      var d = target.getAttribute('data-adigit');
      if (d !== null && state.alarmCode.length < 8) {
        state.alarmCode += d;
        renderAlarmCode();
        showAlarmError('');
      }
    });

    elAlarmBackBtn.addEventListener('click', function () {
      if (state.alarmCode.length > 0) {
        state.alarmCode = state.alarmCode.slice(0, state.alarmCode.length - 1);
        renderAlarmCode();
      }
    });

    elAlarmOkBtn.addEventListener('click', submitAlarmCode);
    elAlarmCancelBtn.addEventListener('click', closeAlarmModal);
    elAlarmCancelTop.addEventListener('click', closeAlarmModal);

    elConfirmNoBtn.addEventListener('click', closeConfirmModal);
    elConfirmYesBtn.addEventListener('click', function () {
      var fn = state.confirmFn;
      closeConfirmModal();
      if (typeof fn === 'function') fn();
    });
  }

  // ---------- Boot ----------
  function init() {
    setLanguage('en');
    wireEvents();
    updateClock();
    setInterval(updateClock, 5000);

    xhrJson('GET', '/api/panel/me', null, function (status, data) {
      if (data && data.language) {
        setLanguage(data.language);
      }
      if (status === 200 && data && data.ok) {
        state.csrfToken = data.csrfToken || '';
        showPanelView();
      } else if (status === 401) {
        showPairView();
      } else {
        showPairView();
        setOffline('server');
      }
    });
  }

  init();
})();
