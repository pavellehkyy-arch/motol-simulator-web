// ---------- HRA: ⛰️ Horská stezka (js/hry-stezka.js, rám v js/hry.js) ----------
// 2D jízda z boku po nekonečné zvlněné krajině. Kolo = tři body (zadní kolo, přední kolo, jezdec) spojené tyčemi (Verlet),
// kola se valí po terénu, watty táhnou zadní kolo (pS → hnací síla). Levé / pravé tlačítko (rám lr:true: půlky obrazovky,
// ← →, Di2 kanál 1+2 / 3+4): pravé = váha dopředu (ve vzduchu otáčí dopředu), levé = brzda a váha dozadu (ve vzduchu dozadu).
// Hlava na zemi = pád, prázdná energie = konec. Bidony doplní energii, Vojtovy mince, salto +5 mincí, dlouhý skok +3.
// Jen lokálně, rekord (metry) v localStorage motol_hra_stezka. Ladění: MT.Hry.game().state().
(()=>{
  const A=Hry.api,{ctx,clamp,rnd,pill}=A;
  const coinImg=new Image();coinImg.src='img/vojta-coin.webp?v=4.33';
  const GR=12,RW=0.36,RH=0.24,SUB=8,IT=4;          // gravitace (arkádová), poloměr kola, hlavy, podkroky, iterace tyčí
  const KP=4,CD=0.24,MU=1.15;                     // zesílení wattů, odpor vzduchu, max. hnací síla × tíha
  const A_AIR=16,W_AIR=9,DAMP_G=3.5,T_GND=420,T_RE=0.22;               // moment náklonu ve vzduchu / na zemi, reakce pohonu (zvedá předek)
  const DRAIN=1.25;                                  // energie %/s

  // ---- terén: řídicí body každých 6–14 m, mezi nimi kosinová interpolace; strmost roste se vzdáleností ----
  let TX=[],TY=[];
  function terrInit(){TX=[-60,0,8,16];TY=[0,0,0,0.3];}
  function terrGrow(to){while(TX[TX.length-1]<to){const x0=TX[TX.length-1],y0=TY[TY.length-1],lvl=clamp(x0/2200,0,1);
    const dx=rnd(6,14-4*lvl),maxS=0.22+0.5*lvl;let dy=rnd(-1,1)*dx*maxS;
    if(Math.random()<0.08&&x0>120){                                         // velký můstek na salto: strmý odraz a dlouhý sjezd dolů
      const ru=rnd(8,10),up=ru*rnd(0.48,0.55),dn=rnd(38,48);TX.push(x0+ru);TY.push(y0+up);TX.push(x0+ru+4);TY.push(y0+up-2.6);TX.push(x0+ru+4+dn);TY.push(y0+up-2.6-dn*rnd(0.4,0.48));continue;}
    if(Math.random()<0.12+0.08*lvl&&x0>50){                                // skokánek: krátká strmá rampa a za ní prudký sjezd
      const ru=rnd(5,7),up=ru*rnd(0.35,0.45+0.1*lvl),dn=rnd(18,26);TX.push(x0+ru);TY.push(y0+up);TX.push(x0+ru+dn);TY.push(y0+up-dn*rnd(0.3,0.42));continue;}
    if(y0>12)dy-=dx*0.1;else if(y0<-12)dy+=dx*0.1;                        // ať se moc nevzdálí od nuly
    TX.push(x0+dx);TY.push(y0+dy);}}
  function seg(x){let lo=0,hi=TX.length-1;if(x<=TX[0])return 0;while(hi-lo>1){const m=(lo+hi)>>1;if(TX[m]<=x)lo=m;else hi=m;}return lo;}
  function ty(x){const i=seg(x),x0=TX[i],x1=TX[i+1]??x0+10,y0=TY[i],y1=TY[i+1]??y0,u=clamp((x-x0)/(x1-x0),0,1);return y0+(y1-y0)*(1-Math.cos(u*Math.PI))/2;}

  // ---- kruh (kolo / hlava) proti terénu: nejbližší bod na lomené čáře kolem x ----
  function hit(px,py,r){let best=null;const below=py<ty(px);   // pod terénem = hluboko
    for(let k=-4;k<4;k++){const ax=px+k*0.18,bx=ax+0.18,ay=ty(ax),by=ty(bx),ex=bx-ax,ey=by-ay,L2=ex*ex+ey*ey;
      const u=clamp(((px-ax)*ex+(py-ay)*ey)/L2,0,1),qx=ax+ex*u,qy=ay+ey*u,dx=px-qx,dy=py-qy,d=Math.hypot(dx,dy);
      const dd=below?-d:d;
      if(dd<r&&(!best||dd<best.d)){const L=Math.sqrt(L2);let nx=-ey/L,ny=ex/L;if(!below&&d>1e-6){nx=dx/d;ny=dy/d;}best={d:dd,nx,ny};}}
    return best;}

  // ---- stav ----
  let S=null;
  function P3(x,y,m){return {x,y,px:x,py:y,m,fx:0,fy:0,c:null};}
  function reset(){terrInit();terrGrow(160);
    const y=ty(0)+RW;
    S={t:0,started:false,over:false,why:'',dist:0,en:100,coins:0,flips:0,maxV:0,v:0,bid:[],cn:[],nextB:240,nextC:30,
      p:[P3(0,y,25),P3(1.05,y,20),P3(0.6,y+1.08,35)],         // 0 zadní kolo, 1 přední kolo, 2 jezdec (hlava/trup)
      L:[],wa:[0,0],wv:[0,0],crank:0,lean:0,air:0,airRot:0,lastAng:0,msgs:[],cam:{x:0,y:y},best:A.best('stezka').best,hint:5,stopT:0,brake:false};
    const p=S.p;S.L=[[0,1,dist(p[0],p[1])],[0,2,dist(p[0],p[2])],[1,2,dist(p[1],p[2])]];S.lastAng=ang();spawnAhead();}
  const dist=(a,b)=>Math.hypot(a.x-b.x,a.y-b.y);
  const ang=()=>Math.atan2(S.p[1].y-S.p[0].y,S.p[1].x-S.p[0].x);
  const midX=()=>(S.p[0].x+S.p[1].x)/2;
  function msg(t,col){S.msgs.push({t,col,life:2.2});if(S.msgs.length>3)S.msgs.shift();}

  function spawnAhead(){const to=midX()+120;terrGrow(to+30);
    while(S.nextC<to){const x0=S.nextC,n=5;for(let i=0;i<n;i++){const x=x0+i*1.6;S.cn.push({x,y:ty(x)+1.1,got:0});}S.nextC+=rnd(55,100);}
    while(S.nextB<to){const x=S.nextB;S.bid.push({x,y:ty(x)+0.9,got:0});S.nextB+=Math.min(520,260+x*0.12)+rnd(-30,30);}
    const back=midX()-40;S.cn=S.cn.filter(c=>c.x>back&&!(c.got>0.8));S.bid=S.bid.filter(b=>b.x>back&&!(b.got>0.8));}

  // ---- fyzika (podkrok h) ----
  function spin(dw,h){const p=S.p;let M=0,cx=0,cy=0;for(const q of p){M+=q.m;cx+=q.x*q.m;cy+=q.y*q.m;}cx/=M;cy/=M;
    for(const q of p){const rx=q.x-cx,ry=q.y-cy;q.px+=ry*dw*h;q.py-=rx*dw*h;}}   // přidá úhlovou rychlost dw kolem těžiště
  function sub(h,P,leanIn,brake){const p=S.p,a=ang();if(S.lastAngSub==null)S.lastAngSub=a;const ax=Math.cos(a),ay=Math.sin(a),nx=-ay,ny=ax;
    for(const q of p){q.fx=0;q.fy=-GR*q.m;const vx=(q.x-q.px)/h,vy=(q.y-q.py)/h,sp=Math.hypot(vx,vy);q.fx-=CD*q.m/80*vx*sp;q.fy-=CD*q.m/80*vy*sp;}
    const gnd=p[0].c||p[1].c;
    // pohon zadního kola po tečně terénu
    const r=p[0];if(r.c&&S.en>0&&P>0){const tx=r.c.ny,tyy=-r.c.nx;   // tečna (doprava)
      const v=Math.max(1.5,((r.x-r.px)*tx+(r.y-r.py)*tyy)/h),F=Math.min(KP*P/v,MU*80*GR);r.fx+=F*tx;r.fy+=F*tyy;
      const tr=F*T_RE;p[1].fx+=nx*tr;p[1].fy+=ny*tr;r.fx-=nx*tr;r.fy-=ny*tr;}
    // náklon: + = dopředu (předek dolů)
    let w=a-S.lastAngSub;if(w>Math.PI)w-=2*Math.PI;if(w<-Math.PI)w+=2*Math.PI;w/=h;   // úhlová rychlost kola
    if(leanIn&&gnd){const f=T_GND*leanIn/1.05;p[1].fx-=nx*f;p[1].fy-=ny*f;p[0].fx+=nx*f;p[0].fy+=ny*f;}
    if(gnd)spin(-w*DAMP_G*h,h);   // na zemi tlumené houpání (náraz v údolí nevymrští předek)
    else if(leanIn&&-leanIn*w<W_AIR)spin(-leanIn*A_AIR*h,h);   // ve vzduchu: přímo úhlové zrychlení kolem těžiště (předvídatelná salta)
    for(const q of p){const vx=q.x-q.px,vy=q.y-q.py;q.px=q.x;q.py=q.y;q.x+=vx*0.9995+q.fx/q.m*h*h;q.y+=vy*0.9995+q.fy/q.m*h*h;}
    for(let it=0;it<IT;it++)for(const [i,j,L0] of S.L){const a1=p[i],b=p[j],dx=b.x-a1.x,dy=b.y-a1.y,d=Math.hypot(dx,dy)||1e-6,df=(d-L0)/d,wa=1/a1.m,wb=1/b.m,k=df/(wa+wb);
      a1.x+=dx*k*wa;a1.y+=dy*k*wa;b.x-=dx*k*wb;b.y-=dy*k*wb;}
    // kontakty kol
    for(let i=0;i<2;i++){const q=p[i],c=hit(q.x,q.y,RW);q.c=c;if(!c)continue;
      q.x+=c.nx*(RW-c.d);q.y+=c.ny*(RW-c.d);
      let vx=(q.x-q.px)/h,vy=(q.y-q.py)/h;const vn=vx*c.nx+vy*c.ny;if(vn<0){vx-=vn*c.nx;vy-=vn*c.ny;}
      const tx=c.ny,tyy=-c.nx;let vt=vx*tx+vy*tyy;const vnn=vx*c.nx+vy*c.ny;
      vt*=1-0.015*h;if(brake)vt=Math.sign(vt)*Math.max(0,Math.abs(vt)-14*h);
      vx=tx*vt+c.nx*vnn;vy=tyy*vt+c.ny*vnn;q.px=q.x-vx*h;q.py=q.y-vy*h;
      S.wv[i]=vt/RW;}
    // hlava
    S.lastAngSub=ang();
    const hd=p[2],c=hit(hd.x,hd.y,RH);if(c){S.headHit=true;hd.x+=c.nx*(RH-c.d);hd.y+=c.ny*(RH-c.d);hd.px=hd.x;hd.py=hd.y;}}

  function step(dt){S.t+=dt;const P=A.P(),L=A.held('L'),R=A.held('R');
    const want=(R?1:0)-(L?1:0);S.lean+=(want-S.lean)*Math.min(1,dt*7);S.brake=L&&!R;
    const h=dt/SUB;S.headHit=false;
    for(let i=0;i<SUB;i++)sub(h,S.en>0?P:0,S.lean,S.brake&&(S.p[0].c||S.p[1].c));
    const p=S.p,vx=((p[0].x-p[0].px)+(p[1].x-p[1].px))/2/h;S.v=Math.max(0,vx);S.maxV=Math.max(S.maxV,S.v);
    for(let i=0;i<2;i++){S.wa[i]+=S.wv[i]*dt;if(!p[i].c)S.wv[i]*=1-dt*0.5;}
    S.crank+=(S.en>0?P:0)>5?dt*clamp(S.v*1.3,2,13):0;
    S.dist=Math.max(S.dist,midX());
    S.en=Math.max(0,S.en-DRAIN*dt);
    // vzduch, salta
    const gnd=p[0].c||p[1].c,a=ang();let da=a-S.lastAng;if(da>Math.PI)da-=2*Math.PI;if(da<-Math.PI)da+=2*Math.PI;S.lastAng=a;
    if(!gnd){S.air+=dt;S.airRot+=da;}else{
      if(S.air>0.15){const fl=Math.floor(Math.abs(S.airRot)/(2*Math.PI)+0.12);
        if(fl>0){S.flips+=fl;S.coins+=5*fl;msg((fl>1?fl+'× ':'')+'Salto! +'+5*fl+' 🪙','#c6ff1a');}
        else if(S.air>1.4){S.coins+=3;msg('Dlouhý skok '+S.air.toFixed(1)+' s! +3 🪙','#38bdf8');}}
      S.air=0;S.airRot=0;}
    // sběr
    const cx=(p[0].x+p[1].x+p[2].x)/3,cy=(p[0].y+p[1].y+p[2].y)/3;
    for(const c of S.cn)if(!c.got&&Math.hypot(c.x-cx,c.y-cy)<1.0){c.got=0.01;S.coins++;}
    for(const b of S.bid)if(!b.got&&Math.hypot(b.x-cx,b.y-cy)<1.3){b.got=0.01;S.en=100;msg('🧃 Plná energie!','#38bdf8');}
    for(const o of S.cn)if(o.got)o.got+=dt;for(const o of S.bid)if(o.got)o.got+=dt;
    if(S.en<=0&&S.v<0.4)S.stopT+=dt;else S.stopT=0;
    if(S.headHit)end('Pád na hlavu');else if(S.stopT>1.5)end('Došla energie');
    if(S.hint>0&&S.dist>10)S.hint-=dt;
    spawnAhead();}

  function end(why){if(S.over)return;S.over=true;S.why=why;const s0=S;setTimeout(()=>{if(S===s0&&Hry.game()===GAME)gameOver();},1300);}
  function idle(dt){S.t+=dt;if(S.over){const h=dt/SUB;for(let i=0;i<SUB;i++)sub(h,0,0,true);}for(const m of S.msgs)m.life-=dt;}

  // ---- kreslení ----
  let W=0,Hh=0,sc=40,GH=0,gSky=null,gEarth=null;
  function wx(x){return (x-S.cam.x)*sc+W*0.38;}
  function wy(y){return Hh*0.58-(y-S.cam.y)*sc;}
  function draw(dt){const dpr=A.V.dpr;W=A.V.W;Hh=A.V.H;sc=Math.max(18,Hh/9.5);ctx.setTransform(dpr,0,0,dpr,0,0);
    const p=S.p,tx=midX()+clamp(S.v*0.35,0,5),tyv=(p[0].y+p[1].y+p[2].y)/3;S.cam.x+=(tx-S.cam.x)*Math.min(1,dt*5);S.cam.y+=(tyv-S.cam.y)*Math.min(1,dt*3);
    // obloha a kopce v dálce
    if(GH!==Hh){GH=Hh;gSky=ctx.createLinearGradient(0,0,0,Hh);gSky.addColorStop(0,'#5ab0e8');gSky.addColorStop(0.6,'#bfe3f5');gSky.addColorStop(1,'#e8f4ea');gEarth=ctx.createLinearGradient(0,Hh*0.3,0,Hh);gEarth.addColorStop(0,'#8a5a32');gEarth.addColorStop(1,'#4a2e18');}ctx.fillStyle=gSky;ctx.fillRect(0,0,W,Hh);
    ctx.fillStyle='rgba(255,255,255,.9)';for(let i=0;i<5;i++){const x=((i*260-S.cam.x*sc*0.1)%(W+300)+W+300)%(W+300)-150,y=60+(i*37)%70;ctx.beginPath();ctx.ellipse(x,y,46,14,0,0,7);ctx.ellipse(x+30,y-8,30,14,0,0,7);ctx.fill();}
    for(const [f,col,amp,base] of [[0.15,'#9cc7b0',60,0.52],[0.35,'#6fa98a',45,0.62]]){ctx.fillStyle=col;ctx.beginPath();ctx.moveTo(0,Hh);
      for(let x=0;x<=W+20;x+=20){const u=(x+S.cam.x*sc*f)/180;ctx.lineTo(x,Hh*base-amp*(Math.sin(u)*0.6+Math.sin(u*2.3+1)*0.4)+(S.cam.y*sc*f*0.3));}ctx.lineTo(W,Hh);ctx.fill();}
    // terén
    const x0=S.cam.x-W*0.38/sc-1,x1=x0+W/sc+2,st=Math.max(0.25,6/sc);
    ctx.beginPath();ctx.moveTo(wx(x0),Hh+5);for(let x=x0;x<=x1;x+=st)ctx.lineTo(wx(x),wy(ty(x)));ctx.lineTo(wx(x1),Hh+5);ctx.closePath();
    ctx.fillStyle=gEarth;ctx.fill();
    ctx.beginPath();for(let x=x0;x<=x1;x+=st){const X=wx(x),Y=wy(ty(x));if(x===x0)ctx.moveTo(X,Y);else ctx.lineTo(X,Y);}
    ctx.strokeStyle='#4caf3c';ctx.lineWidth=Math.max(5,sc*0.22);ctx.lineJoin='round';ctx.stroke();ctx.strokeStyle='#7bd35a';ctx.lineWidth=2;ctx.stroke();
    // sloupky po 100 m
    ctx.font='800 '+Math.round(sc*0.38)+'px system-ui';ctx.textAlign='center';
    for(let m=Math.ceil(x0/100)*100;m<=x1;m+=100){if(m<=0)continue;const X=wx(m),Y=wy(ty(m));ctx.fillStyle='#fff';ctx.fillRect(X-2,Y-sc*1.6,4,sc*1.6);
      ctx.fillStyle='#e11d48';ctx.fillRect(X-sc*0.5,Y-sc*1.9,sc,sc*0.5);ctx.fillStyle='#fff';ctx.fillText(m+' m',X,Y-sc*1.52);}
    const bst=S.best;if(bst>20&&bst>x0&&bst<x1){const X=wx(bst),Y=wy(ty(bst));ctx.strokeStyle='#fbbf24';ctx.lineWidth=3;ctx.setLineDash([6,5]);ctx.beginPath();ctx.moveTo(X,Y);ctx.lineTo(X,Y-sc*3);ctx.stroke();ctx.setLineDash([]);
      ctx.fillStyle='#fbbf24';ctx.fillText('🏆 '+bst+' m',X,Y-sc*3.15);}
    // mince a bidony
    for(const c of S.cn){if(c.x<x0||c.x>x1)continue;const k=c.got?1+c.got*2:1,al=c.got?Math.max(0,1-c.got*1.6):1;if(al<=0)continue;
      const X=wx(c.x),Y=wy(c.y+(c.got?c.got*2:Math.sin(S.t*3+c.x)*0.06)),r=sc*0.32*k,sq=Math.abs(Math.cos(S.t*(c.got?14:2.5)+c.x));
      ctx.save();ctx.globalAlpha=al;ctx.translate(X,Y);ctx.scale(Math.max(0.12,sq),1);ctx.beginPath();ctx.arc(0,0,r,0,7);ctx.fillStyle='#f5b301';ctx.fill();
      if(coinImg.complete&&coinImg.naturalWidth){ctx.save();ctx.beginPath();ctx.arc(0,0,r*0.82,0,7);ctx.clip();ctx.drawImage(coinImg,-r*0.82,-r*0.82,r*1.64,r*1.64);ctx.restore();}
      ctx.lineWidth=2;ctx.strokeStyle='#fde68a';ctx.beginPath();ctx.arc(0,0,r,0,7);ctx.stroke();ctx.restore();}
    for(const b of S.bid){if(b.x<x0||b.x>x1)continue;const al=b.got?Math.max(0,1-b.got*1.6):1;if(al<=0)continue;const X=wx(b.x),Y=wy(b.y+(b.got?b.got*2:Math.sin(S.t*2)*0.08)),u=sc*0.2;
      ctx.save();ctx.globalAlpha=al;ctx.fillStyle='rgba(56,189,248,.25)';ctx.beginPath();ctx.arc(X,Y,sc*0.62,0,7);ctx.fill();
      ctx.fillStyle='#38bdf8';ctx.fillRect(X-u,Y-u*1.6,u*2,u*3.4);ctx.fillStyle='#e0f2fe';ctx.fillRect(X-u,Y-u*0.4,u*2,u*0.9);ctx.fillStyle='#0f172a';ctx.fillRect(X-u*0.45,Y-u*2.3,u*0.9,u*0.7);ctx.restore();}
    drawBike();
    // hlášky a nápověda pod kachlemi
    let y=100;for(const m of S.msgs){if(m.life<=0)continue;ctx.globalAlpha=Math.min(1,m.life*2);pill(12,y,m.t,m.col,true);ctx.globalAlpha=1;y+=42;}
    if(S.en<25&&S.en>0&&!S.over&&(S.t*2|0)%2)pill(12,y,'🧃 Málo energie – hledej bidon!','#fbbf24');
    if(S.started&&!S.over&&S.hint>0)hintText('◀ Levé = brzda / dozadu      Pravé = dopředu ▶');
    if(S.over)hintText(S.why==='Pád na hlavu'?'💥 Pád!':'🪫 Došla energie');
    drawPads();}
  function hintText(s){ctx.font='900 '+Math.round(Math.min(30,W/26))+'px system-ui';ctx.textAlign='center';ctx.fillStyle='#fff';ctx.strokeStyle='rgba(0,0,0,.6)';ctx.lineWidth=4;ctx.strokeText(s,W/2,Hh*0.36);ctx.fillText(s,W/2,Hh*0.36);}
  function drawPads(){const r=Math.min(46,Hh*0.11),y=Hh-r-14;
    for(const [s,x,t] of [['L',r+16,'◀'],['R',W-r-16,'▶']]){const on=A.held(s);ctx.globalAlpha=on?0.85:0.4;ctx.fillStyle=on?(s==='L'?'#e11d48':'#16a34a'):'#0f172a';ctx.beginPath();ctx.arc(x,y,r,0,7);ctx.fill();
      ctx.globalAlpha=1;ctx.fillStyle='#fff';ctx.font='900 '+Math.round(r*0.8)+'px system-ui';ctx.textAlign='center';ctx.fillText(t,x,y+r*0.28);}}
  function drawBike(){const p=S.p,a=ang(),ca=Math.cos(a),sa=Math.sin(a);
    const R=[wx(p[0].x),wy(p[0].y)],F=[wx(p[1].x),wy(p[1].y)],Hd=[wx(p[2].x),wy(p[2].y)],r=RW*sc;
    const loc=(u,v)=>[wx(p[0].x+u*ca-v*sa),wy(p[0].y+u*sa+v*ca)];   // souřadnice v rámu kola (u dopředu, v nahoru)
    for(const [i,C] of [[0,R],[1,F]]){ctx.lineWidth=Math.max(2,sc*0.08);ctx.strokeStyle='#111';ctx.beginPath();ctx.arc(C[0],C[1],r,0,7);ctx.stroke();
      ctx.lineWidth=1;ctx.strokeStyle='#9ca3af';for(let k=0;k<6;k++){const q=-S.wa[i]+k*Math.PI/3;ctx.beginPath();ctx.moveTo(C[0],C[1]);ctx.lineTo(C[0]+Math.cos(q)*r,C[1]-Math.sin(q)*r);ctx.stroke();}}
    const BB=loc(0.42,0.05),SEAT=loc(0.28,0.62),BAR=loc(0.92,0.7),HT=loc(0.86,0.5);
    ctx.lineCap='round';ctx.strokeStyle='#e11d48';ctx.lineWidth=Math.max(3,sc*0.1);ctx.beginPath();
    ctx.moveTo(R[0],R[1]);ctx.lineTo(BB[0],BB[1]);ctx.lineTo(SEAT[0],SEAT[1]);ctx.lineTo(R[0],R[1]);ctx.moveTo(BB[0],BB[1]);ctx.lineTo(HT[0],HT[1]);ctx.lineTo(SEAT[0],SEAT[1]);ctx.moveTo(HT[0],HT[1]);ctx.lineTo(F[0],F[1]);ctx.moveTo(HT[0],HT[1]);ctx.lineTo(BAR[0],BAR[1]);ctx.stroke();
    // jezdec: kyčel u sedla, rameno směrem k bodu jezdce, ruce na řídítka, nohy šlapou
    const lean=S.lean*0.18,SH=[SEAT[0]+(Hd[0]-SEAT[0])*0.78+lean*sc*ca,SEAT[1]+(Hd[1]-SEAT[1])*0.78+lean*sc*sa];
    const crank=S.crank,cr=sc*0.17;
    for(const ph of [0,Math.PI]){const q=crank+ph,PD=[BB[0]+Math.cos(q)*cr,BB[1]+Math.sin(q)*cr];
      const hip=SEAT,lx=PD[0]-hip[0],ly=PD[1]-hip[1],d=Math.hypot(lx,ly),Lh=sc*0.46,kd=Math.sqrt(Math.max(0,Lh*Lh-d*d/4)),mx=(hip[0]+PD[0])/2,my=(hip[1]+PD[1])/2;
      const K=[mx+(-ly/d)*kd*(ca>=0?-1:1)*-1,my+(lx/d)*kd*-1];
      ctx.strokeStyle=ph?'#1e293b':'#334155';ctx.lineWidth=Math.max(3,sc*0.12);ctx.beginPath();ctx.moveTo(hip[0],hip[1]);ctx.lineTo(K[0],K[1]);ctx.lineTo(PD[0],PD[1]);ctx.stroke();}
    ctx.strokeStyle='#c6ff1a';ctx.lineWidth=Math.max(5,sc*0.2);ctx.beginPath();ctx.moveTo(SEAT[0],SEAT[1]);ctx.lineTo(SH[0],SH[1]);ctx.stroke();
    ctx.strokeStyle='#f1c7a3';ctx.lineWidth=Math.max(2,sc*0.08);ctx.beginPath();ctx.moveTo(SH[0],SH[1]);ctx.lineTo((SH[0]+BAR[0])/2+sc*0.05*sa,(SH[1]+BAR[1])/2+sc*0.08);ctx.lineTo(BAR[0],BAR[1]);ctx.stroke();
    const HC=[SH[0]+(Hd[0]-SEAT[0])*0.28,SH[1]+(Hd[1]-SEAT[1])*0.28],hr=RH*sc*0.85;
    ctx.fillStyle='#f1c7a3';ctx.beginPath();ctx.arc(HC[0],HC[1],hr,0,7);ctx.fill();
    ctx.fillStyle='#e11d48';ctx.beginPath();ctx.arc(HC[0],HC[1],hr*1.05,Math.PI+(-a)-0.2,2*Math.PI+(-a)+0.2);ctx.fill();}

  // ---- okna ----
  function intro(){reset();const b=A.best('stezka').best;A.overlay('<h1>⛰️ Horská <span>stezka</span></h1>'+
    '<p>Jeď co nejdál, watty táhnou zadní kolo. <b>▶ Pravé</b> (Di2 kanál 3+4, pravá půlka, →) = váha dopředu, ve vzduchu točí dopředu. <b>◀ Levé</b> (kanál 1+2, levá půlka, ←) = brzda a váha dozadu.</p>'+
    '<p>Nespadni na hlavu. Bidon 🧃 doplní energii, salto = +5 🪙.</p>'+
    '<p class="st">'+(A.isDemo()?'Bez trenažéru demo 230 W. ':'')+'ERG v menu ☰. Rekord: <b>'+b+' m</b></p>'+
    '<button class="big primary" data-a="go">Jet</button><button class="big" data-a="back">Zpět na dráhu</button>',{go:()=>{A.hideOverlay();S.started=true;}});}
  function gameOver(){const d=Math.floor(S.dist),r=A.best('stezka',d);
    A.overlay('<h1>'+(r.isNew?'🏆 Nový <span>rekord!</span>':(S.why==='Konec'?'Konec':S.why==='Pád na hlavu'?'💥 <span>Pád</span>':'🪫 Došla <span>energie</span>'))+'</h1><table>'+
      '<tr><td>Ujeto</td><td>'+d+' m</td></tr><tr><td>Mince · salta</td><td>'+S.coins+' 🪙 · '+S.flips+'</td></tr>'+
      '<tr><td>Nejvyšší rychlost</td><td>'+(S.maxV*3.6).toFixed(0)+' km/h</td></tr><tr><td>Rekord</td><td>'+r.best+' m</td></tr></table>'+
      '<button class="big primary" data-a="go">Znovu</button><button class="big" data-a="back">Zpět na dráhu</button>',{go:()=>{reset();S.started=true;A.hideOverlay();}});}

  const GAME={id:'stezka',ic:'⛰️',name:'Horská stezka',txt:'Kopce, skoky a salta. Watty táhnou, páčky naklání kolo.',lr:true,
    bestTxt:()=>{const b=A.best('stezka').best;return b?'Rekord '+b+' m.':'';},
    chips:[{post:' m',col:'#c6ff1a'},{pre:'🧃 ',post:' %',col:'#38bdf8'},{pre:'🪙 ',col:'#fde68a'}],
    chipVals:()=>S?[Math.floor(S.dist),Math.ceil(S.en),S.coins]:[0,0,0],
    kmh:()=>S?S.v*3.6:0,
    start:intro,
    frame:dt=>{if(!S)return;if(S.started&&!S.over){step(dt);for(const m of S.msgs)m.life-=dt;}else idle(dt);draw(dt);},
    action:()=>{},
    quit:()=>{if(S&&S.started&&!S.over&&S.dist>20){S.over=true;S.why='Konec';gameOver();return true;}return false;},
    stopped:()=>{S=null;},
    state:()=>S,ground:x=>ty(x)};   // ladění: výška terénu
  Hry.register(GAME);
})();
