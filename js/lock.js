/* Вход по паролю для версии на GitHub Pages.
   Данные (js/data.enc.js) зашифрованы AES-256-GCM, ключ — PBKDF2-SHA256 из пароля.
   Пароль никуда не отправляется: всё расшифровывается здесь, в браузере.
   «Запомнить на этом устройстве» хранит ключ в localStorage — тогда пароль больше не спрашивается. */
(function () {
  const KEY = 'mlnd.key';
  const E = window.MLND_ENC;
  const b64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));
  const toB64 = buf => btoa(String.fromCharCode(...new Uint8Array(buf)));
  const sub = crypto.subtle;

  async function derive(pass) {
    const base = await sub.importKey('raw', new TextEncoder().encode(pass), 'PBKDF2', false, ['deriveKey']);
    return sub.deriveKey({ name: 'PBKDF2', salt: b64(E.salt), iterations: E.iter, hash: 'SHA-256' }, base, { name: 'AES-GCM', length: 256 }, true, ['decrypt']);
  }
  async function open(key) {
    const plain = await sub.decrypt({ name: 'AES-GCM', iv: b64(E.iv) }, key, b64(E.ct));
    return JSON.parse(new TextDecoder().decode(plain));
  }
  function boot(seed) {
    window.MLND_SEED = seed;
    document.body.classList.remove('locked');
    const l = document.getElementById('lock'); if (l) l.remove();
    const load = src => new Promise((ok, bad) => { const s = document.createElement('script'); s.src = src; s.onload = ok; s.onerror = bad; document.body.appendChild(s); });
    load('js/model.js').then(() => load('js/app.js'));
  }

  const css = `body.locked>*:not(#lock){display:none!important}
#lock{position:fixed;inset:0;display:grid;place-items:center;background:#f6f7f9;font:15px/1.4 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;color:#0f172a;padding:16px}
#lock form{width:min(340px,100%);background:#fff;border-radius:16px;padding:28px 24px;box-shadow:0 10px 40px rgba(15,23,42,.1);display:flex;flex-direction:column;gap:12px}
#lock .logo{font-size:44px;font-weight:900;line-height:1;background:linear-gradient(135deg,#0b0d12,#14532d 45%,#22c55e);-webkit-background-clip:text;background-clip:text;color:transparent;width:max-content}
#lock h1{margin:0 0 4px;font-size:18px}
#lock input[type=password]{font-size:16px;padding:11px 12px;border:1px solid #dfe2e7;border-radius:10px;width:100%;box-sizing:border-box}
#lock input[type=password]:focus{outline:2px solid #22c55e;border-color:transparent}
#lock label{display:flex;gap:8px;align-items:center;color:#64748b;font-size:13px}
#lock button{font-size:15px;font-weight:600;padding:11px;border:0;border-radius:10px;background:#16a34a;color:#fff;cursor:pointer}
#lock button:disabled{opacity:.6;cursor:wait}
#lock .err{color:#dc2626;font-size:13px;min-height:18px}`;

  function showForm() {
    const st = document.createElement('style'); st.textContent = css; document.head.appendChild(st);
    document.body.classList.add('locked');
    const w = document.createElement('div'); w.id = 'lock';
    w.innerHTML = `<form autocomplete="on">
      <div class="logo">3</div>
      <h1>3MLND — план денег</h1>
      <input type="text" name="username" value="3mlnd" autocomplete="username" hidden>
      <input id="lockPass" type="password" autocomplete="current-password" placeholder="Пароль" required>
      <label><input id="lockRem" type="checkbox" checked> Запомнить на этом устройстве</label>
      <button id="lockGo" type="submit">Открыть</button>
      <div class="err" id="lockErr"></div>
    </form>`;
    document.body.appendChild(w);
    const f = w.querySelector('form'), inp = w.querySelector('#lockPass'), btn = w.querySelector('#lockGo'), err = w.querySelector('#lockErr');
    setTimeout(() => inp.focus(), 0);
    f.addEventListener('submit', async e => {
      e.preventDefault();
      btn.disabled = true; err.textContent = ''; btn.textContent = 'Открываю…';
      try {
        const key = await derive(inp.value);
        const seed = await open(key);
        if (w.querySelector('#lockRem').checked) { try { localStorage.setItem(KEY, toB64(await sub.exportKey('raw', key))); } catch (x) { /* без запоминания */ } }
        boot(seed);
      } catch (x) {
        err.textContent = 'Неверный пароль'; btn.disabled = false; btn.textContent = 'Открыть'; inp.select();
      }
    });
  }

  (async () => {
    if (!E || !window.crypto || !crypto.subtle) { document.body.textContent = 'Браузер не поддерживает шифрование (нужен https).'; return; }
    let saved = null; try { saved = localStorage.getItem(KEY); } catch (x) { /* нет хранилища */ }
    if (saved) {
      try { const key = await sub.importKey('raw', b64(saved), 'AES-GCM', false, ['decrypt']); boot(await open(key)); return; }
      catch (x) { try { localStorage.removeItem(KEY); } catch (y) { /* */ } } // данные перешифрованы другим паролем
    }
    showForm();
  })();
})();
