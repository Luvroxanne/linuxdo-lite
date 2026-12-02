// GM 垫片（外链文件）：在页面主世界提供 GM_xmlhttpRequest / unsafeWindow。
// 同源请求直接走页面 fetch；跨域子站（connect.linux.do / credit.linux.do）通过 content.js 桥接到扩展后台拉取，绕过页面 CORS 限制。
(function () {
  if (typeof window.GM_xmlhttpRequest === 'function') return;
  window.unsafeWindow = window;

  function isCrossOrigin(rawUrl) {
    try {
      var u = new URL(rawUrl, location.href);
      return u.origin !== location.origin;
    } catch (e) {
      return false;
    }
  }

  window.GM_xmlhttpRequest = function (o) {
    o = o || {};
    var url = o.url || '';
    if (isCrossOrigin(url)) {
      var reqId = 'gmxhr_' + Date.now() + '_' + Math.random().toString(36).slice(2);
      var finished = false;
      var timer = setTimeout(function () {
        if (finished) return;
        finished = true;
        window.removeEventListener('message', onReply);
        if (o.ontimeout) o.ontimeout();
        else if (o.onerror) o.onerror(new Error('GM_xmlhttpRequest timeout'));
      }, o.timeout || 22000);

      function onReply(e) {
        if (e.source !== window || !e.data || e.data.source !== 'ld-lite-gm-xhr-res' || e.data.reqId !== reqId) return;
        finished = true;
        clearTimeout(timer);
        window.removeEventListener('message', onReply);
        if (e.data.ok) {
          var txt = e.data.responseText || '';
          if (o.onload) o.onload({ status: e.data.status || 200, responseText: txt, response: txt });
        } else if (o.onerror) {
          o.onerror(new Error(e.data.error || ('HTTP ' + (e.data.status || 0))));
        }
      }

      window.addEventListener('message', onReply);
      window.postMessage({
        source: 'ld-lite-gm-xhr',
        reqId: reqId,
        url: url,
        method: o.method || 'GET',
        headers: o.headers || {}
      }, '*');
      return;
    }

    var c = new AbortController();
    var t = o.timeout ? setTimeout(function () { c.abort(); if (o.ontimeout) o.ontimeout(); }, o.timeout) : null;
    fetch(url, { method: o.method || 'GET', credentials: 'include', headers: o.headers || {}, signal: c.signal }).then(function (r) {
      if (t) clearTimeout(t);
      return r.text().then(function (x) { if (o.onload) o.onload({ status: r.status, responseText: x, response: x }); });
    }).catch(function (e) {
      if (t) clearTimeout(t);
      if (e && e.name === 'AbortError') return;
      if (o.onerror) o.onerror(e);
    });
  };
})();
