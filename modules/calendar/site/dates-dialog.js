import { displayMemberName, memberOptions, uid } from '/frame/suite-bootstrap.js?v=64';
import { setFormBusy } from '/frame/suite-domain.js?v=64';
import {
  closeDialog, el, emptyStateHtml, escapeHtml, matchesSearch, nowTimeHm, openDialog, todayIso,
} from '/frame/family-ui.js?v=64';
import { KIND_LABELS, milestoneLabelForYear } from './events.js?v=64';

export const DATES_PATH = 'modules/calendar/dates.json';

export function createDatesController({ getCtx, getDates, setDates, getSearch, onRender, toast }) {
  let editingDateId = null;

  function openDateModal(row = null, prefillMd = '', prefillYear = '') {
    const ctx = getCtx();
    if (!ctx || ctx.isChild) return;
    editingDateId = row?.id || null;
    el('date-dlg-title').textContent = row ? '编辑重要日子' : '新增重要日子';
    const opts = memberOptions(ctx.contents, { includeFamily: true });
    el('f-date-member').innerHTML = opts.map((o) => (
      `<option value="${o.value}" ${(row?.member || 'family') === o.value ? 'selected' : ''}>${escapeHtml(o.label)}</option>`
    )).join('');
    el('f-date-title').value = row?.title || '';
    el('f-date-kind').value = row?.kind || 'birthday';
    el('f-date-md').value = row?.month_day || prefillMd || todayIso().slice(5, 10);
    el('f-date-year').value = row?.start_year != null ? String(row.start_year) : (prefillYear ? String(prefillYear) : '');
    el('f-date-note').value = row?.note || '';
    el('del-date-btn').classList.toggle('hidden', !row);
    openDialog(el('date-dialog'));
  }

  async function saveImportantDates(mutatorFn, okMsg) {
    const ctx = getCtx();
    if (!ctx?.hasToken) {
      toast('尚未配置同步令牌，无法保存，请前往「数据同步」配置', true);
      return false;
    }
    const form = el('date-form');
    setFormBusy(form, true);
    ctx.setSyncStatus('syncing', '保存中…');
    try {
      const updatedDoc = await ctx.store.updateJson(
        DATES_PATH,
        (cur) => {
          const curItems = Array.isArray(cur?.items) ? [...cur.items] : [];
          const nextItems = mutatorFn(curItems);
          return {
            version: Number(cur?.version || 1),
            updated_at: new Date().toISOString(),
            items: nextItems,
          };
        },
        'chore(calendar): update important dates',
      );
      setDates(Array.isArray(updatedDoc?.items) ? updatedDoc.items : []);
      onRender();
      ctx.setSyncStatus('ok', `已保存 ${nowTimeHm()}`);
      toast(okMsg);
      return true;
    } catch (err) {
      ctx.setSyncStatus('error', '保存失败');
      toast(err?.message || '保存失败，请重试', true);
      return false;
    } finally {
      setFormBusy(form, false);
    }
  }

  function renderDatesManager() {
    const ctx = getCtx();
    const listEl = el('dates-list');
    if (!listEl || !ctx || ctx.isChild) return;
    const search = getSearch();
    const dates = getDates();
    const sorted = [...dates]
      .filter((d) => matchesSearch([
        d.title,
        d.note,
        d.month_day,
        d.start_year,
        displayMemberName(d.member || 'family', ctx.contents),
        KIND_LABELS[d.kind] || '其他',
      ], search))
      .sort((a, b) => (a.month_day || '').localeCompare(b.month_day || ''));

    if (!sorted.length) {
      const emptyHtml = emptyStateHtml(search, '尚未添加重要日子，点击右上角「+ 新增重要日子」开始记录。');
      listEl.innerHTML = `<div class="fam-card fam-empty">${emptyHtml}</div>`;
      return;
    }

    const curYear = new Date().getFullYear();
    listEl.innerHTML = sorted.map((d) => {
      const ms = milestoneLabelForYear(d, curYear);
      return `
        <div class="fam-row-card">
          <div class="fam-row-main">
            <div class="fam-row-title">
              <span>${escapeHtml(d.title)}</span>
              <span class="fam-badge fam-badge-accent">${escapeHtml(KIND_LABELS[d.kind] || '其他')}</span>
              ${ms ? `<span class="fam-badge fam-badge-success">今年 ${escapeHtml(ms)}</span>` : ''}
            </div>
            <div class="fam-row-meta">
              <span class="fam-mono">每年 ${escapeHtml(d.month_day)}</span>
              ${d.start_year ? `<span>起始 ${escapeHtml(d.start_year)} 年</span>` : ''}
              <span class="fam-badge">${escapeHtml(displayMemberName(d.member || 'family', ctx.contents))}</span>
              ${d.note ? `<span>${escapeHtml(d.note)}</span>` : ''}
            </div>
          </div>
          <div class="fam-row-actions">
            <button class="fam-btn fam-btn-sm" data-edit-date="${escapeHtml(d.id)}" type="button">编辑</button>
          </div>
        </div>`;
    }).join('');

    listEl.querySelectorAll('[data-edit-date]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const row = getDates().find((x) => x.id === btn.dataset.editDate);
        if (row) openDateModal(row);
      });
    });
  }

  function bindEvents() {
    el('add-date-btn')?.addEventListener('click', () => openDateModal(null));
    el('cancel-date-btn')?.addEventListener('click', () => closeDialog(el('date-dialog')));
    el('del-date-btn')?.addEventListener('click', async () => {
      const ctx = getCtx();
      if (!editingDateId || ctx?.isChild || !confirm('确认删除该重要日子？')) return;
      const targetId = editingDateId;
      const ok = await saveImportantDates((items) => items.filter((x) => x.id !== targetId), '已删除');
      if (ok) closeDialog(el('date-dialog'));
    });

    el('date-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const ctx = getCtx();
      if (!ctx || ctx.isChild) return;
      const title = el('f-date-title').value.trim();
      const md = el('f-date-md').value.trim();
      const yearRaw = el('f-date-year').value.trim();
      if (!title) { toast('请填写名称', true); return; }
      if (!/^(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.test(md)) {
        toast('请填写正确的公历月日（格式 MM-DD，如 10-19）', true);
        return;
      }
      let startYear = null;
      if (yearRaw) {
        startYear = Number(yearRaw);
        if (!Number.isInteger(startYear) || startYear < 1900 || startYear > 2100) {
          toast('起始年份需为 1900–2100 的整数', true);
          return;
        }
      }
      const id = editingDateId || uid('cal');
      const nextItem = {
        id,
        title,
        kind: el('f-date-kind').value,
        member: el('f-date-member').value,
        month_day: md,
        start_year: startYear,
        note: el('f-date-note').value.trim(),
        updated_at: new Date().toISOString(),
        updated_by: ctx.member,
      };
      const ok = await saveImportantDates((items) => {
        const idx = items.findIndex((x) => x.id === id);
        if (idx >= 0) items[idx] = nextItem;
        else items.push(nextItem);
        return items;
      }, '重要日子已保存');
      if (ok) closeDialog(el('date-dialog'));
    });
  }

  return { renderDatesManager, openDateModal, bindEvents };
}
