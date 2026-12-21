/**
 * Shared domain CRUD/sync helper for Family Suite modules.
 * Eliminates duplicated sync/upsert boilerplate, strips replay metadata before writing ev.data,
 * prevents double-submits, and keeps modals open on failure so user input is never lost.
 */
import { nowTimeHm } from './family-ui.js?v=10';

const META_KEYS = new Set(['id', 'entity', 'updated_at', 'updated_by', '_source', '_line']);

export function stripEventMeta(row) {
  const clean = {};
  for (const [k, v] of Object.entries(row || {})) {
    if (!META_KEYS.has(k)) clean[k] = v;
  }
  return clean;
}

export function setFormBusy(formOrBtn, busy) {
  if (!formOrBtn) return;
  const targets = formOrBtn.matches?.('button,input,select,textarea')
    ? [formOrBtn]
    : [...formOrBtn.querySelectorAll('button, input, select, textarea')];
  for (const el of targets) {
    el.disabled = Boolean(busy);
  }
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
    const { store, setSyncStatus } = ctx;
    if (!ctx.hasToken) {
      setSyncStatus('idle', '未连接同步令牌');
      if (!silent) toast('尚未配置同步令牌，请前往系统管理「数据同步」配置', true);
      return false;
    }
    setSyncStatus('syncing', '同步中…');
    try {
      const evs = await store.loadDomainShards(dirPrefix);
      await onSyncSuccess(evs);
      setSyncStatus('ok', `已同步 ${nowTimeHm()}`);
      if (!silent) toast(`${label}已同步`);
      return true;
    } catch (err) {
      setSyncStatus('error', '同步失败');
      if (!silent) toast(err?.message || '同步失败，请稍后重试', true);
      return false;
    }
  }

  async function saveEvent(id, data, { op = 'upsert', busyTarget = null, silentToast = false } = {}) {
    if (inflight) return false;
    const ctx = getCtx();
    if (!ctx) return false;
    const { store, member, setSyncStatus, hasToken } = ctx;
    if (!hasToken) {
      toast('尚未配置同步令牌，无法保存更改，请前往「数据同步」设置', true);
      return false;
    }
    inflight = true;
    setFormBusy(busyTarget, true);
    setSyncStatus('syncing', '保存中…');
    const cleanData = op === 'delete' ? {} : stripEventMeta(data);
    const ev = {
      entity,
      id,
      op,
      updated_at: new Date().toISOString(),
      updated_by: member,
      data: cleanData,
    };
    try {
      await store.upsertShardEvents(
        `${dirPrefix}/${shardPrefix}.${member}.jsonl`,
        [ev],
        `chore(${shardPrefix}): ${op} ${id}`,
      );
      await onWriteSuccess(ev);
      setSyncStatus('ok', `已保存 ${nowTimeHm()}`);
      if (!silentToast) toast(op === 'delete' ? '已删除' : '已保存');
      return true;
    } catch (err) {
      setSyncStatus('error', '保存失败');
      toast(err?.message || '保存失败，请重试', true);
      return false;
    } finally {
      inflight = false;
      setFormBusy(busyTarget, false);
    }
  }

  async function saveBatch(items, { busyTarget = null, message = `chore(${shardPrefix}): batch upsert`, toastText = '已批量保存' } = {}) {
    if (inflight) return false;
    const ctx = getCtx();
    if (!ctx) return false;
    const { store, member, setSyncStatus, hasToken } = ctx;
    if (!hasToken) {
      toast('尚未配置同步令牌，无法保存更改，请前往「数据同步」设置', true);
      return false;
    }
    if (!items.length) return true;
    inflight = true;
    setFormBusy(busyTarget, true);
    setSyncStatus('syncing', '保存中…');
    const now = new Date().toISOString();
    const events = items.map((item) => ({
      entity: item.entity || entity,
      id: item.id,
      op: item.op || 'upsert',
      updated_at: now,
      updated_by: member,
      data: item.op === 'delete' ? {} : stripEventMeta(item.data),
    }));
    try {
      await store.upsertShardEvents(
        `${dirPrefix}/${shardPrefix}.${member}.jsonl`,
        events,
        message,
      );
      for (const ev of events) {
        await onWriteSuccess(ev);
      }
      setSyncStatus('ok', `已保存 ${nowTimeHm()}`);
      if (toastText) toast(toastText);
      return true;
    } catch (err) {
      setSyncStatus('error', '保存失败');
      toast(err?.message || '保存失败，请重试', true);
      return false;
    } finally {
      inflight = false;
      setFormBusy(busyTarget, false);
    }
  }

  return { syncRemote, saveEvent, saveBatch };
}
