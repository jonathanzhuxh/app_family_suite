/**
 * Shared domain CRUD/sync, local event replay, and encrypted vault domain helpers.
 */
import { nowTimeHm } from './family-ui.js?v=63';
import { readCachedDomainEvents, replayEventsByEntity } from './suite-bootstrap.js?v=63';
import { decryptVaultField, encryptVaultField, isEncryptedField } from './vault-crypto.js?v=63';

const META_KEYS = new Set(['id', 'entity', 'updated_at', 'updated_by', '_source', '_line']);

export function stripEventMeta(row) {
  const clean = {};
  for (const [k, v] of Object.entries(row || {})) {
    if (!META_KEYS.has(k)) clean[k] = v;
  }
  return clean;
}

export function applyEventToList(list, ev, filter = null) {
  if (ev.op === 'delete') return list.filter((x) => x.id !== ev.id);
  const next = { ...ev.data, id: ev.id, updated_at: ev.updated_at, updated_by: ev.updated_by };
  if (filter && !filter(next)) return list.filter((x) => x.id !== ev.id);
  const idx = list.findIndex((x) => x.id === ev.id);
  if (idx < 0) return [...list, next];
  const copy = [...list];
  copy[idx] = next;
  return copy;
}

export function setFormBusy(formOrBtn, busy) {
  if (!formOrBtn) return;
  const targets = formOrBtn.matches?.('button,input,select,textarea')
    ? [formOrBtn]
    : [...formOrBtn.querySelectorAll('button, input, select, textarea')];
  for (const node of targets) node.disabled = Boolean(busy);
}

export function createDomainController({
  getCtx,
  dirPrefix,
  shardPrefix,
  entity,
  label,
  toast,
  onSyncSuccess,
  onWriteSuccess,
}) {
  let inflight = false;

  async function syncRemote(silent = false) {
    const ctx = getCtx();
    if (!ctx) return false;
    const { store, setSyncStatus, hasToken } = ctx;
    if (!hasToken) {
      setSyncStatus('idle', '未连接同步令牌');
      if (!silent) toast('尚未配置同步令牌，请前往系统管理「数据同步」配置', true);
      return false;
    }
    setSyncStatus('syncing', '同步中…');
    try {
      let flushed = 0;
      if (typeof store.flushOutbox === 'function') {
        const flushRes = await store.flushOutbox();
        flushed = flushRes?.flushed || 0;
        if (flushRes?.error) throw flushRes.error;
      }
      const evs = await store.loadDomainShards(dirPrefix);
      await onSyncSuccess(evs);
      setSyncStatus('ok', `已同步 ${nowTimeHm()}`);
      if (flushed > 0) {
        toast(`${label}已同步（含 ${flushed} 条离线记录）`);
      } else if (!silent) {
        toast(`${label}已同步`);
      }
      return true;
    } catch (err) {
      setSyncStatus('error', '同步失败');
      if (!silent) toast(err?.message || '同步失败，请稍后重试', true);
      return false;
    }
  }

  async function writeShard(events, busyTarget, message, onOk, okToast) {
    if (inflight) return false;
    const ctx = getCtx();
    if (!ctx) return false;
    if (!ctx.hasToken) {
      toast('尚未配置同步令牌，无法保存更改，请前往「数据同步」设置', true);
      return false;
    }
    inflight = true;
    setFormBusy(busyTarget, true);
    ctx.setSyncStatus('syncing', '保存中…');
    try {
      const res = await ctx.store.upsertShardEvents(`${dirPrefix}/${shardPrefix}.${ctx.member}.jsonl`, events, message);
      await onOk();
      if (res?.queued) {
        ctx.setSyncStatus('idle', `待同步 ${res.pendingCount} 条`);
        toast('离线已暂存本地，联网后自动同步');
      } else {
        ctx.setSyncStatus('ok', `已保存 ${nowTimeHm()}`);
        if (okToast) toast(okToast);
      }
      return true;
    } catch (err) {
      ctx.setSyncStatus('error', '保存失败');
      toast(err?.message || '保存失败，请重试', true);
      return false;
    } finally {
      inflight = false;
      setFormBusy(busyTarget, false);
    }
  }

  function saveEvent(id, data, { op = 'upsert', busyTarget = null, silentToast = false } = {}) {
    const ctx = getCtx();
    if (!ctx) return Promise.resolve(false);
    const ev = {
      entity,
      id,
      op,
      updated_at: new Date().toISOString(),
      updated_by: ctx.member,
      data: op === 'delete' ? {} : stripEventMeta(data),
    };
    return writeShard(
      [ev],
      busyTarget,
      `chore(${shardPrefix}): ${op} ${id}`,
      () => onWriteSuccess(ev),
      silentToast ? '' : (op === 'delete' ? '已删除' : '已保存'),
    );
  }

  function saveBatch(items, { busyTarget = null, message = `chore(${shardPrefix}): batch upsert`, toastText = '已批量保存' } = {}) {
    const ctx = getCtx();
    if (!ctx) return Promise.resolve(false);
    if (!items.length) return Promise.resolve(true);
    const now = new Date().toISOString();
    const events = items.map((item) => ({
      entity: item.entity || entity,
      id: item.id,
      op: item.op || 'upsert',
      updated_at: now,
      updated_by: ctx.member,
      data: item.op === 'delete' ? {} : stripEventMeta(item.data),
    }));
    return writeShard(
      events,
      busyTarget,
      message,
      async () => {
        for (const ev of events) await onWriteSuccess(ev);
      },
      toastText,
    );
  }

  return { syncRemote, saveEvent, saveBatch };
}

export function createVaultDomain({
  getCtx,
  itemFilter,
  label,
  toast,
  onRender,
  onDelete = null,
  legacyToast = (n) => `已加密保护 ${n} 条记录`,
  buildLegacyData,
}) {
  const vaultState = { items: [], decryptedMap: new Map() };

  async function refreshDecrypted() {
    const key = getCtx()?.vaultFieldKey || null;
    const map = new Map();
    for (const it of vaultState.items) {
      map.set(it.id, it.identifier ? await decryptVaultField(key, it.identifier) : { plaintext: '', encrypted: false });
    }
    vaultState.decryptedMap = map;
  }

  const domain = createDomainController({
    getCtx,
    dirPrefix: 'modules/vault/events',
    shardPrefix: 'vault',
    entity: 'vault_item',
    label,
    toast,
    onSyncSuccess: async (evs) => {
      vaultState.items = replayEventsByEntity(evs, 'vault_item').filter(itemFilter);
      await refreshDecrypted();
      onRender();
    },
    onWriteSuccess: async (ev) => {
      if (ev.op === 'delete') {
        vaultState.decryptedMap.delete(ev.id);
        onDelete?.(ev.id);
      }
      vaultState.items = applyEventToList(vaultState.items, ev, itemFilter);
      await refreshDecrypted();
      onRender();
    },
  });

  async function encryptLegacyItems(busyTarget) {
    const ctx = getCtx();
    if (!ctx?.vaultFieldKey) { toast('加密密钥未就绪，请重新登录', true); return; }
    const targets = vaultState.items.filter((it) => it.identifier && !isEncryptedField(it.identifier));
    if (!targets.length) return;
    const batch = [];
    for (const it of targets) {
      const encryptedId = await encryptVaultField(ctx.vaultFieldKey, it.identifier);
      batch.push({ id: it.id, data: buildLegacyData(it, encryptedId, ctx.member) });
    }
    await domain.saveBatch(batch, {
      busyTarget,
      message: `chore(vault): encrypt ${batch.length} legacy item(s)`,
      toastText: legacyToast(batch.length),
    });
  }

  async function loadInitial() {
    const cached = await readCachedDomainEvents(getCtx().store, 'modules/vault/events');
    vaultState.items = replayEventsByEntity(cached, 'vault_item').filter(itemFilter);
    await refreshDecrypted();
    onRender();
    await domain.syncRemote(cached.length > 0);
  }

  return {
    vaultState,
    saveEvent: domain.saveEvent,
    syncRemote: domain.syncRemote,
    encryptLegacyItems,
    loadInitial,
    clearSensitive: () => vaultState.decryptedMap.clear(),
  };
}
