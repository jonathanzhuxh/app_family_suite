'use strict';

(function () {
  var statusEl = document.getElementById('status');
  var frameEl = document.getElementById('doc-frame');
  var rendered = false;

  function extractTitle(rawHtml) {
    try {
      var doc = new DOMParser().parseFromString(String(rawHtml || ''), 'text/html');
      return (doc && doc.title ? doc.title : '').trim() || '看板预览';
    } catch (_) {
      return '看板预览';
    }
  }

  function showError(msg) {
    statusEl.textContent = String(msg || '加载看板失败');
    statusEl.className = 'doc-viewer-status is-error';
    statusEl.hidden = false;
    frameEl.hidden = true;
    document.title = '加载失败';
  }

  window.addEventListener('message', function (event) {
    if (event.origin !== window.location.origin || event.source !== window.opener) return;
    var data = event.data;
    if (!data || typeof data !== 'object') return;

    if (data.type === 'doc-error') {
      showError(data.message);
      return;
    }

    if (data.type === 'render-doc' && typeof data.html === 'string' && !rendered) {
      rendered = true;
      try { window.opener = null; } catch (_) {}
      document.title = extractTitle(data.html);
      frameEl.srcdoc = data.html;
      frameEl.hidden = false;
      statusEl.hidden = true;
    }
  });

  if (window.opener) {
    window.opener.postMessage({ type: 'doc-ready' }, window.location.origin);
  } else {
    showError('请从 Family Suite 的 Boards 或 Tasks 页面点击预览打开此页。');
  }
})();
