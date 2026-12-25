/* Motol Simulator – plocha online (Supabase Realtime přes WebSocket, bez knihoven).
   Hráči na ploše se vidí: každý posílá svou polohu do soukromého kanálu plocha:N (max. 15 hráčů v místnosti).
   Pustí jen přihlášeného s přezdívkou (ověřuje server). Do databáze se nic neukládá.
   Hra volá Multi.start(), Multi.stop(), Multi.send(stav), Multi.say(text) (chat) a čte Multi.peers / Multi.status / Multi.count().
   Od v4.13 jdou poloha a chat přímo mezi hráči (WebRTC DataChannel, mesh); Realtime zůstává jen na presence (kdo je v místnosti)
   a signalizaci (broadcast 'sig'). Když někdo v místnosti přímé spojení nemá (starší verze hry, ICE se nespojilo), jede se po staru přes broadcast. */
(function () {
  'use strict';
  var G = typeof window !== 'undefined' ? window : globalThis;
  var ROOM_MAX = 15, ROOMS = 9, PRE = '', roomMax = 15, HB = 25000, TOKEN_EVERY = 60000, PEER_TTL = 25000;   // hra posílá stojícího hráče jen 1× za 10 s (šetří zprávy Realtime)

  var M = { peers: {}, status: 'off', room: 0, joins: 0, stats: { tx: 0, rx: 0, bad: 0, rt: 0, sig: 0 } };   // rt = zprávy poslané přes Realtime (poloha, chat), sig = signalizace WebRTC;   // joins = počítadlo příchodů cizích klíčů (hra pak hned pošle polohu)
  G.Multi = M;
  var ws = null, want = false, ref = 0, joinRef = null, topic = '', uid = null, me = null, room = 1, room0 = 1, tracked = false;
  var hbT = null, tokT = null, retryT = null, retries = 0, present = {}, names = {}, asked = {}, gen = 0, hbRef = null, lastTok = '';

  function O() { return G.Online; }
  /* chyba od serveru kvůli limitu (MessagePerSecondRateLimitReached, ClientPresenceRateLimitReached …) */
  var slow = false, SLOW_WAIT = 30000;
  function rateLim(p) { try { return /rate.?limit/i.test(JSON.stringify(p)); } catch (e) { return false; } }
  function nowMs() { return Date.now(); }
  function setStatus(s) { M.status = s; }
  function sendRaw(m) { if (ws && ws.readyState === 1) { try { ws.send(JSON.stringify(m)); return true; } catch (e) {} } return false; }
  function msg(ev, payload) { ref++; return sendRaw({ topic: topic, event: ev, payload: payload, ref: String(ref), join_ref: joinRef }); }

  function clearTimers() { clearInterval(hbT); clearInterval(tokT); clearTimeout(retryT); clearInterval(tickT); hbT = tokT = retryT = tickT = null; }
  function reset() { for (var k in links) dropLink(k); M.peers = {}; present = {}; sup = {}; sids = {}; pend = []; tracked = false; M.room = 0; }

  M.MS_MAX = 30;
  M.start = function (r0, ms) {   // r0 = místnost, kde začít (po online závodě plocha podle místnosti závodu); ms = roomka Mistrovství planety (plocha:msN, max. 30)
    if (want) return;
    PRE = ms ? 'ms' : ''; roomMax = ms ? M.MS_MAX : ROOM_MAX;
    if (turnOk !== true && RTCc()) getIce().then(function (a) { var was = turnOk; turnOk = a.length > 0; if (turnOk && !was && want && tracked) { trackMe(); syncLinks(); } });   // TURN zjistit hned; přijde-li po vstupu, ohlásit rt dodatečně
    want = true; retries = 0; slow = false; room = r0 >= 1 && r0 <= ROOMS ? r0 | 0 : 1; room0 = room; connect();
  };
  M.stop = function () {
    want = false; gen++; clearTimers();
    if (ws) { if (topic) msg('phx_leave', {}); try { ws.close(); } catch (e) {} }
    ws = null; topic = ''; reset(); M.chat = []; setStatus('off');
  };
  /* ostatní hráči v místnosti: unikátní účty podle presence key (účet:zařízení) bez mého účtu,
     takže se nepočítá ani můj druhý telefon/okno, ani můj starý záznam po znovunačtení stránky */
  M.others = function () {
    var a = {}, n = 0, mine = me ? me.split(':')[0] : uid;
    for (var k in present) { var acc = String(k).split(':')[0]; if (acc !== mine && !a[acc]) { a[acc] = 1; n++; } }
    return n;
  };
  /* nikdo jiný (ani moje druhé zařízení) v místnosti: posílat polohu nemá smysl, každá zpráva se počítá do limitu */
  M.alone = function () { for (var k in present) return false; return true; };
  /* hodiny místnosti (v4.62): medián hodin všech v místnosti (já = 0), u všech vyjde stejně (± zpoždění) → kroužící jezdci na ploše jedou u všech stejně */
  M.roomNow = function () {
    var t = nowMs(), L = [0];
    for (var k in present) { var P = M.peers[k]; if (P && P.off != null && t - P.t < 60000) L.push(P.off); }
    L.sort(function (a, b) { return a - b; });
    var n = L.length;
    return t + (n % 2 ? L[(n - 1) / 2] : (L[n / 2 - 1] + L[n / 2]) / 2);
  };
  /* počet hráčů v místnosti včetně mě */
  M.count = function () { return M.others() + (tracked ? 1 : 0); };
  /* kolik Realtime kanálů je otevřených (má být 0 nebo 1) */
  M.channels = function () { return ws && topic ? 1 : 0; };
  M.id = function () { return me; };   /* můj klíč v místnosti (vození vozíku) */
  M.name = function (id) { return names[id] || null; };

  var lastSent = 0;
  M.send = function (st) {
    if (M.status !== 'on' || !tracked) return false;
    st.u = me; st.ts = lastSent = nowMs(); M.stats.tx++;   /* ts = moje hodiny: z nich ostatní počítají hodiny místnosti (roomNow) */
    if (!viaWs()) { dcAll('u', JSON.stringify({ k: 'p', q: seqOut = (seqOut + 1) % 1e9, s: st })); return true; }   // všichni přímo: Realtime nic
    M.stats.rt++;
    return msg('broadcast', { type: 'broadcast', event: 'p', payload: st });
  };

  /* chat: krátká zpráva všem v místnosti (max. 120 znaků, Gold účet 1000; nejvýš 1 za 2 s); nic se neukládá */
  var CHAT_MAX = 120, CHAT_GOLD = 1000, CHAT_GAP = 2000, lastChat = 0, chatIn = {};
  M.chat = [];   // posledních 20 zpráv: { u, me, text, t }
  M.onChat = null;
  function cleanText(t, max) { return String(t == null ? '' : t).replace(/[\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max || CHAT_MAX); }
  function meGold() { var p = O() && O().profile && O().profile(); return !!(p && p.badge === 'gold'); }
  M.chatMax = function () { return meGold() ? CHAT_GOLD : CHAT_MAX; };
  function pushChat(c) { M.chat.push(c); if (M.chat.length > 20) M.chat.shift(); if (typeof M.onChat === 'function') { try { M.onChat(c); } catch (e) {} } }
  M.say = function (text) {
    var t = cleanText(text, M.chatMax());
    if (!t || M.status !== 'on' || !tracked) return false;
    if (nowMs() - lastChat < CHAT_GAP) return false;
    lastChat = nowMs();
    if (!viaWs()) dcAll('r', JSON.stringify({ k: 'c', m: t }));
    else { if (!msg('broadcast', { type: 'broadcast', event: 'c', payload: { u: me, m: t } })) return false; M.stats.rt++; }
    M.stats.tx++; pushChat({ u: me, me: true, text: t, t: nowMs() });
    return true;
  };

  /* pistole (v4.57): výstřel všem v místnosti (ostatní vidí stopu a slyší ránu), t = klíč trefeného nebo ''; nejvýš 1 za GUN_GAP, nic se neukládá */
  var GUN_GAP = 800, lastShot = 0, shotIn = {}, BH_MAX = 20;
  M.onShot = null;
  function shotArr(a) { return Array.isArray(a) && a.length === 6 && a.every(function (n) { return typeof n === 'number' && isFinite(n) && Math.abs(n) < 1000; }); }
  /* v4.62 navíc nepovinně: n = šmouha po kulce [x, y, z, natočení°, sklon°, otočení°], b = jezdci, kteří se smotali [[číslo, s, w, za kolik s]] (max. 4);
     starší verze hry je ignorují (a zůstává 6 čísel) */
  function bhArr(q) { return Array.isArray(q) && q.length === 6 && q.every(function (n) { return typeof n === 'number' && isFinite(n); }) && Math.abs(q[0]) < 1000 && Math.abs(q[1]) < 1000 && Math.abs(q[2]) < 1000 && Math.abs(q[3]) <= 360 && Math.abs(q[4]) <= 90 && q[5] >= 0 && q[5] < 4000; }
  function bhList(L, max) { return Array.isArray(L) ? L.filter(bhArr).slice(-max).map(function (q) { return [r2(q[0]), r2(q[1]), r2(q[2]), Math.round(q[3]), Math.round(q[4]), Math.round(q[5])]; }) : null; }
  function riderArr(b) { return Array.isArray(b) && b.length === 4 && b.every(function (n) { return typeof n === 'number' && isFinite(n); }) && b[0] >= 0 && b[0] < 1000 && Math.abs(b[1]) < 1000 && Math.abs(b[2]) < 20 && b[3] >= 0 && b[3] <= 5; }
  function riderList(L) { return Array.isArray(L) ? L.filter(riderArr).slice(0, 4).map(function (b) { return [Math.round(b[0]), r2(b[1]), r2(b[2]), r2(b[3])]; }) : null; }
  function r2(n) { return Math.round(n * 100) / 100; }
  M.shoot = function (to, a, ex) {
    if (M.status !== 'on' || !tracked || M.alone() || !shotArr(a)) return false;
    if (nowMs() - lastShot < GUN_GAP) return false;
    lastShot = nowMs();
    to = typeof to === 'string' && present[to] ? to : '';
    a = a.map(r2);
    var m = { k: 's', t: to, a: a }, n = ex && bhArr(ex.n) ? bhList([ex.n], 1)[0] : null, b = ex ? riderList(ex.b) : null;
    if (n) m.n = n; if (b && b.length) m.b = b;
    if (!viaWs()) dcAll('r', JSON.stringify(m));
    else { var pl = { u: me, t: to, a: a }; if (m.n) pl.n = m.n; if (m.b) pl.b = m.b; if (!msg('broadcast', { type: 'broadcast', event: 's', payload: pl })) return false; M.stats.rt++; }
    M.stats.tx++;
    return true;
  };
  /* mačeta (v4.59): sek všem v místnosti (ostatní vidí máchnutí a slyší švih), t = klíč zasaženého nebo '', a = [x, z, natočení] útočníka; nejvýš 1 za CUT_GAP */
  var CUT_GAP = 500, lastCut = 0, cutIn = {};
  M.onSlash = null;
  function cutArr(a) { return Array.isArray(a) && a.length === 3 && a.every(function (n) { return typeof n === 'number' && isFinite(n) && Math.abs(n) < 1000; }); }
  M.slash = function (to, a) {
    if (M.status !== 'on' || !tracked || M.alone() || !cutArr(a)) return false;
    if (nowMs() - lastCut < CUT_GAP) return false;
    lastCut = nowMs();
    to = typeof to === 'string' && present[to] ? to : '';
    a = a.map(function (n) { return Math.round(n * 100) / 100; });
    if (!viaWs()) dcAll('r', JSON.stringify({ k: 'm', t: to, a: a }));
    else { if (!msg('broadcast', { type: 'broadcast', event: 'm', payload: { u: me, t: to, a: a } })) return false; M.stats.rt++; }
    M.stats.tx++;
    return true;
  };
  function onCutIn(c) {
    if (!c || typeof c.u !== 'string' || c.u === me || !present[c.u] || !cutArr(c.a)) { M.stats.bad++; return; }
    var acc = c.u.split(':')[0], tn = nowMs();
    if (tn - (cutIn[acc] || 0) < CUT_GAP - 200) return;
    cutIn[acc] = tn; M.stats.rx++;
    if (typeof M.onSlash === 'function') { try { M.onSlash({ u: c.u, hit: c.t === me, t: typeof c.t === 'string' && c.t !== me && present[c.t] ? c.t : '', a: c.a.slice() }); } catch (e) {} }
  }
  function onShotIn(c) {
    if (!c || typeof c.u !== 'string' || c.u === me || !present[c.u] || !shotArr(c.a)) { M.stats.bad++; return; }
    var acc = c.u.split(':')[0], tn = nowMs();
    if (tn - (shotIn[acc] || 0) < GUN_GAP - 300) return;   // cizí klient, co střílí moc rychle
    shotIn[acc] = tn; M.stats.rx++;
    var o = { u: c.u, hit: c.t === me, a: c.a.slice() }, b = riderList(c.b);
    if (bhArr(c.n)) o.n = bhList([c.n], 1)[0];
    if (b && b.length) o.b = b;
    if (typeof M.onShot === 'function') { try { M.onShot(o); } catch (e) {} }
  }

  function connect() {
    var on = O();
    if (!on || !on.loggedIn || !on.loggedIn() || !on.accessToken) { setStatus('denied'); want = false; return; }
    setStatus('connecting');
    if (ws) { var old = ws; ws = null; topic = ''; clearTimers(); try { old.close(); } catch (e) {} }   // nikdy dvě spojení najednou
    var g = ++gen;
    on.accessToken(300).then(function (t) {
      if (!want || g !== gen) return;
      lastTok = t;
      uid = on.uid && on.uid();
      if (!t || !uid) { setStatus('denied'); want = false; return; }
      sid = Math.random().toString(36).slice(2, 10);   // relace: po znovupřipojení ostatní poznají, že staré přímé spojení už neplatí
      if (!me || me.split(':')[0] !== uid) me = uid + ':' + Math.random().toString(36).slice(2, 8);   // každé zařízení zvlášť (stejný účet na mobilu i počítači)
      var c = on.config();
      var url = c.url.replace(/^http/, 'ws') + '/realtime/v1/websocket?apikey=' + encodeURIComponent(c.key) + '&vsn=1.0.0';
      var W = M._WS || G.WebSocket;
      try { ws = new W(url); } catch (e) { fail(); return; }
      var sock = ws;
      ws.onopen = function () { if (sock !== ws) return; join(t); hbRef = null;
        hbT = setInterval(function () {   // odpověď na minulý heartbeat nepřišla: spojení je mrtvé
          if (hbRef) { try { ws.close(); } catch (e) {} return; }
          ref++; hbRef = String(ref); sendRaw({ topic: 'phoenix', event: 'heartbeat', payload: {}, ref: hbRef }); }, HB);
        tokT = setInterval(refreshToken, TOKEN_EVERY); };
      ws.onmessage = function (e) { if (sock !== ws) return; var m; try { m = JSON.parse(e.data); } catch (_) { return; } onMsg(m); };
      ws.onclose = function () { if (sock !== ws) return; ws = null; clearTimers(); reset(); if (want) fail(); };
      ws.onerror = function () {};
    }, function () { if (g === gen) fail(); });
  }
  function fail() {
    ws = null; clearTimers(); reset();
    if (!want) return;
    setStatus('error');
    retries++; var wait = Math.min(20000, 2000 * retries); if (slow) { slow = false; wait = Math.max(wait, SLOW_WAIT); }
    retryT = setTimeout(function () { if (want) connect(); }, wait);
  }
  function refreshToken() {
    var on = O(); if (!on || !on.accessToken) return;
    on.accessToken(300).then(function (t) { if (t && topic && t !== lastTok) { lastTok = t; msg('access_token', { access_token: t }); } });
  }
  function join(t) {
    topic = 'realtime:plocha:' + PRE + room; ref++; joinRef = String(ref); present = {}; sup = {}; sids = {}; tracked = false;
    sendRaw({ topic: topic, event: 'phx_join', ref: joinRef, join_ref: joinRef,
      payload: { config: { broadcast: { self: false, ack: false }, presence: { key: me, enabled: true }, postgres_changes: [], private: true }, access_token: t } });
  }
  function nextRoom() {
    msg('phx_leave', {}); topic = '';
    var nx = room % ROOMS + 1;   // dokola, ať jde zkusit i místnosti před startovní
    if (nx === room0) { setStatus('full'); want = false; try { ws.close(); } catch (e) {} return; }
    room = nx; var g = gen;
    O().accessToken(300).then(function (t) { if (want && ws && g === gen) join(t); }, function () { if (g === gen && ws) try { ws.close(); } catch (e) {} });
  }

  function onMsg(m) {
    if (m.topic === 'phoenix' && m.ref === hbRef) { hbRef = null; return; }
    if (m.topic !== topic) return;
    var p = m.payload || {};
    if (m.event === 'phx_reply' && m.ref === joinRef) {
      if (p.status !== 'ok') { setStatus('denied'); want = false; try { ws.close(); } catch (e) {} return; }
      var jr = joinRef;   // stav místnosti nepřišel: počítej s prázdnou
      setTimeout(function () { if (want && ws && jr === joinRef && !tracked) onMsg({ topic: topic, event: 'presence_state', payload: {} }); }, 2000);
      return;
    }
    if (m.event === 'system' && p.status === 'error') { if (rateLim(p)) slow = true; try { ws.close(); } catch (e) {} return; }   // např. vypršel token: připojit znovu; po limitu Realtime (zprávy / presence za s) až za SLOW_WAIT
    if (m.event === 'phx_error' || m.event === 'phx_close') { if (want) { try { ws.close(); } catch (e) {} } return; }
    if (m.event === 'presence_state') {
      for (var k in p) if (k !== me) { if (!present[k]) M.joins++; present[k] = (p[k].metas || [1]).length || 1; if (canRt(p[k])) { sup[k] = 1; sids[k] = sidOf(p[k]); } }
      if (!tracked) {
        if (Object.keys(present).length >= roomMax) { nextRoom(); return; }
        tracked = true; retries = 0; M.room = room; setStatus('on');
        trackMe();
        clearInterval(tickT); tickT = unref(setInterval(linkTick, M._tick || PTICK));
      }
      syncLinks(); askNames(); return;
    }
    if (m.event === 'presence_diff') {
      var j = p.joins || {}, l = p.leaves || {}, k2;
      for (k2 in j) if (k2 !== me) M.joins++;
      for (k2 in j) if (k2 !== me) { present[k2] = (present[k2] || 0) + ((j[k2].metas || [1]).length || 1); if (canRt(j[k2])) { sup[k2] = 1; var ns = sidOf(j[k2]); sids[k2] = ns; if (links[k2] && links[k2].rs !== ns) dropLink(k2); } }   // znovu připojený hráč: nové spojení
      for (k2 in l) if (k2 !== me && !j[k2]) {   // stejný účet ve dvou oknech: smaž až po odchodu posledního
        var left = (l[k2].metas || []).length, had = present[k2] === true ? 1 : present[k2] || 1;
        if (had - left > 0) present[k2] = had - left; else { delete present[k2]; delete M.peers[k2]; delete sup[k2]; delete sids[k2]; dropLink(k2); delete lastN[k2]; }
      }
      if (tracked) syncLinks();
      askNames(); return;
    }
    if (m.event === 'broadcast' && p.event === 'p') onPos(p.payload);
    if (m.event === 'broadcast' && p.event === 'c') onChatIn(p.payload);
    if (m.event === 'broadcast' && p.event === 's') onShotIn(p.payload);
    if (m.event === 'broadcast' && p.event === 'm') onCutIn(p.payload);
    if (m.event === 'broadcast' && p.event === 'sig' && tracked) onSig(p.payload, false);
  }
  function onPos(s) {
      if (!s || typeof s.u !== 'string' || s.u === me || !present[s.u]) { M.stats.bad++; return; }
      var x = +s.x, y = +s.y, z = +s.z, h = +s.h;
      if (!isFinite(x) || !isFinite(y) || !isFinite(z) || !isFinite(h)) return;
      var P = M.peers[s.u] || (M.peers[s.u] = { id: s.u });
      M.stats.rx++; P.x = x; P.y = y; P.z = z; P.h = h; P.v = +s.v || 0; P.st = s.st | 0; P.c = s.c | 0; P.a = s.a | 0; P.g = (s.g | 0) === 1 || (s.g | 0) === 2 ? s.g | 0 : 0; P.t = nowMs();
      /* pistole v ruce: gn = 1, ap = sklon míření */
      P.gn = s.gn === 1 ? 1 : 0; P.mc = s.mc === 1 ? 1 : 0; P.wc = s.wc === 1 ? 1 : 0;   /* wc = sedí ve vozíku */   /* mc = mačeta v ruce */
      /* vození vozíku: pw = koho vezu, pb = kdo veze mě (klíče hráčů v místnosti) */
      P.pw = typeof s.pw === 'string' && (s.pw === me || present[s.pw]) ? s.pw : ''; P.pb = typeof s.pb === 'string' && (s.pb === me || present[s.pb]) ? s.pb : '';
       var ap = +s.ap; P.ap = P.gn && isFinite(ap) ? Math.max(-1.2, Math.min(1.2, ap)) : 0;
      /* víno: dr = opilost 0–1, vm = právě zvrací, pd = louže [[x, y, z, natočení]] (max. 16, zmizí s hráčem) */
      var dr = +s.dr; P.dr = isFinite(dr) ? Math.max(0, Math.min(2, dr)) : 0; P.vm = s.vm === 1 ? 1 : 0;
      P.pd = Array.isArray(s.pd) ? s.pd.slice(0, 16).filter(function (q) { return Array.isArray(q) && q.length === 4 && q.every(function (n) { return typeof n === 'number' && isFinite(n) && Math.abs(n) < 1000; }); }) : [];
      /* banánové slupky (návrh #76): bp = [[x, y, z, natočení]] (max. 5, zmizí s hráčem) */
      P.bp = Array.isArray(s.bp) ? s.bp.slice(0, 5).filter(function (q) { return Array.isArray(q) && q.length === 4 && q.every(function (n) { return typeof n === 'number' && isFinite(n) && Math.abs(n) < 1000; }); }) : [];
      /* pistole (v4.62): bh = šmouhy po kulkách (max. BH_MAX, posílá se jen při změně, po příchodu a s udržovací zprávou; chybí = beze změny, zmizí s hráčem) */
      if (s.bh !== undefined) P.bh = bhList(s.bh, BH_MAX) || [];
      /* hodiny místnosti: ts = hodiny odesílatele; vzorek = jeho hodiny − moje − zpoždění, odhad = největší z posledních (nejmenší zpoždění) */
      var ts = +s.ts; if (isFinite(ts) && Math.abs(ts - P.t) < 6e5) { var oa = P.offA || (P.offA = []); oa.push(ts - P.t); if (oa.length > 7) oa.shift(); P.off = Math.max.apply(null, oa); }
      /* šatník (v4.0): w = oblečení jako krátký řetězec (wardStr ve hře), jen malá písmena, číslice a tečky */
      P.w = typeof s.w === 'string' && s.w.length <= 60 && /^[a-z0-9.]+$/.test(s.w) ? s.w : '';
      /* záchranka po pádu ze žebříku: r = [x, z, natočení, fáze 0–4, čas ve fázi] */
      var r = s.r; P.r = Array.isArray(r) && r.length === 5 && r.every(function (n) { return typeof n === 'number' && isFinite(n); }) && (r[3] | 0) >= 0 && (r[3] | 0) <= 4 ? [r[0], r[1], r[2], r[3] | 0, r[4]] : null;
  }
  function onChatIn(c) {
      if (!c || typeof c.u !== 'string' || c.u === me || !present[c.u]) { M.stats.bad++; return; }
      var tx = cleanText(c.m, names[c.u] && names[c.u].gold ? CHAT_GOLD : CHAT_MAX), acc = c.u.split(':')[0], tn = nowMs();
      if (!tx || tn - (chatIn[acc] || 0) < CHAT_GAP - 300) return;   // cizí klient, co posílá moc rychle
      chatIn[acc] = tn; M.stats.rx++;
      pushChat({ u: c.u, me: false, text: tx, t: tn });
  }
  /* ---------- přímé spojení (WebRTC mesh) ----------
     Každá zpráva v kanálu Realtime se počítá do měsíční kvóty u odesílatele i u každého příjemce, proto poloha a chat jdou
     datovými kanály: 'u' bez záruky a bez pořadí (poloha, starší se zahodí podle q), 'r' spolehlivý (chat). Nabídku posílá menší klíč,
     kandidáti ICE po dávkách. Nespojí se do ICE_TO nebo spadne podruhé → s tím hráčem 'ws' = všichni jedou přes broadcast jako dřív. */
  var ICE_TO = 6000, ICE_BATCH = 250, ICE_PER = 30, SIG_WAIT = 3000, PTICK = 1000, DC_MAX = 4000;
  var turnOk = null;   // null = ještě nevím, true = mám TURN (jinak se přímo nespojuje)
  var links = {}, lastN = {}, sup = {}, sids = {}, pend = [], iceP = null, tickT = null, seqOut = 0, sid = '', STALE_TO = 8000, WS_RETRY = 60000, WS_TRIES = 3;
  function unref(t) { if (t && typeof t.unref === 'function') t.unref(); return t; }
  function RTCc() { return M._RTC || G.RTCPeerConnection || null; }
  function p2pOn() { return !!RTCc() && !M.noP2P && turnOk === true; }
  function trackMe() { msg('presence', { type: 'presence', event: 'track', payload: p2pOn() ? { t: nowMs(), rt: 1, sid: sid } : { t: nowMs() } }); }   // rt 1 = umím přímé spojení (přes TURN)
  function sidOf(e) { var ms = e && e.metas || [], r = ''; for (var i = 0; i < ms.length; i++) if (ms[i] && ms[i].rt === 1 && typeof ms[i].sid === 'string') r = ms[i].sid.slice(0, 16); return r; }
  function canRt(e) { var ms = e && e.metas; if (!Array.isArray(ms)) return false; for (var i = 0; i < ms.length; i++) if (ms[i] && ms[i].rt === 1) return true; return false; }
  /* musí jít broadcast: někdo v místnosti nemá otevřené přímé spojení (starší verze, ještě se spojuje, nespojilo se) */
  function viaWs() {
    if (!p2pOn()) return true;
    for (var k in present) { var L = links[k]; if (!L || L.state !== 'open') return true; }
    return false;
  }
  function dcAll(ch, s) {
    var n = 0;
    for (var k in links) { var L = links[k], c = L.state === 'open' ? (ch === 'u' ? L.u : L.r) : null; if (c && c.readyState === 'open') { try { c.send(s); n++; } catch (e) {} } }
    return n;
  }
  /* kolik hráčů mám spojených napřímo (pro počítadla ve hře) */
  M.direct = function () { var n = 0; for (var k in links) if (links[k].state === 'open') n++; return n; };
  M.viaServer = function () { return tracked && viaWs() && !M.alone(); };
  function syncLinks() {
    if (!p2pOn() || !tracked) return;
    for (var k in present) if (sup[k] && !links[k]) newLink(k);
    flushPend();
  }
  function newLink(k) {
    var L = links[k] = { key: k, rs: sids[k] || '', po: null, wsN: 0, wsAt: 0, staleAt: 0, offerer: me < k, pc: null, u: null, r: null, n: lastN[k] != null ? Math.min(90, lastN[k] + 1) : 0, tries: 0, state: 'connecting', since: nowMs(), rq: -1, iceQ: [], chain: Promise.resolve() };
    if (L.offerer) offer(L);
  }
  function closePc(L) {
    var pc = L.pc, u = L.u, r = L.r; L.pc = L.u = L.r = null;
    try { if (u) u.close(); } catch (e) {}
    try { if (r) r.close(); } catch (e) {}
    try { if (pc) pc.close(); } catch (e) {}
  }
  function dropLink(k) { var L = links[k]; if (!L) return; delete links[k]; lastN[k] = Math.max(L.n, lastN[k] || 0); closePc(L); }   // lastN: nové spojení s týmž hráčem čísluje nabídky dál (jinak by druhá strana novou nabídku zahodila jako starou)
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
  /* Online.iceServers drží krátkodobé údaje TURN do vypršení a pak si řekne o nové, proto se tu nic necachuje */
  function getIce() {
    return new Promise(function (res) {
      var on = O();
      try { var p = on && on.iceServers ? on.iceServers() : null; if (p && typeof p.then === 'function') p.then(function (a) { res(turnOnly(a)); }, function () { res([]); }); else res(turnOnly(p)); } catch (e) { res([]); }
    });
  }
  function live(L, n) { return links[L.key] === L && L.n === n; }
  function makePc(L, srv) {
    var pc = new (RTCc())({ iceServers: srv, iceTransportPolicy: 'relay' }), n = L.n, out = [], outT = null;
    L.pc = pc; L.iceQ = [];
    L.u = chan(L, pc, pc.createDataChannel('u', { negotiated: true, id: 0, ordered: false, maxRetransmits: 0 }), 'u');
    L.r = chan(L, pc, pc.createDataChannel('r', { negotiated: true, id: 1, ordered: true }), 'r');
    gatherSetup(pc);
    function flush() { clearTimeout(outT); outT = null; if (pc !== L.pc || !out.length) { out = []; return; } var q = out; out = []; for (var i = 0; i < q.length; i += ICE_PER) sig(L.key, 'ices', q.slice(i, i + ICE_PER), n); }
    pc.onicecandidate = function (e) {
      if (pc !== L.pc || !e) return;
      if (!e.candidate) { pc.__done(); if (pc.__sent) flush(); return; }
      var c = e.candidate;
      if (!relayCand(c.candidate)) return;   // pojistka: nikdy neposílat vlastní IP (host / srflx)
      if (!pc.__sent) return;   // ještě se neposlalo SDP: kandidát v něm bude
      out.push({ candidate: scrub(c.candidate), sdpMid: c.sdpMid == null ? null : String(c.sdpMid), sdpMLineIndex: c.sdpMLineIndex == null ? null : c.sdpMLineIndex });
      if (!outT) outT = setTimeout(flush, ICE_BATCH);
    };
    pc.onconnectionstatechange = function () {
      if (pc !== L.pc) return;
      var cs = pc.connectionState;
      if (cs === 'failed') failure(L);
      else if (cs === 'disconnected' && L.state === 'open') { L.state = 'stale'; L.staleAt = nowMs(); M.joins++; }   // výpadek sítě: zatím přes server, ať poloha nezapadne
      else if (cs === 'connected' && L.state === 'stale') { L.state = 'open'; M.joins++; }
    };
    return pc;
  }
  function chan(L, pc, ch, name) {
    ch.binaryType = 'arraybuffer';
    ch.onopen = function () { if (pc === L.pc && L.state !== 'open' && L.u && L.r && L.u.readyState === 'open' && L.r.readyState === 'open') { L.state = 'open'; L.rq = -1; M.joins++; } };   // joins++: hra hned pošle polohu i napřímo
    ch.onclose = function () { if (pc === L.pc && (L.state === 'open' || L.state === 'stale')) failure(L); };
    ch.onmessage = function (e) { if (pc === L.pc && e) onData(L, name, e.data); };
    return ch;
  }
  function offer(L) {
    var n = L.n;
    L.chain = L.chain.then(getIce).then(function (srv) {
      if (!live(L, n)) return;
      if (!srv.length) throw new Error('bez TURN');
      closePc(L);
      var pc = makePc(L, srv);
      return pc.createOffer().then(function (o) { return pc.setLocalDescription(o).then(function () { return pc.__gather(); }).then(function () { return o; }); }).then(function (o) {
        if (pc === L.pc) { pc.__sent = true; sig(L.key, 'offer', { type: 'offer', sdp: sdpOut((pc.localDescription || o).sdp) }, n); }
      });
    }).catch(function () { if (live(L, n)) failure(L); });
  }
  /* otevřené spojení spadlo poprvé: znovu napřímo; jinak s tímhle hráčem přes server (broadcast) */
  function failure(L) {
    if (links[L.key] !== L || L.state === 'ws') return;
    var wasOpen = L.state === 'open' || L.state === 'stale';
    closePc(L);
    if (wasOpen && L.tries < 1) {
      L.tries++; L.state = 'connecting'; L.since = nowMs();
      if (L.offerer) { L.n++; offer(L); }
      else if (L.po) { var x = L.po; L.po = null; onSigRun(L, x); }   // nová nabídka přišla dřív, než jsme poznali pád
    } else { L.state = 'ws'; L.wsAt = nowMs(); M.joins++; }   // ať hra hned pošle polohu přes server
  }
  /* WS_RETRY po pádu na zálohu zkusí nabízející hráč znovu napřímo (nejvýš WS_TRIES×), ať jeden výpadek nenechá celou místnost na serveru */
  function linkTick() {
    var t = nowMs();
    for (var k in links) {
      var L = links[k];
      if (L.state === 'connecting' && t - L.since > (M._iceTo || ICE_TO)) failure(L);
      else if (L.state === 'stale' && t - L.staleAt > STALE_TO) failure(L);
      else if (L.state === 'ws' && L.offerer && L.wsN < WS_TRIES && t - L.wsAt > (M._wsRetry || WS_RETRY)) { L.wsN++; L.tries = 1; L.state = 'connecting'; L.since = t; L.n++; offer(L); }
    }
    if (pend.length) pend = pend.filter(function (x) { if (t - x.at > SIG_WAIT) { M.stats.bad++; return false; } return true; });
  }
  function sig(to, ty, d, n) {
    if (!tracked || !topic) return false;
    M.stats.sig++;
    return msg('broadcast', { type: 'broadcast', event: 'sig', payload: { f: me, s: sid, to: to, ty: ty, d: d, n: n } });
  }
  function cleanCand(d) {
    if (d && typeof d === 'object' && typeof d.candidate === 'string' && d.candidate.length <= 2000 &&
      (d.sdpMid == null || (typeof d.sdpMid === 'string' && d.sdpMid.length <= 64)) &&
      (d.sdpMLineIndex == null || (typeof d.sdpMLineIndex === 'number' && Math.floor(d.sdpMLineIndex) === d.sdpMLineIndex && d.sdpMLineIndex >= 0 && d.sdpMLineIndex < 64)))
      return { candidate: d.candidate, sdpMid: d.sdpMid == null ? null : d.sdpMid, sdpMLineIndex: d.sdpMLineIndex == null ? null : d.sdpMLineIndex };
    return null;
  }
  function cleanSig(s) {
    if (!s || typeof s !== 'object' || typeof s.f !== 'string' || !s.f || s.f.length > 80 || s.f === me) return null;
    var n = s.n === undefined ? 0 : s.n, d = s.d, out;
    if (typeof n !== 'number' || Math.floor(n) !== n || n < 0 || n > 100) return null;
    if (s.ty === 'ices') {
      if (!Array.isArray(d) || !d.length || d.length > ICE_PER) return null;
      out = []; for (var i = 0; i < d.length; i++) { var c = cleanCand(d[i]); if (!c) return null; out.push(c); }
    } else if (s.ty === 'offer' || s.ty === 'answer') {
      if (!d || typeof d !== 'object' || d.type !== s.ty || typeof d.sdp !== 'string' || !d.sdp || d.sdp.length > 30000) return null;
      out = { type: d.type, sdp: d.sdp };
    } else return null;
    return { f: s.f, s: typeof s.s === 'string' ? s.s.slice(0, 16) : '', ty: s.ty, d: out, n: n };
  }
  function onSig(raw, again) {
    if (!raw || typeof raw !== 'object' || raw.to !== me) return;   // není pro mě (broadcast dostane celá místnost)
    if (!p2pOn()) return;
    var s = cleanSig(raw);
    if (!s) { M.stats.bad++; return; }
    var L = links[s.f];
    if (!L) { if (!again && pend.length < 40) pend.push({ s: raw, at: nowMs() }); else M.stats.bad++; return; }   // presence_diff může dorazit až po nabídce
    if (s.s && L.rs && s.s !== L.rs) {   // zpráva z nové relace (hráč se znovu připojil a presence_diff ještě nedorazil): staré spojení pryč
      dropLink(s.f); sids[s.f] = s.s; newLink(s.f); L = links[s.f];
    }
    if (!L.rs && s.s) L.rs = s.s;
    if ((s.ty === 'offer' && L.offerer) || (s.ty === 'answer' && !L.offerer)) return;
    if (s.ty === 'offer') {
      if (s.n > L.n + 1 && L.pc) return;   // skok o víc než jednu nabídku = podvrh (nesmí zablokovat pravého hráče)
      if (L.state === 'open' || L.state === 'stale') { if (s.n > L.n) L.po = s; return; }   // nabídka přes otevřené spojení: až po jeho pádu
      if (L.state === 'ws') { L.state = 'connecting'; L.since = nowMs(); }   // nabízející to zkouší znovu napřímo
    } else if (L.state === 'ws') return;
    onSigRun(L, s);
  }
  function onSigRun(L, s) {
    var run = function (x) { L.chain = L.chain.then(function () { return handleSig(L, x); }).catch(function () { if (links[L.key] === L) failure(L); }); };
    if (s.ty === 'ices') s.d.forEach(function (c) { run({ ty: 'ice', d: c, n: s.n }); }); else run(s);
  }
  function flushPend() { var keep = []; pend.forEach(function (x) { if (links[x.s.f]) onSig(x.s, true); else keep.push(x); }); pend = keep; }
  function handleSig(L, s) {
    if (links[L.key] !== L) return;
    if (s.ty === 'offer') {
      if (L.pc && (s.n < L.n || (s.n === L.n && L.pc.remoteDescription))) return;   // stará nebo opakovaná nabídka
      return getIce().then(function (srv) {
        if (links[L.key] !== L) return;
        if (!srv.length) throw new Error('bez TURN');
        if (L.state === 'open') { L.state = 'connecting'; L.since = nowMs(); }
        closePc(L); L.n = s.n;
        var pc = makePc(L, srv);
        return pc.setRemoteDescription(s.d).then(function () { flushIce(L); return pc.createAnswer(); })
          .then(function (a) { return pc.setLocalDescription(a).then(function () { return pc.__gather(); }).then(function () { return a; }); })
          .then(function (a) { if (pc === L.pc) { pc.__sent = true; sig(L.key, 'answer', { type: 'answer', sdp: sdpOut((pc.localDescription || a).sdp) }, s.n); } });
      });
    }
    if (s.ty === 'answer') {
      if (!L.pc || s.n !== L.n || L.pc.remoteDescription) return;
      var pc = L.pc;
      return pc.setRemoteDescription(s.d).then(function () { if (pc === L.pc) flushIce(L); });
    }
    if (s.n !== L.n) return;   // ice
    if (!L.pc || !L.pc.remoteDescription) { if (L.iceQ.length < 60) L.iceQ.push(s.d); return; }
    return L.pc.addIceCandidate(s.d).catch(function () {});
  }
  function flushIce(L) { var q = L.iceQ, pc = L.pc; L.iceQ = []; q.forEach(function (c) { try { pc.addIceCandidate(c).catch(function () {}); } catch (e) {} }); }
  /* zpráva datovým kanálem: odesílatel = klíč spojení (ne pole u ve zprávě). Klíč se ověřuje jen tak jako u broadcastu:
     signalizaci posílá kdokoli v místnosti (RLS pustí jen schválené přezdívky), podvrh nabídky omezuje kontrola n a otevřeného spojení */
  function onData(L, ch, d) {
    if (typeof d !== 'string' || d.length > DC_MAX) { M.stats.bad++; return; }
    var m; try { m = JSON.parse(d); } catch (e) { M.stats.bad++; return; }
    if (!m || typeof m !== 'object') { M.stats.bad++; return; }
    if (ch === 'u' && m.k === 'p' && m.s && typeof m.s === 'object') {
      var q = m.q;
      if (typeof q === 'number' && L.rq >= 0 && q <= L.rq && L.rq - q < 1e8) return;   // starší poloha (kanál bez pořadí)
      if (typeof q === 'number') L.rq = q;
      m.s.u = L.key; onPos(m.s); return;
    }
    if (ch === 'r' && m.k === 'c') { onChatIn({ u: L.key, m: m.m }); return; }
    if (ch === 'r' && m.k === 's') { onShotIn({ u: L.key, t: m.t, a: m.a, n: m.n, b: m.b }); return; }
    if (ch === 'r' && m.k === 'm') { onCutIn({ u: L.key, t: m.t, a: m.a }); return; }
    M.stats.bad++;
  }
  /* jména: jen schválené přezdívky ze serveru (ostatní jsou „Hráč“) */
  function namesAll(uniq) {   // server bere max. 20 účtů naráz → po dávkách (mistrovství: až 30 lidí)
    var ch = []; for (var i = 0; i < uniq.length; i += 20) ch.push(uniq.slice(i, i + 20));
    return Promise.all(ch.map(function (c) { return O().names(c); })).then(function (a) { var r = []; a.forEach(function (x) { if (Array.isArray(x)) r = r.concat(x); }); return r; });
  }
  function askNames() {
    var ids = [];
    for (var k in present) if (!asked[k]) { asked[k] = 1; ids.push(k); }
    if (!ids.length || !O() || !O().names) return;
    var acc = function (k) { return String(k).split(':')[0]; }, uniq = [];   // klíč = účet:zařízení
    ids.forEach(function (k) { if (uniq.indexOf(acc(k)) < 0 && /^[0-9a-f-]{36}$/.test(acc(k))) uniq.push(acc(k)); });
    namesAll(uniq).then(function (rows) {
      rows.forEach(function (r) { ids.forEach(function (k) { if (acc(k) === r.id) names[k] = { nick: r.nickname || 'Hráč', gold: r.badge === 'gold', skin: /^(kybl|hasal|vojck)$/.test(r.skin || '') ? r.skin : null, face: /^(tom|sajmon|kybl|samkooo)$/.test(r.face || '') ? r.face : null, albi: r.albi === true || r.badge === 'gold' }; }); });
      ids.forEach(function (id) { if (!names[id]) names[id] = { nick: 'Hráč', gold: false }; });
    }, function () { ids.forEach(function (id) { delete asked[id]; }); });
  }
  /* staré záznamy (hráč přestal posílat a server ho ještě neodhlásil) */
  M.prune = function () {
    var t = nowMs();
    for (var k in M.peers) if (t - M.peers[k].t > PEER_TTL) delete M.peers[k];
    return t - lastSent;
  };
  /* návrat do aplikace (mobil v pozadí uspí časovače): hned se připojit znovu */
  if (typeof document !== 'undefined' && document.addEventListener) document.addEventListener('visibilitychange', function () {
    if (document.visibilityState === 'visible' && want && M.status === 'error') { clearTimeout(retryT); retries = 0; connect(); }
  });
  M._reset = function () { M.stop(); names = {}; asked = {}; M.chat = []; chatIn = {}; lastChat = 0; shotIn = {}; lastShot = 0; cutIn = {}; lastCut = 0; };
})();
