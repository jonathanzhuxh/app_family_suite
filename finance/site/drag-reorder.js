// Shared drag-and-drop helpers (HTML5 desktop + handle-only touch pointer)
// for Finance account cards, category trees, and template groups/cards.

export function wireSimpleGridDrag(container, { itemSelector, handleSelector, onReorder }) {
  if (!container || container.dataset.dragWired) return;
  container.dataset.dragWired = '1';
  let dragged = null;
  let initialOrder = '';

  const snapshot = () => [...container.querySelectorAll(itemSelector)].map((n) => n.dataset.dragId || n.dataset.accountId || '').join(',');
  const clearStyles = () => {
    container.querySelectorAll('.dragging, .drag-over').forEach((n) => n.classList.remove('dragging', 'drag-over'));
  };

  container.addEventListener('dragstart', (e) => {
    const item = e.target.closest(itemSelector);
    if (!item || !container.contains(item)) return;
    dragged = item;
    initialOrder = snapshot();
    item.classList.add('dragging');
    if (e.dataTransfer) {
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData('text/plain', item.dataset.accountId || '');
    }
  });

  container.addEventListener('dragover', (e) => {
    if (!dragged) return;
    e.preventDefault();
    const target = e.target.closest(itemSelector);
    if (!target || target === dragged || !container.contains(target)) return;
    container.querySelectorAll('.drag-over').forEach((n) => n.classList.remove('drag-over'));
    target.classList.add('drag-over');
    const rect = target.getBoundingClientRect();
    const after = e.clientY > rect.top + rect.height / 2 || e.clientX > rect.left + rect.width / 2;
    container.insertBefore(dragged, after ? target.nextSibling : target);
  });

  container.addEventListener('dragend', () => {
    if (!dragged) return;
    clearStyles();
    const nextOrder = snapshot();
    dragged = null;
    if (nextOrder && nextOrder !== initialOrder) onReorder(container);
  });

  container.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'mouse') return;
    const handle = e.target.closest(handleSelector);
    if (!handle) return;
    const item = handle.closest(itemSelector);
    if (!item || !container.contains(item)) return;
    e.preventDefault();
    dragged = item;
    initialOrder = snapshot();
    item.classList.add('dragging');
    handle.setPointerCapture?.(e.pointerId);

    const onMove = (ev) => {
      if (!dragged) return;
      const hit = document.elementFromPoint(ev.clientX, ev.clientY);
      const target = hit?.closest?.(itemSelector);
      if (!target || target === dragged || !container.contains(target)) return;
      const rect = target.getBoundingClientRect();
      const after = ev.clientY > rect.top + rect.height / 2;
      container.insertBefore(dragged, after ? target.nextSibling : target);
    };
    const onEnd = () => {
      handle.removeEventListener('pointermove', onMove);
      handle.removeEventListener('pointerup', onEnd);
      handle.removeEventListener('pointercancel', onEnd);
      if (!dragged) return;
      clearStyles();
      const nextOrder = snapshot();
      dragged = null;
      if (nextOrder && nextOrder !== initialOrder) onReorder(container);
    };
    handle.addEventListener('pointermove', onMove);
    handle.addEventListener('pointerup', onEnd);
    handle.addEventListener('pointercancel', onEnd);
  });
}

export function wireTwoLevelDrag(container, {
  groupSelector,
  groupKeyAttr,
  itemSelector,
  listSelector,
  groupHandleSelector,
  itemHandleSelector,
  allowCrossGroup = true,
  onReorder,
  snapshot,
  onEnterGroup,
}) {
  if (!container || container.dataset.dragWired) return;
  container.dataset.dragWired = '1';
  let dragType = null;
  let draggedEl = null;
  let initialSnap = '';

  const clearStyles = () => {
    container.querySelectorAll('.dragging, .drag-over, .drag-over-group')
      .forEach((n) => n.classList.remove('dragging', 'drag-over', 'drag-over-group'));
  };

  const moveGroup = (clientY, elAt) => {
    const target = elAt?.closest?.(`${groupSelector}[${groupKeyAttr}]`);
    if (!target || target === draggedEl || !container.contains(target)) return;
    container.querySelectorAll('.drag-over, .drag-over-group').forEach((n) => n.classList.remove('drag-over', 'drag-over-group'));
    target.classList.add('drag-over');
    const rect = target.getBoundingClientRect();
    const after = clientY > rect.top + rect.height / 2;
    container.insertBefore(draggedEl, after ? target.nextSibling : target);
  };

  const moveItem = (clientX, clientY, elAt, useX) => {
    const targetItem = elAt?.closest?.(itemSelector);
    if (targetItem && targetItem !== draggedEl && container.contains(targetItem)) {
      container.querySelectorAll('.drag-over, .drag-over-group').forEach((n) => n.classList.remove('drag-over', 'drag-over-group'));
      targetItem.classList.add('drag-over');
      const rect = targetItem.getBoundingClientRect();
      const after = clientY > rect.top + rect.height / 2 || (useX && clientX > rect.left + rect.width / 2);
      targetItem.parentElement.insertBefore(draggedEl, after ? targetItem.nextSibling : targetItem);
      return;
    }
    if (!allowCrossGroup) return;
    const targetGroup = elAt?.closest?.(groupSelector);
    if (!targetGroup || !container.contains(targetGroup)) return;
    const targetList = elAt?.closest?.(listSelector) || targetGroup.querySelector(listSelector);
    if (targetList && draggedEl.parentElement !== targetList) {
      container.querySelectorAll('.drag-over, .drag-over-group').forEach((n) => n.classList.remove('drag-over', 'drag-over-group'));
      targetList.classList.add('drag-over-group');
      onEnterGroup?.(targetGroup, targetList);
      targetList.appendChild(draggedEl);
    }
  };

  const finish = () => {
    if (!draggedEl) return;
    clearStyles();
    const nextSnap = snapshot(container);
    draggedEl = null;
    dragType = null;
    if (nextSnap && nextSnap !== initialSnap) onReorder(container);
  };

  container.addEventListener('dragstart', (e) => {
    const item = e.target.closest(itemSelector);
    if (item && container.contains(item)) {
      e.stopPropagation();
      dragType = 'item';
      draggedEl = item;
      initialSnap = snapshot(container);
      item.classList.add('dragging');
      e.dataTransfer?.setData('text/plain', 'item');
      return;
    }
    const grp = e.target.closest(`${groupSelector}[${groupKeyAttr}]`);
    if (grp && grp.draggable && container.contains(grp)) {
      dragType = 'group';
      draggedEl = grp;
      initialSnap = snapshot(container);
      grp.classList.add('dragging');
      e.dataTransfer?.setData('text/plain', 'group');
    }
  });

  container.addEventListener('dragover', (e) => {
    if (!draggedEl || !dragType) return;
    e.preventDefault();
    if (dragType === 'group') moveGroup(e.clientY, e.target);
    else moveItem(e.clientX, e.clientY, e.target, true);
  });

  container.addEventListener('dragend', finish);

  container.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'mouse') return;
    const itemHandle = e.target.closest(itemHandleSelector);
    const grpHandle = e.target.closest(groupHandleSelector);
    const handle = itemHandle || grpHandle;
    if (!handle) return;
    const target = itemHandle ? handle.closest(itemSelector) : handle.closest(`${groupSelector}[${groupKeyAttr}]`);
    if (!target || !container.contains(target)) return;
    e.preventDefault();
    e.stopPropagation();
    dragType = itemHandle ? 'item' : 'group';
    draggedEl = target;
    initialSnap = snapshot(container);
    target.classList.add('dragging');
    handle.setPointerCapture?.(e.pointerId);

    const onMove = (ev) => {
      const hit = document.elementFromPoint(ev.clientX, ev.clientY);
      if (!hit) return;
      if (dragType === 'group') moveGroup(ev.clientY, hit);
      else moveItem(ev.clientX, ev.clientY, hit, false);
    };
    const onEnd = () => {
      handle.removeEventListener('pointermove', onMove);
      handle.removeEventListener('pointerup', onEnd);
      handle.removeEventListener('pointercancel', onEnd);
      finish();
    };
    handle.addEventListener('pointermove', onMove);
    handle.addEventListener('pointerup', onEnd);
    handle.addEventListener('pointercancel', onEnd);
  });
}
