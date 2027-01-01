export const BOARDS_DIR = 'modules/boards';
export const BOARDS_INDEX_PATH = 'modules/boards/index.json';

const pendingDocTabs = new Map();
let listenerBound = false;

export function sanitizeBoardFilename(raw, { allowEmpty = true } = {}) {
  let s = String(raw ?? '').trim();
  if (!s) return allowEmpty ? '' : null;
  for (const prefix of ['modules/boards/', 'boards/', 'tasks/docs/']) {
    if (s.startsWith(prefix)) s = s.slice(prefix.length).trim();
  }
  if (!s || s.includes('..') || s.includes('\\') || s.includes('/') || /[\u0000-\u001f\u007f]/.test(s)) {
    return null;
  }
  if (!/\.html?$/i.test(s)) return null;
  return s;
}

function flushDocTab(win) {
  const entry = pendingDocTabs.get(win);
  if (!entry || !entry.ready || !entry.payload) return;
  pendingDocTabs.delete(win);
  if (!win.closed) win.postMessage(entry.payload, window.location.origin);
}

function sendDocTabError(win, msg, toast) {
  const entry = pendingDocTabs.get(win);
  if (entry) {
    entry.payload = { type: 'doc-error', message: msg };
    flushDocTab(win);
  }
  toast?.(msg, true);
}

function ensureMessageListener() {
  if (listenerBound) return;
  listenerBound = true;
  window.addEventListener('message', (event) => {
    if (event.origin !== window.location.origin || event.data?.type !== 'doc-ready') return;
    const win = event.source;
    const entry = win ? pendingDocTabs.get(win) : null;
    if (!entry) return;
    entry.ready = true;
    flushDocTab(win);
  });
}

export async function openBoardPreview(store, hasToken, filename, toast) {
  const clean = sanitizeBoardFilename(filename, { allowEmpty: false });
  if (!clean) {
    toast?.('看板文件名不合法', true);
    return;
  }
  ensureMessageListener();
  const fullPath = `${BOARDS_DIR}/${clean}`;
  const win = window.open('/modules/boards/doc.html', '_blank');
  if (!win) {
    toast?.('浏览器拦截了新标签页，请允许弹出窗口后重试', true);
    return;
  }
  pendingDocTabs.set(win, { ready: false, payload: null });

  try {
    let file = null;
    if (hasToken) {
      file = await store.readFile(fullPath);
    } else {
      file = await store.readCachedFile(fullPath);
      if (!file) throw new Error('尚未配置同步令牌且本地无缓存，请前往「数据同步」配置后重试');
    }
    if (!file || typeof file.text !== 'string') {
      sendDocTabError(win, `未找到看板文件：${fullPath}（请确认已上传至家庭私有数据仓库）`, toast);
      return;
    }
    const entry = pendingDocTabs.get(win);
    if (entry) {
      entry.payload = { type: 'render-doc', html: file.text };
      flushDocTab(win);
    }
  } catch (err) {
    sendDocTabError(win, err?.message || '读取看板失败，请稍后重试', toast);
  }
}
