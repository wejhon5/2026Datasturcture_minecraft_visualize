const {vec3,mat4} = globalThis.glMatrix;
const up = [0,1,0];
const clamp = (value,min,max) => Math.max(min,Math.min(max,value));

export class Camera {
  constructor(canvas,onMove) {
    this.canvas = canvas;
    this.change = onMove;
    this.target = [0,0,0];
    this.radius = 1000;
    this.yaw = .72;
    this.pitch = .78;
    this.keys = new Set();
    this.pointers = new Map();
    this.bind();
  }
  get eye() {
    const h = Math.cos(this.pitch)*this.radius;
    return [this.target[0]+h*Math.sin(this.yaw),this.target[1]+this.radius*Math.sin(this.pitch),this.target[2]+h*Math.cos(this.yaw)];
  }
  frame(box,padding=1.15) {
    this.target = box.slice(0,3).map((v,i)=>(v+box[i+3]+1)/2);
    const aspect = this.canvas.clientWidth / Math.max(1,this.canvas.clientHeight);
    const extent = Math.max(30,Math.hypot(box[3]-box[0],box[5]-box[2]),1.4*(box[4]-box[1]));
    this.radius = clamp(extent*padding/Math.min(1,aspect),24,15000);
    this.pitch = .78; this.yaw = .72;
    this.change();
  }
  restore(cam) {
    if (!cam || cam.length!==6 || !cam.every(Number.isFinite) || cam.some(x=>Math.abs(x)>100000)) return false;
    const eye=cam.slice(0,3), target=cam.slice(3);
    const offset = vec3.sub([],eye,target);
    const length = vec3.length(offset);
    if (length<2 || length>30000) return false;
    this.target=target; this.radius=length; this.yaw=Math.atan2(offset[0],offset[2]);
    this.pitch=clamp(Math.asin(offset[1]/length),-1.52,1.52);
    return true;
  }
  pan(dx,dy) {
    const right = [Math.cos(this.yaw),0,-Math.sin(this.yaw)];
    const vertical = [-Math.sin(this.yaw)*Math.sin(this.pitch),Math.cos(this.pitch),-Math.cos(this.yaw)*Math.sin(this.pitch)];
    const unit = this.radius / Math.max(1,this.canvas.clientHeight);
    vec3.scaleAndAdd(this.target,this.target,right,-dx*unit);
    vec3.scaleAndAdd(this.target,this.target,vertical,dy*unit);
  }
  zoom(factor,clientX,clientY) {
    // Intersect the mouse ray with the camera-facing plane through the orbit target.
    const rect=this.canvas.getBoundingClientRect(), eye=this.eye;
    const inv=mat4.create(), view=mat4.lookAt(mat4.create(),eye,this.target,up);
    mat4.perspective(inv,Math.PI/4,rect.width/rect.height,.2,50000);
    mat4.multiply(inv,inv,view); mat4.invert(inv,inv);
    const point=vec3.transformMat4([],[(clientX-rect.left)/rect.width*2-1,1-(clientY-rect.top)/rect.height*2,0],inv);
    const ray=vec3.normalize([],vec3.sub([],point,eye));
    const forward=vec3.normalize([],vec3.sub([],this.target,eye));
    const anchor=vec3.scaleAndAdd([],eye,ray,this.radius/vec3.dot(ray,forward));
    const next=clamp(this.radius*factor,2.4,20000);
    vec3.lerp(this.target,anchor,this.target,next/this.radius);
    this.radius=next; this.change();
  }
  bind() {
    const el=this.canvas;
    el.addEventListener('contextmenu',e=>e.preventDefault());
    el.addEventListener('pointerdown',e=>{
      el.focus({preventScroll:true}); el.setPointerCapture(e.pointerId);
      this.pointers.set(e.pointerId,[e.clientX,e.clientY]);
    });
    el.addEventListener('pointermove',e=>{
      const last=this.pointers.get(e.pointerId);
      if(!last)return;
      const pos=[e.clientX,e.clientY], dx=pos[0]-last[0],dy=pos[1]-last[1];
      const other=[...this.pointers.entries()].find(([id])=>id!==e.pointerId)?.[1];
      if(other){
        const a=Math.hypot(last[0]-other[0],last[1]-other[1]),b=Math.hypot(pos[0]-other[0],pos[1]-other[1]);
        this.pan(dx/2,dy/2);
        if(b>2)this.zoom(a/b,(pos[0]+other[0])/2,(pos[1]+other[1])/2);
      } else if(e.buttons===2 || e.buttons===4 || e.shiftKey) this.pan(dx,dy);
      else {this.yaw-=dx*.006;this.pitch=clamp(this.pitch+dy*.006,-1.52,1.52);}
      this.pointers.set(e.pointerId,pos); this.change();
    });
    const release=e=>this.pointers.delete(e.pointerId);
    el.addEventListener('pointerup',release);el.addEventListener('pointercancel',release);el.addEventListener('lostpointercapture',release);
    el.addEventListener('wheel',e=>{
      e.preventDefault();this.zoom(Math.exp(clamp(e.deltaY*(e.deltaMode===1?.018:.00125),-.8,.8)),e.clientX,e.clientY);
    },{passive:false});
    const codes=['KeyW','KeyA','KeyS','KeyD','Space','ShiftLeft','ShiftRight'];
    el.addEventListener('keydown',e=>{if(codes.includes(e.code)){e.preventDefault();this.keys.add(e.code);}});
    window.addEventListener('keyup',e=>this.keys.delete(e.code));
    el.addEventListener('blur',()=>this.keys.clear());
  }
  tick(dt) {
    if(!this.keys.size)return;
    const speed=Math.max(6,this.radius*.65)*dt, pressed=k=>Number(this.keys.has(k));
    const forward=vec3.normalize([],vec3.sub([],this.target,this.eye));
    vec3.scaleAndAdd(this.target,this.target,forward,(pressed('KeyW')-pressed('KeyS'))*speed);
    vec3.scaleAndAdd(this.target,this.target,[Math.cos(this.yaw),0,-Math.sin(this.yaw)],(pressed('KeyD')-pressed('KeyA'))*speed);
    this.target[1]+=(pressed('Space')-Number(this.keys.has('ShiftLeft')||this.keys.has('ShiftRight')))*speed;
    this.change();
  }
}
