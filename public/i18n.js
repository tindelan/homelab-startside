(function () {
  let dict = {};

  function t(key, vars) {
    let s = typeof dict[key] === 'string' ? dict[key] : key;
    if (vars && typeof vars === 'object') {
      for (const [k, v] of Object.entries(vars)) {
        s = s.replaceAll('{' + k + '}', String(v ?? ''));
      }
    }
    return s;
  }

  function applyDom() {
    if (dict.lang) document.documentElement.lang = dict.lang;
    document.querySelectorAll('[data-i18n]').forEach((el) => {
      const k = el.getAttribute('data-i18n');
      if (k && typeof dict[k] === 'string') el.textContent = dict[k];
    });
    document.querySelectorAll('[data-i18n-placeholder]').forEach((el) => {
      const k = el.getAttribute('data-i18n-placeholder');
      if (k && typeof dict[k] === 'string') el.setAttribute('placeholder', dict[k]);
    });
    document.querySelectorAll('[data-i18n-title]').forEach((el) => {
      const k = el.getAttribute('data-i18n-title');
      if (k && typeof dict[k] === 'string') el.setAttribute('title', dict[k]);
    });
  }

  async function load(lang) {
    const url = lang === 'no'
      ? '/i18n/no.json'
      : lang === 'en'
        ? '/i18n/en.json'
        : '/i18n/current.json';
    try {
      const res = await fetch(url, { credentials: 'same-origin' });
      if (res.ok) {
        dict = await res.json();
        applyDom();
      }
    } catch {
      // keep fallback text
    }
    return dict;
  }

  window.I18N = {
    t,
    load,
    applyDom,
    getDict: () => dict
  };
})();
