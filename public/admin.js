(function () {
  const t = (k, vars) => (window.I18N ? window.I18N.t(k, vars) : k);

  const state = {
    csrfToken: '',
    username: '',
    settings: null,
    pendingImportJson: null
  };

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  const toastEl = document.getElementById('toast');
  let toastTimer = null;
  function showToast(msg) {
    toastEl.textContent = msg;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { toastEl.textContent = ''; }, 4000);
  }

  function showFormMsg(elem, ok, msg) {
    elem.className = 'form-msg ' + (ok ? 'ok' : 'err');
    elem.textContent = msg;
    elem.hidden = false;
  }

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

  // ---------- Tabs ----------
  const tabBtns = document.querySelectorAll('.tab-btn');
  const tabPanels = document.querySelectorAll('.tab-panel');
  tabBtns.forEach((btn) => {
    btn.addEventListener('click', () => {
      const target = btn.dataset.tab;
      tabBtns.forEach((b) => b.classList.toggle('active', b === btn));
      tabPanels.forEach((p) => { p.hidden = p.id !== 'tab-' + target; });
    });
  });

  // ---------- Services ----------
  const svcList = document.getElementById('svcList');
  const URL_PLACEHOLDERS = {
    ha: 'http://192.168.1.10:8123',
    plex: 'http://192.168.1.10:32400',
    jellyfin: 'http://192.168.1.10:8096',
    overseerr: 'http://192.168.1.10:5055',
    sonarr: 'http://192.168.1.10:8989',
    radarr: 'http://192.168.1.10:7878',
    qbittorrent: 'http://192.168.1.10:8080',
    jackett: 'http://192.168.1.10:9117',
    portainer: 'https://192.168.1.10:9443',
    custom: 'http://192.168.1.10:8090'
  };

  function secretBadgeMeta(svc) {
    if (!svc.hasSecret) return { cls: 'pill-off', txt: t('admin.secretNotSet') };
    if (svc.secretSource === 'env') return { cls: 'pill-env', txt: t('admin.secretEnv') };
    return { cls: 'pill-ok', txt: t('admin.secretSaved') };
  }

  function renderServices() {
    svcList.replaceChildren();
    const list = state.settings?.services || [];
    list.forEach((svc) => {
      const card = el('article', 'card' + (svc.enabled ? '' : ' disabled-card'));
      const head = el('div', 'card-head');
      head.appendChild(el('span', '', svc.label));

      const toggleLbl = el('label', 'toggle-lbl');
      const enCb = document.createElement('input');
      enCb.type = 'checkbox';
      enCb.checked = Boolean(svc.enabled);
      toggleLbl.appendChild(enCb);
      toggleLbl.appendChild(document.createTextNode(svc.enabled ? t('admin.on') : t('admin.off')));
      head.appendChild(toggleLbl);
      card.appendChild(head);

      const body = el('div', 'form-stack');

      // Custom display name
      let customNameIn = null;
      if (svc.customName !== undefined) {
        const cf = el('div', 'field');
        const cid = 'cname_' + svc.key;
        const cl = el('label', '', t('admin.customNameLabel'));
        cl.htmlFor = cid;
        customNameIn = document.createElement('input');
        customNameIn.id = cid;
        customNameIn.type = 'text';
        customNameIn.maxLength = 36;
        customNameIn.value = svc.customName || '';
        cf.appendChild(cl);
        cf.appendChild(customNameIn);
        body.appendChild(cf);
      }

      // URL
      const urlField = el('div', 'field');
      const urlId = 'url_' + svc.key;
      const urlLbl = el('label', '', t('admin.urlLabel'));
      urlLbl.htmlFor = urlId;
      const urlIn = document.createElement('input');
      urlIn.id = urlId;
      urlIn.type = 'url';
      urlIn.maxLength = 512;
      urlIn.value = svc.url || '';
      urlIn.placeholder = URL_PLACEHOLDERS[svc.key] || 'http://192.168.1.10:8080';
      urlField.appendChild(urlLbl);
      urlField.appendChild(urlIn);
      body.appendChild(urlField);

      let userIn = null;
      if (svc.user !== undefined) {
        const uf = el('div', 'field');
        const uid = 'user_' + svc.key;
        const ul = el('label', '', t('admin.userLabel'));
        ul.htmlFor = uid;
        userIn = document.createElement('input');
        userIn.id = uid;
        userIn.type = 'text';
        userIn.maxLength = 64;
        userIn.value = svc.user || '';
        uf.appendChild(ul);
        uf.appendChild(userIn);
        body.appendChild(uf);
      }

      let epIn = null;
      if (svc.endpointId !== undefined) {
        const ef = el('div', 'field');
        const eid = 'ep_' + svc.key;
        const elbl = el('label', '', t('admin.endpointLabel'));
        elbl.htmlFor = eid;
        epIn = document.createElement('input');
        epIn.id = eid;
        epIn.type = 'text';
        epIn.maxLength = 24;
        epIn.value = svc.endpointId || '';
        ef.appendChild(elbl);
        ef.appendChild(epIn);
        body.appendChild(ef);
      }

      let ignIn = null;
      if (svc.ignoreStopped !== undefined) {
        const igf = el('div', 'field');
        const igid = 'ign_' + svc.key;
        const igl = el('label', '', t('admin.ignoreLabel'));
        igl.htmlFor = igid;
        ignIn = document.createElement('input');
        ignIn.id = igid;
        ignIn.type = 'text';
        ignIn.maxLength = 200;
        ignIn.value = svc.ignoreStopped || '';
        igf.appendChild(igl);
        igf.appendChild(ignIn);
        body.appendChild(igf);
      }

      let secretIn = null;
      if (svc.supportsSecret) {
        const sf = el('div', 'field');
        const sRow = el('div', 'secret-row');
        const sLbl = el('label', '', svc.secretLabel || 'Secret');
        const sid = 'sec_' + svc.key;
        sLbl.htmlFor = sid;
        const meta = secretBadgeMeta(svc);
        const sPill = el('span', 'pill ' + meta.cls, meta.txt);
        sRow.appendChild(sLbl);
        sRow.appendChild(sPill);
        sf.appendChild(sRow);

        const sInputs = el('div', 'secret-inputs');
        secretIn = document.createElement('input');
        secretIn.id = sid;
        secretIn.type = 'password';
        secretIn.maxLength = 512;
        secretIn.autocomplete = 'new-password';
        secretIn.placeholder = svc.hasSecret ? t('admin.secretReplacePh') : t('admin.secretNewPh');
        sInputs.appendChild(secretIn);

        const clearBtn = el('button', 'btn-danger', t('admin.clearSecret'));
        clearBtn.type = 'button';
        clearBtn.disabled = !svc.hasSecret;
        clearBtn.addEventListener('click', async () => {
          clearBtn.disabled = true;
          try {
            const res = await apiRequest('/api/admin/services/' + encodeURIComponent(svc.key), 'PUT', {
              secretAction: 'clear'
            });
            state.settings = res.settings;
            renderServices();
            showToast(svc.label + ': OK');
          } catch (err) {
            showFormMsg(statusMsg, false, err.message);
            clearBtn.disabled = false;
          }
        });
        sInputs.appendChild(clearBtn);
        sf.appendChild(sInputs);
        body.appendChild(sf);
      }

      const statusMsg = el('div', 'form-msg');
      statusMsg.hidden = true;
      body.appendChild(statusMsg);

      const actions = el('div', 'svc-actions');
      const testPill = el('span', 'pill pill-off', t('admin.notTested'));
      actions.appendChild(testPill);

      const btns = el('div', 'btn-group');
      const testBtn = el('button', 'btn-muted', t('admin.testBtn'));
      testBtn.type = 'button';
      const saveBtn = el('button', 'btn-primary', t('admin.saveBtn'));
      saveBtn.type = 'button';

      enCb.addEventListener('change', () => {
        toggleLbl.lastChild.textContent = enCb.checked ? t('admin.on') : t('admin.off');
        card.classList.toggle('disabled-card', !enCb.checked);
      });

      testBtn.addEventListener('click', async () => {
        testBtn.disabled = true;
        testPill.className = 'pill pill-env';
        testPill.textContent = t('admin.testing');
        statusMsg.hidden = true;
        try {
          const payload = { url: urlIn.value.trim() };
          if (userIn) payload.user = userIn.value.trim();
          if (epIn) payload.endpointId = epIn.value.trim();
          if (secretIn && secretIn.value) payload.secret = secretIn.value;
          const res = await apiRequest('/api/admin/services/' + encodeURIComponent(svc.key) + '/test', 'POST', payload);
          testPill.className = 'pill ' + (res.ok ? 'pill-ok' : 'pill-err');
          testPill.textContent = (res.ok ? '✓ ' : '✕ ') + (res.reason || (res.ok ? 'OK' : 'Error'));
        } catch (err) {
          testPill.className = 'pill pill-err';
          testPill.textContent = '✕ ' + err.message;
        } finally {
          testBtn.disabled = false;
        }
      });

      saveBtn.addEventListener('click', async () => {
        saveBtn.disabled = true;
        statusMsg.hidden = true;
        try {
          const payload = { enabled: enCb.checked, url: urlIn.value.trim() };
          if (customNameIn) payload.customName = customNameIn.value.trim();
          if (userIn) payload.user = userIn.value.trim();
          if (epIn) payload.endpointId = epIn.value.trim();
          if (ignIn) payload.ignoreStopped = ignIn.value.trim();
          if (secretIn && secretIn.value) payload.secret = secretIn.value;
          const res = await apiRequest('/api/admin/services/' + encodeURIComponent(svc.key), 'PUT', payload);
          state.settings = res.settings;
          renderServices();
          showToast(svc.label + ': OK');
        } catch (err) {
          showFormMsg(statusMsg, false, err.message);
          saveBtn.disabled = false;
        }
      });

      btns.appendChild(testBtn);
      btns.appendChild(saveBtn);
      actions.appendChild(btns);
      body.appendChild(actions);

      card.appendChild(body);
      svcList.appendChild(card);
    });
  }

  // ---------- General ----------
  function populateGeneral() {
    const g = state.settings?.general || {};
    document.getElementById('gSiteTitle').value = g.siteTitle || '';
    document.getElementById('gPromptHost').value = g.promptHost || '';
    document.getElementById('gLanHost').value = g.lanHost || '';
    document.getElementById('gTsHost').value = g.tsHost || '';
    document.getElementById('gWeatherPlace').value = g.weatherPlace || '';
    document.getElementById('gWeatherLat').value = g.weatherLat !== null && g.weatherLat !== undefined ? String(g.weatherLat) : '';
    document.getElementById('gWeatherLon').value = g.weatherLon !== null && g.weatherLon !== undefined ? String(g.weatherLon) : '';
    document.getElementById('gPriceZone').value = g.priceZone || '';
    document.getElementById('gRefreshSec').value = String(g.refreshSec || 30);
    document.getElementById('gLanguage').value = g.language || 'en';
    document.getElementById('admHost').textContent = g.promptHost || 'homelab';
    document.getElementById('sessionCount').textContent = String(state.settings?.activeSessions ?? 1);
  }

  document.getElementById('generalForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const msg = document.getElementById('generalMsg');
    const btn = document.getElementById('generalSaveBtn');
    msg.hidden = true;
    btn.disabled = true;
    try {
      const latRaw = document.getElementById('gWeatherLat').value.trim();
      const lonRaw = document.getElementById('gWeatherLon').value.trim();
      const payload = {
        siteTitle: document.getElementById('gSiteTitle').value.trim(),
        promptHost: document.getElementById('gPromptHost').value.trim(),
        lanHost: document.getElementById('gLanHost').value.trim(),
        tsHost: document.getElementById('gTsHost').value.trim(),
        weatherPlace: document.getElementById('gWeatherPlace').value.trim(),
        weatherLat: latRaw === '' ? null : Number(latRaw),
        weatherLon: lonRaw === '' ? null : Number(lonRaw),
        priceZone: document.getElementById('gPriceZone').value,
        refreshSec: Number(document.getElementById('gRefreshSec').value),
        language: document.getElementById('gLanguage').value
      };
      const res = await apiRequest('/api/admin/general', 'PUT', payload);
      state.settings.general = res.general;
      if (window.I18N) {
        await window.I18N.load(res.general.language);
        document.title = t('admin.title');
      }
      populateGeneral();
      renderServices();
      showFormMsg(msg, true, t('admin.generalSaved'));
      showToast('OK');
    } catch (err) {
      showFormMsg(msg, false, err.message);
    } finally {
      btn.disabled = false;
    }
  });

  // ---------- Account ----------
  document.getElementById('pwForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const msg = document.getElementById('pwMsg');
    const btn = document.getElementById('pwSaveBtn');
    msg.hidden = true;
    btn.disabled = true;
    try {
      const res = await apiRequest('/api/admin/account/password', 'POST', {
        currentPassword: document.getElementById('pwCurrent').value,
        newPassword: document.getElementById('pwNew').value,
        confirmPassword: document.getElementById('pwConfirm').value
      });
      if (res.csrfToken) state.csrfToken = res.csrfToken;
      if (res.activeSessions !== undefined) {
        document.getElementById('sessionCount').textContent = String(res.activeSessions);
      }
      document.getElementById('pwCurrent').value = '';
      document.getElementById('pwNew').value = '';
      document.getElementById('pwConfirm').value = '';
      showFormMsg(msg, true, t('admin.pwSaved'));
      showToast('OK');
    } catch (err) {
      showFormMsg(msg, false, err.message);
    } finally {
      btn.disabled = false;
    }
  });

  document.getElementById('logoutOthersBtn').addEventListener('click', async () => {
    const msg = document.getElementById('sessMsg');
    const btn = document.getElementById('logoutOthersBtn');
    msg.hidden = true;
    btn.disabled = true;
    try {
      const res = await apiRequest('/api/admin/account/logout-others', 'POST', {});
      document.getElementById('sessionCount').textContent = String(res.activeSessions ?? 1);
      showFormMsg(msg, true, t('admin.loggedOutOthers', { n: res.revoked || 0 }));
    } catch (err) {
      showFormMsg(msg, false, err.message);
    } finally {
      btn.disabled = false;
    }
  });

  // ---------- Backup ----------
  document.getElementById('exportBtn').addEventListener('click', () => {
    window.location.href = '/api/admin/export';
  });

  const importFile = document.getElementById('importFile');
  const importBtn = document.getElementById('importBtn');
  const importMsg = document.getElementById('importMsg');

  importFile.addEventListener('change', async () => {
    importMsg.hidden = true;
    state.pendingImportJson = null;
    importBtn.disabled = true;
    const file = importFile.files && importFile.files[0];
    if (!file) return;
    if (file.size > 130000) {
      showFormMsg(importMsg, false, 'Max 128 KB.');
      return;
    }
    try {
      const parsed = JSON.parse(await file.text());
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error('Invalid JSON');
      }
      state.pendingImportJson = parsed;
      importBtn.disabled = false;
      showFormMsg(importMsg, true, t('admin.importReady', { name: file.name }));
    } catch {
      showFormMsg(importMsg, false, 'Invalid JSON.');
    }
  });

  importBtn.addEventListener('click', async () => {
    if (!state.pendingImportJson) return;
    importBtn.disabled = true;
    try {
      const res = await apiRequest('/api/admin/import', 'POST', state.pendingImportJson);
      state.settings = res.settings;
      if (window.I18N && state.settings?.general?.language) {
        await window.I18N.load(state.settings.general.language);
      }
      renderServices();
      populateGeneral();
      state.pendingImportJson = null;
      importFile.value = '';
      showFormMsg(importMsg, true, t('admin.importDone'));
      showToast('OK');
    } catch (err) {
      showFormMsg(importMsg, false, err.message);
      importBtn.disabled = false;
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
      document.getElementById('admUser').textContent = state.username;

      const lang = me.ui?.language === 'no' ? 'no' : 'en';
      if (window.I18N) {
        await window.I18N.load(lang);
        document.title = t('admin.title');
      }

      state.settings = await apiRequest('/api/admin/settings', 'GET');
      renderServices();
      populateGeneral();
    } catch {
      showToast('Error');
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
