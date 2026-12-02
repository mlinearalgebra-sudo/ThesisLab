// Decode progressively so a UTF-8 character or CRLF may span transport chunks.
export async function* responseLines(response) {
  const reader = response.body.getReader(), decoder = new TextDecoder();
  let pending = '', skipLF = false;
  try {
    while (true) {
      const {done, value} = await reader.read();
      const text = done ? decoder.decode() : decoder.decode(value,{stream:true});
      let start = 0;
      for (let i = 0; i < text.length; i++) {
        if (skipLF && text[i] === '\n') { start++; skipLF = false; continue; }
        skipLF = false;
        if (text[i] !== '\r' && text[i] !== '\n') continue;
        yield pending + text.slice(start,i);
        pending = '';
        start = i + 1;
        skipLF = text[i] === '\r';
      }
      pending += text.slice(start);
      if (done) { if (pending) yield pending; break; }
    }
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

