// Categories management tree view + dialog with two-level drag reorder,
// duplicate checks, kind-flip guards, and rename-merge protection.
import { closeDialog, el, openDialog } from '/shared/family-ui.js?v=10';
import { makeId } from './finance-model.js?v=10';
import { wireTwoLevelDrag } from './drag-reorder.js?v=10';
import {
  getAllTransactions,
  getCategoryMap,
  node,
  state,
  toast,
  updateFinanceConfig,
} from './state-sync.js?v=10';

function snapshotCategoryTree(catBox) {
  return [...catBox.querySelectorAll('.cat-tree-group')].map((grp) => {
    const gName = grp.dataset.groupName || '';
    const ids = [...grp.querySelectorAll('.cat-tree-node')].map((n) => n.dataset.catId).join(',');
    return `${gName}:[${ids}]`;
  }).join('|');
}

async function persistCategoryTreeOrder(catBox) {
  const kind = state.settingsCatKind;
  const baseOrder = kind === 'income' ? 1000 : 10;
  const updates = [];
  let seq = 0;
  for (const grp of catBox.querySelectorAll('.cat-tree-group')) {
    const groupName = grp.dataset.groupName || '其他';
    for (const leaf of grp.querySelectorAll('.cat-tree-node')) {
      const catId = leaf.dataset.catId;
      if (!catId) continue;
      updates.push({ id: catId, group_name: groupName, sort_order: baseOrder + seq });
      seq += 1;
    }
  }
  if (!updates.length) return;
  const updateMap = new Map(updates.map((u) => [u.id, u]));
  const nowIso = new Date().toISOString();
  await updateFinanceConfig(
    (cfg) => {
      for (const cat of cfg.categories || []) {
        const u = updateMap.get(cat.id);
        if (u) {
          cat.group_name = u.group_name;
          cat.sort_order = u.sort_order;
          cat.updated_at = nowIso;
        }
      }
    },
    `feat(finance): reorder ${kind} category tree`,
    '分类顺序已保存',
  );
}

export function renderCategoriesView() {
  document.querySelectorAll('[data-cat-kind]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.catKind === state.settingsCatKind);
  });

  const catBox = el('categoryManageList');
  catBox.textContent = '';
  const cats = (state.config.categories || [])
    .filter((c) => c.kind === state.settingsCatKind)
    .sort((a, b) => (a.sort_order || 0) - (b.sort_order || 0));

  const groups = new Map();
  for (const c of cats) {
    const g = c.group_name || '其他';
    if (!groups.has(g)) groups.set(g, []);
    groups.get(g).push(c);
  }

  const activeCount = cats.filter((c) => !Number(c.archived)).length;
  el('catTreeStats').textContent = `${groups.size} 个大类 · ${activeCount} 个启用子类（按住 ⋮⋮ 可拖拽排序）`;

  if (!groups.size) {
    catBox.appendChild(node('div', 'empty-state', '暂无分类，点击右上角「+ 新增大类」或「+ 新增子类」开始创建。'));
    return;
  }

  for (const [groupName, children] of groups.entries()) {
    const details = document.createElement('details');
    details.className = 'cat-tree-group';
    details.dataset.groupName = groupName;
    details.open = true;

    const summary = document.createElement('summary');
    summary.className = 'cat-tree-summary';
    summary.draggable = true;

    const left = node('div', 'cat-tree-head-left');
    const grpHandle = node('span', 'drag-handle cat-group-handle', '⋮⋮');
    grpHandle.title = '拖动调整大类顺序';
    grpHandle.setAttribute('aria-label', `拖动调整大类 ${groupName} 顺序`);
    grpHandle.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
    });
    left.appendChild(grpHandle);
    left.appendChild(node('span', 'cat-tree-chevron', '▸'));
    left.appendChild(node('span', 'cat-tree-group-name', groupName));
    left.appendChild(node('span', 'cat-tree-count', `${children.length} 项`));
    summary.appendChild(left);

    const headActions = node('div', 'cat-tree-head-actions');
    const renameGrpBtn = node('button', 'fam-btn fam-btn-sm', '重命名');
    renameGrpBtn.type = 'button';
    renameGrpBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      renameCategoryGroup(state.settingsCatKind, groupName);
    });
    headActions.appendChild(renameGrpBtn);

    const addSubBtn = node('button', 'fam-btn fam-btn-sm', '+ 子类');
    addSubBtn.type = 'button';
    addSubBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      openCategoryDialog(null, { kind: state.settingsCatKind, group_name: groupName });
    });
    headActions.appendChild(addSubBtn);

    const delGrpBtn = node('button', 'fam-btn fam-btn-danger fam-btn-sm', '删除');
    delGrpBtn.type = 'button';
    delGrpBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      deleteCategoryGroup(state.settingsCatKind, groupName);
    });
    headActions.appendChild(delGrpBtn);
    summary.appendChild(headActions);
    details.appendChild(summary);

    const childrenBox = node('div', 'cat-tree-children');
    childrenBox.dataset.groupName = groupName;
    for (const c of children) {
      const archived = Boolean(Number(c.archived));
      const row = node('div', `cat-tree-node${archived ? ' archived' : ''}`);
      row.dataset.catId = c.id;
      row.draggable = true;

      const nodeLeft = node('div', 'cat-tree-node-left');
      const leafHandle = node('span', 'drag-handle cat-leaf-handle', '⋮⋮');
      leafHandle.title = '拖动调整子类顺序或跨大类移动';
      leafHandle.setAttribute('aria-label', `拖动调整分类 ${c.name} 顺序`);
      nodeLeft.appendChild(leafHandle);
      nodeLeft.appendChild(node('span', 'cat-tree-leaf-name', c.name));
      if (archived) nodeLeft.appendChild(node('span', 'tx-badge tx-badge-muted', '已归档'));
      row.appendChild(nodeLeft);

      const editBtn = node('button', 'fam-btn fam-btn-sm', '编辑');
      editBtn.type = 'button';
      editBtn.addEventListener('click', () => openCategoryDialog(c));
      row.appendChild(editBtn);
      childrenBox.appendChild(row);
    }

    details.appendChild(childrenBox);
    catBox.appendChild(details);
  }

  wireTwoLevelDrag(catBox, {
    groupSelector: '.cat-tree-group',
    groupKeyAttr: 'data-group-name',
    itemSelector: '.cat-tree-node',
    listSelector: '.cat-tree-children',
    groupHandleSelector: '.cat-group-handle',
    itemHandleSelector: '.cat-leaf-handle',
    snapshot: snapshotCategoryTree,
    onEnterGroup: (grp) => { grp.open = true; },
    onReorder: persistCategoryTreeOrder,
  });
}

export function syncCategoryGroupSuggestions(preferredGroup = '') {
  const kind = el('catKind').value;
  const sel = el('catGroupName');
  const prev = preferredGroup || sel.value;
  sel.textContent = '';
  const groups = [...new Set(
    (state.config.categories || [])
      .filter((c) => c.kind === kind)
      .sort((a, b) => (a.sort_order || 0) - (b.sort_order || 0))
      .map((c) => c.group_name),
  )];
  if (preferredGroup && !groups.includes(preferredGroup)) groups.push(preferredGroup);
  for (const g of groups) sel.appendChild(new Option(g, g));
  if (groups.includes(prev)) sel.value = prev;
  else if (groups.length) sel.value = groups[0];
}

export function openCategoryDialog(cat = null, preset = {}) {
  state.editingCategoryId = cat ? cat.id : null;
  el('categoryDialogTitle').textContent = cat ? '编辑分类' : '新增子类';
  const errEl = el('categoryFormError');
  errEl.textContent = '';
  errEl.classList.add('hidden');
  el('catKind').value = cat?.kind || preset.kind || state.settingsCatKind;
  el('catKind').disabled = false;
  syncCategoryGroupSuggestions(cat?.group_name || preset.group_name || '');
  el('catName').value = cat?.name || '';
  el('catArchived').checked = Boolean(Number(cat?.archived || 0));
  el('catArchivedWrap').classList.toggle('hidden', !cat);
  el('catDeleteBtn').classList.toggle('hidden', !cat);
  openDialog(el('categoryDialog'));
}

export async function saveCategoryForm(e) {
  e.preventDefault();
  const errEl = el('categoryFormError');
  errEl.textContent = '';
  errEl.classList.add('hidden');

  const groupName = el('catGroupName').value.trim();
  const name = el('catName').value.trim();
  const kind = el('catKind').value;
  if (!groupName || !name) {
    errEl.textContent = '请填写所属大类和二级分类名称。';
    errEl.classList.remove('hidden');
    return;
  }

  const existingCat = state.editingCategoryId ? getCategoryMap().get(state.editingCategoryId) : null;
  if (existingCat && existingCat.kind !== kind) {
    const usedTx = getAllTransactions().filter((t) => t.category_id === existingCat.id).length;
    const usedRec = (state.config.recurring || []).filter((r) => r.category_id === existingCat.id).length;
    if (usedTx > 0 || usedRec > 0) {
      errEl.textContent = `该分类已关联 ${usedTx} 笔流水、${usedRec} 个模板，不能切换收支方向。`;
      errEl.classList.remove('hidden');
      return;
    }
  }

  const dup = (state.config.categories || []).find(
    (c) => c.id !== state.editingCategoryId && c.kind === kind && c.group_name === groupName && c.name === name,
  );
  if (dup) {
    errEl.textContent = `「${groupName} / ${name}」已存在，请勿重复创建。`;
    errEl.classList.remove('hidden');
    return;
  }

  const sameKindCats = (state.config.categories || []).filter((c) => c.kind === kind);
  const sameGroupCats = sameKindCats.filter((c) => c.group_name === groupName);
  const baseDefault = kind === 'income' ? 1000 : 10;
  const nextOrder = existingCat
    ? Number(existingCat.sort_order || baseDefault)
    : (sameGroupCats.length
      ? Math.max(...sameGroupCats.map((c) => Number(c.sort_order || baseDefault))) + 1
      : Math.max(baseDefault, ...sameKindCats.map((c) => Number(c.sort_order || baseDefault))) + 10);

  const payload = {
    id: state.editingCategoryId || makeId('cat'),
    kind,
    group_name: groupName,
    name,
    sort_order: nextOrder,
    archived: el('catArchived').checked ? 1 : 0,
    updated_at: new Date().toISOString(),
  };
  const ok = await updateFinanceConfig(
    (cfg) => {
      cfg.categories = cfg.categories || [];
      const idx = cfg.categories.findIndex((c) => c.id === payload.id);
      if (idx >= 0) cfg.categories[idx] = payload;
      else cfg.categories.push(payload);
    },
    `feat(finance): ${state.editingCategoryId ? 'update' : 'add'} category ${payload.group_name}/${payload.name}`,
    '分类已保存',
  );
  if (ok) closeDialog(el('categoryDialog'));
}

export async function deleteCategory() {
  if (!state.editingCategoryId) return;
  const id = state.editingCategoryId;
  const cat = getCategoryMap().get(id);
  const errEl = el('categoryFormError');
  errEl.textContent = '';
  errEl.classList.add('hidden');

  const txCount = getAllTransactions().filter((t) => t.category_id === id).length;
  if (txCount > 0) {
    errEl.textContent = `该分类已有 ${txCount} 笔历史流水，为保护账本完整无法直接删除；请勾选上方「归档该分类」。`;
    errEl.classList.remove('hidden');
    return;
  }
  const recCount = (state.config.recurring || []).filter((r) => r.category_id === id).length;
  if (recCount > 0) {
    errEl.textContent = `该分类仍被 ${recCount} 个记账模板引用，请先修改或删除相关模板。`;
    errEl.classList.remove('hidden');
    return;
  }

  if (!confirm(`确认永久删除分类「${cat ? `${cat.group_name} / ${cat.name}` : id}」？`)) return;
  const ok = await updateFinanceConfig(
    (cfg) => {
      cfg.categories = (cfg.categories || []).filter((c) => c.id !== id);
      cfg.budgets = (cfg.budgets || []).filter((b) => !(b.scope_type === 'category' && b.scope_key === id));
    },
    `feat(finance): delete category ${cat ? `${cat.group_name}/${cat.name}` : id}`,
    '分类已删除',
  );
  if (ok) closeDialog(el('categoryDialog'));
}

export async function addCategoryGroup() {
  const kind = state.settingsCatKind;
  const kindLabel = kind === 'income' ? '收入' : '支出';
  const groupName = (prompt(`请输入新的${kindLabel}大类名称（例如：育儿、旅行、投资）：`) || '').trim();
  if (!groupName) return;
  if (groupName.length > 24) {
    toast('大类名称请控制在 24 字以内', true);
    return;
  }
  if ((state.config.categories || []).some((c) => c.kind === kind && c.group_name === groupName)) {
    toast(`${kindLabel}大类「${groupName}」已存在`, true);
    return;
  }
  const firstLeafRaw = prompt(`请为「${groupName}」输入首个二级分类名称（留空默认「常规」）：`, '');
  if (firstLeafRaw === null) return;
  const firstLeaf = firstLeafRaw.trim() || '常规';

  const sameKindCats = (state.config.categories || []).filter((c) => c.kind === kind);
  const baseDefault = kind === 'income' ? 1000 : 10;
  const nextOrder = Math.max(baseDefault, ...sameKindCats.map((c) => Number(c.sort_order || baseDefault))) + 10;
  const payload = {
    id: makeId('cat'),
    kind,
    group_name: groupName,
    name: firstLeaf.slice(0, 24),
    sort_order: nextOrder,
    archived: 0,
    updated_at: new Date().toISOString(),
  };
  await updateFinanceConfig(
    (cfg) => {
      cfg.categories = cfg.categories || [];
      cfg.categories.push(payload);
    },
    `feat(finance): add category group ${groupName}/${payload.name}`,
    `已新增大类「${groupName}」`,
  );
}

async function renameCategoryGroup(kind, oldName) {
  const nextRaw = prompt(`重命名大类「${oldName}」：`, oldName);
  if (nextRaw === null) return;
  const newName = nextRaw.trim();
  if (!newName || newName === oldName) return;
  if (newName.length > 24) {
    toast('大类名称请控制在 24 字以内', true);
    return;
  }
  if ((state.config.categories || []).some((c) => c.kind === kind && c.group_name === newName)) {
    toast(`已存在同名大类「${newName}」，不支持通过重命名直接合并。`, true);
    return;
  }
  const nowIso = new Date().toISOString();
  await updateFinanceConfig(
    (cfg) => {
      for (const cat of cfg.categories || []) {
        if (cat.kind === kind && cat.group_name === oldName) {
          cat.group_name = newName;
          cat.updated_at = nowIso;
        }
      }
      if (kind === 'expense') {
        for (const b of cfg.budgets || []) {
          if (b.scope_type === 'group' && b.scope_key === oldName) {
            b.scope_key = newName;
            b.updated_at = nowIso;
          }
        }
      }
    },
    `feat(finance): rename category group ${oldName} -> ${newName}`,
    `大类已重命名为「${newName}」`,
  );
}

async function deleteCategoryGroup(kind, groupName) {
  const members = (state.config.categories || []).filter((c) => c.kind === kind && c.group_name === groupName);
  const ids = new Set(members.map((c) => c.id));
  const txCount = getAllTransactions().filter((t) => ids.has(t.category_id)).length;
  if (txCount > 0) {
    toast(`大类「${groupName}」下已有 ${txCount} 笔历史流水，无法直接删除；请先归档或将子类移至其他大类。`, true);
    return;
  }
  const recCount = (state.config.recurring || []).filter((r) => ids.has(r.category_id)).length;
  if (recCount > 0) {
    toast(`大类「${groupName}」仍被 ${recCount} 个记账模板引用，请先修改或删除相关模板。`, true);
    return;
  }
  if (!confirm(`确认永久删除一级大类「${groupName}」及其下全部 ${members.length} 个二级分类？`)) return;
  await updateFinanceConfig(
    (cfg) => {
      cfg.categories = (cfg.categories || []).filter((c) => !(c.kind === kind && c.group_name === groupName));
      cfg.budgets = (cfg.budgets || []).filter((b) => !(
        (b.scope_type === 'group' && b.scope_key === groupName)
        || (b.scope_type === 'category' && ids.has(b.scope_key))
      ));
    },
    `feat(finance): delete category group ${groupName}`,
    `已删除大类「${groupName}」`,
  );
}
