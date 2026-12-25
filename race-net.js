/* Motol Simulator – online závod peer-to-peer (WebRTC), bez knihoven.
   Supabase Realtime (WebSocket, Phoenix protokol, soukromé kanály zavod:<režim>:1…20) slouží jen
   k hledání místnosti (presence) a k signalizaci (broadcast 'sig'). Poloha jezdců a události jdou
   přímo mezi hráči datovými kanály WebRTC (mesh, max. 15 hráčů v místnosti, sprint 2). Nic se neukládá.

   Hra volá:
     RaceNet.join(mode), RaceNet.leave()
     RaceNet.send({ s, w, v, e, f, l, fl })      – stav mého jezdce (cca 10× za s, binárně, bez záruky)
     RaceNet.sample(key, now)                     – interpolovaný stav cizího jezdce (o DELAY ms zpět)
     RaceNet.event(k, data)                       – spolehlivá zpráva všem
     RaceNet.startRace(delayMs, info), RaceNet.snap(obj), RaceNet.finish()   – jen hostitel (finish kdokoli)
     RaceNet.hostNow(), RaceNet.toLocal(hostMs), RaceNet.isHost(), RaceNet.members(), RaceNet.name(key),
     RaceNet.linkState(key), RaceNet.relayed(key), RaceNet.setNoBots(bool) / noBots(key) – volba hostitele „bez NPC“ v presence (nb)
   Divák (jen čte, žádné WebRTC, žádné místo v závodě):
     RaceNet.browse()            – kanál zavod:lobby: seznam otevřených místností R.rooms [{ m, r, n, st, sc, u? }] (hlásí je hostitelé), callback onRooms
                                   (u = účty jezdců, jen když hostitel má R.lobbyIds – Motol Training; R.noLobby = místnost se nehlásí vůbec)
     RaceNet.watch(mode, room)   – vstup do místnosti s presence { sp: 1 }; hostitel posílá 2× za s broadcast 'sp' → callback onSpec(obj)
     RaceNet.specSend(obj)       – jen hostitel, jen když se někdo dívá (jedna zpráva pro všechny diváky); RaceNet.specCount() = počet diváků
   Čte RaceNet.status (off/connecting/lobby/race/full/denied/error), .host, .epoch, .me, .room, .peers,
   .lastSnap, .race, .stats { tx, rx, bad, drop, old }.
   Callbacky: onHost(isMe, epoch), onStart({ atLocal, race, info, host }), onSnap(obj, fromKey),
   onEvent(fromKey, k, data, fromHost), onLink(key, state), onStatus(status). */
(function () {
  'use strict';
  var G = typeof window !== 'undefined' ? window : globalThis;
  var MAX = 30, DEF_MAX = 15, ROOMS = 20, HB = 25000, TOKEN_EVERY = 60000, TICK = 200,
    DELAY = 150, DELAY_MAX = 600, EXTRA = 500, BUF = 20, ICE_TO = 6000, DOWN_TO = 4000, HOST_TO = 2000,
    PING_EVERY = 2000, ICE_BATCH = 250, ICE_PER = 30, KA_EVERY = 300, SIG_WAIT = 3000, MSG_MAX = 16000, LAP = 153.846, PKT = 32;
  var EV_NAME = /^[A-Za-z0-9_-]{1,32}$/;
  var UID_RE = /^[0-9a-f-]{36}$/;   // id účtu (jako v askNames)

  var R = {
    status: 'off', mode: '', room: 0, me: null, host: null, epoch: 0, peers: {}, lastSnap: null, race: null,
    stats: { tx: 0, rx: 0, bad: 0, drop: 0, old: 0 }, LAP: LAP, DELAY: DELAY, MAX: MAX,
    onHost: null, onStart: null, onSnap: null, onEvent: null, onLink: null, onStatus: null, onRooms: null, onSpec: null,
    rooms: [], lastSpec: null, SPEC_MAX: 20
  };
  G.RaceNet = R;

  var roomMax = DEF_MAX;
  var ws = null, want = false, ref = 0, joinRef = null, topic = '', uid = null, room = 1, lastTok = '';
  var tracked = false, stick = false, myT = 0, mySt = 'wait', present = {}, dead = {}, hostAnn = {}, maxEp = 0;
  var clockOff = 0, offs = [], pings = {}, lastPing = 0, seqOut = 0, pendSig = [], iceP = null;
  var hbT = null, tokT = null, tickT = null, retryT = null, retries = 0, hbRef = null, gen = 0, names = {}, asked = {};
  var myLk = null, myNb = 0;   // myNb 1 = hostitel vypnul NPC jezdce (jen informace pro čekárnu, platí volba ve startu)
  var kind = 'play', specs = {}, rooms = {}, SPEC_MAX = 20, LOBBY = 'realtime:zavod:lobby';   // kind: play = hráč, spec = divák, browse = seznam místností
  var lobT = '', lobRef = null, lobOk = false, lobSig = '';   // hostitel hlásí svou místnost v kanálu zavod:lobby (presence)
  var KA = new Uint8Array([2]).buffer;   // keepalive na kanálu 'u' (1 bajt)

  function O() { return G.Online; }
  /* chyba od serveru kvůli limitu (MessagePerSecondRateLimitReached, ClientPresenceRateLimitReached …) */
  var slow = false, SLOW_WAIT = 30000;
  function rateLim(p) { try { return /rate.?limit/i.test(JSON.stringify(p)); } catch (e) { return false; } }
  function now() { return R._now ? R._now() : Date.now(); }
  function noop() {}
  function bad() { R.stats.bad++; }
  function fin(x) { return typeof x === 'number' && isFinite(x); }
  function cb(name) { var f = R[name]; if (typeof f !== 'function') return; try { f.apply(null, Array.prototype.slice.call(arguments, 1)); } catch (e) {} }
  function setStatus(s) { if (R.status === s) return; R.status = s; cb('onStatus', s); }
  function rid(n) { var s = ''; while (s.length < n) s += Math.random().toString(36).slice(2); return s.slice(0, n); }
  function uuid() {
    try { if (G.crypto && G.crypto.randomUUID) return G.crypto.randomUUID(); } catch (e) {}
    var h = ''; for (var i = 0; i < 32; i++) h += Math.floor(Math.random() * 16).toString(16);
    return h.slice(0, 8) + '-' + h.slice(8, 12) + '-4' + h.slice(13, 16) + '-a' + h.slice(17, 20) + '-' + h.slice(20);
  }
  function unref(t) { if (t && typeof t.unref === 'function') t.unref(); return t; }
  function isAB(d) { return Object.prototype.toString.call(d) === '[object ArrayBuffer]'; }
  function toAB(d) {
    if (isAB(d)) return d;
    if (d && ArrayBuffer.isView(d)) return d.buffer.slice(d.byteOffset, d.byteOffset + d.byteLength);
    return null;
  }

  /* ---------- Realtime (WebSocket) ---------- */
  function sendRaw(m) { if (ws && ws.readyState === 1) { try { ws.send(JSON.stringify(m)); return true; } catch (e) {} } return false; }
  function msg(ev, payload) { ref++; return sendRaw({ topic: topic, event: ev, payload: payload, ref: String(ref), join_ref: joinRef }); }
  function clearWs() { clearInterval(hbT); clearInterval(tokT); clearTimeout(retryT); hbT = tokT = retryT = null; lobT = ''; lobOk = false; lobSig = ''; }

  R.join = function (mode, max) {
    mode = String(mode == null ? '' : mode);
    if (!/^[a-z0-9_]{1,24}$/.test(mode)) return false;
    if (want && kind === 'play' && R.mode === mode) return true;
    if (want) R.leave();
    roomMax = Math.max(2, Math.min(MAX, max | 0 || DEF_MAX));   // sprint 1v1: místnost jen pro dva
    kind = 'play'; want = true; R.mode = mode; room = 1; retries = 0; slow = false;
    clearInterval(tickT); tickT = unref(setInterval(R._tick, TICK));
    connect();
    return true;
  };
  R.leave = function () {
    want = false; gen++; clearWs(); clearInterval(tickT); tickT = null;
    for (var k in R.peers) closePc(R.peers[k]);
    if (ws) { var w = ws; if (topic) msg('phx_leave', {}); ws = null; try { w.close(); } catch (e) {} }
    topic = ''; resetRoom(); setStatus('off');
  };
  /* divák: seznam otevřených místností (kanál zavod:lobby, sám se do něj nehlásí) */
  R.browse = function () {
    if (want && kind === 'browse') return true;
    if (want) R.leave();
    kind = 'browse'; want = true; R.mode = 'lobby'; room = 0; retries = 0; slow = false;
    connect();
    return true;
  };
  /* divák: do místnosti jen se značkou sp (bez času t, nikdy hostitel, žádná spojení s hráči) */
  R.watch = function (mode, rm) {
    mode = String(mode == null ? '' : mode); rm = rm | 0;
    if (!/^[a-z0-9_]{1,24}$/.test(mode) || rm < 1 || rm > ROOMS) return false;
    if (want) R.leave();
    kind = 'spec'; want = true; R.mode = mode; room = rm; retries = 0; stick = true; slow = false;
    connect();
    return true;
  };
  R.watching = function () { return kind === 'spec' && want; };
  R.specKeys = function () { return Object.keys(specs); };   // klíče diváků (jména přes R.name, načítají se i pro ně)
  R.specCount = function () { var n = 0; for (var k in specs) n++; return n + (kind === 'spec' && tracked ? 1 : 0); };
  function resetRoom() {
    specs = {}; rooms = {}; R.rooms = []; R.lastSpec = null;
    R.peers = {}; present = {}; dead = {}; hostAnn = {}; tracked = stick = false; R.room = 0; R.host = null; R.epoch = 0; maxEp = 0;
    myT = 0; mySt = 'wait'; R.race = null; R.lastSnap = null; offs = []; clockOff = 0; pings = {}; lastPing = 0; pendSig = []; iceP = null;
  }

  function connect() {
    var on = O();
    if (!on || !on.loggedIn || !on.loggedIn() || !on.accessToken) { setStatus('denied'); want = false; return; }
    if (R.status !== 'race') setStatus('connecting');
    if (ws) { var old = ws; ws = null; topic = ''; clearWs(); try { old.close(); } catch (e) {} }   // nikdy dvě spojení najednou
    var g = ++gen;
    on.accessToken(300).then(function (t) {
      if (!want || g !== gen) return;
      lastTok = t; uid = on.uid && on.uid();
      if (!t || !uid) { setStatus('denied'); want = false; return; }
      if (!R.me || R.me.split(':')[0] !== uid) R.me = uid + ':' + rid(6);   // klíč = účet:zařízení
      if (kind === 'spec') stick = true;
      var c = on.config();
      var url = c.url.replace(/^http/, 'ws') + '/realtime/v1/websocket?apikey=' + encodeURIComponent(c.key) + '&vsn=1.0.0';
      var W = R._WS || G.WebSocket;
      try { ws = new W(url); } catch (e) { fail(); return; }
      var sock = ws;
      ws.onopen = function () {
        if (sock !== ws) return; join(t); hbRef = null;
        hbT = unref(setInterval(function () {   // odpověď na minulý heartbeat nepřišla: spojení je mrtvé
          if (hbRef) { try { ws.close(); } catch (e) {} return; }
          ref++; hbRef = String(ref); sendRaw({ topic: 'phoenix', event: 'heartbeat', payload: {}, ref: hbRef });
        }, HB));
        tokT = unref(setInterval(refreshToken, TOKEN_EVERY));
      };
      ws.onmessage = function (e) { if (sock !== ws) return; var m; try { m = JSON.parse(e.data); } catch (_) { return; } if (m && typeof m === 'object') onMsg(m); };
      ws.onclose = function () { if (sock !== ws) return; ws = null; topic = ''; clearWs(); if (want) fail(); };
      ws.onerror = noop;
    }, function () { if (g === gen) fail(); });
  }
  /* výpadek signalizace: datové kanály běží dál, znovu se připojí do téže místnosti */
  function fail() {
    ws = null; topic = ''; clearWs(); tracked = false;
    if (!want) return;
    if (R.status !== 'race') setStatus('error');
    retries++; var wait = Math.min(20000, 2000 * retries); if (slow) { slow = false; wait = Math.max(wait, SLOW_WAIT); }
    retryT = setTimeout(function () { if (want) connect(); }, wait);
  }
  function refreshToken() {
    var on = O(); if (!on || !on.accessToken) return;
    on.accessToken(300).then(function (t) { if (t && topic && t !== lastTok) { lastTok = t; msg('access_token', { access_token: t }); if (lobT) { ref++; sendRaw({ topic: lobT, event: 'access_token', payload: { access_token: t }, ref: String(ref), join_ref: lobRef }); } } }, noop);
  }
  function join(t) {
    topic = kind === 'browse' ? LOBBY : 'realtime:zavod:' + R.mode + ':' + room; ref++; joinRef = String(ref); tracked = false;
    sendRaw({ topic: topic, event: 'phx_join', ref: joinRef, join_ref: joinRef,
      payload: { config: { broadcast: { self: false, ack: false }, presence: { key: R.me, enabled: true }, postgres_changes: [], private: true }, access_token: t } });
  }
  function nextRoom() {
    msg('phx_leave', {}); topic = ''; present = {};
    if (room >= ROOMS) { setStatus('full'); want = false; clearInterval(tickT); tickT = null; var w = ws; ws = null; try { w.close(); } catch (e) {} return; }
    room++; var g = gen;
    O().accessToken(300).then(function (t) { if (want && ws && g === gen) join(t); }, function () { if (g === gen && ws) try { ws.close(); } catch (e) {} });
  }
  function track() {
    if (!topic || kind === 'browse') return;
    msg('presence', { type: 'presence', event: 'track', payload: kind === 'spec' ? { sp: 1 } : { t: myT, st: mySt, lk: myLk, nb: myNb, ib: 1 } });   // ib 1 = umím ICE kandidáty po dávkách ('ices')
    lobbySync();
  }
  /* hostitel hlásí svou místnost v kanálu zavod:lobby (režim, číslo, kolik hráčů, stav, kolik diváků); ostatní z něj odejdou */
  function lobbySync() {
    if (kind !== 'play' || !ws || !topic || !tracked) return;
    if (R.noLobby) return;   // Motol Training (trenink/): místnosti se nehlásí v diváckém seznamu
    if (R.host !== R.me) { if (lobT) { ref++; sendRaw({ topic: lobT, event: 'phx_leave', payload: {}, ref: String(ref), join_ref: lobRef }); lobT = ''; lobOk = false; lobSig = ''; } return; }
    if (!lobT) {
      lobT = LOBBY; ref++; lobRef = String(ref); lobOk = false; lobSig = '';
      sendRaw({ topic: lobT, event: 'phx_join', ref: lobRef, join_ref: lobRef,
        payload: { config: { broadcast: { self: false, ack: false }, presence: { key: R.me, enabled: true }, postgres_changes: [], private: true }, access_token: lastTok } });
      return;
    }
    if (!lobOk) return;
    var mt = { m: R.mode, r: room, n: sortedOf(present, true).length, st: mySt, sc: R.specCount() };
    if (R.lobbyIds) {   // Motol Training: v seznamu i účty jezdců (náhodná id bez e-mailu), ať jde vybrat, koho sledovat
      var seen = {}; mt.u = [];
      sortedOf(present, true).forEach(function (x) { var a = String(x.k).split(':')[0]; if (UID_RE.test(a) && !seen[a] && mt.u.length < MAX) { seen[a] = 1; mt.u.push(a); } });
    }
    var sg = JSON.stringify(mt);
    if (sg === lobSig) return;
    lobSig = sg; ref++;
    sendRaw({ topic: lobT, event: 'presence', payload: { type: 'presence', event: 'track', payload: mt }, ref: String(ref), join_ref: lobRef });
  }
  function lobMeta(entry) {
    var ms = entry && entry.metas, m = Array.isArray(ms) && ms[0];
    if (!m || typeof m !== 'object' || typeof m.m !== 'string' || !/^[a-z0-9_]{1,24}$/.test(m.m) || m.m === 'lobby') return null;
    var r = m.r, n = m.n, sc = m.sc;
    if (typeof r !== 'number' || Math.floor(r) !== r || r < 1 || r > ROOMS || typeof n !== 'number' || Math.floor(n) !== n || n < 1 || n > MAX) return null;
    var x = { m: m.m, r: r, n: n, st: m.st === 'race' ? 'race' : 'wait', sc: typeof sc === 'number' && sc >= 0 && sc < 1000 ? Math.floor(sc) : 0 };
    if (Array.isArray(m.u)) x.u = m.u.filter(function (a) { return typeof a === 'string' && UID_RE.test(a); }).slice(0, MAX);   // Motol Training: účty jezdců
    return x;
  }
  function roomsChanged() {
    var by = {}, k;
    for (k in rooms) { var x = rooms[k], id = x.m + ':' + x.r; if (!by[id] || by[id].n < x.n) by[id] = x; }   // dva hostitelé jedné místnosti (chvilkový rozkol): ten s víc hráči
    R.rooms = Object.keys(by).map(function (id) { return by[id]; }).sort(function (a, b) { return a.m !== b.m ? (a.m < b.m ? -1 : 1) : a.r - b.r; });
    cb('onRooms', R.rooms);
  }
  function onSpecMsg(m) {
    if (!m || typeof m !== 'object' || !m.d || typeof m.d !== 'object') { R.stats.drop++; return; }
    if (m.f !== R.host) {   // hráči převzali hostitele po 2 s ticha, i když starý je pořád v presence: věř vyšší epoše od člena místnosti
      if (typeof m.f !== 'string' || !present[m.f] || typeof m.e !== 'number' || !(m.e > R.epoch)) { R.stats.drop++; return; }
      R.host = m.f;
    }
    if (typeof m.e === 'number' && m.e < R.epoch) { R.stats.drop++; return; }
    if (typeof m.e === 'number' && m.e > R.epoch) R.epoch = m.e;
    R.stats.rx++; R.lastSpec = m.d; R.specAt = now();
    cb('onSpec', m.d);
  }
  R.specSend = function (obj) {
    if (kind !== 'play' || !R.isHost() || !ws || !topic || !tracked || !obj || typeof obj !== 'object') return 0;
    var n = 0; for (var k in specs) n++;
    if (!n) return 0;   // nikdo se nedívá: nic se neposílá
    var s; try { s = JSON.stringify(obj); } catch (e) { return 0; }
    if (s.length > MSG_MAX) return 0;
    msg('broadcast', { type: 'broadcast', event: 'sp', payload: { f: R.me, e: R.epoch, d: obj } }); R.stats.tx++;
    return 1;
  };

  /* presence meta { t: čas připojení, st: 'wait'|'race' } */
  function meta(entry) {
    var ms = entry && entry.metas;
    if (!Array.isArray(ms) || !ms.length) return null;
    var best = null;
    for (var j = 0; j < ms.length; j++) if (ms[j] && ms[j].sp === 1) return { spec: true };   // divák: není hráč, nepočítá se do místnosti
    for (var i = 0; i < ms.length; i++) {
      var m = ms[i] || {}, t = fin(m.t) ? m.t : Infinity;
      if (!best || t < best.t) best = { t: t, st: m.st === 'race' ? 'race' : 'wait', lk: okLook(m.lk), nb: m.nb === 1 ? 1 : 0, nbOk: m.nb === 0 || m.nb === 1, ib: m.ib === 1 };
    }
    return best;
  }
  /* vzhled jezdce (helma, kola, pleť…): jen malý plochý objekt, obsah kontroluje hra */
  function okLook(o) {
    if (!o || typeof o !== 'object' || Array.isArray(o)) return null;
    try { return JSON.stringify(o).length <= 300 ? o : null; } catch (e) { return null; }
  }
  R.setLook = function (o) { myLk = okLook(o); if (tracked) track(); };
  R.setNoBots = function (v) { var n = v ? 1 : 0; if (n === myNb) return; myNb = n; if (tracked) track(); };
  R.noBots = function (k) { if (k === R.me) return !!myNb; var p = present[k]; return !!(p && p.nb); };
  R.noBotsOk = function (k) { if (k === R.me) return true; var p = present[k]; return !!(p && p.nbOk); };   // starší verze hry nb neposílá
  R.look = function (k) { if (k === R.me) return myLk; var p = present[k]; return p && p.lk || null; };
  function order(a, b) { return a.t !== b.t ? (a.t < b.t ? -1 : 1) : (a.k < b.k ? -1 : a.k > b.k ? 1 : 0); }
  function sortedOf(map, withMe) {
    var a = [];
    for (var k in map) a.push({ k: k, t: map[k].t });
    if (withMe) a.push({ k: R.me, t: myT });
    return a.sort(order);
  }

  function onMsg(m) {
    if (m.topic === 'phoenix' && m.ref === hbRef) { hbRef = null; return; }
    if (lobT && m.topic === lobT && topic !== lobT) {   // hostitel v kanálu zavod:lobby: jen odpověď na připojení, nic jiného ho nezajímá
      if (m.event === 'phx_reply' && m.ref === lobRef) { if (m.payload && m.payload.status === 'ok') { lobOk = true; lobbySync(); } else { lobT = ''; lobOk = false; lobSig = ''; } }   // odmítnuto: zkusí znovu při další změně místnosti
      else if (m.event === 'phx_error' || m.event === 'phx_close') { lobT = ''; lobOk = false; lobSig = ''; }
      return;
    }
    if (!topic || m.topic !== topic) return;
    var p = m.payload || {}, k;
    if (m.event === 'phx_reply' && m.ref === joinRef) {
      if (p.status !== 'ok') { setStatus('denied'); want = false; var w = ws; ws = null; topic = ''; clearWs(); try { w.close(); } catch (e) {} return; }
      var jr = joinRef;   // stav místnosti nepřišel: počítej s prázdnou
      setTimeout(function () { if (want && ws && jr === joinRef && !tracked) onMsg({ topic: topic, event: 'presence_state', payload: {} }); }, 2000);
      return;
    }
    if (m.event === 'system' && p.status === 'error') { if (rateLim(p)) slow = true; try { ws.close(); } catch (e) {} return; }   // po limitu Realtime (zprávy / presence za s) znovu až za SLOW_WAIT
    if (m.event === 'phx_error' || m.event === 'phx_close') { if (want && ws) { try { ws.close(); } catch (e) {} } return; }
    if (m.event === 'presence_state' && kind === 'browse') {
      rooms = {};
      for (k in p) { var lr = lobMeta(p[k]); if (lr) rooms[k] = lr; }
      if (!tracked) { tracked = true; stick = true; retries = 0; setStatus('browse'); }
      roomsChanged(); return;
    }
    if (m.event === 'presence_diff' && kind === 'browse') {
      var bj = p.joins || {}, bl = p.leaves || {};
      for (k in bl) if (!Object.prototype.hasOwnProperty.call(bj, k)) delete rooms[k];
      for (k in bj) { var lj = lobMeta(bj[k]); if (lj) rooms[k] = lj; else delete rooms[k]; }
      if (tracked) roomsChanged();
      return;
    }
    if (m.event === 'presence_state') {
      var st = {}, sc = {};
      for (k in p) if (k !== R.me) { var mt = meta(p[k]); if (mt) { if (mt.spec) sc[k] = 1; else st[k] = mt; } }
      if (kind === 'spec' && !tracked) {
        var nsc = 0; for (k in sc) nsc++;
        if (nsc >= SPEC_MAX) { setStatus('specfull'); want = false; var w2 = ws; ws = null; topic = ''; clearWs(); try { w2.close(); } catch (e) {} return; }
      }
      specs = sc;
      if (!tracked && !stick) {   // výběr místnosti
        var list = sortedOf(st, false);
        if (list.length >= roomMax || (list.length && st[list[0].k].st === 'race')) { nextRoom(); return; }
      }
      present = st;
      if (!tracked) {
        tracked = true; stick = true; retries = 0; R.room = room;
        if (!myT) myT = now();
        track();
        if (kind === 'spec') setStatus('watch');
        else if (R.status !== 'race') setStatus('lobby');
      }
      roomChanged(); return;
    }
    if (m.event === 'presence_diff') {
      var j = p.joins || {}, l = p.leaves || {};
      for (k in l) if (k !== R.me && !Object.prototype.hasOwnProperty.call(j, k)) { delete present[k]; delete specs[k]; }
      for (k in j) if (k !== R.me) { var mj = meta(j[k]); if (!mj) continue; if (mj.spec) { specs[k] = 1; delete present[k]; } else { present[k] = mj; delete specs[k]; } }
      if (tracked) roomChanged();
      return;
    }
    if (kind !== 'play') { if (m.event === 'broadcast' && p.event === 'sp' && kind === 'spec' && tracked) onSpecMsg(p.payload); return; }   // divák: signalizace a záloha hráčů ho nezajímají
    if (m.event === 'broadcast' && p.event === 'sig') { if (tracked) onSig(p.payload, false); }
    if (m.event === 'broadcast' && p.event === 'rl') { if (tracked) onRelay(p.payload); }
  }
  function roomChanged() { if (kind === 'play') { syncPeers(); flushSig(); } recompute(); askNames(); lobbySync(); }

  /* ---------- hostitel ---------- */
  R.members = function () { return stick ? sortedOf(present, kind === 'play').map(function (x) { return x.k; }) : []; };
  R.isHost = function () { return R.host !== null && R.host === R.me; };
  function recompute() {
    if (!stick) return;
    var c = sortedOf(present, kind === 'play').filter(function (x) { return x.k === R.me || !dead[x.k]; });
    var h = c.length ? c[0].k : null;
    if (h !== R.host) changeHost(h);
  }
  function changeHost(h) {
    R.host = h; offs = []; pings = {}; lastPing = 0;
    if (h === R.me) {
      R.epoch = Math.max(R.epoch, maxEp) + 1; maxEp = R.epoch; clockOff = 0;
      eachOpen(function (P) { sendR(P, { k: 'host', e: R.epoch }); });
    } else if (h && hostAnn[h] > R.epoch) R.epoch = hostAnn[h];
    cb('onHost', h === R.me, R.epoch);
    var H = h && h !== R.me && R.peers[h];
    if (H && H.state === 'open') ping(H);
    lobbySync();
  }
  /* zpráva hostitelského typu: jen od aktuálního hostitele a s epochou, která není starší */
  function hostOk(from, e) {
    if (typeof e !== 'number' || !isFinite(e) || Math.floor(e) !== e || e < 0 || e > 1e9) { bad(); return false; }
    if (from !== R.host || R.host === R.me) { R.stats.drop++; return false; }
    if (e < R.epoch) { R.stats.drop++; return false; }
    if (e > R.epoch) { R.epoch = e; if (e > maxEp) maxEp = e; cb('onHost', false, e); }
    return true;
  }

  /* ---------- hodiny (NTP styl, median z posledních 5) ---------- */
  R.hostNow = function () { return now() + (R.host === R.me ? 0 : clockOff); };
  R.toLocal = function (h) { return h - (R.host === R.me ? 0 : clockOff); };
  function ping(P) {
    var t = now(); lastPing = t;
    if (Object.keys(pings).length > 10) pings = {};   // nezodpovězené pingy nehromadit
    pings[t] = 1; sendR(P, { k: 'ping', a: t });
  }
  function onPong(P, m) {
    if (P.key !== R.host || R.host === R.me) { R.stats.drop++; return; }
    if (!fin(m.a) || !fin(m.b) || !pings[m.a]) { bad(); return; }
    delete pings[m.a];
    var t3 = now(), rtt = t3 - m.a;
    if (rtt < 0 || rtt > 10000) return;
    offs.push(m.b - (m.a + t3) / 2); if (offs.length > 5) offs.shift();
    var s = offs.slice().sort(function (a, b) { return a - b; }), n = s.length;
    clockOff = n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2;
  }

  /* ---------- spojení s hráči (mesh) ---------- */
  function syncPeers() {
    var k;
    for (k in present) if (!R.peers[k]) newPeer(k);
    for (k in R.peers) if (!present[k]) dropPeer(k);
  }
  function newPeer(k) {
    var P = { key: k, offerer: R.me < k, pc: null, u: null, r: null, n: 0, tries: 0, state: 'connecting', since: now(), downAt: 0,
      lastRx: 0, lastTx: 0, buf: [], seq: -1, dl: DELAY, late: 0, lastArr: 0, relay: false, iceQ: [], chain: Promise.resolve() };
    R.peers[k] = P;
    cb('onLink', k, 'connecting');
    if (P.offerer) offer(P);   // nabídku posílá vždy menší klíč
  }
  function dropPeer(k) {
    var P = R.peers[k]; if (!P) return;
    closePc(P); delete R.peers[k]; delete dead[k]; delete hostAnn[k];
  }
  function closePc(P) {
    var pc = P.pc, u = P.u, r = P.r;
    P.pc = P.u = P.r = null;
    try { if (u) u.close(); } catch (e) {}
    try { if (r) r.close(); } catch (e) {}
    try { if (pc) pc.close(); } catch (e) {}
  }
  /* jen TURN (přenosový server): přímé spojení by ostatním hráčům ukázalo IP adresu, přes TURN vidí jen IP serveru.
     Bez TURN serverů se přímo nespojuje vůbec (plocha / závod jedou přes server hry). */
  function turnOnly(a) { return Array.isArray(a) ? a.filter(function (s) { return s && [].concat(s.urls || []).some(function (u) { return /^turns?:/i.test(String(u)); }); }) : []; }
  function relayCand(c) { return / typ relay( |$)/.test(String(c || '')); }
  /* kandidáti rovnou v nabídce / odpovědi (SDP): navázání spojení = 2 zprávy Realtime místo 4. Na sběr se čeká nejvýš GATHER_MS,
     pozdější kandidáti jdou dodatečně dávkou 'ices'. Z SDP se pro jistotu vyhodí všechno kromě relay (vlastní IP nikdy ven). */
  var GATHER_MS = 1500;
  /* relay kandidát nese v raddr veřejnou IP hráče, jak ji viděl TURN server (Chrome ji maskuje, jiné prohlížeče nemusí): vždy přepsat */
  function scrub(c) { return String(c || '').replace(/ raddr \S+ rport \d+/, ' raddr 0.0.0.0 rport 0'); }
  function sdpOut(sdp) { return String(sdp || '').split(/\r?\n/).filter(function (l) { return l.indexOf('a=candidate:') !== 0 || relayCand(l); }).map(function (l) { return l.indexOf('a=candidate:') === 0 ? scrub(l) : l; }).join('\r\n'); }
  function gatherSetup(pc) { var done; var p = new Promise(function (r) { done = r; }); pc.__sent = false; pc.__done = done; pc.__gather = function () { return Promise.race([p, new Promise(function (r) { setTimeout(r, GATHER_MS); })]); }; }
  /* bez TURN: s tímhle hráčem rovnou přes server hry (broadcast 'rl'), jinak zkusit znovu později */
  function noTurn(P) { if (ws && topic && tracked) viaServer(P); else failure(P); }
  /* Online.iceServers drží krátkodobé údaje TURN do vypršení (trénink může běžet přes hodinu), proto se necachuje */
  function getIce() {
    return new Promise(function (res) {
      var on = O();
      try {
        var p = on && on.iceServers ? on.iceServers() : null;
        if (p && typeof p.then === 'function') p.then(function (a) { res(turnOnly(a)); }, function () { res([]); }); else res(turnOnly(p));
      } catch (e) { res([]); }
    });
  }
  function alive(P, n) { return R.peers[P.key] === P && P.n === n; }
  function makePc(P, srv) {
    var RTC = R._RTC || G.RTCPeerConnection;
    if (!RTC) throw new Error('WebRTC není');
    var pc = new RTC({ iceServers: srv, iceTransportPolicy: 'relay' }), n = P.n;
    P.pc = pc; P.relay = false; P.iceQ = []; P.dg = { lc: 0, rc: 0, lt: {}, rt: {} };
    P.u = chan(P, pc, pc.createDataChannel('u', { negotiated: true, id: 0, ordered: false, maxRetransmits: 0 }), 'u');
    P.r = chan(P, pc, pc.createDataChannel('r', { negotiated: true, id: 1, ordered: true }), 'r');
    /* kandidáti ICE: broadcast 'sig' dostane celá místnost a každý příjemce se počítá do kvóty Realtime,
       proto je posíláme po dávkách (ICE_BATCH ms, konec sběru = hned) těm, kdo to umí (presence ib); starší verze hry po jednom */
    var iceOut = [], iceT = null;
    gatherSetup(pc);
    function iceFlush() {
      clearTimeout(iceT); iceT = null;
      if (pc !== P.pc || !iceOut.length) { iceOut = []; return; }
      var q = iceOut; iceOut = [];
      for (var i = 0; i < q.length; i += ICE_PER) sig(P.key, 'ices', q.slice(i, i + ICE_PER), n);
    }
    pc.onicecandidate = function (e) {
      if (pc !== P.pc || !e) return;
      if (!e.candidate) { pc.__done(); if (pc.__sent) iceFlush(); return; }   // sběr skončil
      if (!relayCand(e.candidate.candidate)) return;   // pojistka: nikdy neposílat vlastní IP (host / srflx)
      var c = e.candidate, d = { candidate: scrub(c.candidate), sdpMid: c.sdpMid == null ? null : String(c.sdpMid), sdpMLineIndex: c.sdpMLineIndex == null ? null : c.sdpMLineIndex };
      P.dg.lc++; P.dg.lt[ctype(c.candidate)] = 1;
      if (!pc.__sent) return;   // ještě se neposlalo SDP: kandidát v něm bude
      var pm = present[P.key];
      if (!(pm && pm.ib)) { sig(P.key, 'ice', d, n); return; }
      iceOut.push(d);
      if (!iceT) iceT = setTimeout(iceFlush, ICE_BATCH);
    };
    pc.onconnectionstatechange = function () {
      if (pc !== P.pc) return;
      var s = pc.connectionState;
      if (s === 'failed') failure(P);
      else if (s === 'disconnected') { if (!P.downAt) P.downAt = now(); }
      else if (s === 'connected') P.downAt = 0;
    };
    return pc;
  }
  function chan(P, pc, ch, name) {
    ch.binaryType = 'arraybuffer';
    ch.onopen = function () { if (pc === P.pc) opened(P); };
    ch.onclose = function () {
      if (pc !== P.pc) return;
      if (P.state === 'open') { if (!dead[P.key]) { dead[P.key] = 1; recompute(); } failure(P); }
    };
    ch.onmessage = function (e) { if (pc === P.pc && e) onData(P, name, e.data); };
    return ch;
  }
  function offer(P) {
    var n = P.n;
    P.chain = P.chain.then(getIce).then(function (srv) {
      if (!alive(P, n)) return;
      if (!srv.length) { noTurn(P); return; }
      closePc(P);
      var pc = makePc(P, srv);
      return pc.createOffer().then(function (o) { return pc.setLocalDescription(o).then(function () { return pc.__gather(); }).then(function () { return o; }); }).then(function (o) {
        if (pc === P.pc) { pc.__sent = true; sig(P.key, 'offer', { type: 'offer', sdp: sdpOut((pc.localDescription || o).sdp) }, n); }
      });
    }).catch(function () { if (alive(P, n)) failure(P); });
  }
  function opened(P) {
    if (P.state === 'open' || !P.u || !P.r || P.u.readyState !== 'open' || P.r.readyState !== 'open') return;
    linkUp(P);
    checkRelay(P);
  }
  function linkUp(P) {
    P.state = 'open'; P.tries = 0; P.lastRx = now(); P.lastTx = 0; P.downAt = 0;
    cb('onLink', P.key, 'open');
    if (R.host === R.me) {
      sendR(P, { k: 'host', e: R.epoch });
      if (R.race) sendR(P, { k: 'start', e: R.epoch, at: R.race.at, race: R.race.id, info: R.race.info });
    }
    if (P.key === R.host) ping(P);
  }
  /* relay = spojení jde přes TURN server */
  function checkRelay(P) {
    var pc = P.pc;
    if (!pc || typeof pc.getStats !== 'function') return;
    try {
      pc.getStats().then(function (rep) {
        if (pc !== P.pc || !rep || typeof rep.forEach !== 'function') return;
        var all = {}, sel = null, pair = null;
        rep.forEach(function (s) { if (!s) return; all[s.id] = s; if (s.type === 'transport' && s.selectedCandidatePairId) sel = s.selectedCandidatePairId; });
        rep.forEach(function (s) {
          if (!pair && s && s.type === 'candidate-pair' && (sel ? s.id === sel : (s.selected || (s.nominated && s.state === 'succeeded')))) pair = s;
        });
        if (!pair) return;
        var lc = all[pair.localCandidateId], rc = all[pair.remoteCandidateId];
        P.relay = !!((lc && lc.candidateType === 'relay') || (rc && rc.candidateType === 'relay'));
      }, noop);
    } catch (e) {}
  }
  /* ICE se nespojilo do 6 s: hned záloha přes server (druhý pokus napřímo by jen prodloužil čekání).
     Spadlo už otevřené spojení: jednou zkusit znovu napřímo, pak záloha; bez serveru je hráč nedostupný */
  function failure(P) {
    if (R.peers[P.key] !== P || P.state === 'failed') return;
    var wasOpen = P.state === 'open';
    closePc(P);
    if (P.tries < 1 && (wasOpen || !(ws && topic && tracked))) {
      P.tries++; P.state = 'connecting'; P.since = now(); P.downAt = 0;
      if (wasOpen) cb('onLink', P.key, 'connecting');
      if (P.offerer) { P.n++; offer(P); }   // druhá strana čeká na novou nabídku
    } else if (ws && topic && tracked) viaServer(P);   // napřímo to nejde: zprávy půjdou přes Supabase Realtime (bez TURN)
    else {
      P.state = 'failed'; cb('onLink', P.key, 'failed');
      if (!dead[P.key]) { dead[P.key] = 1; recompute(); }
    }
  }
  /* ---------- záloha bez TURN: data přes kanál Realtime (broadcast 'rl'), pomaleji (stav nejvýš 5× za s) ---------- */
  var WS_U_GAP = 190, WS_KA = 1000, wsOut = [], wsFlushQ = false, wsLastU = 0;
  function viaServer(P) {
    if (R.peers[P.key] !== P || P.ws) return;
    closePc(P); P.ws = true; P.relay = true; P.seq = -1;
    linkUp(P);
  }
  var B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  function b64(ab) {   // bez btoa (krátké pakety, ať to běží všude)
    var u = new Uint8Array(ab), o = '', i, n;
    for (i = 0; i < u.length; i += 3) {
      n = (u[i] << 16) | ((u[i + 1] || 0) << 8) | (u[i + 2] || 0);
      o += B64[n >> 18 & 63] + B64[n >> 12 & 63] + (i + 1 < u.length ? B64[n >> 6 & 63] : '=') + (i + 2 < u.length ? B64[n & 63] : '=');
    }
    return o;
  }
  function unb64(t) {
    if (!/^[A-Za-z0-9+/]*={0,2}$/.test(t) || t.length % 4) return null;
    var pad = t.charAt(t.length - 1) === '=' ? (t.charAt(t.length - 2) === '=' ? 2 : 1) : 0, len = t.length / 4 * 3 - pad, u = new Uint8Array(len), j = 0;
    for (var i = 0; i < t.length; i += 4) {
      var n = (B64.indexOf(t[i]) << 18) | (B64.indexOf(t[i + 1]) << 12) | ((B64.indexOf(t[i + 2]) & 63) << 6) | (B64.indexOf(t[i + 3]) & 63);
      if (j < len) u[j++] = n >> 16 & 255; if (j < len) u[j++] = n >> 8 & 255; if (j < len) u[j++] = n & 255;
    }
    return u.buffer;
  }
  function wsSend(P, c, d) {
    if (!ws || !topic || !tracked) return false;
    var bin = typeof d !== 'string', t = bin ? b64(toAB(d) || new ArrayBuffer(0)) : d;
    if (t.length > MSG_MAX) return false;
    for (var i = 0; i < wsOut.length; i++) { var o = wsOut[i]; if (o.c === c && o.d === t && o.b === bin) { if (o.to.indexOf(P.key) < 0) o.to.push(P.key); return true; } }
    wsOut.push({ c: c, d: t, b: bin, to: [P.key] });
    if (!wsFlushQ) { wsFlushQ = true; Promise.resolve().then(wsFlush); }
    return true;
  }
  function wsFlush() {
    wsFlushQ = false; var q = wsOut; wsOut = [];
    q.forEach(function (o) { msg('broadcast', { type: 'broadcast', event: 'rl', payload: { f: R.me, to: o.to, c: o.c, d: o.d, b: o.b ? 1 : 0 } }); R.stats.tx++; });
  }
  function onRelay(m) {
    if (!m || typeof m !== 'object' || typeof m.f !== 'string' || m.f === R.me || !Array.isArray(m.to) || m.to.length > MAX || m.to.indexOf(R.me) < 0) return;
    if ((m.c !== 'u' && m.c !== 'r') || typeof m.d !== 'string' || m.d.length > MSG_MAX) { bad(); return; }
    var P = R.peers[m.f];
    if (!P || !present[m.f]) { bad(); return; }
    if (!P.ws) viaServer(P);   // druhá strana už jede přes server: přidej se
    var d = m.d;
    if (m.b) { d = unb64(m.d); if (!d) { bad(); return; } }
    onData(P, m.c, d);
  }
  function ctype(c) { var m = / typ (\w+)/.exec(String(c || '')); return m ? m[1] : '?'; }
  /* diagnostika spojení pro čekárnu: stav ICE a kolik kandidátů jakého typu (host/srflx/relay) jsme poslali a dostali */
  R.diag = function (k) {
    var P = R.peers[k], pc = P && P.pc, d = P && P.dg;
    if (!P) return null;
    return { st: P.state, ice: pc ? pc.iceConnectionState : '-', con: pc ? pc.connectionState : '-', sig: pc ? pc.signalingState : '-',
      lc: d ? d.lc : 0, rc: d ? d.rc : 0, lt: d ? Object.keys(d.lt).join('+') : '', rt: d ? Object.keys(d.rt).join('+') : '', n: P.n | 0 };
  };
  /* lobby: kolik ms nejvýš zbývá, než se hráč připojí (po ICE_TO jde spojení přes server); otevřené / neznámé = 0 */
  R.linkLeft = function (k) { var P = R.peers[k]; return P && P.state === 'connecting' ? Math.max(0, ICE_TO - (now() - P.since)) : 0; };
  R.ICE_TO = ICE_TO;
  R.linkState = function (k) { var P = R.peers[k]; return P ? P.state : null; };
  R.relayed = function (k) { var P = R.peers[k]; return !!(P && P.relay); };
  R.viaServer = function (k) { var P = R.peers[k]; return !!(P && P.ws); };

  /* ---------- signalizace přes Realtime broadcast 'sig' ---------- */
  function sig(to, ty, d, n) {
    if (!ws || !topic || !tracked) return false;
    return msg('broadcast', { type: 'broadcast', event: 'sig', payload: { f: R.me, to: to, ty: ty, d: d, n: n } });
  }
  function cleanCand(d) {
    if (d && typeof d === 'object' && typeof d.candidate === 'string' && d.candidate.length <= 2000 &&
      (d.sdpMid == null || (typeof d.sdpMid === 'string' && d.sdpMid.length <= 64)) &&
      (d.sdpMLineIndex == null || (typeof d.sdpMLineIndex === 'number' && Math.floor(d.sdpMLineIndex) === d.sdpMLineIndex && d.sdpMLineIndex >= 0 && d.sdpMLineIndex < 64)))
      return { candidate: d.candidate, sdpMid: d.sdpMid == null ? null : d.sdpMid, sdpMLineIndex: d.sdpMLineIndex == null ? null : d.sdpMLineIndex };
    return undefined;
  }
  function cleanSig(s) {
    if (!s || typeof s !== 'object') return null;
    if (typeof s.f !== 'string' || !s.f || s.f.length > 80 || s.f === R.me) return null;
    if (s.ty !== 'offer' && s.ty !== 'answer' && s.ty !== 'ice' && s.ty !== 'ices') return null;
    var n = s.n === undefined ? 0 : s.n;
    if (typeof n !== 'number' || Math.floor(n) !== n || n < 0 || n > 100) return null;
    var d = s.d, out;
    if (s.ty === 'ices') {   // dávka kandidátů
      if (!Array.isArray(d) || !d.length || d.length > ICE_PER) return null;
      out = [];
      for (var i = 0; i < d.length; i++) { var c = cleanCand(d[i]); if (!c) return null; out.push(c); }
    } else if (s.ty === 'ice') {
      if (d === null) out = null;
      else { out = cleanCand(d); if (!out) return null; }
    } else {
      if (!d || typeof d !== 'object' || d.type !== s.ty || typeof d.sdp !== 'string' || !d.sdp || d.sdp.length > 30000) return null;
      out = { type: d.type, sdp: d.sdp };
    }
    return { f: s.f, ty: s.ty, d: out, n: n };
  }
  function onSig(raw, again) {
    if (!raw || typeof raw !== 'object') { bad(); return; }
    if (raw.to !== R.me) return;   // není pro mě
    var s = cleanSig(raw);
    if (!s) { bad(); return; }
    var P = R.peers[s.f];
    if (!P) {   // odesílatel ještě není v presence (presence_diff může přijít až po nabídce): chvíli počkat
      if (again || pendSig.length >= 40) bad(); else pendSig.push({ s: raw, at: now() });
      return;
    }
    if ((s.ty === 'offer' && P.offerer) || (s.ty === 'answer' && !P.offerer)) { bad(); return; }
    if (P.state === 'failed') return;
    if (s.ty === 'ices') {   // dávka = několik obyčejných 'ice' za sebou
      s.d.forEach(function (c) { var one = { f: s.f, ty: 'ice', d: c, n: s.n }; P.chain = P.chain.then(function () { return handleSig(P, one); }).catch(function () { if (R.peers[P.key] === P) failure(P); }); });
      return;
    }
    P.chain = P.chain.then(function () { return handleSig(P, s); }).catch(function () { if (R.peers[P.key] === P) failure(P); });
  }
  function flushSig() {
    var keep = [];
    pendSig.forEach(function (x) { if (R.peers[x.s.f]) onSig(x.s, true); else keep.push(x); });
    pendSig = keep;
  }
  function flushIce(P) {
    var q = P.iceQ, pc = P.pc; P.iceQ = [];
    q.forEach(function (c) { if (c && pc) try { pc.addIceCandidate(c).catch(noop); } catch (e) {} });
  }
  function handleSig(P, s) {
    if (R.peers[P.key] !== P) return;
    if (s.ty === 'offer') {
      if (P.pc && (s.n < P.n || (s.n === P.n && P.pc.remoteDescription))) return;   // stará nebo opakovaná nabídka
      return getIce().then(function (srv) {
        if (R.peers[P.key] !== P) return;
        if (!srv.length) { noTurn(P); return; }
        var wasOpen = P.state === 'open';
        closePc(P); P.n = s.n;
        if (wasOpen) { P.state = 'connecting'; P.since = now(); cb('onLink', P.key, 'connecting'); }
        var pc = makePc(P, srv);
        return pc.setRemoteDescription(s.d).then(function () { flushIce(P); return pc.createAnswer(); })
          .then(function (a) { return pc.setLocalDescription(a).then(function () { return pc.__gather(); }).then(function () { return a; }); })
          .then(function (a) { if (pc === P.pc) { pc.__sent = true; sig(P.key, 'answer', { type: 'answer', sdp: sdpOut((pc.localDescription || a).sdp) }, s.n); } });
      });
    }
    if (s.ty === 'answer') {
      if (!P.pc || s.n !== P.n || P.pc.remoteDescription) return;
      var pc = P.pc;
      return pc.setRemoteDescription(s.d).then(function () { if (pc === P.pc) flushIce(P); });
    }
    if (s.n !== P.n || !s.d) return;   // ice
    if (P.dg) { P.dg.rc++; P.dg.rt[ctype(s.d.candidate)] = 1; }
    if (!P.pc || !P.pc.remoteDescription) { if (P.iceQ.length < 60) P.iceQ.push(s.d); return; }
    return P.pc.addIceCandidate(s.d).catch(noop);
  }

  /* ---------- datové kanály ---------- */
  function eachOpen(fn) { for (var k in R.peers) { var P = R.peers[k]; if (P.state === 'open') fn(P); } }
  function sendU(P, data) {
    if (P.ws) { P.lastTx = now(); return wsSend(P, 'u', data); }
    if (!P.u || P.u.readyState !== 'open') return false;
    try { P.u.send(data); P.lastTx = now(); R.stats.tx++; return true; } catch (e) { return false; }
  }
  function sendR(P, obj) {
    if (!P.ws && (!P.r || P.r.readyState !== 'open')) return false;
    var s; try { s = typeof obj === 'string' ? obj : JSON.stringify(obj); } catch (e) { return false; }
    if (!s || s.length > MSG_MAX) return false;
    if (P.ws) { P.lastTx = now(); return wsSend(P, 'r', s); }
    try { P.r.send(s); P.lastTx = now(); R.stats.tx++; return true; } catch (e) { return false; }
  }
  function onData(P, ch, d) {
    var t = now();
    if (dead[P.key]) { delete dead[P.key]; recompute(); }   // zase se ozval (třeba jen zaseknuté vlákno): může být znovu hostitel
    if (ch === 'u' && typeof d !== 'string') {
      var b = toAB(d);
      if (!b) { bad(); return; }
      if (b.byteLength === 1 && new Uint8Array(b)[0] === 2) { P.lastRx = t; return; }   // keepalive
      var s = dec(b);
      if (!s) { bad(); return; }
      P.lastRx = t;
      if (P.seq >= 0) { var dd = (s.seq - P.seq) & 0xffff; if (dd === 0 || dd >= 0x8000) { R.stats.old++; return; } }   // starší (i přes přetečení Uint16)
      P.seq = s.seq;
      var lt = R.toLocal(s.t);
      if (!(lt <= t) || lt < t - 5000) lt = t;   // nesmyslný čas (hodiny ještě nesladěné)
      var last = P.buf[P.buf.length - 1];
      if (last && lt < last.t) lt = last.t;
      /* přizpůsobivé zpoždění: když vzorky chodí pozdě nebo řídce (přes server, horší síť), interpolace čeká déle,
         místo aby pořád odhadovala dopředu a pak jezdce cukala zpátky; roste rychle, klesá pomalu */
      var gap = P.lastArr ? Math.min(t - P.lastArr, 600) : 100, need = (t - lt) + gap + 25;
      P.lastArr = t;
      P.late = Math.max(need, P.late * 0.985);
      var tgt = Math.max(DELAY, Math.min(DELAY_MAX, P.late));
      P.dl += (tgt - P.dl) * (tgt > P.dl ? 0.25 : 0.03);
      P.buf.push({ t: lt, s: s.s, w: s.w, v: s.v, e: s.e, f: s.f, l: s.l, fl: s.fl, seq: s.seq });
      if (P.buf.length > BUF) P.buf.shift();
      R.stats.rx++; return;
    }
    if (typeof d !== 'string' || d.length > MSG_MAX) { bad(); return; }
    var m; try { m = JSON.parse(d); } catch (e) { bad(); return; }
    if (!m || typeof m !== 'object' || Array.isArray(m) || typeof m.k !== 'string') { bad(); return; }
    P.lastRx = t;
    if (ch === 'u') { if (m.k === 'snap') onSnapMsg(P, m); else bad(); return; }
    if (ch !== 'r') { bad(); return; }
    switch (m.k) {
      case 'host':
        if (typeof m.e !== 'number' || Math.floor(m.e) !== m.e || m.e < 0 || m.e > 1e9) { bad(); return; }
        R.stats.rx++;
        if (!(hostAnn[P.key] >= m.e)) hostAnn[P.key] = m.e;
        if (m.e > maxEp) maxEp = m.e;
        if (R.host === R.me && m.e >= R.epoch) {   // někdo se prohlásil hostitelem, ale podle pořadí jsem to já: přebij jeho epochu
          R.epoch = maxEp + 1; maxEp = R.epoch; eachOpen(function (Q) { sendR(Q, { k: 'host', e: R.epoch }); }); cb('onHost', true, R.epoch); return;
        }
        if (P.key !== R.host || R.host === R.me) { R.stats.drop++; return; }   // ohlásil se někdo, kdo pro mě hostitel není (ještě)
        if (m.e > R.epoch) { R.epoch = m.e; cb('onHost', false, m.e); }
        return;
      case 'ping':
        if (!fin(m.a)) { bad(); return; }
        if (R.host === R.me) sendR(P, { k: 'pong', a: m.a, b: R.hostNow() });
        return;
      case 'pong': onPong(P, m); return;
      case 'start': onStartMsg(P, m); return;
      case 'ev':
        if (typeof m.n !== 'string' || !EV_NAME.test(m.n)) { bad(); return; }
        if (m.h && !hostOk(P.key, m.e)) return;
        R.stats.rx++;
        cb('onEvent', P.key, m.n, m.d === undefined ? null : m.d, !!m.h);
        return;
      default: bad();
    }
  }
  function onStartMsg(P, m) {
    if (!fin(m.at) || typeof m.race !== 'string' || !m.race || m.race.length > 64) { bad(); return; }
    if (!hostOk(P.key, m.e)) return;
    if (R.race && R.race.id === m.race) return;
    R.stats.rx++;
    var info = m.info === undefined ? null : m.info;
    R.race = { id: m.race, at: m.at, info: info, host: P.key };
    mySt = 'race'; if (tracked) track(); setStatus('race');
    cb('onStart', { atLocal: R.toLocal(m.at), race: m.race, info: info, host: P.key });
  }
  function onSnapMsg(P, m) {
    if (!m.d || typeof m.d !== 'object') { bad(); return; }
    if (!hostOk(P.key, m.e)) return;
    R.stats.rx++;
    R.lastSnap = m.d;
    cb('onSnap', m.d, P.key);
  }

  /* ---------- binární stav jezdce (32 B, little endian) ----------
     0 u8 typ 1 | 1 u8 verze 1 | 2 u16 sekvence | 4 f64 čas odesílatele v hodinách hostitele (ms)
     12 f32 s | 16 f32 w | 20 f32 v | 24 u16 e·65535 | 26 u16 f·65535 | 28 u16 kolo | 30 u16 příznaky */
  function enc(st, seq, t) {
    if (!st || typeof st !== 'object') return null;
    var s = +st.s, w = +st.w || 0, v = +st.v || 0, e = +st.e, f = +st.f || 0, l = +st.l || 0, fl = +st.fl || 0;
    if (!isFinite(s) || !isFinite(w) || !isFinite(v) || !isFinite(t) || Math.abs(s) > 1e6 || Math.abs(w) > 50 || Math.abs(v) > 100) return null;
    if (!isFinite(e)) e = 1;
    if (!isFinite(f)) f = 0;
    var b = new ArrayBuffer(PKT), dv = new DataView(b);
    dv.setUint8(0, 1); dv.setUint8(1, 1); dv.setUint16(2, seq & 0xffff, true); dv.setFloat64(4, t, true);
    dv.setFloat32(12, s, true); dv.setFloat32(16, w, true); dv.setFloat32(20, v, true);
    dv.setUint16(24, Math.round(Math.max(0, Math.min(1, e)) * 65535), true);
    dv.setUint16(26, Math.round(Math.max(0, Math.min(1, f)) * 65535), true);
    dv.setUint16(28, Math.max(0, Math.min(65535, Math.floor(l) || 0)), true);
    dv.setUint16(30, (fl | 0) & 0xffff, true);
    return b;
  }
  function dec(b) {
    b = toAB(b);
    if (!b || b.byteLength !== PKT) return null;
    var dv = new DataView(b);
    if (dv.getUint8(0) !== 1 || dv.getUint8(1) !== 1) return null;
    var o = { seq: dv.getUint16(2, true), t: dv.getFloat64(4, true), s: dv.getFloat32(12, true), w: dv.getFloat32(16, true), v: dv.getFloat32(20, true),
      e: dv.getUint16(24, true) / 65535, f: dv.getUint16(26, true) / 65535, l: dv.getUint16(28, true), fl: dv.getUint16(30, true) };
    if (!isFinite(o.t) || !isFinite(o.s) || !isFinite(o.w) || !isFinite(o.v) || Math.abs(o.s) > 1e6 || Math.abs(o.w) > 50 || Math.abs(o.v) > 100) return null;
    return o;
  }

  R.send = function (st) {
    if ((R.status !== 'lobby' && R.status !== 'race') || !st) return 0;
    var b = enc(st, (seqOut + 1) & 0xffff, R.hostNow());
    if (!b) return 0;
    seqOut = (seqOut + 1) & 0xffff;
    var t = now(), wsOk = t - wsLastU >= WS_U_GAP, wsUsed = false, n = 0;   // přes server nejvýš 5× za s
    eachOpen(function (P) { if (P.ws) { if (!wsOk) return; wsUsed = true; } if (sendU(P, b)) n++; });
    if (wsUsed) wsLastU = t;
    return n;
  };

  /* ---------- interpolace ---------- */
  function lapd(d) { return d - LAP * Math.round(d / LAP); }   // nejkratší rozdíl na okruhu
  function lerp(a, b, x) { return a + (b - a) * x; }
  function res(s, l, w, v, e, f, fl, wrap) {
    if (wrap) { var k = Math.floor(s / LAP); s -= k * LAP; if (s >= LAP) { s -= LAP; k++; } l += k; }
    return { s: s, w: w, v: v, e: e, f: f, l: l, fl: fl };
  }
  R.delay = function (key) { var P = R.peers[key]; return P && P.dl || DELAY; };   // současné zpoždění interpolace pro jezdce (ms)
  R.sample = function (key, t) {
    var P = R.peers[key], b = P && P.buf;
    if (!b || !b.length) return null;
    var tg = (t == null ? now() : t) - (P.dl || DELAY), n = b.length, a = b[0], c, i, x;
    var wrap = function (q) { return q.s >= 0 && q.s < LAP; };   // s v rozsahu kola: po přetečení přičti kolo
    if (tg <= a.t) return res(a.s, a.l, a.w, a.v, a.e, a.f, a.fl, false);
    c = b[n - 1];
    if (tg >= c.t) {   // vzorky dopředu chybí: extrapolace podle rychlosti, nejvýš 0,5 s
      var dt = Math.min(tg - c.t, EXTRA) / 1000;
      return res(c.s + c.v * dt, c.l, c.w, c.v, c.e, c.f, c.fl, wrap(c));
    }
    for (i = n - 1; i > 0; i--) if (b[i - 1].t <= tg) break;
    a = b[i - 1]; c = b[i];
    x = c.t > a.t ? (tg - a.t) / (c.t - a.t) : 1;
    var ds = wrap(a) && wrap(c) ? lapd(c.s - a.s) : c.s - a.s;
    return res(a.s + ds * x, a.l, lerp(a.w, c.w, x), lerp(a.v, c.v, x), lerp(a.e, c.e, x), lerp(a.f, c.f, x), x < 0.5 ? a.fl : c.fl, wrap(a));
  };

  /* ---------- události a závod ---------- */
  R.event = function (k, data) {
    if (typeof k !== 'string' || !EV_NAME.test(k)) return 0;
    var o = { k: 'ev', n: k, d: data === undefined ? null : data };
    if (R.host === R.me) { o.h = 1; o.e = R.epoch; }
    var s; try { s = JSON.stringify(o); } catch (e) { return 0; }
    if (s.length > MSG_MAX) return 0;
    var n = 0; eachOpen(function (P) { if (sendR(P, s)) n++; });
    return n;
  };
  R.startRace = function (delayMs, info) {
    if (!R.isHost() || R.status !== 'lobby') return null;
    var delay = fin(delayMs) ? Math.max(0, Math.min(60000, delayMs)) : 3000;
    info = info === undefined ? null : info;
    var id = uuid(), at = R.hostNow() + delay;
    var s; try { s = JSON.stringify({ k: 'start', e: R.epoch, at: at, race: id, info: info }); } catch (e) { return null; }
    if (s.length > MSG_MAX) return null;
    R.race = { id: id, at: at, info: info, host: R.me };
    mySt = 'race'; track(); setStatus('race');
    eachOpen(function (P) { sendR(P, s); });
    cb('onStart', { atLocal: R.toLocal(at), race: id, info: info, host: R.me });
    return id;
  };
  R.snap = function (obj) {
    if (!R.isHost() || !obj || typeof obj !== 'object') return 0;
    var s; try { s = JSON.stringify({ k: 'snap', e: R.epoch, d: obj }); } catch (e) { return 0; }
    if (s.length > MSG_MAX) return 0;
    R.lastSnap = obj;
    var n = 0; eachOpen(function (P) { if (sendU(P, s)) n++; });
    return n;
  };
  /* po závodě zpátky do čekárny (místnost zase pustí nové hráče, když to udělá hostitel) */
  R.finish = function () {
    if (R.status !== 'race') return false;
    R.race = null; mySt = 'wait'; track(); setStatus('lobby');
    return true;
  };

  /* ---------- pravidelná kontrola (časovač 200 ms; testy volají _tick s vlastním časem) ---------- */
  var lastTick = 0;
  R._tick = function () {
    var t = now(), ch = false, k, P, lag = lastTick && t - lastTick > 1000;   // vlastní vlákno se zaseklo: ticho ostatních nic neznamená
    lastTick = t;
    for (k in R.peers) {
      P = R.peers[k];
      if (P.state === 'connecting') { if (t - P.since > ICE_TO) failure(P); continue; }
      if (P.state !== 'open') continue;
      if (!P.ws && P.downAt && t - P.downAt > DOWN_TO) { failure(P); continue; }
      if (!lag && !dead[k] && t - P.lastRx > HOST_TO) { dead[k] = 1; ch = true; }   // 2 s ticho: nemůže být hostitel
      if (t - P.lastTx >= (P.ws ? WS_KA : KA_EVERY)) sendU(P, KA);
    }
    if (ch) recompute();
    var H = R.host && R.host !== R.me ? R.peers[R.host] : null;
    if (H && H.state === 'open' && t - lastPing >= PING_EVERY) ping(H);
    if (pendSig.length) pendSig = pendSig.filter(function (x) { if (t - x.at > SIG_WAIT) { bad(); return false; } return true; });
  };

  /* jména: jen schválené přezdívky ze serveru (ostatní jsou „Hráč“) */
  function namesAll(uniq) {   // server bere max. 20 účtů naráz → po dávkách (mistrovství: až 30 lidí)
    var ch = []; for (var i = 0; i < uniq.length; i += 20) ch.push(uniq.slice(i, i + 20));
    return Promise.all(ch.map(function (c) { return O().names(c); })).then(function (a) { var r = []; a.forEach(function (x) { if (Array.isArray(x)) r = r.concat(x); }); return r; });
  }
  function askNames() {
    var ids = [];
    for (var k in present) if (!asked[k]) { asked[k] = 1; ids.push(k); }
    if (kind === 'play') for (k in specs) if (!asked[k]) { asked[k] = 1; ids.push(k); }   // diváci: jezdec vidí, kdo se dívá
    if (!ids.length || !O() || !O().names) return;
    var acc = function (k) { return String(k).split(':')[0]; }, uniq = [];
    ids.forEach(function (k) { if (uniq.indexOf(acc(k)) < 0 && /^[0-9a-f-]{36}$/.test(acc(k))) uniq.push(acc(k)); });
    if (!uniq.length) { ids.forEach(function (id) { names[id] = { nick: 'Hráč', gold: false }; }); return; }
    namesAll(uniq).then(function (rows) {
      (rows || []).forEach(function (r) { ids.forEach(function (k) { if (r && acc(k) === r.id) names[k] = { nick: r.nickname || 'Hráč', gold: r.badge === 'gold', skin: /^(kybl|hasal|vojck)$/.test(r.skin || '') ? r.skin : null, face: /^(tom|sajmon|kybl|samkooo)$/.test(r.face || '') ? r.face : null, albi: r.albi === true || r.badge === 'gold' }; }); });
      ids.forEach(function (id) { if (!names[id]) names[id] = { nick: 'Hráč', gold: false }; });
    }, function () { ids.forEach(function (id) { delete asked[id]; }); });
  }
  R.name = function (k) { return names[k] || null; };

  /* návrat do aplikace (mobil v pozadí uspí časovače): hned se připojit znovu */
  if (typeof document !== 'undefined' && document.addEventListener) document.addEventListener('visibilitychange', function () {
    if (document.visibilityState === 'visible' && want && !ws) { clearTimeout(retryT); retries = 0; connect(); }
  });

  /* ---------- pro testy ---------- */
  R._enc = enc; R._dec = dec;
  R._in = function (key, ch, data) { var P = R.peers[key]; if (!P) { bad(); return; } onData(P, ch, data); };
  R._reset = function () { R.leave(); kind = 'play'; names = {}; asked = {}; seqOut = 0; R.me = null; R.stats = { tx: 0, rx: 0, bad: 0, drop: 0, old: 0 }; R.mode = ''; lastTick = 0; wsOut = []; wsLastU = 0; };
})();
