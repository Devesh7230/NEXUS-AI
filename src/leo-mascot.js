(function(){
var C={sleep:['lie','c','s'],wake:['lie','o','s'],stretch:['sit','y','y'],happy:['sit','h','s'],wave:['sit','h','s'],play:['sit','o','s'],
 eat:['sit','h','s'],curious:['sit','o','s'],work:['sit','o','s'],level:['sit','h','s'],night:['lie','c','s'],tired:['lie','v','s']};
var T=document.createElement('template');
T.innerHTML='<style>'+
':host{display:block;position:relative;width:100%;height:var(--leo-size,143px);pointer-events:none;-webkit-tap-highlight-color:transparent}'+
':host([hidden]){display:none}'+
'.ledge{position:absolute;left:10%;right:10%;bottom:15px;height:1px;background:linear-gradient(90deg,transparent,rgba(120,140,255,.5),transparent);box-shadow:0 0 14px 1px rgba(100,120,255,.28)}'+
'svg{position:absolute;left:50%;bottom:0;width:min(100%,190px);height:100%;translate:-50% 0;overflow:visible;cursor:pointer;pointer-events:auto;outline:none}'+
'svg:focus-visible{filter:drop-shadow(0 0 4px #6a86ff)}'+
'svg *{transform-box:view-box}'+
'.ee,.ms,.my{opacity:0;transition:opacity .38s ease}.ms{opacity:1}'+
'[data-e=c] .ec,[data-e=o] .eo,[data-e=h] .eh,[data-e=y] .ey,[data-e=v] .ev,[data-m=y] .my{opacity:1}[data-m=y] .ms{opacity:0}'+
'.eo{transform-box:fill-box;transform-origin:center;transition:transform .6s ease}'+
'.blink .eo{transform:scaleY(.1);transition-duration:.09s}'+
'#bSit,#bLie{transition:opacity .9s ease}.sit #bLie,.lie #bSit{opacity:0}'+
'#pawsPose{transition:opacity .9s ease}[data-s=night] #pawsPose{opacity:0}'+
'.pr{opacity:0;transition:opacity .8s ease}'+
'[data-s=sleep] .zz,[data-s=night] .zz,[data-s=wake] .wl,[data-s=stretch] .ln,[data-s=wave] .ln,[data-s=eat] .hb,[data-s=curious] .qb,[data-s=work] .lp,[data-s=play] .yb,[data-s=eat] .ds,[data-s=night] .bl,[data-s=level] .st,[data-s=tired] .sw,[data-s=happy] .wv,[data-s=play] .wv{opacity:1}'+
'.zz text{animation:zz 4.6s ease-in-out infinite;opacity:0}.zz text:nth-child(2){animation-delay:1.5s}.zz text:nth-child(3){animation-delay:3s}'+
'@keyframes zz{0%{opacity:0;transform:translate(0,6px)}30%{opacity:1}100%{opacity:0;transform:translate(8px,-16px)}}'+
'@keyframes tw{0%,100%{transform:scale(.5);opacity:.35}50%{transform:scale(1.1);opacity:1}}@keyframes spin{to{transform:rotate(360deg)}}@keyframes ty{50%{transform:translateY(-4px)}}'+
'[data-s=curious] .eo{transform:translate(3px,-2px)}[data-s=curious].blink .eo{transform:translate(3px,-2px) scaleY(.1)}'+
'.sw{transform-origin:112px 96px;animation:spin 3.6s linear infinite}'+
'.st path{transform-box:fill-box;transform-origin:center;animation:tw 1.8s ease-in-out infinite}.st path:nth-child(2){animation-delay:.6s}.st path:nth-child(3){animation-delay:1.2s}'+
'.ball{transform-origin:156px 152px;animation:spin 2.6s linear infinite}.ds{transform-origin:128px 100px;animation:ty .8s ease-in-out infinite}'+
'@media (prefers-reduced-motion:reduce){*{animation-duration:.01s!important;animation-iteration-count:1!important}}'+
'</style><div class="ledge"></div>'+
'<svg id="lion" viewBox="-10 0 240 180" class="lie" data-s="sleep" data-e="c" data-m="s" role="button" tabindex="0" aria-label="Leo the lion mascot. Click to play.">'+
'<ellipse cx="110" cy="162" rx="52" ry="4" fill="#000" opacity=".35"/>'+
'<g id="all">'+
'<g id="tailPose"><g id="tail"><path d="M138 152C172 158 188 140 178 116" fill="none" stroke="#5a2d10" stroke-width="13" stroke-linecap="round"/><path d="M138 152C172 158 188 140 178 116" fill="none" stroke="#f9bf4e" stroke-width="8" stroke-linecap="round"/><circle cx="178" cy="113" r="10" fill="#8e4a1c" stroke="#5a2d10" stroke-width="2.5"/></g></g>'+
'<ellipse id="bSit" cx="110" cy="128" rx="34" ry="30" fill="#f9bf4e" stroke="#5a2d10" stroke-width="2.5"/>'+
'<ellipse id="bLie" cx="135" cy="145" rx="58" ry="26" fill="#f9bf4e" stroke="#5a2d10" stroke-width="2.5"/>'+
'<path class="pr bl" d="M80 150Q96 120 140 121Q198 120 212 150Q204 170 140 170Q86 170 80 150Z" fill="#8a5fd1" stroke="#3b2468" stroke-width="2.5"/>'+
'<g class="pr bl" fill="#ffd86b"><circle cx="120" cy="140" r="3"/><circle cx="160" cy="150" r="3"/><circle cx="190" cy="140" r="3"/><circle cx="140" cy="160" r="2.5"/></g>'+
'<g id="headPose"><g id="head"><g id="mane"></g>'+
'<circle cx="84" cy="48" r="10" fill="#f9bf4e" stroke="#5a2d10" stroke-width="2.5"/><circle cx="136" cy="48" r="10" fill="#f9bf4e" stroke="#5a2d10" stroke-width="2.5"/><circle cx="84" cy="49" r="5" fill="#e8935a"/><circle cx="136" cy="49" r="5" fill="#e8935a"/>'+
'<circle cx="110" cy="74" r="30" fill="#f9bf4e" stroke="#5a2d10" stroke-width="2.5"/><ellipse cx="110" cy="87" rx="15" ry="10" fill="#fde7b0"/>'+
'<circle cx="91" cy="84" r="5" fill="#f48a7a" opacity=".55"/><circle cx="129" cy="84" r="5" fill="#f48a7a" opacity=".55"/>'+
'<path d="M106 80h8l-4 5z" fill="#5a2d10" stroke="#5a2d10" stroke-width="2" stroke-linejoin="round"/>'+
'<g fill="none" stroke="#1c1420" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round">'+
'<g class="ee ec"><path d="M90 72q6 6 12 0"/><path d="M118 72q6 6 12 0"/></g><g class="ee eh"><path d="M91 75q5-8 10 0"/><path d="M119 75q5-8 10 0"/></g>'+
'<g class="ee ey"><path d="M92 69l9 4-9 4"/><path d="M128 69l-9 4 9 4"/></g><g class="ee ev"><path d="M90 74h12"/><path d="M118 74h12"/></g>'+
'<path class="ms" d="M104 91q3 4 6 0q3 4 6 0" stroke-width="2.2"/></g>'+
'<g class="ee eo"><circle cx="96" cy="72" r="4.4" fill="#1c1420"/><circle cx="124" cy="72" r="4.4" fill="#1c1420"/><circle cx="97.4" cy="70.4" r="1.5" fill="#fff"/><circle cx="125.4" cy="70.4" r="1.5" fill="#fff"/></g>'+
'<g class="my ee"><ellipse cx="110" cy="95" rx="7" ry="8" fill="#c9364a" stroke="#1c1420" stroke-width="2.2"/><ellipse cx="110" cy="99" rx="4" ry="3" fill="#ff8f8f"/></g>'+
'</g></g>'+
'<g class="pr lp"><path d="M78 160h64l6 8H72z" fill="#3f4250" stroke="#1c1420" stroke-width="2"/><rect x="84" y="126" width="52" height="34" rx="5" fill="#5b5f6e" stroke="#1c1420" stroke-width="2.5"/><circle cx="110" cy="143" r="6" fill="#f9bf4e"/></g>'+
'<g id="pawsPose"><g id="pawL"><ellipse cx="92" cy="152" rx="12" ry="8" fill="#fbd27a" stroke="#5a2d10" stroke-width="2.5"/><path d="M89 150v4M95 150v4" stroke="#5a2d10" stroke-width="1.6" stroke-linecap="round"/></g>'+
'<g id="pawR"><ellipse cx="128" cy="152" rx="12" ry="8" fill="#fbd27a" stroke="#5a2d10" stroke-width="2.5"/><path d="M125 150v4M131 150v4" stroke="#5a2d10" stroke-width="1.6" stroke-linecap="round"/></g></g>'+
'<g class="pr yb"><path d="M166 160q16 8 30-2" fill="none" stroke="#a45bd6" stroke-width="3" stroke-linecap="round"/><g class="ball"><circle cx="156" cy="152" r="13" fill="#a45bd6" stroke="#3b1c63" stroke-width="2.5"/><path d="M146 148q10 6 20-2M148 158q10-6 18 0" fill="none" stroke="#d3a6f2" stroke-width="2"/></g></g>'+
'<g class="pr ds"><ellipse cx="130" cy="102" rx="9" ry="12" transform="rotate(-30 130 102)" fill="#b4521f" stroke="#1c1420" stroke-width="2.2"/><path d="M124 112l-6 8" stroke="#fdf3dc" stroke-width="5" stroke-linecap="round"/></g>'+
'<g class="zzpos"><g class="pr zz" fill="#c8a8ff" font-weight="800" font-family="system-ui,sans-serif"><text x="148" y="40" font-size="14">z</text><text x="160" y="28" font-size="18">z</text><text x="174" y="14" font-size="22">Z</text></g></g>'+
'<g class="pr wl" stroke="#ffd23f" stroke-width="3" stroke-linecap="round"><path d="M40 112l-8-5M36 126h-11M46 100l-4-9"/></g>'+
'<g class="pr ln" stroke="#ffd23f" stroke-width="3" stroke-linecap="round"><path d="M152 44l7-6M158 58l10-3M146 34l3-8"/></g>'+
'<g class="pr hb"><circle cx="168" cy="34" r="14" fill="#fff" stroke="#1c1420" stroke-width="2"/><path d="M168 42C158 35 160 27 165 27c2 0 3 2 3 3 0-1 1-3 3-3 5 0 7 8-3 15z" fill="#e5384f"/></g>'+
'<g class="pr qb"><circle cx="168" cy="34" r="14" fill="#fff" stroke="#1c1420" stroke-width="2"/><text x="168" y="40" text-anchor="middle" font-size="18" font-weight="800" fill="#1c1420" font-family="system-ui,sans-serif">?</text></g>'+
'<g class="pr st" fill="#ffd23f"><path d="M160 36l3 7 7 3-7 3-3 7-3-7-7-3 7-3z"/><path d="M52 48l2 5 5 2-5 2-2 5-2-5-5-2 5-2z"/><path d="M174 82l2 5 5 2-5 2-2 5-2-5-5-2 5-2z"/></g>'+
'<g class="pr sw"><path d="M112 96c4-6 12-2 10 4-2 8-14 6-14-4 0-10 16-14 22-4" fill="none" stroke="#c8a8ff" stroke-width="3" stroke-linecap="round"/></g>'+
'<g class="pr wv" fill="none" stroke="#c8a8ff" stroke-width="2.5" stroke-linecap="round"><path d="M188 96q7 6 0 14M196 92q10 10 0 22"/></g>'+
'</g></svg>';

var SEL='textarea,input[type="text"],input:not([type]),[contenteditable="true"]';
var R=['happy','wave','play','eat','level'];
/* Motion channels: [base, amplitude, frequency Hz]. Everything eases/springs, so states blend instead of snapping. */
var DEF={sy:1,y:0,hr:0,hy:0,tr:0,rr:0,ry:0,ly:0};
var SPEC={
 sleep:{sy:[1,.03,.2],hy:[0,1.5,.2]},
 wake:{sy:[1,.012,.3],hy:[-1,.8,.3]},
 stretch:{sy:[1.07,.012,.35],hr:[-10,1.5,.3],hy:[-2,1,.3]},
 happy:{tr:[2,11,.8],hr:[0,3,.55],hy:[0,2.5,.8]},
 wave:{rr:[-124,11,.8],hr:[-4,1.5,.5],tr:[0,4,.45]},
 play:{y:[0,9,.65,'abs'],tr:[0,11,1],hy:[0,1,.65]},
 eat:{hy:[0,2.2,1.2],hr:[0,1,1.2]},
 curious:{hr:[7,2.2,.32],hy:[0,1,.32]},
 work:{ly:[0,3,2],ry:[0,3,2,'inv'],hy:[2,1,.45]},
 level:{y:[0,11,.7,'abs'],sy:[1,.01,.7]},
 night:{sy:[1,.035,.15],hy:[0,1.2,.15]},
 tired:{hy:[4,2,.18],hr:[3,1.5,.18],sy:[1,.02,.16]}
};
function mk(b){return {b:{x:b,v:0,t:b},a:0,aT:0,f:.3,fT:.3,ph:0,sh:'',v:b}}
function spring(s,dt,k,d){s.v+=((s.t-s.x)*k-s.v*d)*dt;s.x+=s.v*dt}

class LeoMascot extends HTMLElement{
  static observedAttributes = ['hidden'];

  attributeChangedCallback() {
    if (this._r) this.syncAnimation();
  }

  connectedCallback(){
    if(this._r)return;this._r=1;
    const me = this;
    const r = this.shadowRoot ?? this.attachShadow({mode: 'open'});
    r.replaceChildren(T.content.cloneNode(true));
    var L=this.L=r.getElementById('lion'),m=r.getElementById('mane'),NS='http://www.w3.org/2000/svg';
    for(var i=0;i<12;i++){var a=i/12*6.283,c=document.createElementNS(NS,'circle');
      c.setAttribute('cx',(110+Math.cos(a)*30).toFixed(1));c.setAttribute('cy',(74+Math.sin(a)*30).toFixed(1));c.setAttribute('r',13);
      c.setAttribute('fill',i%2?'#9a4f1d':'#a85a24');c.setAttribute('stroke','#5a2d10');c.setAttribute('stroke-width',2.5);m.appendChild(c);}
    var b=document.createElementNS(NS,'circle');b.setAttribute('cx',110);b.setAttribute('cy',74);b.setAttribute('r',34);b.setAttribute('fill','#a85a24');m.appendChild(b);
    var g=function(id){return r.getElementById(id)};
    this.P={all:g('all'),head:g('head'),tail:g('tail'),pawL:g('pawL'),pawR:g('pawR'),hp:g('headPose'),tp:g('tailPose'),pp:g('pawsPose'),zz:r.querySelector('.zzpos')};
    this.ch={};for(var k in DEF)this.ch[k]=mk(DEF[k]);
    this.pose={x:1,v:0,t:1};this.lift={x:0,v:0,t:0};
    this.rm=window.matchMedia&&matchMedia('(prefers-reduced-motion: reduce)').matches;
    this.cur='sleep';this.k=0;this.working = false;
    L.addEventListener('pointerenter',function(){if(/^(sleep|night|tired)$/.test(me.cur))me.set('wake')});
    L.addEventListener('pointerleave',function(){if(me.cur==='wake')me.t=setTimeout(function(){me.set('sleep')},900)});
    L.addEventListener('click', () => {
      me.set(R[me.k++ % R.length], me.working ? 'work' : 'sleep', 3800);
    });
    L.addEventListener('keydown',function(e){if(e.key==='Enter'||e.key===' '){e.preventDefault();L.dispatchEvent(new Event('click'))}});
    this._h=[
      ['focusin',function(e){if(!me.working && me.hit(e.target))me.set('curious')}],
      ['focusout',function(e){if(me.cur==='curious'&&me.hit(e.target))me.set('sleep')}],
      ['pointermove',function(e){me.ping(e)}],['keydown',function(e){me.ping(e)}],['click',function(e){me.ping(e)}]
    ];
    this._h.forEach(function(h){document.addEventListener(h[0],h[1],true)});
    this._b = setInterval(() => {
      if (this.hidden || /^(sleep|night|tired)$/.test(this.cur)) return;
      L.classList.add('blink');
      this.blinkTimer = setTimeout(() => L.classList.remove('blink'), 140);
    }, 3600 + Math.random() * 1500);
    this.idleTimer = setInterval(() => {
      if (this.hidden || document.hidden || this.cur !== 'sleep' || L.matches(':hover, :focus')) return;
      const idleStates = ['stretch', 'happy', 'play'];
      this.set(idleStates[Math.floor(Math.random() * idleStates.length)], 'sleep', 3000);
    }, 15000);
    this.syncAnimation();
    this.ping();
  }

  syncAnimation() {
    if (this.hidden) {
      cancelAnimationFrame(this._raf);
      this._raf = null;
      return;
    }
    if (this._raf != null) return;
    this.lt = performance.now();
    const animate = time => {
      this.frame(time);
      this._raf = requestAnimationFrame(animate);
    };
    this._raf = requestAnimationFrame(animate);
  }

  disconnectedCallback() {
    for (const [event, handler] of this._h) document.removeEventListener(event, handler, true);
    clearInterval(this._b);
    clearInterval(this.idleTimer);
    for (const timer of [this.t, this.te, this.i1, this.i2, this.blinkTimer]) clearTimeout(timer);
    cancelAnimationFrame(this._raf);
    this._raf = null;
    this._r = 0;
  }
  hit(t){var s=this.getAttribute('input')||SEL;return t&&t.matches&&t.matches(s)}

  /* eyes never snap shut/open: they pass through a sleepy half-lid first */
  eyes(t){
    var L=this.L,c=L.dataset.e;clearTimeout(this.te);
    var closing=c!=='c'&&c!=='v'&&t==='c', opening=c==='c'&&t!=='c'&&t!=='v';
    if(closing||opening){L.dataset.e='v';this.te=setTimeout(function(){L.dataset.e=t},closing?600:480)}
    else L.dataset.e=t;
  }
  set(s,back,ms){
    var c=C[s],L=this.L,sp=SPEC[s];if(!c)return;this.cur=s;
    L.setAttribute('class',c[0]);L.dataset.s=s;L.dataset.m=c[2];this.eyes(c[1]);
    this.pose.t=c[0]==='lie'?1:0;this.lift.t=s==='work'?-14:0;
    for(var k in this.ch){var ch=this.ch[k],v=sp&&sp[k];
      if(v){ch.b.t=v[0];ch.aT=this.rm?0:v[1];ch.fT=v[2];ch.sh=v[3]||''}
      else{ch.b.t=DEF[k];ch.aT=0}}
    if(s==='wake')this.ch.hy.b.v-=14;               /* little head perk */
    if(s==='level')this.ch.y.b.v-=8;
    clearTimeout(this.t);if(back){var me=this;this.t=setTimeout(function(){me.set(back)},ms)}
    this.dispatchEvent(new CustomEvent('leo-change',{detail:s}));
  }
  frame(now){
    var dt=Math.min((now-this.lt)/1000,.05);this.lt=now;if(document.hidden||!dt)return;
    var ch=this.ch,o={},k,c,s;
    for(k in ch){c=ch[k];spring(c.b,dt,16,6.5);
      c.a+=(c.aT-c.a)*Math.min(1,dt*1.6);c.f+=(c.fT-c.f)*Math.min(1,dt*1.6);c.ph+=c.f*dt*6.283;
      s=Math.sin(c.ph+(c.sh==='inv'?3.1416:0));
      o[k]=c.b.x+(c.sh==='abs'?-c.a*Math.abs(s):c.a*s);}
    spring(this.pose,dt,11,5);spring(this.lift,dt,14,6);
    var p=this.pose.x,P=this.P,sy=o.sy+(-o.y)*.0022,sx=1-(sy-1)*.4;
    P.all.setAttribute('transform','translate(0 '+o.y.toFixed(2)+') translate(110 162) scale('+sx.toFixed(4)+' '+sy.toFixed(4)+') translate(-110 -162)');
    P.head.setAttribute('transform','translate(0 '+o.hy.toFixed(2)+') rotate('+o.hr.toFixed(2)+' 110 105)');
    P.tail.setAttribute('transform','rotate('+o.tr.toFixed(2)+' 138 150)');
    P.pawL.setAttribute('transform','translate(0 '+o.ly.toFixed(2)+')');
    P.pawR.setAttribute('transform','translate(0 '+o.ry.toFixed(2)+') rotate('+o.rr.toFixed(2)+' 128 132)');
    P.hp.setAttribute('transform','translate('+(-36*p).toFixed(2)+' '+(60*p).toFixed(2)+') rotate('+(-6*p).toFixed(2)+' 110 105)');
    P.tp.setAttribute('transform','translate('+(38*p).toFixed(2)+' '+(-2*p).toFixed(2)+')');
    P.pp.setAttribute('transform','translate('+(-30*p).toFixed(2)+' '+(8*p+this.lift.x).toFixed(2)+')');
    P.zz.setAttribute('transform','translate('+(-48*p).toFixed(2)+' '+(62*p).toFixed(2)+')');
  }
  thinking(){this.working = true;this.set('work')}
  done(){this.working = false;this.set('level','sleep',3800)}
  rest(){this.working = false;this.set('sleep');this.ping()}
  stretch(){if (this.cur === 'sleep') this.set('stretch','sleep',3400)}
  ping(e){
    if(e&&e.target&&e.target.closest&&e.target.closest('[data-leo-ignore]'))return;
    var me=this,n=(+this.getAttribute('night-after')||30)*1000,t=(+this.getAttribute('tired-after')||90)*1000;
    clearTimeout(this.i1);clearTimeout(this.i2);
    if(this.cur==='night'||this.cur==='tired')this.set('sleep');
    this.i1=setTimeout(function(){if(me.cur==='sleep')me.set('night')},n);
    this.i2=setTimeout(function(){if(me.cur==='night')me.set('tired')},t);
  }
}
if(!customElements.get('leo-mascot'))customElements.define('leo-mascot',LeoMascot);
})();
