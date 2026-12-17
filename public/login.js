(function () {
  const form = document.getElementById('loginForm');
  const userEl = document.getElementById('username');
  const passEl = document.getElementById('password');
  const errEl = document.getElementById('errorBox');
  const btn = document.getElementById('submitBtn');
  const t = (k) => (window.I18N ? window.I18N.t(k) : k);

  if (window.I18N) {
    window.I18N.load().then(() => {
      document.title = t('login.title');
    });
  }

  function showError(msg) {
    errEl.textContent = msg;
    errEl.hidden = false;
  }

  function clearError() {
    errEl.textContent = '';
    errEl.hidden = true;
  }

  if (!form) return;

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    clearError();

    const username = userEl.value.trim();
    const password = passEl.value;
    if (!username || !password) {
      showError(t('login.missingFields'));
      return;
    }

    btn.disabled = true;
    btn.textContent = t('login.submitting');
    try {
      const res = await fetch('/api/auth/login', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username, password })
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.ok) {
        window.location.replace('/');
        return;
      }
      showError(data.error || t('login.failed'));
      passEl.value = '';
      passEl.focus();
    } catch {
      showError(t('login.offline'));
    } finally {
      btn.disabled = false;
      btn.textContent = t('login.submit');
    }
  });
})();
