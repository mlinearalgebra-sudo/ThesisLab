import {linkedItem,upgradePrecheckedRun} from './backup.mjs';
import { reviewHistory } from './validate.mjs';
import { validItem } from './knowledge.mjs';
import { validAssumption, validOverride } from './assumptions.mjs';

const STORES = ['runs', 'items', 'assumptions', 'overrides'];
// Keep the v3 stores. Enrich legacy snapshots while their submitted source is available.
function migrateItems(tx, verify, onError, afterItems) {
  const origins = new Set();
  const rows = tx.objectStore('items').openCursor();
  rows.onsuccess = () => {
    const cursor = rows.result;
    if (!cursor) { afterItems?.(); return; }
    const item = cursor.value;
    function advance(row) {
      if (row.sourceAttempt !== undefined) {
        const key = JSON.stringify([row.runId,row.sourceAttempt,row.index]);
        if (origins.has(key)) {
          onError?.(Error('重复收藏来源，整批恢复已取消'));
          tx.abort();
          return;
        }
        origins.add(key);
      }
      cursor.continue();
    }
    if (item.evidence && !afterItems && !verify?.(item)) { advance(item); return; }
    const source = tx.objectStore('runs').get(item.runId);
    source.onsuccess = () => {
      try {
        if (!validItem(item)) throw Error('收藏或观察记录不完整');
        const run = source.result;
        const upgraded = linkedItem(item,run);
        if (upgraded !== item) cursor.update(upgraded);
        advance(upgraded);
      } catch (error) {
        onError?.(error);
        tx.abort();
      }
    };
  };
}

const db = new Promise((resolve,reject) => {
  const req = indexedDB.open('thesislab-research-experiments',5);
  req.onupgradeneeded = () => {
    for (const name of STORES) {
      if (!req.result.objectStoreNames.contains(name)) req.result.createObjectStore(name,{keyPath:'id'});
    }
    // Authenticate saved candidate ranges against the original checkpoints before upgrading
    // those checkpoints. Both cursor passes share the atomic database upgrade transaction.
    const tx = req.transaction;
    migrateItems(tx,undefined,undefined,()=>{
      const rows = tx.objectStore('runs').openCursor();
      rows.onsuccess = ()=>{
        const cursor = rows.result;
        if (!cursor) return;
        const stored = cursor.value;
        const upgraded = upgradePrecheckedRun(stored);
        if (stored !== upgraded) cursor.update(upgraded);
        cursor.continue();
      };
    });
  };
  req.onblocked = () => document.dispatchEvent(new Event('storageupgradeblocked'));
  req.onsuccess = () => {
    req.result.onversionchange = () => req.result.close();
    resolve(req.result);
  };
  req.onerror = () => reject(req.error);
});
async function access(name, mode, operation) {
  const tx = (await db).transaction(name,mode);
  const req = operation(tx.objectStore(name));
  return new Promise((resolve,reject) => {
    tx.oncomplete = () => resolve(req.result);
    tx.onabort = () => reject(tx.error || Error('本机存储失败'));
  });
}
export const save = run => access('runs','readwrite', store => store.put(run));
export const get = id => access('runs','readonly', store => store.get(id)).then(run=>reviewHistory(run,true));
export const remove = id => access('runs','readwrite', store => store.delete(id));
export const all = () => access('runs','readonly', store => store.getAll()).then(rows=>rows.map(r=>reviewHistory(r,true)));
export const runIds = () => access('runs','readonly', store => store.getAllKeys());
export const allItems = () => access('items','readonly', store => store.getAll());
export const allAssumptions = () => access('assumptions','readonly', store => store.getAll());
export const allOverrides = () => access('overrides','readonly', store => store.getAll());
export const removeOverride = id => access('overrides','readwrite', store => store.delete(id));

export async function updateItem(id, change) {
  const tx = (await db).transaction('items','readwrite');
  const store = tx.objectStore('items');
  const req = store.get(id);
  let problem, result;
  return new Promise((resolve,reject) => {
    tx.oncomplete = () => resolve(result);
    tx.onabort = () => reject(problem || tx.error || Error('观点保存失败'));
    req.onsuccess = () => {
      try {
        result = change(req.result);
        if (!validItem(result) || result.id !== id) throw Error('观点或观察记录不完整');
        store.put(result);
      } catch (error) { problem = error; tx.abort(); }
    };
  });
}

export async function updateAssumption(id, change) {
  const tx = (await db).transaction('assumptions','readwrite');
  const store = tx.objectStore('assumptions');
  const req = store.get(id);
  let problem, result;
  return new Promise((resolve,reject) => {
    tx.oncomplete = () => resolve(result);
    tx.onabort = () => reject(problem || tx.error || Error('假设保存失败'));
    req.onsuccess = () => {
      try {
        result = change(req.result);
        if (!validAssumption(result) || result.id !== id) throw Error('个人假设内容不完整');
        store.put(result);
      } catch (error) { problem = error; tx.abort(); }
    };
  });
}

export async function saveOverrideWithOptionalAssumption(override, newAssumption = null) {
  if (newAssumption && !validAssumption(newAssumption)) throw Error('个人假设内容不完整');
  if (!validOverride(override)) throw Error('节点覆写记录不完整');
  const tx = (await db).transaction(['assumptions','overrides'],'readwrite');
  if (newAssumption) tx.objectStore('assumptions').put(newAssumption);
  tx.objectStore('overrides').put(override);
  return new Promise((resolve,reject) => {
    tx.oncomplete = () => resolve({override, assumption: newAssumption});
    tx.onabort = () => reject(tx.error || Error('节点覆写保存失败'));
  });
}

export async function snapshot() {
  const tx = (await db).transaction(STORES);
  const runs = tx.objectStore('runs').getAll();
  const items = tx.objectStore('items').getAll();
  const assumptions = tx.objectStore('assumptions').getAll();
  const overrides = tx.objectStore('overrides').getAll();
  return new Promise((resolve,reject) => {
    tx.oncomplete = () => resolve([runs.result,items.result,assumptions.result,overrides.result]);
    tx.onabort = () => reject(tx.error || Error('备份读取失败'));
  });
}
export async function restore(runs, equal, items = [], assumptions = [], overrides = []) {
  const tx = (await db).transaction(STORES,'readwrite');
  let conflict, remaining = STORES.length;
  const incomingRuns = new Map(runs.map(r=>[r.id,r]));
  function rejectConflict(error) { conflict=error; tx.abort(); }
  return new Promise((resolve,reject) => {
    tx.oncomplete = resolve;
    tx.onabort = () => reject(conflict || tx.error || Error('恢复失败'));
    for (const [name, incoming] of [['runs',runs],['items',items],['assumptions',assumptions],['overrides',overrides]]) {
      const store = tx.objectStore(name);
      const req = store.getAll();
      req.onsuccess = () => {
        if (conflict) return;
        const existing = new Map(req.result.map(r=>[r.id,r]));
        for (const row of incoming) {
          if (existing.has(row.id) && !equal(existing.get(row.id),row)) {
            const error=Error('同一 ID 已有不同历史记录，整批恢复已取消');
            if (name!=='items') { rejectConflict(error); return; }
            // A collection-only transfer may meet its source run for the first time
            // here. Compare equivalent verified snapshots inside the same transaction.
            const stored=existing.get(row.id), source=tx.objectStore('runs').get(row.runId);
            source.onsuccess=()=>{
              if (conflict) return;
              try {
                const run=incomingRuns.get(row.runId) ?? source.result;
                if (!run || !equal(linkedItem(stored,run),linkedItem(row,run))) rejectConflict(error);
              } catch (err) { rejectConflict(err); }
            };
          }
          if (!existing.has(row.id)) store.add(row);
        }
        if (!--remaining) {
          const runIds = new Set(runs.map(r=>r.id)), itemIds = new Set(items.map(i=>i.id));
          migrateItems(tx,i=>runIds.has(i.runId) || itemIds.has(i.id), error=>{ conflict=error; });
        }
      };
    }
  });
}
