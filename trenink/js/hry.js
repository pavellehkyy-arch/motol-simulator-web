// ---------- HRY: společný rám (menu ☰ › 🎮 Hry, pod Jízdou s boty) ----------
// Každá hra je vlastní soubor js/hry-<id>.js, který volá Hry.register({...}) (návod: .claude/skills/trenink-hra/SKILL.md).
// Rám dává: plátno přes celou obrazovku (3D se během hry nekreslí, jízda a kola v app.js běží dál), kachle W / km/h / ot/min / tep
// (km/h = rychlost ve hře), malá políčka hry vedle nich, ☰ menu Motol Trainingu (Režim ERG / simulace, watty −/+, ✕ Ukončit hru),
// výkon z trenažéru (bez trenažéru demo), akci (páčka Di2 kanál 3, ťuknutí, mezerník, šipka nahoru), okna a rekordy.
// Hra s lr:true místo akce dostane levé/pravé tlačítko (A.held('L'|'R')): půlky obrazovky, ← →, Di2 kanál 1+2 / 3+4.
window.Hry=(()=>{
  const H={on:false},GAMES=[];let G=null;
  const $=id=>document.getElementById(id);
  const clamp=(x,a,b)=>x<a?a:x>b?b:x;
  const rnd=(a,b)=>a+Math.random()*(b-a);

  // ---- vzhled: vrstva hry pod ☰ menu, v menu jen to, co ve hře dává smysl ----
  const css=document.createElement('style');css.textContent=
    '#hraL{position:fixed;inset:0;z-index:40;background:#0a1423;touch-action:none}#hraL canvas{position:absolute;inset:0;width:100%;height:100%}'+
    'body.hra #top{z-index:41}body.hra #menuBtn,body.hra #menu{z-index:45}body.hra #toast{z-index:46}'+
    'body.hra #latBox,body.hra #botsBtn,body.hra #hryBtn,body.hra #camBtn,body.hra #onlineBtn,body.hra #settingsBtn,body.hra #endBtn{display:none!important}'+
    '#hraEnd{display:none}body.hra #hraEnd{display:block}'+
    '#hraT{display:flex;flex-direction:column;gap:4px;justify-content:center}#hraT span{padding:2px 10px;font-size:15px;font-weight:700;white-space:nowrap;font-variant-numeric:tabular-nums}#hraT b{font-weight:900}'+
    '#hraO{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;background:rgba(5,10,20,.55);z-index:3}'+
    '#hraO{padding:92px 12px 8px;box-sizing:border-box}#hraO .card{text-align:center;max-height:100%;overflow:auto}'+
    '@media (max-height:520px){#hraO .card{padding:8px 16px}#hraO h1{font-size:21px;margin:0 0 2px}#hraO p{margin:4px 0;font-size:13px;line-height:1.3}#hraO .big{margin-top:6px;padding:8px}#hraO td{padding:3px 4px}#hraO table{margin:2px 0 4px}}'+
    '#hraO .big{margin-top:8px}#hraO table{width:100%;border-collapse:collapse;margin:6px 0 10px}#hraO td{padding:5px 4px;border-bottom:1px solid rgba(255,255,255,.12);text-align:left}#hraO td:last-child{text-align:right;font-weight:800}'+
    '#hry .game{display:flex;gap:12px;align-items:center;text-align:left;width:100%;margin:8px 0;padding:12px}#hry .game .ic{font-size:38px}#hry .game b{font-size:18px}#hry .game small{display:block;opacity:.8;font-weight:400;font-size:13px;margin-top:2px}';
  document.head.appendChild(css);
  const L=document.createElement('div');L.id='hraL';L.className='hide';
  L.innerHTML='<canvas></canvas><div id="hraO" class="hide"><div class="card panel" id="hraC"></div></div>';
  document.body.appendChild(L);
  const cv=L.querySelector('canvas'),ctx=cv.getContext('2d');
  const V={W:0,H:0,dpr:1};
  function size(){V.dpr=Math.min(2,devicePixelRatio||1);V.W=innerWidth;V.H=innerHeight;cv.width=Math.round(V.W*V.dpr);cv.height=Math.round(V.H*V.dpr);}
  addEventListener('resize',()=>{if(H.on)size();});
  // ✕ Ukončit hru: první položka menu ☰ (vidět jen ve hře)
  const endB=document.createElement('button');endB.id='hraEnd';endB.textContent='✕ Ukončit hru';$('menu').prepend(endB);
  const menuOpen=()=>!$('menu').classList.contains('hide');
  const closeMenu=()=>{if(menuOpen())$('menuBtn').click();};

  // ---- výkon: sledovaný jezdec z trenažéru; bez trenažéru v ERG nastavené watty, jinak posuvník demo, jinak 230 W ----
  function power(){const R=window.MT&&MT.S;if(!R)return 230;if(R.src==='trainer')return R.power||0;if(MT.CFG.mode==='erg')return R.p.erg;return R.demoP>0?R.demoP:230;}
  const isDemo=()=>{const R=window.MT&&MT.S;return !R||R.src!=='trainer';};
  let pS=0;   // vyhlazený výkon (≈ 0,4 s)

  // ---- kachle: W / ot/min / tep plní app.js, km/h (a v demu W) přepisuje rám každým snímkem hodnotou ze hry ----
  const TILES=document.createElement('div');TILES.id='hraT';
  const setT=(id,t)=>{const e=$(id);if(e&&e.textContent!==t)e.textContent=t;};
  function chipsBuild(){TILES.innerHTML=(G.chips||[]).map((c,i)=>'<span class="panel">'+(c.pre||'')+'<b id="hraT'+i+'"'+(c.col?' style="color:'+c.col+'"':'')+'>0</b>'+(c.post||'')+'</span>').join('');
    TILES.classList.toggle('hide',!(G.chips&&G.chips.length));}
  function tiles(){if(!G)return;setT('spd',(G.kmh?G.kmh():0).toFixed(1));if(isDemo())setT('pw',String(Math.round(pS)));
    const v=G.chipVals?G.chipVals():[];v.forEach((x,i)=>setT('hraT'+i,String(x)));}

  // ---- okno přes hru: html s tlačítky data-a, handlers {jméno: funkce}; 'back' = zpět na dráhu ----
  let ovT=0;
  function overlay(html,handlers){ovT=performance.now();$('hraC').innerHTML=html;$('hraO').classList.remove('hide');
    $('hraC').querySelectorAll('[data-a]').forEach(b=>{b.onclick=e=>{e.stopPropagation();const a=b.dataset.a,f=handlers&&handlers[a];if(f)f();else if(a==='back')H.stop();};});}
  const hideOverlay=()=>$('hraO').classList.add('hide');
  const overlayOn=()=>!$('hraO').classList.contains('hide');
  // rekord hry (jen v tomhle zařízení): best(id) přečte, best(id,hodnota) uloží, když je větší
  function best(id,val){const k='motol_hra_'+id;let b=0;try{b=+localStorage.getItem(k)||0;}catch(e){}
    if(val!=null&&val>b){try{localStorage.setItem(k,String(val));}catch(e){}return {best:val,isNew:true};}return {best:b,isNew:false};}
  // malá cedulka na plátně (hlášky hry pod kachlemi, y ≈ 100)
  function pill(x,y,txt,col,big){ctx.font='800 '+(big?22:16)+'px system-ui';const w=ctx.measureText(txt).width+20,h=big?36:28;
    ctx.fillStyle='rgba(10,20,35,.72)';ctx.beginPath();ctx.roundRect?ctx.roundRect(x,y,w,h,10):ctx.rect(x,y,w,h);ctx.fill();ctx.fillStyle=col||'#fff';ctx.textAlign='left';ctx.fillText(txt,x+10,y+h*0.7);return w;}
  H.api={ctx,cv,V,clamp,rnd,power,isDemo,P:()=>pS,held:s=>IN[s].size>0,overlay,hideOverlay,overlayOn,best,pill,stop:()=>H.stop(),
    ergNote:()=>'ERG zapneš a watty nastavíš v menu ☰ (nebo klávesy + / −).'};

  // ---- smyčka ----
  let raf=0,last=0;
  function frame(now){if(!H.on)return;raf=requestAnimationFrame(frame);const dt=Math.min(0.05,(now-last)/1000);last=now;
    pS+=(power()-pS)*Math.min(1,dt*2.5);
    G.frame(dt);tiles();}

  // ---- vstup: akce hry (u Pelotonové vlny skok); app.js posílá páčku Di2 kanál 3 a klávesy sem ----
  H.action=()=>{if(!H.on||!G)return;if(overlayOn()){if(performance.now()-ovT<1200)return;const b=$('hraC').querySelector('.primary');if(b)b.click();return;}if(G.action)G.action();};   // v okně = hlavní tlačítko (Jet / Znovu)
  H.jump=H.action;
  // ---- levé / pravé tlačítko (hry s lr:true, jako na mobilu): levá / pravá půlka obrazovky, šipky ← → (A/D), páčky Di2 kanál 1+2 = levé, 3+4 = pravé.
  // Hra se jen ptá A.held('L'|'R'). Zdroje se sčítají (dotyk, klávesa, páčka), puštění jednoho nepustí ostatní.
  const IN={L:new Set(),R:new Set()},PT=new Map(),DT={};
  const press=(s,src)=>IN[s].add(src),release=(s,src)=>IN[s].delete(src);
  function inClear(){IN.L.clear();IN.R.clear();PT.clear();for(const k in DT)clearTimeout(DT[k]);}
  const lr=()=>H.on&&G&&G.lr&&!overlayOn();
  // Di2: krátký stisk přijde až po puštění → krátký impuls 0,35 s; dlouhý/držení = drží do puštění
  H.di2=(ch,a)=>{if(!H.on||!G)return;const tap=a==='short'||a==='long',s=ch<=2?'L':'R',src='d'+ch;
    if(a==='release'){clearTimeout(DT[ch]);release(s,src);return;}   // puštění vždy, ať se držení nezasekne
    if(!G.lr||overlayOn()){if((ch===3||(G.lr&&ch===4))&&tap)H.action();return;}
    if(a==='short'){press(s,src);clearTimeout(DT[ch]);DT[ch]=setTimeout(()=>release(s,src),350);}
    else if(a==='long'||a==='hold'){clearTimeout(DT[ch]);press(s,src);}};
  cv.addEventListener('pointerdown',e=>{e.preventDefault();const f=document.activeElement;if(f&&f.blur&&f!==document.body)f.blur();if(menuOpen()){closeMenu();return;}
    if(lr()){const s=e.clientX<V.W/2?'L':'R';PT.set(e.pointerId,s);press(s,'p'+e.pointerId);try{cv.setPointerCapture(e.pointerId);}catch(_){}}else H.action();});
  const ptUp=e=>{const s=PT.get(e.pointerId);if(s){PT.delete(e.pointerId);release(s,'p'+e.pointerId);}};
  ['pointerup','pointercancel','lostpointercapture'].forEach(t=>cv.addEventListener(t,ptUp));
  const keySide=k=>k==='ArrowLeft'||k==='a'||k==='A'?'L':k==='ArrowRight'||k==='d'||k==='D'?'R':'';
  addEventListener('keyup',e=>{if(!H.on)return;const s=keySide(e.key);if(s)release(s,'k'+e.key.toLowerCase());});
  addEventListener('blur',inClear);
  H.quit=()=>{closeMenu();if(!(G&&G.quit&&G.quit()))H.stop();};   // hra může místo konce ukázat výsledky (quit vrátí true)
  endB.onclick=H.quit;
  H.key=e=>{const k=e.key;
    if(G&&G.lr&&keySide(k)&&!overlayOn()){press(keySide(k),'k'+k.toLowerCase());e.preventDefault();}
    else if(k===' '||k==='ArrowUp'||k==='w'||k==='W'||k==='PageUp'||k==='Enter'){H.action();e.preventDefault();}
    else if(k==='+'||k==='-'){const b=$(k==='+'?'ergPlus':'ergMinus');if(b&&window.MT&&MT.CFG.mode==='erg')b.click();e.preventDefault();}
    else if(k==='Escape'){if(menuOpen())closeMenu();else H.quit();}
    else if(G&&G.key)G.key(e);};

  // ---- start/stop, seznam her ----
  H.register=g=>{GAMES.push(g);if(g.init)g.init(H.api);};
  H.play=id=>{const g=GAMES.find(x=>x.id===id);if(!g)return;$('hry').classList.add('hide');if(window.MT&&MT.Bots&&MT.Bots.mode)MT.Bots.stop(true);
    G=g;H.on=true;size();L.classList.remove('hide');document.body.classList.add('hra');closeMenu();chipsBuild();$('top').appendChild(TILES);
    pS=power();last=performance.now();inClear();g.start();cancelAnimationFrame(raf);raf=requestAnimationFrame(frame);};
  H.stop=()=>{inClear();if(G&&G.stopped)G.stopped();H.on=false;G=null;document.body.classList.remove('hra');TILES.remove();cancelAnimationFrame(raf);closeMenu();L.classList.add('hide');hideOverlay();};
  H.open=()=>{$('hryBody').innerHTML=GAMES.map(g=>{const b=g.bestTxt?g.bestTxt():'';return '<button class="game" data-g="'+g.id+'"><span class="ic">'+g.ic+'</span><span><b>'+g.name+'</b><small>'+g.txt+(b?' '+b:'')+'</small></span></button>';}).join('')+
    '<p class="st">Ve hře jsou nahoře watty, rychlost, otáčky a tep. ERG zapneš v menu ☰.</p>';$('hry').classList.remove('hide');};
  $('hryBody').addEventListener('click',e=>{const b=e.target.closest('[data-g]');if(b)H.play(b.dataset.g);});
  $('hryClose').onclick=()=>$('hry').classList.add('hide');
  H.game=()=>G;   // ladění: MT.Hry.game().state()
  return H;})();
