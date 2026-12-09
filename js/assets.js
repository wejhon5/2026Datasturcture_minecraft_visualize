const offline = window.atlasOffline;
export function makeWorker(name) {
  if (!offline) return new Worker(new URL('js/' + name, document.baseURI));
  const url = URL.createObjectURL(new Blob([offline.workers[name]], {type:'text/javascript'}));
  const worker = new Worker(url);
  URL.revokeObjectURL(url);
  return worker;
}
export async function getManifest() {
  if (offline) return offline.manifest;
  const r = await fetch(new URL('data/manifest.json',document.baseURI));
  if (!r.ok) throw new Error('manifest.json · HTTP ' + r.status);
  return r.json();
}
let decoder;
let sequence = 0;
const requests = new Map();
const scripts = new Map();
function decode(data) {
  if (!decoder) {
    decoder = makeWorker('decode-worker.js');
    decoder.onmessage = ({data}) => {
      const task = requests.get(data.id);
      if (!task) return;
      requests.delete(data.id);
      if (data.error) task.reject(new Error(data.error));
      else task.resolve(data.buffer);
    };
    decoder.onerror = event => {
      for (const task of requests.values()) task.reject(new Error(event.message || '바이너리 디코더 오류'));
      requests.clear();
      decoder.terminate();
      decoder = null;
    };
  }
  return new Promise((resolve,reject) => {
    const id = ++sequence;
    requests.set(id,{resolve,reject});
    decoder.postMessage({id,...data});
  });
}
// Local classic scripts can read sibling files under file://, where module fetch is restricted.
window.atlasPart = (name,base64) => {
  const pending = scripts.get(name);
  if (pending) { scripts.delete(name); pending.resolve(base64); }
};
function localPart(name) {
  if (scripts.has(name)) return scripts.get(name).promise;
  const entry = {};
  entry.promise = new Promise((resolve,reject) => Object.assign(entry,{resolve,reject}));
  scripts.set(name,entry);
  const tag = document.createElement('script');
  tag.src = 'offline/' + name + '.js';
  tag.onload = () => { tag.remove(); if (scripts.delete(name)) entry.reject(new Error('오프라인 파일 형식 오류 · ' + name)); };
  tag.onerror = () => { scripts.delete(name); tag.remove(); entry.reject(new Error('파일을 찾을 수 없습니다 · ' + name)); };
  document.head.append(tag);
  return entry.promise;
}
export async function load(path) {
  const name = path.replace(/^(?:\.\/)?data\//,'');
  return offline ? decode({base64:await localPart(name)}) : decode({url:new URL('data/' + name, document.baseURI).href});
}
