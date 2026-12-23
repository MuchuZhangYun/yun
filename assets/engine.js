/* yun · 游戏运行时（零依赖）
 *
 * 职责只有五件：鼠标聚光、线索库存、链接解锁、口令门、存档码。
 * 不做的事：不渲染剧情、不发请求、不做权限校验（纯前端做不到，见 开发步骤.txt 4.3）。
 *
 * 页面用法（约定优于配置，类名与属性名都不要改，theme.css 与 tools/check.mjs 都依赖它们）：
 *   <body data-hud="on" data-page="c1-01">
 *   <button class="wf-clue" data-clue="T-03">同步日志 23:52 条目</button>
 *   <a href="c1-02.html" data-require="T-03,T-04" data-lockhint="还缺回收站快照">卷二</a>
 *   <form class="wf-gate" data-gate="<sha256hex>" data-gate-clue="T-09">…</form>
 *   <span data-clue-auto="T-02">只要打开本页就自动归档</span>
 *
 * 控制台调试：window.yun.state() / yun.has('T-03') / yun.add('T-03') / yun.dump() / yun.reset()
 */
(function () {
  'use strict';

  var KEY = 'yun.save.v1';
  var VERSION = 1;
  var ID_RE = /^T-\d{2}$/;

  /* ---------- 存储：file:// 下 localStorage 可能直接抛异常，先探一次 ---------- */
  var storage = (function () {
    var ok = false;
    var probe = '__yun_probe__';
    try {
      localStorage.setItem(probe, '1');
      localStorage.removeItem(probe);
      ok = true;
    } catch (e) {
      ok = false;
    }
    var mem = {};
    return {
      persistent: ok,
      get: function (k) { return ok ? localStorage.getItem(k) : (k in mem ? mem[k] : null); },
      set: function (k, v) { try { if (ok) localStorage.setItem(k, v); else mem[k] = v; } catch (e) { mem[k] = v; } },
      del: function (k) { try { if (ok) localStorage.removeItem(k); } catch (e) {} delete mem[k]; }
    };
  })();

  function blank(page) {
    return { v: VERSION, clues: [], page: page || '' };
  }

  function load() {
    var raw = storage.get(KEY);
    if (!raw) return blank();
    var s;
    try { s = JSON.parse(raw); } catch (e) { return blank(); }
    if (!s || s.v !== VERSION || !Array.isArray(s.clues)) return blank();
    s.clues = s.clues.filter(function (id) { return ID_RE.test(id); });
    s.page = typeof s.page === 'string' ? s.page : '';
    return s;
  }

  var state = load();

  function persist() {
    storage.set(KEY, JSON.stringify(state));
    render();
    document.dispatchEvent(new CustomEvent('yun:change', { detail: { clues: state.clues.slice() } }));
  }

  function has(id) { return state.clues.indexOf(id) > -1; }

  function add(id) {
    id = String(id || '').trim();
    if (!ID_RE.test(id)) { console.warn('[yun] 非法线索编号，已忽略：', id); return false; }
    if (has(id)) return false;
    state.clues.push(id);
    state.clues.sort();
    persist();
    return true;
  }

  /* ---------- SHA-256：优先 WebCrypto，非安全上下文时退到自带实现 ---------- */
  var K = [
    0x428a2f98,0x71374491,0xb5c0fbcf,0xe9b5dba5,0x3956c25b,0x59f111f1,0x923f82a4,0xab1c5ed5,
    0xd807aa98,0x12835b01,0x243185be,0x550c7dc3,0x72be5d74,0x80deb1fe,0x9bdc06a7,0xc19bf174,
    0xe49b69c1,0xefbe4786,0x0fc19dc6,0x240ca1cc,0x2de92c6f,0x4a7484aa,0x5cb0a9dc,0x76f988da,
    0x983e5152,0xa831c66d,0xb00327c8,0xbf597fc7,0xc6e00bf3,0xd5a79147,0x06ca6351,0x14292967,
    0x27b70a85,0x2e1b2138,0x4d2c6dfc,0x53380d13,0x650a7354,0x766a0abb,0x81c2c92e,0x92722c85,
    0xa2bfe8a1,0xa81a664b,0xc24b8b70,0xc76c51a3,0xd192e819,0xd6990624,0xf40e3585,0x106aa070,
    0x19a4c116,0x1e376c08,0x2748774c,0x34b0bcb5,0x391c0cb3,0x4ed8aa4a,0x5b9cca4f,0x682e6ff3,
    0x748f82ee,0x78a5636f,0x84c87814,0x8cc70208,0x90befffa,0xa4506ceb,0xbef9a3f7,0xc67178f2
  ];

  function rotr(x, n) { return (x >>> n) | (x << (32 - n)); }

  function sha256Soft(str) {
    var bytes = new TextEncoder().encode(str);
    var bitLen = bytes.length * 8;
    var padLen = (((bytes.length + 9 + 63) >> 6) << 6);
    var buf = new Uint8Array(padLen);
    buf.set(bytes);
    buf[bytes.length] = 0x80;
    var hi = Math.floor(bitLen / 4294967296);
    var lo = bitLen >>> 0;
    var o = padLen - 8;
    buf[o] = (hi >>> 24) & 255; buf[o + 1] = (hi >>> 16) & 255;
    buf[o + 2] = (hi >>> 8) & 255; buf[o + 3] = hi & 255;
    buf[o + 4] = (lo >>> 24) & 255; buf[o + 5] = (lo >>> 16) & 255;
    buf[o + 6] = (lo >>> 8) & 255; buf[o + 7] = lo & 255;

    var H = [0x6a09e667,0xbb67ae85,0x3c6ef372,0xa54ff53a,0x510e527f,0x9b05688c,0x1f83d9ab,0x5be0cd19];
    var w = new Int32Array(64);

    for (var blk = 0; blk < padLen; blk += 64) {
      var i;
      for (i = 0; i < 16; i++) {
        var p = blk + i * 4;
        w[i] = ((buf[p] << 24) | (buf[p + 1] << 16) | (buf[p + 2] << 8) | buf[p + 3]) | 0;
      }
      for (i = 16; i < 64; i++) {
        var x = w[i - 15], y = w[i - 2];
        var s0 = (rotr(x, 7) ^ rotr(x, 18) ^ (x >>> 3)) | 0;
        var s1 = (rotr(y, 17) ^ rotr(y, 19) ^ (y >>> 10)) | 0;
        w[i] = (w[i - 16] + s0 + w[i - 7] + s1) | 0;
      }
      var a = H[0], b = H[1], c = H[2], d = H[3], e = H[4], f = H[5], g = H[6], h = H[7];
      for (i = 0; i < 64; i++) {
        var S1 = (rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)) | 0;
        var ch = ((e & f) ^ (~e & g)) | 0;
        var t1 = (h + S1 + ch + K[i] + w[i]) | 0;
        var S0 = (rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)) | 0;
        var maj = ((a & b) ^ (a & c) ^ (b & c)) | 0;
        var t2 = (S0 + maj) | 0;
        h = g; g = f; f = e; e = (d + t1) | 0;
        d = c; c = b; b = a; a = (t1 + t2) | 0;
      }
      H[0] = (H[0] + a) | 0; H[1] = (H[1] + b) | 0; H[2] = (H[2] + c) | 0; H[3] = (H[3] + d) | 0;
      H[4] = (H[4] + e) | 0; H[5] = (H[5] + f) | 0; H[6] = (H[6] + g) | 0; H[7] = (H[7] + h) | 0;
    }
    var out = '';
    for (i = 0; i < 8; i++) out += ('00000000' + (H[i] >>> 0).toString(16)).slice(-8);
    return out;
  }

  var hashImpl = 'soft';

  function sha256Hex(str) {
    if (!(window.crypto && window.crypto.subtle && window.TextEncoder)) {
      return Promise.resolve(sha256Soft(str));
    }
    hashImpl = 'webcrypto';
    return window.crypto.subtle
      .digest('SHA-256', new TextEncoder().encode(str))
      .then(function (buf) {
        var u = new Uint8Array(buf), s = '';
        for (var i = 0; i < u.length; i++) s += ('0' + u[i].toString(16)).slice(-2);
        return s;
      })
      .catch(function () { hashImpl = 'soft'; return sha256Soft(str); });
  }

  /* ---------- 存档码：换浏览器 / 报卡点用 ---------- */
  function exportCode() {
    var payload = 'v' + VERSION + '|' + state.clues.join(',') + '|' + state.page;
    return btoa(unescape(encodeURIComponent(payload)));
  }

  function importCode(code) {
    var payload;
    try {
      payload = decodeURIComponent(escape(atob(String(code || '').trim())));
    } catch (e) {
      return { ok: false, reason: '存档码不是合法的 base64' };
    }
    var parts = payload.split('|');
    if (parts.length !== 3 || parts[0] !== 'v' + VERSION) {
      return { ok: false, reason: '存档码版本不匹配' };
    }
    var ids = parts[1] ? parts[1].split(',') : [];
    var bad = ids.filter(function (id) { return !ID_RE.test(id); });
    if (bad.length) return { ok: false, reason: '存档码里有非法编号：' + bad.join(' ') };
    state.clues = ids.filter(function (id, i) { return ids.indexOf(id) === i; }).sort();
    state.page = parts[2];
    persist();
    return { ok: true, count: state.clues.length };
  }

  function reset() {
    state = blank(document.body.dataset.page || '');
    storage.del(KEY);
    render();
  }

  /* ---------- 链接解锁 ---------- */
  function missingFor(el) {
    var need = (el.getAttribute('data-require') || '')
      .split(',').map(function (s) { return s.trim(); }).filter(Boolean);
    return need.filter(function (id) { return !has(id); });
  }

  function paintLocks() {
    var links = document.querySelectorAll('a[data-require]');
    Array.prototype.forEach.call(links, function (a) {
      var missing = missingFor(a);
      var note = a.nextElementSibling;
      if (!(note && note.classList.contains('yun-lock'))) note = null;
      if (!missing.length) {
        a.classList.remove('yun-locked');
        a.removeAttribute('aria-disabled');
        if (note) note.remove();
        return;
      }
      a.classList.add('yun-locked');
      a.setAttribute('aria-disabled', 'true');
      if (!note) {
        note = document.createElement('span');
        note.className = 'yun-lock';
        note.setAttribute('role', 'note');
        a.parentNode.insertBefore(note, a.nextSibling);
      }
      var hint = a.getAttribute('data-lockhint');
      note.textContent = '未解锁：' + (hint || '还缺 ' + missing.length + ' 项证据') +
        '（已持有 ' + state.clues.length + ' 项）';
    });
  }

  function paintClues() {
    var els = document.querySelectorAll('[data-clue],[data-clue-auto]');
    Array.prototype.forEach.call(els, function (el) {
      var id = el.getAttribute('data-clue') || el.getAttribute('data-clue-auto');
      if (!ID_RE.test(id)) { console.warn('[yun] 页面上有非法线索编号：', id, el); return; }
      if (el.tagName === 'BUTTON') {
        el.setAttribute('aria-pressed', has(id) ? 'true' : 'false');
      } else {
        el.classList.toggle('yun-held', has(id));
      }
    });
  }

  function render() {
    paintClues();
    paintLocks();
    var hud = document.querySelector('.yun-hud');
    if (hud) {
      var n = hud.querySelector('[data-count]');
      if (n) n.textContent = String(state.clues.length);
    }
    /* 页面正文里想显示证据数的地方（例如卷二入口）用同一个来源，别各写一份 */
    Array.prototype.forEach.call(document.querySelectorAll('[data-clue-count]'), function (el) {
      el.textContent = String(state.clues.length);
    });
  }

  /* ---------- 口令门 ---------- */
  function wireGate(form) {
    var want = (form.getAttribute('data-gate') || '').toLowerCase();
    var input = form.querySelector('input');
    var msg = form.querySelector('.wf-gate-msg');
    var granted = (form.getAttribute('data-gate-clue') || '')
      .split(',').map(function (s) { return s.trim(); }).filter(Boolean);

    if (!want) { console.warn('[yun] 口令门缺少 data-gate', form); return; }

    if (granted.length && granted.every(has)) {
      form.classList.add('yun-gate-open');
      if (msg) { msg.textContent = '已开启。'; msg.className = 'wf-gate-msg is-ok'; }
      var f = form.querySelector('button');
      if (f) f.disabled = true;
      return;
    }

    form.addEventListener('submit', function (ev) {
      ev.preventDefault();
      var val = (input.value || '').trim().toLowerCase().replace(/\s+/g, '');
      if (!val) { if (msg) { msg.textContent = '先输入内容。'; msg.className = 'wf-gate-msg is-no'; } return; }
      sha256Hex(val).then(function (hex) {
        if (hex === want) {
          granted.forEach(add);
          form.classList.add('yun-gate-open');
          if (msg) { msg.textContent = '校验通过，已归档 ' + granted.length + ' 项证据。'; msg.className = 'wf-gate-msg is-ok'; }
          var go = form.getAttribute('data-gate-goto');
          var fb = form.querySelector('button');
          if (fb) fb.disabled = true;   /* 与重进页面时的"已开启"状态保持一致，别让人反复提交 */
          if (go) setTimeout(function () { location.href = go; }, 700);
        } else {
          /* 关键：失败一个字都不写进库存 */
          if (msg) { msg.textContent = '不对。这条记录没有进入证物柜。'; msg.className = 'wf-gate-msg is-no'; }
        }
      });
    });
  }

  /* ---------- 启动 ---------- */
  function boot() {
    var body = document.body;

    /* 锁住的链接仍然会被点击／回车激活，这里统一拦下——「看得见但走不动」才是 4.1 的约定。
       注意这是体验层，不是防作弊层：直接改地址栏照样进得去，见 4.3。 */
    document.addEventListener('click', function (ev) {
      var a = ev.target && ev.target.closest ? ev.target.closest('a[data-require]') : null;
      if (!a || !a.classList.contains('yun-locked')) return;
      ev.preventDefault();
      var note = a.nextElementSibling;
      if (note && note.classList.contains('yun-lock')) {
        note.classList.add('yun-flash');
        setTimeout(function () { note.classList.remove('yun-flash'); }, 1200);
      }
    }, true);

    if (body.hasAttribute('data-spotlight')) {
      window.addEventListener('pointermove', function (e) {
        document.documentElement.style.setProperty('--mx', e.clientX + 'px');
        document.documentElement.style.setProperty('--my', e.clientY + 'px');
      }, { passive: true });
    }

    var page = body.dataset.page || '';
    if (page) { state.page = page; storage.set(KEY, JSON.stringify(state)); }

    Array.prototype.forEach.call(document.querySelectorAll('[data-clue]'), function (el) {
      if (el.tagName !== 'BUTTON') return;
      if (!el.hasAttribute('type')) el.type = 'button';
      el.addEventListener('click', function () {
        var id = el.getAttribute('data-clue');
        var first = add(id);
        if (!first) {
          /* 重复点击不再写档，只回一下状态 */
          render();
        }
      });
    });

    Array.prototype.forEach.call(document.querySelectorAll('[data-clue-auto]'), function (el) {
      add(el.getAttribute('data-clue-auto'));
    });

    Array.prototype.forEach.call(document.querySelectorAll('form.wf-gate'), wireGate);

    if (body.dataset.hud === 'on') {
      var hud = document.createElement('div');
      hud.className = 'yun-hud' + (storage.persistent ? '' : ' is-nostorage');
      hud.innerHTML =
        '证据 <b data-count>0</b>' +
        '<button type="button" data-act="dump">存档码</button>' +
        '<button type="button" data-act="load">读取</button>' +
        '<button type="button" data-act="reset">清档</button>';
      body.appendChild(hud);
      hud.addEventListener('click', function (ev) {
        var act = ev.target.getAttribute('data-act');
        if (!act) return;
        if (act === 'dump') {
          var code = exportCode();
          console.log('[yun] 存档码：', code);
          window.prompt('复制这段存档码（同时在 console 里）：', code);
        } else if (act === 'load') {
          var r = importCode(window.prompt('粘贴存档码：') || '');
          alert(r.ok ? ('已还原 ' + r.count + ' 项证据') : ('读取失败：' + r.reason));
        } else {
          reset();
          location.reload();
        }
      });
    }

    render();
  }

  window.yun = {
    has: has,
    add: add,
    state: function () { return { clues: state.clues.slice(), page: state.page, persistent: storage.persistent }; },
    exportCode: exportCode,
    importCode: importCode,
    reset: reset,
    sha256Hex: sha256Hex,
    hashImpl: function () { return hashImpl; },
    storagePersistent: function () { return storage.persistent; }
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
