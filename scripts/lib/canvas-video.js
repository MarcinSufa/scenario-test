// Plays an embedded WebM recording on a canvas where <video> cannot load it (GitHub's artifact viewer
// blocks all media). The <video> element stays and answers currentTime, play, pause and timeupdate, so
// the page drives the canvas exactly as it drives a video.
(function(){
  var media=null;
  function bytes(ref){
    if(!media)media=JSON.parse(document.getElementById('scenario-test-media').textContent);
    var f=media[ref];if(!f)return null;
    var b=atob(f.data),a=new Uint8Array(b.length);for(var i=0;i<b.length;i++)a[i]=b.charCodeAt(i);
    return a;
  }
  var MASTER={0x18538067:1,0x1549A966:1,0x1654AE6B:1,0xAE:1,0xE0:1,0x1F43B675:1,0xA0:1};
  function demux(b){
    var p=0,out={chunks:[],width:0,height:0,codec:'',track:-1},scale=1e6,cluster=0,entryTrack=-1;
    function vint(keepMarker){
      var first=b[p],len=1,mask=0x80;while(len<=8&&!(first&mask)){len++;mask>>=1}
      if(len>8||p+len>b.length)throw new Error('bad element');
      var v=keepMarker?first:first&(mask-1),ones=(first&(mask-1))===mask-1;
      for(var i=1;i<len;i++){v=v*256+b[p+i];if(b[p+i]!==255)ones=false}
      p+=len;return {v:v,unknown:!keepMarker&&ones};
    }
    function uint(at,n){var v=0;for(var i=0;i<n;i++)v=v*256+b[at+i];return v}
    while(p<b.length){
      var id=vint(true).v,size=vint(false),at=p;
      if(MASTER[id]||size.unknown)continue;
      var end=at+size.v;if(end>b.length)break;
      if(id===0x2AD7B1)scale=uint(at,size.v);
      else if(id===0xD7)entryTrack=uint(at,size.v);
      else if(id===0x86){var codec=String.fromCharCode.apply(null,b.subarray(at,end));if(codec.indexOf('V_')===0&&out.track<0){out.codec=codec;out.track=entryTrack}}
      else if(id===0xB0&&!out.width)out.width=uint(at,size.v);
      else if(id===0xBA&&!out.height)out.height=uint(at,size.v);
      else if(id===0xE7)cluster=uint(at,size.v);
      else if(id===0xA3||id===0xA1){
        var track=vint(false).v,rel=(b[p]<<8|b[p+1]),flags=b[p+2];if(rel&0x8000)rel-=0x10000;
        if(track===out.track&&!(flags&0x06))out.chunks.push({t:(cluster+rel)*scale/1e6,key:id===0xA1||!!(flags&0x80),data:b.subarray(p+3,end)});
      }
      else if(id===0xFB&&out.chunks.length)out.chunks[out.chunks.length-1].key=false;
      p=end;
    }
    return out;
  }
  var CODECS={V_VP8:'vp8',V_VP9:'vp09.00.10.08'};
  function cannotPlay(v){
    var vid=v.closest('.vid'),ph=v.parentNode&&v.parentNode.querySelector('.vid__ph');
    if(ph)ph.textContent='This viewer cannot play the video. Open the report in a browser to watch it.';
    if(vid)vid.classList.remove('has-src');
  }
  function attach(v){
    if(v.scenarioTestPlayer)return;v.scenarioTestPlayer=true;
    try{
      var data=bytes(v.getAttribute('data-embedded-data-src')),m=data&&demux(data),codec=m&&CODECS[m.codec];
      if(!codec||!m.chunks.length||!m.width||typeof VideoDecoder!=='function')return cannotPlay(v);
      var config={codec:codec,codedWidth:m.width,codedHeight:m.height};
      VideoDecoder.isConfigSupported(config).then(function(r){if(r.supported)build(v,m,config);else cannotPlay(v)},function(){cannotPlay(v)});
    }catch(e){cannotPlay(v)}
  }
  function build(v,m,config){
    var chunks=m.chunks,end=chunks[chunks.length-1].t,cur=0,playing=false,next=0,shownFrom=0,base=0,t0=0,lastTick=0,dec=null;
    var cv=document.createElement('canvas'),cx=cv.getContext('2d'),btn=document.createElement('button');
    cv.width=m.width;cv.height=m.height;cv.className='vid__canvas';
    cv.style.cssText='display:block;width:100%;height:100%;object-fit:contain;cursor:pointer';
    btn.type='button';btn.className='vid__play';
    btn.style.cssText='position:absolute;left:8px;bottom:8px;padding:3px 10px;border:0;border-radius:4px;background:rgba(0,0,0,.65);color:#fff;font:12px system-ui;cursor:pointer';
    v.hidden=true;v.parentNode.insertBefore(cv,v);v.parentNode.appendChild(btn);
    var vid=v.closest('.vid');if(vid)vid.classList.add('has-src');
    function label(){btn.textContent=playing?'Pause':'Play';btn.setAttribute('aria-label',(playing?'Pause':'Play')+' video')}
    function tick(){v.dispatchEvent(new Event('timeupdate'))}
    function feed(i){var c=chunks[i];dec.decode(new EncodedVideoChunk({type:c.key?'key':'delta',timestamp:Math.round(c.t*1000),data:c.data}))}
    // A decoder wants a key frame after every flush, and these recordings often have one only at the start,
    // so every seek starts a new decoder at the key frame before the target and shows nothing earlier.
    // ponytail: a seek near the end of a long one-key-frame recording decodes all of it (about 1 s for 90 s at 10 fps).
    function restart(ms){
      if(dec&&dec.state!=='closed')dec.close();
      dec=new VideoDecoder({output:function(f){if(f.timestamp/1000>=shownFrom)cx.drawImage(f,0,0,cv.width,cv.height);f.close()},error:function(){playing=false;label()}});
      dec.configure(config);
      var key=0,i=0;for(;i<chunks.length&&chunks[i].t<=ms;i++)if(chunks[i].key)key=i;
      if(i===0)i=1;
      shownFrom=chunks[i-1].t;
      for(var j=key;j<i;j++)feed(j);
      next=i;
    }
    function stop(){if(!playing)return;playing=false;label();if(dec.state==='configured')dec.flush().catch(function(){});tick()}
    function seekTo(ms){playing=false;label();cur=ms;restart(ms);dec.flush().catch(function(){});tick()}
    function frame(now){
      if(!playing)return;
      cur=Math.min(end,base+(now-t0));
      while(next<chunks.length&&chunks[next].t<=cur)feed(next++);
      if(cur>=end){stop();return}
      if(now-lastTick>=250){lastTick=now;tick()}
      requestAnimationFrame(frame);
    }
    function start(){
      if(playing)return;
      if(cur>=end)cur=0;
      restart(cur);playing=true;label();base=cur;t0=lastTick=performance.now();requestAnimationFrame(frame);
    }
    Object.defineProperties(v,{
      currentTime:{configurable:true,get:function(){return cur/1000},set:function(s){seekTo(Math.max(0,Math.min(end,(+s||0)*1000)))}},
      duration:{configurable:true,get:function(){return end/1000}},
      paused:{configurable:true,get:function(){return !playing}},
      readyState:{configurable:true,get:function(){return 4}},
      play:{configurable:true,value:function(){start();return Promise.resolve()}},
      pause:{configurable:true,value:stop},
      load:{configurable:true,value:stop}
    });
    btn.addEventListener('click',function(){playing?stop():start()});
    cv.addEventListener('click',function(){playing?stop():start()});
    label();seekTo(0);
  }
  document.addEventListener('error',function(e){
    var v=e.target;
    if(v&&v.tagName==='VIDEO'&&v.hasAttribute('data-embedded-data-src')&&v.error&&v.error.code===4)attach(v);
  },true);
})();
