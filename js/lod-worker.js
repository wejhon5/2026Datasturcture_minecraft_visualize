// Spatial indexing, Morton-delta reconstruction and trace joins stay off the UI thread.
'use strict';
const stride = 10;
const nameKey = (x,y,z) => ((x + 32768) * 65536 + y + 32768) * 65536 + z + 32768;
const cell = (value,size) => Math.floor(value / size) * size;
let coarse, terrain, view, overlayNodes, coarseParts=[];
const details = new Map();
const unavailable = new Set();
const CACHE_BYTES = 84 * 1024 * 1024;

function combine(parts) {
  if (parts.length === 1) return parts[0];
  const bytes = new Uint8Array(parts.reduce((sum, part) => sum + part.byteLength, 0));
  let offset = 0;
  for (const part of parts) {
    bytes.set(new Uint8Array(part), offset);
    offset += part.byteLength;
  }
  return bytes.buffer;
}

function indexTerrain(parts, lower) {
  const buffer = combine(parts);
  if (buffer.byteLength % stride) throw Error('Invalid terrain record length');
  const count = buffer.byteLength / stride;
  const xyz = new Int16Array(buffer), bytes = new Uint8Array(buffer);
  const heads = new Int32Array(count).fill(-1), next = new Int32Array(count).fill(-1);
  const expanded = new Uint8Array(count), roots = [], external = new Map();
  const levels = new Map();
  for (let i = 0; i < count; i++) {
    const level = bytes[i*stride+6], p = i*5;
    if (level <= lower) continue;
    if (!levels.has(level)) levels.set(level,new Map());
    levels.get(level).set(nameKey(xyz[p],xyz[p+1],xyz[p+2]),i);
  }
  for (let i = 0; i < count; i++) {
    const level = bytes[i*stride+6], size = 2 ** (level+1), p = i*5;
    const key = nameKey(cell(xyz[p],size),cell(xyz[p+1],size),cell(xyz[p+2],size));
    const parent = levels.get(level+1)?.get(key);
    if (parent !== undefined) {
      next[i] = heads[parent];
      heads[parent] = i;
    } else if (lower === 0) {
      next[i] = external.get(key) ?? -1;
      external.set(key,i);
    } else roots.push(i);
  }
  return {xyz,bytes,heads,next,expanded,roots,external, memory:count*19, used:0};
}

let clock = 0, lastDetail = 0;
function selectTerrain(loadedKey) {
  if (!coarse || !view) return;
  const {planes,eye,focal,detail} = view;
  let packed = new Uint16Array(65536 * 5), used = 0;
  const counts = new Uint32Array(17), wanted = new Map();
  let effective=Math.max(detail,lastDetail*.9);
  // A shell can expose millions of subterranean cave voxels. Keep the cut
  // affordable during flight and retain the requested threshold in sparse views.
  const budget=Math.round(115000*Math.pow(6/detail,.22));
  ++clock;
  // A positive support vertex outside any inward plane rejects the entire subtree.
  function visit(tree,i,fullyInside) {
    const p = i*5;
    const x=tree.xyz[p], y=tree.xyz[p+1], z=tree.xyz[p+2];
    const level=tree.bytes[i*stride+6], size=2**level, half=size/2;
    const cx=x+half, cy=y+half, cz=z+half;
    if (!fullyInside) {
      fullyInside=true;
      for(let j=0;j<24;j+=4) {
        const a=planes[j],b=planes[j+1],c=planes[j+2];
        const distance=a*cx+b*cy+c*cz+planes[j+3];
        const radius=(Math.abs(a)+Math.abs(b)+Math.abs(c))*half;
        if(distance < -radius) return;
        if(distance < radius) fullyInside=false;
      }
    }
    if(level>0) {
      const dx=cx-eye[0], dy=cy-eye[1], dz=cz-eye[2];
      const distance=Math.max(1,Math.sqrt(dx*dx+dy*dy+dz*dz)-half);
      const threshold=effective * (tree.expanded[i] ? 0.83 : 1.12);
      if(size * focal > distance * threshold) {
        let child=tree.heads[i], childTree=tree;
        if(level===2 && child<0) {
          const key=Math.floor(x/terrain.chunkSize)+','+Math.floor(z/terrain.chunkSize);
          const loaded=details.get(key);
          if(loaded) {
            childTree=loaded;
            loaded.used=clock;
            child=loaded.external.get(nameKey(x,y,z)) ?? -1;
          } else if(terrain.chunks[key] && !unavailable.has(key)) {
            wanted.set(key,Math.min(wanted.get(key) ?? Infinity,distance));
          }
        }
        if(child>=0) {
          tree.expanded[i]=1;
          for(let j=child;j>=0;j=childTree.next[j]) visit(childTree,j,fullyInside);
          return;
        }
      } else tree.expanded[i]=0;
    }
    if(used+5>packed.length) {
      const bigger=new Uint16Array(packed.length*2);
      bigger.set(packed); packed=bigger;
    }
    for(let j=0;j<5;j++) packed[used++]=tree.xyz[p+j];
    counts[level]++;
  }
  for(let attempt=0;attempt<7;attempt++){
    used=0;counts.fill(0);wanted.clear();
    for(const i of coarse.roots) visit(coarse,i,false);
    const ratio=(used/5)/budget;
    if(ratio<=1.06 || attempt===6) break;
    effective*=Math.max(1.13,Math.cbrt(ratio)*1.06);
  }
  lastDetail=effective;
  // Evict distant detailed chunks, keeping every chunk used by the current cut.
  let resident=0;
  for (const entry of details.values()) resident+=entry.memory;
  if(resident>CACHE_BYTES) {
    const lru=[...details].filter(([,e])=>e.used!==clock).sort((a,b)=>a[1].used-b[1].used);
    for(const [key,e] of lru) {
      details.delete(key); resident-=e.memory;
      if(resident<=CACHE_BYTES) break;
    }
  }
  postMessage({type:'cut',loadedKey,seq:view.seq,effective,buffer:packed.buffer,count:used/5,counts:[...counts],
               wanted:[...wanted].sort((a,b)=>a[1]-b[1]).slice(0,8).map(e=>e[0])},[packed.buffer]);
}

function decodeNodes(buffer,meta) {
  const xyz=new Int16Array(buffer);
  if(xyz.length!==meta.count*3) throw Error('Incorrect node coordinate count');
  if(meta.delta) for(let i=3;i<xyz.length;i++) xyz[i]+=xyz[i-3];
  overlayNodes=xyz;
}

function readTrace(buffer,nodeCount) {
  const view=new DataView(buffer);
  const count=view.getUint32(0,true), pathCount=view.getUint32(4,true), summary=view.getUint32(8,true);
  if(12 + 10*count + 4*pathCount + 16*summary !== buffer.byteLength)
    throw Error('Incorrect trace section length');
  const path=new Set();
  for(let i=0,p=12+count*10;i<pathCount;i++,p+=4) path.add(view.getUint32(p,true));
  return {view,count,path,pathCount,summary};
}

function prepareTraces(patterns,buffers) {
  const nodeCount=overlayNodes.length/3, traces=buffers.map(b=>readTrace(combine(b),nodeCount));
  // Morton IDs for leaves; shared coordinate IDs for occupied higher-level cells.
  const levels=[new Map()], extra=[];
  for(const trace of traces) {
    const {view,count,pathCount,summary}=trace;
    for(let i=0,p=12;i<count;i++,p+=10) {
      const id=view.getUint32(p,true);
      if(id>=nodeCount) throw Error('Trace ID exceeds the node coordinate table');
      if(!levels[0].has(id)) levels[0].set(id,levels[0].size);
    }
    for(let i=0,p=12+count*10+pathCount*4;i<summary;i++,p+=16) {
      const x=view.getInt16(p,true),y=view.getInt16(p+2,true),z=view.getInt16(p+4,true);
      const l=view.getUint8(p+6), k=nameKey(x,y,z);
      if(l<1 || l>15) throw Error('Invalid trace summary level');
      const level=levels[l] ?? (levels[l]=new Map());
      if(!level.has(k)) {level.set(k,[level.size,nodeCount+extra.length/3]);extra.push(x,y,z);}
    }
  }
  const width=1024, height=Math.ceil((nodeCount+extra.length/3)/width);
  const coords=new Int16Array(width*height*3);
  coords.set(overlayNodes);coords.set(extra,overlayNodes.length);

  const transfer=[coords.buffer], layers=levels.map((level,l)=>{
    if(!level) return null;
    const ids=new Uint32Array(level.size);
    // Group contiguous instances by spatial tile. The draw loop can reject a
    // whole range without repacking timestamps when the camera moves.
    const ordered=[];
    const size=2**l, tile=Math.max(128,size);
    for(const [key,v] of level) {
      const id=l===0?key:v[1], p=id*3;
      ordered.push([nameKey(Math.floor(coords[p]/tile),Math.floor(coords[p+1]/tile),
                            Math.floor(coords[p+2]/tile)),key,id]);
    }
    ordered.sort((a,b)=>a[0]-b[0]);
    const groups=[];
    let last, group;
    ordered.forEach(([k,key,id],i)=>{
      ids[i]=(l * 268435456) + id;
      if(l===0) level.set(key,i); else level.get(key)[0]=i;
      if(k!==last) {
        group={start:i,count:0,box:[Infinity,Infinity,Infinity,-Infinity,-Infinity,-Infinity]};
        groups.push(group);last=k;
      }
      group.count++;
      for(let a=0;a<3;a++) {
        const n=coords[id*3+a];
        group.box[a]=Math.min(n,group.box[a]);group.box[a+3]=Math.max(n+size,group.box[a+3]);
      }
    });
    transfer.push(ids.buffer);
    const stamps=patterns.map(()=>{const a=new Uint16Array(ids.length*4);transfer.push(a.buffer);return a;});
    return {level:l, ids, stamps, groups};
  });
  traces.forEach(({view,count,path,pathCount,summary},t)=>{
    const leaf=layers[0].stamps[t];
    for(let i=0,p=12;i<count;i++,p+=10) {
      const id=view.getUint32(p,true), off=4*levels[0].get(id);
      leaf[off]=view.getUint16(p+4,true);leaf[off+1]=view.getUint16(p+6,true);
      leaf[off+2]=view.getUint16(p+8,true);leaf[off+3]=path.has(id)?3:1;
    }
    for(let i=0,p=12+count*10+pathCount*4;i<summary;i++,p+=16) {
      const key=nameKey(view.getInt16(p,true),view.getInt16(p+2,true),view.getInt16(p+4,true));
      const l=view.getUint8(p+6),off=4*levels[l].get(key)[0],arr=layers[l].stamps[t];
      arr[off]=view.getUint16(p+8,true);arr[off+1]=view.getUint16(p+10,true);
      arr[off+2]=view.getUint16(p+12,true);arr[off+3]=view.getUint8(p+7)?3:1;
    }
  });
  for (const layer of layers.filter(Boolean)) {
    for (const group of layer.groups) {
      group.patterns=[];
      for (let t=0;t<patterns.length;t++) {
        const stamp=layer.stamps[t], end=(group.start+group.count)*4;
        for (let off=group.start*4+3;off<end;off+=4) {
          if(stamp[off]) {group.patterns.push(t);break;}
        }
      }
    }
  }
  overlayNodes=null;
  postMessage({type:'traces',coords,width,height,layers,patterns},transfer);
}

onmessage=({data:m})=>{
  try {
    if(m.type==='coarse') {
      terrain=m.meta;coarseParts.push(...m.parts);coarse=indexTerrain(coarseParts,2);if(m.complete) coarseParts=[];postMessage({type:'coarseReady'});selectTerrain();
    } else if(m.type==='view') {view=m.view;selectTerrain();}
    else if(m.type==='detail') {details.set(m.key,indexTerrain(m.parts,0));selectTerrain(m.key);}
    else if(m.type==='failedDetail') {unavailable.add(m.key);selectTerrain(m.key);}
    else if(m.type==='nodes') decodeNodes(combine(m.parts),m.meta);
    else if(m.type==='traces') prepareTraces(m.patterns,m.buffers);
  } catch(e) {postMessage({type:'error',message:e.message});}
};
