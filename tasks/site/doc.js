'use strict';

(function () {
  var statusEl = document.getElementById('status');
  var frameEl = document.getElementById('doc-frame');
  var encoder = new TextEncoder();
  var rendered = false;

  function toDataUrl(mime, text) {
    var bytes = encoder.encode(String(text || ''));
    var bin = '';
    var chunk = 0x8000;
    for (var i = 0; i < bytes.length; i += chunk) {
      bin += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
    }
    return 'data:' + mime + ';base64,' + btoa(bin);
  }

  function buildSandboxedHtml(rawHtml) {
    var doc = new DOMParser().parseFromString(String(rawHtml || ''), 'text/html');
    var head = doc.head || doc.documentElement;

    var styles = Array.prototype.slice.call(doc.querySelectorAll('style'));
    for (var i = 0; i < styles.length; i += 1) {
      var st = styles[i];
      var link = doc.createElement('link');
      link.rel = 'stylesheet';
      link.href = toDataUrl('text/css;charset=utf-8', st.textContent || '');
      st.parentNode.replaceChild(link, st);
    }

    var inlineStyled = Array.prototype.slice.call(doc.querySelectorAll('[style]'));
    if (inlineStyled.length) {
      var extraCss = [];
      for (var j = 0; j < inlineStyled.length; j += 1) {
        var el = inlineStyled[j];
        var val = el.getAttribute('style');
        el.removeAttribute('style');
        if (val && val.trim()) {
          var cls = 'doc-inl-' + j;
          el.classList.add(cls);
          extraCss.push('.' + cls + '{' + val + '}');
        }
      }
      if (extraCss.length) {
        var extraLink = doc.createElement('link');
        extraLink.rel = 'stylesheet';
        extraLink.href = toDataUrl('text/css;charset=utf-8', extraCss.join('\n'));
        head.appendChild(extraLink);
      }
    }

    var scripts = Array.prototype.slice.call(doc.querySelectorAll('script'));
    for (var k = 0; k < scripts.length; k += 1) {
      var sc = scripts[k];
      if (sc.hasAttribute('src')) continue;
      var mime = (sc.getAttribute('type') || '').trim().toLowerCase();
      if (mime && mime !== 'text/javascript' && mime !== 'application/javascript' && mime !== 'module') {
        continue;
      }
      var nextSc = doc.createElement('script');
      if (mime === 'module') nextSc.type = 'module';
      nextSc.src = toDataUrl('text/javascript;charset=utf-8', sc.textContent || '');
      sc.parentNode.replaceChild(nextSc, sc);
    }

    return {
      title: doc.title || '材料预览',
      html: '<!doctype html>\n' + doc.documentElement.outerHTML,
    };
  }

  function showError(msg) {
    statusEl.textContent = String(msg || '加载材料失败');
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
      var built = buildSandboxedHtml(data.html);
      document.title = built.title;
      frameEl.srcdoc = built.html;
      frameEl.hidden = false;
      statusEl.hidden = true;
    }
  });

  if (window.opener) {
    window.opener.postMessage({ type: 'doc-ready' }, window.location.origin);
  } else {
    showError('请从 Family Tasks 页面点击「查看材料」打开此页。');
  }
})();
