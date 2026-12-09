// A host may transparently remove Content-Encoding. Inspect the actual bytes.
self.onmessage = async ({data:{id,url,base64}}) => {
  try {
    let bytes;
    if (base64 !== undefined) {
      if (Uint8Array.fromBase64) bytes = Uint8Array.fromBase64(base64);
      else {
        const chars = atob(base64);
        bytes = new Uint8Array(chars.length);
        for (let i = 0; i < chars.length; i++) bytes[i] = chars.charCodeAt(i);
      }
    } else {
      const response = await fetch(url);
      if (!response.ok) throw new Error('HTTP ' + response.status + ' · ' + url);
      bytes = new Uint8Array(await response.arrayBuffer());
    }
    let buffer = bytes.buffer;
    if (bytes[0] === 31 && bytes[1] === 139) {
      const decoded = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
      buffer = await new Response(decoded).arrayBuffer();
    }
    self.postMessage({id,buffer},[buffer]);
  } catch (error) { self.postMessage({id,error:error.message}); }
};
