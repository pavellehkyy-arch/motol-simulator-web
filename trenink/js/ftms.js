// Připojení trenažéru přes Web Bluetooth.
// Tacx Neo 2T (a většina chytrých trenažérů) umí FTMS – Fitness Machine Service 0x1826:
//   0x2AD2 Indoor Bike Data      → výkon, kadence, rychlost (notifikace)
//   0x2AD9 Control Point         → převzetí řízení, ERG (cílový výkon), simulace (sklon, odpor vzduchu)
// Když FTMS chybí, spadneme na Cycling Power Service 0x1818 (jen čtení výkonu a kadence).
// Hrudní pás: Heart Rate Service 0x180D.
(function(){
'use strict';

// UUID jako plné řetězce: Bluefy (iPhone) s číselnými aliasy (0x1826) neumí a hází jen holý kód chyby
const u16=n=>'0000'+n.toString(16).padStart(4,'0')+'-0000-1000-8000-00805f9b34fb';
const FTMS_SVC=u16(0x1826),IBD=u16(0x2ad2),CP=u16(0x2ad9),STATUS=u16(0x2ada);
const CPS_SVC=u16(0x1818),CPM=u16(0x2a63);
// Tacx FE-C přes Bluetooth (ANT+ FE-C zprávy v BLE): řízení odporu, když trenažér FTMS nenabídne
const FEC_SVC='6e40fec1-b5a3-f393-e0a9-e50e24dcca9e',FEC_TX='6e40fec3-b5a3-f393-e0a9-e50e24dcca9e';
const HR_SVC=u16(0x180d),HRM=u16(0x2a37);
// CORE (greenTEG) tělesná teplota: vlastní služba CoreTemp (spec. V2.0, github.com/CoreBodyTemp/CoreBodyTemp)
const CORE_SVC='00002100-5b1e-4347-b07c-97b514dae121',CORE_T='00002101-5b1e-4347-b07c-97b514dae121';
const DIS_SVC=u16(0x180a),BAT_SVC=u16(0x180f);
// Shimano Di2 (12rychlostní, přehazovačka RD-…): vlastní služba, "SHIMANO_BLE" v ASCII
const shi=n=>'0000'+n.toString(16).padStart(4,'0')+'-5348-494d-414e-4f5f424c4500';
const DI2_SVC=shi(0x18ef),DI2_GEAR=shi(0x2ac1),DI2_BTN=shi(0x2ac2);
// UUID a formát zpráv zjištěny z veřejně dostupných zdrojů (open-source projekt BikeControl,
// OpenBikeControl UG) a z vlastního odposlechu; kód níž je vlastní, nic z jejich zdrojáků zkopírovaného není.
// Tacx Trainer Service (NEO Bike Smart / Plus): soukromý profil Garminu vedle veřejných služeb –
// stav páček, virtuální převod, Road Feel. Dokumentaci dává Garmin jen na žádost
// (developer.garmin.com/tacx-trainer), takže rozložení bajtů níž je odvozené a NEOVĚŘENÉ.
const tcx=n=>'fe03'+n.toString(16).padStart(4,'0')+'-17d0-470a-8798-4ad3e1c1f35b';
const TCX_SVC=tcx(0x1000),TCX_FEAT=tcx(0x1001),TCX_GEAR=tcx(0x1003),TCX_BTN=tcx(0x1004);

// Chyba s označením kroku, ve kterém vznikla. Bluefy občas místo Error vrátí číslo nebo řetězec.
function stepErr(step,e){
  const err=e instanceof Error?e:new Error(e&&e.message!=null?String(e.message):String(e));
  if(!(e instanceof Error)&&e&&e.name)try{Object.defineProperty(err,'name',{value:String(e.name)});}catch(_){}
  if(err.step==null)err.step=step;if(e&&e.code!=null&&err.code==null)err.code=e.code;return err;}
async function at(step,fn){try{return await fn();}catch(e){throw stepErr(step,e);}}
const wait=ms=>new Promise(r=>setTimeout(r,ms));
const isCancel=e=>!!e&&(e.name==='NotFoundError'||e.name==='AbortError')&&/cancel|chooser|zru/i.test(e.message||'');
async function gattConnect(device){let last;
  for(let i=0;i<3;i++){try{return await device.gatt.connect();}catch(e){last=e;await wait(600*(i+1));}}
  throw last;}

const OP={REQUEST_CONTROL:0x00,RESET:0x01,TARGET_POWER:0x05,START:0x07,STOP:0x08,SIM:0x11,RESPONSE:0x80};
const RESULT={1:'OK',2:'nepodporováno',3:'špatný parametr',4:'selhalo',5:'řízení nepovoleno'};

function supported(){return !!(navigator.bluetooth&&navigator.bluetooth.requestDevice);}

// PÁČKY NA KOLE JSOU VYPNUTÉ, dokud je nezapneš v adrese: /trenink/?packy=1
// Tacx Trainer Service je soukromá a její protokol není ověřený; čtení a odběr notifikací na ní
// může u některých kusů shodit spojení (kolo se pak pořád připojuje a odpojuje).
// Vypnuté = spojení s trenažérem se chová přesně jako v4.46.
// Záměrně se NIKAM NEUKLÁDÁ: obyčejný reload bez parametru je vždy ten bezpečný stav,
// aby se rozbité spojení dávalo do pořádku zavřením záložky, ne hledáním, kde se to vypíná.
// V rámci jednoho načtení stránky platí i pro znovupřipojení (location.search se nemění).
function urlFlag(n){
  try{return typeof location!=='undefined'&&new RegExp('[?&]'+n+'=1(&|$)').test(location.search||'');}
  catch(e){return false;}}
function tacxWanted(){return urlFlag('packy');}
// Záloha Cycling Power (`?cps=1`) je taky novinka v4.47 a taky sahá na už navázané spojení
// (druhé objevování služby a druhý odběr notifikací 6 s po připojení), takže je vypnutá taky.
// Vypnuté `?packy` i `?cps` = GATT se chová přesně jako v4.46. Krátké zprávy řeší parser,
// který na spojení nesahá vůbec, a ten zůstává zapnutý pořád.
function cpsWanted(){return urlFlag('cps');}

// --- parsování Indoor Bike Data (FTMS spec 4.9) ---
// Zpráva krátší, než říkají příznaky, už nerozhodí čtení wattů: vrátí se, co se přečíst dalo
// (dřív výjimka v posluchači zahodila celou zprávu a jezdec stál, i když trenažér data posílal)
function parseIndoorBikeData(dv){
  let o=0;if(dv.byteLength<2)return null;
  const flags=dv.getUint16(o,true);o+=2;const r={};
  const fit=n=>o+n<=dv.byteLength;
  if(!(flags&0x0001)){if(!fit(2))return r;r.speed=dv.getUint16(o,true)/100;o+=2;}   // km/h (bit 0 = "More Data" → rychlost chybí)
  if(flags&0x0002)o+=2;                                          // průměrná rychlost
  if(flags&0x0004){if(!fit(2))return r;r.cadence=dv.getUint16(o,true)/2;o+=2;}      // ot/min
  if(flags&0x0008)o+=2;                                          // průměrná kadence
  if(flags&0x0010)o+=3;                                          // celková vzdálenost
  if(flags&0x0020)o+=2;                                          // úroveň odporu
  if(flags&0x0040){if(!fit(2))return r;r.power=dv.getInt16(o,true);o+=2;}           // W
  if(flags&0x0080)o+=2;                                          // průměrný výkon
  if(flags&0x0100)o+=5;                                          // energie
  if(flags&0x0200){if(!fit(1))return r;r.hr=dv.getUint8(o);o+=1;}                   // tep (když trenažér přeposílá pás)
  return r;}

// --- parsování Cycling Power Measurement (záložní cesta) ---
function makeCpsParser(){let lastRevs=null,lastT=null,lastAt=0;
  return dv=>{let o=0;if(dv.byteLength<4)return null;
    const flags=dv.getUint16(o,true);o+=2;const r={power:dv.getInt16(o,true)};o+=2;
    const fit=n=>o+n<=dv.byteLength;
    if(flags&0x01)o+=1;          // pedal power balance
    if(flags&0x04)o+=2;          // accumulated torque
    if(flags&0x10)o+=6;          // wheel revolution data
    if(flags&0x20&&fit(4)){const revs=dv.getUint16(o,true),t=dv.getUint16(o+2,true);o+=4;
      if(lastRevs!=null&&t!==lastT){const dr=(revs-lastRevs+65536)%65536,dt=((t-lastT+65536)%65536)/1024;if(dt>0&&dr<20){r.cadence=dr/dt*60;lastAt=performance.now();}}
      else if(performance.now()-lastAt>3000)r.cadence=0;
      lastRevs=revs;lastT=t;}
    return r;};}

// Tacx: stav páček (NEOVĚŘENÉ rozložení). Bajt 0 = příznaky: 1 = levé tlačítko je ve zprávě (stav v bajtu 1),
// 2 = pravé (stav v posledním bajtu). Bit 0x80 nastavený = stisknuto.
function parseTacxButtons(dv){if(!dv||dv.byteLength<2||dv.byteLength>4)return null;
  const f=dv.getUint8(0);if(!(f&3)||(f&~3))return null;   // jiné příznaky = jiná zpráva, nehádej z ní stisk
  const o={};
  if(f&1)o.left=!!(dv.getUint8(1)&0x80);
  if(f&2){if((f&1)&&dv.byteLength<3)return null;o.right=!!(dv.getUint8(dv.byteLength-1)&0x80);}
  return o;}
// Tacx: virtuální převod. Bajt 0 = příznaky: 1 = převodník v bajtu 1, 2 = pastorek v posledním bajtu.
function parseTacxGear(dv){if(!dv||dv.byteLength<2||dv.byteLength>4)return null;
  const f=dv.getUint8(0);if(!(f&3)||(f&~3))return null;const o={front:0,rear:0,rears:0};
  if(f&1)o.front=dv.getUint8(1);
  if(f&2){if((f&1)&&dv.byteLength<3)return null;o.rear=dv.getUint8(dv.byteLength-1);}
  // rozložení je neověřené: čísla mimo zdravý rozsah raději zahodit, ať z jiné zprávy
  // (např. Road Feel) nevznikne samovolný hod v Madisonu
  if(o.front<0||o.front>3||o.rear<0||o.rear>24)return null;
  return o;}

function parseHr(dv){const f=dv.getUint8(0);return f&1?dv.getUint16(1,true):dv.getUint8(1);}

// GATT operace se nesmí překrývat → fronta zápisů
function queue(){let p=Promise.resolve();return fn=>(p=p.then(fn,fn));}

class Trainer{
  constructor(){this.device=null;this.cp=null;this.kind=null;this.controlled=false;this.onData=null;this.onStatus=null;this.onLog=null;
    this._q=queue();this._wantConnected=false;this.wide=false;this._lastSim=null;this._lastErg=null;
    // páčky na kole (Tacx NEO Bike): stejné události jako Di2, jen jdou po spojení s trenažérem
    this.onButton=null;this.onGear=null;this.levers=false;this.leversGear=false;this.gear=null;this._src=null;
    this._btnDown={};this._btnT={};this.raw=[];this._dataAt=0;}
  get name(){return this.device&&this.device.name||'trenažér';}
  status(s){this.onStatus&&this.onStatus(s);}
  log(s){this.onLog&&this.onLog(s);}

  async connect(){
    if(!supported())throw new Error('Tento prohlížeč neumí Web Bluetooth. Použij Chrome na počítači nebo na Androidu (na iPhonu aplikaci Bluefy).');
    if(this.device&&this.device.gatt&&this.device.gatt.connected)try{this.device.gatt.disconnect();}catch(e){}
    this.device=null;
    const optionalServices=[FTMS_SVC,CPS_SVC,HR_SVC,DIS_SVC,FEC_SVC,TCX_SVC];
    // Napoprvé filtr podle služeb; když s ním prohlížeč neumí (Bluefy), ukáže všechna zařízení.
    if(!this.wide){
      try{this.device=await navigator.bluetooth.requestDevice({filters:[{services:[FTMS_SVC]},{services:[CPS_SVC]},{services:[FEC_SVC]},{namePrefix:'Tacx'},{namePrefix:'NEO'}],optionalServices});}
      catch(e){if(isCancel(e))throw stepErr('výběr zařízení',e);
        this.log('Výběr s filtrem selhal ('+((e&&e.message)||e)+'), zobrazuji všechna zařízení…');this.wide=true;}}
    if(this.wide&&!this.device){
      try{this.device=await navigator.bluetooth.requestDevice({acceptAllDevices:true,optionalServices});}
      catch(e){if(e&&e.name==='SecurityError')throw stepErr('výběr zařízení',new Error('Ťukni na Připojit znovu, ukážu všechna zařízení.'));
        throw stepErr('výběr zařízení',e);}}
    this.device.addEventListener('gattserverdisconnected',()=>this._onDisconnect());
    this._wantConnected=true;await this._setup();}

  async _setup(){
    this.status('připojuji…');
    const server=await at('spojení s trenažérem',()=>gattConnect(this.device));
    // macOS/Chrome občas hned po spojení služby ještě nezná → FTMS zkus víckrát
    let ftms=null,ftmsErr='';for(let i=0;i<3&&!ftms;i++){try{ftms=await server.getPrimaryService(FTMS_SVC);}catch(e){ftmsErr=(e&&e.message)||String(e);await wait(700);}}
    this.fec=null;
    if(ftms){
      this.kind='FTMS';
      const ibd=await at('čtení výkonu (FTMS)',()=>ftms.getCharacteristic(IBD));
      ibd.addEventListener('characteristicvaluechanged',e=>this._gotData(e.target.value,parseIndoorBikeData,'ftms'));
      await at('zapnutí dat (FTMS)',()=>ibd.startNotifications());
      this._ftms=ftms;this.controlled=false;this.ctrlErr=null;
      if(!this.readOnly)await this._takeControl();   // readOnly: trenažér řídí jiné zařízení (Garmin), tady se jen čtou watty
    }else{
      this.kind='CPS';this.controlled=false;
      const cps=await at('hledání služby výkonu',()=>server.getPrimaryService(CPS_SVC));
      const ch=await at('čtení výkonu (CPS)',()=>cps.getCharacteristic(CPM)),parse=makeCpsParser();
      ch.addEventListener('characteristicvaluechanged',e=>this._gotData(e.target.value,parse,'cps'));
      await at('zapnutí dat (CPS)',()=>ch.startNotifications());
      // bez FTMS zkus řídit přes Tacx FE-C
      if(!this.readOnly)try{const fs=await server.getPrimaryService(FEC_SVC);this.fec=await fs.getCharacteristic(FEC_TX);this.kind='CPS + Tacx FE-C';this.controlled=true;this.ctrlErr=null;}
      catch(e){this.fec=null;this.ctrlErr='trenažér nenabídl FTMS ani Tacx FE-C (odpoj a připoj znovu, vyber Tacx Neo)'+(ftmsErr?' · '+ftmsErr:'');}
    }
    this.status('připojeno');
    await this._setupTacx(server);   // páčky a převody NEO Bike jdou po stejném spojení jako watty
    this._watchData(server);
    if(this.kind==='FTMS'&&!this.controlled&&!this.readOnly)this._retryLater();
    // po znovupřipojení obnov poslední nastavení odporu
    if(this._lastErg!=null)this.setTargetPower(this._lastErg);else if(this._lastSim)this.setSimulation(this._lastSim);
  }

  // Data z trenažéru: ulož surový snímek (ladění: MT.S.trainer.raw) a pošli, co se podařilo přečíst.
  // Zpráva, ze které nevypadl výkon ani kadence, se nehlásí dál – jinak by jezdec jel na staré hodnotě.
  _gotData(dv,parse,src){
    // Když běží FTMS i záloha CPS, watty počítá jen ta cesta, která je dodala první –
    // jinak by R.power skákalo mezi dvěma výpočty (CPS kadenci jen dopočítává z otáček).
    if(this._src&&src&&this._src!==src)return;
    this._dataAt=performance.now();
    if(this.raw.length<40){const a=[];for(let i=0;i<dv.byteLength;i++)a.push(dv.getUint8(i).toString(16).padStart(2,'0'));this.raw.push(a.join(' '));}
    let r=null;try{r=parse(dv);}catch(e){r=null;}
    if(!r||(r.power==null&&r.cadence==null&&r.hr==null)){
      if(!this._warned){this._warned=true;this.log('Trenažér posílá data, ale watty se z nich nečtou. Pošli výpis z /trenink/diag.html.');}
      return;}
    if(r.power!=null&&src)this._src=src;
    this.onData&&this.onData(r);}

  // Když po FTMS do 6 s nepřijdou watty, zkus je číst z Cycling Power (NEO Bike je nabízí taky).
  // Jen s `?cps=1` – viz cpsWanted(): druhý odběr notifikací na už navázaném spojení je taky podezřelý z padů.
  _watchData(server){clearTimeout(this._dataT);
    if(!cpsWanted())return;
    if(this.kind!=='FTMS')return;   // bez FTMS už se watty čtou z CPS, druhý odběr též charakteristiky by je zdvojil
    this._dataT=setTimeout(async()=>{
      if(!this._wantConnected||this._dataAt||this._cps||this.kind!=='FTMS')return;
      try{
        const cps=await this._q(()=>server.getPrimaryService(CPS_SVC)),ch=await this._q(()=>cps.getCharacteristic(CPM)),parse=makeCpsParser();
        ch.addEventListener('characteristicvaluechanged',e=>this._gotData(e.target.value,parse,'cps'));
        await this._q(()=>ch.startNotifications());this._cps=true;
        this.kind='FTMS + CPS';this.log('Z FTMS nepřišly watty, čtu je z Cycling Power.');this.status('připojeno');
      }catch(e){this.log('Trenažér se připojil, ale watty neposílá. Zatoč klikami a odpoj ho z ostatních aplikací.');}},6000);}

  // Tacx Trainer Service: stav páček a virtuálního převodu. Kdo ji nemá (NEO 2T, jiné trenažéry), přijde o nic.
  // Bez ?packy=1 se na ni vůbec nesahne – viz tacxWanted().
  async _setupTacx(server){
    if(!tacxWanted())return;
    let svc=null;try{svc=await this._q(()=>server.getPrimaryService(TCX_SVC));}catch(e){return;}
    this._btnDown={};this._btnT={};
    try{const f=await this._q(()=>svc.getCharacteristic(TCX_FEAT));const v=await this._q(()=>f.readValue());
      const a=[];for(let i=0;i<v.byteLength;i++)a.push(v.getUint8(i).toString(16).padStart(2,'0'));this.feat=a.join(' ');}catch(e){}
    let any=false;
    try{const b=await this._q(()=>svc.getCharacteristic(TCX_BTN));
      b.addEventListener('characteristicvaluechanged',e=>{const r=parseTacxButtons(e.target.value);if(r)this._tacxBtn(r);});
      await this._q(()=>b.startNotifications());any=true;}catch(e){this.log('Páčky na kole: '+((e&&e.message)||e));}
    // leversGear = umím i řazení, tedy hod v Madisonu a střídání ve skupině.
    // Jen ovládací tlačítka (nahoru/dolů) na to nestačí – Bots by vypnul automatický hod a jezdec by neměl čím hodit.
    try{const g=await this._q(()=>svc.getCharacteristic(TCX_GEAR));
      g.addEventListener('characteristicvaluechanged',e=>{const r=parseTacxGear(e.target.value);if(r)this._tacxGear(r);});
      await this._q(()=>g.startNotifications());any=true;this.leversGear=true;}catch(e){}
    if(any){this.levers=true;this.status('připojeno');}}

  // Stisk/puštění přeložím na stejné události jako Di2: levé tlačítko = kanál 2 (dolů), pravé = kanál 4 (nahoru).
  // Krátký stisk posune o čáru hned, držení nad 250 ms jede plynule do puštění.
  _tacxBtn(b){
    for(const [k,ch] of [['left',2],['right',4]]){
      if(b[k]==null||b[k]===this._btnDown[ch])continue;
      this._btnDown[ch]=b[k];
      if(b[k]){this.onButton&&this.onButton({ch,action:'short'});
        clearTimeout(this._btnT[ch]);
        this._btnT[ch]=setTimeout(()=>{if(this._btnDown[ch])this.onButton&&this.onButton({ch,action:'long'});},250);}
      else{clearTimeout(this._btnT[ch]);this.onButton&&this.onButton({ch,action:'release'});}}}

  // Přeřazení: vyšší číslo = těžší převod (stejná událost jako u Di2).
  // Pouštím dál jen posun o 1–2 na jednom převodu – skok přes půl kazety znamená,
  // že zpráva nebyla o řazení, a jinak by z ní vznikl hod, který jezdec nechtěl.
  _tacxGear(g){const p=this._gear;this._gear=g;
    if(p){const df=g.front-p.front,dr=g.rear-p.rear;
      if(df&&dr)return;
      const d=df||dr;if(!d||Math.abs(d)>2)return;}
    this.onGear&&this.onGear(g);}

  // Převzetí řízení odporu (FTMS Control Point). Řízení platí až po kladné odpovědi trenažéru,
  // při neúspěchu se důvod ukáže ve stavu (ctrlErr) a zkouší se znovu každých 5 s (_retryLater).
  async _takeControl(){
    try{
      if(!this.cp){const cp=await at('řízení odporu',()=>this._ftms.getCharacteristic(CP));
        cp.addEventListener('characteristicvaluechanged',e=>this._onCpResponse(e.target.value));
        // odpovědi Control Pointu chodí jako indikace; když je prohlížeč neumí zapnout (Bluefy), řídí se i bez nich
        try{await cp.startNotifications();}catch(e){this.log('Odpovědi trenažéru nejdou zapnout, řídím bez nich');}
        this.cp=cp;}
      await this._write([OP.REQUEST_CONTROL]);
      // bez odpovědi do 3 s (některé prohlížeče indikace nedoručí) bereme zápis bez chyby jako úspěch
      setTimeout(()=>{if(!this.controlled&&!this.ctrlErr&&this.cp&&!this.readOnly)this._gotControl();},3000);
    }catch(e){this.ctrlErr=(e&&e.message)||String(e);this.controlled=false;this.status('připojeno');}}
  _gotControl(){this.controlled=true;this.ctrlErr=null;clearTimeout(this._retryT);
    this._write([OP.START]).catch(()=>{});
    if(this._lastErg!=null)this.setTargetPower(this._lastErg);else if(this._lastSim)this.setSimulation(this._lastSim);
    this.status('připojeno');}
  _retryLater(){clearTimeout(this._retryT);this._retryT=setTimeout(()=>{
    if(this.controlled||this.readOnly||!this._wantConnected||!this._ftms||!(this.device&&this.device.gatt.connected))return;
    this.ctrlErr=null;this._takeControl().then(()=>{if(!this.controlled)this._retryLater();});},5000);}

  _onCpResponse(dv){if(dv.getUint8(0)!==OP.RESPONSE)return;const op=dv.getUint8(1),res=dv.getUint8(2);
    if(op===OP.REQUEST_CONTROL){if(res===1)this._gotControl();
      else{this.controlled=false;this.ctrlErr='trenažér odmítl řízení ('+(RESULT[res]||res)+')';this.status('připojeno');this._retryLater();}return;}
    if(res!==1)this.log('Trenažér odmítl příkaz 0x'+op.toString(16)+': '+(RESULT[res]||res));
    // řízení převzala jiná aplikace nebo ho trenažér zapomněl → požádej znovu a obnov poslední cíl
    if(res===5&&op!==OP.REQUEST_CONTROL&&!this._regain){this._regain=true;
      this._write([OP.REQUEST_CONTROL]).then(()=>this._write([OP.START])).then(()=>{
        if(this._lastErg!=null)return this.setTargetPower(this._lastErg);if(this._lastSim)return this.setSimulation(this._lastSim);})
        .catch(e=>this.log((e&&e.message)||String(e))).then(()=>{this._regain=false;});}}

  _write(bytes){const cp=this.cp;if(!cp)return Promise.resolve();
    return this._q(()=>{const data=new Uint8Array(bytes);return cp.writeValueWithResponse?cp.writeValueWithResponse(data):cp.writeValue(data);});}

  // ANT+ FE-C stránka (8 B) zabalená do zprávy A4 09 4F 05 … + kontrolní součet (XOR)
  _fecSend(page){const ch=this.fec;if(!ch)return Promise.resolve();
    const m=[0xA4,0x09,0x4F,0x05,...page];m.push(m.reduce((a,b)=>a^b,0));
    return this._q(()=>{const d=new Uint8Array(m);const p=ch.properties||{};
      return p.writeWithoutResponse&&ch.writeValueWithoutResponse?ch.writeValueWithoutResponse(d):ch.writeValueWithResponse?ch.writeValueWithResponse(d):ch.writeValue(d);})
      .catch(e=>this.log((e&&e.message)||String(e)));}

  // ERG: trenažér drží cílový výkon bez ohledu na kadenci
  setTargetPower(w){this._lastErg=w;this._lastSim=null;if(!this.controlled)return Promise.resolve();
    if(this.fec){const v=Math.round(Math.max(0,Math.min(2000,w))*4);return this._fecSend([0x31,0xFF,0xFF,0xFF,0xFF,0xFF,v&0xff,(v>>8)&0xff]);}
    const v=Math.round(Math.max(0,Math.min(2000,w)));return this._write([OP.TARGET_POWER,v&0xff,(v>>8)&0xff]).catch(e=>this.log((e&&e.message)||String(e)));}

  // Simulace: trenažér počítá odpor sám ze sklonu, valivého odporu a odporu vzduchu
  // grade v %, crr bezrozměrné (0,0025 = dřevo), cw = ½·ρ·CdA v kg/m, wind v m/s
  setSimulation(p){this._lastSim=p;this._lastErg=null;if(!this.controlled)return Promise.resolve();
    if(this.fec){const cw=Math.max(0,Math.min(186,Math.round((p.cw||0.15)*100))),ws=Math.max(0,Math.min(254,Math.round(127+(p.wind||0)*3.6)));
      const g=Math.round(((p.grade||0)+200)*100),crr=Math.max(0,Math.min(254,Math.round((p.crr||0.0025)/5e-5)));
      return this._fecSend([0x32,0xFF,0xFF,0xFF,0xFF,cw,ws,100]).then(()=>this._fecSend([0x33,0xFF,0xFF,0xFF,0xFF,g&0xff,(g>>8)&0xff,crr]));}
    const wind=Math.round((p.wind||0)*1000),grade=Math.round((p.grade||0)*100),crr=Math.round((p.crr||0.0025)*10000),cw=Math.round((p.cw||0.15)*100);
    const i16=v=>{v=Math.max(-32768,Math.min(32767,v));return [v&0xff,(v>>8)&0xff];};
    return this._write([OP.SIM,...i16(wind),...i16(grade),Math.max(0,Math.min(255,crr)),Math.max(0,Math.min(255,cw))]).catch(e=>this.log((e&&e.message)||String(e)));}

  // společný úklid: časovače i příznaky, ať pending stisk nesahne na už odebraného jezdce
  _clear(){clearTimeout(this._retryT);clearTimeout(this._dataT);
    this._q=queue();   // zaseknutá operace z padého spojení by jinak frontu ucpala navždy a ERG zápisy by tichě přestaly chodit
    for(const k in this._btnT)clearTimeout(this._btnT[k]);this._btnT={};this._btnDown={};
    this.levers=false;this.leversGear=false;this._cps=false;this._dataAt=0;this._warned=false;this._src=null;this._gear=null;}
  async _onDisconnect(){this.cp=null;this.fec=null;this.controlled=false;this._ftms=null;this._clear();if(!this._wantConnected){this.status('odpojeno');return;}
    this.drops=(this.drops||0)+1;   // počítadlo padů spojení: ve stavu je vidět, jestli kolo padá pořád
    this.status('spojení ztraceno ('+this.drops+'×), zkouším znovu…');
    for(let i=0;i<5&&this._wantConnected;i++){await new Promise(r=>setTimeout(r,1500*(i+1)));
      try{await this._setup();return;}catch(e){this.log('Pokus '+(i+1)+': '+((e&&e.message)||e));}}
    this.status('odpojeno');}

  disconnect(){this._wantConnected=false;this._clear();try{if(this.controlled)this._write([OP.STOP,0x01]);}catch(e){}
    if(this.device&&this.device.gatt.connected)this.device.gatt.disconnect();}
}

class HeartRate{
  constructor(){this.device=null;this.onHr=null;this.onStatus=null;}
  async connect(){
    if(!supported())throw new Error('Tento prohlížeč neumí Web Bluetooth.');
    this.device=await at('výběr pásu',()=>navigator.bluetooth.requestDevice({filters:[{services:[HR_SVC]}],exclusionFilters:[{namePrefix:'CORE'}]}));   // CORE v seznamu pásů nebude (má vlastní tlačítko)
    this.device.addEventListener('gattserverdisconnected',()=>this.onStatus&&this.onStatus('odpojeno'));
    const s=await at('spojení s pásem',()=>gattConnect(this.device));
    const svc=await at('hledání služby tepu',()=>s.getPrimaryService(HR_SVC)),ch=await at('čtení tepu',()=>svc.getCharacteristic(HRM));
    ch.addEventListener('characteristicvaluechanged',e=>this.onHr&&this.onHr(parseHr(e.target.value)));
    await at('zapnutí tepu',()=>ch.startNotifications());this.onStatus&&this.onStatus('připojeno');}
  disconnect(){if(this.device&&this.device.gatt.connected)this.device.gatt.disconnect();}
}

// CORE 0x2101: flags (bit 0 kůže, 1 rezerva, 2 kvalita, 3 °F, 4 tep, 5 HSI), tělo SINT16 0,01°, kůže SINT16, rezerva SINT16, kvalita u8, tep u8, HSI u8 po 0,1
function parseCore(dv){if(!dv||dv.byteLength<3)return null;const f=dv.getUint8(0),F=f&8;let o=3;
  const toC=x=>F?(x-32)*5/9:x,raw=dv.getInt16(1,true),out={core:raw===0x7fff?null:toC(raw/100),skin:null,q:null,hsi:null,hr:null};
  if(f&1&&o+2<=dv.byteLength)out.skin=toC(dv.getInt16(o,true)/100);if(f&1)o+=2;
  if(f&2)o+=2;
  if(f&4&&o<dv.byteLength)out.q=dv.getUint8(o)&7;if(f&4)o++;
  if(f&16&&o<dv.byteLength){const h=dv.getUint8(o);out.hr=h>0&&h<255?h:null;}if(f&16)o++;   // tep z pásu spárovaného s CORE
  if(f&32&&o<dv.byteLength){const h=dv.getUint8(o);out.hsi=h===255?null:h/10;}
  return out;}

class CoreTemp{
  constructor(){this.device=null;this.onData=null;this.onStatus=null;}
  async connect(){
    if(!supported())throw new Error('Tento prohlížeč neumí Web Bluetooth.');
    this.disconnect();
    this.device=await at('výběr CORE',()=>navigator.bluetooth.requestDevice({filters:[{services:[CORE_SVC]},{namePrefix:'CORE'}],optionalServices:[CORE_SVC]}));
    this.device.addEventListener('gattserverdisconnected',()=>this.onStatus&&this.onStatus('odpojeno'));
    const s=await at('spojení s CORE',()=>gattConnect(this.device));
    const svc=await at('hledání služby teploty',()=>s.getPrimaryService(CORE_SVC)),ch=await at('čtení teploty',()=>svc.getCharacteristic(CORE_T));
    ch.addEventListener('characteristicvaluechanged',e=>{const d=parseCore(e.target.value);if(d&&this.onData)this.onData(d);});
    await at('zapnutí teploty',()=>ch.startNotifications());this.onStatus&&this.onStatus('připojeno');}
  disconnect(){if(this.device&&this.device.gatt.connected)this.device.gatt.disconnect();}
}

// Páčky Di2: tlačítka D-FLY chodí jako indikace 0x2AC2: [počítadlo, kanál 1, kanál 2, kanál 3, kanál 4].
// Bajt kanálu: horní půlbajt = akce (1 krátký stisk, 2 dlouhý stisk, 3 drží dál, 0 puštěno), dolní = počítadlo stisků; 0xF0 = kanál nic neposlal.
// Přehazování chodí v 0x2AC1 (typ 0x00): bajt 3 = převodník, bajt 5 = pastorek, bajt 6 = počet pastorků.
function parseDi2Buttons(dv,prev){const out=[];
  for(let ch=1;ch<=4&&ch<dv.byteLength;ch++){const b=dv.getUint8(ch);if(b===0xf0||b===prev[ch])continue;
    prev[ch]=b;const a=b>>4;out.push({ch,action:a===1?'short':a===2?'long':a===3?'hold':'release'});}
  return out;}
function parseDi2Gear(dv){if(dv.byteLength<7||dv.getUint8(0)!==0x00)return null;
  return {front:dv.getUint8(3),rear:dv.getUint8(5),rears:dv.getUint8(6)};}

class Di2{
  constructor(){this.device=null;this.onButton=null;this.onGear=null;this.onStatus=null;this.onLog=null;this._prev=[];this._want=false;this.wide=false;}
  get name(){return this.device&&this.device.name||'Di2';}
  status(s){this.onStatus&&this.onStatus(s);}
  async connect(){
    if(!supported())throw new Error('Tento prohlížeč neumí Web Bluetooth.');
    if(this.device&&this.device.gatt&&this.device.gatt.connected)try{this.device.gatt.disconnect();}catch(e){}
    this.device=null;const optionalServices=[DI2_SVC,BAT_SVC,DIS_SVC];
    if(!this.wide){
      try{this.device=await navigator.bluetooth.requestDevice({filters:[{namePrefix:'RD'},{services:[DI2_SVC]}],optionalServices});}
      catch(e){if(isCancel(e))throw stepErr('výběr Di2',e);this.wide=true;}}
    if(!this.device){
      try{this.device=await navigator.bluetooth.requestDevice({acceptAllDevices:true,optionalServices});}
      catch(e){if(e&&e.name==='SecurityError')throw stepErr('výběr Di2',new Error('Ťukni na Připojit znovu, ukážu všechna zařízení.'));throw stepErr('výběr Di2',e);}}
    this.device.addEventListener('gattserverdisconnected',()=>this._onDisconnect());
    this._want=true;await this._setup();}
  async _setup(){
    this.status('připojuji…');this._prev=[];
    const server=await at('spojení s Di2',()=>gattConnect(this.device));
    const svc=await at('služba Shimano',()=>server.getPrimaryService(DI2_SVC));
    const btn=await at('tlačítka Di2',()=>svc.getCharacteristic(DI2_BTN));
    btn.addEventListener('characteristicvaluechanged',e=>{for(const ev of parseDi2Buttons(e.target.value,this._prev))this.onButton&&this.onButton(ev);});
    await at('zapnutí tlačítek',()=>btn.startNotifications());
    try{const g=await svc.getCharacteristic(DI2_GEAR);
      g.addEventListener('characteristicvaluechanged',e=>{const r=parseDi2Gear(e.target.value);if(r&&this.onGear)this.onGear(r);});
      await g.startNotifications();}catch(e){}
    this.status('připojeno');}
  async _onDisconnect(){if(!this._want){this.status('odpojeno');return;}
    this.status('spojení ztraceno, zkouším znovu…');
    for(let i=0;i<5&&this._want;i++){await wait(1500*(i+1));try{await this._setup();return;}catch(e){}}
    this.status('odpojeno');}
  disconnect(){this._want=false;if(this.device&&this.device.gatt.connected)this.device.gatt.disconnect();}
}

window.BLE={supported,Trainer,HeartRate,CoreTemp,parseCore,Di2,parseDi2Buttons,parseDi2Gear,parseIndoorBikeData,makeCpsParser,parseHr,parseTacxButtons,parseTacxGear,tacxWanted,cpsWanted};
})();
