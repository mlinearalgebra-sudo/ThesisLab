import {responseLines} from './stream.mjs';
import {normalizeUsage} from './progress.mjs';

export function endpoint(base) {
  const url = new URL(base);
  const loopback = ['localhost','127.0.0.1','[::1]'].includes(url.hostname);
  if (!(url.protocol === 'https:' || (loopback && url.protocol === 'http:')) ||
      url.username || url.password || url.search || url.hash) throw Error('请输入 HTTPS 或本机 HTTP Base URL，凭证单独填写');
  url.pathname = url.pathname.replace(/\/+$/, '') + '/chat/completions';
  return url.href;
}

// Persisted API providers are canonical completion URLs constructed by endpoint().
export function supportsProvider(provider) {
  const suffix = '/chat/completions';
  if (typeof provider !== 'string' || !provider.endsWith(suffix)) return false;
  try { return endpoint(provider.slice(0, -suffix.length)) === provider; }
  catch { return false; }
}

async function readSSE(res, onProgress) {
  let content = '', usage = null, model, finished = false;
  let data = [];
  function consume() {
    if (!data.length) return;
    const payload = data.join('\n');
    data = [];
    if (payload.trim() === '[DONE]') return true;
    let chunk;
    try { chunk = JSON.parse(payload); } catch { throw Error('模型流包含无效 JSON'); }
    if (chunk.error) throw Error('模型流返回错误');
    model = chunk.model ?? model;
    if (chunk.usage) {
      usage = {...usage,...chunk.usage};
      onProgress?.({usage});
    }
    const first = chunk.choices?.find(c => c.index === 0 || c.index == null);
    if (first?.delta?.reasoning_content || first?.delta?.reasoning) onProgress?.({status:'模型正在分析'});
    const delta = first?.delta?.content;
    if (typeof delta === 'string' && delta) { content += delta; onProgress?.({text:delta}); }
    if (first?.finish_reason != null) finished = true;
  }
  for await (const line of responseLines(res)) {
    if (!line) { if (consume()) { finished = true; break; } }
    else if (line === 'data' || line.startsWith('data:')) data.push(line.slice(5).replace(/^ /,''));
  }
  if (consume()) finished = true;
  if (!finished) throw Error('模型输出流中断');
  return {content,model,usage:normalizeUsage(usage)};
}

// A validation rejection is safe to renegotiate. Ignore any echoed request body.
function rejectsStreaming(body) {
  let problem = body;
  try {
    const data = JSON.parse(body);
    problem = data.error ?? data.detail ?? data.message ?? data;
  } catch { /* Plain-text validation error. */ }
  const option = /\b(stream|streaming|stream_options|include_usage)\b/i;
  const rejection = /unsupported|not (supported|allowed|permitted|implemented)|does not support|unknown|unrecogni[sz]ed|unexpected|extra (inputs|fields)|must be (?:set to )?false|not a valid (parameter|option)/i;
  return [problem].flat().some(issue => {
    const message = typeof issue === 'string' ? issue : String(issue?.message ?? issue?.msg ?? '');
    const param = issue?.param ?? issue?.loc?.at?.(-1);
    if (param) return option.test(param) && rejection.test(message + ' ' + issue.code);
    return message.split(/[;\n]/).some(sentence => option.test(sentence) && rejection.test(sentence));
  });
}

export function apiAdapter(url, key) {
  return async ({messages,model,signal,onProgress}) => {
    const controller = new AbortController();
    const abort = () => controller.abort();
    if (signal?.aborted) abort();
    signal?.addEventListener('abort',abort,{once:true});
    const timer = setTimeout(abort,300000);
    const request = options => fetch(url, {
      method:'POST', redirect:'error', credentials:'omit', referrerPolicy:'no-referrer', cache:'no-store', signal:controller.signal,
      headers:{'Content-Type':'application/json', ...(key ? {Authorization:'Bearer ' + key} : {})},
      body:JSON.stringify({model,messages,...options}),
    });
    try {
      let res = await request({stream:true,stream_options:{include_usage:true}});
      let errBody = '';
      if ([400,415,422,501].includes(res.status)) {
        errBody = await res.text().catch(() => '');
        if (rejectsStreaming(errBody)) {
          res = await request({});
          errBody = '';
        }
      }
      if (!res.ok) {
        if (!errBody) errBody = await res.text().catch(() => '');
        const hasImage = messages?.some(m => Array.isArray(m.content) && m.content.some(p => p?.type === 'image_url'));
        const rejectsImage = hasImage && [400,415,422].includes(res.status) &&
          /image_url|image|vision|multimodal|content must be a string|unknown variant|unsupported/i.test(errBody);
        const hint = {401:'请检查当前服务的 API Key',402:'账户余额不足，请检查服务商账户'};
        const detail = rejectsImage
          ? '当前模型不支持图片输入，请在「设置」中切换多模态模型，或将图片分析方式改为「仅本机 OCR 提字」'
          : hint[res.status];
        throw Error('模型服务返回 HTTP ' + res.status + (detail ? ' · ' + detail : ''));
      }
      if (res.headers.get('content-type')?.includes('text/event-stream')) return await readSSE(res,onProgress);
      const data = await res.json();
      return {model:data.model,usage:normalizeUsage(data.usage),content:data.choices?.[0]?.message?.content};
    } catch (error) {
      if (controller.signal.aborted) throw Error(signal?.aborted ? '审核已停止' : '模型服务响应超时（300 秒）');
      if (error instanceof TypeError) throw Error('网络连接失败，请检查服务地址、网络及浏览器跨域授权（CORS）');
      throw error;
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort',abort);
    }
  };
}
