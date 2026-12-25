// Motol Training – jízda na Velodromu Praha-Motol s chytrým trenažérem.
// Fyzika: výkon z trenažéru → virtuální rychlost (valivý odpor dřeva + odpor vzduchu + výška v klopení).
// Víc jezdců na jednom zařízení: každý jezdec má svůj trenažér, pás a páčky Di2, svou hmotnost a FTP.
(function(){
'use strict';
const V=window.VELO,{THREE,scene,camera,renderer,frameAt,surf,L0,TW,SF,clamp,deg}=V;
const $=id=>document.getElementById(id);
const esc=s=>String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));

// ---------- dresy (týmy ze simulátoru) ----------
const TEAMS=[
  {id:'wc',n:'Mistr světa',col:'#c6ff1a'},{id:'sparta',n:'Praha 2 (vínová)',col:'#b8323f'},{id:'favorit',n:'Brno (červená)',col:'#e03a3a'},
  {id:'pardus',n:'Prostějov (modrá)',col:'#3b6fd8'},{id:'dukla',n:'Praha (černá)',col:'#f2c230'},{id:'germany',n:'Německo',col:'#ffce00'}];
const teamOf=id=>TEAMS.find(t=>t.id===id)||TEAMS[0];
const SKINS=[0xe0ad85,0xd9a37c,0xf0c29a,0xb07a52],HAIRS=[0x3b2a1c,0x1b1b1b,0x8a5a2b,0xc9a36b];
const MAX_RIDERS=4;

// ---------- nastavení (pamatuje se v prohlížeči) ----------
const DEF={cda:0.24,mode:'sim',riders:null,latV:2};   // latV = rychlost nahoru/dolů po dráze (m/s), volí se v menu ☰
let CFG=Object.assign({},DEF);
try{Object.assign(CFG,JSON.parse(localStorage.getItem('motolTraining')||'{}'));}catch(e){}
// starší verze měla jen jednoho jezdce: mass, ftp, erg přímo v nastavení
if(!Array.isArray(CFG.riders)||!CFG.riders.length)CFG.riders=[{name:'Já',team:'wc',mass:CFG.mass||75,ftp:CFG.ftp||250,erg:CFG.erg||180}];
const saveCfg=()=>{try{localStorage.setItem('motolTraining',JSON.stringify(CFG));}catch(e){}};
const newProfile=i=>{const used=CFG.riders.map(p=>p.team),t=TEAMS.find(t=>!used.includes(t.id))||TEAMS[i%TEAMS.length];
  return {name:'Jezdec '+(i+1),team:t.id,mass:75,ftp:250,erg:180};};

const G=9.81,RHO=1.2,CRR=0.0025,BIKE=8;   // hala: vzduch 20 °C, dřevěná dráha, kolo 8 kg
const LINES=[{w:0.2,n:'černá čára'},{w:0.9,n:'sprinterská'},{w:1.9,n:'stayerská (modrá)'},{w:3.2,n:'nahoře'},{w:4.3,n:'u mantinelu'}];
const HOLD_V=0.9;   // m/s do strany při držení tlačítka
// páčky bez zpoždění: Di2 hlásí krátký stisk až po puštění a dlouhý až po prahu držení – první LAT_BOOST_T s po stisku jede jezdec do strany LAT_BOOST× rychleji, ať ztrátu dožene
const LAT_BOOST=1.8,LAT_BOOST_T=0.4,di2Log=[];   // di2Log = posledních 40 událostí páček s časem (ladění: MT.di2Log)
const latNow=(R,lv,dt)=>{if(!(R.boostT>0))return lv;R.boostT-=dt;return lv*LAT_BOOST;};
const nearestLine=w=>{let b=0;LINES.forEach((L,k)=>{if(Math.abs(L.w-w)<Math.abs(LINES[b].w-w))b=k;});return b;};
const START_S=SF+L0-8;

// ---------- jezdci ----------
const riders=[];let focus=0;
const R0=()=>riders[focus];
function makeModel(R){const p=R.p;
  if(R.model)dropModel(R.model);
  R.model=V.makeRider({team:p.team,num:R.i+1,discR:true,discF:true,aero:false,shoe:0xffffff,skin:SKINS[R.i%4],hair:HAIRS[R.i%4]});V.shadowify(R.model.g);R.modelTeam=p.team;}
function addRider(p){const i=riders.length;
  const R={i,p,trainer:new BLE.Trainer(),hrm:new BLE.HeartRate(),core:new BLE.CoreTemp(),coreT:null,hsi:null,coreAt:0,coreMax:null,hsiMax:null,hsiZt:[0,0,0,0],di2:new BLE.Di2(),
    src:null,demoP:0,power:0,cadence:0,hr:null,lastData:0,
    v:0,s:START_S-i*3,w:LINES[0].w,wWant:LINES[0].w,hold:0,line:0,dist:0,time:0,energyJ:0,maxP:0,laps:[],lapStart:null,lapIdx:null,crank:0,draft:false,gradeNow:0,
    lean:{v:0},lastSim:0,lastGrade:0,st:{tr:'nepřipojen',hr:'nepřipojen',core:'nepřipojen',di2:'nepřipojeny'},model:null};
  makeModel(R);R.trainer.readOnly=!!p.ro;
  R.trainer.onData=d=>{if(d.power!=null)R.power=Math.max(0,d.power);if(d.cadence!=null)R.cadence=d.cadence;if(d.hr)R.hr=d.hr;R.lastData=performance.now();R.src='trainer';};
  R.trainer.onStatus=s=>{R.st.tr=R.trainer.name+': '+s+(R.trainer.kind?' ('+R.trainer.kind+(R.trainer.controlled?', řízení odporu':R.trainer.readOnly?', jen čtení – odpor řídí jiné zařízení':', jen čtení'+(R.trainer.ctrlErr?' – '+R.trainer.ctrlErr:R.trainer.kind==='FTMS'?' – čekám na řízení':''))+')':'');
    // Tacx NEO Bike: páčky jsou na kole, chodí po stejném spojení – řádek Páčky to řekne, ať uživatel nehledá Di2
    const di2On=R.di2.device&&R.di2.device.gatt&&R.di2.device.gatt.connected;
    if(!di2On)R.st.di2=R.trainer.levers?'na kole ('+R.trainer.name+')':'nepřipojeny';
    setupStatus(R);refreshButtons();};
  R.trainer.onLog=s=>toast(nameOf(R)+s);
  R.hrm.onHr=h=>{R.hr=h;R.hrAt=performance.now();};R.hrm.onStatus=s=>{R.st.hr=s;setupStatus(R);};
  // CORE: tělesná teplota a Heat Strain Index – jen lokálně, nikam se neposílá (zdravotní údaj)
  R.core.onData=d=>{
    if(d.hr&&!(performance.now()-(R.hrAt||-1e9)<5000)){R.hr=d.hr;if(!R.hrCore){R.hrCore=1;R.st.hr='tep přes CORE';setupStatus(R);}}   // pás spárovaný s CORE: tep posílá CORE (pás se k druhému zařízení často nepřipojí)
    if(d.core==null||d.core<=30||d.core>=45){R.coreT=null;R.hsi=null;return;}   // bez kontaktu se senzorem: „–“, ne stará hodnota
    R.coreT=d.core;R.coreMax=Math.max(R.coreMax||0,d.core);R.coreAt=performance.now();
    if(d.hsi!=null&&d.hsi<=25.4){R.hsi=d.hsi;R.hsiMax=Math.max(R.hsiMax||0,d.hsi);}else R.hsi=null;};
  R.core.onStatus=s=>{R.st.core=s;if(s==='odpojeno'&&R.hrCore){R.hrCore=0;if(!(performance.now()-(R.hrAt||-1e9)<5000)){R.hr=null;R.st.hr='nepřipojen';}}setupStatus(R);};
  // páčky Di2 (D-FLY v E-Tube): 2 = dolů, 4 = nahoru, 3 = střídání ve skupině / hodit parťáka v Madisonu, 1 = nechat se hodit v Madisonu
  R.di2.onStatus=s=>{R.st.di2=R.di2.name+': '+s;setupStatus(R);};
  R.di2.onButton=ev=>leverBtn(R,ev,'di2');
  R.di2.onGear=g=>leverGear(R,g,R.di2.name,'di2');
  // páčky na kole (Tacx NEO Bike) posílají stejné události jako Di2
  R.trainer.onButton=ev=>leverBtn(R,ev,'kolo');
  R.trainer.onGear=g=>leverGear(R,g,R.trainer.name,'kolo');
  riders.push(R);return R;}
// kanál 2/4: krátký stisk = o čáru níž/výš, držení = plynule jedu dolů/nahoru, puštění = stop
function leverBtn(R,ev,src){di2Log.push({t:Math.round(performance.now()),ch:ev.ch,a:ev.action,src});if(di2Log.length>40)di2Log.shift();
  if(window.Hry&&Hry.on){Hry.di2(ev.ch,ev.action);if(ev.action==='release'&&R.hold)holdMove(R,0);return;}   // ve hře: kanál 3 = akce hry (skok); hry s levým/pravým tlačítkem: 1+2 = levé, 3+4 = pravé
  if(ev.ch===1||ev.ch===3){if(ev.action==='short'||ev.action==='long')Bots.dfly(R,ev.ch);return;}
  const d=ev.ch===2?-1:ev.ch===4?1:0;if(!d)return;
  if(ev.action==='short')setLine(R,d);
  else if(ev.action==='long'||ev.action==='hold')holdMove(R,d);
  else if(R.hold===d)holdMove(R,0);}
// skutečné přeřazení: vyšší číslo převodníku/pastorku = těžší převod
// předchozí převod se pamatuje zvlášť pro Di2 a pro kolo – se dvěma zdroji naráz by se čísla
// prolínala a vznikl by falešný hod
function leverGear(R,g,nm,src){R.gears=R.gears||{};const pg=R.gears[src||'di2'];R.gears[src||'di2']=g;R.gear=g;
  if(pg){const h=(g.front-pg.front)||(g.rear-pg.rear);if(h&&!(window.Hry&&Hry.on))Bots.shift(R,h>0?1:-1);}
  R.st.di2=nm+': připojeno, převod '+g.front+' × '+g.rear+(g.rears?'/'+g.rears:'');setupStatus(R);}
function removeRider(i){const R=riders[i];if(!R||riders.length<2)return;if(Bots.mode)Bots.stop();
  try{R.trainer.disconnect();}catch(e){}try{R.hrm.disconnect();}catch(e){}try{R.core.disconnect();}catch(e){}try{R.di2.disconnect&&R.di2.disconnect();}catch(e){}
  dropModel(R.model);riders.splice(i,1);CFG.riders.splice(i,1);saveCfg();
  riders.forEach((r,k)=>r.i=k);if(focus>=riders.length)focus=riders.length-1;}
const nameOf=R=>riders.length>1?R.p.name+': ':'';
const colOf=R=>teamOf(R.p.team).col;
// divák (trenink/?sledovat=<místnost>&u=<účet>, nastavuje zámek v index.html): jezdec 0 = sledovaný člověk, nic se neukládá
const SPEC=window.MT_SPEC||null;
if(SPEC)addRider({name:'…',team:'wc',mass:75,ftp:250,erg:180});else CFG.riders.slice(0,MAX_RIDERS).forEach(addRider);

// ---------- modely ----------
const anim=new Map();
function animate(M,dt,v,P,cad,crank,ftp){let A=anim.get(M);if(!A)anim.set(M,A={st:0,su:0,sp:0,br:0});
  const e=clamp(P/ftp,0,2.2);
  const stT=(P>2.2*ftp||(v<4&&P>150))?1:0;A.st+=(stT-A.st)*Math.min(1,dt*(stT>A.st?6:3));
  const suT=(e<0.3&&v<8)?1:0;A.su+=(suT-A.su)*Math.min(1,dt*1.5);
  const spT=clamp((e-0.95)/0.45,0,1);A.sp+=(spT-A.sp)*Math.min(1,dt*3);
  A.br+=dt*(1.5+2.2*Math.min(e,1.6));
  V.poseRider(M,crank,A.st,A.su*(1-A.st),A.sp*(1-A.st)*(1-A.su),Math.sin(A.br),0,e,0);}
const _p=new THREE.Vector3();
function place(M,s,w,v,dt,leanRef){const f=frameAt(s),heading=Math.atan2(f.fx,f.fz),k=f.k,b=f.b,hc=w*Math.cos(b);
  surf(s,w,_p);M.g.position.copy(_p);M.g.rotation.y=heading;M.g.rotation.x=0;
  const keff=k/(1+k*hc),tgt=-Math.atan(v*v*keff/G)-Math.sin(b)*0.15;leanRef.v+=(tgt-leanRef.v)*Math.min(1,dt*5);M.g.rotation.z=leanRef.v;
  for(const wh of M.wheels)wh.rotation.x+=v/0.34*dt;}

// délka dráhy na dané čáře: ds_čára = ds_vnitřní hrana · (1 + k·hc)
function stretch(s,w){const f=frameAt(s);return 1+f.k*w*Math.cos(f.b);}
// výška v klopení
const heightAt=(s,w)=>V.surfY(s,w);

// ---------- Bluetooth ----------
// srozumitelná hláška z chyby Web Bluetooth; null = uživatel jen zavřel výběr zařízení
function bleError(e){const m=(e&&e.message!=null?String(e.message):String(e)).trim(),name=e&&e.name;
  const where=e&&e.step?' (krok: '+e.step+')':'';
  if((name==='NotFoundError'||name==='AbortError')&&/cancel|chooser|zru/i.test(m))return null;
  if(/adapter not available|Bluetooth adapter|powered off|unsupported|unauthori/i.test(m))return 'Bluetooth je vypnutý nebo ho prohlížeč nesmí používat. Zapni Bluetooth a na iPhonu povol Bluefy v Nastavení → Soukromí → Bluetooth.';
  if(name==='SecurityError')return 'Prohlížeč Bluetooth nepovolil: stránka musí běžet přes HTTPS (nebo localhost) a ne ve vloženém okně.';
  if(name==='NotAllowedError')return 'Prohlížeč přístup k Bluetooth zakázal. Povol ho v nastavení webu (ikona zámku vedle adresy).';
  if(name==='NotFoundError')return 'Trenažér se nenašel'+where+'. Je zapnutý (zatoč klikami) a odpojený z jiných aplikací (Zwift, Tacx, Garmin)?';
  if(name==='NetworkError')return 'Spojení se nepodařilo'+where+'. Je trenažér zapnutý a odpojený z jiných aplikací (Zwift, Tacx, Garmin)?';
  // Bluefy hlásí jen číslo: dej aspoň krok a radu
  if(/^-?\d+$/.test(m))return 'Bluetooth hlásí kód '+m+where+'. Zatoč klikami, odpoj trenažér ze Zwiftu/Tacx/Garminu a ťukni na Připojit znovu (ukážou se všechna zařízení, vyber Tacx).';
  return m+where;}
async function connectTrainer(R){R.st.tr='hledám…';setupStatus(R);
  try{await R.trainer.connect();R.src='trainer';applyResistance(R,true);if(riders.length===1)startRide();}
  catch(e){console.warn('Trenažér:',e);const m=bleError(e);R.st.tr=m?'chyba – '+m:'nepřipojen';setupStatus(R);if(m)toast(nameOf(R)+m);}}
async function connectDi2(R){R.st.di2='hledám…';setupStatus(R);
  try{await R.di2.connect();}
  catch(e){console.warn('Di2:',e);const m=bleError(e);R.st.di2=m?'chyba – '+m:'nepřipojeny';setupStatus(R);if(m)toast(nameOf(R)+m);}}
async function connectCore(R){R.st.core='hledám…';setupStatus(R);
  try{await R.core.connect();}
  catch(e){console.warn('CORE:',e);const m=bleError(e);R.st.core=m?'chyba – '+m:'nepřipojen';setupStatus(R);if(m)toast(nameOf(R)+m);}}
async function connectHr(R){R.st.hr='hledám…';setupStatus(R);
  try{await R.hrm.connect();}
  catch(e){console.warn('Pás:',e);const m=bleError(e);R.st.hr=R.hrCore?'tep přes CORE':m?'chyba – '+m:'nepřipojen';setupStatus(R);
    if(m)toast(nameOf(R)+m+(R.core.device&&R.core.device.gatt.connected&&!R.hrCore?' Pás je asi spárovaný s CORE – spáruj ho v aplikaci CORE, tep pak pošle CORE.':''));}}

// odpor: ERG drží watty jezdce; simulace posílá „sklon“ při změně výšky v klopení
// ERG cíl se posílá znovu každých ERG_EVERY ms: trenažér ho po výpadku nebo převzetí řízení jinou aplikací zapomene
const ERG_EVERY=4000;
function applyResistance(R,force){if(!R.trainer.controlled)return;
  const now=performance.now();
  const bt=Bots.mode&&R===riders[0]?Bots.target():null,erg=bt!=null?bt:CFG.mode==='erg'?R.p.erg:null;   // mince: Bots.target() = null → vlastní režim
  if(erg!=null){if(force||erg!==R.lastErg||now-(R.lastErgAt||0)>ERG_EVERY){R.lastErg=erg;R.lastErgAt=now;R.trainer.setTargetPower(erg);}return;}
  R.lastErg=null;
  const grade=R.gradeNow||0;
  if(force||Math.abs(grade-R.lastGrade)>0.3||now-R.lastSim>5000){R.lastSim=now;R.lastGrade=grade;
    R.trainer.setSimulation({grade,crr:CRR,cw:0.5*RHO*effCda(R),wind:0});}}
const effCda=R=>CFG.cda*(R.draft?0.67:1);

// ---------- simulace ----------
// závětří: někdo 0,3–2,5 m před tebou a do 0,6 m stranou (ostatní jezdci, boti, online)
function others(R){const o=riders.filter(X=>X!==R);for(const B of Bots.list)o.push(B);for(const X of net.values())if(X.ok)o.push(X);for(const X of netX.values())if(X.s!=null)o.push(X);return o;}
function inDraft(R){const ahead=[];for(const X of others(R))ahead.push([X.s,X.w]);
  for(const [s,w] of ahead){const gap=((s-R.s)%L0+L0)%L0;if(gap>0.3&&gap<2.5&&Math.abs(R.w-w)<0.6)return true;}return false;}
function readPower(R){const live=R.src==='trainer'&&performance.now()-R.lastData<3000;
  if(R.src!=='trainer'){R.power=R.demoP;R.cadence=R.demoP>0?85+R.demoP/40:0;}
  else if(!live){R.power=0;R.cadence=0;}
  return R.power;}
// čas, energie, vzdálenost, kola a kliky (společné pro volnou jízdu i jízdu ve skupině)
function tally(R,dt,ds){const P=R.power;
  if(R.v>0.5||P>0){R.time+=dt;R.energyJ+=P*dt;R.maxP=Math.max(R.maxP,P);
    if(R.hsi!=null&&performance.now()-R.coreAt<CORE_STALE)R.hsiZt[heatZone(R.hsi)-1]+=dt;}
  R.dist+=ds;
  const lapIdx=Math.floor((R.s-SF)/L0);
  if(R.lapIdx==null)R.lapIdx=lapIdx;
  if(lapIdx>R.lapIdx){R.lapIdx=lapIdx;if(R.lapStart!=null){const t=R.time-R.lapStart;R.laps.push(t);}R.lapStart=R.time;drawBoard();}
  R.crank+=R.cadence/60*2*Math.PI*dt;}
function stepRider(R,dt,draft){
  const P=readPower(R),m=R.p.mass+BIKE;
  // změna čáry – plynule, 0,9 m/s do strany
  // kdo dojede jezdce před sebou na stejné čáře, objede ho zvenku (jezdci nejedou skrz sebe)
  const lv=latNow(R,Bots.latV(R),dt);
  if(R.hold){R.wWant=clamp(R.wWant+R.hold*HOLD_V*(lv/0.9)*dt,LINES[0].w,LINES[LINES.length-1].w);R.line=nearestLine(R.wWant);}
  let wT=R.wWant;
  const oth=others(R);for(let k=0;k<2;k++)for(const X of oth){let g=((X.s-R.s)%L0+L0)%L0;if(g>L0/2)g-=L0;
    if(g>=0&&Math.abs(X.w-wT)<0.7&&(g<1.7||(g<1.95&&R.v>X.v+0.05)))wT=Math.min(TW-0.4,Math.max(wT,X.w+0.75));}
  const dw=clamp(wT-R.w,-lv*dt,lv*dt);
  const h0=heightAt(R.s,R.w);
  R.draft=draft;
  // energie: E_k += (P − odpory·v)·dt − m·g·Δh
  let Ek=0.5*m*R.v*R.v;
  const Fres=CRR*m*G+0.5*RHO*effCda(R)*R.v*R.v;
  Ek+=(P-Fres*R.v)*dt;
  R.w+=dw;
  const ds=R.v*dt;R.s+=ds/stretch(R.s,R.w);
  const h1=heightAt(R.s,R.w);Ek-=m*G*(h1-h0);
  R.v=Math.sqrt(Math.max(0,2*Ek/m));if(R.v<0.05&&P<=0)R.v=0;
  R.gradeNow=ds>0.01?clamp((h1-h0)/ds*100,-20,20):0;
  tally(R,dt,ds);
  applyResistance(R,false);}
function step(dt){
  if(Bots.mode==='group'&&Bots.inGroup()){Bots.step(dt);return;}   // ve skupině jede jezdec ve vláčku, viz Bots
  const d=riders.map(inDraft);riders.forEach((R,k)=>stepRider(R,dt,d[k]));
  Bots.step(dt);}
const leader=()=>riders.reduce((a,b)=>b.s>a.s?b:a);
function drawBoard(){V.drawLapBoard(SPEC&&riders[0].lapsN!=null?riders[0].lapsN:Math.max(...riders.map(r=>r.laps.length)));}

// ---------- kamera ----------
// z kola (první osoba): oči jezdce nad řídítky v souřadnicích modelu (jako v simulátoru), kam se dívá, bez zvětšení FOV – jinak se do obrazu tlačí obří stehna
const FP={y:1.52,z:0.44,ly:1.05,lz:9,fov:0};
let camMode=SPEC?4:0;const CAMS=['za jezdcem','z kola','televize','z výšky','od bariéry'];
const camPos=new THREE.Vector3(),camLook=new THREE.Vector3(),_t=new THREE.Vector3(),_l=new THREE.Vector3(),_u=new THREE.Vector3(),camUp=new THREE.Vector3(0,1,0);let camInit=false;
// televize a pohled z výšky sledují střed skupiny (když je jezdců víc a jsou blízko u sebe)
function groupS(){const F=R0();if(riders.length<2)return F.s;let lo=F.s,hi=F.s;
  for(const X of riders){const d=X.s-F.s;if(Math.abs(d)<40){lo=Math.min(lo,X.s);hi=Math.max(hi,X.s);}}return (lo+hi)/2;}
function cameraUpdate(dt){let kk=6;const R=R0();
  if(camMode===0){let f=frameAt(R.s-4.6),b=f.b;surf(R.s-4.6,R.w,_t);_t.x+=-f.nx*Math.sin(b)*2.3;_t.y+=Math.cos(b)*2.3;_t.z+=-f.nz*Math.sin(b)*2.3;
    f=frameAt(R.s+6);b=f.b;surf(R.s+6,R.w,_l);_l.x+=-f.nx*Math.sin(b)*0.5;_l.y+=Math.cos(b)*0.5;_l.z+=-f.nz*Math.sin(b)*0.5;
    f=frameAt(R.s);_u.set(-f.nx*Math.sin(f.b)*0.5,1,-f.nz*Math.sin(f.b)*0.5).normalize();}
  else if(camMode===1){kk=25;const g=R.model.g;g.updateMatrixWorld();_t.set(0,FP.y,FP.z);g.localToWorld(_t);_l.set(0,FP.ly,FP.lz);g.localToWorld(_l);
    _u.set(0,1,0).applyQuaternion(g.quaternion);}
  else if(camMode===2){kk=3;surf(groupS(),R.w,_l);_l.y+=1;_t.set(_l.x*0.25,V.FLOOR_Y+2.2,_l.z*0.25);_u.set(0,1,0);}
  else if(camMode===3){kk=2;surf(groupS(),R.w,_l);_t.set(_l.x*0.55,14,_l.z*0.55+0.01);_u.set(0,1,0);}
  else{barrCam(R,dt);}
  if(camMode!==4){
    if(!camInit){camPos.copy(_t);camLook.copy(_l);camUp.copy(_u);camInit=true;}
    const a=1-Math.exp(-kk*dt);camPos.lerp(_t,a);camLook.lerp(_l,Math.min(1,a*1.6));camUp.lerp(_u,a).normalize();
    camera.position.copy(camPos);camera.up.copy(camUp);camera.lookAt(camLook);}
  for(const X of riders)X.model.body.visible=!(camMode===1&&X===R);
  let fv=camera.userData.baseFov+(camMode===1?FP.fov:0)+clamp((R.v-10)*0.35,0,9);
  if(camMode===4)fv=clamp(2*Math.atan(4.2/Math.max(1,BC.d))*180/Math.PI,14,camera.userData.baseFov);   /* od bariéry: přiblížení podle vzdálenosti (rychle, ať jezdec při průjezdu nevyjede ze záběru) */
  if(Math.abs(camera.fov-fv)>0.05){camera.fov+=(fv-camera.fov)*Math.min(1,dt*(camMode===4?5:2));camera.updateProjectionMatrix();}}
// od bariéry: oko stojí na mantinelu za cílem a otáčí se za jezdcem (úhel, ne bod – při průjezdu blízko kamery se jinak záběr ztrácel)
const BC={yaw:0,pitch:0,d:20},_e=new THREE.Vector3();
function barrCam(R,dt){const s0=SF+4,f=frameAt(s0);surf(s0,TW,_e);_e.x+=f.nx*0.35;_e.z+=f.nz*0.35;_e.y+=1.7;
  const p=R.model.g.position,dx=p.x-_e.x,dz=p.z-_e.z,dy=p.y+0.9-_e.y,hd=Math.hypot(dx,dz);BC.d=Math.hypot(hd,dy);
  const yw=Math.atan2(dx,dz),pt=clamp(Math.atan2(-dy,hd),-0.6,1.3);
  if(!camInit){BC.yaw=yw;BC.pitch=pt;camInit=true;}
  const k=1-Math.exp(-dt*7);let dY=yw-BC.yaw;dY=Math.atan2(Math.sin(dY),Math.cos(dY));BC.yaw+=dY*k;BC.pitch+=(pt-BC.pitch)*k;
  const cp=Math.cos(BC.pitch);camLook.set(_e.x+Math.sin(BC.yaw)*cp,_e.y-Math.sin(BC.pitch),_e.z+Math.cos(BC.yaw)*cp);
  camPos.copy(_e);camUp.set(0,1,0);camera.position.copy(_e);camera.up.set(0,1,0);camera.lookAt(camLook);}

// ---------- HUD ----------
const fmt=t=>{t=Math.max(0,t);const m=Math.floor(t/60),s=t-m*60;return m+':'+(s<10?'0':'')+s.toFixed(1);};
const fmtH=t=>{t=Math.floor(t);const h=Math.floor(t/3600),m=Math.floor(t/60)%60,s=t%60;return (h?h+':'+String(m).padStart(2,'0'):m)+':'+String(s).padStart(2,'0');};
// tepelné zóny CORE podle HSI: 1 = 0–0,9, 2 = 1–2,9, 3 = 3–6,9 (trénink v teple), 4 = 7+ (riziko)
const HEAT_COL=['#3b82f6','#22c55e','#f97316','#ef4444'],heatZone=h=>h<1?1:h<3?2:h<7?3:4,CORE_STALE=30000;
const zoneCol=z=>z<0.55?'#9aa0a6':z<0.75?'#3b82f6':z<0.9?'#22c55e':z<1.05?'#eab308':z<1.2?'#f97316':'#ef4444';
let hudT=0;
function hud(dt){for(const X of riders)X.pAvg3=(X.pAvg3||0)+(X.power-(X.pAvg3||0))*Math.min(1,dt/1.5);
  hudT-=dt;if(hudT>0)return;hudT=0.2;const S=R0();
  $('pw').textContent=Math.round(S.pAvg3);
  $('spd').textContent=(S.v*3.6).toFixed(1);   // kachle km/h je vidět jen ve hrách (body.hra)
  $('cad').textContent=Math.round(S.cadence);
  $('hr').textContent=S.hr?S.hr:'–';$('hrBox').classList.toggle('hide',!!SPEC&&!S.hr);   // tep nahoře vždy (bez pásu „–“), divák ho nedostává
  {const live=S.coreAt&&performance.now()-S.coreAt<CORE_STALE,t=live?S.coreT:null,h=live?S.hsi:null;   // CORE: bez dat 30 s = „–“
   $('core').textContent=t!=null?t.toFixed(1).replace('.',','):'–';
   const z=h!=null?heatZone(h):0;$('hsi').textContent=h!=null?h.toFixed(1).replace('.',','):'–';$('hsiZ').textContent=z?'HSI · zóna '+z:'HSI';
   const B=$('hsiBox');B.style.background=z?HEAT_COL[z-1]:'';B.style.color=z?'#fff':'';}
  $('dist').textContent=(S.dist/1000).toFixed(2);
  $('time').textContent=fmtH(S.time);
  $('lapN').textContent=S.laps.length;
  {const ln=LINES[nearestLine(S.wWant)];$('lineName').textContent=Bots.mode==='group'&&S.draft?'v háku':SPEC?LINES[S.line].n:Math.abs(ln.w-S.wWant)<0.08?ln.n:S.wWant.toFixed(1).replace('.',',')+' m od kraje';}
  Bots.hud();
  $('draft').classList.toggle('on',S.draft);
  const multi=riders.length>1;$('who').classList.toggle('hide',!multi&&!SPEC);
  if(multi||SPEC){$('who').textContent=S.p.name;$('who').style.borderColor=colOf(S);}
  $('modeInfo').textContent=Bots.mode&&Bots.target()!=null&&S===riders[0]?(Bots.mode==='group'?'Skupina':'Madison')+' · ERG '+Bots.target()+' W'+(S.src==='trainer'?'':' (demo)'):SPEC?'👁 Sleduješ'+(S.demo?' · demo':''):S.src==='trainer'&&S.trainer.readOnly?'🔒 Jen čtení – odpor řídí jiné zařízení':S.src==='trainer'&&!S.trainer.controlled?'⚠ Trenažér jen čte watty, odpor nejde řídit (odpoj ho z ostatních aplikací a připoj znovu)':S.src==='trainer'?(CFG.mode==='erg'?'ERG '+S.p.erg+' W':'Simulace'+(S.gradeNow>0.5?' · stoupání '+S.gradeNow.toFixed(1)+' %':'')):'Demo (bez trenažéru)';
  $('pwBox').style.setProperty('--z',zoneCol(clamp(S.pAvg3/S.p.ftp,0,2)));
  // pruhy všech jezdců dole
  document.body.classList.toggle('multi',multi);
  if(multi){const L=leader(),box=$('riders');
    if(box.children.length!==riders.length)box.innerHTML=riders.map((X,k)=>'<div class="rd panel" data-i="'+k+'"></div>').join('');
    riders.forEach((X,k)=>{const el=box.children[k],gap=L.s-X.s;
      el.classList.toggle('foc',k===focus);el.style.setProperty('--c',colOf(X));el.style.setProperty('--z',zoneCol(clamp(X.pAvg3/X.p.ftp,0,2)));
      el.innerHTML='<div class="nm">'+esc(X.p.name)+(X.draft?' <i>závětří</i>':'')+'</div>'+
        '<div class="nums"><b>'+Math.round(X.pAvg3)+'</b><small>W</small><b>'+(X.v*3.6).toFixed(1)+'</b><small>km/h</small>'+(X.hr?'<b>'+X.hr+'</b><small>tep</small>':'')+'</div>'+
        '<div class="sub">'+(X===L?'vede':'−'+gap.toFixed(1)+' m')+' · kolo '+X.laps.length+(X.laps.length?' · '+fmt(X.laps[X.laps.length-1]):'')+(X.src!=='trainer'?' · demo':'')+'</div>';});}}
let toastT=null;function toast(msg,ms){const el=$('toast');el.textContent=msg;el.classList.add('show');clearTimeout(toastT);toastT=setTimeout(()=>el.classList.remove('show'),ms||5000);}

// ---------- ovládání ----------
// krátký stisk: nejbližší čára nad/pod místem, kde právě jedu
function setLine(R,d){let n=-1;
  if(d>0)n=LINES.findIndex(L=>L.w>R.wWant+0.05);else for(let k=LINES.length-1;k>=0;k--)if(LINES[k].w<R.wWant-0.05){n=k;break;}
  if(n<0)return;R.line=n;R.wWant=LINES[n].w;R.boostT=LAT_BOOST_T;toast(nameOf(R)+'čára: '+LINES[n].n,1500);}
// držení: plynulý pohyb, dokud tlačítko nepustím
function holdMove(R,d){if(d&&R.hold!==d)R.boostT=LAT_BOOST_T;R.hold=d;if(!d)R.line=nearestLine(R.wWant);}
function setFocus(k){if(k<0||k>=riders.length||k===focus)return;focus=k;camInit=false;syncDemo();refreshButtons();toast('Sleduji: '+R0().p.name,1500);}
function setCam(m,quiet){camMode=m;camInit=false;$('camBtn').textContent='📷 '+CAMS[camMode];if(!quiet)toast('Kamera: '+CAMS[camMode],1500);if(SPEC)specBar();}
function cycleCam(){setCam(SPEC?({4:0,0:1,1:2,2:4}[camMode]??4):(camMode+1)%4);}   // divák: od bariéry › za jezdcem › v jezdci › televize
function syncDemo(){$('demoP').value=R0().demoP;$('demoVal').textContent=R0().demoP;}
// menu ☰: otevře/zavře ovládání; ťuknutí do obrazu menu zavře, nebo přepne kameru
const menuOpen=()=>!$('menu').classList.contains('hide');
function showMenu(on){$('menu').classList.toggle('hide',!on);$('menuBtn').classList.toggle('on',on);}
$('menuBtn').onclick=()=>showMenu(!menuOpen());
$('c').addEventListener('click',()=>{if(menuOpen())showMenu(false);else cycleCam();});
$('riders').addEventListener('click',e=>{const el=e.target.closest('.rd');if(el)setFocus(+el.dataset.i);});
function refreshButtons(){const S=R0();$('modeBtn').textContent=CFG.mode==='erg'?'Režim: ERG':'Režim: simulace';$('ergBox').style.display=CFG.mode==='erg'?'':'none';
  $('ergVal').textContent=S.p.erg;$('ergWho').textContent=riders.length>1?S.p.name:'';
  $('demoBox').style.display=S.src==='trainer'?'none':'';$('latVal').textContent=(+CFG.latV||2).toFixed(1).replace('.',',');
  $('demoWho').textContent=riders.length>1?S.p.name+' – demo':'Demo';
  $('botsBtn').classList.toggle('on',!!Bots.mode);$('botsBtn').classList.toggle('hide',!!SPEC);$('hryBtn').classList.toggle('hide',!!SPEC);
  if(Bots.mode&&Bots.target()!=null){$('ergBox').style.display='';$('ergVal').textContent=Bots.target();$('ergWho').textContent=Bots.ergLabel();}}
function ergBy(d){if(Bots.mode&&Bots.target()!=null){Bots.ergBy(d>0?5:-5);return;}const S=R0();S.p.erg=clamp(S.p.erg+d,50,1500);saveCfg();refreshButtons();applyResistance(S,true);}
function allResistance(){for(const X of riders)applyResistance(X,true);}
addEventListener('keydown',e=>{if(window.Hry&&Hry.on&&e.target.type!=='number'){Hry.key(e);return;}   // ve hře i z posuvníku dema
  if(e.target.tagName==='INPUT'||e.target.tagName==='SELECT')return;
  if(SPEC){if(e.key==='c'||e.key==='C')cycleCam();else if(e.key==='ArrowRight'||e.key==='Tab'){specNext(1);e.preventDefault();}else if(e.key==='ArrowLeft'){specNext(-1);e.preventDefault();}return;}
  if(e.key==='ArrowUp'||e.key==='ArrowRight'){keyHold(1,true);e.preventDefault();}
  else if(e.key==='ArrowDown'||e.key==='ArrowLeft'){keyHold(-1,true);e.preventDefault();}
  else if(e.key===' '&&Bots.mode){Bots.action();e.preventDefault();}
  else if(e.key==='PageUp'||e.key==='w'||e.key==='W'){Bots.shift(R0(),1);e.preventDefault();}
  else if(e.key==='PageDown'||e.key==='s'||e.key==='S'){Bots.shift(R0(),-1);e.preventDefault();}
  else if(e.key==='c'||e.key==='C')cycleCam();
  else if(e.key>='1'&&e.key<='4')setFocus(+e.key-1);
  else if(e.key==='Tab'&&riders.length>1){setFocus((focus+1)%riders.length);e.preventDefault();}
  else if(e.key==='+')ergBy(10);
  else if(e.key==='-')ergBy(-10);});
// šipky: stisk = hned o čáru (bez čekání na puštění), držení (déle než 0,25 s) = pak plynulý pohyb do puštění
let keyT=null,keyDir=0,keyR=null;
function keyHold(d,down){
  if(down){if(keyDir===d)return;if(keyDir)keyHold(keyDir,false);keyDir=d;keyR=R0();setLine(keyR,d);keyT=setTimeout(()=>{keyT=null;holdMove(keyR,d);},250);return;}
  if(keyDir!==d)return;keyDir=0;if(keyT){clearTimeout(keyT);keyT=null;}else holdMove(keyR,0);}
addEventListener('keyup',e=>{if(SPEC)return;if(e.key==='ArrowUp'||e.key==='ArrowRight')keyHold(1,false);else if(e.key==='ArrowDown'||e.key==='ArrowLeft')keyHold(-1,false);});
addEventListener('blur',()=>{if(keyT)clearTimeout(keyT);keyT=null;if(keyR)holdMove(keyR,0);keyDir=0;});
$('camBtn').onclick=cycleCam;
$('modeBtn').onclick=()=>{CFG.mode=CFG.mode==='erg'?'sim':'erg';saveCfg();refreshButtons();allResistance();};
function latBy(d){CFG.latV=Math.round(clamp((+CFG.latV||2)+d,0.3,4)*10)/10;saveCfg();refreshButtons();}
$('latMinus').onclick=()=>latBy(-0.1);$('latPlus').onclick=()=>latBy(0.1);
$('ergMinus').onclick=()=>ergBy(-10);
$('ergPlus').onclick=()=>ergBy(10);
$('demoP').oninput=e=>{R0().demoP=+e.target.value;$('demoVal').textContent=R0().demoP;};
$('settingsBtn').onclick=()=>{showMenu(false);renderSetup();$('setup').classList.remove('hide');};
$('endBtn').onclick=()=>{showMenu(false);showSummary();};$('sumClose').onclick=()=>$('summary').classList.add('hide');
$('sumReset').onclick=()=>{riders.forEach((X,k)=>Object.assign(X,{dist:0,time:0,energyJ:0,maxP:0,laps:[],lapStart:null}));drawBoard();$('summary').classList.add('hide');};
// ---------- celá obrazovka ----------
// Chrome/Edge/Android a iPad: Fullscreen API. iPhone a Bluefy (WKWebView) ho nemají nebo žádost tiše zahodí,
// tam se zapne náhradní režim: stránka se dá posunout o kousek dolů, prohlížeč při posunu schová své lišty
// a plátno se přes 'resize' roztáhne na uvolněné místo. Stav se pamatuje, po otočení se posun obnoví.
const FS={fake:false};
const fsEl=()=>document.fullscreenElement||document.webkitFullscreenElement||null;
function fsNative(){const d=document.documentElement,f=d.requestFullscreen||d.webkitRequestFullscreen;
  if(!f||!(document.fullscreenEnabled||document.webkitFullscreenEnabled))return Promise.resolve(false);
  return new Promise(res=>{let done=false;const fin=v=>{if(!done){done=true;res(v);}};
    try{const r=f.call(d);if(r&&r.then)r.then(()=>fin(true),()=>fin(false));}catch(e){fin(false);}
    setTimeout(()=>fin(!!fsEl()),600);});}
function fsHideBars(){if(!FS.fake)return;window.scrollTo(0,1);setTimeout(()=>{window.scrollTo(0,1);dispatchEvent(new Event('resize'));},350);}
function fsFake(on){FS.fake=on;document.documentElement.classList.toggle('fakefs',on);
  if(on)fsHideBars();else{window.scrollTo(0,0);setTimeout(()=>dispatchEvent(new Event('resize')),350);}fsLabel();}
function fsLabel(){$('fsBtn').textContent=(fsEl()||FS.fake)?'Zrušit celou obrazovku':'Celá obrazovka';}
$('fsBtn').onclick=async()=>{
  if(fsEl()){(document.exitFullscreen||document.webkitExitFullscreen).call(document);return;}
  if(FS.fake){fsFake(false);return;}
  showMenu(false);
  if(await fsNative())return;
  fsFake(true);toast('Tenhle prohlížeč (Bluefy, iPhone) skutečnou celou obrazovku neumí. Když lišty zůstanou, táhni prstem po obrazovce nahoru.',6000);};
function fsChange(){if(fsEl()&&FS.fake)fsFake(false);fsLabel();}   // nativní režim naběhl pozdě → náhradní vypnout
document.addEventListener('fullscreenchange',fsChange);document.addEventListener('webkitfullscreenchange',fsChange);
addEventListener('orientationchange',()=>setTimeout(fsHideBars,500));
addEventListener('scroll',()=>{if(FS.fake&&window.scrollY<1){clearTimeout(FS.t);FS.t=setTimeout(fsHideBars,800);}},{passive:true});
if(!BLE.supported()){$('bleWarn').style.display='';}

// ---------- online jízda (účet ze simulátoru, race-net.js: WebRTC mezi hráči, kanály zavod:trenink:1…20) ----------
// Každé zařízení počítá fyziku jen svého jezdce 1 a posílá polohu; ostatní se jen kreslí a dělají závětří.
// Paket race-net: s (v kole), w, v, e = výkon/2000, f = kadence/200, l = kola, fl = tep (bity 0–7), dres (8–10), závětří (11), demo (12).
const Acc=window.Online,N=window.RaceNet,NET_MODE='trenink';
const net=new Map();let netSendT=0,netWant=false;
if(N)N.lobbyIds=true;   // místnost se hlásí v kanálu zavod:lobby i s účty jezdců: simulátor z nich dělá seznam „Právě trénuje“ (podchod ji nevypisuje)
const lapd=d=>d-L0*Math.round(d/L0);   // nejkratší rozdíl na okruhu
const NET_K=N?N.LAP/L0:1;   // race-net počítá kolo 153,846 m, dráha tady má L0: poloha v kole se posílá přepočtená
function netSend(){const R=riders[0],lap=Math.floor(R.s/L0),ti=Math.max(0,TEAMS.findIndex(t=>t.id===R.p.team));
  const relay=N.members().some(k=>N.viaServer(k));   // tep (zdravotní údaj) jen napřímo přes WebRTC: přes server (záloha rl) by ho šlo číst i z kanálu diváků
  N.send({s:(R.s-lap*L0)*NET_K,w:R.w,v:R.v,e:R.power/2000,f:R.cadence/200,l:lap,fl:(relay?0:Math.min(255,R.hr||0))|(ti<<8)|(R.draft?1<<11:0)|(R.src!=='trainer'?1<<12:0)});}
function netUpdate(dt){
  if(!N||!netWant||(N.status!=='lobby'&&N.status!=='race')){xrClear();if(net.size){for(const X of net.values())if(X.model)dropModel(X.model);net.clear();}return;}
  netSendT-=dt;if(netSendT<=0){netSendT=0.1;netSend();}
  xrSend(dt);xrUpdate(dt);
  specFeed(dt);
  const mem=new Set(N.members().filter(k=>k!==N.me));
  for(const [k,X] of net)if(!mem.has(k)){if(X.model)dropModel(X.model);net.delete(k);}
  for(const k of mem){const sm=N.sample(k);if(!sm)continue;let X=net.get(k);
    if(!X){X={key:k,lean:{v:0},crank:0,model:null,team:-1,ok:false};net.set(k,X);}
    const ti=(sm.fl>>8)&7;
    if(ti!==X.team){X.team=ti;if(X.model)dropModel(X.model);
      X.model=V.makeRider({team:(TEAMS[ti]||TEAMS[0]).id,num:20+net.size,discR:true,discF:true,aero:false,shoe:0xffffff,skin:SKINS[ti%4],hair:HAIRS[(ti+1)%4]});V.shadowify(X.model.g);}
    const ts=sm.l*L0+sm.s/NET_K+sm.v*(N.delay?N.delay(k):150)/1000;   // v přítomnosti: vzorek je o zpoždění interpolace starý
    if(!X.ok||Math.abs(ts-X.s)>25){X.s=ts;X.w=sm.w;}else{X.s+=sm.v*dt;X.s+=(ts-X.s)*Math.min(1,dt*2.5);X.w+=(sm.w-X.w)*Math.min(1,dt*4);}   // plynule: jede svou rychlostí, chybu srovnává postupně (jako divák)
    X.v=sm.v;X.power=sm.e*2000;X.cadence=sm.f*200;X.hr=(sm.fl&255)||null;X.draft=!!(sm.fl&2048);X.demo=!!(sm.fl&4096);X.ok=true;
    const nm=N.name(k);X.name=nm&&nm.nick||'Hráč';X.col=(TEAMS[ti]||TEAMS[0]).col;nameTag(X,X.name,true);
    X.crank+=X.cadence/60*2*Math.PI*dt;
    place(X.model,X.s,X.w,X.v,dt,X.lean);animate(X.model,dt,X.v,X.power,X.cadence,X.crank,250);}
  netHud();}
// diváci: hostitel místnosti 2× za s pošle jednou zprávou stav všech jezdců (bez tepu), jen když se někdo dívá (RaceNet.specSend)
// řádek: [klíč, s, w, v, výkon, kadence, dres (bity 0–2) | závětří 8 | demo 16, kola (jen u vlastních jezdců)]; cn = sebrané Vojtovy mince hostitele
let specFeedT=0;
function specRow(k,X,ti,demo){return [k,+X.s.toFixed(2),+X.w.toFixed(2),+X.v.toFixed(2),Math.round(X.power),Math.round(X.cadence),(ti&7)|(X.draft?8:0)|(demo?16:0)];}
function specFeed(dt){if(!N.specSend||!N.isHost()||!N.specCount())return;specFeedT-=dt;if(specFeedT>0)return;specFeedT=0.5;
  const R=riders[0],r=[specRow(N.me,R,Math.max(0,TEAMS.findIndex(t=>t.id===R.p.team)),R.src!=='trainer')];r[0].push(R.laps.length);
  for(const [k,X] of net)if(X.ok&&r.length<16)r.push(specRow(k,X,X.team,X.demo));
  for(const b of Bots.list)if(r.length<16){const q=specRow('b'+b.k+'|'+N.me,b,Math.max(0,TEAMS.findIndex(t=>t.id===b.team)),false);q[6]|=32|((b.k&7)<<6);r.push(q);}   // boti (32 = bot, bity 6–8 = který): divák je vidí, sledovat je nejde
  const cf=Bots.coinFeed();N.specSend(cf?{m:'trenink',r,c:cf,cn:Bots.coins.n}:{m:'trenink',r});}   // c = Vojtovy mince [s, w]
// ---------- další jezdci z jednoho zařízení online (v4.46) ----------
// race-net posílá jen jezdce 1; ostatní (riders[1..], např. kamarád na trenažéru, který řídí Garmin) jdou událostí 'xr' 4× za s (přes server 2× za s):
// r = [[id, jméno, s v kole, w, v, výkon, kadence, dres, závětří]] – bez tepu. U ostatních jsou v netX (klíč <odesílatel>#<id>), kreslí se plynule jako net.
const netX=new Map();let xrT=0;
let xrSent=false;
function xrSend(dt){if(riders.length<2){if(xrSent){xrSent=false;N.event('xr',{r:[]});}return;}if((xrT-=dt)>0)return;xrSent=true;xrT=N.members().some(k=>N.viaServer(k))?0.5:0.25;
  N.event('xr',{r:riders.slice(1,MAX_RIDERS).map(R=>[R.i,String(R.p.name||'').slice(0,16),+(((R.s%L0)+L0)%L0).toFixed(2),+R.w.toFixed(2),+R.v.toFixed(2),Math.round(R.power),Math.round(R.cadence),Math.max(0,TEAMS.findIndex(t=>t.id===R.p.team)),R.draft?1:0,R.src!=='trainer'?1:0])});}
function xrGot(from,d){if(!d||!Array.isArray(d.r)||!N.members().includes(from))return;const now=performance.now(),seen=new Set();
  for(const q of d.r.slice(0,MAX_RIDERS-1)){if(!Array.isArray(q)||q.length<9)continue;const id=q[0]|0,nm=String(q[1]||'').slice(0,16).trim();
    const n=[q[2],q[3],q[4],q[5],q[6]].map(Number);if(id<1||id>=MAX_RIDERS||n.some(x=>!Number.isFinite(x)))continue;
    const k=from+'#'+id;seen.add(k);let X=netX.get(k);
    if(!X){X={key:k,from,lean:{v:0},crank:0,model:null,team:-1,s:null,w:0,v:0,power:0,cadence:0,draft:false,ok:true,xr:true};netX.set(k,X);}
    const ti=clamp(q[7]|0,0,TEAMS.length-1);
    if(ti!==X.team&&(!X.model||now-(X.teamT||0)>5000)){X.team=ti;X.teamT=now;if(X.model)dropModel(X.model);X.model=V.makeRider({team:TEAMS[ti].id,num:40+netX.size,discR:true,discF:true,aero:false,shoe:0xffffff,skin:SKINS[(ti+2)%4],hair:HAIRS[(ti+3)%4]});V.shadowify(X.model.g);}
    X.name=nm||'Jezdec';X.col=TEAMS[X.team].col;X.demo=!!q[9];X.tS=clamp(n[0],0,L0);X.tw=clamp(n[1],0,TW);X.tv=clamp(n[2],0,30);X.power=clamp(n[3],0,3000);X.cadence=clamp(n[4],0,250);X.draft=!!q[8];X.tT=now;}
  for(const [k,X] of netX)if(X.from===from&&!seen.has(k))xrDrop(k);}
function xrDrop(k){const X=netX.get(k);if(X&&X.model)dropModel(X.model);netX.delete(k);}
function xrClear(){for(const k of [...netX.keys()])xrDrop(k);}
function xrUpdate(dt){const mem=new Set(N.members()),now=performance.now();
  for(const [k,X] of netX){if(!mem.has(X.from)||now-X.tT>4000){xrDrop(k);continue;}
    let ts=X.tS+X.tv*(now-X.tT+(N.delay?N.delay(X.from):150))/1000;if(X.s!=null)ts+=L0*Math.round((X.s-ts)/L0);
    if(X.s==null||Math.abs(ts-X.s)>25){X.s=ts;X.w=X.tw;}else{X.s+=X.tv*dt;X.s+=(ts-X.s)*Math.min(1,dt*2.5);X.w+=(X.tw-X.w)*Math.min(1,dt*4);}
    X.v=X.tv;X.crank+=X.cadence/60*2*Math.PI*dt;nameTag(X,X.name+' ('+((N.name(X.from)||{}).nick||'…')+')',true);
    place(X.model,X.s,X.w,X.v,dt,X.lean);animate(X.model,dt,X.v,X.power,X.cadence,X.crank,250);}}
function xrHud(F){return [...netX.values()].map(X=>{const g=lapd(X.s-F.s);return '<div class="nr" style="--c:'+X.col+'"><span class="nn">'+esc(X.name)+' <small>u '+esc((N.name(X.from)||{}).nick||'…')+'</small>'+(X.draft?' <i>závětří</i>':'')+'</span><span>'+Math.round(X.power)+' W'+(X.demo?' <small>demo</small>':'')+'</span><span>'+(g>=0?'+':'−')+Math.abs(g).toFixed(0)+' m</span></div>';}).join('');}
let netHudT=0;
function netHud(){if((netHudT-=1)>0)return;netHudT=12;const box=$('netList'),F=R0();
  const L=[...net.values()].filter(X=>X.ok).map(X=>({X,g:lapd(X.s-F.s)})).sort((a,b)=>b.g-a.g);
  const sc=N.specCount?N.specCount():0,sk=N.specKeys?N.specKeys():[];
  const nAll=L.length+riders.length+netX.size;
  box.innerHTML='<div class="nh">🌐 Online · místnost '+N.room+' · '+nAll+' '+(nAll===1?'jezdec':nAll<5?'jezdci':'jezdců')+(sc?' · 👁 '+sc:'')+'</div>'+
    xrHud(F)+(L.length||netX.size?L.map(({X,g})=>'<div class="nr" style="--c:'+X.col+'"><span class="nn">'+esc(X.name)+(X.draft?' <i>závětří</i>':'')+(N.viaServer(X.key)?' <i>přes server</i>':'')+'</span><span>'+Math.round(X.power)+' W'+(X.demo?' <small>demo</small>':'')+'</span><span>'+(g>=0?'+':'−')+Math.abs(g).toFixed(0)+' m</span></div>').join('')
      :'<div class="ne">Zatím tu nikdo jiný není. Pošli kamarádovi odkaz, ať se přihlásí a připojí.</div>')+
    (sk.length?'<div class="ns">👁 Dívá se: '+sk.slice(0,20).map(k=>{const nm=N.name(k);return '<b>'+esc(nm&&nm.nick||'…')+'</b>';}).join(', ')+'</div>':'');}
const NET_ST={off:'nepřipojeno',connecting:'připojuji…',lobby:'jedeš online',race:'jedeš online',full:'všechny místnosti jsou plné, zkus to později',
  denied:'online nejde: chybí přihlášení nebo schválená přezdívka',error:'spojení spadlo, zkouším znovu…'};
function netJoin(){if(!N||!Acc||!Acc.ready())return;netWant=true;N.join(NET_MODE);renderOnline();}
function netLeave(){netWant=false;if(N)N.leave();renderOnline();}
let loginEmail='';
function renderOnline(){if(!Acc||!N){$('onBody').innerHTML='<p>Online se nenačetlo, obnov stránku.</p>';return;}
  const P=Acc.profile(),st=N.status;let h='';
  $('netList').classList.toggle('hide',!(netWant&&(st==='lobby'||st==='race')));
  $('onlineBtn').classList.toggle('on',netWant&&(st==='lobby'||st==='race'));
  if(!Acc.loggedIn()){
    h='<p>Online jízda používá stejný účet jako <a href="https://motolsimulator.com" target="_blank" rel="noopener">Motol Simulator</a>. Přihlášení je kódem z e-mailu, bez hesla.</p>'+
      (loginEmail?'<p>Kód jsme poslali na <b>'+esc(loginEmail)+'</b>.</p><input id="onCode" class="oi" inputmode="numeric" autocomplete="one-time-code" placeholder="Kód z e-mailu"><button class="big primary" data-on="verify">Přihlásit</button><button data-on="back">Jiný e-mail</button>'
        :'<input id="onEmail" class="oi" type="email" autocomplete="email" placeholder="tvůj e-mail"><button class="big primary" data-on="send">Poslat kód</button>');}
  else if(!P){h='<p>Načítám profil…</p>';Acc.loadProfile();}
  else if(!P.nickname||P.nickname_status==='rejected'){
    h=(P.nickname_status==='rejected'?'<p>Přezdívka <b>'+esc(P.nickname)+'</b> nebyla schválená, vyber jinou.</p>':'<p>Ostatní tě uvidí pod přezdívkou. Před první online jízdou ji musí schválit správce.</p>')+
      '<input id="onNick" class="oi" maxlength="16" placeholder="Přezdívka (3–16 znaků)"><button class="big primary" data-on="nick">Uložit přezdívku</button>';}
  else if(P.nickname_status!=='approved'){h='<p>Přezdívka <b>'+esc(P.nickname)+'</b> čeká na schválení. Jakmile ji správce schválí, můžeš jezdit online.</p><button data-on="reload">Zkontrolovat znovu</button>';}
  else{const on=netWant&&st!=='off';
    h='<p>Jedeš jako <b>'+esc(P.nickname)+'</b>. Ostatní vidí tvého jezdce, jeho výkon a polohu na dráze, nikdo ti ale nemění rychlost: každý jede podle svého trenažéru.</p>'+
      '<p class="st">Dívat se můžou i ostatní hráči Motol Simulatoru (🚴 Motol Training → 👁 Sledovat): vidí polohu, rychlost, watty a kadenci, tep ne. Kdo se dívá (přezdívky), ukazuje 👁 v seznamu vpravo. Když jedeš s boty, diváci je vidí taky.</p>'+
      (riders.length>1?'<p class="st">Ostatní jezdci z tohoto zařízení ('+riders.slice(1).map(X=>esc(X.p.name)).join(', ')+') jedou online taky, pod jménem z nastavení jezdce (bez tepu, divákům se neposílají). Jízdu s boty spolu ale jede jen '+esc(riders[0].p.name)+'.</p>':'')+
      '<p class="st">Stav: '+(NET_ST[st]||st)+(N.room&&on?' · místnost '+N.room:'')+'</p>'+
      (on?'<button class="big" data-on="leave">Odpojit z online jízdy</button>':'<button class="big primary" data-on="join">Připojit do online jízdy</button>');}
  if(Acc.loggedIn())h+='<p class="st">Přihlášen: '+esc(Acc.email())+' · <a href="#" data-on="out">odhlásit</a></p>';
  $('onBody').innerHTML=h;$('onMsg').textContent='';}
function onMsg(t){$('onMsg').textContent=t||'';}
$('onBody').addEventListener('click',async e=>{const b=e.target.closest('[data-on]');if(!b)return;e.preventDefault();const a=b.dataset.on;
  if(a==='send'){const em=$('onEmail').value.trim();onMsg('Posílám kód…');const r=await Acc.sendCode(em);if(r.ok){loginEmail=em;renderOnline();}else onMsg(Acc.message(r.err));}
  else if(a==='verify'){onMsg('Ověřuji…');const r=await Acc.verify(loginEmail,$('onCode').value);if(r.ok){loginEmail='';renderOnline();}else onMsg(Acc.message(r.err));}
  else if(a==='back'){loginEmail='';renderOnline();}
  else if(a==='nick'){const r=await Acc.setNickname($('onNick').value);if(r.ok)renderOnline();else onMsg(Acc.message(r.err));}
  else if(a==='reload'){await Acc.loadProfile();renderOnline();}
  else if(a==='join')netJoin();
  else if(a==='leave')netLeave();
  else if(a==='out'){netLeave();Acc.signOut();}});
$('onBody').addEventListener('keydown',e=>{if(e.key!=='Enter')return;const b=$('onBody').querySelector('button.primary');if(b)b.click();});
if(Acc)Acc.onChange=()=>{if(!$('online').classList.contains('hide'))renderOnline();};
if(N)N.onEvent=(from,k,d)=>{if(k==='xr')xrGot(from,d);else Bots.netEv(from,k,d);};
if(N)N.onStatus=()=>{renderOnline();if(N.status==='lobby'&&netWant)toast('Jedeš online · místnost '+N.room,2500);};
$('onlineBtn').onclick=()=>{showMenu(false);renderOnline();$('online').classList.remove('hide');};
$('onClose').onclick=()=>$('online').classList.add('hide');
addEventListener('pagehide',()=>{if(netWant&&N)N.leave();});

// ---------- Vojtovy mince: oslava sebrání uprostřed obrazovky (jezdec i divák) ----------
// #coinPop = mince s fotkou se roztočí a vyskočí, „+1“ a počet; okraje obrazovky krátce zezlátnou (#coinGlow); počítadlo `cnt` poskočí
function replay(el,c){el.classList.remove(c);void el.offsetWidth;el.classList.add(c);}
function coinPop(n,cnt){$('coinPopN').textContent=n;replay($('coinPop'),'show');replay($('coinGlow'),'show');
  const e=cnt&&$(cnt);if(e){e.textContent=n;replay(e,'bump');}}

// ---------- divák: sleduje cizí trénink (trenink/?sledovat=<místnost>&u=<účet>) ----------
// RaceNet.watch('trenink', místnost): jen čte (presence sp:1, žádné WebRTC, nic neposílá). Hostitel místnosti posílá 2× za s 'sp' (specFeed),
// tady se to kreslí se zpožděním SPEC_DELAY a plynule dotahuje. Jezdec 0 (riders[0]) = sledovaný člověk, ostatní z místnosti jsou v mapě net.
const SPEC_DELAY=650;
const SP={buf:new Map(),keys:[],sel:null,firstT:0,gotT:0,emptyT:0,hudT:0,over:false,waitMsg:''};
function specGot(d){if(SP.over||!d||d.m!=='trenink'||!Array.isArray(d.r))return;const t=performance.now();if(!SP.firstT)SP.firstT=t;SP.gotT=t;const keys=[];
  for(const q of d.r.slice(0,16)){if(!Array.isArray(q)||typeof q[0]!=='string'||q[0].length>80||keys.includes(q[0]))continue;
    const v=[+q[1],+q[2],+q[3],+q[4],+q[5]];if(!v.every(Number.isFinite))continue;
    keys.push(q[0]);let B=SP.buf.get(q[0]);if(!B)SP.buf.set(q[0],B=[]);
    B.push({t,s:v[0],w:clamp(v[1],0,TW),v:clamp(v[2],0,40),P:clamp(v[3],0,3000),c:clamp(v[4],0,250),fl:q[6]|0,l:Number.isInteger(q[7])&&q[7]>=0&&q[7]<1e5?q[7]:null});if(B.length>8)B.shift();}
  SP.keys=keys;const cf=d.c,cn=Number.isInteger(d.cn)&&d.cn>=0?d.cn:null,r0=d.r[0],hk=Array.isArray(r0)&&keys.includes(r0[0])?r0[0]:null;   // cn patří hostiteli = první řádek
  setTimeout(()=>{if(SP.over)return;Bots.specCoins(cf);const was=SP.coinOwner===hk?SP.coinN:null;SP.coinN=hk?cn:null;SP.coinOwner=hk;
    if(was!=null&&cn!=null&&cn>was&&hk===SP.sel&&riders[0].model.g.visible)coinPop(cn,'specCoinN');},SPEC_DELAY);}   // mince a počítadlo se zpožděním jako jezdci; nová mince = stejná oslava uprostřed jako u jezdce
const isBot=k=>{const B=SP.buf.get(k);return !!(B&&B.length&&(B[B.length-1].fl&32));};
const riderKeys=()=>SP.keys.filter(k=>SP.buf.has(k)&&!isBot(k));   // koho jde sledovat (boti ne)
function specAt(B,T){const a0=B[0];if(T<=a0.t)return a0;
  for(let i=B.length-1;i>=0;i--){const a=B[i];if(a.t>T)continue;const b=B[i+1];
    if(!b){const e=Math.min(1.5,(T-a.t)/1000);return {s:a.s+a.v*e,w:a.w,v:a.v,P:a.P,c:a.c,fl:a.fl,l:a.l};}
    const f=(T-a.t)/Math.max(1,b.t-a.t);return {s:a.s+(b.s-a.s)*f,w:a.w+(b.w-a.w)*f,v:a.v+(b.v-a.v)*f,P:a.P+(b.P-a.P)*f,c:a.c+(b.c-a.c)*f,fl:b.fl,l:a.l};}
  return a0;}
const specName=k=>{if(isBot(k)){const B=SP.buf.get(k);return '🤖 '+(Bots.NAMES[(B[B.length-1].fl>>6)&7]||'Bot');}const nm=N&&N.name(k);return nm&&nm.nick||'Hráč';};
// jmenovka nad hlavou online jezdce (jen divák): sprite v modelu, nový jen při změně jména nebo modelu
// odebrat model ze scény i s jmenovkou (textura canvasu by jinak zůstala v paměti GPU)
function dropModel(M){scene.remove(M.g);const T=M.tag;if(T){T.material.map.dispose();T.material.dispose();M.tag=null;}}
function nameTag(X,name,show){const M=X.model;if(!M)return;let T=M.tag;
  if(show&&(!T||T.userData.n!==name)){if(T){M.g.remove(T);T.material.map.dispose();T.material.dispose();}
    const c=document.createElement('canvas');c.width=512;c.height=96;const g=c.getContext('2d'),t=name.length>22?name.slice(0,21)+'…':name;
    g.font='bold 52px system-ui,sans-serif';const w=Math.min(500,g.measureText(t).width+44);
    g.fillStyle='rgba(0,0,0,.6)';g.beginPath();g.roundRect?g.roundRect((512-w)/2,10,w,76,38):g.rect((512-w)/2,10,w,76);g.fill();
    g.fillStyle='#fff';g.textAlign='center';g.textBaseline='middle';g.fillText(t,256,50);
    const tx=new THREE.CanvasTexture(c);tx.minFilter=THREE.LinearFilter;
    T=new THREE.Sprite(new THREE.SpriteMaterial({map:tx,transparent:true,depthTest:false,depthWrite:false}));
    T.scale.set(2.4,0.45,1);T.position.y=2.25;T.renderOrder=999;T.userData.n=name;M.g.add(T);M.tag=T;}
  if(T)T.visible=!!show;}
// plynulé dotažení na vzorek: jede dál svou rychlostí a chybu polohy srovnává postupně (velký skok = hned)
function follow(X,q,dt){if(X.s==null||Math.abs(q.s-X.s)>25){X.s=q.s;X.w=q.w;}else{X.s+=q.v*dt;X.s+=(q.s-X.s)*Math.min(1,dt*2.5);X.w+=(q.w-X.w)*Math.min(1,dt*4);}
  X.v=q.v;X.power=q.P;X.cadence=q.c;X.draft=!!(q.fl&8);X.demo=!!(q.fl&16);}
function specSelect(k,why){if(!k||k===SP.sel||isBot(k))return;SP.sel=k;const W=riders[0];
  const X=net.get(k);if(X){if(X.model)dropModel(X.model);net.delete(k);}
  Object.assign(W,{s:null,dist:0,time:0,energyJ:0,maxP:0,laps:[],lapStart:null,lapIdx:null,lapsN:null});W.p.name=specName(k);camInit=false;drawBoard();specBar();
  toast((why?why+' ':'')+'Sleduješ: '+W.p.name,2500);}
function specNext(d){const L=riderKeys();if(L.length<2)return;const i=L.indexOf(SP.sel);specSelect(L[((i<0?0:i)+d+L.length)%L.length]);}
function specUpdate(dt){if(SP.over)return;const now=performance.now(),T=now-SPEC_DELAY,W=riders[0];
  for(const [k,B] of SP.buf)if(now-B[B.length-1].t>3000)SP.buf.delete(k);   // jezdec odešel / přestal posílat
  // koho sledovat: účet z odkazu, jinak (po 3 s) prvního; když sledovaný zmizí, dalšího
  if(!SP.sel||!SP.buf.has(SP.sel)){const L=riderKeys();
    const want=SPEC.u&&L.find(k=>k.split(':')[0]===SPEC.u);
    if(want)specSelect(want);else if(L.length&&(SP.sel||!SPEC.u||now-SP.firstT>3000))specSelect(L[0],SP.sel?specName(SP.sel)+' skončil.':SPEC.u?'Ten, koho chceš sledovat, teď nejede.':'');}
  W.model.g.visible=!!(SP.sel&&SP.buf.has(SP.sel));
  {const on=W.model.g.visible&&SP.coinN!=null&&SP.sel===SP.coinOwner;$('coinBox').classList.toggle('hide',!on);if(on&&$('specCoinN').textContent!==String(SP.coinN))$('specCoinN').textContent=SP.coinN;}
  if(W.model.g.visible){const q=specAt(SP.buf.get(SP.sel),T),s0=W.s;follow(W,q,dt);
    const ti=q.fl&7,tm=(TEAMS[ti]||TEAMS[0]).id;if(W.p.team!==tm){W.p.team=tm;makeModel(W);}
    if(q.l!=null&&q.l!==W.lapsN){W.lapsN=q.l;drawBoard();}
    W.p.name=specName(SP.sel);nameTag(W,W.p.name,camMode!==1);   // v jezdci (z kola) vlastní jmenovku nevidíš
    if(s0!=null){const ds=Math.max(0,W.s-s0)*stretch(W.s,W.w);W.dist+=ds;if(W.v>0.5||W.power>0){W.time+=dt;W.energyJ+=W.power*dt;W.maxP=Math.max(W.maxP,W.power);}}
    const lapIdx=Math.floor((W.s-SF)/L0);if(W.lapIdx==null)W.lapIdx=lapIdx;
    if(lapIdx>W.lapIdx){W.lapIdx=lapIdx;if(W.lapStart!=null){const t=W.time-W.lapStart;W.laps.push(t);}W.lapStart=W.time;drawBoard();}
    W.crank+=W.cadence/60*2*Math.PI*dt;}
  // ostatní jezdci v místnosti
  for(const [k,X] of net)if(k===SP.sel||!SP.buf.has(k)){if(X.model)dropModel(X.model);net.delete(k);}
  for(const [k,B] of SP.buf){if(k===SP.sel)continue;const q=specAt(B,T);let X=net.get(k);
    if(!X){X={key:k,lean:{v:0},crank:0,model:null,team:-1,ok:true,s:null};net.set(k,X);}
    const ti=q.fl&7;if(ti!==X.team){X.team=ti;if(X.model)dropModel(X.model);
      X.model=V.makeRider({team:(TEAMS[ti]||TEAMS[0]).id,num:20+net.size,discR:true,discF:true,aero:false,shoe:0xffffff,skin:SKINS[ti%4],hair:HAIRS[(ti+1)%4]});V.shadowify(X.model.g);}
    follow(X,q,dt);X.name=specName(k);nameTag(X,X.name,!isBot(k));X.col=(TEAMS[ti]||TEAMS[0]).col;X.crank+=X.cadence/60*2*Math.PI*dt;
    place(X.model,X.s,X.w,X.v,dt,X.lean);animate(X.model,dt,X.v,X.power,X.cadence,X.crank,250);}
  // stav: čekání na data, prázdná místnost = konec
  const st=N.status,mem=st==='watch'?N.members().length:-1;
  SP.waitMsg=st==='connecting'?'⏳ Připojuju…':st==='error'?'🟠 Spojení spadlo, zkouším znovu…':mem===0?'Nikdo tu teď nejede.':!SP.gotT||now-SP.gotT>4000?'⏳ Čekám na data od jezdce…':'';
  if(mem===0){SP.emptyT+=dt;if(SP.emptyT>8)specEnd('Trénink skončil, v místnosti už nikdo nejede.');}else SP.emptyT=0;
  if((SP.hudT-=dt)<=0){SP.hudT=0.3;specBar();}}   // seznam jezdců (specHud) divák nevidí
function specHud(){const box=$('netList'),W=riders[0];box.classList.remove('hide');
  const L=SP.keys.filter(k=>SP.buf.has(k)).map(k=>{const X=k===SP.sel?W:net.get(k);return X&&X.s!=null?{k,X,g:lapd(X.s-(W.s||0))}:null;}).filter(Boolean).sort((a,b)=>b.g-a.g);
  box.innerHTML='<div class="nh">👁 Trénink · místnost '+SPEC.room+(L.length?' · '+L.length+' '+(L.length===1?'jezdec':L.length<5?'jezdci':'jezdců'):'')+'</div>'+
    (SP.waitMsg?'<div class="ne">'+esc(SP.waitMsg)+'</div>':'')+
    L.map(({k,X,g})=>'<div class="nr'+(k===SP.sel?' me':'')+'" data-k="'+esc(k)+'" style="--c:'+colOf0(X)+'"><span class="nn">'+esc(k===SP.sel?W.p.name:X.name||'Hráč')+(X.draft?' <i>závětří</i>':'')+'</span><span>'+Math.round(X.power)+' W'+(X.demo?' <small>demo</small>':'')+'</span><span>'+(k===SP.sel?'👁':(g>=0?'+':'−')+Math.abs(g).toFixed(0)+' m')+'</span></div>').join('');}
const colOf0=X=>X.col||(X.p?colOf(X):'#c6ff1a');
function specBar(){const L=riderKeys(),many=L.length>1;$('spWho').classList.remove('hide');$('spPrev').classList.toggle('hide',!many);$('spNext').classList.toggle('hide',!many);$('spName').textContent=SP.sel?riders[0].p.name:'…';
  $('spMsg').textContent=SP.waitMsg;$('spMsg').classList.toggle('hide',!SP.waitMsg);
  $('spCam').textContent=SPEC_CAM[camMode]||SPEC_CAM[4];}
const SPEC_CAM={4:'🧍 Od bariéry',0:'🎥 Za jezdcem',1:'🚴 V jezdci',2:'📺 Televize'};   // jedno tlačítko, pořadí v cycleCam
function specEnd(t){if(SP.over)return;SP.over=true;Bots.clearCoins();$('coinBox').classList.add('hide');try{N.leave();}catch(e){}$('specEndTxt').textContent=t;$('specEnd').classList.remove('hide');}
function specInit(){$('setup').classList.add('hide');$('demoBox').style.display='none';document.body.classList.add('spec');
  ['modeBtn','ergBox','latBox','onlineBtn','settingsBtn','endBtn'].forEach(id=>$(id).style.display='none');
  $('specBox').classList.remove('hide');setCam(4,true);
  const W=riders[0];W.src='trainer';W.lastData=Infinity;W.model.g.visible=false;
  if(Acc)Acc.onChange=null;
  if(!N||!N.watch){specEnd('Sledování se nenačetlo, obnov stránku.');return;}
  N.onSpec=specGot;N.onStatus=()=>{const st=N.status;if(st==='specfull')specEnd('Na tenhle trénink se už dívá moc lidí (nejvýš 20). Zkus to později.');
    else if(st==='denied')specEnd('Sledovat teď nejde: chybí přihlášení nebo schválená přezdívka.');};
  if(!N.watch('trenink',SPEC.room))specEnd('Špatný odkaz na trénink.');
  addEventListener('pagehide',()=>{try{N.leave();}catch(e){}});}
$('spPrev').onclick=()=>specNext(-1);$('spNext').onclick=()=>specNext(1);
$('spCam').onclick=()=>cycleCam();
$('netList').addEventListener('click',e=>{if(!SPEC)return;const el=e.target.closest('[data-k]');if(el)specSelect(el.dataset.k);});
$('specRetry').onclick=()=>location.reload();

// ---------- úvodní obrazovka: karty jezdců ----------
function startRide(){for(const X of riders)if(X.src!=='trainer')X.src='demo';$('setup').classList.add('hide');syncDemo();refreshButtons();}
function setupStatus(R){const el=document.querySelector('#riderCards [data-i="'+R.i+'"]');if(!el)return;
  el.querySelector('.st-tr').textContent='Trenažér: '+R.st.tr;el.querySelector('.st-hr').textContent='Pás: '+R.st.hr;el.querySelector('.st-core').textContent='CORE: '+R.st.core;el.querySelector('.st-di2').textContent='Páčky: '+R.st.di2;
  el.querySelector('[data-act=tr]').classList.toggle('primary',R.src!=='trainer');}
function renderSetup(){const multi=riders.length>1;
  $('riderCards').innerHTML=riders.map((R,k)=>'<div class="rc'+(multi?' multi':'')+'" data-i="'+k+'" style="--c:'+colOf(R)+'">'+
    (multi?'<div class="rh"><input class="nm" data-f="name" maxlength="16" value="'+esc(R.p.name)+'"><button class="x" data-act="rm" title="Odebrat jezdce">✕</button></div>':'')+
    (multi&&R.i>0?'<div class="st">Jméno uvidí ostatní v online jízdě – stačí přezdívka.</div>':'')+
    '<button class="big primary" data-act="tr">Připojit trenažér</button><div class="st st-tr"></div>'+
    '<div class="pair2"><button data-act="hr">Hrudní pás</button><button data-act="core">🌡️ CORE</button><button data-act="di2">Páčky Di2</button></div><div class="st st-hr"></div><div class="st st-core"></div><div class="st st-di2"></div>'+
    '<label class="ck"><input type="checkbox" data-f="ro"'+(R.p.ro?' checked':'')+'> 🔒 Jen číst watty (trenažér řídí Garmin nebo jiné zařízení)</label>'+
    '<label>'+(multi?'Hmotnost':'Tvoje hmotnost')+' (kg) <input data-f="mass" type="number" min="30" max="200" step="1" value="'+R.p.mass+'"></label>'+
    '<label>FTP (W) <input data-f="ftp" type="number" min="50" max="600" step="5" value="'+R.p.ftp+'"></label>'+
    (multi?'<label>Dres <select data-f="team">'+TEAMS.map(t=>'<option value="'+t.id+'"'+(t.id===R.p.team?' selected':'')+'>'+t.n+'</option>').join('')+'</select></label>':'')+
    '</div>').join('');
  riders.forEach(setupStatus);
  $('addRider').style.display=riders.length<MAX_RIDERS?'':'none';
  $('startBtn').textContent=riders.some(X=>X.src==='trainer')?'Jet':'Jet (bez trenažéru = demo)';}
$('riderCards').addEventListener('click',e=>{const b=e.target.closest('button');if(!b)return;const R=riders[+b.closest('.rc').dataset.i];if(!R)return;
  const a=b.dataset.act;if(a==='tr')connectTrainer(R);else if(a==='hr')connectHr(R);else if(a==='core')connectCore(R);else if(a==='di2')connectDi2(R);
  else if(a==='rm'){removeRider(R.i);renderSetup();}});
$('riderCards').addEventListener('change',e=>{const f=e.target.dataset.f;if(!f)return;const R=riders[+e.target.closest('.rc').dataset.i];if(!R)return;
  if(f==='name'){R.p.name=e.target.value.trim().slice(0,16)||'Jezdec '+(R.i+1);}
  else if(f==='ro'){R.p.ro=!!e.target.checked;R.trainer.readOnly=R.p.ro;
    if(R.p.ro){R.trainer.controlled=false;clearTimeout(R.trainer._retryT);}else if(R.trainer.device)toast(nameOf(R)+'řízení odporu platí po novém připojení trenažéru',2500);setupStatus(R);}
  else if(f==='team'){R.p.team=e.target.value;makeModel(R);e.target.closest('.rc').style.setProperty('--c',colOf(R));}
  else{const v=+e.target.value;if(v>0)R.p[f]=v;}
  saveCfg();});
$('addRider').onclick=()=>{if(riders.length>=MAX_RIDERS)return;if(Bots.mode)Bots.stop();const p=newProfile(riders.length);CFG.riders.push(p);saveCfg();
  const back=Math.min(...riders.map(X=>X.s)),R=addRider(p);R.s=back-3;R.lapIdx=null;renderSetup();};
$('startBtn').onclick=startRide;

function showSummary(){const cols=riders;const multi=cols.length>1;
  const rows=[['Čas',X=>fmtH(X.time)],['Vzdálenost',X=>(X.dist/1000).toFixed(2)+' km'],['Průměrná rychlost',X=>X.time>0?(X.dist/X.time*3.6).toFixed(1)+' km/h':'–'],
    ['Průměrný výkon',X=>X.time>0?Math.round(X.energyJ/X.time)+' W':'–'],['Maximální výkon',X=>Math.round(X.maxP)+' W'],['Energie',X=>Math.round(X.energyJ/1000)+' kJ'],
    ['Kol',X=>X.laps.length],['Nejlepší kolo',X=>{const b=X.laps.length?Math.min(...X.laps):null;return b?fmt(b)+(multi?'':' ('+(153.846/b*3.6).toFixed(1)+' km/h)'):'–';}]];
  $('sumBody').innerHTML=(multi?'<tr><td></td>'+cols.map(X=>'<td style="color:'+colOf(X)+'">'+esc(X.p.name)+'</td>').join('')+'</tr>':'')+
    rows.concat(cols.some(X=>X.coreMax!=null||X.hsiMax!=null)?[['Max. tělesná teplota',X=>X.coreMax!=null?X.coreMax.toFixed(1).replace('.',',')+' °C':'–'],
      ['Max. HSI',X=>X.hsiMax!=null?X.hsiMax.toFixed(1).replace('.',',')+' (zóna '+heatZone(X.hsiMax)+')':'–'],
      ['Čas v tepelných zónách 1/2/3/4',X=>X.hsiMax!=null?X.hsiZt.map(t=>Math.round(t/60)).join(' / ')+' min':'–']]:[]).map(([a,f])=>'<tr><td>'+a+'</td>'+cols.map(X=>'<td>'+f(X)+'</td>').join('')+'</tr>').join('');
  $('summary').classList.remove('hide');}

// obrazovka nezhasne
let wake=null;async function keepAwake(){try{if(navigator.wakeLock&&!wake){wake=await navigator.wakeLock.request('screen');wake.addEventListener('release',()=>wake=null);}}catch(e){}}
document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='visible')keepAwake();});keepAwake();

// ---------- jízda s boty: Madison s parťákem a trénink ve skupině ----------
// Madison: střídáš se s jedním botem. Kdo jede, jede dole naplno, druhý odpočívá nahoře.
//   Po odjetí směny se parťák postaví vedle tebe a hodíte se: kanál 3 = hodíš parťáka, kanál 1 = necháš se hodit
//   (nebo přeřazení na těžší, W, PageUp, mezerník = hod v obou rolích).
// Skupina: vláček po modré (stayerské) čáře, ty + 1–4 boti. Špice jede nejvíc wattů, každá další pozice o krok méně.
//   Kanál 3 (nebo přeřazení na lehčí, S, PageDown) = ten, kdo je na špici, vystřídá: vyjede nahoru a zařadí se dozadu.
//   Vláček jede rychlostí, kterou dají watty špice bez závětří; trenažér drží v ERG watty tvé pozice.
const Bots=(()=>{
  const NAMES=['Karel','Jirka','Tomáš','Pepa'],B={mode:null,list:[],NAMES};
  const BOT_TEAMS=['sparta','favorit','pardus','dukla','germany','wc'];
  const BLUE=LINES[2].w,HIGH=LINES[3].w,SP=2.0,REST=28/3.6;
  const D=Object.assign({madDown:300,madUp:150,madKmh:45,madLaps:2,grpBots:4,grpW:250,grpStep:5,grpPull:1,coinN:3},CFG.bots||{});CFG.bots=D;
  const lapd=d=>d-L0*Math.round(d/L0);
  const pFor=(v,m,draft)=>(CRR*m*G+0.5*RHO*CFG.cda*(draft?0.67:1)*v*v)*v;
  function vForP(P,m){let lo=0,hi=30;for(let i=0;i<40;i++){const v=(lo+hi)/2;if(pFor(v,m,false)>P)hi=v;else lo=v;}return lo;}
  function mk(k,tm){const used=R0().p.team,teams=BOT_TEAMS.filter(t=>t!==used);if(tm&&BOT_TEAMS.includes(tm))teams[k%teams.length]=tm;
    const M=V.makeRider({team:teams[k%teams.length],num:31+k,discR:true,discF:true,aero:false,shoe:0xffffff,skin:SKINS[(k+1)%4],hair:HAIRS[(k+2)%4]});V.shadowify(M.g);
    return {bot:true,k,name:NAMES[k],team:teams[k%teams.length],s:0,w:BLUE,v:0,dist:0,power:0,cadence:0,crank:0,lean:{v:0},model:M,draft:false,slot:0,up:false};}
  function clear(){for(const b of B.list){scene.remove(b.model.g);anim.delete(b.model);}B.list.length=0;}
  const box=()=>$('botBox');

  // ---- Madison ----
  const M={active:'user',from:0,done:false,ready:false,n:0,come:false,click:-1e9,pclick:-1e9};
  function startMadison(){const R=riders[0],b=mk(0);B.list.push(b);
    b.s=R.s+15;b.w=HIGH;b.v=REST;Object.assign(M,{active:'user',from:R.dist,done:false,ready:false,n:0,come:false});}
  // kde stojí ten, kdo přijíždí na hod: vedle jezdce, 0,8 m výš (nebo níž, když to nejde)
  const above=w=>w+0.8<=TW-0.4?w+0.8:w-0.8,below=w=>w-0.8>=0.15?w-0.8:w+0.8;
  // přirozené dojíždění: kdo odpočívá, jede nahoře pomalu (bot REST, ty svými watty nahoře), kdo jede, ho po směně dojede zezadu.
  // Bot nikde uměle nečeká ani nebrzdí: když ho po směně zrovna předjedeš (nebo on tebe), dojíždí se o kolo dál.
  // páčky Di2 připojené = jezdec řídí výšku a hod sám; bez nich jede jako bot (v4.46)
  // páčky = Di2 na řídítkách nebo páčky přímo na kole (Tacx NEO Bike)
  const levers=R=>!!(R&&((R.di2&&R.di2.device&&R.di2.device.gatt&&R.di2.device.gatt.connected)||(R.trainer&&R.trainer.leversGear)));
  const AUTO_RIDE=0.6,AUTO_COME=1.6,CLICK_OK=4000;   // výška: kdo jede (mezi černou a sprinterskou), odpočívající při dojíždění (nad ním), jinak nahoře; klik platí 4 s
  function autoLine(R,riding,come){const w=riding?AUTO_RIDE:come?AUTO_COME:HIGH;if(Math.abs(R.wWant-w)>0.01){R.wWant=w;R.line=nearestLine(w);R.hold=0;}}
  function stepMadison(dt){if(G.on){stepPair(dt);return;}const R=riders[0],b=B.list[0],RACE=D.madKmh/3.6,gap=lapd(b.s-R.s);let vT,wT;
    if(M.active==='user'){M.done=R.dist-M.from>=D.madLaps*L0;M.come=false;
      const near=M.done&&gap>-1.2&&gap<8;   // dojíždíš ho: rozjede se a postaví se vedle tebe
      if(!near){wT=HIGH;vT=M.done?Math.max(2,Math.min(REST,R.v-1.5)):REST;}   // jedeš-li pomaleji než on, zvolní, ať ho dojedeš
      else{wT=above(R.w);vT=Math.max(REST*0.6,R.v-clamp((gap-0.3)*0.2,-0.3,7));}
      M.ready=M.done&&gap>-1.2&&gap<1.6&&Math.abs(b.w-above(R.w))<0.3;}
    else{const ug=-gap;M.done=b.dist-M.from>=D.madLaps*L0;   // ug > 0: ty jedeš před botem
      const near=M.done&&ug>-1.2&&ug<15;   // po směně tě dojíždí zezadu, pod tebou
      M.come=M.done&&ug>-1.2&&ug<22;   // už je blízko: sjeď dolů (watty se přepnou až po hodu)
      if(!near){vT=M.done?Math.max(RACE,R.v+1.5):RACE;wT=LINES[0].w;if(ug>0&&ug<5&&Math.abs(R.w-wT)<0.8)wT=Math.min(TW-0.4,R.w+0.8);}   // po směně tě dojede, i když se rozjedeš rychleji než on
      else{wT=below(R.w);vT=Math.max(0,R.v+clamp(0.25*(ug+0.2),-0.8,6));}
      M.ready=M.done&&ug>-1.2&&ug<1.6&&Math.abs(b.w-below(R.w))<0.3&&R.w<HIGH-0.2&&R.v>5;}
    if(!levers(R)){autoLine(R,M.active==='user',M.come);if(M.ready){throwNow();return;}}   // bez páček jako bot: výška sama, hod sám
    b.v+=clamp(vT-b.v,-2.5*dt,2*dt);b.w+=clamp(wT-b.w,-0.9*dt,0.9*dt);
    b.s+=b.v*dt/stretch(b.s,b.w);b.dist+=b.v*dt;b.power=pFor(b.v,83,false);b.cadence=b.v>1?90+b.v*1.5:0;
    if(R.src!=='trainer')R.demoP=target();
}
  function throwNow(){if(G.on){pairThrow(G.peer===null?null:M.active==='user'?G.peer:N.me,true);return;}const R=riders[0],b=B.list[0];M.n++;
    if(M.active==='user'){b.v=Math.max(b.v,R.v)+1.8;R.v=Math.max(0,R.v-0.5);M.active='bot';M.from=b.dist;flash('Hod! Jede '+b.name+', vyjeď nahoru a odpočívej');}
    else{R.v+=1.8;b.v=Math.max(0,b.v-0.5);M.active='user';M.from=R.dist;flash('Hod! Jedeš ty · '+D.madLaps+' '+(D.madLaps<5?'kola':'kol')+' naplno');}
    M.ready=false;M.done=false;M.come=false;}
  // ---- Vojtovy mince ----
  // Na dráze leží D.coinN mincí v různé výšce (čáry LINES: černá … u mantinelu), sbírá se vjetím do mince; za sebranou hned nová jinde.
  // Jen lokálně (nic se neposílá), trenažér jede v tom režimu, který máš nastavený (ERG / simulace).
  const C={list:[],fx:[],n:0,t:0,lastW:null,geo:null,mats:null};
  const CW=LINES.map(l=>l.w),COIN_R=0.5,COIN_H=1.1,_cp=new THREE.Vector3();
  function coinAssets(){if(C.geo)return;
    const tx=new THREE.TextureLoader().load('img/vojta-coin.webp?v=4.33');tx.minFilter=THREE.LinearMipmapLinearFilter;
    const face=new THREE.MeshBasicMaterial({map:tx}),rim=new THREE.MeshStandardMaterial({color:0xd4aa3c,metalness:0.7,roughness:0.35});
    C.geo={face:new THREE.CircleGeometry(COIN_R,48),rim:new THREE.CylinderGeometry(COIN_R,COIN_R,0.06,48,1,true)};C.mats={face,rim};}
  function coinMesh(){coinAssets();const g=new THREE.Group(),spin=new THREE.Group();g.add(spin);
    const f1=new THREE.Mesh(C.geo.face,C.mats.face);f1.position.z=0.031;
    const f2=new THREE.Mesh(C.geo.face,C.mats.face);f2.position.z=-0.031;f2.rotation.y=Math.PI;   // zezadu taky nezrcadlově
    const rim=new THREE.Mesh(C.geo.rim,C.mats.rim);rim.rotation.x=Math.PI/2;spin.add(f1,f2,rim);g.userData.spin=spin;return g;}
  // nová mince: aspoň COIN_AHEAD m před jezdcem a co nejdál od ostatních (cíl COIN_GAP m, při víc mincích míň, ať se vejdou na kolo)
  const COIN_AHEAD=40,COIN_GAP=35;
  function spawnCoin(){const R=riders[0],ws=CW.filter(x=>x!==C.lastW),w=ws[Math.floor(Math.random()*ws.length)];
    const live=C.list.filter(c=>c.pop==null),want=Math.min(COIN_GAP,L0/(live.length+2));let s=R.s+COIN_AHEAD,best=-1;
    for(let t=0;t<40;t++){const x=R.s+COIN_AHEAD+Math.random()*(L0-COIN_AHEAD-8);
      const d=live.reduce((m,c)=>Math.min(m,Math.abs(lapd(c.s-x))),L0);if(d>best){best=d;s=x;}if(d>=want)break;}
    C.lastW=w;placeCoin(s,w);}
  function placeCoin(s,w){const f=frameAt(s),g=coinMesh();surf(s,w,_cp);
    g.position.set(_cp.x-f.nx*Math.sin(f.b)*COIN_H,_cp.y+Math.cos(f.b)*COIN_H,_cp.z-f.nz*Math.sin(f.b)*COIN_H);   // kolmo nad povrchem klopení
    g.rotation.y=Math.atan2(f.fx,f.fz);g.userData.spin.rotation.y=Math.random()*6;scene.add(g);
    C.list.push({s,w,g,pop:null,y0:g.position.y});}
  // divák: mince od hostitele (pole [s, w]); co zmizelo, bylo sebráno → roztočí se a zmizí
  function specCoins(arr){const L=Array.isArray(arr)?arr.slice(0,10).filter(q=>Array.isArray(q)&&Number.isFinite(+q[0])&&Number.isFinite(+q[1])).map(q=>[+q[0],clamp(+q[1],0,TW)]):[];
    for(const c of C.list)if(c.pop==null&&!L.some(q=>Math.abs(q[0]-c.s)<0.02&&Math.abs(q[1]-c.w)<0.02))c.pop=0;
    for(const q of L)if(!C.list.some(c=>c.pop==null&&Math.abs(q[0]-c.s)<0.02&&Math.abs(q[1]-c.w)<0.02))placeCoin(q[0],q[1]);}
  function clearCoins(){for(const c of C.list)scene.remove(c.g);C.list.length=0;for(const f of C.fx)fxDrop(f);C.fx.length=0;}
  function startCoins(){Object.assign(C,{n:0,t:0,lastW:null,ps:null});clearCoins();const n=clamp(D.coinN,1,10);for(let i=0;i<n;i++)spawnCoin();}
  function stepCoins(dt){const R=riders[0],ps=C.ps==null?R.s:C.ps;C.ps=R.s;C.t+=dt;let live=0;
    for(const c of C.list){if(c.pop!=null)continue;const d0=lapd(c.s-ps),d1=lapd(c.s-R.s);
      // zásah = jezdec je u mince, nebo ji za tenhle krok přejel (při nízkých FPS)
      if((Math.abs(d1)<0.7||(d0>0&&d1<0&&d0-d1<30))&&Math.abs(c.w-R.w)<0.6){c.pop=0;C.n++;coinPop(C.n,'coinN');}else live++;}
    const n=clamp(D.coinN,1,10);for(;live<n;live++)spawnCoin();
    for(let i=C.list.length-1;i>=0&&live>n;i--){const c=C.list[i];if(c.pop==null){scene.remove(c.g);C.list.splice(i,1);live--;}}}
  // sebraná mince: vyskočí nahoru, roztočí se, krátce zvětší a zmenší do ztracena; kolem vybuchnou zlaté jiskry a zazáří kruh (coinFx)
  const POP_T=0.75,FX_T=1.0,FX_N=36;
  function fxTex(){if(C.fxTx)return C.fxTx;const c=document.createElement('canvas');c.width=c.height=64;const g=c.getContext('2d'),gr=g.createRadialGradient(32,32,0,32,32,32);
    gr.addColorStop(0,'rgba(255,250,210,1)');gr.addColorStop(0.35,'rgba(255,210,80,.9)');gr.addColorStop(1,'rgba(255,170,20,0)');g.fillStyle=gr;g.fillRect(0,0,64,64);
    return C.fxTx=new THREE.CanvasTexture(c);}
  // fv = rychlost jezdce po dráze: jiskry i mince letí s ním dopředu, ať kamera za jezdcem neprojede skrz ně
  function coinFx(p,fv){const pos=new Float32Array(FX_N*3),vel=[];
    for(let k=0;k<FX_N;k++){pos.set([p.x,p.y,p.z],k*3);const a=Math.random()*Math.PI*2,u=Math.random()*2-1,r=Math.sqrt(1-u*u),sp=2.5+Math.random()*3.5;
      vel.push(r*Math.cos(a)*sp+fv.x,Math.abs(u)*sp+1.5,r*Math.sin(a)*sp+fv.z);}
    const geo=new THREE.BufferGeometry();geo.setAttribute('position',new THREE.BufferAttribute(pos,3));
    const pts=new THREE.Points(geo,new THREE.PointsMaterial({map:fxTex(),size:0.32,transparent:true,depthWrite:false,blending:THREE.AdditiveBlending}));
    const ring=new THREE.Sprite(new THREE.SpriteMaterial({map:fxTex(),transparent:true,depthWrite:false,blending:THREE.AdditiveBlending}));ring.position.copy(p);
    scene.add(pts,ring);C.fx.push({pts,ring,vel,fv,t:0});}
  function fxDrop(f){scene.remove(f.pts,f.ring);f.pts.geometry.dispose();f.pts.material.dispose();f.ring.material.dispose();}
  function drawFx(dt){for(let i=C.fx.length-1;i>=0;i--){const f=C.fx[i];f.t+=dt;const k=f.t/FX_T;if(k>=1){fxDrop(f);C.fx.splice(i,1);continue;}
    const P=f.pts.geometry.attributes.position,a=P.array,v=f.vel;
    const d=Math.exp(-2.2*dt);for(let j=0;j<FX_N;j++){v[j*3+1]-=6*dt;v[j*3]=f.fv.x+(v[j*3]-f.fv.x)*d;v[j*3+2]=f.fv.z+(v[j*3+2]-f.fv.z)*d;a[j*3]+=v[j*3]*dt;a[j*3+1]+=v[j*3+1]*dt;a[j*3+2]+=v[j*3+2]*dt;}
    P.needsUpdate=true;f.pts.material.opacity=1-k*k;f.pts.material.size=0.32*(1-0.5*k);
    f.ring.position.x+=f.fv.x*dt;f.ring.position.z+=f.fv.z*dt;const r=Math.min(1,f.t/0.45);f.ring.scale.setScalar(0.6+3.4*r);f.ring.material.opacity=0.9*(1-r);}}
  function drawCoins(dt){for(let i=C.list.length-1;i>=0;i--){const c=C.list[i];c.g.userData.spin.rotation.y+=dt*(c.pop==null?1.8:16);
    if(c.pop!=null){if(!c.fv){const own=!SPEC||(SP.sel===SP.coinOwner&&riders[0].model.g.visible),f=frameAt(c.s),sp=own?Math.min(25,riders[0].v||0)*0.9:0;c.fv={x:f.fx*sp,z:f.fz*sp};coinFx(c.g.position,c.fv);}
      c.pop+=dt;c.g.position.x+=c.fv.x*dt;c.g.position.z+=c.fv.z*dt;const k=Math.min(1,c.pop/POP_T);
      c.g.position.y=c.y0+1.6*(1-(1-k)*(1-k));   // vyskočí, nahoře zpomalí
      c.g.scale.setScalar(k<0.18?1+0.6*k/0.18:1.6*(1-(k-0.18)/0.82)**2+0.001);
      if(k>=1){scene.remove(c.g);C.list.splice(i,1);}}}
    if(C.fx.length)drawFx(dt);}
  function flash(t){const el=$('lapFlash');el.textContent=t;el.classList.remove('show');void el.offsetWidth;el.classList.add('show');}

  // ---- skupina ----
  const Q={order:[],head:0,pull:0,v:0};
  function startGroup(){const R=riders[0],n=clamp(D.grpBots,1,4);
    for(let k=0;k<n;k++)B.list.push(mk(k));
    Q.order=[...B.list,R];Q.head=R.s+n*SP;Q.pull=0;
    Q.order.forEach((X,i)=>{X.slot=i;X.up=false;X.w=BLUE;X.s=Q.head-i*SP;});
    Q.v=Math.max(R.v,vForP(D.grpW,R.p.mass+BIKE)*0.9);R.wWant=BLUE;R.line=2;R.hold=0;}
  const myIdx=()=>Q.order.indexOf(riders[0]);
  // Madison: watty se přepínají až hodem – kdo jede (od hodu do hodu), má watty „dole“, kdo odpočívá, watty „nahoře“
  const madDown=()=>M.active==='user';
  // ve vláčku: v háku watty své pozice, mimo hák (na špici, nahoře, vedle) watty špice
  function target(){if(B.mode==='coins')return null;if(B.mode==='madison')return madDown()?D.madDown:D.madUp;const i=myIdx();return i>0&&riders[0].draft?Math.max(50,D.grpW-D.grpStep*i):D.grpW;}
  function rotate(){const L=Q.order.shift();Q.order.push(L);Q.head-=SP;for(const X of Q.order)X.slot-=1;L.up=true;Q.pull=0;rotToast(L);}
  function rotToast(L){toast(L===riders[0]?'Střídáš: vyjíždíš nahoru a zařadíš se dozadu':(L.name+' střídá, na špici je '+(Q.order[0]===riders[0]?'ty':Q.order[0].name)),2000);}
  function stepGroup(dt){const R=riders[0],m=R.p.mass+BIKE,lead=!G.on||G.auth;
    if(lead)Q.v+=(vForP(G.on?G.gw:D.grpW,m)-Q.v)*Math.min(1,dt*0.4);
    Q.head+=Q.v*dt/stretch(Q.head,BLUE);Q.pull+=Q.v*dt;
    if(!lead&&G.hT){let t=G.h+G.v*(performance.now()-G.hT)/1000/stretch(G.h,BLUE);t+=L0*Math.round((Q.head-t)/L0);   // dotažení na vedoucího
      if(Math.abs(t-Q.head)>12)Q.head=t;else Q.head+=(t-Q.head)*Math.min(1,dt*1.5);}
    if(lead&&D.grpPull>0&&Q.pull>=D.grpPull*L0)rotate();
    if(G.on&&G.auth)groupSync(dt);   // špice (bot i ty) vystřídá sama po nastavených kolech
    const lvR=latNow(R,B.latV(R),dt);
    if(R.hold){R.wWant=clamp(R.wWant+R.hold*HOLD_V*(lvR/0.9)*dt,LINES[0].w,LINES[LINES.length-1].w);R.line=nearestLine(R.wWant);}
    readPower(R);
    Q.order.forEach((X,i)=>{const s0=X.s,ds0=X.slot;
      if(X.slot<i)X.slot=Math.min(i,X.slot+0.5*dt);else if(X.slot>i)X.slot=Math.max(i,X.slot-0.6*dt);
      const moving=Math.abs(X.slot-i)>0.35;if(!moving&&X.slot===i)X.up=false;
      // ty jezdíš nahoru a dolů, jak chceš (šipky, páčky); při střídání tě to vyveze aspoň nad vláček
      if(X.remote){X.s=Q.head-X.slot*SP;X.v=Q.v;return;}   // druhý člověk: kreslí se z jeho vlastních dat (net), tady jen místo ve vláčku
      const wT=X.bot?(X.up&&moving?BLUE+1.1:BLUE):(X.up&&moving?Math.max(R.wWant,BLUE+1.1):R.wWant);const lv=X.bot?0.9:X===R?lvR:B.latV(X);X.w+=clamp(wT-X.w,-lv*dt,lv*dt);
      X.s=Q.head-X.slot*SP;X.v=Math.max(0,Q.v-(X.slot-ds0)/dt*SP);X.draft=i>0&&!X.up&&(X.bot||Math.abs(X.w-BLUE)<0.6);
      if(X.bot){X.dist+=X.v*dt;X.power=Math.max(0,D.grpW-D.grpStep*i);X.cadence=95;}
      else if(X===R){R.gradeNow=0;tally(R,dt,X.v*dt);}});
    if(R.src!=='trainer')R.demoP=target();
    applyResistance(R,false);}

  // ---- spolu online (v4.45): skupina a Madison s lidmi z online místnosti ----
  // Kdo jízdu spustí (vedoucí, G.lead), pošle všem 'bst'. Kdo má novou verzi, odpoví 'bok' (stará verze událost ignoruje = nepřidá se).
  // Skupina: vláček počítá jen vedoucí a ~3× za s posílá 'bgs' (čelo h v kole, rychlost, pořadí); ostatní ho dotahují. Každý řídí jen svou výšku.
  //   Ostatní lidé jsou ve vláčku jako zástupci (remote), kreslí se z vlastních dat (net). Střídání u ne-vedoucích = 'brot' vedoucímu.
  // Madison: dva lidé bez bota. Každý jede svou fyzikou, hod pošle 'mth' {n, a = kdo teď jede}; obě strany přepnou ERG.
  const G={on:false,gw:250,okT:0,rotT:0,mylv:false,plv:false,g:0,lead:null,auth:false,mode:null,peer:null,ok:false,h:0,v:0,hT:0,syncT:0,t0:0,D0:null,ph:new Map(),bt:[],gone:0,want:[]};
  const SHARED_D=['grpBots','grpPull','madLaps'];   // watty (ERG) má každý svoje; rychlost vláčku podle špice vedoucího (G.gw)
  function sharePeers(){if(!N||!netWant||SPEC||(N.status!=='lobby'&&N.status!=='race'))return [];return N.members().filter(k=>k!==N.me);}
  const nick=k=>{const n=N&&N.name(k);return n&&n.nick||'Hráč';};
  function ph(k){let X=G.ph.get(k);if(!X){X={key:k,remote:true,name:nick(k),s:0,w:BLUE,v:0,dist:0,slot:0,up:false};G.ph.set(k,X);}X.name=nick(k);return X;}
  const gid=X=>X.bot?'b'+X.k:X.remote?X.key:N.me;
  function startShared(mode){if(SPEC)return;if(riders.length>1){toast('Jízda s boty jde jen s jedním jezdcem na tomhle zařízení.');return;}
    const pe=sharePeers();if(!pe.length){toast('V místnosti teď nikdo jiný není.');return;}
    if(mode==='madison'&&pe.length!==1){toast('Madison ve dvou jde, jen když jste v místnosti dva.');return;}
    B.start(mode==='madison'?'madison':'group');clear();   // Madison bez bota; skupina: boti znovu s týmy, které vidí všichni
    Object.assign(G,{on:true,g:1+Math.floor(Math.random()*1e9),lead:N.me,auth:true,mode,peer:mode==='madison'?pe[0]:null,ok:false,hT:0,syncT:0,t0:performance.now(),D0:null,gone:0,want:pe.slice(0,15)});G.ph.clear();
    if(mode==='group'){const R=riders[0],n=clamp(D.grpBots,1,4);for(let k=0;k<n;k++)B.list.push(mk(k));G.bt=B.list.map(b=>b.team);
      Q.order=[...B.list,R];Q.order.forEach((X,i)=>{X.slot=i;X.up=false;X.w=BLUE;X.s=Q.head-i*SP;});}
    else G.bt=[];
    const sd={grpW:D.grpW};for(const k of SHARED_D)sd[k]=D[k];G.gw=D.grpW;
    G.mylv=levers(riders[0]);G.plv=false;N.event('bst',{g:G.g,m:mode,d:sd,bt:G.bt,to:G.want,lv:G.mylv?1:0});
    toast(mode==='madison'?'Madison s '+nick(G.peer)+': začínáš ty, '+nick(G.peer)+' odpočívá nahoře.':'Skupina spolu: čekám, kdo se přidá…',4000);}
  // druhý člověk v Madisonu (data z online jízdy)
  function mate(){if(!G.on)return B.list[0];const X=net.get(G.peer);return X&&X.ok?{name:X.name,s:X.s,w:X.w,v:X.v,ok:true}:{name:nick(G.peer),s:riders[0].s+50,w:HIGH,v:0,ok:false};}
  function stepPair(dt){const R=riders[0],X=net.get(G.peer);
    if(R.src!=='trainer')R.demoP=target();
    if(!G.ok||!X||!X.ok){M.ready=M.come=false;return;}
    if(M.from==null)M.from=M.active==='user'?R.dist:X.s;
    if(M.active==='user'){M.done=R.dist-M.from>=D.madLaps*L0;M.come=false;const gap=lapd(X.s-R.s),dw=Math.abs(X.w-R.w);
      M.ready=M.done&&gap>-1.5&&gap<2&&dw>0.3&&dw<1.8;}
    else{const ug=lapd(R.s-X.s),dw=Math.abs(X.w-R.w);M.done=X.s-M.from>=D.madLaps*L0;
      M.come=M.done&&ug>-1.5&&ug<22;M.ready=M.done&&ug>-1.5&&ug<2&&dw>0.3&&dw<1.8&&R.v>5;}
    if(!levers(R))autoLine(R,M.active==='user',M.come);
    if(M.active==='user'&&M.ready&&pairClicks().ok)pairThrow(G.peer,true);}
  // kdo má páčky, musí kliknout (klik platí CLICK_OK); kdo je nemá, je „kliknutý“ sám. Nikdo nemá = hod sám.
  function pairClicks(){const t=performance.now(),me=!levers(riders[0])||t-M.click<CLICK_OK,pe=!G.plv||t-M.pclick<CLICK_OK;return {ok:me&&pe,me,pe};}
  // a = kdo po hodu jede; local = hod jsem udělal já (pošle se parťákovi)
  function pairThrow(a,local,n){const R=riders[0],X=net.get(G.peer);if(a==null)return;
    if(local){n=M.n+1;N.event('mth',{g:G.g,n,a});}else if(n!==M.n+1)return;   // stejný hod z obou stran naráz se započítá jednou
    M.n=n;M.ready=M.done=M.come=false;M.click=M.pclick=-1e9;
    if(a===N.me){R.v+=1.8;M.active='user';M.from=R.dist;flash('Hod! Jedeš ty · '+D.madLaps+' '+(D.madLaps<5?'kola':'kol')+' naplno');}
    else{R.v=Math.max(0,R.v-0.5);M.active='bot';M.from=X&&X.ok?X.s:null;flash('Hod! Jede '+nick(G.peer)+', vyjeď nahoru a odpočívej');}
    applyResistance(R,true);refreshButtons();}
  function groupSync(dt){if((G.syncT-=dt)>0)return;G.syncT=N.members().some(k=>N.viaServer(k))?1:0.33;   // přes server šetří kvótu Realtime
    const mem=new Set(N.members());let ch=false;
    for(let i=Q.order.length-1;i>=0;i--){const X=Q.order[i];if(X.remote&&!mem.has(X.key)){Q.order.splice(i,1);G.ph.delete(X.key);ch=true;toast(X.name+' odjel ze skupiny',2000);}}
    const h=((Q.head%L0)+L0)%L0;N.event('bgs',{g:G.g,h:+h.toFixed(2),v:+Q.v.toFixed(3),p:+Q.pull.toFixed(1),o:Q.order.map(gid)});}
  function gotSync(d){const R=riders[0];if(!Array.isArray(d.o)||d.o.length>24||!Number.isFinite(+d.h)||!Number.isFinite(+d.v))return;
    const old=Q.order,o=[];
    for(const id of d.o){if(typeof id!=='string')return;let X;
      if(id===N.me)X=R;else if(/^b[0-3]$/.test(id)){const k=+id[1];X=B.list.find(b=>b.k===k);if(!X){X=mk(k,G.bt[k]);B.list.push(X);}}
      else X=ph(id);if(!o.includes(X))o.push(X);}
    for(let i=B.list.length-1;i>=0;i--)if(!o.includes(B.list[i])){const b=B.list.splice(i,1)[0];scene.remove(b.model.g);anim.delete(b.model);}
    const first=!G.hT;G.h=((+d.h%L0)+L0)%L0;G.v=clamp(+d.v,0,30);G.hT=performance.now();Q.v=G.v;Q.pull=clamp(+d.p||0,0,L0*10);
    if(first){Q.head=G.h+L0*Math.round((R.s-G.h)/L0);o.forEach((X,i)=>{X.slot=i;X.up=false;X.w=X===R?R.w:BLUE;X.s=Q.head-i*SP;});
      R.wWant=BLUE;R.line=2;R.hold=0;toast('Jedeš ve skupině s '+o.filter(X=>X.remote).map(X=>X.name).concat('boty').join(', ')+'. Kanál 3 = střídání.',4000);}
    else{const L=old[0];if(L&&o.length>1&&o[o.length-1]===L&&o[0]!==L){L.up=true;for(const X of o)if(old.includes(X))X.slot-=1;rotToast(L);}   // vystřídal
      for(const X of o)if(!old.includes(X))X.slot=o.indexOf(X);}
    for(const k of [...G.ph.keys()])if(!o.some(X=>X.key===k))G.ph.delete(k);
    if(!o.includes(R)&&performance.now()-G.okT>2000){G.okT=performance.now();N.event('bok',{g:G.g,lv:G.mylv?1:0});}   // vedoucí mě vyřadil (výpadek): přihlásím se znovu
    Q.order=o;applyResistance(R,false);}
  B.inGroup=()=>!G.on||Q.order.includes(riders[0]);
  B.netEv=(from,k,d)=>{if(!d||typeof d!=='object'||SPEC)return;
    if(k==='bst'){if(!Array.isArray(d.to)||!d.to.includes(N.me))return;
      if(riders.length>1){N.event('bno',{g:d.g,why:'víc jezdců na zařízení'});return;}
      const m=d.m==='madison'?'madison':d.m==='group'?'group':null;if(!m||!Number.isFinite(d.g))return;
      if(G.on&&G.auth&&N.me<from&&performance.now()-G.t0<15000)return;   // spustili jsme naráz: vede menší klíč, ten druhý přijme můj 'bst'
      B.start(m);clear();const D0={};for(const k2 of SHARED_D)D0[k2]=D[k2];G.D0=D0;
      if(d.d&&typeof d.d==='object')for(const k2 of SHARED_D){const v=+d.d[k2],r=ROWS[k2];if(Number.isFinite(v))D[k2]=clamp(Math.round(v),r[2],r[3]);}
      const gw=d.d&&+d.d.grpW;G.gw=Number.isFinite(gw)?clamp(gw,80,1500):D.grpW;G.okT=0;G.rotT=0;
      Object.assign(G,{on:true,g:d.g,lead:from,auth:false,mode:m,peer:m==='madison'?from:null,ok:true,hT:0,syncT:0,t0:performance.now(),gone:0,bt:Array.isArray(d.bt)?d.bt.slice(0,4).map(String):[]});G.ph.clear();
      if(m==='madison'){Object.assign(M,{active:'bot',from:null,done:false,ready:false,n:0,come:false});box().classList.remove('hide');}
      else{Q.order=[];Q.head=riders[0].s;}
      G.mylv=levers(riders[0]);G.plv=!!d.lv;applyResistance(riders[0],true);refreshButtons();N.event('bok',{g:G.g,lv:G.mylv?1:0});
      toast(m==='madison'?'Madison s '+nick(from)+': jede '+nick(from)+', ty odpočívej nahoře.':nick(from)+' spustil jízdu ve skupině.',4000);return;}
    if(!G.on||d.g!==G.g)return;
    if(k==='bsp'){if(G.mode==='madison'||from===G.lead){B.stop(true,true);toast(nick(from)+' ukončil společnou jízdu',2500);}
      else if(G.auth){const i=Q.order.findIndex(X=>X.key===from);if(i>=0){Q.order.splice(i,1);G.ph.delete(from);G.syncT=0;toast(nick(from)+' odjel ze skupiny',2000);}}}
    else if(k==='bno'&&G.auth)toast(nick(from)+' se nepřidal ('+String(d.why||'').slice(0,40)+')',3000);
    else if(k==='bok'&&G.auth){if(G.mode==='madison'){if(from===G.peer){G.ok=true;G.plv=!!d.lv;}}
      else if(!Q.order.some(X=>X.key===from)){const X=ph(from);X.slot=Q.order.length;X.up=false;Q.order.push(X);G.syncT=0;toast(X.name+' jede ve skupině s tebou',2500);}}
    else if(k==='bgs'&&!G.auth&&from===G.lead&&G.mode==='group')gotSync(d);
    else if(k==='brot'&&G.auth&&G.mode==='group'&&Q.order.some(X=>X.key===from)&&performance.now()-G.rotT>1000){G.rotT=performance.now();rotate();}
    else if(k==='mlv'&&from===G.peer)G.plv=!!d.lv;
    else if(k==='mck'&&from===G.peer&&d.n===M.n+1)M.pclick=performance.now();
    else if(k==='mth'&&G.mode==='madison'&&from===G.peer&&Number.isInteger(d.n)&&(d.a===N.me||d.a===from))pairThrow(d.a,false,d.n);};
  // hlídání: odpojení z online, odchod parťáka nebo vedoucího, nikdo se nepřidal
  B.netWatch=dt=>{if(!G.on)return;const pe=sharePeers(),now=performance.now(),lv=levers(riders[0]);
    if(G.mode==='madison'&&lv!==G.mylv){G.mylv=lv;N.event('mlv',{g:G.g,lv:lv?1:0});}
    if(!pe.length&&!(G.mode==='group'&&G.auth)){B.stop(true,true);toast('Společná jízda skončila: nejsi online s ostatními',3000);return;}
    const need=G.mode==='madison'?G.peer:G.auth?null:G.lead;
    if(need&&!pe.includes(need)){if((G.gone+=dt)>5){B.stop(true,true);toast(nick(need)+' odjel, společná jízda skončila',3000);}}else G.gone=0;
    if(G.auth&&!G.ok&&G.mode==='madison'&&now-G.t0>6000){G.ok=true;B.stop(true);toast(nick(G.peer)+' se nepřidal – asi má starší verzi (obnov stránku)',4000);}
    if(!G.auth&&G.mode==='group'&&!G.hT&&now-G.t0>6000){B.stop(true,true);toast('Od '+nick(G.lead)+' nepřišla data skupiny',3000);}};
  B.shared=G;B.mad=M;B.order=()=>Q.order.map(X=>X.bot?'b'+X.k:X.remote?X.key:N?N.me:'me');
  // ---- společné ----
  B.start=mode=>{if(SPEC)return;if(riders.length>1){toast('Jízda s boty jde jen s jedním jezdcem na tomhle zařízení.');return;}
    B.stop(true);G.on=false;B.demo0=riders[0].demoP;B.mode=mode;if(mode==='madison')startMadison();else if(mode==='coins')startCoins();else startGroup();
    saveCfg();box().classList.toggle('hide',mode!=='madison');$('coinRow').classList.toggle('hide',mode!=='coins');applyResistance(riders[0],true);refreshButtons();
    if(mode!=='coins')toast(mode==='madison'?'Madison: jedeš ty. Po '+D.madLaps+' kolech přijede '+B.list[0].name+', hoď ho kanálem 3.'
      :'Skupina po modré čáře. Kanál 3 = střídání.',5000);};
  B.stop=(quiet,remote)=>{const was=B.mode;if(G.on){if(!remote&&N)N.event('bsp',{g:G.g});G.on=false;if(G.D0){Object.assign(D,G.D0);G.D0=null;}}
    clear();clearCoins();B.mode=null;lastH='';box().classList.add('hide');$('coinRow').classList.add('hide');
    if(was){const R=riders[0];if(R.src!=='trainer'&&B.demo0!=null){R.demoP=B.demo0;syncDemo();}applyResistance(R,true);if(was==='group'){R.wWant=BLUE;R.line=2;}refreshButtons();if(!quiet)toast('Jízda s boty skončila',1500);}};
  B.step=dt=>{if(B.mode==='coins')stepCoins(dt);else if(B.mode==='madison')stepMadison(dt);else if(B.mode==='group')stepGroup(dt);};
  // páčky: +1 těžší převod, −1 lehčí převod
  B.shift=(R,d)=>{if(!B.mode||R!==riders[0])return;
    if(B.mode==='madison'&&G.on){if(d<0)return;if(!M.done){toast('Teď se nestřídá',1200);return;}
      M.click=performance.now();N.event('mck',{g:G.g,n:M.n+1});if(!pairClicks().pe)toast('Čekám, až klikne '+nick(G.peer),1500);return;}
    if(B.mode==='madison'){if(d<0)return;if(M.ready)throwNow();else{toast(M.done?'Ještě ne: parťák není vedle tebe':'Teď se nestřídá',1200);}}
    else if(B.mode==='group'&&d<0){if(!G.on||G.auth)rotate();else if(N.event('brot',{g:G.g}))toast('Střídání…',800);}};
  // D-FLY kanál 3 = hodit parťáka (Madison, jedeš ty) / střídání (skupina), kanál 1 = nechat se hodit (Madison, jede parťák)
  B.dfly=(R,ch)=>{if(!B.mode||B.mode==='coins'||R!==riders[0])return;
    if(B.mode==='group'){if(ch===3)B.shift(R,-1);return;}
    if(G.on&&(ch===1||ch===3)){B.shift(R,1);return;}
    if((ch===3)===(M.active==='user'))B.shift(R,1);
    else if(M.ready)toast(ch===3?'Teď hází parťák tebe: kanál 1':'Teď házíš ty: kanál 3',1500);};
  B.action=()=>{if(B.mode==='madison')B.shift(riders[0],1);else if(B.mode==='group')B.shift(riders[0],-1);};
  B.target=target;
  B.coins=C;   // ladění: MT.Bots.coins
  B.coinFeed=()=>B.mode==='coins'?C.list.filter(c=>c.pop==null).map(c=>[+c.s.toFixed(2),+c.w.toFixed(2)]):null;   // pro diváky (specFeed)
  B.specCoins=specCoins;B.clearCoins=clearCoins;
  // rychlost nahoru/dolů: jezdci podle nastavení v menu ☰ (CFG.latV), boti 0,9 m/s
  B.latV=R=>R&&R.bot?0.9:clamp(+CFG.latV||2,0.3,4);
  B.ergLabel=()=>B.mode==='madison'?(madDown()?'dole':'nahoře'):'špice';
  // −/+ v menu a na klávesnici: ve skupině mění špici, v Madisonu watty té části, kterou právě jedeš
  B.ergBy=d=>{if(B.mode==='coins')return;const k=B.mode==='madison'?(madDown()?'madDown':'madUp'):'grpW';D[k]=clamp(D[k]+d,50,1500);saveCfg();applyResistance(riders[0],true);refreshButtons();};
  B.draw=dt=>{if(C.list.length||C.fx.length)drawCoins(dt);for(const b of B.list){place(b.model,b.s,b.w,b.v,dt,b.lean);b.crank+=b.cadence/60*2*Math.PI*dt;animate(b.model,dt,b.v,b.power,b.cadence,b.crank,300);}
};
  // název ovládacího prvku podle toho, čím jezdec hází: Di2 má kanály, NEO Bike řazení na packách
  const thr=R=>R&&R.trainer&&R.trainer.leversGear&&!(R.di2&&R.di2.device&&R.di2.device.gatt&&R.di2.device.gatt.connected)?'přeřaď na těžší':'kanál 3';
  const cat=R=>R&&R.trainer&&R.trainer.leversGear&&!(R.di2&&R.di2.device&&R.di2.device.gatt&&R.di2.device.gatt.connected)?'přeřaď na těžší':'kanál 1';
  let lastH='';
  B.hud=()=>{if(!B.mode)return;const R=riders[0],t=$('botTxt'),a=$('botAct');let h='',act='';
    if(R.lastErgT!==target()){R.lastErgT=target();refreshButtons();}   // ERG cíl v menu po střídání i po hodu
    if(B.mode==='coins'){const e=$('coinN');if(e.textContent!==String(C.n))e.textContent=C.n;return;}   // jen počítadlo vlevo, horní panel ne
    if(B.mode==='madison'){const b=mate(),left=x=>Math.max(0,D.madLaps-x/L0).toFixed(1).replace('.',',')+' kola';
      h='<b>Madison</b>'+(levers(R)?'':' <small>bez páček: výška a hod samy</small>')+' · hodů '+M.n+' · cíl <b>'+target()+' W</b> '+B.ergLabel()+(R.src==='trainer'?' (máš '+Math.round(R.pAvg3||0)+')':'')+'<br>';
      if(M.active==='user'){if(G.on&&!G.ok)h+='Čekám na '+esc(b.name)+'…';else if(!M.done)h+='Jedeš ty naplno · zbývá '+left(R.dist-M.from);
        else if(M.ready&&G.on){const c=pairClicks();h+='<span class="hot">'+esc(b.name)+' je vedle tebe'+(c.ok?'':!c.me?', hoď ho! ⬆ '+thr(R):' · čekám, až klikne')+'</span>';if(!c.me)act='Hod!';}
        else if(M.ready&&levers(R)){h+='<span class="hot">'+esc(b.name)+' je vedle tebe, hoď ho! ⬆ '+thr(R)+'</span>';act='Hod!';}
        else{const g=((b.s-R.s)%L0+L0)%L0;h+='Směna hotová, dojeď parťáka · '+g.toFixed(0)+' m před tebou';}}
      else{const ug=lapd(R.s-b.s);if(G.on&&!b.ok)h+='Čekám na data od '+esc(b.name)+'…';else if(!M.done)h+='Jede '+esc(b.name)+' · odpočívej nahoře · zbývá '+left(b.dist-M.from);
        else if((M.ready||G.on&&M.come)&&levers(R)){h+='<span class="hot">'+esc(b.name)+' je u tebe, chyť ruku! ⬆ '+cat(R)+'</span>';act='Hod!';}
        else if(M.come)h+='<span class="hot">Střídání! Sjeď dolů</span> · watty dole až po hodu · '+esc(b.name)+' '+Math.max(0,lapd(R.s-b.s)).toFixed(0)+' m za tebou';
        else h+='Směna hotová, '+esc(b.name)+' tě dojíždí · '+(((R.s-b.s)%L0+L0)%L0).toFixed(0)+' m za tebou · odpočívej';}}
    else if(G.on&&!G.auth&&!G.hT){h='<b>Skupina spolu</b> · čekám na data od '+esc(nick(G.lead))+'…';}
    else{const i=myIdx(),n=Q.order.length;
      h='<b>Skupina'+(G.on?' spolu':'')+'</b> · '+(Q.order.map(X=>X===R?'<u>ty</u>':esc(X.name)).join(' › '))+'<br>'+
        (i===0?'Jedeš na špici':'Jsi '+(i+1)+'. z '+n+(R.draft?'':' · mimo hák = watty špice'))+' · cíl <b>'+target()+' W</b>'+(R.src==='trainer'?' (máš '+Math.round(R.pAvg3||0)+')':'')+
        ' · '+(Q.v*3.6).toFixed(1)+' km/h<br><small>Kanál 3 = střídání'+(D.grpPull>0?' · špice střídá po '+D.grpPull+' '+(D.grpPull<2?'kole':'kolech')+' (i ty)':'')+' · kanál 2/4 = dolů/nahoru</small>';
      act=i===0?'Střídám':'Vystřídat špici';}
    if(R.src!=='trainer'){$('demoP').value=R.demoP;$('demoVal').textContent=R.demoP;}
    if(h!==lastH){t.innerHTML=h;lastH=h;}a.textContent=act;a.classList.toggle('hide',!act);};
  // nastavení v okně „Jízda s boty“
  const ROWS={madDown:['Watty dole (jedeš naplno)',5,50,1500,'W'],madUp:['Watty nahoře (odpočinek)',5,50,1500,'W'],madKmh:['Parťák jede naplno',1,25,70,'km/h'],madLaps:['Směna',1,1,10,'kol*'],
    grpBots:['Počet botů',1,1,4,''],grpW:['Špice',5,80,1500,'W'],grpStep:['Každá další pozice míň o',1,0,50,'W'],grpPull:['Střídání na špici po',1,0,10,'kol* (0 = jen páčkou)'],coinN:['Mincí na dráze',1,1,10,'']};
  const row=k=>{const n=ROWS[k][0],v=D[k],u=ROWS[k][4].replace('kol*',v===1?'kolo':v>1&&v<5?'kola':'kol');return '<div class="pair bp"><span>'+n+'</span><span><button data-b="-" data-k="'+k+'">−</button> <b>'+D[k]+'</b> '+u+' <button data-b="+" data-k="'+k+'">+</button></span></div>';};
  B.render=()=>{const pe=sharePeers(),pn=k=>esc((N.name(k)||{}).nick||'Hráč');$('botBody').innerHTML=
    (pe.length?'<h3>🌐 Spolu online</h3><p>V místnosti je s tebou '+pe.map(pn).join(', ')+'. Jízda se spustí všem v místnosti (kdo má novou verzi). Ukončit ji může kdokoli.</p>'+
      '<button class="big primary" data-b="sgroup">👥 Skupina spolu ('+(pe.length+1)+' + '+clamp(D.grpBots,1,4)+' '+(clamp(D.grpBots,1,4)<2?'bot':'boti')+')</button>'+
      (pe.length===1?'<button class="big primary" data-b="smadison">🤝 Madison s '+pn(pe[0])+'</button>':'<p class="st">Madison ve dvou jde, jen když jste v místnosti jen dva.</p>')+
      '<p class="st">Počet botů, střídání a délku směny určuje ten, kdo jízdu spustí, rychlost vláčku podle jeho wattů na špici. Watty v ERG má každý svoje. Kdo nemá připojené páčky Di2, jezdí v Madisonu nahoru a dolů sám a hodí se sám.</p>'+
      (G.on?'<button class="big" data-b="stop">Ukončit společnou jízdu</button>':''):'')+
    '<h3>🤝 Madison s parťákem</h3><p>Ty a jeden bot. Kdo jede, jede dole naplno, druhý odpočívá nahoře. Po směně ten, kdo jede, dojede odpočívajícího zezadu (když se zrovna minete, tak o kolo dál) a hodíte se: kanál 3 = hodíš parťáka, kanál 1 = necháš se hodit. Trenažér v ERG drží watty dole a přepne je až samotným hodem: po hodu parťáka watty nahoře, po hodu tebe zase watty dole.</p>'+
    row('madDown')+row('madUp')+row('madKmh')+row('madLaps')+'<button class="big'+(B.mode==='madison'?'':' primary')+'" data-b="madison">'+(B.mode==='madison'?'Začít Madison znovu':'Jet Madison')+'</button>'+
    '<h3>🚴 Trénink ve skupině</h3><p>Vláček po modré čáře. Na špici jedeš nejvíc wattů, na každé další pozici o krok méně. Trenažér drží watty v ERG. Špice střídá po nastavených kolech – ty taky. Kanálem 3 vystřídáš dřív. Nahoru a dolů jezdíš kanálem 2/4 (šipky); když nejsi v háku za ostatními, jedeš watty špice.</p>'+
    row('grpBots')+row('grpW')+row('grpStep')+row('grpPull')+
    '<p class="st">Watty: '+Array.from({length:clamp(D.grpBots,1,4)+1},(_,i)=>Math.max(50,D.grpW-D.grpStep*i)).join(' › ')+' W</p>'+
    '<button class="big'+(B.mode==='group'?'':' primary')+'" data-b="group">'+(B.mode==='group'?'Začít skupinu znovu':'Jet ve skupině')+'</button>'+
    '<h3>🪙 Vojtovy mince</h3><p>Na dráze leží mince v různé výšce – u mantinelu, na modré, na černé… Měň výšku a najeď do nich. Za každou sebranou se hned objeví nová jinde. Trenažér jede v režimu, který máš nastavený (ERG / simulace).</p>'+
    row('coinN')+'<button class="big'+(B.mode==='coins'?'':' primary')+'" data-b="coins">'+(B.mode==='coins'?'Začít sbírat znovu':'Sbírat mince')+'</button>'+
    (B.mode?'<button class="big" data-b="stop">'+(B.mode==='coins'?'Ukončit sbírání':'Ukončit jízdu s boty')+'</button>':'')+
    '<p class="st">Páčky D-FLY: kanál 2 = dolů, 4 = nahoru, 3 = střídání / hodit parťáka, 1 = nechat se hodit. Přeřazení na těžší = hod, na lehčí = střídání. Na klávesnici W / S nebo PageUp / PageDown, mezerník.</p>';};
  $('botBody').addEventListener('click',e=>{const b=e.target.closest('[data-b]');if(!b)return;const a=b.dataset.b;
    if((a==='+'||a==='-')&&G.on&&SHARED_D.includes(b.dataset.k)){toast('Ve společné jízdě platí nastavení toho, kdo ji spustil',2000);return;}
    if(a==='+'||a==='-'){const k=b.dataset.k,[,st,lo,hi]=ROWS[k];D[k]=clamp(D[k]+(a==='+'?st:-st),lo,hi);saveCfg();if(B.mode)applyResistance(riders[0],true);B.render();return;}
    $('bots').classList.add('hide');if(a==='stop')B.stop();else if(a==='sgroup'||a==='smadison')startShared(a.slice(1));else B.start(a);});
  $('botAct').onclick=e=>{e.stopPropagation();B.action();};
  $('botsBtn').onclick=()=>{showMenu(false);B.render();$('bots').classList.remove('hide');};
  $('botClose').onclick=()=>$('bots').classList.add('hide');
  $('hryBtn').onclick=()=>{showMenu(false);if(window.Hry)Hry.open();};
  return B;})();

// ---------- smyčka ----------
drawBoard();renderSetup();refreshButtons();if(SPEC)specInit();
let last=performance.now();
function loop(now){requestAnimationFrame(loop);let dt=Math.min(0.1,(now-last)/1000);last=now;
  if(SPEC)specUpdate(dt);else{const n=Math.ceil(dt/0.02);for(let i=0;i<n;i++)step(dt/n);}
  for(const X of riders){place(X.model,X.s,X.w,X.v,dt,X.lean);animate(X.model,dt,X.v,X.power,X.cadence,X.crank,X.p.ftp);}
  Bots.draw(dt);if(!SPEC){netUpdate(dt);Bots.netWatch(dt);}cameraUpdate(dt);hud(dt);if(!(window.Hry&&Hry.on))renderer.render(scene,camera);}   // ve hře se 3D nekreslí (jízda a kola běží dál)
requestAnimationFrame(loop);
$('loading').classList.add('hide');
window.MT={riders,CFG,net,netX,L0,get focus(){return focus;},setFocus,get S(){return R0();},Bots,step,hud,FP,setCam,di2Log,get Hry(){return window.Hry;}};   // pro ladění v konzoli
})();
