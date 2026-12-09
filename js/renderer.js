// All spatial cuts are built by lod-worker. Playback only advances a GPU uniform.
const {mat4} = globalThis.glMatrix;
const fov = Math.PI/4;
const vertexHeader = `#version 300 es
precision highp float;
precision highp int;
layout(location=0) in vec3 corner;
layout(location=1) in vec2 faceUV;
layout(location=2) in float light;
uniform mat4 vp;
uniform vec3 eye;
out vec2 uv;
out float shade;
out vec3 tint;
out float border;
`;
const terrainVertex = vertexHeader + `
layout(location=3) in vec3 origin;
layout(location=4) in float level;
layout(location=5) in vec3 color;
void main() {
  vec3 world=origin+corner*exp2(level);
  gl_Position=vp*vec4(world,1);
  tint=color;
  uv=faceUV; shade=light;
  border=(1.-step(.5,level))*(1.-smoothstep(24.,105.,distance(eye,world)));
}`;
const traceVertex = vertexHeader + `
precision highp isampler2D;
layout(location=3) in uint node;
layout(location=4) in uvec4 stampA;
layout(location=5) in uvec4 stampB;
uniform isampler2D worldPositions;
uniform float focal;
uniform float limit;
uniform float maxLevel;
uniform uint u_currentTime;
uniform bool compare;
uniform bool caveView;
void main() {
  gl_Position=vec4(2,2,2,1);
  bool a=stampA.w!=0u && u_currentTime>=stampA.x;
  bool b=compare && stampB.w!=0u && u_currentTime>=stampB.x;
  if(!a && !b) return;
  uint id=node & 268435455u;
  float level=float(node >> 28u);
  vec3 origin=vec3(texelFetch(worldPositions,ivec2(int(id % 1024u),int(id / 1024u)),0).xyz);
  float size=exp2(level);
  vec3 center=origin+size*.5;
  vec3 parent=floor(origin/(size*2.))*(size*2.)+size;
  if(level>0. && size*focal>limit*max(1.,distance(center,eye))) return;
  if(level<maxLevel && size*2.*focal<=limit*max(1.,distance(parent,eye))) return;
  vec3 openColor=vec3(.388,.937,.816), gold=vec3(1.,.808,.392);
  bool path=(stampA.w&2u)!=0u && u_currentTime==65535u;
  if(caveView && u_currentTime==65535u && !path) return;
  if(compare) {
    tint=a && b ? gold : a ? openColor : vec3(.682,.545,1.);
    path=false;
  } else {
    bool closed=stampA.y!=65535u && u_currentTime>=stampA.y;
    vec3 closedColor=mix(vec3(.196,.518,.608),vec3(.267,.510,.773),float(stampA.z)/65535.);
    tint=path ? gold : closed ? closedColor : openColor;
  }
  // The shell uses ground-block coordinates. Leaf markers sit above the block.
  // Aggregated markers occupy the same aligned octree cell as their descendants.
  float width=path ? max(size*.88,2.5*distance(center,eye)/focal) : size*.88;
  vec3 world=vec3(center.x,origin.y+size+0.03,center.z);
  world+=vec3((corner.x-.5)*width,corner.y*max(.36,width*.36),(corner.z-.5)*width);
  gl_Position=vp*vec4(world,1);
  shade=light*.38+.62;uv=faceUV;border=0.;
}`;
const fragment = `#version 300 es
precision highp float;
in vec2 uv;
in float shade;
in vec3 tint;
in float border;
uniform float opacity;
out vec4 pixel;
void main(){
  // Ordered coverage preserves depth even for nested shells seen through a cutaway.
  ivec2 p=ivec2(gl_FragCoord.xy);
  int x=p.x&3, y=p.y&3;
  int threshold=(((x^y)&1)<<3)|((y&1)<<2)|((x^y)&2)|((y&2)>>1);
  if(opacity<(float(threshold)+.5)/16.) discard;
  vec2 edge=min(uv,1.-uv)/max(fwidth(uv),vec2(.00001));
  float line=(1.-smoothstep(0.,1.05,min(edge.x,edge.y)))*border;
  pixel=vec4(tint*shade*(1.-line*.18),1.);
}`;
const skyVertex = `#version 300 es
out vec2 ndc;
void main() {
  ndc=vec2((gl_VertexID<<1)&2,gl_VertexID&2)*2.-1.;
  gl_Position=vec4(ndc,.999,1.);
}`;
const skyFragment = `#version 300 es
precision highp float;
in vec2 ndc;
uniform mat4 inverseVP;
uniform vec3 eye;
uniform float floorY;
out vec4 pixel;
void main(){
  vec4 q=inverseVP*vec4(ndc,.5,1.);
  vec3 ray=q.xyz/q.w-eye;
  float t=(floorY-eye.y)/ray.y;
  vec2 pos=eye.xz+t*ray.xz;
  vec2 grid=abs(fract(pos/64.+.5)-.5)/max(fwidth(pos/64.),vec2(.0001));
  float line=1.-smoothstep(.0,1.,min(grid.x,grid.y));
  float fade=t>0. ? 1.-smoothstep(800.,5500.,length(t*ray)) : 0.;
  float glow=max(0.,1.-length(ndc*vec2(.65,.9))*.65);
  vec3 base=mix(vec3(.045,.081,.105),vec3(.082,.140,.17),glow);
  pixel=vec4(base+line*fade*vec3(.034,.051,.056),1.);
}`;

// Explicitly composite to the window. Some ANGLE/Metal window surfaces lose
// blits when the browser clears the default framebuffer between presentations.
const compositeFragment = `#version 300 es
precision highp float;
uniform sampler2D cachedColor;
out vec4 pixel;
void main(){pixel=texelFetch(cachedColor,ivec2(gl_FragCoord.xy),0);}`;

function program(gl,vs,fs) {
  const p=gl.createProgram();
  const shaders=[vs,fs].map((source,i)=>{
    const s=gl.createShader(i===0?gl.VERTEX_SHADER:gl.FRAGMENT_SHADER);
    gl.shaderSource(s,source);gl.compileShader(s);
    if(!gl.getShaderParameter(s,gl.COMPILE_STATUS)) throw Error(gl.getShaderInfoLog(s));
    gl.attachShader(p,s);return s;
  });
  gl.linkProgram(p);
  if(!gl.getProgramParameter(p,gl.LINK_STATUS)) throw Error(gl.getProgramInfoLog(p));
  shaders.forEach(s=>gl.deleteShader(s));
  const uniforms={};
  for(let i=0;i<gl.getProgramParameter(p,gl.ACTIVE_UNIFORMS);i++){
    const name=gl.getActiveUniform(p,i).name;
    uniforms[name]=gl.getUniformLocation(p,name);
  }
  return {p,u:uniforms};
}
function buffer(gl,data,target=gl.ARRAY_BUFFER) {
  const b=gl.createBuffer();
  gl.bindBuffer(target,b);gl.bufferData(target,data,gl.STATIC_DRAW);return b;
}
function mesh(gl) {
  const vertices=[],indices=[];
  const faces=[
    [[0,1,1],[1,0,0],[0,0,-1],1], [[0,0,0],[1,0,0],[0,0,1],.55],
    [[1,0,1],[0,0,-1],[0,1,0],.8], [[0,0,0],[0,0,1],[0,1,0],.8],
    [[0,0,1],[1,0,0],[0,1,0],.7], [[1,0,0],[-1,0,0],[0,1,0],.7]
  ];
  for(const [origin,right,up,shade] of faces){
    const i=vertices.length/6;
    for(const [u,v] of [[0,0],[1,0],[1,1],[0,1]]) {
      vertices.push(...origin.map((n,j)=>n+right[j]*u+up[j]*v),u,v,shade);
    }
    indices.push(i,i+1,i+2,i,i+2,i+3);
  }
  return {v:buffer(gl,new Float32Array(vertices)),i:buffer(gl,new Uint8Array(indices),gl.ELEMENT_ARRAY_BUFFER)};
}
function cubeVAO(gl,cube) {
  const vao=gl.createVertexArray();gl.bindVertexArray(vao);
  gl.bindBuffer(gl.ARRAY_BUFFER,cube.v);gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER,cube.i);
  for(const [i,n,offset] of [[0,3,0],[1,2,12],[2,1,20]]){
    gl.enableVertexAttribArray(i);gl.vertexAttribPointer(i,n,gl.FLOAT,false,24,offset);
  }
  return vao;
}
function planes(vp){
  const result=[];
  for(let i=0;i<3;i++) for(const sign of [1,-1]){
    const p=[0,1,2,3].map(j=>vp[j*4+3]+sign*vp[j*4+i]);
    const length=Math.hypot(...p.slice(0,3));
    result.push(...p.map(n=>n/length));
  }
  return result;
}
function outside(box,planes){
  for(let i=0;i<24;i+=4) {
    if(planes[i]*box[planes[i]>0?3:0]+planes[i+1]*box[planes[i+1]>0?4:1]+
       planes[i+2]*box[planes[i+2]>0?5:2]+planes[i+3]<0) return true;
  }
  return false;
}
function traceRange(box,eye,focal,detail,level,highest){
  let nearest=0,farthest=0;
  const size=2**level;
  for(let i=0;i<3;i++){
    const a=box[i]-eye[i], b=eye[i]-box[i+3];
    nearest+=Math.max(0,a,b)**2; farthest+=Math.max(Math.abs(a),Math.abs(b))**2;
  }
  // A parent centre may extend half a cell beyond this tile's bounds.
  return (!level||size*focal<=detail*Math.max(1,Math.sqrt(farthest))) &&
    (level===highest || 2*size*focal>detail*Math.max(1,Math.sqrt(nearest)-size));
}

export class Renderer {
  constructor(canvas,manifest,{load,makeWorker,onError=console.error}) {
    this.canvas=canvas;this.manifest=manifest;this.load=load;this.onError=onError;
    const gl=this.gl=canvas.getContext('webgl2',{alpha:false,antialias:false,preserveDrawingBuffer:false});
    if(!gl) throw Error('WebGL2를 사용할 수 없습니다. 브라우저의 그래픽 가속 설정을 확인해 주세요.');
    this.worker=makeWorker('lod-worker.js');
    this.worker.onmessage=({data})=>this.receive(data);
    this.worker.onerror=e=>this.fail(new Error(e.message));
    this.ground=program(gl,terrainVertex,fragment);this.marks=program(gl,traceVertex,fragment);
    gl.useProgram(this.marks.p);gl.uniform1f(this.marks.u.opacity,1);
    this.composite=program(gl,skyVertex,compositeFragment);
    this.sky=program(gl,skyVertex,skyFragment);this.cube=mesh(gl);
    this.active=gl.createBuffer();
    this.groundVAO=this.terrainVAO(this.active);
    this.vp=mat4.create();this.inverse=mat4.create();
    this.inflight=new Set();this.requested=[];this.layers=[];this.selection=[0,-1];
    this.stats={instances:0,terrain:0,trace:0,lods:[],pending:0,loading:true,effectiveDetail:0};
    this.groundDirty=true;this.viewSeq=0;
    this.cacheFB=gl.createFramebuffer();this.cacheColor=gl.createTexture();this.cacheDepth=gl.createRenderbuffer();
    this.initReady=new Promise((resolve,reject)=>{this.coarseReady=resolve;this.coarseFail=reject;});
    this.traceReady=new Promise((resolve,reject)=>{this.tracesReady=resolve;this.tracesFail=reject;});
    this.traceReady.catch(()=>{});this.initReady.catch(()=>{});
    this.terrainMeta=manifest.terrain || manifest;
  }
  fail(error) {
    this.stats.loading=false;
    this.coarseFail(error);this.tracesFail(error);this.onError(error);
  }
  async init() {
    const meta=this.terrainMeta;
    const initial=meta.coarsePreview || meta.coarse;
    const parts=await Promise.all(initial.map(n=>this.load(n)));
    const rest=meta.coarse.filter(n=>!initial.includes(n));
    this.worker.postMessage({type:'coarse',meta,parts,complete:!rest.length},parts);
    this.preloadTraces().catch(e=>this.fail(e));
    if(rest.length) Promise.all(rest.map(n=>this.load(n))).then(parts=>{
      this.worker.postMessage({type:'coarse',meta,parts,complete:true},parts);
    }).catch(e=>this.fail(e));
    await this.initReady;
  }
  async preloadTraces(){
    const m=this.manifest, files=entry=>entry.files || [entry.file];
    const positions=await Promise.all(files(m.nodes).map(n=>this.load(n)));
    this.worker.postMessage({type:'nodes',meta:m.nodes,parts:positions},positions);
    const buffers=await Promise.all(m.patterns.map(p=>Promise.all(files(p).map(n=>this.load(n)))));
    this.worker.postMessage({type:'traces',patterns:m.patterns.map(p=>p.id),buffers},buffers.flat());
  }
  receive(m){
    const gl=this.gl;
    if(m.type==='error') return this.fail(new Error(m.message));
    if(m.type==='coarseReady') return this.coarseReady();
    if(m.type==='cut'){
      gl.bindBuffer(gl.ARRAY_BUFFER,this.active);
      gl.bufferData(gl.ARRAY_BUFFER,new Uint8Array(m.buffer,0,10*m.count),gl.DYNAMIC_DRAW);
      this.stats.terrain=m.count;this.stats.lods=m.counts;this.stats.effectiveDetail=m.effective;
      this.groundDirty=true;
      if(m.seq===this.sentSeq) this.viewInFlight=false;
      if(m.loadedKey) this.inflight.delete(m.loadedKey);
      this.requested=m.wanted;
      this.pump();
    } else if(m.type==='traces'){
      try {
        if(m.height>gl.getParameter(gl.MAX_TEXTURE_SIZE)) throw Error('GPU의 좌표 텍스처 크기 제한을 초과했습니다.');
        this.coords=gl.createTexture();gl.bindTexture(gl.TEXTURE_2D,this.coords);
        gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.NEAREST);
        gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,gl.NEAREST);
        gl.texImage2D(gl.TEXTURE_2D,0,gl.RGB16I,m.width,m.height,0,gl.RGB_INTEGER,gl.SHORT,m.coords);
        this.patternIds=m.patterns;
        this.layers=m.layers.filter(Boolean).map(layer=>({
          level:layer.level,ids:buffer(gl,layer.ids),
          stamps:layer.stamps.map(a=>buffer(gl,a)),groups:layer.groups
        }));
        this.stats.loading=false;this.tracesReady();
      } catch(error) {this.fail(error);}
    }
  }
  pump(){
    while(this.inflight.size<3 && this.requested.length) {
      const key=this.requested.shift();
      if(this.inflight.has(key)) continue;
      this.inflight.add(key);
      Promise.all(this.terrainMeta.chunks[key].map(n=>this.load(n))).then(parts=>{
        this.worker.postMessage({type:'detail',key,parts},parts);
      }).catch(error=>{
        this.worker.postMessage({type:'failedDetail',key});this.onError(error);
      });
    }
    this.stats.pending=this.inflight.size;
  }
  terrainVAO(source){
    const gl=this.gl, vao=cubeVAO(gl,this.cube);
    gl.bindBuffer(gl.ARRAY_BUFFER,source);
    for(const [i,n,t,normalized,off] of [[3,3,gl.SHORT,false,0],[4,1,gl.UNSIGNED_BYTE,false,6],[5,3,gl.UNSIGNED_BYTE,true,7]]){
      gl.enableVertexAttribArray(i);gl.vertexAttribPointer(i,n,t,normalized,10,off);gl.vertexAttribDivisor(i,1);
    }
    gl.bindVertexArray(null);
    return vao;
  }
  async loadCaveFloor(layers){
    const gl=this.gl;
    return Promise.all(layers.map(async layer=>{
      const bytes=await this.load(layer.file);
      if(bytes.byteLength!==layer.count*10)throw Error('동굴 바닥 데이터 길이 오류');
      return {vao:this.terrainVAO(buffer(gl,new Uint8Array(bytes))),count:layer.count};
    }));
  }
  async setPatterns(a,b=null){
    const request=this.patternRequest=Symbol();
    await this.traceReady;
    const indices=[this.patternIds.indexOf(a),b?this.patternIds.indexOf(b):-1];
    if(indices[0]<0 || (b && indices[1]<0)) throw Error('등록되지 않은 패턴입니다.');
    const layers=!b && this.manifest.patterns[indices[0]].caveFloor;
    let floor=null;
    if(layers){
      this.floorPromise ??= this.loadCaveFloor(layers);
      floor=await this.floorPromise;
    }
    if(request!==this.patternRequest)return;
    this.floor=floor;
    this.selection=indices;
    const gl=this.gl;
    for(const layer of this.layers) for(const group of layer.groups) {
      const vao=group.vao || (group.vao=cubeVAO(gl,this.cube));
      gl.bindVertexArray(vao);
      const ia=indices[0],ib=indices[1]<0?ia:indices[1];
      for(const [attr,source,n,type,bytes] of [[3,layer.ids,1,gl.UNSIGNED_INT,4],
        [4,layer.stamps[ia],4,gl.UNSIGNED_SHORT,8],[5,layer.stamps[ib],4,gl.UNSIGNED_SHORT,8]]){
        gl.bindBuffer(gl.ARRAY_BUFFER,source);gl.enableVertexAttribArray(attr);
        gl.vertexAttribIPointer(attr,n,type,bytes,group.start*bytes);gl.vertexAttribDivisor(attr,1);
      }
    }
    gl.bindVertexArray(null);this.cacheKey=null;
  }
  draw({eye,target,time=65535,detail=6,opacity=1,overlay=true}) {
    const canvas=this.canvas,gl=this.gl;
    const w=Math.max(1,Math.round(canvas.clientWidth)),h=Math.max(1,Math.round(canvas.clientHeight));
    const dpr=Math.min(1.5,window.devicePixelRatio||1);
    if(canvas.width!==Math.round(w*dpr) || canvas.height!==Math.round(h*dpr)){
      canvas.width=Math.round(w*dpr);canvas.height=Math.round(h*dpr);
      gl.viewport(0,0,canvas.width,canvas.height);
    }
    if(this.cacheWidth!==canvas.width || this.cacheHeight!==canvas.height){
      this.cacheWidth=canvas.width;this.cacheHeight=canvas.height;
      gl.bindFramebuffer(gl.FRAMEBUFFER,this.cacheFB);gl.bindTexture(gl.TEXTURE_2D,this.cacheColor);
      gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,gl.NEAREST);
      gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA8,canvas.width,canvas.height,0,gl.RGBA,gl.UNSIGNED_BYTE,null);
      gl.framebufferTexture2D(gl.FRAMEBUFFER,gl.COLOR_ATTACHMENT0,gl.TEXTURE_2D,this.cacheColor,0);
      gl.bindRenderbuffer(gl.RENDERBUFFER,this.cacheDepth);
      gl.renderbufferStorage(gl.RENDERBUFFER,gl.DEPTH_COMPONENT24,canvas.width,canvas.height);
      gl.framebufferRenderbuffer(gl.FRAMEBUFFER,gl.DEPTH_ATTACHMENT,gl.RENDERBUFFER,this.cacheDepth);
      if(gl.checkFramebufferStatus(gl.FRAMEBUFFER)!==gl.FRAMEBUFFER_COMPLETE) throw Error('지형 프레임버퍼를 생성할 수 없습니다.');
      gl.bindFramebuffer(gl.FRAMEBUFFER,null);this.groundDirty=true;
    }
    const focal=h*.5/Math.tan(fov*.5);
    const key=[...eye,...target,w,h,detail].join(',');
    if(key!==this.cacheKey) {
      this.groundDirty=true;
      mat4.perspective(this.vp,fov,w/h,.2,50000);
      mat4.multiply(this.vp,this.vp,mat4.lookAt(mat4.create(),eye,target,[0,1,0]));
      mat4.invert(this.inverse,this.vp);
      const frustum=planes(this.vp);
      this.viewMessage=this.floor?null:{planes:frustum,eye,focal,detail};this.cacheKey=key;
      const highest=this.layers.at(-1)?.level;
      this.visible=[];
      for(const layer of this.layers) {
        const groups=layer.groups.filter(g=>g.vao && g.patterns.some(t=>this.selection.includes(t)) && !outside(g.box,frustum)
          && (this.floor ? layer.level===0 : traceRange(g.box,eye,focal,detail,layer.level,highest)));
        if(groups.length) this.visible.push({level:layer.level,groups});
      }
      gl.useProgram(this.ground.p);
      gl.uniformMatrix4fv(this.ground.u.vp,false,this.vp);gl.uniform3fv(this.ground.u.eye,eye);
      gl.useProgram(this.marks.p);
      gl.uniformMatrix4fv(this.marks.u.vp,false,this.vp);gl.uniform3fv(this.marks.u.eye,eye);
      gl.uniform1f(this.marks.u.focal,focal);gl.uniform1f(this.marks.u.limit,detail);
      gl.uniform1f(this.marks.u.maxLevel,this.floor?0:(highest??0));
      gl.uniform1i(this.marks.u.caveView,Boolean(this.floor));
      gl.uniform1i(this.marks.u.compare,this.selection[1]>=0);
      gl.useProgram(this.sky.p);
      gl.uniformMatrix4fv(this.sky.u.inverseVP,false,this.inverse);gl.uniform3fv(this.sky.u.eye,eye);
      gl.uniform1f(this.sky.u.floorY,this.terrainMeta.bounds[1]-3);
    }
    const now=performance.now();
    if(this.viewMessage && !this.viewInFlight && (!this.lastSend || now-this.lastSend>65)){
      this.sentSeq=++this.viewSeq;this.viewMessage.seq=this.sentSeq;this.viewInFlight=true;
      this.worker.postMessage({type:'view',view:this.viewMessage});this.viewMessage=null;this.lastSend=now;
    }
    // Terrain is static during scrubbing and playback. Render it once per
    // camera/cut/opacity change, then composite its cached color each frame.
    if(this.groundDirty || opacity!==this.oldOpacity){
      gl.bindFramebuffer(gl.FRAMEBUFFER,this.cacheFB);
      gl.clear(gl.DEPTH_BUFFER_BIT);
      gl.disable(gl.DEPTH_TEST);gl.disable(gl.CULL_FACE);
      gl.bindVertexArray(null);gl.useProgram(this.sky.p);gl.drawArrays(gl.TRIANGLES,0,3);
      gl.enable(gl.DEPTH_TEST);gl.enable(gl.CULL_FACE);
      if(this.floor && opacity>0){
        gl.useProgram(this.ground.p);
        for(let i=0;i<this.floor.length;i++){
          gl.uniform1f(this.ground.u.opacity,opacity*(i===0?1:0.60));
          gl.bindVertexArray(this.floor[i].vao);
          gl.drawElementsInstanced(gl.TRIANGLES,36,gl.UNSIGNED_BYTE,0,this.floor[i].count);
        }
      } else if(this.stats.terrain && opacity>0){
        gl.useProgram(this.ground.p);gl.uniform1f(this.ground.u.opacity,opacity);
        gl.bindVertexArray(this.groundVAO);gl.drawElementsInstanced(gl.TRIANGLES,36,gl.UNSIGNED_BYTE,0,this.stats.terrain);
      }
      this.oldOpacity=opacity;this.groundDirty=false;
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER,null);
    gl.disable(gl.DEPTH_TEST);gl.disable(gl.CULL_FACE);
    gl.useProgram(this.composite.p);gl.bindVertexArray(null);
    gl.activeTexture(gl.TEXTURE0);gl.bindTexture(gl.TEXTURE_2D,this.cacheColor);
    gl.drawArrays(gl.TRIANGLES,0,3);
    gl.enable(gl.DEPTH_TEST);gl.enable(gl.CULL_FACE);
    let drawn=0;
    if(overlay && this.visible?.length){
      // Clear terrain depth for an X-ray view of cave searches; markers still depth-test one another.
      gl.clear(gl.DEPTH_BUFFER_BIT);gl.enable(gl.POLYGON_OFFSET_FILL);gl.polygonOffset(-1,-1);
      gl.useProgram(this.marks.p);gl.uniform1ui(this.marks.u.u_currentTime,Math.max(0,Math.min(65535,Math.round(time))));
      gl.activeTexture(gl.TEXTURE0);gl.bindTexture(gl.TEXTURE_2D,this.coords);
      for(const layer of this.visible) {
        for(const g of layer.groups) {
          gl.bindVertexArray(g.vao);gl.drawElementsInstanced(gl.TRIANGLES,36,gl.UNSIGNED_BYTE,0,g.count);
          drawn+=g.count;
        }
      }
      gl.disable(gl.POLYGON_OFFSET_FILL);
    }
    const terrainCount=this.floor?this.floor.reduce((sum,l)=>sum+l.count,0):this.stats.terrain;
    this.stats.displayLods=this.floor?[terrainCount]:this.stats.lods;
    this.stats.trace=drawn;this.stats.instances=(opacity>0?terrainCount:0)+drawn;
  }
}
