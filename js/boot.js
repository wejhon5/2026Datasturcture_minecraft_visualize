// Bootstrap with a relative module URL over HTTP or a prebuilt module map on disk.
function showBootError(message) {
  const box = document.getElementById('failure');
  box.hidden = false;
  box.textContent = message;
}
if (location.protocol === 'file:') {
  const script = document.createElement('script');
  script.src = 'offline/modules.js';
  script.onload = () => {
    const imports = {};
    for (const [name, source] of Object.entries(window.atlasOffline.modules)) {
      imports['atlas/' + name] = URL.createObjectURL(new Blob([source], {type:'text/javascript'}));
    }
    const map = document.createElement('script');
    map.type = 'importmap';
    map.textContent = JSON.stringify({imports});
    document.head.append(map);
    import('atlas/app.js').catch(error => showBootError(error.message));
  };
  script.onerror = () => showBootError('오프라인 모듈을 열 수 없습니다. site 폴더 전체를 함께 보관해 주세요.');
  document.head.append(script);
} else {
  import('./app.js').catch(error => showBootError(error.message));
}
