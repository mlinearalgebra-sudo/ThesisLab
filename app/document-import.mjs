import { h } from './dom.mjs';
import {bridgeFetch} from './bridge-fetch.mjs';

const maxFileBytes = 16 * 1024 * 1024;
const maxTextBytes = 1024 * 1024;
const maxMultimodalImages = 12;

function blobToDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(Error('浏览器读取图片失败。'));
    reader.readAsDataURL(blob);
  });
}

async function decodeImage(file) {
  if (typeof createImageBitmap === 'function') {
    try {
      const bitmap = await createImageBitmap(file);
      return {
        width: bitmap.width, height: bitmap.height,
        draw: (ctx, sx, sy, sw, sh, dx, dy, dw, dh) => ctx.drawImage(bitmap, sx, sy, sw, sh, dx, dy, dw, dh),
        close: () => bitmap.close(),
      };
    } catch { /* Fallback to HTMLImageElement below. */ }
  }
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(Error('decode'));
      el.src = url;
    });
    return {
      width: img.naturalWidth, height: img.naturalHeight,
      draw: (ctx, sx, sy, sw, sh, dx, dy, dw, dh) => ctx.drawImage(img, sx, sy, sw, sh, dx, dy, dw, dh),
      close: () => URL.revokeObjectURL(url),
    };
  } catch {
    URL.revokeObjectURL(url);
    throw Error('浏览器无法直接解码此图片（可能是 HEIC/TIFF）。请转为 PNG/JPG，或在设置中切回「仅本机 OCR 提字」。');
  }
}

async function readMultimodalImage(file, name) {
  const decoded = await decodeImage(file);
  try {
    const { width: w, height: h } = decoded;
    if (!w || !h) throw Error('图片尺寸无效。');
    const mime = (file.type || '').toLowerCase();
    const nativeMime = ['image/png', 'image/jpeg', 'image/webp'].includes(mime);
    // 长截图纵向分片，避免直接压扁导致多模态模型看不清文字
    if (h / w > 2.5 && h > 2400) {
      const scale = Math.min(1, 1400 / w);
      const outW = Math.max(1, Math.round(w * scale));
      const totalH = Math.max(1, Math.round(h * scale));
      const sliceTarget = 2000;
      const overlap = 120;
      const step = sliceTarget - overlap;
      const count = Math.min(8, Math.max(1, Math.ceil((totalH - overlap) / step)));
      const slices = [];
      for (let i = 0; i < count; i++) {
        const y0 = i === count - 1 && count > 1 ? Math.max(0, totalH - sliceTarget) : i * step;
        const y1 = Math.min(totalH, y0 + sliceTarget);
        const sliceH = Math.max(1, y1 - y0);
        const canvas = document.createElement('canvas');
        canvas.width = outW;
        canvas.height = sliceH;
        const ctx = canvas.getContext('2d');
        ctx.fillStyle = '#FFFFFF';
        ctx.fillRect(0, 0, outW, sliceH);
        decoded.draw(ctx, 0, y0 / scale, w, sliceH / scale, 0, 0, outW, sliceH);
        const dataUrl = canvas.toDataURL('image/jpeg', 0.85);
        slices.push({
          name: count > 1 ? `${name}（第 ${i + 1}/${count} 段）` : name,
          dataUrl, mimeType: 'image/jpeg', width: outW, height: sliceH, origWidth: w, origHeight: h,
        });
      }
      return { slices, width: w, height: h, detail: `已将长图切分为 ${slices.length} 段，将直接发送给多模态模型分析。` };
    }
    if (nativeMime && w <= 2048 && h <= 2048 && file.size <= 1.2 * 1024 * 1024) {
      const dataUrl = await blobToDataUrl(file);
      return {
        slices: [{ name, dataUrl, mimeType: mime, width: w, height: h, origWidth: w, origHeight: h }],
        width: w, height: h, detail: '图片已就绪，将直接发送给多模态模型分析。',
      };
    }
    const maxEdgeScale = Math.min(1, 2048 / Math.max(w, h));
    const areaScale = Math.min(1, Math.sqrt(4_000_000 / (w * h)));
    const scale = Math.min(maxEdgeScale, areaScale);
    const outW = Math.max(1, Math.round(w * scale));
    const outH = Math.max(1, Math.round(h * scale));
    const canvas = document.createElement('canvas');
    canvas.width = outW;
    canvas.height = outH;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, outW, outH);
    decoded.draw(ctx, 0, 0, w, h, 0, 0, outW, outH);
    const dataUrl = canvas.toDataURL('image/jpeg', 0.86);
    return {
      slices: [{ name, dataUrl, mimeType: 'image/jpeg', width: outW, height: outH, origWidth: w, origHeight: h }],
      width: w, height: h, detail: '图片已优化尺寸，将直接发送给多模态模型分析。',
    };
  } finally {
    decoded.close();
  }
}

async function readPlainText(file) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const encoding = bytes[0] === 255 && bytes[1] === 254 ? 'utf-16le'
    : bytes[0] === 254 && bytes[1] === 255 ? 'utf-16be' : 'utf-8';
  let text;
  try {
    text = new TextDecoder(encoding, { fatal: true }).decode(bytes);
  } catch {
    throw Error('文字解码失败。请另存为 UTF-8 文本后重试。');
  }
  return {text, detail: '已读入纯文字，文内图片链接仅保留为文字。'};
}

export async function readNative(file, format, signal) {
  const request = (path, options) => bridgeFetch('/_thesislab/import/' + path, {signal, ...options});
  let session;
  // Aborting fetch may leave a local Vision process finishing the previous file.
  // Wait for that slot before uploading another potentially large document.
  try {
    do {
      session = await request('session', {headers: {'X-ThesisLab-Client': '1'}});
      if (session.busy) await new Promise(resolve => setTimeout(resolve, 500));
    } while (session.busy && !signal?.aborted);
    signal?.throwIfAborted();
  }
  catch (error) {
    if (signal?.aborted || error.name === 'AbortError') throw error;
    throw Error('PDF、Word 和图片需要本机文本提取服务，也可直接粘贴正文。' + error.message); }
  if (!session.token) throw Error('导入桥未返回会话，请重新打开工作台。');
  return request(format, {method: 'POST', headers: {
    'Content-Type': 'application/octet-stream', 'X-ThesisLab-Token': session.token,
  }, body: file});
}

const imageExtensions = {png:'png', jpeg:'jpg', jpg:'jpg', webp:'webp', heic:'heic', heif:'heif',
  'heic-sequence':'heic', 'heif-sequence':'heif', tiff:'tiff', tif:'tif', gif:'gif',
  'x-png':'png', pjpeg:'jpg', 'x-tiff':'tiff'};
const imageFormats = new Set(Object.values(imageExtensions).concat('jpeg'));
const documents = new Set(['pdf', 'docx', 'doc', 'txt', 'md', 'markdown']);
const extension = name => /\.([a-z\d]+)$/i.exec(name)?.[1].toLowerCase();

function sourceName(file) {
  const subtype = /^image\/([^;]+)/i.exec(file.type)?.[1].toLowerCase();
  if (imageFormats.has(extension(file.name)) || !Object.hasOwn(imageExtensions, subtype)) return file.name;
  const suffix = imageExtensions[subtype];
  const time = new Date().toTimeString().slice(0, 8);
  return (file.name || '剪贴板图片 ' + time) + '.' + suffix;
}

// A template has an inert owner document. Never attach its content to the live document.
function firstSrcsetUrl(srcset) {
  for (const part of (srcset || '').split(',')) {
    const url = part.trim().split(/\s+/)[0];
    if (/^(?:https?:)?\/\//i.test(url)) return url;
  }
  return '';
}

function normalizeHttpUrl(raw) {
  const s = (raw || '').trim();
  if (/^https?:\/\//i.test(s)) return s;
  if (s.startsWith('//')) return 'https:' + s;
  return '';
}

function clipboardHTML(html) {
  const template = document.createElement('template');
  template.innerHTML = html;
  const root = template.content;
  root.querySelectorAll('script,style,noscript,iframe,object,svg,math').forEach(node => node.remove());
  const images = [];
  const externalUrls = [];
  const seenUrls = new Set();
  let external = 0;
  for (const img of root.querySelectorAll('img')) {
    const w = Number(img.getAttribute('width')), h = Number(img.getAttribute('height'));
    if (w > 0 && w <= 24 && h > 0 && h <= 24) continue;
    const src = (img.getAttribute('src') || '').trim();
    const match = /^data:image\/(?!svg)([\w.+-]+);base64,([a-z0-9+/=\s]+)$/i.exec(src);
    if (match && match[2].length <= maxFileBytes * 1.4) {
      try {
        const bytes = Uint8Array.from(atob(match[2]), ch => ch.charCodeAt(0));
        images.push(new File([bytes], '内嵌图片 ' + (images.length + 1), {type:'image/' + match[1]}));
        continue;
      } catch { /* Ignore malformed inline data. */ }
    }
    const candidate = normalizeHttpUrl(
      img.getAttribute('data-src') ||
      img.getAttribute('data-original') ||
      img.getAttribute('data-actualsrc') ||
      (/^data:/i.test(src) ? '' : src) ||
      firstSrcsetUrl(img.getAttribute('srcset'))
    );
    if (candidate) {
      external++;
      if (!seenUrls.has(candidate) && externalUrls.length < maxMultimodalImages) {
        seenUrls.add(candidate);
        externalUrls.push(candidate);
      }
    }
  }
  root.querySelectorAll('br').forEach(node => node.replaceWith('\n'));
  root.querySelectorAll('p,div,li,tr,h1,h2,h3').forEach(node => node.append('\n'));
  return {images, external, externalUrls, text:root.textContent.trim()};
}

async function digest(bytes) {
  const hash = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2, '0')).join('');
}

// Browsers can re-encode a clipboard PNG. Compare decoded raster pixels only
// across representations, and limit canvas memory for long screenshots.
async function rasterKey(file) {
  if (!['image/png','image/jpeg','image/webp'].includes(file.type.toLowerCase()) || file.size > maxFileBytes) return null;
  let bitmap;
  try {
    bitmap = await createImageBitmap(file);
    if (bitmap.width * bitmap.height > 8_000_000) return null;
    const canvas = document.createElement('canvas');
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const ctx = canvas.getContext('2d', {willReadFrequently:true});
    ctx.drawImage(bitmap,0,0);
    return bitmap.width + 'x' + bitmap.height + ':' + await digest(ctx.getImageData(0,0,bitmap.width,bitmap.height).data);
  } catch { return null; }
  finally { bitmap?.close(); }
}

function clipboardFiles(transfer, embedded) {
  const files = Array.from(transfer.files || []);
  const items = Array.from(transfer.items || []).filter(i => i.kind === 'file')
    .map(i => i.getAsFile()).filter(Boolean);
  const lists = [files, items, embedded].filter(group => group.length);
  if (lists.length < 2) return lists[0] || [];
  const entries = [];
  return lists.flatMap((group, index) => {
    const matched = new Set();
    return group.map(file => ({file, async duplicate() {
      if (file.size > maxFileBytes) return false;
      const bytes = await digest(await file.arrayBuffer());
      const earlier = entries.filter(e => e.index < index && !matched.has(e));
      let match = earlier.find(e => e.bytes === bytes);
      let pixels;
      if (!match && earlier.length) {
        pixels = await rasterKey(file);
        if (pixels) for (const e of earlier) {
          if (e.pixels === undefined) e.pixels = await rasterKey(e.file);
          if (e.pixels === pixels) { match = e; break; }
        }
      }
      if (match) { matched.add(match); return true; }
      entries.push({file,index,bytes,pixels});
      return false;
    }}));
  });
}

function setupPreviews({onRemoveJob, onClearAll} = {}) {
  const list = document.querySelector('#previewList');
  const bar = document.querySelector('#imagePreviews');
  const dialog = document.querySelector('#previewDialog');
  const image = document.querySelector('#previewImage');
  const zoom = document.querySelector('#previewZoom');
  const entries = new Map();
  const resize = () => { image.style.width = zoom.value === 'fit' ? '100%' : image.naturalWidth * Number(zoom.value) + 'px'; };
  zoom.onchange = image.onload = resize;
  document.querySelector('#closePreview').onclick = () => dialog.close();
  dialog.addEventListener('close', () => { if (!dialog.open) image.removeAttribute('src'); });
  function remove(job) {
    const entry = entries.get(job);
    if (!entry) return;
    if (dialog.open && image.src === entry.url) dialog.close();
    if (entry.revoke) URL.revokeObjectURL(entry.url);
    entry.wrap.remove();
    entries.delete(job);
    bar.hidden = !entries.size;
  }
  function clear() { for (const job of [...entries.keys()]) remove(job); }
  function show(job, data) {
    remove(job);
    const isDataUrl = typeof data?.dataUrl === 'string';
    const blob = !isDataUrl ? (data?.previewJPEG ? new Blob([Uint8Array.from(atob(data.previewJPEG), c => c.charCodeAt(0))],
      {type:'image/jpeg'}) : job.file) : null;
    const url = isDataUrl ? data.dataUrl : URL.createObjectURL(blob);
    const label = data?.label || (job.name + (data ? ' · ' + data.width + '×' + data.height + ' · ' + data.slices + ' 片 · ' + data.characters + ' 字' : ' · 等待 OCR'));
    const button = h('button.thumbnail', {type:'button', title:label, onclick() {
      document.querySelector('#previewTitle').textContent = label;
      zoom.value = 'fit';
      image.src = url;
      dialog.showModal();
      image.parentElement.scrollTo(0, 0);
    }}, h('img', {src:url, alt:''}), h('span', null, label));
    const wrap = h('div.thumb-wrap', null, button, onRemoveJob && job.multimodal
      ? h('button.thumb-remove', {type:'button', 'aria-label':'移除 ' + job.name, title:'移除此图', onclick:() => onRemoveJob(job)}, '×') : null);
    entries.set(job, {url, wrap, revoke: !isDataUrl});
    list.append(wrap);
    bar.hidden = false;
  }
  document.querySelector('#clearPreviews').onclick = () => {
    clear();
    onClearAll?.();
  };
  window.addEventListener('pagehide', event => { if (!event.persisted) clear(); });
  return {show, clear, remove};
}

export function setupDocumentImport({isHome, onPending, onRemove, getImageMode = () => 'multimodal', onImagesChange = () => {}}) {
  const input = document.querySelector('#textFile');
  const images = document.querySelector('#imageFiles');
  const draft = document.querySelector('#report');
  const status = document.querySelector('#fileStatus');
  const el = id => document.getElementById(id);
  const remote = location.protocol === 'https:';

  const queue = [];
  const materials = [];
  function removeMaterialJob(job) {
    if (active || queue.length) { status.textContent = '请等当前导入结束后移除。'; return; }
    const idx = materials.indexOf(job);
    if (idx < 0) return;
    materials.splice(idx, 1);
    previews.remove(job);
    let intact = false;
    if (!job.multimodal) {
      const at = draft.value.startsWith(job.segment, job.start) ? job.start : draft.value.indexOf(job.segment);
      intact = Boolean(job.segment && at >= 0 && (at === job.start || draft.value.indexOf(job.segment, at + 1) < 0));
      if (intact) {
        draft.value = draft.value.slice(0, at) + draft.value.slice(at + job.segment.length);
        for (const other of materials) if (!other.multimodal && other.start > at) other.start -= job.segment.length;
        draft.dispatchEvent(new Event('input', {bubbles:true}));
      }
    }
    drawChips();
    onRemove(materials.length ? {name:materials.map(j => j.name).join('、'),summary:materials.map(j => j.summary).join(' ')} : null);
    status.textContent = job.multimodal ? '已移除图片。' : intact ? '已移除该材料。' : '已移除来源标记，编辑过的正文已保留。';
  }
  const previews = setupPreviews({
    onRemoveJob: removeMaterialJob,
    onClearAll: () => {
      if (active || queue.length) return;
      for (let i = materials.length - 1; i >= 0; i--) {
        if (materials[i].multimodal) materials.splice(i, 1);
      }
      drawChips();
      onRemove(materials.length ? {name:materials.map(j => j.name).join('、'),summary:materials.map(j => j.summary).join(' ')} : null);
    },
  });
  const external = document.querySelector('#externalImages');
  const chips = document.querySelector('#sourceChips');
  const zone = document.querySelector('#dropZone');
  let externalCount = 0;
  function showExternal(count) {
    externalCount = count;
    external.hidden = !count;
    external.textContent = count ? '检测到粘贴内容含 ' + count + ' 张外部图片未能自动读取，可直接截图后 Cmd+V 补贴' : '';
  }
  let active, committing, sequence = 0, manual = false, expanded = false;
  let externalFetching = 0, externalController = null;
  let failures = [];
  const formatNumber = n => n.toLocaleString('en-US');
  const errorBar = el('importError');
  const isPending = () => Boolean(active || queue.length || externalFetching > 0);
  const multimodalImages = () => materials.filter(job => job.multimodal);

  async function fetchExternalImages(urls) {
    if (!urls.length) return;
    externalFetching += urls.length;
    const controller = new AbortController();
    externalController = controller;
    render();
    let session;
    try {
      session = await bridgeFetch('/_thesislab/import/session', {
        signal: controller.signal,
        headers: {'X-ThesisLab-Client': '1'},
      });
    } catch {
      session = null;
    }
    if (controller.signal.aborted) {
      externalFetching = Math.max(0, externalFetching - urls.length);
      render();
      return;
    }
    if (!session?.token || !session?.fetchImage) {
      externalFetching = Math.max(0, externalFetching - urls.length);
      showExternal(externalCount + urls.length);
      render();
      return;
    }
    status.textContent = `正在自动拉取粘贴内容中的 ${urls.length} 张外部图片…`;
    status.hidden = false;
    let failed = 0, ok = 0;
    for (const url of urls) {
      if (controller.signal.aborted) break;
      try {
        const data = await bridgeFetch('/_thesislab/import/fetch-image', {
          method: 'POST',
          signal: controller.signal,
          headers: {
            'Content-Type': 'application/json',
            'X-ThesisLab-Token': session.token,
          },
          body: JSON.stringify({url}),
        });
        if (controller.signal.aborted) break;
        const bin = atob(data.base64);
        const bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
        const file = new File([bytes], data.filename || '外链图片.jpg', {type: data.mimeType || 'image/jpeg'});
        ok++;
        enqueue([file], true);
      } catch {
        if (!controller.signal.aborted) failed++;
      } finally {
        externalFetching = Math.max(0, externalFetching - 1);
      }
    }
    if (!controller.signal.aborted) {
      if (failed > 0) showExternal(externalCount + failed);
      else if (ok > 0 && !failures.length) status.textContent = `已自动拉取 ${ok} 张粘贴图片并加入多模态分析。`;
    }
    render();
  }

  function displayErrors() {
    errorBar.hidden = !failures.length;
    errorBar.firstElementChild.textContent = failures.length
      ? failures.join(' ') + ' 请重新选择文件重试，或粘贴正文。' : '';
  }
  errorBar.querySelector('button').onclick = () => {
    failures = [];
    status.textContent = '';
    displayErrors();
    render();
  };

  function expand(value) {
    expanded = value;
    draft.classList.toggle('expanded', expanded);
    el('expandDraft').setAttribute('aria-expanded', String(expanded));
    el('expandDraft').textContent = expanded ? '收起预览' : '展开编辑';
  }
  el('expandDraft').onclick = () => expand(!expanded);

  function render() {
    const pending = isPending();
    const hasImages = multimodalImages().length > 0;
    const staged = Boolean(materials.length || manual || draft.value.trim());
    const initial = pending && !staged;
    zone.dataset.state = staged ? 'staged' : initial ? 'parsing_initial' : 'empty';
    zone.classList.toggle('confirming', staged);
    el('material').hidden = el('auditActions').hidden = !staged;
    el('dropIntro').hidden = staged || pending;
    el('initialRead').hidden = !initial;
    el('importActions').hidden = initial;
    el('chooseFile').hidden = el('enterText').hidden = staged;
    el('addLabel').hidden = el('clearMaterial').hidden = !staged;
    el('pendingHint').hidden = !(staged && pending);
    draft.placeholder = hasImages ? '可选：补充文字说明或粘贴正文（仅图片也可直接开始审核）…' : '粘贴或编辑研报正文…';
    status.hidden = initial || failures.length > 0;
    if (initial) {
      const job = active || queue[0];
      if (job?.file) {
        const bytes = job.file.size;
        const size = bytes >= 1048576 ? (bytes / 1048576).toFixed(1) + ' MiB'
          : bytes >= 1024 ? Math.ceil(bytes / 1024) + ' KiB' : bytes + ' B';
        el('readFile').textContent = job.name + ' · ' + size + (queue.length ? ' · 另有 ' + queue.length + ' 份排队' : '');
      } else if (externalFetching > 0) {
        el('readFile').textContent = `正在自动拉取 ${externalFetching} 张粘贴图片…`;
      }
    }
    if (!staged && expanded) expand(false);
    onPending(pending);
    onImagesChange(multimodalImages().length);
  }

  function drawChips() {
    const mmImages = multimodalImages();
    const ocrImages = materials.filter(job => job.image && !job.multimodal);
    const imageParts = [];
    if (mmImages.length) imageParts.push(mmImages.length + ' 张图直传模型');
    if (ocrImages.length) imageParts.push(ocrImages.length + ' 张图片已提字');
    document.querySelector('#imageCount').textContent = imageParts.length ? ' · ' + imageParts.join(' · ') : '';
    const pdfs = materials.filter(job => job.format === 'pdf');
    const pages = pdfs.reduce((n, job) => n + job.pages, 0);
    const others = materials.length - mmImages.length - ocrImages.length - pdfs.length;
    const characters = materials.reduce((n, job) => n + (job.characters || 0), 0);
    el('materialSummary').textContent = [pdfs.length && pdfs.length + ' 份 PDF', pages && pages + ' 页',
      mmImages.length && mmImages.length + ' 张图（多模态）', ocrImages.length && ocrImages.length + ' 张图（OCR）',
      others && others + ' 份文档', characters && formatNumber(characters) + ' 字'].filter(Boolean).join(' · ');
    const sparse = pdfs.filter(job => job.pages >= 3 && job.characters / job.pages < 50);
    el('sparseWarning').hidden = !sparse.length;
    el('sparseWarning').textContent = sparse.map(job => '「' + job.name + '」每页平均少于 50 字，请对照原件核对正文或补充关键截图。').join(' ');
    el('previewNote').textContent = pdfs.length || ocrImages.length ? ' · ' + (pages ? pages + ' 页 · ' : '') + '已按自然段整理' : '';
    let imgIdx = 0;
    chips.replaceChildren(...materials.map(job => {
      const mmTag = job.multimodal ? `图${++imgIdx} · ` : '';
      return h('span.file-chip', {dataset:{extraction:job.multimodal ? 'multimodal-image' : job.image ? 'ocr-text' : 'document-text'}}, mmTag + job.name,
        job.multimodal ? ` · ${job.width}×${job.height} · 多模态直传` : job.image ? ' · OCR 提字' : job.format === 'pdf' ? (job.pages ? ' · ' + job.pages + ' 页' : '') + ' · ' + formatNumber(job.characters) + ' 字' +
          (job.ocrPages ? ' · 含 ' + job.ocrPages + ' 页 OCR' : '') : '', h('button', {type:'button','aria-label':'移除 ' + job.name, onclick:() => removeMaterialJob(job)}, '×'));
    }), ...[active, ...queue].filter(job => job && !materials.includes(job)).map(job =>
      h('span.file-chip.pending', null, job.name + ' · 读取中', h('button', {type:'button',
        'aria-label':'取消读取 ' + job.name, onclick:() => cancelOne(job)}, '×'))));
    render();
  }
  function discardActive() {
    if (!active) return;
    active.controller?.abort();
    previews.remove(active);
    active = null;
  }
  function cancel(message) {
    if (!isPending()) return;
    queue.length = 0;
    discardActive();
    externalController?.abort();
    externalController = null;
    externalFetching = 0;
    status.textContent = message;
    drawChips();
    status.hidden = false;
  }
  function cancelOne(job) {
    if (active !== job && !queue.includes(job)) return;
    if (active === job) discardActive();
    else queue.splice(queue.indexOf(job), 1);
    status.textContent = '已取消读取「' + job.name + '」。';
    if (!active && queue.length) void drain();
    else drawChips();
    if (!isPending()) status.hidden = false;
  }
  el('cancelRead').onclick = () => { cancel('已取消读取，可重新选择文件。'); el('enterText').focus(); };
  function reset(report = '', hasSource = false) {
    queue.length = 0;
    discardActive();
    externalController?.abort();
    externalController = null;
    externalFetching = 0;
    manual = false;
    failures = [];
    displayErrors();
    previews.clear();
    materials.length = 0;
    drawChips();
    showExternal(0);
    status.textContent = '';
    sequence = hasSource ? 1 : 0;
    for (const match of report.matchAll(/^【来源 (\d{1,7}) · /gm)) sequence = Math.max(sequence, Number(match[1]));
  }
  function setImages(list = []) {
    for (let i = materials.length - 1; i >= 0; i--) {
      if (materials[i].multimodal) {
        previews.remove(materials[i]);
        materials.splice(i, 1);
      }
    }
    for (const img of list) {
      const job = {
        name: img.name || '附图',
        image: true,
        multimodal: true,
        format: 'image',
        dataUrl: img.dataUrl,
        mimeType: img.mimeType || 'image/jpeg',
        width: img.width || 0,
        height: img.height || 0,
        characters: 0,
        pages: 0,
        ocrPages: 0,
        summary: '图片将直接发送给多模态模型分析。',
      };
      materials.push(job);
      previews.show(job, { dataUrl: job.dataUrl, label: `${job.name} · ${job.width}×${job.height} · 直传模型` });
    }
    drawChips();
  }
  draft.addEventListener('input', () => {
    if (committing) return;
    cancel('正文已被编辑，已保留当前草稿。请重新导入。');
    if (!draft.value.trim() && !materials.length) reset();
    else render();
  });
  draft.addEventListener('beforeinput', () => {
    if (draft.value && draft.selectionStart === 0 && draft.selectionEnd === draft.value.length && !multimodalImages().length) reset();
  });

  function openEditor() { manual = true; render(); draft.focus(); }

  async function importOne(job) {
    if (job.duplicate && await job.duplicate()) return;
    if (active !== job) return;
    const {file, name, append} = job;
    const format = extension(name) || (/^image\/([^;]+)/i.exec(file.type)?.[1].toLowerCase() ?? '');
    const previous = draft.value;
    const isImage = imageFormats.has(format) || file.type.toLowerCase().startsWith('image/');
    if (!isImage && !documents.has(format)) throw Error('不支持此文件格式。');
    if (!file.size) throw Error('文件中没有可用正文。');
    if (file.size > maxFileBytes) throw Error('文件超过 16 MiB，请拆分后重试。');
    job.image = isImage;
    job.format = format || 'png';

    // 多模态图片直传路径：不依赖本机 Mac OCR 服务，浏览器本地预处理并直接附带给模型
    if (isImage && getImageMode() === 'multimodal') {
      status.textContent = '正在准备图片「' + name + '」…';
      const result = await readMultimodalImage(file, name);
      if (active !== job) return;
      const existingCount = multimodalImages().length;
      if (existingCount + result.slices.length > maxMultimodalImages) {
        throw Error(`单次最多附带 ${maxMultimodalImages} 张图片（含长图分段），请精简后重试。`);
      }
      const createdJobs = [];
      for (const slice of result.slices) {
        const item = {
          name: slice.name,
          image: true,
          multimodal: true,
          format: job.format,
          dataUrl: slice.dataUrl,
          mimeType: slice.mimeType,
          width: slice.width,
          height: slice.height,
          characters: 0,
          pages: 0,
          ocrPages: 0,
          summary: result.detail,
        };
        materials.push(item);
        createdJobs.push(item);
        previews.show(item, {
          dataUrl: slice.dataUrl,
          label: `${slice.name} · ${slice.width}×${slice.height} · 直传模型`,
        });
      }
      delete job.file;
      delete job.duplicate;
      delete job.controller;
      manual = false;
      drawChips();
      committing = previous.trim() || materials.length > createdJobs.length ? 'append' : 'replace';
      try {
        status.textContent = '已添加图片「' + name + '」。' + result.detail;
        draft.dispatchEvent(new CustomEvent('documentimported', {bubbles:true, detail:{name, summary:result.detail}}));
      } finally { committing = null; }
      return;
    }

    const plain = ['txt', 'md', 'markdown'].includes(format);
    status.textContent = (job.image ? 'OCR 提字 · ' : '') + (remote && !plain ? '工作台 Mac 正在读取「' : '正在本机读取「') + name + '」…';
    const {controller} = job;
    const timer = setTimeout(() => controller.abort(Error('本机读取超时，请拆分文件后重试。')), 130000);
    let data;
    try {
      const aborted = new Promise((_, reject) => controller.signal.addEventListener('abort',
        () => reject(controller.signal.reason), {once:true}));
      data = await Promise.race([aborted, plain ? readPlainText(file) : readNative(file, format, controller.signal)]);
    } finally { clearTimeout(timer); }
    if (active !== job) return;
    const {text, detail: summary} = data;
    const pdf = format === 'pdf';
    const content = pdf && typeof text === 'string' ? text.replace(/^【第 \d+ 页】$/gm, '') : text;
    if (typeof content !== 'string' || !content.trim() || content.includes('\0') || (pdf && data.characters === 0)) {
      throw Error(pdf ? '扫描 PDF 没有可用正文，请转为图片或核对原件。' : '文件中没有可用正文。');
    }
    if (draft.value !== previous) throw Error('正文已被编辑，请重新导入。');
    let value = text.replace(/\r\n?/g, '\n');
    if (append && (previous.trim() || job.batch)) {
      value = (previous.trim() ? previous + '\n\n' : '') + '【来源 ' + (sequence + 1) + ' · ' + name + '】\n' + value;
    }
    if (new TextEncoder().encode(value).length > maxTextBytes) throw Error('提取正文超过 1 MiB，请拆分后重试。');
    if (!append && value === previous) {
      previews.remove(job);
      status.textContent = '文件正文与当前草稿相同，已保留当前草稿。';
      return;
    }
    if (!append && previous.trim() && !confirm('用文件正文替换当前草稿？')) {
      previews.remove(job);
      status.textContent = '已取消替换，当前草稿已保留。';
      return;
    }
    if (!append) {
      previews.clear();
      materials.length = 0;
      showExternal(0);
      sequence = 0;
    }
    if (job.image) previews.show(job, data);
    job.segment = append ? value.slice(previous.trim() ? previous.length : 0) : value;
    job.start = value.length - job.segment.length;
    job.summary = summary;
    // Keep imported text and provenance, release potentially large upload blobs.
    delete job.file;
    delete job.duplicate;
    delete job.controller;
    job.pages = data.pages ?? (pdf ? (text.match(/^【第 \d+ 页】$/gm) || []).length : 0);
    job.ocrPages = Number(data.ocrPages) || 0;
    job.characters = data.characters ?? [...content.replace(/\s/g, '')].length;
    materials.push(job);
    manual = false;
    drawChips();
    sequence++;
    committing = append && previous.trim() ? 'append' : 'replace';
    try {
      draft.value = value;
      status.textContent = '已读入「' + name + '」。' + summary + ' 请核对正文后开始审核。';
      draft.dispatchEvent(new Event('input', {bubbles:true}));
      draft.dispatchEvent(new CustomEvent('documentimported', {bubbles:true, detail:{name, summary}}));
    } finally { committing = null; }
  }

  async function drain() {
    while (!active && queue.length) {
      const job = queue.shift();
      active = job;
      job.controller = new AbortController();
      drawChips();
      try {
        await importOne(job);
      } catch (error) {
        if (active === job) {
          previews.remove(job);
          failures.push('「' + job.name + '」' + error.message);
          displayErrors();
        }
      }
      if (active !== job) return;
      active = null;
    }
    drawChips();
    if (failures.length) status.textContent = failures.join(' ') + ' 当前草稿已保留。';
  }
  function enqueue(files, append) {
    if (!files.length) return;
    if (!append) cancel('已取消导入，当前草稿已保留。');
    if (!active) { failures = []; displayErrors(); }
    for (const item of files) {
      const file = item.file || item;
      queue.push({file, duplicate:item.duplicate, name:sourceName(file), append, batch:files.length > 1 && !item.duplicate});
    }
    if (!active) void drain();
    else drawChips();
  }
  for (const picker of [input, images, el('addFiles')]) {
    picker.addEventListener('cancel', () => cancel('已取消导入，当前草稿已保留。'));
    picker.addEventListener('change', () => {
      const files = Array.from(picker.files);
      picker.value = '';
      enqueue(files, picker !== input || files.length > 1);
    });
  }
  document.addEventListener('paste', event => {
    if (!isHome() || (event.target !== draft && event.target.closest?.('input,textarea,select,[contenteditable]:not([contenteditable="false"])'))) return;
    const transfer = event.clipboardData;
    if (!transfer) return;
    const html = clipboardHTML(transfer.getData('text/html') || '');
    const plain = transfer.getData('text/plain');
    const files = clipboardFiles(transfer, html.images);
    // macOS 复制图片文件时剪贴板常附带文件名纯文本，不应误写入正文草稿
    const fileNames = new Set(files.map(item => (item.file || item).name).filter(Boolean));
    const plainLines = plain.trim() ? plain.trim().split(/\r?\n/).map(s => s.trim()).filter(Boolean) : [];
    const plainIsJustFileNames = files.length > 0 && plainLines.length > 0 && plainLines.every(l => fileNames.has(l));
    const text = plainIsJustFileNames ? '' : (plain.trim() ? plain : html.text);
    if (!text && !files.length && !html.external) return;
    if (event.target === draft && plain && !files.length && !html.external) return;
    event.preventDefault();
    if (text) { manual = true; render(); }
    if (text) {
      const file = new File([text], '粘贴正文.txt', {type:'text/plain'});
      enqueue([file], true);
    }
    enqueue(files, true);
    if (html.externalUrls.length) void fetchExternalImages(html.externalUrls);
    else if (html.external) showExternal(externalCount + html.external);
  });
  function accepts(event) { return isHome() && Array.from(event.dataTransfer?.types || []).includes('Files'); }
  document.addEventListener('dragover', event => {
    if (!accepts(event)) return;
    event.preventDefault();
    zone.classList.add('file-over');
  });
  document.addEventListener('dragleave', event => { if (!event.relatedTarget) zone.classList.remove('file-over'); });
  document.addEventListener('drop', event => {
    zone.classList.remove('file-over');
    if (!accepts(event)) return;
    event.preventDefault();
    enqueue(Array.from(event.dataTransfer.files), true);
  }, true);
  render();
  return {
    isPending,
    mode: () => committing,
    reset,
    openEditor,
    setImages,
    images: () => multimodalImages().map((job, i) => ({
      id: '图' + (i + 1),
      name: job.name,
      dataUrl: job.dataUrl,
      mimeType: job.mimeType,
      width: job.width,
      height: job.height,
    })),
  };
}
