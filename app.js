(function () {
  'use strict';
  const E = window.Engine;
  const G = window.Game;
  const CLOUD = window.FF_CONFIG || { url: '', key: '' };
  const LS = 'fastfacts.v1';
  const app = document.getElementById('app');

  // ---------- storage ----------
  function lsGet(k) { try { return localStorage.getItem(k); } catch (e) { return null; } }
  function lsSet(k, v) { try { localStorage.setItem(k, v); } catch (e) { /* private mode */ } }
  function load() {
    try { const s = JSON.parse(lsGet(LS)); if (s && s.v === 1) return s; } catch (e) { }
    return E.newState();
  }
  let state = load();
  const storageOk = (() => { try { localStorage.setItem('fastfacts.t', '1'); localStorage.removeItem('fastfacts.t'); return true; } catch (e) { return false; } })();
  let role = lsGet('fastfacts.role');           // 'kid' | 'parent'
  let car = lsGet('fastfacts.car') === '1';
  let parentCode = lsGet('fastfacts.parentCode') || '';

  function saveLocal() { lsSet(LS, JSON.stringify(state)); }
  function save() { saveLocal(); pushCloud(); }

  // ---------- cloud (Supabase RPC) ----------
  const cloudOn = () => !!(CLOUD.url && CLOUD.key);
  let pushTimer = null, lastSync = null, syncErr = false;
  function rpc(fn, body) {
    return fetch(CLOUD.url.replace(/\/$/, '') + '/rest/v1/rpc/' + fn, {
      method: 'POST',
      // New-style publishable keys (sb_publishable_...) go in the apikey header only; old JWT-style keys also go in Authorization.
      headers: Object.assign({ 'Content-Type': 'application/json', apikey: CLOUD.key }, CLOUD.key.startsWith('sb_') ? {} : { Authorization: 'Bearer ' + CLOUD.key }),
      body: JSON.stringify(body)
    }).then(r => { if (!r.ok) throw new Error('HTTP ' + r.status); return r.text(); })
      .then(t => (t ? JSON.parse(t) : null));
  }
  function pushCloud(now) {
    if (!cloudOn() || role !== 'kid' || !state.family) return;
    clearTimeout(pushTimer);
    pushTimer = setTimeout(() => {
      // Keep cell data small: only the last 30 days of round history go up (the parent page uses 14).
      const cutoff = Date.now() - 30 * 86400000;
      const payload = Object.assign({}, state, { sessions: state.sessions.filter(x => x.at >= cutoff) });
      rpc('save_progress', { p_code: state.family, p_data: payload })
        .then(() => { lastSync = Date.now(); syncErr = false; })
        .catch(() => { syncErr = true; });
    }, now ? 0 : 1200);
  }
  window.addEventListener('online', () => pushCloud(true));

  function makeCode() {
    const abc = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
    const bytes = new Uint8Array(20);
    (window.crypto || window.msCrypto).getRandomValues(bytes);
    let s = '';
    bytes.forEach((b, i) => { s += abc[b % abc.length]; if (i % 4 === 3 && i < 19) s += '-'; });
    return s;
  }

  // ---------- tiny DOM helper ----------
  function el(tag, attrs, ...kids) {
    const n = document.createElement(tag);
    if (attrs) for (const k in attrs) {
      const v = attrs[k];
      if (v == null || v === false) continue;
      if (k === 'class') n.className = v;
      else if (k === 'style') n.style.cssText = v;
      else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
      else n.setAttribute(k, v === true ? '' : v);
    }
    kids.flat().forEach(c => { if (c == null || c === false) return; n.appendChild(typeof c === 'object' ? c : document.createTextNode(String(c))); });
    return n;
  }
  function show(...nodes) { stopVoice(); document.body.classList.remove('retry'); app.replaceChildren(...nodes.filter(n => n != null && n !== false)); window.scrollTo(0, 0); }
  document.body.classList.toggle('car', car);

  // ---------- voice (car mode) ----------
  const canSpeak = 'speechSynthesis' in window;

  // Phone browsers are picky about speech:
  //  - iPhone Safari drops speech that is started right after cancel(), so only cancel when something is talking, then wait a beat.
  //  - iPhone can garbage-collect an utterance mid-sentence, so keep a reference until it ends.
  //  - Pick a real English voice once the list loads (Android loads voices late).
  let voice = null; const liveUtterances = [];
  function pickVoice() {
    try {
      const vs = speechSynthesis.getVoices() || [];
      voice = vs.find(v => /en[-_]US/i.test(v.lang) && v.localService) || vs.find(v => /en[-_]US/i.test(v.lang)) || vs.find(v => /^en/i.test(v.lang)) || null;
    } catch (e) { }
  }
  if (canSpeak) { pickVoice(); try { speechSynthesis.addEventListener('voiceschanged', pickVoice); } catch (e) { } }

  function speak(text) {
    return new Promise(res => {
      if (!canSpeak) return res();
      let done = false; const fin = () => { if (!done) { done = true; const i = liveUtterances.indexOf(u); if (i >= 0) liveUtterances.splice(i, 1); res(); } };
      text = speakable(text);
      const u = new SpeechSynthesisUtterance(text);
      u.lang = 'en-US'; u.rate = 1.0; u.volume = 1; if (voice) u.voice = voice;
      u.onend = fin; u.onerror = fin;
      const go = () => {
        try { speechSynthesis.resume(); liveUtterances.push(u); speechSynthesis.speak(u); } catch (e) { fin(); }
        setTimeout(fin, 2000 + text.length * 90);
      };
      try {
        if (speechSynthesis.speaking || speechSynthesis.pending) { speechSynthesis.cancel(); lastCancelAt = performance.now(); setTimeout(go, 150); }
        else {
          const since = performance.now() - lastCancelAt;
          if (since < 150) setTimeout(go, 150 - since);
          else go(); // straight from the tap when possible, which is what unlocks speech on iPhone
        }
      } catch (e) { fin(); }
    });
  }
  function speakable(t) {
    return t.replace(/×/g, ' times ').replace(/÷/g, ' divided by ').replace(/−/g, ' minus ').replace(/→/g, ', then ').replace(/\s+/g, ' ');
  }
  let lastCancelAt = -1e9;
  function stopVoice() {
    // Only cancel when something is actually talking; a needless cancel makes iPhone drop the next line.
    if (canSpeak) try { if (speechSynthesis.speaking || speechSynthesis.pending) { speechSynthesis.cancel(); lastCancelAt = performance.now(); } } catch (e) { }
  }

  let muted = lsGet('fastfacts.muted') === '1';
  let actx = null;

  // ---------- iPhone silent mode ----------
  // iPhones mute web sound in silent mode unless the page says it is playing media.
  // On the first tap we (1) ask for the "playback" audio session where Safari supports it and
  // (2) start a silent looping audio track, which puts the page in media mode like a music app.
  let audioUnlocked = false, silentTrack = null;
  function silentWavUrl() {
    const rate = 8000, n = rate / 2, buf = new ArrayBuffer(44 + n * 2), v = new DataView(buf);
    const w = (o, str) => { for (let i = 0; i < str.length; i++) v.setUint8(o + i, str.charCodeAt(i)); };
    w(0, 'RIFF'); v.setUint32(4, 36 + n * 2, true); w(8, 'WAVE'); w(12, 'fmt '); v.setUint32(16, 16, true);
    v.setUint16(20, 1, true); v.setUint16(22, 1, true); v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true);
    v.setUint16(32, 2, true); v.setUint16(34, 16, true); w(36, 'data'); v.setUint32(40, n * 2, true);
    return URL.createObjectURL(new Blob([buf], { type: 'audio/wav' }));
  }
  function unlockAudio() {
    if (audioUnlocked) return;
    audioUnlocked = true;
    try { if (navigator.audioSession) navigator.audioSession.type = 'playback'; } catch (e) { }
    try {
      silentTrack = new Audio(silentWavUrl());
      silentTrack.loop = true; silentTrack.volume = 0.01; silentTrack.setAttribute('playsinline', '');
      const p = silentTrack.play(); if (p && p.catch) p.catch(() => { audioUnlocked = false; });
    } catch (e) { audioUnlocked = false; }
    try { actx = actx || new (window.AudioContext || window.webkitAudioContext)(); if (actx.state === 'suspended') actx.resume(); } catch (e) { }
  }
  ['touchend', 'click', 'keydown'].forEach(ev => document.addEventListener(ev, () => { if (!muted || car) unlockAudio(); }, { capture: true }));
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && silentTrack && silentTrack.paused && (!muted || car)) { try { silentTrack.play().catch(() => { }); } catch (e) { } } });

  // ---------- sound effects (made in code, no files to download) ----------
  function sfx(kind) {
    if (muted) return;
    try {
      actx = actx || new (window.AudioContext || window.webkitAudioContext)();
      if (actx.state === 'suspended') actx.resume();
      const seqs = {
        right: [[660, .07], [880, .1]],
        fast: [[784, .06], [988, .06], [1319, .12]],
        combo: [[659, .05], [784, .05], [988, .05], [1319, .05], [1568, .14]],
        wrong: [[330, .1], [262, .16]],
        fixed: [[523, .07], [659, .1]],
        level: [[523, .1], [659, .1], [784, .1], [1047, .25]],
        rank: [[392, .1], [523, .1], [659, .1], [784, .1], [1047, .12], [1319, .3]]
      };
      let t = actx.currentTime + 0.01;
      (seqs[kind] || seqs.right).forEach(([f, d]) => {
        const o = actx.createOscillator(), g = actx.createGain();
        o.type = kind === 'wrong' ? 'triangle' : 'square';
        o.frequency.value = f;
        g.gain.setValueAtTime(0.0001, t);
        g.gain.exponentialRampToValueAtTime(kind === 'wrong' ? 0.05 : 0.04, t + 0.01);
        g.gain.exponentialRampToValueAtTime(0.0001, t + d);
        o.connect(g); g.connect(actx.destination); o.start(t); o.stop(t + d + 0.02);
        t += d * 0.85;
      });
    } catch (e) { }
  }
  function muteBtn() {
    const b = el('button', { class: 'mute', 'aria-label': muted ? 'Sound off' : 'Sound on', onclick: () => {
      muted = !muted; lsSet('fastfacts.muted', muted ? '1' : '0');
      b.textContent = muted ? '🔇' : '🔊'; b.setAttribute('aria-label', muted ? 'Sound off' : 'Sound on');
      if (!muted) sfx('right');
    } }, muted ? '🔇' : '🔊');
    return b;
  }

  // ---------- install as an app + sharing ----------
  const APP_URL = 'https://cesarlarrainza.github.io/math-arcade/';
  const isStandalone = () => (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) || window.navigator.standalone === true;
  const isIOS = /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  let installEvent = null;
  window.addEventListener('beforeinstallprompt', e => { e.preventDefault(); installEvent = e; if (document.querySelector('.rankcard')) viewHome(); });
  window.addEventListener('appinstalled', () => { installEvent = null; lsSet('fastfacts.installed', '1'); });

  function installCard() {
    if (isStandalone() || lsGet('fastfacts.installHide') === '1') return null;
    const hide = el('button', { class: 'link', style: 'padding:4px 0;font-size:13px', onclick: () => { lsSet('fastfacts.installHide', '1'); viewHome(); } }, 'Hide this');
    if (installEvent) {
      return el('div', { class: 'installcard' },
        el('div', { class: 'opname' }, '📲 Get the app'),
        el('div', { class: 'muted small' }, 'Install Math Arcade on this phone. It opens full screen from its own icon and works without signal.'),
        el('button', { class: 'btn', onclick: async () => { try { installEvent.prompt(); const r = await installEvent.userChoice; if (r.outcome === 'accepted') { installEvent = null; viewHome(); } } catch (e) { } } }, 'Install app'), hide);
    }
    if (isIOS) {
      return el('div', { class: 'installcard' },
        el('div', { class: 'opname' }, '📲 Get the app'),
        el('div', { class: 'small', style: 'margin-top:4px' }, 'In Safari: tap the Share button (square with an arrow), scroll down, tap “Add to Home Screen”, then Add.'),
        el('div', { class: 'muted small', style: 'margin-top:6px' }, 'After that, always open Math Arcade from its icon so progress stays in one place.'), hide);
    }
    return el('div', { class: 'installcard' },
      el('div', { class: 'opname' }, '📲 Get the app'),
      el('div', { class: 'small', style: 'margin-top:4px' }, 'In Chrome: tap the ⋮ menu, then “Add to Home screen” or “Install app”.'), hide);
  }

  function shareApp() {
    const data = { title: 'Math Arcade', text: 'Math Arcade: beat levels, rank up and get fast at math facts. Free.', url: APP_URL };
    const copy = () => { try { navigator.clipboard.writeText(APP_URL).then(() => alertNote('Link copied. Paste it in a text.'), () => alertNote(APP_URL)); } catch (e) { alertNote(APP_URL); } };
    if (navigator.share) navigator.share(data).catch(err => { if (!err || err.name !== 'AbortError') copy(); });
    else copy();
  }

  function shareCard() {
    return el('div', { class: 'card sharecard' },
      el('div', { class: 'opname' }, 'Share Math Arcade'),
      el('div', { class: 'muted small' }, 'Other families can scan this or open the link. Each kid’s progress stays on their own phone and their own family code.'),
      el('img', { src: 'qr.png', alt: 'QR code for Math Arcade' }),
      el('div', { class: 'linkbox' }, APP_URL),
      el('button', { class: 'btn', onclick: shareApp }, 'Share link'));
  }

  let wakeLock = null;
  async function keepAwake(on) {
    try {
      if (on && 'wakeLock' in navigator && !wakeLock) { wakeLock = await navigator.wakeLock.request('screen'); wakeLock.addEventListener('release', () => { wakeLock = null; }); }
      if (!on && wakeLock) { await wakeLock.release(); wakeLock = null; }
    } catch (e) { }
  }

  // ---------- setup ----------
  function viewRole() {
    show(
      el('div', { class: 'brand' }, 'Math Arcade'),
      el('h1', null, 'Who is using this phone?'),
      el('p', { class: 'muted' }, 'Beat levels, earn XP and rank up by getting faster at addition, subtraction, multiplication and division.'),
      storageOk ? null : el('p', { class: 'note' }, 'This browser is blocking saving, so progress won’t be saved when the app closes. Turn off private browsing to keep progress.'),
      el('button', { class: 'btn', onclick: () => viewKidName() }, 'I’m practicing'),
      el('button', { class: 'btn ghost', onclick: () => viewParentLink() }, 'I’m the parent'),
      el('div', { style: 'text-align:center;margin-top:16px' }, el('button', { class: 'link', onclick: shareApp }, 'Share this app with another family'))
    );
  }

  function viewKidName() {
    const inp = el('input', { placeholder: 'First name or nickname', maxlength: 20, autocomplete: 'off' });
    show(
      el('div', { class: 'brand' }, 'Math Arcade'),
      el('h1', null, 'What should we call you?'),
      inp,
      el('button', { class: 'btn', onclick: () => { const v = inp.value.trim(); if (!v) { inp.focus(); return; } state.kid = v; viewSetPin(); } }, 'Next'),
      cloudOn() ? el('button', { class: 'link', onclick: viewRestore }, 'New phone? Bring back saved progress') : null
    );
    inp.focus();
  }

  function viewSetPin(changing) {
    const a = el('input', { inputmode: 'numeric', pattern: '[0-9]*', maxlength: 4, placeholder: '4-digit parent PIN', type: 'password' });
    const b = el('input', { inputmode: 'numeric', pattern: '[0-9]*', maxlength: 4, placeholder: 'Type it again', type: 'password' });
    const err = el('p', { class: 'small', style: 'color:var(--red)' });
    show(
      el('div', { class: 'brand' }, 'Parent step'),
      el('h1', null, 'Parent: set a PIN'),
      el('p', { class: 'muted' }, 'Hand the phone to a parent. The PIN opens the progress page so only you can see it or reset it.'),
      a, b, err,
      el('button', {
        class: 'btn', onclick: () => {
          if (!/^\d{4}$/.test(a.value)) { err.textContent = 'Use exactly 4 numbers.'; return; }
          if (a.value !== b.value) { err.textContent = 'The two PINs don’t match.'; return; }
          state.pin = a.value; state.family = state.family || makeCode();
          role = 'kid'; lsSet('fastfacts.role', 'kid'); save(); pushCloud(true);
          if (changing) viewParent(state, false); else viewHome();
        }
      }, 'Save and start')
    );
  }

  function viewRestore() {
    const inp = el('input', { placeholder: 'XXXX-XXXX-XXXX-XXXX-XXXX', autocapitalize: 'characters', autocomplete: 'off' });
    const err = el('p', { class: 'small', style: 'color:var(--red)' });
    show(
      el('div', { class: 'brand' }, 'Math Arcade'),
      el('h1', null, 'Bring back saved progress'),
      el('p', { class: 'muted' }, 'A parent can find the family code on their own phone: Parent view → Family code.'),
      inp, err,
      el('button', { class: 'btn', onclick: () => {
        const code = inp.value.trim().toUpperCase();
        err.textContent = 'Checking…';
        rpc('get_progress', { p_code: code }).then(d => {
          if (!d || d.v !== 1) { err.textContent = 'Nothing saved under that code.'; return; }
          state = d; role = 'kid'; lsSet('fastfacts.role', 'kid'); save(); viewHome();
        }).catch(() => { err.textContent = 'Couldn’t reach the cloud. Check the connection.'; });
      } }, 'Restore'),
      el('button', { class: 'link', onclick: viewKidName }, 'Back'));
  }

  function viewParentLink() {
    if (!cloudOn()) {
      show(
        el('div', { class: 'brand' }, 'Parent'),
        el('h1', null, 'Cloud saving isn’t connected yet'),
        el('p', null, 'Until it is, progress only lives on your kid’s phone. Open Math Arcade on that phone and tap “Parent” at the bottom of the home screen.'),
        el('button', { class: 'btn ghost', onclick: viewRole }, 'Back')
      );
      return;
    }
    const inp = el('input', { placeholder: 'XXXX-XXXX-XXXX-XXXX-XXXX', autocapitalize: 'characters', autocomplete: 'off', value: parentCode });
    const err = el('p', { class: 'small', style: 'color:var(--red)' });
    show(
      el('div', { class: 'brand' }, 'Parent'),
      el('h1', null, 'Link to your kid’s practice'),
      el('p', { class: 'muted' }, 'On the kid’s phone: Parent → enter PIN → copy the family code. Paste it here.'),
      inp, err,
      el('button', {
        class: 'btn', onclick: () => {
          const code = inp.value.trim().toUpperCase();
          if (code.replace(/-/g, '').length < 16) { err.textContent = 'That code looks too short.'; return; }
          err.textContent = 'Checking…';
          rpc('get_progress', { p_code: code }).then(d => {
            if (!d) { err.textContent = 'No practice found for that code yet. Has he finished a round?'; return; }
            parentCode = code; lsSet('fastfacts.parentCode', code); role = 'parent'; lsSet('fastfacts.role', 'parent');
            viewParent(d, true);
          }).catch(() => { err.textContent = 'Couldn’t reach the cloud. Check the connection and try again.'; });
        }
      }, 'Link'),
      el('button', { class: 'link', onclick: viewRole }, 'Back')
    );
  }

  // ---------- home ----------
  function masteryBar(op) {
    let g = 0, y = 0, r = 0;
    const fs = E.levelFacts(state, op), t = fs.length;
    fs.forEach(f => { const s = E.status(state, f.key); if (s === 'green') g++; else if (s === 'yellow') y++; else if (s === 'red') r++; });
    return { g, y, r, t, node: el('div', { class: 'bar' }, el('i', { class: 'g', style: `width:${g / t * 100}%` }), el('i', { class: 'y', style: `width:${y / t * 100}%` }), el('i', { class: 'rr', style: `width:${r / t * 100}%` })) };
  }

  function levelDots(w) {
    return el('div', { class: 'dots' }, w.levels.map(l =>
      el('span', { class: 'dot' + (l.beaten ? ' done' : l.current ? ' cur' : '') + (l.boss ? ' boss' : '') + (l.bonus ? ' bonus' : '') + (l.locked ? ' locked' : ''), title: `Level ${l.number}: ${l.name}` })));
  }

  function viewHome() {
    state.xp = state.xp || 0;
    const sum = E.summary(state);
    const rk = G.rank(state);
    const cards = E.OP_KEYS.map(op => {
      const placed = state.placed[op];
      const w = G.world(state, op);
      const total = w.levels.filter(l => !l.locked).length;
      const sub = !placed ? 'Start with a quick check'
        : w.current ? `Level ${w.current.number} of ${total}: ${w.current.name}` : 'World complete!';
      return el('button', { class: 'opcard', onclick: () => placed ? startRound([op], 'practice') : viewCheckIntro(op) },
        el('div', { class: 'opsym' }, E.OPS[op].sym),
        el('div', { class: 'opbody' },
          el('div', { class: 'row spread' }, el('span', { class: 'opname' }, E.OPS[op].name, w.bonusOpen ? el('span', { class: 'lvl' }, 'bonus world') : null),
            w.current && w.current.boss && placed ? el('span', { class: 'bosstag' }, 'BOSS') : null),
          el('div', { class: 'opsub' }, sub),
          levelDots(w)));
    });
    const placedOps = E.OP_KEYS.filter(op => state.placed[op]);
    const carBtn = el('button', { class: 'toggle' + (car ? ' on' : ''), onclick: () => { car = !car; lsSet('fastfacts.car', car ? '1' : '0'); document.body.classList.toggle('car', car); viewHome();
        if (car && canSpeak) speak('Car mode on. I will read every question out loud.'); } },
      el('div', null, el('div', { class: 'opname' }, '🚗  Car mode'), el('div', { class: 'muted small' }, car ? 'Questions are read out loud. Answer on the keypad.' : 'Turn on to hear each question read out loud.')),
      el('div', { class: 'switch' }));
    show(
      el('div', { class: 'row spread' }, el('div', { class: 'logo' }, 'Math ', el('b', null, 'Arcade')),
        el('div', { class: 'row', style: 'gap:8px' }, sum.streak ? el('span', { class: 'streak' }, `🔥 ${sum.streak}`) : null, muteBtn())),
      el('div', { class: 'rankcard' },
        el('div', { class: 'row spread' },
          el('div', null, el('div', { class: 'muted small' }, `Player: ${state.kid}`), el('div', { class: 'rankname' }, rk.name)),
          el('div', { style: 'text-align:right' }, el('div', { class: 'xpnum' }, rk.mastered + ' facts'), el('div', { class: 'muted small' }, 'mastered'))),
        el('div', { class: 'xpbar' }, el('i', { style: `width:${Math.round(rk.progress * 100)}%` })),
        el('div', { class: 'row spread', style: 'margin-top:6px' },
          el('span', { class: 'muted small' }, rk.next ? `Master ${rk.toNext} more ${rk.toNext === 1 ? 'fact' : 'facts'} to reach ${rk.next}` : 'Every fact mastered. Math Master.'),
          el('span', { class: 'small', style: 'color:var(--gold);font-weight:800;white-space:nowrap;margin-left:10px' }, state.xp.toLocaleString() + ' XP'))),
      storageOk ? null : el('p', { class: 'note' }, 'This browser is blocking saving, so progress won’t be saved when the app closes. Turn off private browsing, or ask a parent.'),
      installCard(),
      el('h2', null, 'Pick a world'),
      ...cards,
      el('button', { class: 'opcard', disabled: placedOps.length < 2 ? true : null, style: placedOps.length < 2 ? 'opacity:.5' : '', onclick: () => startRound(placedOps, 'practice') },
        el('div', { class: 'opsym', style: 'font-size:22px' }, 'Mix'),
        el('div', { class: 'opbody' }, el('div', { class: 'opname' }, 'Mixed challenge'), el('div', { class: 'opsub' }, placedOps.length < 2 ? 'Unlocks after you start two worlds' : 'All your worlds in one round'))),
      carBtn,
      car && !canSpeak ? el('p', { class: 'note' }, 'This browser can’t read out loud. Try Safari on iPhone or Chrome on Android.') : null,
      el('div', { style: 'text-align:center;margin-top:18px' }, el('button', { class: 'link', onclick: viewPinGate }, 'Parent'))
    );
  }

  function viewCheckIntro(op) {
    show(
      el('div', { class: 'brand' }, E.OPS[op].name),
      el('h1', null, 'Quick check first'),
      el('p', null, `About 27 ${E.OPS[op].name.toLowerCase()} facts, easy to hard. This finds what you already know so you don’t waste time on it.`),
      el('p', null, 'Answer fast if you know it. If you’d have to count or guess, tap the ? key instead. That’s not a wrong answer here, it just tells us what to work on.'),
      el('button', { class: 'btn', onclick: () => startRound([op], 'placement') }, 'Start the check'),
      el('button', { class: 'link', onclick: viewHome }, 'Back')
    );
  }

  // ---------- play ----------
  let play = null;

  function startRound(ops, mode) {
    const seq = mode === 'placement' ? E.buildPlacement(ops[0]) : E.buildRound(state, ops, { length: 20, focus: G.focusKeys(state, ops) });
    state.xp = state.xp || 0;
    play = { beatenBefore: G.beatenKeys(state), rankBefore: G.rank(state), xpBefore: state.xp, combo: 0, bestCombo: 0, xpGained: 0, ops, mode, seq, i: 0, asked: 0, correct: 0, fast: 0, sumMs: 0, start: Date.now(), activeMs: 0, lastTick: Date.now(), allow: 0, mastered: [], missed: [], extra: 0, input: '', phase: 'ask', qStart: 0, busy: false };
    try { history.pushState({ round: true }, ''); } catch (e) { }
    if (car) keepAwake(true);
    if (car && canSpeak) speak(mode === 'placement' ? 'Quick check. Tap the question mark if you don\'t know one.' : 'Here we go.').then(() => askQuestion());
    else askQuestion();
  }

  // In car mode he gets the time it took to read the question on top of the normal 3 seconds.
  function fastLimit(ms) { return E.FAST_MS_TAP + (car && canSpeak ? (play.allow || ms) : 0); }
  const ANSWER_CAP = 20000; // a phone left asleep on a question shouldn't count as 10 minutes of practice
  function tick() { if (!play) return; const now = Date.now(); play.activeMs += Math.min(Math.max(0, now - play.lastTick), ANSWER_CAP); play.lastTick = now; }

  let qEl, ansEl, tagEl, hintEl, progEl, xpEl, comboEl;
  function popTag(text, cls) {
    tagEl.textContent = text; tagEl.className = 'tag pop ' + (cls || ''); tagEl.style.visibility = 'visible';
  }
  function renderPlay() {
    const f = play.seq[play.i];
    progEl = el('i', { style: `width:${play.i / play.seq.length * 100}%` });
    ansEl = el('span', { class: 'ans' }, play.input || ' ');
    qEl = el('div', { class: 'q' }, `${f.left} ${E.OPS[f.op].sym} ${f.right} = `, ansEl);
    tagEl = el('div', { class: 'tag', style: 'visibility:hidden' }, '.');
    hintEl = el('div');
    const key = (label, fn, cls) => el('button', { class: cls || '', onclick: fn }, label);
    const pad = el('div', { class: 'pad' },
      [1, 2, 3, 4, 5, 6, 7, 8, 9].map(d => key(d, () => typed(String(d)))),
      key('?', () => dontKnow(), 'fn'), key('0', () => typed('0')), key('⌫', () => backspace(), 'fn'));
    const check = el('button', { class: 'checkbtn', onclick: checkNow }, 'Check');
    app.replaceChildren(
      el('div', { class: 'topbar' }, el('button', { class: 'x', onclick: quitRound, 'aria-label': 'Quit round' }, '✕'), el('div', { class: 'prog' }, progEl),
        xpEl = el('span', { class: 'hudxp' }, '+' + play.xpGained + ' XP'), muteBtn()),
      comboEl = el('div', { class: 'combo' + (play.combo >= 3 ? ' on' : '') }, play.combo >= 3 ? `Combo x${play.combo}` : '\u00a0'),
      el('div', { class: 'playwrap' }, el('div', { class: 'stage' }, qEl, el('div', { class: 'tagrow' }, tagEl), hintEl), el('div', null, pad, check))
    );
  }

  function askQuestion() {
    play.input = ''; play.phase = 'ask'; play.busy = false; document.body.classList.remove('retry');
    renderPlay();
    const f = play.seq[play.i];
    play.qStart = Date.now(); play.allow = 0;
    if (car && canSpeak) {
      const t0 = play.qStart;
      speak(E.sayFact(f)).then(() => { if (play && play.seq[play.i] === f && play.qStart === t0) play.allow = Date.now() - t0; });
    }
  }

  function typed(d) {
    if (!play || play.busy) return;
    const f = play.seq[play.i];
    if (play.input.length >= 3) return;
    play.input += d;
    ansEl.textContent = play.input;
    if (play.input.length >= String(f.answer).length) submit(parseInt(play.input, 10));
  }
  function addXp(n) {
    if (!n) return;
    state.xp = (state.xp || 0) + n; play.xpGained += n;
    if (xpEl) { xpEl.textContent = '+' + play.xpGained + ' XP'; xpEl.classList.remove('bump'); void xpEl.offsetWidth; xpEl.classList.add('bump'); }
    updateCombo();
  }
  function updateCombo() {
    if (!comboEl) return;
    comboEl.textContent = play.combo >= 3 ? `Combo x${play.combo}` : '\u00a0';
    comboEl.className = 'combo' + (play.combo >= 3 ? ' on' : '');
  }
  function checkNow() {
    if (!play || play.busy) return;
    if (!play.input) { if (play.phase === 'ask') dontKnow(); return; }
    submit(parseInt(play.input, 10));
  }
  function backspace() { if (!play || play.busy) return; play.input = play.input.slice(0, -1); ansEl.textContent = play.input || ' '; }

  function dontKnow() {
    if (!play || play.busy) return;
    if (play.phase === 'retry') {
      const f = play.seq[play.i];
      showTag('The answer is ' + f.answer, false);
      if (car && canSpeak) speak(`It's ${f.answer}. Type ${f.answer}.`);
      return;
    }
    submit(null);
  }

  function showTag(text, fast) { tagEl.textContent = text; tagEl.className = 'tag' + (fast ? ' fast' : ''); tagEl.style.visibility = 'visible'; }

  function submit(value) {
    if (!play || play.busy) return;
    stopVoice();
    const f = play.seq[play.i];
    const ms = Math.min(Math.max(0, Date.now() - play.qStart), ANSWER_CAP);
    const correct = value === f.answer;

    if (play.phase === 'retry') {
      if (correct) { ansEl.className = 'ans ok'; play.busy = true; const t = G.cheer('fixed'); popTag(t, ''); sfx('fixed'); if (car && canSpeak) speak(t); setTimeout(next, 800); }
      else { qEl.classList.remove('shake'); void qEl.offsetWidth; qEl.classList.add('shake'); play.input = ''; ansEl.textContent = ' '; }
      return;
    }

    play.busy = true;
    play.asked++;
    tick();
    const limit = fastLimit(ms);

    if (play.mode === 'placement') {
      E.recordPlacement(state, f, correct, ms, limit); saveLocal();
      if (correct) { play.correct++; play.sumMs += ms; if (ms <= limit) play.fast++; ansEl.className = 'ans ok'; addXp(G.xpFor(true, ms <= limit, 0)); sfx('right'); }
      else { ansEl.className = 'ans'; ansEl.textContent = value === null ? '?' : ansEl.textContent; }
      setTimeout(next, correct ? 350 : 250);
      return;
    }

    const res = E.record(state, f, correct, ms, limit); saveLocal();
    if (correct) {
      play.correct++; play.sumMs += ms; if (res.fast) play.fast++;
      if (res.masteredNow) play.mastered.push(f);
      ansEl.className = 'ans ok';
      play.combo++; play.bestCombo = Math.max(play.bestCombo, play.combo);
      const xp = G.xpFor(true, res.fast, play.combo);
      addXp(xp);
      const text = G.cheer(res.fast ? 'fast' : 'right', play.combo);
      popTag(`${text}  +${xp} XP`, res.fast ? 'fast' : '');
      sfx(G.CHEERS.combo[play.combo] ? 'combo' : res.fast ? 'fast' : 'right');
      if (car && canSpeak) speak(text);
      setTimeout(next, res.fast ? 650 : 950);
    } else {
      play.combo = 0; updateCombo();
      sfx('wrong');
      play.missed.push(f);
      ansEl.className = 'ans bad';
      if (value === null) ansEl.textContent = '?';
      // bring this fact back a few questions later
      if (play.extra < 6) { play.seq.splice(Math.min(play.i + 4, play.seq.length), 0, f); play.extra++; }
      setTimeout(() => correction(f), 450);
    }
  }

  function correction(f) {
    if (!play || play.seq[play.i] !== f) return; // he quit during the feedback
    play.phase = 'retry'; document.body.classList.add('retry'); play.busy = false; play.input = '';
    ansEl.className = 'ans'; ansEl.textContent = ' ';
    hintEl.replaceChildren(el('div', { class: 'hintbox' },
      el('div', { class: 'muted small' }, 'No problem. Here’s the trick:'),
      el('div', null, el('b', null, `${f.left} ${E.OPS[f.op].sym} ${f.right} = ${f.answer}`)),
      el('div', { style: 'margin-top:6px' }, E.hint(f)),
      el('div', { class: 'muted small', style: 'margin-top:6px' }, 'Now type it yourself.')));
    const chk = app.querySelector('.checkbtn');
    if (chk && chk.getBoundingClientRect().bottom > window.innerHeight) chk.scrollIntoView({ block: 'end' }); // very small screens
    if (car && canSpeak) {
      speak(`${E.sayFact(f)} is ${f.answer}. ${E.hint(f)} Now type it.`);
    }
  }

  function next() {
    if (!play) return;
    play.i++;
    if (play.i >= play.seq.length) return finishRound();
    askQuestion();
  }

  function logSession() {
    if (!play) return;
    tick();
    if (play.asked) {
      state.sessions.push({ at: Date.now(), ms: play.activeMs, ops: play.ops, mode: play.mode, asked: play.asked, correct: play.correct, fast: play.fast, sumMs: play.sumMs, car });
      if (state.sessions.length > 600) state.sessions = state.sessions.slice(-600);
    }
    play.totalMs = (play.totalMs || 0) + play.activeMs;
    play.asked = play.correct = play.fast = play.sumMs = play.activeMs = 0; // so nothing is counted twice
  }

  // Phone locked, app switched or closed mid-round (pulling up to school): keep what he did.
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') {
      stopVoice();
      if (play) { play.pAsked = (play.pAsked || 0) + play.asked; play.pCorrect = (play.pCorrect || 0) + play.correct; play.pFast = (play.pFast || 0) + play.fast; logSession(); save(); pushCloud(true); }
    } else if (play) {
      play.lastTick = Date.now(); play.qStart = Date.now(); // sleep time doesn't count against him
      if (car) keepAwake(true);
    }
  });
  window.addEventListener('pagehide', () => { if (play) { logSession(); save(); } });
  window.addEventListener('popstate', () => { if (play) quitRound(); });

  function quitRound() {
    logSession(); save(); play = null; keepAwake(false); stopVoice();
    try { if (history.state && history.state.round) history.back(); } catch (e) { }
    viewHome();
  }

  function finishRound() {
    const p = play;
    const totals = { asked: p.asked + (p.pAsked || 0), correct: p.correct + (p.pCorrect || 0), fast: p.fast + (p.pFast || 0) };
    logSession();
    Object.assign(p, totals);
    const bk = p.ops.slice().sort().join('+');
    const prevBest = state.best[bk] || 0;
    const newBest = p.mode === 'practice' && prevBest > 0 && p.fast > prevBest;
    if (p.mode === 'placement') state.placed[p.ops[0]] = true;
    else if (p.fast > prevBest) state.best[bk] = p.fast;
    p.levelUps = E.checkLevelUps(state);
    p.stars = G.stars(p.asked, p.correct, p.fast);
    state.stars = (state.stars || 0) + (p.mode === 'practice' ? p.stars : 0);
    p.beaten = G.newlyBeaten(p.beatenBefore, state);
    p.rankAfter = G.rank(state);
    save();
    play = null; keepAwake(false);
    try { if (history.state && history.state.round) history.back(); } catch (e) { }
    viewResults(p, newBest, bk, prevBest);
  }

  function starRow(n) {
    return el('div', { class: 'stars' }, [1, 2, 3].map(i => el('span', { class: 'star' + (i <= n ? ' on' : ''), style: `animation-delay:${i * 0.18}s` }, '★')));
  }

  function viewResults(p, newBest, bk, prevBest) {
    const op = p.ops[0];
    const rankUp = p.rankAfter.index > p.rankBefore.index;
    const rankDown = p.rankAfter.index < p.rankBefore.index;
    const ups = p.levelUps || [];
    const beaten = p.beaten || [];
    const celebrate = [];
    if (rankDown) celebrate.push(el('div', { class: 'celebrate', style: 'border-color:var(--muted)' }, el('div', { class: 'cel-title' }, 'A few facts got rusty'),
      el('div', null, `You’re a ${p.rankAfter.name} for now. Answer them fast again and you’ll be back to ${p.rankBefore.name}.`)));
    if (rankUp) celebrate.push(el('div', { class: 'celebrate rank' }, el('div', { class: 'cel-title' }, '🏆 Rank up!'), el('div', null, `You’re now a ${p.rankAfter.name}. Keep going.`)));
    beaten.forEach(b => celebrate.push(el('div', { class: 'celebrate' + (b.boss ? ' boss' : '') },
      el('div', { class: 'cel-title' }, b.boss ? '💥 Boss defeated!' : '⭐ Level beaten!'),
      el('div', null, `${E.OPS[b.op].name} level ${b.number}: ${b.name}. Every fact in it is mastered.`))));
    ups.forEach(u => celebrate.push(el('div', { class: 'celebrate rank' }, el('div', { class: 'cel-title' }, '🎉 Bonus world unlocked!'),
      el('div', null, `You mastered every ${E.OPS[u].name.toLowerCase()} fact from 1 to 9. The 10s, 11s and 12s are open now.`))));
    if (rankUp || ups.length) sfx('rank'); else if (beaten.length || p.stars === 3) sfx('level'); else sfx('fast');

    if (p.mode === 'placement') {
      const known = E.allFacts(op).filter(f => (state.facts[f.key] || {}).lvl >= 2).length;
      const w = G.world(state, op);
      const msg = `Check done. You already know about ${known} of 81 ${E.OPS[op].name.toLowerCase()} facts. Your world starts at level ${w.current ? w.current.number : 1}.`;
      show(
        el('div', { class: 'brand' }, E.OPS[op].name + ' world'),
        el('h1', null, 'Check done!'),
        el('p', null, msg),
        el('div', { class: 'card' }, el('div', { class: 'opname' }, w.current ? `Level ${w.current.number}: ${w.current.name}` : 'World complete'), levelDots(w),
          el('div', { class: 'muted small', style: 'margin-top:8px' }, `+${p.xpGained} XP earned`)),
        ...celebrate,
        el('button', { class: 'btn', onclick: () => startRound([op], 'practice') }, w.current ? 'Play level ' + w.current.number : 'Play'),
        el('button', { class: 'btn ghost', onclick: viewHome }, 'Home')
      );
      if (car && canSpeak) speak(msg);
      return;
    }
    const acc = p.asked ? Math.round(p.correct / p.asked * 100) : 0;
    const uniqMissed = [...new Map(p.missed.map(f => [f.key, f])).values()];
    const headline = G.roundMessage(p.stars, acc, p.fast, uniqMissed.length);
    const spoken = (rankUp ? `Rank up! You're now a ${p.rankAfter.name}. ` : '') + beaten.map(b => b.boss ? 'Boss defeated! ' : 'Level beaten! ').join('') + headline + ` You earned ${p.xpGained} XP.`;
    const w = p.ops.length === 1 ? G.world(state, op) : null;
    show(
      el('div', { class: 'brand' }, 'Round complete'),
      starRow(p.stars),
      el('h1', { class: 'center' }, headline),
      el('div', { class: 'center xpgain' }, `+${p.xpGained} XP`),
      ...celebrate,
      el('div', { class: 'stats' },
        el('div', { class: 'stat' }, el('div', { class: 'v' }, acc + '%'), el('div', { class: 'l' }, 'right')),
        el('div', { class: 'stat' }, el('div', { class: 'v' }, p.fast), el('div', { class: 'l' }, 'fast answers' + (newBest ? ' · new best!' : ''))),
        el('div', { class: 'stat' }, el('div', { class: 'v' }, 'x' + p.bestCombo), el('div', { class: 'l' }, 'best combo')),
        el('div', { class: 'stat' }, el('div', { class: 'v' }, Math.max(0.1, Math.round((p.totalMs || 0) / 60000 * 10) / 10) + ' min'), el('div', { class: 'l' }, 'played'))),
      w ? (() => {
        const left = w.current ? w.current.facts.filter(f => E.status(state, f.key) !== 'green') : [];
        return el('div', { class: 'card' }, el('div', { class: 'opname' }, w.current ? `Level ${w.current.number}: ${w.current.name}` : `${E.OPS[op].name} world complete!`),
          w.current ? el('div', { class: 'muted small' }, `${w.current.mastered} of ${w.current.total} mastered. ${left.length} to go to beat this level.`) : null, levelDots(w),
          left.length ? el('div', { class: 'small', style: 'margin-top:12px;font-weight:700' }, 'Facts left in this level') : null,
          left.length ? el('div', { class: 'chips' }, left.map(f => el('span', { class: 'chip left' }, `${f.left} ${E.OPS[f.op].sym} ${f.right}`))) : null);
      })() : null,
      p.mastered.length ? el('div', { class: 'card' }, el('div', { class: 'opname' }, 'Newly mastered'), el('div', { class: 'chips' }, p.mastered.map(f => el('span', { class: 'chip' }, `${f.left} ${E.OPS[f.op].sym} ${f.right} = ${f.answer}`)))) : null,
      uniqMissed.length ? el('div', { class: 'card' }, el('div', { class: 'opname' }, 'Practice these next'), el('div', { class: 'chips' }, uniqMissed.map(f => el('span', { class: 'chip red' }, `${f.left} ${E.OPS[f.op].sym} ${f.right} = ${f.answer}`)))) : null,
      el('button', { class: 'btn', onclick: () => startRound(p.ops, 'practice') }, 'Play again'),
      el('button', { class: 'btn ghost', onclick: viewHome }, 'Home')
    );
    if (car && canSpeak) speak(spoken);
  }

  // ---------- parent ----------
  function pinLock() { return parseInt(lsGet('fastfacts.pinlock') || '0', 10); }
  function viewPinGate() {
    let entry = '';
    const dots = el('div', { class: 'pinrow' });
    const err = el('p', { class: 'small', style: 'color:var(--red);text-align:center;min-height:20px' });
    const draw = () => dots.replaceChildren(...[0, 1, 2, 3].map(i => el('i', { class: i < entry.length ? 'f' : '' })));
    const press = d => {
      if (entry.length >= 4) return;
      entry += d; draw();
      if (entry.length === 4) {
        const wait = Math.ceil((pinLock() - Date.now()) / 1000);
        if (wait > 0) { err.textContent = `Too many tries. Wait ${wait} seconds.`; entry = ''; setTimeout(draw, 250); return; }
        if (entry === state.pin) { lsSet('fastfacts.pinfails', '0'); viewParent(state, false); return; }
        const fails = parseInt(lsGet('fastfacts.pinfails') || '0', 10) + 1;
        lsSet('fastfacts.pinfails', String(fails));
        if (fails >= 5) { lsSet('fastfacts.pinlock', String(Date.now() + 60000 * Math.pow(2, Math.min(fails - 5, 6)))); err.textContent = 'Too many tries. Locked for a while.'; }
        else err.textContent = 'Wrong PIN';
        entry = ''; setTimeout(draw, 250);
      }
    };
    draw();
    show(
      el('div', { class: 'brand' }, 'Parent'),
      el('h1', { style: 'text-align:center' }, 'Enter parent PIN'),
      dots, err,
      el('div', { class: 'pad' }, [1, 2, 3, 4, 5, 6, 7, 8, 9].map(d => el('button', { onclick: () => press(String(d)) }, d)),
        el('button', { class: 'fn', onclick: viewHome }, '✕'), el('button', { onclick: () => press('0') }, '0'),
        el('button', { class: 'fn', onclick: () => { entry = entry.slice(0, -1); draw(); } }, '⌫'))
    );
  }

  function opGrid(s, op) {
    const max = E.maxFor(s, op);
    const cells = [el('div', { class: 'h' }, E.OPS[op].sym)];
    for (let b = 1; b <= max; b++) cells.push(el('div', { class: 'h' }, b));
    for (let a = 1; a <= max; a++) {
      cells.push(el('div', { class: 'h' }, a));
      for (let b = 1; b <= max; b++) {
        const f = E.makeFact(op, a, b);
        const st = E.status(s, f.key);
        cells.push(el('div', { class: 'c ' + st, title: `${f.left} ${E.OPS[op].sym} ${f.right} = ${f.answer}` }));
      }
    }
    return el('div', { class: 'grid', style: `grid-template-columns:22px repeat(${max}, minmax(0, 1fr))` }, cells);
  }

  function trend(now, before, better) {
    if (now == null) return '—';
    if (before == null) return '';
    const d = now - before;
    if (Math.abs(d) < (better === 'down' ? 0.15 : 2)) return ' (same as last week)';
    const good = better === 'down' ? d < 0 : d > 0;
    return (good ? ' ▲ better than last week' : ' ▼ down from last week');
  }

  function viewParent(s, remote) {
    const sum = E.summary(s);
    const name = s.kid || 'Your kid';
    const tw = sum.thisWeek, lw = sum.lastWeek;
    const maxMin = Math.max(5, ...sum.days.map(d => d.minutes));
    const dayNames = ['S', 'M', 'T', 'W', 'T', 'F', 'S'];
    const sections = [];

    sections.push(
      el('div', { class: 'row spread' }, el('div', { class: 'brand' }, 'Parent view'),
        remote ? el('button', { class: 'link', onclick: () => refreshRemote() }, 'Refresh') : el('button', { class: 'link', onclick: viewHome }, 'Done')),
      el('h1', null, `${name}’s progress`),
      el('p', null, `Rank: ${G.rank(s).name} (${G.rank(s).mastered} facts mastered) · ${(s.xp || 0).toLocaleString()} XP · ${s.stars || 0} stars earned`),
      el('p', { class: 'muted small' }, remote ? `Last practice synced ${s.updated ? new Date(s.updated).toLocaleString() : 'never'}` : (cloudOn() ? (syncErr ? 'Cloud sync: waiting for a connection' : 'Cloud sync on') : 'Saved on this phone only')),
      el('div', { class: 'stats' },
        el('div', { class: 'stat' }, el('div', { class: 'v' }, sum.streak + (sum.streak === 1 ? ' day' : ' days')), el('div', { class: 'l' }, 'streak')),
        el('div', { class: 'stat' }, el('div', { class: 'v' }, sum.todayMin + ' min'), el('div', { class: 'l' }, 'practiced today')),
        el('div', { class: 'stat' }, el('div', { class: 'v' }, tw.accuracy == null ? '—' : tw.accuracy + '%'), el('div', { class: 'l' }, 'right this week' + trend(tw.accuracy, lw.accuracy, 'up'))),
        el('div', { class: 'stat' }, el('div', { class: 'v' }, tw.avgSec == null ? '—' : tw.avgSec + ' s'), el('div', { class: 'l' }, 'avg answer time' + trend(tw.avgSec, lw.avgSec, 'down'))))
    );

    sections.push(el('h2', null, 'Minutes per day (last 14 days)'),
      el('div', { class: 'card' },
        el('div', { class: 'days' }, sum.days.map(d => el('div', { class: d.minutes ? '' : 'zero', title: `${d.day}: ${d.minutes} min`, style: `height:${Math.max(2, d.minutes / maxMin * 100)}%` }))),
        el('div', { class: 'daylabels' }, sum.days.map(d => el('span', null, dayNames[new Date(d.day + 'T12:00').getDay()])))));

    sections.push(el('h2', null, 'Stuck on'),
      sum.stuck.length ? el('div', { class: 'card' }, el('p', { class: 'muted small', style: 'margin-top:0' }, 'Missed two or more times and not mastered yet. Good ones to quiz at dinner.'),
        el('div', { class: 'chips' }, sum.stuck.map(x => el('span', { class: 'chip red' }, `${x.text}  ·  missed ${x.wrong}×`))))
        : el('p', { class: 'muted' }, 'Nothing yet.'));

    sections.push(el('h2', null, 'Every fact'),
      el('div', { class: 'legend' }, el('span', { style: '--c:var(--green)' }, 'mastered (fast and right)'), el('span', { style: '--c:var(--yellow)' }, 'getting there'), el('span', { style: '--c:var(--red)' }, 'struggling'), el('span', { style: '--c:var(--new)' }, 'not seen')));
    E.OP_KEYS.forEach(op => {
      const o = sum.ops[op];
      const label = op === 'sub' ? 'Rows: number taken away. Columns: the answer.' : op === 'div' ? 'Rows: number divided by. Columns: the answer.' : '';
      sections.push(el('div', { class: 'card' },
        el('div', { class: 'row spread' }, el('span', { class: 'opname' }, E.OPS[op].name), el('span', { class: 'muted small' }, s.placed && s.placed[op] ? `${o.mastered} / ${o.total} mastered${o.level === 2 ? ' (through 12)' : ''}` : 'not started')),
        (() => { const w = G.world(s, op); return s.placed && s.placed[op] ? el('div', { class: 'small', style: 'margin:4px 0' }, w.current ? `On level ${w.current.number}: ${w.current.name} (${w.current.mastered}/${w.current.total} mastered)` : 'World complete') : null; })(),
        label ? el('div', { class: 'muted small' }, label) : null,
        opGrid(s, op)));
    });

    if (!remote) {
      sections.push(el('h2', null, 'Settings'));
      if (cloudOn()) sections.push(el('div', { class: 'card' }, el('div', { class: 'opname' }, 'Family code'),
        el('p', { class: 'muted small' }, 'Open Math Arcade on your own phone, choose “I’m the parent” and enter this code to see his progress from anywhere.'),
        el('div', { class: 'code' }, s.family),
        el('button', { class: 'btn ghost', onclick: () => { try { navigator.clipboard.writeText(s.family); } catch (e) { } } }, 'Copy code')));
      else sections.push(el('p', { class: 'note' }, 'Cloud saving isn’t connected yet, so this page only shows on this phone. Once it’s connected you’ll be able to check from your own phone.'));
      sections.push(
        shareCard(),
        el('button', { class: 'btn ghost', onclick: () => shareSummary(s, sum) }, 'Send me a summary'),
        el('button', { class: 'btn ghost', onclick: () => viewSetPin(true) }, 'Change PIN'),
        el('button', { class: 'btn ghost', style: 'color:var(--red)', onclick: ev => {
          const btn = ev.currentTarget;
          if (!btn.dataset.armed) { btn.dataset.armed = '1'; btn.textContent = 'Tap again to erase everything. This can’t be undone.'; setTimeout(() => { if (btn.isConnected) { delete btn.dataset.armed; btn.textContent = 'Reset all progress'; } }, 5000); return; }
          const keep = { kid: state.kid, pin: state.pin, family: state.family }; state = Object.assign(E.newState(), keep); save(); viewHome();
        } }, 'Reset all progress'));
    } else {
      sections.push(el('h2', null, 'Share'), shareCard());
      sections.push(el('button', { class: 'link', onclick: () => { role = null; lsSet('fastfacts.role', ''); viewRole(); } }, 'Unlink this phone'));
    }
    show(...sections);
  }

  function refreshRemote() {
    rpc('get_progress', { p_code: parentCode }).then(d => { if (d) viewParent(d, true); }).catch(() => alertNote('Couldn’t reach the cloud.'));
  }
  function alertNote(t) { const n = el('p', { class: 'note' }, t); app.prepend(n); setTimeout(() => n.remove(), 3000); }

  function shareSummary(s, sum) {
    const lines = [`Math Arcade: ${s.kid}`, `Rank: ${G.rank(s).name}, ${G.rank(s).mastered} facts mastered`, `Streak: ${sum.streak} days. Today: ${sum.todayMin} min.`];
    E.OP_KEYS.forEach(op => { if (s.placed[op]) lines.push(`${E.OPS[op].name}: ${sum.ops[op].mastered}/${sum.ops[op].total} mastered${sum.ops[op].level === 2 ? ' (through 12)' : ''}`); });
    if (sum.thisWeek.accuracy != null) lines.push(`This week: ${sum.thisWeek.accuracy}% right, ${sum.thisWeek.avgSec}s average.`);
    if (sum.stuck.length) lines.push('Stuck on: ' + sum.stuck.map(x => x.text).join(', '));
    const text = lines.join('\n');
    const copy = () => { try { navigator.clipboard.writeText(text).then(() => alertNote('Summary copied. Paste it in a text.'), () => alertNote(text)); } catch (e) { alertNote(text); } };
    if (navigator.share) navigator.share({ title: 'Math Arcade progress', text }).catch(err => { if (!err || err.name !== 'AbortError') copy(); });
    else copy();
  }

  // Belt and braces for older phones: block the double-tap zoom gesture itself.
  let lastTouch = 0;
  document.addEventListener('touchend', e => {
    const now = Date.now();
    if (now - lastTouch < 350 && e.target.closest('button')) { e.preventDefault(); e.target.closest('button').click(); }
    lastTouch = now;
  }, { passive: false });

  // keyboard support (testing on a computer)
  document.addEventListener('keydown', e => {
    if (!play) return;
    if (/^\d$/.test(e.key)) typed(e.key);
    else if (e.key === 'Backspace') backspace();
    else if (e.key === '?') dontKnow();
    else if (e.key === 'Enter') checkNow();
  });

  // offline support when served from a real web host
  if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1')) {
    navigator.serviceWorker.register('sw.js').catch(() => { });
  }

  // ---------- start ----------
  if (role === 'parent' && parentCode && cloudOn()) {
    show(el('p', { class: 'muted' }, 'Loading…'));
    rpc('get_progress', { p_code: parentCode }).then(d => d ? viewParent(d, true) : viewParentLink()).catch(() => viewParentLink());
  } else if (role === 'kid' && state.kid && state.pin) {
    viewHome(); pushCloud(true);
  } else viewRole();
})();
