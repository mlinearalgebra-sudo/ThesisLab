import {unmatchedLabel} from './citations.mjs';
import {h, fmtDate} from './dom.mjs';
import {candidateTypes} from './labels.mjs';
import {localDate, makeItem, reviewStates} from './knowledge.mjs';
import {allItems, runIds, updateItem} from './storage.mjs';

const el = id => document.getElementById(id);
const last = item => item?.reviews.at(-1);
const button = (label, action, style = 'btn-ghost') => h('button.' + style + '.btn-sm', {type:'button', onclick:action}, label);
const field = (label, input) => h('label.field', null, h('span',null,label), input);

export function setupLibrary(openSource, onSwitchView) {
  let items = new Map();
  let sources = new Set();
  const channel = typeof BroadcastChannel === 'function' ? new BroadcastChannel('thesislab-knowledge') : null;
  function buttons(container, source) {
    const item = items.get(source.id) ?? [...items.values()].find(i=>
      i.runId===source.runId && i.index===source.index && i.sourceAttempt===source.sourceAttempt);
    const status = h('span.fine', {role:'status'});
    const collect = async () => {
      try {
        await saveItem(source.id, current => current || source);
        status.textContent = '已收藏';
      } catch (error) { status.textContent = error.message; }
    };
    container.replaceChildren(item ? button(item.archived ? '已归档 · 查看' : '已收藏 · 查看', () => showItem(item)) : button('收藏', collect));
    if (!item?.archived) container.append(button(last(item) ? '追加观察' : '开始跟踪',
      () => reviewForm(item || source), 'btn-gold-outline'));
    container.append(status);
  }
  function candidateActions(run, candidate, index) {
    const source = makeItem(run, index, candidate);
    const container = h('div.item-actions');
    container.refresh = () => buttons(container,source);
    container.refresh();
    return container;
  }
  async function refresh() {
    const [rows,ids] = await Promise.all([allItems(),runIds()]);
    items = new Map(rows.map(item=>[item.id,item]));
    sources = new Set(ids);
    const today = localDate();
    const due = [...items.values()].filter(item => !item.archived && last(item)?.due && last(item).due <= today).length;
    el('libraryView').textContent = due ? '收藏与跟踪 · '+due+' 项待复核' : '收藏与跟踪';
    el('result').querySelectorAll('.item-actions').forEach(box => box.refresh());
    if (!el('library').hidden) list();
  }
  async function changed() {
    await refresh();
    channel?.postMessage('changed');
  }
  async function saveItem(id, transform) {
    await updateItem(id,transform);
    await changed();
  }
  if (channel) channel.onmessage = () => refresh().catch(error => { el('libraryStatus').textContent = error.message; });

  function switchView(library) {
    if (onSwitchView) {
      onSwitchView(library ? 'library' : 'audit');
      return;
    }
    el('library').hidden = !library;
    el('workspace').hidden = library;
    el('auditView').setAttribute('aria-pressed',String(!library));
    el('libraryView').setAttribute('aria-pressed',String(library));
    window.scrollTo(0,0);
  }
  function showItem(item) {
    el('libraryFilter').value = item.archived ? 'archived' : 'active';
    switchView(true);
    list();
    const card = document.getElementById('item-' + item.id);
    card?.focus({preventScroll:true});
    card?.scrollIntoView({block:'start'});
  }
  if (!onSwitchView) {
    el('auditView').onclick = () => switchView(false);
    el('libraryView').onclick = async () => {
      switchView(true);
      try { await refresh(); } catch (error) { el('libraryStatus').textContent = error.message; }
    };
  }
  el('libraryFilter').onchange = list;

  function reviewForm(source) {
    const current = items.get(source.id);
    const previous = last(current);
    const watch = h('textarea',{required:true,rows:2,placeholder:'哪种新证据会改变你的判断？'},previous?.watch || '');
    const due = h('input',{type:'date',value:previous?.due || ''});
    const date = h('input',{type:'date',required:true,value:localDate()});
    const note = h('textarea',{rows:2,required:!!previous});
    const evidence = h('input',{type:'text',placeholder:'公告、研报页码或观察出处'});
    const state = h('select',null,reviewStates.map(s=>h('option',{value:s},s)));
    state.value = previous?.state || '观察中';
    const feedback = h('p.form-error',{role:'status'});
    const submit = h('button.btn-gold',{type:'submit'},previous ? '保存观察' : '保存跟踪');
    const form = h('form',null,
      h('h2',null,previous ? '追加观察' : '开始跟踪'),h('p.watch-claim',null,source.candidate.claim),
      field('观察什么',watch),
      h('div.field-row',null,field('观察日期',date),field('当前判断',state)),
      field(previous ? '这次观察到了什么' : '我的初始判断（选填）',note),
      field('证据来源（选填）',evidence), field('下次复核日期（选填）',due),
      feedback,h('div.item-actions',null,submit,button('取消',()=>dialog.close())));
    const dialog = h('dialog.watch-dialog',{'aria-label':previous ? '追加观察' : '开始跟踪'},form);
    dialog.onclose = () => dialog.remove();
    form.onsubmit = async event => {
      event.preventDefault();
      submit.disabled = true;
      try {
        const entry = {id:crypto.randomUUID(),createdAt:new Date().toISOString(),date:date.value,
          state:state.value,watch:watch.value.trim(),due:due.value,note:note.value.trim(),evidence:evidence.value.trim()};
        if (!entry.watch || (previous && !entry.note)) throw Error('请填写观察条件和本次观察内容。');
        await saveItem(source.id, stored => {
          const item = stored || source;
          if (item.archived || last(item)?.id !== previous?.id) throw Error('这条观点已在其他页面更新，请重新打开。');
          return {...item,reviews:[...item.reviews,entry]};
        });
        dialog.close();
      } catch (error) { feedback.textContent = error.message; }
      finally { submit.disabled = false; }
    };
    document.body.append(dialog);
    dialog.showModal();
  }
  function card(item) {
    const c = item.candidate, recent = last(item);
    async function openQuote(path) {
      try {
        const record = item.evidence?.find(e=>e.path==='candidates['+item.index+'].'+path);
        await openSource(item,record);
      } catch (error) { el('libraryStatus').textContent = error.message; }
    }
    const history = item.reviews.slice().reverse().map(review => h('li.review-row',null,
      h('b',null,review.date + ' · ' + review.state),h('p',null,review.note || '开始跟踪'),
      h('small',null,'观察条件 · ' + review.watch),
      review.evidence ? h('small',null,'证据 · ' + review.evidence) : null,
      review.due ? h('small',null,'下次复核 · ' + review.due) : null));
    const archive = button(item.archived ? '恢复条目' : '归档', async () => {
      try {
        await saveItem(item.id, stored => ({...stored,archived:!item.archived}));
        el('libraryStatus').textContent = item.archived ? '条目已恢复。' : '条目已归档，可在“已归档”中找回。';
      } catch (error) { el('libraryStatus').textContent = error.message; }
    });
    return h('article.rcard.library-card',{id:'item-'+item.id,tabindex:-1},
      h('div.lib-tags',null,h('span.ktype-tag',null,candidateTypes[c.type]),
        h('span',null,item.sample ? '离线示例' : null),h('b',null,item.archived ? '已归档' : recent?.state || '已收藏')),
      h('h3',null,c.claim), h('p.fine',null,item.title + ' · 审核于 ' + fmtDate(item.runDate,true) +
        (item.sourceAttempt===undefined ? '' : ' · 审核记录第 '+(item.sourceAttempt+1)+' 次调用')),
      recent ? h('div.watch-plan',null,h('b',null,'观察条件'),h('p',null,recent.watch),
        recent.note ? h('p',null,'最近判断 · ' + recent.note) : null,
        recent.due ? h('span',null,(recent.due <= localDate() ? '待复核 · ' : '下次复核 · ') + recent.due) : null) : null,
      item.evidence?.some(e=>e.reason) ? h('strong.quote-warning',null,unmatchedLabel) : null,
      h('details',null,h('summary',null,'查看来源与条件'),
        item.quoteStart === null ? h('p.quote-warning',null,unmatchedLabel) : h('p.fine',null,(item.page ? '第 '+item.page+' 页 · ' : '')+'正文位置 '+item.quoteStart+'–'+(item.quoteEnd ?? item.quoteStart+c.quote.length)),
        h('blockquote',null,c.quote),
        item.readSummary ? h('p.fine',null,item.readSummary) : null,
        c.conditions.map((q,j)=>item.evidence?.[j+1]?.reason
          ? h('p.quote-warning',null,unmatchedLabel+' · '+q) : h('p',null,'作者明示条件 · '+q,
            sources.has(item.runId) ? button('定位条件 '+(j+1),()=>openQuote('conditions['+j+']')) : null)),
        c.inferences.length ? h('p',null,'模型补充 · '+c.inferences.join(' / ')) : null,
        sources.has(item.runId) ? button('回到审核原文',()=>openQuote('quote')) : null),
      recent ? h('details',null,h('summary',null,'观察记录（'+history.length+'）'),h('ol',null,history)) : null,
      h('div.item-actions',null,item.archived ? null : button(recent ? '追加观察' : '开始跟踪',()=>reviewForm(item),'btn-gold-outline'),archive));
  }
  function list() {
    const filter = el('libraryFilter').value;
    const visible = [...items.values()].filter(item => {
      if (filter === 'archived') return item.archived;
      if (item.archived) return false;
      if (filter === 'due') return last(item)?.due && last(item).due <= localDate();
      return filter === 'active' || (filter === 'tracked' ? !!last(item) : !last(item));
    });
    visible.sort((a,b)=>(last(a)?.due || '9999').localeCompare(last(b)?.due || '9999') || b.savedAt.localeCompare(a.savedAt));
    el('libraryList').replaceChildren(...visible.map(card));
    if (!visible.length) el('libraryList').append(h('p.empty',null,filter === 'active'
      ? '还没有条目。打开审核结果，在观点或方法旁选择“收藏”或“开始跟踪”。' : '这个列表暂时没有条目。'));
  }
  return {candidateActions,refresh,changed};
}
