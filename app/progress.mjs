const decision = ['brief','author_theses','logic','findings','dimensions','disagreements'];
export const sections = {
  quick:[...decision,'candidates'], judge:decision, advocate:['claims'], challenger:['claims'],
  advocate_reply:['responses'], challenger_reply:['responses'], curator:['candidates'],
};

// Only retain top-level keys and nesting depth. Validation is performed on the final JSON.
export function sectionScanner(stage) {
  const keys = sections[stage];
  const seen = new Set(), complete = new Set(), counts = {};
  let depth = 0, key = null, pendingKey = null, inString = false, escaped = false;
  let keyText = null, readingKey = false, array = false, scalar = false;
  function finishValue() {
    if (depth === 2 && array && key) counts[key]++;
    if (depth === 1 && key) { complete.add(key); key = null; array = false; }
  }
  function feed(text) {
    for (const c of text) {
      if (inString) {
        if (keyText !== null) keyText += c;
        if (escaped) escaped = false;
        else if (c === '\\') escaped = true;
        else if (c === '"') {
          inString = false;
          if (keyText !== null) {
            try { pendingKey = JSON.parse(keyText); } catch { pendingKey = null; }
            keyText = null;
          } else finishValue();
        }
        continue;
      }
      if (scalar) {
        if (!/[\s,\]}]/.test(c)) continue;
        scalar = false;
        finishValue();
      }
      if (/\s/.test(c)) continue;
      if (c === '"') {
        inString = true;
        if (depth === 1 && readingKey) { keyText = '"'; readingKey = false; }
      } else if (c === ':' && depth === 1) {
        key = keys.includes(pendingKey) && !seen.has(pendingKey) ? pendingKey : null;
        if (key) seen.add(key);
        pendingKey = null;
      } else if (c === '[' || c === '{') {
        if (depth === 0) readingKey = true;
        if (depth === 1 && key && c === '[') { array = true; counts[key] = 0; }
        depth++;
      } else if (c === ']' || c === '}') {
        depth--;
        finishValue();
      } else if (c === ',') {
        if (depth === 1) readingKey = true;
      } else if (/[-0-9tfn]/.test(c)) scalar = true;
    }
    return {seen:[...seen], complete:[...complete], current:key, counts:{...counts}, total:keys.length};
  }
  return feed;
}

const encoder = new TextEncoder();
export const estimateTokens = bytes => Math.ceil(bytes / 3);
export function textSize(text) {
  let chars = 0;
  for (const _ of text) chars++;
  const bytes = encoder.encode(text).length;
  return {chars,bytes,estimatedTokens:estimateTokens(bytes)};
}
export function normalizeUsage(raw) {
  if (!raw) return null;
  const values = {
    prompt_tokens:raw.prompt_tokens ?? raw.input_tokens,
    completion_tokens:raw.completion_tokens ?? raw.output_tokens,
    cached_input_tokens:raw.cached_input_tokens ?? raw.prompt_tokens_details?.cached_tokens ?? raw.prompt_cache_hit_tokens,
    total_tokens:raw.total_tokens,
  };
  const usage = Object.fromEntries(Object.entries(values).filter(([,n]) => Number.isSafeInteger(n) && n >= 0));
  if (usage.total_tokens == null && usage.prompt_tokens != null && usage.completion_tokens != null)
    usage.total_tokens = usage.prompt_tokens + usage.completion_tokens;
  return Object.keys(usage).length ? usage : null;
}

export function tokenSummary(attempts, side) {
  const field = side === 'input' ? 'prompt_tokens' : 'completion_tokens';
  let measured = 0, estimated = 0, hasMeasured = false, hasEstimate = false, missing = 0;
  for (const a of attempts) {
    if (a.usage?.[field] != null) { measured += a.usage[field]; hasMeasured = true; }
    else if (a.sizes?.[side]) {
      estimated += a.sizes[side].estimatedTokens ?? estimateTokens(a.sizes[side].bytes);
      hasEstimate = true;
    } else missing++;
  }
  return [hasMeasured && measured + ' 实测', hasEstimate && estimated + ' 估算', missing && missing + ' 次未知']
    .filter(Boolean).join(' + ') || '—';
}
export function usageLabel(attempts) {
  const parts = ['输入 ' + tokenSummary(attempts,'input'), '输出 ' + tokenSummary(attempts,'output')];
  for (const [key,label] of [['total_tokens','合计'],['cached_input_tokens','其中缓存输入']]) {
    const values = attempts.map(a => normalizeUsage(a.usage)?.[key]).filter(v => v != null);
    if (values.length) parts.push(label + ' ' + values.reduce((sum,v) => sum+v,0) + ' 实测' +
      (values.length === attempts.length ? '' : '（部分调用）'));
  }
  return parts.join(' / ');
}

