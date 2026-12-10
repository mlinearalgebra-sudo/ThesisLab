// Offsets are indexes into the submitted JS string (UTF-16), never into OCR or normalized text.
const spaces = /[ \t\r\n\u00a0\u3000]/;
const word = /[A-Za-z0-9_]/;
const punctuation = {'．':'.','＋':'+','－':'-','／':'/','［':'[','］':']','％':'%','：':':','；':';','，':',','（':'(','）':')','？':'?','！':'!','“':'"','”':'"','‘':"'",'’':"'"};
// Numeric units and Chinese numerals must survive even when they repeat in a margin or column.
const quantityGlyph = /^[〇零一二两三四五六七八九十百千万亿兆元角分股手吨克升米斤倍成年月日季点张套桶磅亩瓦焦度秒时人辆户件笔台箱级期周天岁个美港欧圆厘毫基]$/u;
const pageLine = /^【第[ \t]*(\d+)[ \t]*页】[ \t]*\r?$/gm;

function fold(text, gaps = [], withOffsets = false) {
  const offsets = withOffsets ? new Uint32Array(text.length) : null;
  const chars = [];
  let i = 0, g = 0;
  while (i < text.length) {
    const start = i;
    if (i === gaps[g]?.start || spaces.test(text[i])) {
      while (i < text.length) {
        if (i === gaps[g]?.start) i = gaps[g++].end;
        else if (spaces.test(text[i])) i++;
        else break;
      }
      if (!(word.test(text.charAt(start-1)) && word.test(text.charAt(i)))) continue;
      if (offsets) offsets[chars.length] = start;
      chars.push(' ');
    } else {
      if (offsets) offsets[chars.length] = i;
      chars.push(punctuation[text[i]] ?? text[i]);
      i++;
    }
  }
  return {text:chars.join(''), offsets};
}

// Reflow can discard geometry. Require a recurring margin signature and substantive
// prose anchors. Without indentation, require two different isolated glyphs recurring in
// the same order within the page. Never infer noise from the identity of a glyph alone.
function noiseGaps(report, pageAt) {
  const candidates = [], byPage = new Map(), witnesses = new Map();
  const pattern = /^([ \t\u3000]*)(\p{Script=Han})[ \t]*\r?$/gmu;
  for (const m of report.matchAll(pattern)) {
    if (quantityGlyph.test(m[2])) continue;
    const left = report.slice(Math.max(0,m.index-48),m.index);
    const right = report.slice(m.index+m[0].length,m.index+m[0].length+48);
    if (!/\p{Script=Han}{4}\r?\n$/u.test(left) || !/^\n\p{Script=Han}{4}/u.test(right)) continue;
    const page = pageAt(m.index);
    if (!page) continue;
    const candidate = {key:m[1]+m[2], glyph:m[2], indent:m[1].length,
      start:m.index,end:m.index+m[0].length, signatures:[]};
    if (!byPage.has(page)) byPage.set(page,[]);
    byPage.get(page).push(candidate);
    candidates.push(candidate);
  }
  function record(c,key,page) {
    c.signatures.push(key);
    if (!witnesses.has(key)) witnesses.set(key,new Set());
    witnesses.get(key).add(page);
  }
  for (const [page,group] of byPage) {
    group.forEach((c,i)=>{
      if (c.indent>=2) record(c,'indent/'+c.key,page);
      const next=group[i+1];
      if (next && next.glyph !== c.glyph && next.start-c.end<800) {
        const pair='pair/'+c.key+'/'+next.key;
        record(c,pair,page);
        record(next,pair,page);
      }
    });
  }
  return candidates.filter(c=>c.signatures.some(key=>witnesses.get(key).size>=2));
}

function splitsTokenV1(text,start,end) {
  const prev=text.charAt(start-1), next=text.charAt(end);
  const first=text[start], last=text[end-1];
  if (word.test(first) && word.test(prev) || word.test(last) && word.test(next)) return true;
  if (/\d/.test(first)) {
    let before=start-1;
    while (before>=0 && spaces.test(text[before])) before--;
    if (/[+＋−－-]/.test(text.charAt(before)) || (/[.．]/.test(prev) && /\d/.test(text.charAt(start-2)))) return true;
  }
  if (!/\d/.test(last)) return false;
  let after=end;
  while (after<text.length && spaces.test(text[after])) after++;
  return /[.．]/.test(next) && /\d/.test(text.charAt(end+1)) || /[%％]/.test(text.charAt(after));
}

// Only numeric rows in a block carrying an explicit accounting legend inherit the sign.
// Headings, prose, paragraph breaks and page markers end the block. A trailing note can
// describe the rows immediately above it as well as a leading note describes rows below.
function accountingBlocks(report) {
  if (!/括\s*号|[（(]\s*[)）]|parenthes[ei]s/i.test(report)) return [];
  const bracket = '(?:[圆小]?括号|[（(]\\s*[）)])';
  const negative = '负(?:数|值|金额)';
  const legends = [
    new RegExp(bracket+'(?:内|中)?的?(?:数字|金额|数值)?(?:均|皆)?(?:为|是|表示|代表|列示为|记为|[=＝])'+negative,'u'),
    new RegExp(negative+'(?:均|皆)?(?:以|用|采用|使用)'+bracket+'(?:表示|列示|标示|标注)','u'),
    new RegExp('(?:用|以)'+bracket+'(?:表示|列示)(?:的(?:数字|金额|数值)(?:为|是))?'+negative,'u'),
    /negative (?:amounts|numbers|values) (?:are )?(?:shown|presented|denoted|displayed) in parentheses|(?:amounts|numbers|values) in parentheses are negative|parentheses (?:indicate|denote|represent) negative (?:amounts|numbers|values)/iu,
  ];
  const blocks = [];
  let start = 0, end = 0, signed = false, lastWasLegend = false, blank = false;
  function finish() {
    if (signed) blocks.push({start,end});
    signed = false;
    start = end;
  }
  for (const line of report.matchAll(/[^\r\n]+|\r?\n[ \t\u3000]*\r?\n/g)) {
    const value = line[0].trim();
    if (!value) { blank = true; continue; }
    const note = value.split(/[。；;!?！？]/u).some(clause=>{
      const compact = clause.replace(/[ \t\u3000]+(?=[\p{Script=Han}])/gu,'');
      return !/不适用|并非|不是|不采用|未采用|不表示|不以|不用|未用|假设|如果|假如|not\s+(?:applicable|used)/iu.test(compact) &&
        legends.some(pattern=>pattern.test(compact));
    });
    const heading = /^【第\s*\d+\s*页】|^附?表\s*[0-9０-９一二三四五六七八九十]+[：:、\s]/u.test(value);
    // A label on its own line can immediately precede a numeric cell. Across a
    // blank line require a cell, column spacing, or a period-labelled numeric row.
    const next = report.slice(line.index+line[0].length,line.index+line[0].length+80);
    const splitLabel = value.length<=32 && !/[。！？；：:]/u.test(value) &&
      /^\r?\n[ \t]*[（(]\s*[+＋−－¥￥$0-9０-９-]/u.test(next);
    const row = splitLabel || /[0-9０-９\t|]|[（(]$|^[）)]/u.test(value);
    const cell = /(?:^|[\s|])[（(]\s*[+＋−－¥￥$0-9０-９-]|[\t|].*[0-9０-９]|^(?:本期|上期|期末|期初|当期|前期).*[0-9０-９]/u.test(value);
    if (blank && !lastWasLegend && !note && !(signed && (cell || splitLabel))) { finish(); start = line.index; }
    if (!note && (!row || heading)) { finish(); start = line.index+line[0].length; }
    blank = false;
    end = line.index+line[0].length;
    signed ||= note;
    lastWasLegend = note;
  }
  finish();
  return blocks;
}

// Mark interior UTF-16 boundaries of complete quantities once per report. A grouping
// comma needs a 1–3 digit head and three-digit groups; ordinary list commas stay separate.
function quantityBoundaries(report, revision) {
  const digit = '[0-9０-９]';
  const gap = '(?:[ \\t\\r\\n\\u00a0\\u3000]|\\n【第[ \\t]*[0-9]+[ \\t]*页】[ \\t]*\\r?\\n)*';
  const group = gap+'[,，]'+gap+digit+'{3}(?!'+digit+')';
  const whole = '(?:'+digit+'{1,3}(?:'+group+')+|'+digit+'+)';
  const fraction = '[.．]'+gap+digit+'+';
  const number = '(?:'+whole+'(?:'+gap+fraction+')?|'+fraction+')';
  const sign = '(?:[+＋−－-]'+gap+')?';
  const currencyCode = '(?<![A-Za-z])(?:CNY|RMB|USD|HKD|EUR)(?![A-Za-z])';
  const currency = '(?:[¥￥$＄€£]|'+currencyCode+'|人民币|美元|港元|欧元|英镑)';
  const prefix = '(?:'+sign+currency+gap+sign+'|'+sign+')';
  const scale = '(?:百万|千万|万亿|十亿|[千百亿万兆])';
  const unit = '(?:个百分点|百分点|基点|元人民币|人民币元?|美元|港元|港币|欧元|日元|英镑|股份|公斤|千克|公里|千米|千升|毫升|千瓦时|千瓦|平方米|立方米|小时|个月|[元股份吨克升米倍手桶件辆户台人笔张套箱个家磅亩瓦度秒年季周日天%％‰]|(?:CNY|RMB|USD|HKD|EUR|bps?)(?![A-Za-z]))';
  const suffix = '(?:'+scale+'(?:'+gap+unit+')?|'+unit+')(?:'+gap+'[/／]'+gap+unit+')?';
  const pattern = new RegExp(prefix+number+'(?:'+gap+suffix+')?', 'giu');
  const outsideUnit = new RegExp(gap+suffix,'iyu');
  const inside = new Uint8Array(report.length+1);
  const blocks = revision >= 3 ? accountingBlocks(report) : [];
  let block = 0;
  for (const m of report.matchAll(pattern)) {
    let start = m.index, end = start+m[0].length;
    while (block < blocks.length && blocks[block].end <= start) block++;
    if (blocks[block] && blocks[block].start <= start) {
      let left=start-1, right=end;
      while (left>=0 && spaces.test(report[left])) left--;
      while (right<report.length && spaces.test(report[right])) right++;
      if (/[（(]/u.test(report.charAt(left)) && /[）)]/u.test(report.charAt(right))) {
        start=left;
        end=right+1;
        outsideUnit.lastIndex=end;
        if (outsideUnit.test(report)) end=outsideUnit.lastIndex;
      }
    }
    inside.fill(1,start+1,end);
  }
  return inside;
}

export const precheckVersion = 3;
export function citationLocator(report, revision = precheckVersion, imageCount = 0) {
  const pages = [...report.matchAll(pageLine)].map(m=>({start:m.index,end:m.index+m[0].length,page:Number(m[1])}));
  function markerAt(i) {
    let lo=0, hi=pages.length;
    while (lo<hi) {
      const mid = (lo+hi) >>> 1;
      if (pages[mid].start<=i) lo=mid+1; else hi=mid;
    }
    return pages[lo-1];
  }
  const pageAt = i => markerAt(i)?.page ?? null;
  const cache = new Map();
  let layout, joined, gaps, insideQuantity;
  function locate(modelQuote, requestedPage) {
    if (typeof modelQuote !== 'string' || !modelQuote.trim()) return {reason:'引文为空'};
    if (imageCount > 0) {
      const imgMatch = modelQuote.trim().match(/^【图[ \t]*(\d+)[ \t]*】\s*([\s\S]+)$/u);
      if (imgMatch) {
        const idx = Number(imgMatch[1]);
        if (idx >= 1 && idx <= imageCount && imgMatch[2].trim()) {
          return {imageIndex: idx - 1, imageLabel: '图' + idx, start: 0, end: 0, pageStart: null, pageEnd: null,
            crossPage: false, repaired: false, repairType: 'image'};
        }
        return {reason: '引用的图片编号超出附带图片数量'};
      }
    }
    const hint = modelQuote.match(/^【第[ \t]*(\d+)[ \t]*页】\s*(?=\S)/u);
    const quote = hint ? modelQuote.slice(hint[0].length) : modelQuote;
    const page = requestedPage ?? (hint ? Number(hint[1]) : null);
    function search(haystack, needle, offsets, type) {
      if (!needle) return null;
      let first, firstMarker;
      for (let pos=haystack.indexOf(needle); pos>=0; pos=haystack.indexOf(needle,pos+1)) {
        const start = offsets ? offsets[pos] : pos;
        const end = offsets ? offsets[pos+needle.length-1]+1 : pos+needle.length;
        if (revision === 1) {
          if (splitsTokenV1(report,start,end)) continue;
        } else {
          insideQuantity ??= quantityBoundaries(report,revision);
          if (insideQuantity[start] || insideQuantity[end] ||
              (word.test(report.charAt(start-1)) && word.test(report[start])) ||
              (word.test(report[end-1]) && word.test(report.charAt(end)))) continue;
        }
        const marker = markerAt(start), pageStart = marker?.page ?? null, pageEnd = pageAt(end-1);
        if (marker && start<marker.end) continue;
        if (page != null && page !== pageStart) continue;
        if (first && firstMarker===marker) continue;
        let repairType = type;
        if (type === 'boundary') {
          const seams = gaps.filter(g=>g.start>=start && g.end<=end);
          if (!seams.length) continue;
          // Each removed seam needs local anchors. Never join distinct documents or sentences.
          if (seams.some(g => {
            const left=report.slice(start,g.start).trimEnd(), right=report.slice(g.end,end).trimStart();
            return left.length < (g.key ? 4 : 2) || right.length < (g.key ? 4 : 2) ||
              /[。！？；.!?;…]$/.test(left) || (g.page && pageAt(g.start-1) !== g.page-1);
          })) continue;
          repairType = seams.some(g=>g.key) ? 'isolated-line' : 'page-break';
        }
        if (first) return {reason:'引文在多页重复，缺少可核验的唯一页码'};
        firstMarker=marker;
        first = {start,end,pageStart,pageEnd,crossPage:pageStart !== pageEnd,
          repaired:repairType !== 'exact',repairType};
        if (!pages.length) break;
      }
      return first;
    }
    const exact = search(report,quote,null,'exact');
    if (exact) return exact;
    layout ??= fold(report,[],true);
    const needle = fold(quote.trim()).text;
    const aligned = search(layout.text,needle,layout.offsets,'layout');
    if (aligned) return aligned;
    if (!joined) {
      gaps = [...pages, ...noiseGaps(report,pageAt)].sort((a,b)=>a.start-b.start);
      joined = gaps.length ? fold(report,gaps,true) : layout;
    }
    return search(joined.text,needle,joined.offsets,'boundary') ?? {reason:'引文无法在提交正文中逐字定位'};
  }
  return (q,page) => {
    const key = JSON.stringify([q,page]);
    if (!cache.has(key)) cache.set(key,locate(q,page));
    return cache.get(key);
  };
}

export const unmatchedLabel = '⚠ 未精确匹配原文 · 请人工核对';

// Counting never rewrites a field. An observed terminal mark belongs to its source
// position. For an unlocated assertion retain question/exclamation marks, since its
// modality cannot be established from the report.
function evidenceEnd(text,start,end,located) {
  if (end <= start+1) return end;
  let boundary = end;
  const marks = located ? /[。！？!?]/u : /[。]/u;
  while (boundary > start && marks.test(text[boundary-1])) boundary--;
  if (/[.．]/u.test(text[end-1]) && !/[.．]/u.test(text[end-2]) &&
      !/[0-9０-９.．]/u.test(text.charAt(end))) boundary--;
  if (boundary <= start || boundary === end) return end;
  return start + text.slice(start,boundary).trimEnd().length;
}

export function citationCounts(checks,report,revision = precheckVersion) {
  const matched = new Map(), missing = new Set();
  let fields = 0;
  for (const c of checks) {
    for (const l of c.locations) {
      if (l.repairType === 'image') {
        const key = 'img/' + l.imageIndex + '/' + fold(l.quote.trim()).text;
        matched.set(key, false);
        fields++;
        continue;
      }
      const source = report.slice(l.start,l.end);
      const start = l.start + source.length - source.trimStart().length;
      let end = l.start + source.trimEnd().length;
      // Only the counting key loses sentence punctuation. Preserve the original field's
      // verified range. An internal decimal point or an ellipsis is never a terminator here.
      if (revision >= 2) end = evidenceEnd(report,start,end,true);
      const key = start + '/' + end;
      matched.set(key,(matched.get(key) ?? true) && l.repaired);
      fields++;
    }
    for (const l of c.unmatchedQuotes) {
      const value = fold(l.quote.trim()).text;
      missing.add(revision >= 3 ? value.slice(0,evidenceEnd(value,0,value.length,false)) : value);
      fields++;
    }
  }
  const repaired = [...matched.values()].filter(Boolean).length;
  const total = matched.size + missing.size;
  return {total,verified:matched.size,exact:matched.size-repaired,repaired,unmatched:missing.size,duplicates:fields-total};
}

export function setField(object,path,value) {
  const keys = path.match(/[a-zA-Z_]+|\d+/g);
  let node = object;
  for (const key of keys.slice(0,-1)) node=node[key];
  node[keys.at(-1)]=value;
}
