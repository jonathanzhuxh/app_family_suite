// Templates management view & dialog (amount_minor / to_amount_minor).
import { closeDialog, el, openDialog } from '/shared/family-ui.js?v=10';
import {
  TX_KIND_LABELS,
  formatMajorInput,
  formatMinorMoney,
  makeId,
  stepForCurrency,
  toMinor,
} from './finance-model.js?v=10';
import { wireTwoLevelDrag } from './drag-reorder.js?v=10';
import {
  UNGROUPED_TEMPLATE_KEY,
  applyAccountFiltersFor,
  formatAccountOption,
  getAccountMap,
  getCategoryMap,
  getFxScaleMap,
  getTemplateGroups,
  node,
  populateCascadingCategories,
  populateFilteredAccounts,
  populateMemberSelect,
  state,
  toast,
  updateFinanceConfig,
} from './state-sync.js?v=10';

let onUseTemplate = null;
export function setTemplatesUseHandler(fn) {
  onUseTemplate = fn;
}

export async function addTemplateGroup() {
  const raw = prompt('请输入新的模板分类名称（例如：日常高频、固定开支、固定收入）：');
  if (raw === null) return;
  const name = raw.trim();
  if (!name) {
    toast('模板分类名称不能为空', true);
    return;
  }
  if (name === '未分组' || name === '全部') {
    toast('该名称为系统保留名，请换一个名称', true);
    return;
  }
  if (getTemplateGroups().includes(name)) {
    toast(`模板分类「${name}」已存在`, true);
    return;
  }
  await updateFinanceConfig(
    (cfg) => {
      cfg.meta = cfg.meta || {};
      const list = Array.isArray(cfg.meta.template_groups) ? [...cfg.meta.template_groups] : [];
      if (!list.includes(name)) list.push(name);
      cfg.meta.template_groups = list;
    },
    `feat(finance): add template group ${name}`,
    `已新增模板分类「${name}」`,
  );
}

async function renameTemplateGroup(oldName) {
  const raw = prompt(`将模板分类「${oldName}」重命名为：`, oldName);
  if (raw === null) return;
  const nextName = raw.trim();
  if (!nextName || nextName === oldName) return;
  if (nextName === '未分组' || nextName === '全部') {
    toast('该名称为系统保留名，请换一个名称', true);
    return;
  }
  if (getTemplateGroups().includes(nextName)) {
    toast(`模板分类「${nextName}」已存在`, true);
    return;
  }
  const nowIso = new Date().toISOString();
  const ok = await updateFinanceConfig(
    (cfg) => {
      cfg.meta = cfg.meta || {};
      const list = Array.isArray(cfg.meta.template_groups) ? [...cfg.meta.template_groups] : [];
      const idx = list.indexOf(oldName);
      if (idx >= 0) list[idx] = nextName;
      else list.push(nextName);
      cfg.meta.template_groups = list;
      for (const r of (cfg.recurring || [])) {
        if (String(r.group_name || '').trim() === oldName) {
          r.group_name = nextName;
          r.updated_at = nowIso;
        }
      }
    },
    `feat(finance): rename template group ${oldName} -> ${nextName}`,
    `模板分类已重命名为「${nextName}」`,
  );
  if (ok && state.templateGroupFilter === oldName) state.templateGroupFilter = nextName;
  if (ok && state.txTemplateGroupFilter === oldName) state.txTemplateGroupFilter = nextName;
}

async function deleteTemplateGroup(groupName) {
  const affected = (state.config.recurring || []).filter(
    (r) => String(r.group_name || '').trim() === groupName,
  ).length;
  const msg = affected > 0
    ? `确认删除模板分类「${groupName}」？该分类下的 ${affected} 个模板不会被删除，将移至「未分组」。`
    : `确认删除空的模板分类「${groupName}」？`;
  if (!confirm(msg)) return;

  const nowIso = new Date().toISOString();
  const ok = await updateFinanceConfig(
    (cfg) => {
      cfg.meta = cfg.meta || {};
      cfg.meta.template_groups = (cfg.meta.template_groups || []).filter((g) => String(g).trim() !== groupName);
      for (const r of (cfg.recurring || [])) {
        if (String(r.group_name || '').trim() === groupName) {
          r.group_name = '';
          r.updated_at = nowIso;
        }
      }
    },
    `feat(finance): delete template group ${groupName}`,
    `已删除模板分类「${groupName}」`,
  );
  if (ok && state.templateGroupFilter === groupName) state.templateGroupFilter = 'all';
  if (ok && state.txTemplateGroupFilter === groupName) state.txTemplateGroupFilter = 'all';
}

function buildTemplateCard(rec, accMap, catMap, fxScaleMap) {
  const enabled = Number(rec.enabled ?? 1) === 1;
  const acc = accMap.get(rec.account_id);
  const toAcc = accMap.get(rec.to_account_id);
  const cat = catMap.get(rec.category_id);

  const card = node('article', `recurring-card${enabled ? '' : ' disabled'}`);
  card.draggable = true;
  card.dataset.recurringId = rec.id;

  const top = node('div', 'recurring-top');
  const topLeft = node('div', 'recurring-top-left');
  const handle = node('span', 'drag-handle', '⋮⋮');
  handle.title = '拖拽调整模板顺序或跨分类移动';
  handle.setAttribute('aria-label', '拖拽调整模板顺序');
  topLeft.appendChild(handle);

  const info = node('div');
  info.appendChild(node('strong', '', rec.name));
  const sub = [
    TX_KIND_LABELS[rec.kind] || rec.kind,
    cat ? `${cat.group_name}/${cat.name}` : '',
    rec.kind === 'transfer' ? `${acc?.name || ''} → ${toAcc?.name || ''}` : (acc?.name || ''),
  ].filter(Boolean).join(' · ');
  info.appendChild(node('div', 'panel-sub', sub));
  topLeft.appendChild(info);
  top.appendChild(topLeft);

  const amtCls = rec.kind === 'income' ? 'amount-income' : rec.kind === 'transfer' ? 'amount-transfer' : 'amount-expense';
  top.appendChild(node('strong', `tx-amount ${amtCls}`, formatMinorMoney(rec.amount_minor || 0, rec.currency, { fxScaleMap })));
  card.appendChild(top);

  if (!enabled || rec.note) {
    const badges = node('div', 'tx-title-line');
    if (!enabled) badges.appendChild(node('span', 'tx-badge tx-badge-muted', '已停用'));
    if (rec.note) badges.appendChild(node('span', 'panel-sub', rec.note));
    card.appendChild(badges);
  }

  const actions = node('div', 'recurring-actions');
  const useBtn = node('button', 'fam-btn fam-btn-sm', '使用模板记账');
  useBtn.type = 'button';
  useBtn.addEventListener('click', () => {
    onUseTemplate?.(null, {
      templateName: rec.name,
      kind: rec.kind,
      accountId: rec.account_id,
      toAccountId: rec.to_account_id || '',
      categoryId: rec.category_id || '',
      amountMinor: Number(rec.amount_minor) > 0 ? Number(rec.amount_minor) : null,
      toAmountMinor: rec.to_amount_minor != null ? Number(rec.to_amount_minor) : null,
      note: rec.note || rec.name,
    });
  });
  actions.appendChild(useBtn);

  const editBtn = node('button', 'fam-btn fam-btn-sm', '编辑');
  editBtn.type = 'button';
  editBtn.addEventListener('click', () => openRecurringDialog(rec));
  actions.appendChild(editBtn);

  card.appendChild(actions);
  return card;
}

function snapshotTemplates(container) {
  const groupOrder = [...container.querySelectorAll('.template-group-section[data-group-key]')]
    .map((s) => s.dataset.groupKey).join('|');
  const cards = [...container.querySelectorAll('.recurring-list')].flatMap((grid) => {
    const g = grid.dataset.templateGroup || '';
    return [...grid.querySelectorAll('.recurring-card')].map((c) => `${c.dataset.recurringId}:${g}`);
  }).join(',');
  return `${groupOrder}#${cards}`;
}

async function persistTemplateOrder(container) {
  const orderedEntries = [];
  for (const grid of container.querySelectorAll('.recurring-list')) {
    const groupName = grid.dataset.templateGroup || '';
    for (const card of grid.querySelectorAll('.recurring-card')) {
      const id = card.dataset.recurringId;
      if (id) orderedEntries.push({ id, groupName });
    }
  }
  const isFullView = state.templateGroupFilter === 'all';
  const groupOrder = isFullView
    ? [...container.querySelectorAll('.template-group-section[data-group-key]')].map((s) => s.dataset.groupKey)
    : null;
  if (!orderedEntries.length && !(groupOrder && groupOrder.length)) return;

  const nowIso = new Date().toISOString();
  await updateFinanceConfig(
    (cfg) => {
      const list = cfg.recurring || [];
      if (isFullView) {
        cfg.meta = cfg.meta || {};
        const prev = Array.isArray(cfg.meta.template_groups) ? cfg.meta.template_groups : [];
        cfg.meta.template_groups = [...groupOrder, ...prev.filter((g) => !groupOrder.includes(g))];
        orderedEntries.forEach(({ id, groupName }, idx) => {
          const rec = list.find((r) => r.id === id);
          if (rec) {
            rec.sort_order = idx + 1;
            rec.group_name = groupName;
            rec.updated_at = nowIso;
          }
        });
      } else {
        const slots = orderedEntries
          .map(({ id }) => list.find((r) => r.id === id)?.sort_order ?? 0)
          .sort((a, b) => a - b);
        for (let i = 1; i < slots.length; i += 1) {
          if (slots[i] <= slots[i - 1]) slots[i] = slots[i - 1] + 1;
        }
        orderedEntries.forEach(({ id, groupName }, idx) => {
          const rec = list.find((r) => r.id === id);
          if (rec) {
            rec.sort_order = slots[idx];
            rec.group_name = groupName;
            rec.updated_at = nowIso;
          }
        });
      }
    },
    'feat(finance): reorder templates and template categories via drag-and-drop',
    '模板顺序已保存',
  );
}

export function renderTemplatesView() {
  const list = [...(state.config.recurring || [])].sort((a, b) => (a.sort_order || 0) - (b.sort_order || 0));
  const groups = getTemplateGroups();
  const hasUngrouped = list.some((r) => !String(r.group_name || '').trim());

  if (
    state.templateGroupFilter !== 'all'
    && state.templateGroupFilter !== UNGROUPED_TEMPLATE_KEY
    && !groups.includes(state.templateGroupFilter)
  ) {
    state.templateGroupFilter = 'all';
  }
  if (state.templateGroupFilter === UNGROUPED_TEMPLATE_KEY && !hasUngrouped) {
    state.templateGroupFilter = 'all';
  }

  const filterBar = el('templateGroupFilterBar');
  filterBar.textContent = '';
  if (groups.length > 0) {
    filterBar.classList.remove('hidden');
    const items = [
      { key: 'all', label: `全部（${list.length}）` },
      ...groups.map((g) => ({
        key: g,
        label: `${g}（${list.filter((r) => String(r.group_name || '').trim() === g).length}）`,
      })),
    ];
    if (hasUngrouped) {
      items.push({
        key: UNGROUPED_TEMPLATE_KEY,
        label: `未分组（${list.filter((r) => !String(r.group_name || '').trim()).length}）`,
      });
    }
    for (const item of items) {
      const btn = node('button', `chip-btn${state.templateGroupFilter === item.key ? ' active' : ''}`, item.label);
      btn.type = 'button';
      btn.addEventListener('click', () => {
        state.templateGroupFilter = item.key;
        renderTemplatesView();
      });
      filterBar.appendChild(btn);
    }
  } else {
    filterBar.classList.add('hidden');
  }

  const accMap = getAccountMap();
  const catMap = getCategoryMap();
  const fxScaleMap = getFxScaleMap();
  const container = el('recurringList');
  container.textContent = '';

  if (!list.length && !groups.length) {
    container.appendChild(node('div', 'empty-state', '尚未配置记账模板，点击右上角「+ 新增模板」开始添加。'));
    return;
  }

  const sections = [];
  if (state.templateGroupFilter === 'all') {
    for (const g of groups) {
      sections.push({ key: g, label: g, isNamed: true, items: list.filter((r) => String(r.group_name || '').trim() === g) });
    }
    if (hasUngrouped || !groups.length) {
      sections.push({ key: '', label: groups.length ? '未分组' : '全部模板', isNamed: false, items: list.filter((r) => !String(r.group_name || '').trim()) });
    }
  } else if (state.templateGroupFilter === UNGROUPED_TEMPLATE_KEY) {
    sections.push({ key: '', label: '未分组', isNamed: false, items: list.filter((r) => !String(r.group_name || '').trim()) });
  } else {
    const g = state.templateGroupFilter;
    sections.push({ key: g, label: g, isNamed: true, items: list.filter((r) => String(r.group_name || '').trim() === g) });
  }

  for (const sec of sections) {
    const secEl = node('section', 'template-group-section');
    const canDragGroup = sec.isNamed && state.templateGroupFilter === 'all' && groups.length > 1;
    if (sec.isNamed) secEl.dataset.groupKey = sec.key;
    if (canDragGroup) secEl.draggable = true;
    if (groups.length > 0 || sec.isNamed) {
      const head = node('div', 'template-group-head');
      const title = node('div', 'template-group-title');
      if (canDragGroup) {
        const gHandle = node('span', 'drag-handle group-drag-handle', '⋮⋮');
        gHandle.title = '拖拽调整模板分类顺序';
        gHandle.setAttribute('aria-label', '拖拽调整模板分类顺序');
        title.appendChild(gHandle);
      }
      title.appendChild(node('span', '', sec.label));
      title.appendChild(node('span', 'tx-badge tx-badge-muted', `${sec.items.length} 个`));
      head.appendChild(title);

      if (sec.isNamed) {
        const gActions = node('div', 'template-group-actions');
        const renBtn = node('button', 'fam-btn fam-btn-sm', '重命名');
        renBtn.type = 'button';
        renBtn.addEventListener('click', () => renameTemplateGroup(sec.key));
        gActions.appendChild(renBtn);
        const delBtn = node('button', 'fam-btn fam-btn-danger fam-btn-sm', '删除分类');
        delBtn.type = 'button';
        delBtn.addEventListener('click', () => deleteTemplateGroup(sec.key));
        gActions.appendChild(delBtn);
        head.appendChild(gActions);
      }
      secEl.appendChild(head);
    }

    const grid = node('div', 'recurring-list');
    grid.dataset.templateGroup = sec.key;
    if (!sec.items.length) {
      grid.appendChild(node('div', 'empty-state', '该分类暂无模板，可点击「+ 新增模板」或拖拽其他模板至此。'));
    } else {
      for (const rec of sec.items) grid.appendChild(buildTemplateCard(rec, accMap, catMap, fxScaleMap));
    }
    secEl.appendChild(grid);
    container.appendChild(secEl);
  }

  wireTwoLevelDrag(container, {
    groupSelector: '.template-group-section',
    groupKeyAttr: 'data-group-key',
    itemSelector: '.recurring-card',
    listSelector: '.recurring-list',
    groupHandleSelector: '.group-drag-handle',
    itemHandleSelector: '.drag-handle:not(.group-drag-handle)',
    snapshot: snapshotTemplates,
    onEnterGroup: (_, listEl) => { listEl.querySelector('.empty-state')?.remove(); },
    onReorder: persistTemplateOrder,
  });
}

export function syncRecAccountDropdown(preferredId = '') {
  const editingRec = state.editingRecurringId
    ? (state.config.recurring || []).find((r) => r.id === state.editingRecurringId)
    : null;
  populateFilteredAccounts(el('recAccount'), {
    owner: el('recMemberFilter').value,
    currency: el('recCurrencyFilter').value,
    accountType: el('recAccountTypeFilter').value,
    includeAccountId: editingRec?.account_id || null,
    preferredId: preferredId || el('recAccount').value,
  });
}

export function syncRecCategoryDropdowns(preferredCatId = '', preferredGroup = '') {
  const kind = el('recKind').value;
  if (kind === 'transfer') return;
  const editingRec = state.editingRecurringId
    ? (state.config.recurring || []).find((r) => r.id === state.editingRecurringId)
    : null;
  populateCascadingCategories(el('recCategoryGroup'), el('recCategory'), kind, {
    preferredCatId,
    preferredGroup,
    includeCategoryId: editingRec?.category_id || null,
  });
}

export function syncRecurringFormUi(preferredCatId = '') {
  const kind = el('recKind').value;
  const isTransfer = kind === 'transfer';
  el('recAccountLabel').textContent = isTransfer ? '转出账户' : '账户';
  el('recToAccountField').classList.toggle('hidden', !isTransfer);
  el('recCategoryField').classList.toggle('hidden', isTransfer);
  el('recToAmountField').classList.toggle('hidden', !isTransfer);

  const fxScaleMap = getFxScaleMap();
  const acc = getAccountMap().get(el('recAccount').value);
  const toAcc = getAccountMap().get(el('recToAccount').value);
  const fromCur = acc?.currency || 'SGD';
  el('recCurrencyTag').textContent = fromCur;
  el('recAmount').step = stepForCurrency(fromCur, fxScaleMap);
  el('recToAmount').step = stepForCurrency(toAcc?.currency || fromCur, fxScaleMap);

  if (!isTransfer) syncRecCategoryDropdowns(preferredCatId || el('recCategory').value);
}

export function openRecurringDialog(rec = null) {
  state.editingRecurringId = rec ? rec.id : null;
  el('recurringDialogTitle').textContent = rec ? '编辑记账模板' : '新增记账模板';
  const errEl = el('recurringFormError');
  errEl.textContent = '';
  errEl.classList.add('hidden');
  el('recDeleteBtn').classList.toggle('hidden', !rec);

  populateMemberSelect(el('recMemberFilter'), { includeAll: true });

  const accs = (state.config.accounts || [])
    .filter((a) => !Number(a.archived) || (rec && (a.id === rec.account_id || a.id === rec.to_account_id)))
    .sort((a, b) => (a.sort_order || 0) - (b.sort_order || 0));
  const toSel = el('recToAccount');
  toSel.textContent = '';
  for (const a of accs) toSel.appendChild(new Option(formatAccountOption(a), a.id));

  applyAccountFiltersFor(
    el('recMemberFilter'),
    el('recCurrencyFilter'),
    el('recAccountTypeFilter'),
    rec?.account_id || '',
    state.member,
  );
  syncRecAccountDropdown(rec?.account_id || '');

  el('recName').value = rec?.name || '';
  el('recKind').value = rec?.kind || 'expense';

  const recGroupSel = el('recGroup');
  recGroupSel.textContent = '';
  recGroupSel.appendChild(new Option('未分组', ''));
  const tplGroups = getTemplateGroups();
  for (const g of tplGroups) recGroupSel.appendChild(new Option(g, g));
  const defaultGroup = rec
    ? String(rec.group_name || '').trim()
    : (state.templateGroupFilter !== 'all' && state.templateGroupFilter !== UNGROUPED_TEMPLATE_KEY ? state.templateGroupFilter : '');
  recGroupSel.value = tplGroups.includes(defaultGroup) ? defaultGroup : '';

  const selectedRecAcc = el('recAccount').value;
  if (rec?.to_account_id) toSel.value = rec.to_account_id;
  else if (accs.length > 1) toSel.value = accs.find((a) => a.id !== selectedRecAcc)?.id || accs[0].id;
  else toSel.value = accs[0]?.id || '';

  syncRecurringFormUi(rec?.category_id || '');
  const fxScaleMap = getFxScaleMap();
  const fromCur = getAccountMap().get(el('recAccount').value)?.currency || 'SGD';
  const toCur = getAccountMap().get(el('recToAccount').value)?.currency || fromCur;
  el('recAmount').value = rec ? formatMajorInput(rec.amount_minor, fromCur, fxScaleMap) : '';
  el('recToAmount').value = rec && rec.to_amount_minor != null ? formatMajorInput(rec.to_amount_minor, toCur, fxScaleMap) : '';
  el('recNote').value = rec?.note || '';
  el('recEnabled').checked = rec ? Boolean(Number(rec.enabled ?? 1)) : true;
  openDialog(el('recurringDialog'));
}

export async function saveRecurringForm(e) {
  e.preventDefault();
  const errEl = el('recurringFormError');
  errEl.textContent = '';
  errEl.classList.add('hidden');

  const name = el('recName').value.trim();
  const rawAmt = el('recAmount').value.trim();
  const amountMajor = rawAmt === '' ? 0 : Number(rawAmt);
  if (!name || !Number.isFinite(amountMajor) || amountMajor < 0) {
    errEl.textContent = '请填写模板名称和有效的非负金额（可填 0）。';
    errEl.classList.remove('hidden');
    return;
  }

  const kind = el('recKind').value;
  const accountId = el('recAccount').value;
  const acc = getAccountMap().get(accountId);
  if (!accountId || !acc) {
    errEl.textContent = '请选择有效账户。';
    errEl.classList.remove('hidden');
    return;
  }

  const fxScaleMap = getFxScaleMap();
  const fromCur = String(acc.currency || 'SGD').toUpperCase();
  const toAccountId = kind === 'transfer' ? el('recToAccount').value : null;
  const toAcc = toAccountId ? getAccountMap().get(toAccountId) : null;
  const toCur = toAcc ? String(toAcc.currency || fromCur).toUpperCase() : null;
  let toAmountMinor = null;

  if (kind === 'transfer') {
    if (!toAccountId || toAccountId === accountId) {
      errEl.textContent = '转账模板的转入账户必须与转出账户不同。';
      errEl.classList.remove('hidden');
      return;
    }
    const rawTo = el('recToAmount').value.trim();
    if (rawTo !== '') {
      const toMajor = Number(rawTo);
      if (!Number.isFinite(toMajor) || toMajor < 0) {
        errEl.textContent = '转入金额须为有效的非负数字。';
        errEl.classList.remove('hidden');
        return;
      }
      toAmountMinor = toMinor(toMajor, toCur, fxScaleMap);
    }
  }

  const categoryId = kind === 'transfer' ? null : (el('recCategory').value || null);
  if (kind !== 'transfer' && !categoryId) {
    errEl.textContent = '请选择一个二级分类。';
    errEl.classList.remove('hidden');
    return;
  }

  const existingIdx = (state.config.recurring || []).findIndex((r) => r.id === state.editingRecurringId);
  const sortOrder = existingIdx >= 0
    ? Number(state.config.recurring[existingIdx].sort_order || existingIdx + 1)
    : ((state.config.recurring?.length || 0) + 1);

  const payload = {
    id: state.editingRecurringId || makeId('rec'),
    name,
    group_name: el('recGroup').value || '',
    kind,
    category_id: categoryId,
    account_id: accountId,
    to_account_id: toAccountId,
    amount_minor: toMinor(amountMajor, fromCur, fxScaleMap),
    currency: fromCur,
    to_amount_minor: toAmountMinor,
    to_currency: toCur,
    note: el('recNote').value.trim(),
    enabled: el('recEnabled').checked ? 1 : 0,
    sort_order: sortOrder,
    updated_at: new Date().toISOString(),
  };

  const ok = await updateFinanceConfig(
    (cfg) => {
      cfg.recurring = cfg.recurring || [];
      const idx = cfg.recurring.findIndex((r) => r.id === payload.id);
      if (idx >= 0) cfg.recurring[idx] = payload;
      else cfg.recurring.push(payload);
    },
    `feat(finance): ${state.editingRecurringId ? 'update' : 'add'} template ${payload.name}`,
    '记账模板已保存',
  );
  if (ok) closeDialog(el('recurringDialog'));
}

export async function deleteRecurring() {
  if (!state.editingRecurringId) return;
  if (!confirm('确认删除该记账模板？')) return;
  const id = state.editingRecurringId;
  const ok = await updateFinanceConfig(
    (cfg) => {
      cfg.recurring = (cfg.recurring || []).filter((r) => r.id !== id);
    },
    `feat(finance): delete template ${id}`,
    '模板已删除',
  );
  if (ok) closeDialog(el('recurringDialog'));
}
