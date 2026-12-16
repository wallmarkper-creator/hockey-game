// Shared puck tracker for the tracking page and the game.
// Finds the puck on a white board in the camera image and reports its position on the board:
// u = 0..1 left to right, v = 0..1 far side to near side.
(function(){
const W=192,H=144,N=W*H;
const store={
  get(k){try{return JSON.parse(localStorage.getItem('hockey.'+k))}catch(e){return null}},
  set(k,v){try{v==null?localStorage.removeItem('hockey.'+k):localStorage.setItem('hockey.'+k,JSON.stringify(v))}catch(e){}}
};

function solveH(src,dst){
  const A=[],b=[];
  for(let i=0;i<4;i++){const[x,y]=src[i],[u,w]=dst[i];A.push([x,y,1,0,0,0,-u*x,-u*y]);b.push(u);A.push([0,0,0,x,y,1,-w*x,-w*y]);b.push(w)}
  for(let c=0;c<8;c++){let p=c;for(let r=c+1;r<8;r++)if(Math.abs(A[r][c])>Math.abs(A[p][c]))p=r;
    [A[c],A[p]]=[A[p],A[c]];[b[c],b[p]]=[b[p],b[c]];
    for(let r=0;r<8;r++){if(r===c)continue;const f=A[r][c]/A[c][c];for(let k=c;k<8;k++)A[r][k]-=f*A[c][k];b[r]-=f*b[c]}}
  return b.map((x,i)=>x/A[i][i]);
}

function create(){
  const work=document.createElement('canvas');work.width=W;work.height=H;
  const wctx=work.getContext('2d',{willReadFrequently:true});
  const mask=new Uint8Array(N),labels=new Int32Array(N),stack=new Int32Array(N);
  const inside=new Uint8Array(N),edge=new Uint8Array(N),bg=new Float32Array(N);let bgReady=false;
  const bu=new Float32Array(N),bv=new Float32Array(N),ba=new Float32Array(N); // board position and board area of each pixel
  const T={W,H,work,mask,inside,corners:null,color:store.get('color'),puck:store.get('puck'),sens:store.get('sens')||80,
    last:null,lastSeen:0,vel:{u:0,v:0},pred:null,pending:null,smooth:null,data:null,blobs:[]};

  T.setCorners=function(c,save=true){
    T.corners=c&&c.length===4?c:null;
    let H8=null;
    if(T.corners)H8=solveH(T.corners.map(p=>[p[0]*W,p[1]*H]),[[0,0],[1,0],[1,1],[0,1]]);
    for(let p=0;p<N;p++){
      const x=p%W+.5,y=((p/W)|0)+.5;
      if(!H8){bu[p]=x/W;bv[p]=y/H;ba[p]=1/N;inside[p]=1;continue}
      const h=H8,w=h[6]*x+h[7]*y+1,u=(h[0]*x+h[1]*y+h[2])/w,v=(h[3]*x+h[4]*y+h[5])/w;
      const ux=(h[0]-u*h[6])/w,uy=(h[1]-u*h[7])/w,vx=(h[3]-v*h[6])/w,vy=(h[4]-v*h[7])/w;
      bu[p]=u;bv[p]=v;ba[p]=Math.abs(ux*vy-uy*vx);
      inside[p]=u>=0&&u<=1&&v>=0&&v<=1?1:0;
    }
    for(let p=0;p<N;p++){const x=p%W,y=(p/W)|0;
      edge[p]=inside[p]&&(x===0||y===0||x===W-1||y===H-1||!inside[p-1]||!inside[p+1]||!inside[p-W]||!inside[p+W])?1:0}
    bgReady=false;
    if(save){store.set('corners',T.corners);store.set('cornersLand',T.corners?T.landscape():null)}
  };
  T.landscape=()=>innerWidth>innerHeight;
  // the camera image turns with the screen, so a play area marked in the other orientation no longer fits
  T.areaFits=()=>!T.corners||store.get('cornersLand')==null||store.get('cornersLand')===T.landscape();
  T.setColor=function(rgb){T.color=rgb;store.set('color',rgb);T.puck=null;store.set('puck',null)};
  T.setSens=function(s){T.sens=s;store.set('sens',s)};
  T.colorAt=function(nx,ny){
    const d=T.data;if(!d)return null;const px=Math.floor(nx*W),py=Math.floor(ny*H);let r=0,g=0,b=0,n=0;
    for(let y=py-2;y<=py+2;y++)for(let x=px-2;x<=px+2;x++){if(x<0||y<0||x>=W||y>=H)continue;const i=(y*W+x)*4;r+=d[i];g+=d[i+1];b+=d[i+2];n++}
    return n?[r/n,g/n,b/n]:null;
  };

  // Starting guess of the empty board: the brightest value near each pixel, which wipes out
  // the puck and other small dark things lying on the board when the camera starts.
  const tmp=new Float32Array(N);
  function initBg(d){
    const R=8;
    for(let p=0,i=0;p<N;p++,i+=4)bg[p]=(d[i]+d[i+1]+d[i+2])/3;
    for(let y=0;y<H;y++)for(let x=0;x<W;x++){let m=0;for(let k=Math.max(0,x-R);k<=Math.min(W-1,x+R);k++){const q=y*W+k;if(inside[q]&&bg[q]>m)m=bg[q]}tmp[y*W+x]=m||bg[y*W+x]}
    for(let y=0;y<H;y++)for(let x=0;x<W;x++){let m=0;for(let k=Math.max(0,y-R);k<=Math.min(H-1,y+R);k++){const v=tmp[k*W+x];if(v>m)m=v}bg[y*W+x]=Math.max(20,m)}
  }
  // Find dark (or puck-coloured) blobs inside the play area and describe their shape on the board.
  function findBlobs(){
    const d=T.data;
    if(T.color){
      const c=T.color,lim=T.sens*T.sens*1.2;
      for(let i=0,p=0;p<N;i+=4,p++){if(!inside[p]){mask[p]=0;continue}const r=d[i]-c[0],g=d[i+1]-c[1],b=d[i+2]-c[2];mask[p]=r*r+g*g+b*b<lim?1:0}
    }else{
      // compare each pixel with how bright the empty board is at that spot, so shadows and
      // uneven light don't count as dark, only things much darker than the board itself
      const ratio=T.sens/145;
      if(!bgReady){initBg(d);bgReady=true}
      for(let i=0,p=0;p<N;i+=4,p++){
        if(!inside[p]){mask[p]=0;continue}
        const l=(d[i]+d[i+1]+d[i+2])/3,dark=l<bg[p]*ratio;mask[p]=dark?1:0;
        if(!dark)bg[p]+=(l-bg[p])*(l>bg[p]?.3:.02);
        if(bg[p]<20)bg[p]=20;
      }
    }
    labels.fill(0);const blobs=[];let lab=0;
    for(let p=0;p<N;p++){
      if(!mask[p]||labels[p])continue;
      lab++;let sp=0,n=0,area=0,su=0,sv=0,suu=0,svv=0,suv=0,sx=0,sy=0,touch=0;stack[sp++]=p;labels[p]=lab;
      while(sp){const q=stack[--sp],x=q%W,y=(q/W)|0,a=ba[q],u=bu[q],v=bv[q];
        n++;area+=a;su+=u*a;sv+=v*a;suu+=u*u*a;svv+=v*v*a;suv+=u*v*a;sx+=x;sy+=y;if(edge[q])touch++;
        if(x>0&&mask[q-1]&&!labels[q-1]){labels[q-1]=lab;stack[sp++]=q-1}
        if(x<W-1&&mask[q+1]&&!labels[q+1]){labels[q+1]=lab;stack[sp++]=q+1}
        if(y>0&&mask[q-W]&&!labels[q-W]){labels[q-W]=lab;stack[sp++]=q-W}
        if(y<H-1&&mask[q+W]&&!labels[q+W]){labels[q+W]=lab;stack[sp++]=q+W}}
      if(n<5)continue;
      const mu=su/area,mv=sv/area,cuu=suu/area-mu*mu,cvv=svv/area-mv*mv,cuv=suv/area-mu*mv;
      const tr=cuu+cvv,det=cuu*cvv-cuv*cuv,disc=Math.sqrt(Math.max(0,tr*tr/4-det));
      const l1=tr/2+disc,l2=Math.max(1e-9,tr/2-disc),elong=Math.sqrt(l1/l2);
      // a filled disc has variance r²/4 per axis, so compare its area with the area its spread implies
      const solid=area/(Math.PI*2*Math.sqrt(Math.max(1e-12,l1*l2))*2);
      blobs.push({u:mu,v:mv,x:sx/n+.5,y:sy/n+.5,n,area,elong,solid,touch:touch/n,lab});
    }
    return blobs;
  }

  function rate(b,near){
    const p=T.puck;
    // the stick, feet and shadows are long, large or come in over the edge of the board.
    // Close to where the puck should be, allow the stretched shape a fast puck gets from motion blur.
    if(p){
      const ratio=b.area/p.area;
      if(ratio<.3||ratio>(near?2.6:1.9))return null;
      if(b.elong>Math.max(1.6,p.elong*1.45)*(near?1.8:1))return null;
      if(b.touch>0&&ratio>1.3)return null;
      let s=3-Math.abs(Math.log(ratio))*2-(b.elong-p.elong)*1.5;
      return s;
    }
    if(b.touch>.02)return null;
    if(b.area>.04||b.n>N*.08)return null;
    if(b.elong>2.4)return null;
    return 2-(b.elong-1)-Math.abs(b.solid-1)+Math.min(b.n,150)/150;
  }

  T.process=function(video){
    if(video.readyState<2)return T.result(null);
    wctx.drawImage(video,0,0,W,H);
    T.data=wctx.getImageData(0,0,W,H).data;
    const blobs=findBlobs();T.blobs=blobs;
    const now=performance.now();let best=null,bs=-1e9;
    // where the puck should be now, from its last position and speed
    const live=T.last&&now-T.lastSeen<500,dt=live?Math.min(150,now-T.lastSeen):0;
    T.pred=live?{u:T.last.u+T.vel.u*dt,v:T.last.v+T.vel.v*dt}:null;
    for(const b of blobs){
      const dist=T.pred?Math.hypot(b.u-T.pred.u,b.v-T.pred.v):1;
      let s=rate(b,dist<.12);if(s==null){b.rejected=true;continue}
      if(T.pred)s-=dist*6;
      if(s>bs){bs=s;best=b}
    }
    if(best){
      // a sudden jump far away must repeat for a few frames before we believe it
      const locked=T.last&&now-T.lastSeen<500;
      if(locked&&Math.hypot(best.u-T.last.u,best.v-T.last.v)>.25){
        if(T.pending&&Math.hypot(best.u-T.pending.u,best.v-T.pending.v)<.08)T.pending.k++;else T.pending={u:best.u,v:best.v,k:1};
        if(T.pending.k<4)best=null;
      }
    }
    if(best){
      const recent=T.smooth&&now-T.lastSeen<600;
      T.smooth=recent?{u:T.smooth.u*.35+best.u*.65,v:T.smooth.v*.35+best.v*.65}:{u:best.u,v:best.v};
      if(T.last&&now-T.lastSeen<200){const k=Math.max(1,now-T.lastSeen);T.vel={u:T.vel.u*.5+(best.u-T.last.u)/k*.5,v:T.vel.v*.5+(best.v-T.last.v)/k*.5}}else T.vel={u:0,v:0};
      T.pending=null;T.last=best;T.lastSeen=now;
    }
    return T.result(best);
  };
  T.result=function(best){
    const now=performance.now(),held=T.last&&now-T.lastSeen<350;
    const s=T.smooth;
    return{ok:!!best||!!held,fresh:!!best,u:s?Math.min(1,Math.max(0,s.u)):.5,v:s?Math.min(1,Math.max(0,s.v)):.5,blob:best||(held?T.last:null)};
  };
  // Remember the size and shape of the puck: call it with only the puck on the board.
  T.learn=function(){
    const c=T.blobs.filter(b=>b.touch===0&&b.n>=8&&b.elong<2.2).sort((a,b)=>(a.elong+Math.abs(a.solid-1))-(b.elong+Math.abs(b.solid-1)));
    if(!c.length)return false;
    const b=c[0];T.puck={area:b.area,elong:b.elong};store.set('puck',T.puck);T.last=b;T.lastSeen=performance.now();T.smooth={u:b.u,v:b.v};return true;
  };
  T.forget=function(){T.puck=null;store.set('puck',null)};
  T.resetBoard=function(){bgReady=false};

  T.setCorners(store.get('corners'),false);
  return T;
}
window.PuckTracker={create,store};
})();
