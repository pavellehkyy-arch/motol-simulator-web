// ---------- HRA: 🌊 Pelotonová vlna (js/hry-vlna.js, rám v js/hry.js) ----------
// Balík cyklistů jede městem, rychlost dávají watty (vFor). Chodce, kterého balík dojede, posadí na kolo a jede s vámi.
// Výkopy, zábrany a kužely se přeskakují (akce = skok: ťuknutí, mezerník, páčka Di2 kanál 3); první jezdec skočí hned,
// ostatní na stejném místě silnice. Auto rozrazí jen balík s aspoň tolika jezdci, kolik je na cedulce, zezadu dojíždí
// sběrný vůz 🧹. Jen lokálně, rekord v localStorage motol_hra_vlna. Ladění: MT.Hry.game().state().
(()=>{
  const A=Hry.api,{ctx,clamp,rnd,power,isDemo,pill}=A;
  let W=0,Hh=0,dpr=1;
  const MAXR=80,G=22,VJ=8,ROAD=0.82;   // max. jezdců, gravitace, výskok (m/s), poloha silnice (podíl výšky)
  const JERSEY=['#e11d48','#2563eb','#f59e0b','#16a34a','#9333ea','#0ea5e9','#f97316','#c6ff1a','#ec4899','#14b8a6'];
  const SHIRT=['#64748b','#a16207','#be123c','#0f766e','#4338ca','#ca8a04','#7c3aed','#15803d'];
  const SKIN=['#f1c7a3','#d9a57f','#a8754f','#f5d6bd'];
  const coinImg=new Image();coinImg.src='img/vojta-coin.webp?v=4.33';

  // ---- stav hry ----
  let S=null,pS=0;
  function rider(x,col){return {x,y:0,vy:0,col:col||JERSEY[(Math.random()*JERSEY.length)|0],skin:SKIN[(Math.random()*4)|0],crank:Math.random()*6.3,jk:0,ground:true,lane:0};}
  function reset(){
    S={t:0,A:0,v:0,dist:0,riders:[],dead:[],obs:[],peds:[],items:[],fx:[],jumps:[],jid:0,next:18,conv:0,coins:0,maxN:1,
      wagon:30,turbo:0,over:false,K:30,hint:4,smashed:0};
    S.riders.push(rider(0,'#c6ff1a'));}
  const alive=()=>S.riders.length;
  const front=()=>S.riders.reduce((m,r)=>r.x>m?r.x:m,-1e9);
  const back=()=>S.riders.reduce((m,r)=>r.x<m?r.x:m,1e9);

  // ---- výkon z trenažéru (sledovaný jezdec), bez trenažéru demo ----
  const vFor=P=>P<5?0:3+0.6*Math.sqrt(P);   // 150 W ≈ 37 km/h, 250 W ≈ 45, 400 W ≈ 54

  // ---- generování trati ----
  function spawn(){
    const d=S.next;
    if(d<60){if(Math.random()<0.7)peds(d);else coinArc(d);S.next+=rnd(14,22);return;}
    const lvl=clamp(d/2500,0,1),r=Math.random(),gap=rnd(16,30)*(1-0.35*lvl);
    if(r<0.30)peds(d);
    else if(r<0.45)S.obs.push({k:'hole',x:d,w:rnd(2,2.6+2*lvl)});
    else if(r<0.58)S.obs.push({k:'bar',x:d,w:0.5,h:0.85});
    else if(r<0.66)S.obs.push({k:'cone',x:d,w:0.4,h:0.6});
    else if(r<0.76&&d>250){const need=clamp(Math.round(3+d/220+rnd(-1,2)),3,40);S.obs.push({k:'car',x:d,w:4,h:1.3,need,col:SHIRT[(Math.random()*SHIRT.length)|0]});peds(d+7);}
    else if(r<0.80)S.items.push({k:'bidon',x:d,y:1.6});
    else if(r<0.90){S.obs.push({k:'hole',x:d,w:rnd(2,3)});coinArc(d-1.2,true);}
    else coinArc(d);
    S.next+=gap;}
  function peds(d){const n=1+((Math.random()*(2+Math.min(4,S.next/400)))|0);
    for(let i=0;i<n;i++){const run=Math.random()<0.3;S.peds.push({x:d+i*rnd(1.2,2.2),v:run?rnd(2,3):rnd(0.8,1.4),run,col:SHIRT[(Math.random()*SHIRT.length)|0],skin:SKIN[(Math.random()*4)|0],ph:Math.random()*6.3,bag:Math.random()<0.3,face:-1});}}
  function coinArc(d,over){for(let i=0;i<5;i++){const u=i/4;S.items.push({k:'coin',x:d+i*1.1,y:over?0.9+2.0*Math.sin(u*Math.PI):1.0+0.25*Math.sin(u*Math.PI)});}}

  // ---- skok: první jezdec skočí hned, ostatní na stejném místě silnice ----
  function jump(){if(!S||S.over||!S.started)return;const fx=front();S.jumps.push({id:++S.jid,x:fx-0.05});S.hint=0;};

  function crash(r,k){r.dead=k;r.vx=k==='fall'?S.v*0.6:-rnd(2,5);r.vy=k==='fall'?0:rnd(3,6);r.rot=0;r.life=1.4;S.dead.push(r);}
  function addFx(x,y,txt,col){S.fx.push({x,y,txt,col:col||'#fff',t:0});}

  // ---- krok simulace ----
  function step(dt){
    S.t+=dt;
    pS=A.P();
    let v=vFor(pS);if(S.turbo>0){S.turbo-=dt;v=Math.max(v,12)*1.35;}
    S.v+=(v-S.v)*Math.min(1,dt*1.5);
    S.A+=S.v*dt;S.dist=Math.max(S.dist,S.A);
    while(S.next<S.A+90)spawn();
    // jezdci: místa v balíku (řady po 3 do hloubky), skoky, pády
    const n=S.riders.length,slotDx=n>20?1.0:1.25;
    S.riders.sort((a,b)=>b.x-a.x);
    S.riders.forEach((r,i)=>{
      const tx=S.A-Math.floor(i/3)*slotDx-(i%3)*0.35;r.lane=i%3;
      r.x+=(S.v+clamp((tx-r.x)*1.6,-4,4))*dt;
      r.crank+=dt*(S.v>0.5?6+S.v*0.5:0);
      const J=S.jumps.find(j=>j.id>r.jk);
      if(J&&r.x>=J.x){r.jk=J.id;if(r.ground){r.vy=VJ;r.ground=false;}}
      if(!r.ground){r.vy-=G*dt;r.y+=r.vy*dt;if(r.y<=0){r.y=0;r.vy=0;r.ground=true;}}});
    const minJ=S.riders.reduce((m,r)=>Math.min(m,r.jk),1e9);S.jumps=S.jumps.filter(j=>j.id>minJ);
    // překážky
    for(const o of S.obs){
      for(const r of S.riders){if(r.dead)continue;
        if(o.k==='hole'){if(r.ground&&r.x>o.x+0.35&&r.x<o.x+o.w-0.35)crash(r,'fall');continue;}
        if(o.broken)continue;
        if(r.x+0.55>o.x&&r.x-0.55<o.x+o.w&&r.y<o.h){
          if(S.turbo>0){o.broken=true;o.vy=6;o.rot=0;addFx(o.x,o.h+0.5,'💥');continue;}
          if(o.k==='car'){if(alive()>=o.need){o.broken=true;o.vy=7;o.rot=0;S.smashed++;S.coins+=5;addFx(o.x+2,2.6,'💥 +5 🪙','#ffd34d');}
            else{crash(r,'hit');o.need=Math.max(1,o.need-1);}}
          else{crash(r,'hit');if(o.k==='cone'){o.broken=true;o.vy=4;o.rot=0;}}}}}
    // chodci: kdo do nich vjede, ten je posadí na kolo
    for(const p of S.peds){if(p.got)continue;p.x-=p.v*dt;p.ph+=dt*(p.run?11:6);
      for(const r of S.riders){if(r.dead||Math.abs(r.x-p.x)>0.6||r.y>1.3)continue;
        p.got=true;S.conv++;if(S.riders.length<MAXR){const nr=rider(p.x);nr.skin=p.skin;nr.jk=S.jid;S.riders.push(nr);}else S.coins+=2;
        addFx(p.x,2.3,'+1 🚴','#c6ff1a');break;}}
    // předměty
    for(const it of S.items){if(it.got)continue;
      for(const r of S.riders){if(r.dead||Math.abs(r.x-it.x)>0.7||Math.abs(r.y+1.0-it.y)>0.85)continue;
        it.got=true;if(it.k==='coin')S.coins++;else{S.turbo=6;addFx(it.x,2.5,'🧃 TURBO','#38bdf8');}break;}}
    S.riders=S.riders.filter(r=>!r.dead);
    S.maxN=Math.max(S.maxN,S.riders.length);
    // sběrný vůz: dojíždí zezadu, s ujetou vzdáleností zrychluje
    const vw=Math.min(14,8+S.dist*0.0028);
    S.wagon=clamp(S.wagon+(S.v-vw)*dt,-1,40);
    if(S.wagon<=0&&S.riders.length){const r=S.riders.reduce((m,x)=>x.x<m.x?x:m);crash(r,'hit');r.vx=-1;S.riders=S.riders.filter(x=>x!==r);S.wagon=5;addFx(r.x,2,'🧹','#fbbf24');}
    // úklid
    const cut=S.A-60;
    S.obs=S.obs.filter(o=>o.x+o.w>cut);S.peds=S.peds.filter(p=>!p.got&&p.x>cut);S.items=S.items.filter(i=>!i.got&&i.x>cut);
    anim(dt);
    if(!S.riders.length&&!S.over){S.over=true;const s0=S;setTimeout(()=>{if(S===s0&&Hry.game()===GAME)gameOver();},1200);}}

  // dojezd po konci hry: jen padající jezdci, létající auta a nápisy (počty už se nemění)
  function anim(dt){
    for(const d of S.dead){d.life-=dt;d.x+=d.vx*dt;d.vy-=G*dt;d.y+=d.vy*dt;if(d.dead==='hit'){d.rot-=dt*6;if(d.y<0){d.y=0;d.vy=0;d.vx*=0.9;}}}
    S.dead=S.dead.filter(d=>d.life>0);
    for(const o of S.obs)if(o.broken&&o.vy!=null){o.vy-=G*dt*0.6;o.lift=(o.lift||0)+o.vy*dt;o.rot+=dt*4;o.slide=(o.slide||0)+S.v*0.6*dt;}
    for(const f of S.fx)f.t+=dt;S.fx=S.fx.filter(f=>f.t<1.2);}
  // ---- kreslení ----
  let K=30,camX=0,GY=0;
  const sx=x=>(x-camX)*K,sy=y=>GY-y*K;
  function hash(i){let h=Math.imul(i^0x9e3779b9,0x85ebca6b);h^=h>>>13;h=Math.imul(h,0xc2b2ae35);return ((h^h>>>16)>>>0)/4294967296;}
  function drawBg(){
    const g=ctx.createLinearGradient(0,0,0,GY);g.addColorStop(0,'#3b82c4');g.addColorStop(1,'#bfe3f7');ctx.fillStyle=g;ctx.fillRect(0,0,W,GY);
    // vzdálené kopce
    ctx.fillStyle='#8fb8a0';ctx.beginPath();ctx.moveTo(0,GY);const o1=camX*K*0.1;
    for(let x=0;x<=W+20;x+=20){const u=(x+o1)/180;ctx.lineTo(x,GY-K*2.2-K*1.6*(0.5+0.5*Math.sin(u)*Math.cos(u*0.37)));}ctx.lineTo(W,GY);ctx.fill();
    // domy a stromy (paralaxa 0,45)
    const p=0.45,seg=K*3.2,o2=camX*K*p,i0=Math.floor(o2/seg)-1;
    for(let i=i0;i<i0+W/seg+3;i++){const x=i*seg-o2,h=hash(i);
      if(h<0.55){const bh=K*(2.4+h*5),bw=seg*0.85;ctx.fillStyle=['#c9b79c','#d6c3a5','#b8a48a','#e0cfb4'][(h*40|0)%4];ctx.fillRect(x,GY-K*1.1-bh,bw,bh);
        ctx.fillStyle='rgba(60,80,110,.55)';for(let wy=GY-K*1.1-bh+K*0.4;wy<GY-K*1.7;wy+=K*0.9)for(let wx=x+K*0.3;wx<x+bw-K*0.4;wx+=K*0.7)ctx.fillRect(wx,wy,K*0.35,K*0.45);
        ctx.fillStyle='#a5432f';ctx.fillRect(x-K*0.1,GY-K*1.1-bh-K*0.2,bw+K*0.2,K*0.25);}
      else{ctx.fillStyle='#6b4f32';ctx.fillRect(x+seg*0.45,GY-K*2.4,K*0.18,K*1.4);ctx.fillStyle=h<0.8?'#3f8f4a':'#4fa35b';ctx.beginPath();ctx.arc(x+seg*0.49,GY-K*2.7,K*(0.8+h*0.4),0,7);ctx.fill();}}
    // chodník a silnice
    ctx.fillStyle='#9ca3af';ctx.fillRect(0,GY-K*1.1,W,K*0.4);
    ctx.fillStyle='#374151';ctx.fillRect(0,GY-K*0.7,W,Hh-GY+K*0.7);
    ctx.fillStyle='#e5e7eb';const dash=K*3,o3=(camX*K)%(dash*2);for(let x=-o3;x<W;x+=dash*2)ctx.fillRect(x,GY+(Hh-GY)*0.45,dash,Math.max(2,K*0.08));
    ctx.fillStyle='#1f2937';ctx.fillRect(0,GY-K*0.7,W,Math.max(2,K*0.06));}
  function line(a,b,c,d){ctx.beginPath();ctx.moveTo(a,b);ctx.lineTo(c,d);ctx.stroke();}
  function leg(hx,hy,px,py,L1,front){const dx=px-hx,dy=py-hy,d=Math.min(Math.hypot(dx,dy),L1*1.98),a=Math.atan2(dy,dx),k=Math.acos(clamp(d/(2*L1),-1,1))*front;
    const kx=hx+Math.cos(a-k)*L1,ky=hy+Math.sin(a-k)*L1;line(hx,hy,kx,ky);line(kx,ky,hx+Math.cos(a)*d,hy+Math.sin(a)*d);}
  // cyklista z boku (jede doprava), x,y = bod dotyku na silnici v px
  function drawRider(x,y,r,k,glow){
    const wr=0.34*k,wy=y-wr,bb={x:x-0.05*k,y:wy+0.02*k},seat={x:x-0.24*k,y:wy-0.56*k},ht={x:x+0.37*k,y:wy-0.5*k},bar={x:x+0.43*k,y:wy-0.58*k};
    ctx.lineCap='round';ctx.lineJoin='round';
    if(glow){ctx.fillStyle='rgba(56,189,248,.28)';ctx.beginPath();ctx.ellipse(x,wy-0.4*k,1.0*k,0.95*k,0,0,7);ctx.fill();}
    const hip={x:seat.x+0.02*k,y:seat.y-0.05*k},sh={x:x+0.18*k,y:wy-1.02*k},head={x:x+0.33*k,y:wy-1.15*k};
    const ped=a=>({x:bb.x+Math.cos(a)*0.17*k,y:bb.y+Math.sin(a)*0.17*k});
    // zadní noha
    ctx.strokeStyle='#1e293b';ctx.lineWidth=0.11*k;const p2=ped(r.crank+Math.PI);leg(hip.x,hip.y,p2.x,p2.y,0.47*k,-1);
    // kola
    ctx.strokeStyle='#111';ctx.lineWidth=0.06*k;for(const cx of [x-0.52*k,x+0.52*k]){ctx.beginPath();ctx.arc(cx,wy,wr,0,7);ctx.stroke();}
    ctx.strokeStyle='rgba(200,200,200,.5)';ctx.lineWidth=0.015*k;for(const cx of [x-0.52*k,x+0.52*k])for(let s=0;s<3;s++){const a=r.crank*0.8+s*1.05;line(cx-Math.cos(a)*wr,wy-Math.sin(a)*wr,cx+Math.cos(a)*wr,wy+Math.sin(a)*wr);}
    // rám
    ctx.strokeStyle=r.col;ctx.lineWidth=0.055*k;
    line(x-0.52*k,wy,bb.x,bb.y);line(bb.x,bb.y,seat.x,seat.y);line(seat.x,seat.y,x-0.52*k,wy);line(bb.x,bb.y,ht.x,ht.y);line(seat.x,seat.y,ht.x,ht.y);line(ht.x,ht.y,x+0.52*k,wy);
    ctx.strokeStyle='#222';ctx.lineWidth=0.04*k;line(ht.x,ht.y,bar.x,bar.y);ctx.beginPath();ctx.arc(bar.x+0.05*k,bar.y+0.08*k,0.08*k,-Math.PI/2,Math.PI/2);ctx.stroke();
    // tělo
    ctx.strokeStyle=r.col;ctx.lineWidth=0.16*k;line(hip.x,hip.y,sh.x,sh.y);
    ctx.strokeStyle=r.skin;ctx.lineWidth=0.07*k;line(sh.x,sh.y,bar.x+0.04*k,bar.y+0.12*k);
    ctx.strokeStyle='#111827';ctx.lineWidth=0.12*k;const p1=ped(r.crank);leg(hip.x,hip.y,p1.x,p1.y,0.47*k,-1);
    ctx.fillStyle=r.skin;ctx.beginPath();ctx.arc(head.x,head.y,0.11*k,0,7);ctx.fill();
    ctx.fillStyle=r.col;ctx.beginPath();ctx.ellipse(head.x-0.03*k,head.y-0.04*k,0.15*k,0.09*k,-0.25,Math.PI,0);ctx.fill();}
  function drawPed(p){const x=sx(p.x),y=GY,k=K,sw=Math.sin(p.ph)*(p.run?0.5:0.3),lean=p.run?0.12:0;
    ctx.lineCap='round';ctx.strokeStyle='#1f2937';ctx.lineWidth=0.11*k;
    const hip={x:x,y:y-0.9*k},sh={x:x-lean*k,y:y-1.45*k};
    line(hip.x,hip.y,x+sw*0.45*k,y);line(hip.x,hip.y,x-sw*0.45*k,y);
    ctx.strokeStyle=p.col;ctx.lineWidth=0.2*k;line(hip.x,hip.y,sh.x,sh.y);
    ctx.strokeStyle=p.skin;ctx.lineWidth=0.065*k;line(sh.x,sh.y,sh.x-sw*0.35*k,sh.y+0.5*k);line(sh.x,sh.y,sh.x+sw*0.35*k,sh.y+0.5*k);
    if(p.bag){ctx.fillStyle='#7c2d12';ctx.fillRect(sh.x+0.06*k,sh.y+0.02*k,0.18*k,0.36*k);}
    ctx.fillStyle=p.skin;ctx.beginPath();ctx.arc(sh.x-0.02*k,sh.y-0.2*k,0.13*k,0,7);ctx.fill();
    ctx.fillStyle='#000';ctx.fillRect(sh.x-0.12*k,sh.y-0.24*k,0.04*k,0.04*k);}
  function drawObs(o){const x=sx(o.x),k=K;
    if(o.k==='hole'){const w=o.w*k;const t=GY-0.7*k;ctx.fillStyle='#0b0f17';ctx.fillRect(x,t,w,Hh-t);ctx.fillStyle='#78350f';ctx.fillRect(x-0.1*k,t,0.15*k,Hh-t);ctx.fillRect(x+w-0.05*k,t,0.15*k,Hh-t);
      // cedule „výkop“
      ctx.fillStyle='#555';ctx.fillRect(x-0.9*k,GY-1.6*k,0.06*k,0.9*k);ctx.fillStyle='#fbbf24';ctx.beginPath();ctx.moveTo(x-0.87*k,GY-2.15*k);ctx.lineTo(x-0.55*k,GY-1.6*k);ctx.lineTo(x-1.19*k,GY-1.6*k);ctx.fill();
      ctx.fillStyle='#000';ctx.font='bold '+Math.round(0.36*k)+'px system-ui';ctx.textAlign='center';ctx.fillText('!',x-0.87*k,GY-1.68*k);return;}
    ctx.save();ctx.translate(x+(o.slide||0)*k,GY-(o.lift||0)*k);if(o.rot)ctx.rotate(-o.rot);ctx.globalAlpha=o.broken?Math.max(0,1-(o.rot||0)/6):1;
    if(o.k==='bar'){ctx.fillStyle='#444';ctx.fillRect(0,-o.h*k,0.06*k,o.h*k);ctx.fillRect(o.w*k*2,-o.h*k,0.06*k,o.h*k);
      for(let i=0;i<5;i++){ctx.fillStyle=i%2?'#fff':'#dc2626';ctx.fillRect(i*0.24*k-0.1*k,-o.h*k,0.24*k,0.28*k);}}
    else if(o.k==='cone'){ctx.fillStyle='#f97316';ctx.beginPath();ctx.moveTo(0,0);ctx.lineTo(o.w*k,0);ctx.lineTo(o.w*k*0.5,-o.h*k);ctx.fill();ctx.fillStyle='#fff';ctx.fillRect(o.w*k*0.27,-o.h*k*0.55,o.w*k*0.46,o.h*k*0.14);}
    else if(o.k==='car'){const L=o.w*k,h=o.h*k;ctx.fillStyle=o.col;ctx.beginPath();ctx.roundRect?ctx.roundRect(0,-h*0.78,L,h*0.55,0.15*k):ctx.rect(0,-h*0.78,L,h*0.55);ctx.fill();
      ctx.beginPath();ctx.moveTo(L*0.2,-h*0.78);ctx.lineTo(L*0.32,-h*1.15);ctx.lineTo(L*0.72,-h*1.15);ctx.lineTo(L*0.85,-h*0.78);ctx.fill();
      ctx.fillStyle='#bfdbfe';ctx.fillRect(L*0.34,-h*1.08,L*0.17,h*0.27);ctx.fillRect(L*0.54,-h*1.08,L*0.16,h*0.27);
      ctx.fillStyle='#111';for(const cx of [L*0.2,L*0.8]){ctx.beginPath();ctx.arc(cx,-0.3*k,0.3*k,0,7);ctx.fill();}
      if(!o.broken){const ok=alive()>=o.need;ctx.fillStyle=ok?'#16a34a':'#dc2626';const bw=1.6*k,bh=0.55*k;ctx.fillRect(L/2-bw/2,-h*1.15-bh-0.2*k,bw,bh);
        ctx.fillStyle='#fff';ctx.font='900 '+Math.round(0.4*k)+'px system-ui';ctx.textAlign='center';ctx.fillText('🚴 '+o.need,L/2,-h*1.15-0.33*k);}}
    ctx.restore();}
  function drawItem(it){const x=sx(it.x),y=sy(it.y),k=K;
    if(it.k==='coin'){const r=0.28*k,sq=Math.abs(Math.cos(S.t*3+it.x));
      if(coinImg.complete&&coinImg.naturalWidth){ctx.drawImage(coinImg,x-r*sq,y-r,2*r*sq,2*r);}else{ctx.fillStyle='#fbbf24';ctx.beginPath();ctx.ellipse(x,y,r*sq,r,0,0,7);ctx.fill();}}
    else{const b=Math.sin(S.t*4)*0.08*k;ctx.fillStyle='#38bdf8';ctx.fillRect(x-0.13*k,y-0.3*k+b,0.26*k,0.55*k);ctx.fillStyle='#0c4a6e';ctx.fillRect(x-0.08*k,y-0.42*k+b,0.16*k,0.12*k);
      ctx.fillStyle='#fff';ctx.font='bold '+Math.round(0.2*k)+'px system-ui';ctx.textAlign='center';ctx.fillText('⚡',x,y+0.05*k+b);}}
  function drawWagon(){const xb=back(),x=sx(xb-S.wagon-4.6),k=K;
    if(x+5*k<0)return;   // mimo obraz: varování ukazuje lišta nahoře
    const y=GY;ctx.fillStyle='#e5e7eb';ctx.fillRect(x,y-2.1*k,3.4*k,1.8*k);ctx.fillStyle='#d1d5db';ctx.fillRect(x+3.4*k,y-1.5*k,1.2*k,1.2*k);
    ctx.fillStyle='#93c5fd';ctx.fillRect(x+3.6*k,y-1.4*k,0.7*k,0.5*k);ctx.fillStyle='#fbbf24';ctx.fillRect(x,y-1.35*k,3.4*k,0.25*k);
    ctx.fillStyle='#111';for(const cx of [x+0.8*k,x+3.8*k]){ctx.beginPath();ctx.arc(cx,y-0.3*k,0.32*k,0,7);ctx.fill();}
    ctx.font=Math.round(0.9*k)+'px system-ui';ctx.textAlign='center';ctx.fillText('🧹',x+1.7*k,y-1.55*k);
    // koště na střeše
    ctx.strokeStyle='#92400e';ctx.lineWidth=0.08*k;line(x+0.4*k,y-2.1*k,x+2.6*k,y-2.6*k);}
  function draw(){
    ctx.setTransform(dpr,0,0,dpr,0,0);
    const n=S.riders.length,len=n?front()-back():0;
    const Kt=Math.min(Hh/9,W/(24+Math.min(len,34)*0.7));K+=(Kt-K)*0.05;if(!S.kInit){K=Kt;S.kInit=1;}
    GY=Hh*ROAD;camX=S.A-W*0.52/K;
    drawBg();
    for(const o of S.obs)if(o.k==='hole')drawObs(o);
    for(const it of S.items)if(!it.got)drawItem(it);
    for(const o of S.obs)if(o.k!=='hole')drawObs(o);
    for(const p of S.peds)drawPed(p);
    drawWagon();
    for(let lane=2;lane>=0;lane--)for(const r of S.riders)if(r.lane===lane)drawRider(sx(r.x),sy(r.y)-lane*0.16*K,r,K,S.turbo>0);
    for(const d of S.dead){ctx.save();ctx.globalAlpha=clamp(d.life,0,1);const x=sx(d.x),y=sy(d.y);ctx.translate(x,y-0.6*K);ctx.rotate(d.rot||0);drawRider(0,0.6*K,d,K,false);ctx.restore();}
    for(const f of S.fx){ctx.globalAlpha=1-f.t/1.2;ctx.fillStyle=f.col;ctx.font='900 '+Math.round(0.6*K)+'px system-ui';ctx.textAlign='center';ctx.fillText(f.txt,sx(f.x),sy(f.y+f.t*1.2));}
    ctx.globalAlpha=1;hud();}
  function hud(){let x=10;const y=96;   // jezdci, metry a mince jsou v kachlích nahoře (tiles), tady jen hlášky pod nimi
    if(isDemo())x+=pill(x,y+4,'demo (bez trenažéru)','#cbd5e1')+6;
    if(S.turbo>0)pill(x,y+4,'⚡ TURBO '+S.turbo.toFixed(1)+' s','#38bdf8');
    if(S.wagon<12&&S.riders.length)pill(10,y+44,'🧹 Sběrný vůz '+Math.max(0,S.wagon).toFixed(0)+' m – šlapej!','#fbbf24');
    if(S.hint>0&&S.dist>40){const a=S.obs.find(o=>o.x>S.A&&o.x<S.A+25&&o.k!=='car');if(a){ctx.font='900 '+Math.round(Math.min(34,W/22))+'px system-ui';ctx.textAlign='center';ctx.fillStyle='#fff';ctx.strokeStyle='rgba(0,0,0,.6)';ctx.lineWidth=4;
      const s='Skok = kanál 3 (ťuknutí, mezerník)';ctx.strokeText(s,W/2,Hh*0.5);ctx.fillText(s,W/2,Hh*0.5);}}}

  // ---- okna: start, konec ----
  function intro(){reset();const b=A.best('vlna').best;A.overlay('<h1>🌊 Pelotonová <span>vlna</span></h1>'+
    '<p>Šlapej a veď svůj balík městem. Každého chodce, kterého dojedeš, posadíš na kolo a jede s vámi. Výkopy, zábrany a kužely přeskoč – páčka Di2 <b>kanál 3</b>, ťuknutí do obrazovky nebo mezerník. Auto rozrazí jen balík s aspoň tolika jezdci, kolik je na cedulce. Bidon ⚡ = turbo. Zezadu dojíždí sběrný vůz 🧹 – když zpomalíš, sebere ti posledního.</p>'+
    '<p class="st">Rychlost = tvoje watty'+(isDemo()?' (bez trenažéru demo 230 W, s ERG nastavené watty)':'')+'. '+A.ergNote()+' Rekord: <b>'+b+' m</b></p>'+
    '<button class="big primary" data-a="go">Jet</button><button class="big" data-a="back">Zpět na dráhu</button>',{go:()=>{A.hideOverlay();S.started=true;}});}
  function gameOver(){const d=Math.floor(S.dist),r=A.best('vlna',d);
    A.overlay('<h1>'+(r.isNew?'🏆 Nový <span>rekord!</span>':'Balík <span>je pryč</span>')+'</h1><table>'+
      '<tr><td>Ujeto</td><td>'+d+' m</td></tr><tr><td>Největší balík</td><td>'+S.maxN+' 🚴</td></tr><tr><td>Posazeno na kolo</td><td>'+S.conv+'</td></tr>'+
      '<tr><td>Rozražená auta</td><td>'+S.smashed+'</td></tr><tr><td>Mince</td><td>'+S.coins+' 🪙</td></tr><tr><td>Rekord</td><td>'+r.best+' m</td></tr></table>'+
      '<button class="big primary" data-a="go">Znovu</button><button class="big" data-a="back">Zpět na dráhu</button>',{go:()=>{reset();S.started=true;A.hideOverlay();}});}

  const GAME={id:'vlna',ic:'🌊',name:'Pelotonová vlna',txt:'Šlapej, sbírej chodce na kola a přeskakuj výkopy. Watty = rychlost.',
    bestTxt:()=>{const b=A.best('vlna').best;return b?'Rekord '+b+' m.':'';},
    chips:[{pre:'🚴 ',col:'#c6ff1a'},{post:' m'},{pre:'🪙 ',col:'#fde68a'}],
    chipVals:()=>S?[S.riders.length,Math.floor(S.dist),S.coins]:[0,0,0],
    kmh:()=>S?S.v*3.6:0,
    start:intro,
    frame:dt=>{W=A.V.W;Hh=A.V.H;dpr=A.V.dpr;
      if(S.started&&!S.over)step(dt);else if(S.over){S.t+=dt;anim(dt*0.5);}else{pS=A.P();for(const r of S.riders)r.crank+=dt*3;}
      draw();},
    action:jump,
    quit:()=>{if(S&&S.started&&!S.over&&S.dist>20){S.over=true;gameOver();return true;}return false;},
    stopped:()=>{S=null;},
    state:()=>S};
  Hry.register(GAME);
})();
