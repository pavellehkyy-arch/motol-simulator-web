/* Motol Training – přihlášení účtem z Motol Simulatoru (Supabase, kód z e-mailu). Bez knihoven.
   Je to zmenšená obdoba simulátorového online.js: jen to, co potřebuje race-net.js (online jízda) a okno přihlášení.
   window.Online: loggedIn(), email(), profile(), accessToken(minLeft), uid(), names(ids), config(), iceServers(),
   sendCode(email), verify(email, code), loadProfile(), setNickname(n), signOut(), onChange (callback). */
(function () {
  'use strict';
  var G = window;
  var CFG = {
    url: 'https://maiswaiilplgvewuurux.supabase.co',
    key: 'sb_publishable_O9_eyeEuS4QHe4q2jYgRZg_mDnHKm-o'   // veřejný klíč, smí být v kódu (stejný jako v simulátoru)
  };
  var MSG = {
    network: 'Nejde se připojit. Zkontroluj internet a zkus to znovu.',
    rate: 'Moc pokusů najednou. Počkej chvilku a zkus to znovu.',
    bad_email: 'Tohle nevypadá jako e-mail.',
    otp: 'Kód nesedí nebo vypršel. Zkus ho opsat znovu, případně si pošli nový.',
    invalid_nickname: 'Přezdívka musí mít 3 až 16 znaků a nesmí obsahovat < > & " \' \\',
    nickname_taken: 'Tahle přezdívka je už obsazená.',
    not_authenticated: 'Nejdřív se přihlas.',
    fail: 'Něco se nepovedlo. Zkus to znovu.'
  };
  var KEY = 'motol_session';   // stejné přihlášení jako hra (online.js), běží na stejné adrese motolsimulator.com
  var O = { onChange: null };
  G.Online = O;
  var S = null, P = null;   // S = přihlášení {access, refresh, exp, email}, P = profil {nickname, nickname_status}

  function now() { return Math.floor(Date.now() / 1000); }
  function changed() { if (typeof O.onChange === 'function') try { O.onChange(); } catch (e) {} }
  function save() { try { if (S) localStorage.setItem(KEY, JSON.stringify(S)); else localStorage.removeItem(KEY); } catch (e) {} }
  function stored() { try { var x = JSON.parse(localStorage.getItem(KEY) || 'null'); return x && x.access && x.refresh ? x : null; } catch (e) { return null; } }
  S = stored();

  function http(path, body, opts) {
    opts = opts || {};
    var h = { apikey: CFG.key, 'Content-Type': 'application/json' };
    if (opts.token) h.Authorization = 'Bearer ' + opts.token;
    return fetch(CFG.url + path, { method: opts.method || 'POST', headers: h, body: body === undefined ? undefined : JSON.stringify(body) })
      .then(function (r) { return r.text().then(function (t) { var d = null; try { d = t ? JSON.parse(t) : null; } catch (e) {} return { ok: r.ok, status: r.status, data: d }; }); })
      .catch(function () { return { ok: false, status: 0, data: null }; });
  }
  function errCode(r) {
    if (!r || r.status === 0) return 'network';
    var d = r.data || {}, m = String(d.message || d.msg || d.error_description || d.error || '');
    if (r.status === 429 || /rate.?limit|too many/i.test(m)) return 'rate';
    return m || ('http_' + r.status);
  }
  O.message = function (code) { return MSG[code] || MSG.fail; };

  function setSess(d, email) {
    S = { access: d.access_token, refresh: d.refresh_token, exp: d.expires_at || (now() + (d.expires_in || 3600)),
      email: (d.user && d.user.email) || email || (S && S.email) || '' };
    save();
  }
  // jiná karta mezitím obnovila přihlášení (obnovovací klíč jde použít jen jednou): převezmi ho
  function adopt() { var x = stored(); if (x && S && x.refresh !== S.refresh) { S = x; return true; } return false; }
  addEventListener('storage', function (e) { if (e.key === KEY && S) adopt(); });

  var refreshing = null;
  function token(minLeft) {
    if (!S) return Promise.resolve(null);
    adopt();
    if (S.exp - (minLeft || 60) > now()) return Promise.resolve(S.access);
    if (refreshing) return refreshing;
    var used = S.refresh;
    refreshing = http('/auth/v1/token?grant_type=refresh_token', { refresh_token: S.refresh }).then(function (r) {
      if (r.ok && r.data && r.data.access_token) { setSess(r.data); return S.access; }
      if (!S) return null;
      if (adopt()) return S.exp - 30 > now() ? S.access : null;
      if ((r.status === 400 || r.status === 401 || r.status === 403) && S.refresh === used) { S = null; P = null; save(); changed(); }
      return null;   // výpadek sítě: přihlášení zůstává
    }).then(function (t) { refreshing = null; return t; }, function () { refreshing = null; return null; });
    return refreshing;
  }
  function rpc(name, args) {
    return token().then(function (t) { if (!t) return { ok: false, status: 401, data: null }; return http('/rest/v1/rpc/' + name, args || {}, { token: t }); });
  }

  O.loggedIn = function () { return !!S; };
  O.email = function () { return S ? S.email : ''; };
  O.profile = function () { return P; };
  O.gold = function () { return !!(P && P.badge === 'gold'); };   // Motol Training je jen pro Gold účty
  O.ready = function () { return !!(P && P.nickname && P.nickname_status === 'approved'); };   // smí jezdit online
  O.accessToken = function (minLeft) { return token(minLeft); };
  O.uid = function () {
    try { var b = S.access.split('.')[1].replace(/-/g, '+').replace(/_/g, '/'); return JSON.parse(decodeURIComponent(escape(atob(b)))).sub || null; } catch (e) { return null; }
  };
  O.names = function (ids) { return rpc('get_public_names', { p_ids: ids }).then(function (r) { return r.ok && Array.isArray(r.data) ? r.data : []; }); };
  O.config = function () { return { url: CFG.url, key: CFG.key }; };
  var ice = null;   // STUN/TURN z Edge Function turn-credentials (krátkodobé údaje)
  O.iceServers = function () {
    if (ice && ice.until > Date.now()) return Promise.resolve(ice.list);
    return token().then(function (t) { if (!t) throw new Error('auth'); return http('/functions/v1/turn-credentials', {}, { token: t }); })
      .then(function (r) {
        var l = r.ok && r.data && Array.isArray(r.data.iceServers) ? r.data.iceServers : null;
        if (!l || !l.length) throw new Error('ice');
        ice = { list: l, until: Date.now() + Math.max(60, (+r.data.ttl || 3600) - 300) * 1000 };
        return l;
      });
  };

  O.sendCode = function (email) {
    email = String(email || '').trim();
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return Promise.resolve({ ok: false, err: 'bad_email' });
    return http('/auth/v1/otp', { email: email, create_user: true }).then(function (r) { return r.ok ? { ok: true } : { ok: false, err: errCode(r) }; });
  };
  O.verify = function (email, code) {
    email = String(email || '').trim(); code = String(code || '').replace(/\s+/g, '');
    return http('/auth/v1/verify', { type: 'email', email: email, token: code }).then(function (r) {
      if (r.ok && r.data && r.data.access_token) { setSess(r.data, email); return O.loadProfile().then(function () { changed(); return { ok: true }; }); }
      return { ok: false, err: r.status === 0 ? 'network' : r.status === 429 ? 'rate' : 'otp' };
    });
  };
  O.loadProfile = function () {
    return token().then(function (t) {
      if (!t) return null;
      return http('/rest/v1/profiles?select=nickname,nickname_status,badge', undefined, { method: 'GET', token: t }).then(function (r) {
        if (r.ok && Array.isArray(r.data)) { P = r.data[0] || { nickname: null, nickname_status: null, badge: null }; changed(); }
        return P;
      });
    });
  };
  O.setNickname = function (n) {
    n = String(n || '').trim();
    return rpc('set_nickname', { p_nickname: n }).then(function (r) {
      if (r.ok) { P = P || {}; P.nickname = n; P.nickname_status = 'pending'; changed(); return { ok: true }; }
      return { ok: false, err: errCode(r) };
    });
  };
  O.signOut = function () {
    var t = S && S.access;
    S = null; P = null; save();
    if (t) http('/auth/v1/logout', {}, { token: t });
    changed();
  };
})();
