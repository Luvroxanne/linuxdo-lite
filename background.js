// 后台服务（MV3 Service Worker）：登录态取数、自动过 CF、扩展更新检测、AI 流式速读与新帖蹲守提醒
if (typeof importScripts === 'function') {
  try { importScripts('utils.js'); } catch (e) {}
}

const WATCH_ALARM_NAME = 'ld-watch-topics';
const WATCH_INTERVAL_MINUTES = 5;
const WATCH_MAX_HITS = 30;
const ALLOWED_GM_HOSTS = new Set(['connect.linux.do', 'credit.linux.do']);

async function applyPanelBehavior() {
  try {
    const r = await chrome.storage.local.get('ld_settings');
    const s = r.ld_settings || {};
    const openOnClick = s.openSidebarOnClick !== false;
    if (chrome.sidePanel && chrome.sidePanel.setPanelBehavior) {
      await chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: openOnClick });
    }
  } catch (e) {}
}

async function syncWatchAlarm() {
  if (!chrome.alarms || !chrome.alarms.create || !chrome.alarms.clear) return;
  try {
    const r = await chrome.storage.local.get('ld_settings');
    const s = (r && r.ld_settings) || {};
    const hasKw = String(s.watchKeywords || '').trim().length > 0;
    if (s.watchEnabled && hasKw) {
      await chrome.alarms.create(WATCH_ALARM_NAME, { periodInMinutes: WATCH_INTERVAL_MINUTES });
    } else {
      await chrome.alarms.clear(WATCH_ALARM_NAME);
    }
  } catch (e) {}
}

async function updateWatchBadge(unreadCount) {
  if (!chrome.action || !chrome.action.setBadgeText) return;
  try {
    const n = Number(unreadCount) || 0;
    await chrome.action.setBadgeText({ text: n > 0 ? (n > 99 ? '99+' : String(n)) : '' });
    if (n > 0 && chrome.action.setBadgeBackgroundColor) {
      await chrome.action.setBadgeBackgroundColor({ color: '#ef4444' });
    }
  } catch (e) {}
}

async function restoreBadgeFromStorage() {
  try {
    const r = await chrome.storage.local.get('ld_watch_state');
    const st = (r && r.ld_watch_state) || {};
    const hits = Array.isArray(st.hits) ? st.hits : [];
    const unread = hits.filter(h => h && !h.seen).length;
    await updateWatchBadge(unread);
  } catch (e) {}
}

// 安装或更新时：绝不覆盖用户已有设置；若 local 为空则尝试从 chrome.storage.sync 恢复备份
chrome.runtime.onInstalled.addListener(async () => {
  try {
    const r = await chrome.storage.local.get('ld_settings');
    let existing = r && r.ld_settings;
    if (!existing || !Object.keys(existing).length) {
      try {
        const sr = await chrome.storage.sync.get('ld_settings_backup');
        if (sr && sr.ld_settings_backup && Object.keys(sr.ld_settings_backup).length) {
          existing = sr.ld_settings_backup;
        }
      } catch (e) {}
    }
    if (existing && Object.keys(existing).length) {
      await chrome.storage.local.set({ ld_settings: existing });
    }
  } catch (e) {}
  applyPanelBehavior();
  syncWatchAlarm();
  restoreBadgeFromStorage();
});

chrome.runtime.onStartup.addListener(() => {
  applyPanelBehavior();
  syncWatchAlarm();
  restoreBadgeFromStorage();
});

chrome.storage.onChanged.addListener((ch, area) => {
  if (area === 'local' && ch.ld_settings) {
    applyPanelBehavior();
    syncWatchAlarm();
  }
  if (area === 'local' && ch.ld_watch_state) {
    const st = ch.ld_watch_state.newValue || {};
    const unread = (Array.isArray(st.hits) ? st.hits : []).filter(h => h && !h.seen).length;
    updateWatchBadge(unread);
  }
});

// ---------- 话题列表 URL 组装（支持最热/最新/未读、板块过滤与分页） ----------
function buildTopicsUrl(opts) {
  const o = opts || {};
  const kind = o.kind || 'top';
  const page = Math.max(0, parseInt(o.page, 10) || 0);
  const catId = o.categoryId ? String(o.categoryId).trim() : '';
  const catSlug = o.categorySlug ? String(o.categorySlug).trim() : '';
  const feed = kind === 'new' ? 'latest' : (kind === 'unread' ? 'unread' : 'top');

  let path = '/' + feed + '.json';
  if (catId) {
    const seg = catSlug ? (encodeURIComponent(catSlug) + '/' + encodeURIComponent(catId)) : encodeURIComponent(catId);
    path = '/c/' + seg + '/l/' + feed + '.json';
  }
  const params = [];
  if (page > 0) params.push('page=' + page);
  return 'https://linux.do' + path + (params.length ? '?' + params.join('&') : '');
}

// ---------- 后台自动过 CF（单飞锁 + 冷却） ----------
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function waitTabComplete(tabId, timeout) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    let t = null;
    try { t = await chrome.tabs.get(tabId); } catch (e) { return false; }
    if (t.status === 'complete') return true;
    await sleep(350);
  }
  return false;
}

async function withHiddenTab(url, work, timeout, forceNew) {
  const pattern = new URL(url).origin + '/*';
  let tab = null;
  let created = false;
  if (!forceNew) {
    try { tab = (await chrome.tabs.query({ url: pattern }))[0] || null; } catch (e) {}
  }
  if (!tab) {
    tab = await chrome.tabs.create({ url: url, active: false });
    created = true;
  }
  const deadline = Date.now() + (timeout || 20000);
  try {
    await waitTabComplete(tab.id, Math.max(3000, deadline - Date.now()));
    let last = { ok: false, error: '页面未响应' };
    while (Date.now() < deadline) {
      try {
        const res = await work(tab.id);
        if (res && res.ok) return res;
        if (res && res.error) last = res;
        else last = res || last;
      } catch (e) {
        last = { ok: false, error: String(e.message || e) };
      }
      await sleep(900);
    }
    return last;
  } finally {
    if (created && tab && tab.id) { try { await chrome.tabs.remove(tab.id); } catch (e) {} }
  }
}

let cfPassPromise = null;
let lastCfPassAt = 0;

async function runAutoPassCF(kind, targetUrl) {
  if (cfPassPromise) return cfPassPromise;
  if (Date.now() - lastCfPassAt < 60000) {
    return { ok: false, error: '刚刚已尝试自动过验证，请稍后再试或手动打开论坛' };
  }
  lastCfPassAt = Date.now();
  cfPassPromise = (async () => {
    const jsonUrl = targetUrl || buildTopicsUrl({ kind: kind || 'top' });
    const msgPayload = targetUrl
      ? { type: 'fetch-via-page', kind: kind || 'top', url: targetUrl }
      : { type: 'fetch-via-page', kind: kind || 'top' };
    const work = async tabId => {
      try {
        const via = await chrome.tabs.sendMessage(tabId, msgPayload);
        if (via && via.ok) return via;
      } catch (e) {}
      try {
        const r = await fetch(jsonUrl, { credentials: 'include', cache: 'no-store', headers: { 'Accept': 'application/json' } });
        if (r.ok) {
          const text = await r.text();
          if (!text.trim().startsWith('<')) return { ok: true, data: JSON.parse(text), via: 'fetch' };
        }
      } catch (e) {}
      return { ok: false };
    };
    let res = await withHiddenTab('https://linux.do/', work, 25000);
    if (!res || !res.ok) {
      res = await withHiddenTab('https://linux.do/', work, 20000, true);
    }
    if (res && res.ok) return res;
    return { ok: false, error: '后台未能自动通过 Cloudflare（可能需要人工点击人机验证或更换节点）' };
  })();
  try { return await cfPassPromise; } finally { cfPassPromise = null; }
}

// 通用带凭证 JSON 拉取：先直连，失败复用已开标签页，最后按 allowAutoCF 决定是否后台过验证
async function fetchLinuxDoJson(url, opts) {
  const o = opts || {};
  let directErr = '';
  try {
    const r = await fetch(url, { credentials: 'include', cache: 'no-store', headers: { 'Accept': 'application/json' } });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const text = await r.text();
    if (text.trim().startsWith('<')) throw new Error('Cloudflare 验证页');
    return { ok: true, data: JSON.parse(text), via: 'fetch' };
  } catch (e) {
    directErr = String(e.message || e);
  }

  try {
    const tabs = await chrome.tabs.query({ url: 'https://linux.do/*' });
    for (const tab of tabs) {
      try {
        const msg = o.legacyKindOnly
          ? { type: 'fetch-via-page', kind: o.kind || 'top' }
          : { type: 'fetch-via-page', kind: o.kind || 'top', url: url };
        const via = await chrome.tabs.sendMessage(tab.id, msg);
        if (via && via.ok && via.data) return via;
      } catch (e) {}
    }
  } catch (e) {}

  if (o.allowAutoCF) {
    const auto = await runAutoPassCF(o.kind || 'top', o.legacyKindOnly ? undefined : url);
    if (auto && auto.ok) return auto;
    return { ok: false, error: (auto && auto.error) || directErr };
  }
  return { ok: false, error: directErr || '未能获取数据' };
}

// ---------- 扩展自身更新检测 ----------
const EXT_REPO = 'Luvroxanne/linuxdo-lite';

function compareSemver(a, b) {
  const pa = String(a || '').replace(/^v/i, '').split('.').map(n => parseInt(n, 10) || 0);
  const pb = String(b || '').replace(/^v/i, '').split('.').map(n => parseInt(n, 10) || 0);
  const len = Math.max(pa.length, pb.length, 3);
  for (let i = 0; i < len; i++) {
    const x = pa[i] || 0, y = pb[i] || 0;
    if (x > y) return 1;
    if (x < y) return -1;
  }
  return 0;
}

async function checkExtensionUpdate() {
  const currentVersion = (chrome.runtime.getManifest && chrome.runtime.getManifest().version) || '0.0.0';
  const relUrl = `https://api.github.com/repos/${EXT_REPO}/releases/latest`;
  const manifestUrls = [
    `https://fastly.jsdelivr.net/gh/${EXT_REPO}@main/manifest.json`,
    `https://cdn.jsdelivr.net/gh/${EXT_REPO}@main/manifest.json`,
    `https://raw.githubusercontent.com/${EXT_REPO}/main/manifest.json`
  ];
  const repoUrl = `https://github.com/${EXT_REPO}`;
  let latestVersion = '';
  let downloadUrl = `${repoUrl}/releases/latest`;
  let downloadKind = 'release';
  let releaseUrl = `${repoUrl}/releases/latest`;
  let notes = '';
  let source = 'release';

  try {
    const r = await fetch(relUrl, { cache: 'no-store', headers: { 'Accept': 'application/vnd.github+json' } });
    if (r.ok) {
      const j = await r.json();
      latestVersion = String(j.tag_name || j.name || '').replace(/^v/i, '');
      releaseUrl = j.html_url || releaseUrl;
      notes = String(j.body || '').slice(0, 300);
      const zipAsset = (j.assets || []).find(a => a && /^linuxdo-lite\.zip$/i.test(a.name || ''))
        || (j.assets || []).find(a => a && /\.zip$/i.test(a.name || ''));
      downloadUrl = (zipAsset && zipAsset.browser_download_url)
        || (latestVersion ? `${repoUrl}/releases/download/v${latestVersion}/linuxdo-lite.zip` : `${repoUrl}/releases/latest/download/linuxdo-lite.zip`);
    }
  } catch (e) {}

  if (!latestVersion) {
    source = 'manifest';
    let lastErr = '';
    for (const manifestUrl of manifestUrls) {
      try {
        const r2 = await fetch(manifestUrl, { cache: 'no-store', headers: { Accept: 'application/json' } });
        if (!r2.ok) { lastErr = 'HTTP ' + r2.status; continue; }
        const j2 = await r2.json();
        const v = String(j2.version || '').replace(/^v/i, '');
        if (v) { latestVersion = v; break; }
      } catch (e) { lastErr = String(e.message || e); }
    }
    if (!latestVersion) throw new Error('连不上 GitHub：' + (lastErr || '网络错误') + '。可开代理后重试，或手动下载最新 zip 覆盖更新');
    const zipUrl = `${repoUrl}/releases/download/v${latestVersion}/linuxdo-lite.zip`;
    let hasZip = false;
    try {
      const h = await fetch(zipUrl, { method: 'HEAD', cache: 'no-store' });
      hasZip = !!(h && h.ok);
    } catch (e) {}
    if (!hasZip) {
      try {
        const h2 = await fetch(`${repoUrl}/releases/latest/download/linuxdo-lite.zip`, { method: 'HEAD', cache: 'no-store' });
        hasZip = !!(h2 && h2.ok);
      } catch (e) {}
    }
    if (hasZip) {
      downloadUrl = zipUrl;
      downloadKind = 'release';
    } else {
      downloadUrl = `${repoUrl}/archive/refs/heads/main.zip`;
      downloadKind = 'source';
    }
    releaseUrl = repoUrl;
  }

  if (!latestVersion) throw new Error('未解析到远端版本号');
  const hasUpdate = compareSemver(latestVersion, currentVersion) > 0;
  return { ok: true, currentVersion, latestVersion, hasUpdate, downloadUrl, downloadKind, releaseUrl, notes, source };
}

// ---------- AI 速读 ----------
const AI_MAX_CHARS = 30000;
const AI_CHUNK_CHARS = 6000;
const AI_MAX_CHUNKS = 6;
const AI_CONCURRENCY = 3;

const AI_MAP_SYSTEM = '你在为一篇较长的 LINUX DO 社区帖做分段速读。把这一段压缩成 4-8 条要点，每条一行，只保留事实、结论、方法/链接、福利条件和关键争议；忽略纯水楼寒暄，不要编造。';

function aiSystemPrompt(style) {
  const parts = [
    '你是 LINUX DO 社区速读助手，把帖子压缩成 30 秒能读完的速读卡。用简体中文，严格按下面的 Markdown 结构输出，不要寒暄、不要复述要求、不要编造内容：',
    '## 一句话结论',
    '（不超过 45 字，直接讲清这篇帖子的核心内容、结论或福利/资源性质）',
    '## 核心要点',
    '- 3~6 条，每条不超过 55 字，只保留事实、操作步骤、资源限制或福利参与条件'
  ];
  if (style === 'deep') {
    parts.push('## 关键细节');
    parts.push('- 3~5 条技术细节、配置参数、踩坑点、配额/成本数据或反转时间线；没有就写“文中未提供”');
  }
  parts.push('## 讨论与分歧');
  parts.push('- 2~4 条评论区高赞补充、避坑提醒、反对意见或实测反馈；没有就写“评论区无明显分歧”');
  parts.push('## 值不值得读');
  parts.push('一句话说明适合谁读、能否直接跳过；文中若有开源仓库、工具名、接口或关键资源，直接点名');
  return parts.join('\n');
}

function aiChunk(text, maxChars) {
  const max = maxChars || AI_CHUNK_CHARS;
  const paragraphs = String(text || '').split(/\n{2,}/);
  const chunks = [];
  let cur = '';
  for (let i = 0; i < paragraphs.length; i++) {
    const p = paragraphs[i];
    if (p.length > max) {
      if (cur) { chunks.push(cur); cur = ''; }
      for (let j = 0; j < p.length; j += max) chunks.push(p.slice(j, j + max));
      continue;
    }
    if (cur && cur.length + p.length + 2 > max) { chunks.push(cur); cur = p; }
    else cur = cur ? cur + '\n\n' + p : p;
  }
  if (cur) chunks.push(cur);
  return chunks;
}

async function ensureHostPermissionChecked(baseUrl) {
  if (!chrome.permissions || !chrome.permissions.contains) return true;
  let originPattern = '';
  try {
    const u = new URL(baseUrl);
    originPattern = u.protocol + '//' + u.host + '/*';
  } catch (e) {
    throw new Error('AI 接口地址格式无效：' + baseUrl);
  }
  try {
    return await chrome.permissions.contains({ origins: [originPattern] });
  } catch (e) {
    return true;
  }
}

async function aiConfig() {
  const s = (await chrome.storage.local.get('ld_settings')).ld_settings || {};
  if (!s.aiKey) throw new Error('还没配置 AI Key：打开侧边栏 → 设置 → AI 总结，填一个 Key 就行');
  const base = String(s.aiBaseUrl || 'https://api.openai.com/v1').trim().replace(/\/+$/, '');
  const granted = await ensureHostPermissionChecked(base);
  if (!granted) {
    throw new Error('自定义接口域名尚未授权：请打开侧边栏 → 设置 → AI 总结，点击“测试连接”授权访问 ' + base);
  }
  return {
    key: s.aiKey,
    base: base,
    model: s.aiModel || 'gpt-4o-mini'
  };
}

function aiHttpError(status, body, base) {
  if (status === 401) return 'API Key 无效或没有权限（401），检查设置里的 Key';
  if (status === 403) return '接口拒绝访问（403），检查 Key 的模型权限或站点风控限制';
  if (status === 404) return '接口地址或模型名不对（404）：' + base + '（注意一般以 /v1 结尾）';
  if (status === 429) return '请求太频繁或额度用尽（429），稍后重试或切换模型';
  if (status >= 500) return '服务端错误（' + status + '），稍后重试';
  return 'HTTP ' + status + '：' + String(body || '').slice(0, 200);
}

async function aiChat(req) {
  let r;
  try {
    r = await fetch(req.base + '/chat/completions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + req.key },
      body: JSON.stringify({
        model: req.model,
        temperature: typeof req.temperature === 'number' ? req.temperature : 0.25,
        max_tokens: req.maxTokens || 1200,
        stream: !!req.stream,
        messages: req.messages
      }),
      signal: req.signal
    });
  } catch (e) {
    if (req.signal && req.signal.aborted) throw e;
    throw new Error('连接接口失败（' + req.base + '）：请确认地址可访问，或在设置页点“测试连接”授权该域名');
  }
  if (!r.ok) throw new Error(aiHttpError(r.status, await r.text().catch(function () { return ''; }), req.base));

  const ct = String((r.headers && r.headers.get && r.headers.get('content-type')) || '').toLowerCase();
  if (!req.stream || !r.body || (ct && ct.indexOf('text/event-stream') < 0)) {
    const j = await r.json();
    const text = (j.choices && j.choices[0] && j.choices[0].message && j.choices[0].message.content) || '';
    if (!text.trim()) throw new Error('接口没有返回内容');
    if (req.onDelta) req.onDelta(text);
    return { text: text, usage: j.usage || null };
  }

  const reader = r.body.getReader();
  const dec = new TextDecoder();
  let buf = '';
  let full = '';
  let usage = null;
  let done = false;
  while (!done) {
    const part = await reader.read();
    if (part.done) break;
    buf = (buf + dec.decode(part.value, { stream: true })).replace(/\r\n/g, '\n');
    let idx;
    while ((idx = buf.indexOf('\n\n')) >= 0) {
      const block = buf.slice(0, idx);
      buf = buf.slice(idx + 2);
      const lines = block.split('\n');
      for (let i = 0; i < lines.length; i++) {
        if (lines[i].indexOf('data:') !== 0) continue;
        const data = lines[i].slice(5).trim();
        if (data === '[DONE]') { done = true; break; }
        if (!data) continue;
        let j;
        try { j = JSON.parse(data); } catch (e) { continue; }
        if (j.usage) usage = j.usage;
        const d = (j.choices && j.choices[0] && ((j.choices[0].delta && j.choices[0].delta.content) || (j.choices[0].message && j.choices[0].message.content))) || '';
        if (d) { full += d; if (req.onDelta) req.onDelta(d); }
      }
      if (done) break;
    }
  }
  if (!full.trim()) throw new Error('接口没有返回内容');
  return { text: full, usage: usage };
}

async function aiMapLimit(items, limit, fn) {
  const results = new Array(items.length);
  let next = 0;
  const workers = [];
  const n = Math.min(limit, items.length);
  for (let w = 0; w < n; w++) {
    workers.push((async function () {
      while (next < items.length) {
        const i = next++;
        results[i] = await fn(items[i], i);
      }
    })());
  }
  await Promise.all(workers);
  return results;
}

async function runAiSummary(opts) {
  const send = opts.send || function () {};
  const cfg = await aiConfig();
  const style = opts.style === 'deep' ? 'deep' : 'brief';
  const full = String(opts.text || '').slice(0, AI_MAX_CHARS);
  if (!full.trim()) throw new Error('没拿到帖子正文，确认当前打开的是帖子页');

  const chunks = aiChunk(full, AI_CHUNK_CHARS).slice(0, AI_MAX_CHUNKS);
  const sys = aiSystemPrompt(style);
  const titleLine = opts.title ? '标题：' + opts.title + '\n\n' : '';
  let messages;

  if (chunks.length <= 1) {
    send({ type: 'stage', text: '正在生成速读卡…' });
    messages = [
      { role: 'system', content: sys },
      { role: 'user', content: titleLine + '正文：\n' + full }
    ];
  } else {
    send({ type: 'stage', text: '长帖分段速读：共 ' + chunks.length + ' 段…' });
    const partials = await aiMapLimit(chunks, AI_CONCURRENCY, async function (chunk, i) {
      const part = await aiChat({
        key: cfg.key,
        base: cfg.base,
        model: cfg.model,
        messages: [
          { role: 'system', content: AI_MAP_SYSTEM },
          { role: 'user', content: '第 ' + (i + 1) + '/' + chunks.length + ' 段：\n' + chunk }
        ],
        maxTokens: 500,
        stream: false,
        signal: opts.signal
      });
      send({ type: 'stage', text: '已速读 ' + (i + 1) + '/' + chunks.length + ' 段…' });
      return part.text.trim();
    });
    messages = [
      { role: 'system', content: sys },
      {
        role: 'user',
        content: titleLine + '以下是长帖按原文顺序分段速读后的要点，请据此汇总成最终速读卡：\n\n' +
          partials.map(function (p, i) { return '【第' + (i + 1) + '段】\n' + p; }).join('\n\n')
      }
    ];
    send({ type: 'stage', text: '正在汇总成速读卡…' });
  }

  const started = Date.now();
  const out = await aiChat({
    key: cfg.key,
    base: cfg.base,
    model: cfg.model,
    messages: messages,
    maxTokens: style === 'deep' ? 1600 : 1100,
    stream: opts.stream !== false,
    signal: opts.signal,
    onDelta: function (d) { send({ type: 'delta', text: d }); }
  });
  send({ type: 'stage', text: '' });
  return {
    text: out.text,
    meta: { model: cfg.model, style: style, chunks: chunks.length, chars: full.length, ms: Date.now() - started, usage: out.usage }
  };
}

// ---------- 免开帖话题详情提取（支持 Discourse filter=summary 高赞精选） ----------
async function fetchTopicDetailForAi(topicId) {
  const tid = String(topicId || '').replace(/\D/g, '');
  if (!tid) throw new Error('无效的话题 ID');
  const s = ((await chrome.storage.local.get('ld_settings')).ld_settings) || {};
  const allowAutoCF = s.autoCF !== false;

  const baseRes = await fetchLinuxDoJson(`https://linux.do/t/${tid}.json`, { allowAutoCF, kind: 'top' });
  if (!baseRes || !baseRes.ok || !baseRes.data) {
    throw new Error((baseRes && baseRes.error) || '无法读取帖子内容');
  }
  const baseJson = baseRes.data;
  let summaryJson = null;
  if (baseJson.has_summary || (baseJson.posts_count || 0) >= 35) {
    const sumRes = await fetchLinuxDoJson(`https://linux.do/t/${tid}.json?filter=summary`, { allowAutoCF: false, kind: 'top' });
    if (sumRes && sumRes.ok && sumRes.data) summaryJson = sumRes.data;
  }

  if (typeof LDUtils !== 'undefined' && LDUtils.buildTopicPayloadFromJson) {
    const payload = LDUtils.buildTopicPayloadFromJson(baseJson, summaryJson);
    if (!payload) throw new Error('帖子正文为空');
    return { ok: true, ...payload };
  }

  const posts = (baseJson.post_stream && baseJson.post_stream.posts) || [];
  const text = posts.map(p => '【' + (p.post_number || '') + '楼】' + (p.username || '匿名') + '\n' + String(p.cooked || '').replace(/<[^>]+>/g, ' ')).join('\n\n---\n\n');
  return {
    ok: true,
    topicId: tid,
    title: baseJson.title || '',
    meta: '回复 ' + (baseJson.posts_count || posts.length) + ' · 浏览 ' + (baseJson.views || 0),
    text: text,
    posts: baseJson.posts_count || posts.length,
    chars: text.length
  };
}

// ---------- Connect / LDC 取数复用封装 ----------
async function fetchConnectHtml() {
  const url = 'https://connect.linux.do/';
  try {
    const r = await fetch(url, { credentials: 'include', cache: 'no-store', headers: { 'Accept': 'text/html,application/xhtml+xml' } });
    const html = await r.text();
    if (r.ok && html.length > 1000 && html.includes('信任级别')) {
      return { ok: true, status: r.status, html, via: 'fetch' };
    }
  } catch (e) {}
  const res = await withHiddenTab(url, async tabId => {
    try {
      const r = await chrome.tabs.sendMessage(tabId, { type: 'get-page-html' });
      if (r && r.ok && r.html && r.html.includes('信任级别')) {
        return { ok: true, status: 200, html: r.html, via: 'tab' };
      }
    } catch (e) {}
    return { ok: false };
  }, 20000);
  if (res && res.ok) return res;
  return { ok: false, error: '没能读取 connect.linux.do，请确认已登录并已通过 Cloudflare' };
}

async function fetchLdcUserInfo() {
  const url = 'https://credit.linux.do/api/v1/oauth/user-info';
  try {
    const r = await fetch(url, { credentials: 'include', cache: 'no-store', headers: { 'Accept': 'application/json' } });
    const text = await r.text();
    if (r.status === 401) throw new Error('未登录 credit.linux.do');
    if (text.trim().startsWith('<')) throw new Error('被 Cloudflare 拦截（HTTP ' + r.status + '）');
    if (!r.ok) throw new Error('HTTP ' + r.status);
    return { ok: true, status: r.status, data: JSON.parse(text), text, via: 'fetch' };
  } catch (e) {}
  const res = await withHiddenTab('https://credit.linux.do/', async tabId => {
    try {
      const r = await chrome.tabs.sendMessage(tabId, { type: 'same-origin-fetch', url: url, accept: 'application/json' });
      if (r && r.ok && r.text && !r.text.trim().startsWith('<')) {
        return { ok: true, status: r.status || 200, data: JSON.parse(r.text), text: r.text, via: 'tab' };
      }
      if (r && r.status === 401) return { ok: false, status: 401, error: '未登录 credit.linux.do' };
    } catch (e) {}
    return { ok: false };
  }, 20000);
  if (res && res.ok) return res;
  return { ok: false, error: (res && res.error) || '没能读取 credit.linux.do，请确认已登录' };
}

// ---------- 新帖关键词蹲守提醒（零常驻内存，Alarm 唤醒） ----------
async function runWatchPoll(manual) {
  const sr = await chrome.storage.local.get(['ld_settings', 'ld_watch_state']);
  const s = (sr && sr.ld_settings) || {};
  const watchRaw = String(s.watchKeywords || '').trim();
  if (!manual && !s.watchEnabled) return { ok: true, skipped: true };
  if (!watchRaw) return { ok: false, error: '请先添加至少一个蹲帖关键词' };
  if (typeof LDUtils === 'undefined') return { ok: false, error: '匹配模块未就绪' };

  const watchRules = LDUtils.compileKeywordRules(watchRaw);
  if (!watchRules.length) return { ok: false, error: '没有有效的蹲帖关键词规则' };
  const blockUsers = LDUtils.compileUserRules(s.blockUsers || '');
  const blockKws = LDUtils.compileKeywordRules(s.blockKeywords || '');

  // 后台定时轮询保持静默，不主动新建隐藏页，避免打扰浏览
  const feedRes = await fetchLinuxDoJson('https://linux.do/latest.json', { allowAutoCF: !!manual && s.autoCF !== false, kind: 'new' });
  if (!feedRes || !feedRes.ok || !feedRes.data) {
    return { ok: false, error: (feedRes && feedRes.error) || '拉取最新帖失败' };
  }

  const data = feedRes.data;
  const usersById = {};
  ((data && data.users) || []).forEach(u => { if (u && u.id != null) usersById[u.id] = u.username || ''; });
  const topics = (data && data.topic_list && data.topic_list.topics) || [];
  if (!topics.length) return { ok: true, matched: 0, unread: 0 };

  const prevState = (sr && sr.ld_watch_state) || {};
  const prevLastId = Number(prevState.lastTopicId) || 0;
  const prevHits = Array.isArray(prevState.hits) ? prevState.hits : [];
  const existingIds = new Set(prevHits.map(h => h.id));
  const isBaselineInit = prevLastId === 0 && !manual;

  let maxId = prevLastId;
  const newHits = [];

  for (let i = 0; i < topics.length; i++) {
    const tp = topics[i];
    if (!tp || !tp.id || tp.pinned) continue;
    if (tp.id > maxId) maxId = tp.id;
    if (!manual && prevLastId > 0 && tp.id <= prevLastId) continue;
    if (existingIds.has(tp.id)) continue;

    const hay = (tp.title || '') + ' ' + (tp.excerpt || '') + ' ' + ((tp.tags || []).join(' '));
    if (LDUtils.matchKeyword(hay, blockKws)) continue;
    const names = [];
    if (tp.last_poster_username) names.push(tp.last_poster_username);
    (tp.posters || []).forEach(pr => { if (pr && pr.user_id != null && usersById[pr.user_id]) names.push(usersById[pr.user_id]); });
    if (LDUtils.matchUser(names, blockUsers)) continue;

    if (LDUtils.matchKeyword(hay, watchRules)) {
      newHits.push({
        id: tp.id,
        title: tp.title || '(无标题)',
        url: `https://linux.do/t/${tp.slug || 'topic'}/${tp.id}`,
        createdAt: tp.created_at || new Date().toISOString(),
        matchedAt: Date.now(),
        seen: false
      });
    }
  }

  const mergedHits = newHits.concat(prevHits).slice(0, WATCH_MAX_HITS);
  const unread = mergedHits.filter(h => !h.seen).length;
  await chrome.storage.local.set({
    ld_watch_state: {
      lastTopicId: maxId,
      checkedAt: Date.now(),
      hits: mergedHits
    }
  });
  await updateWatchBadge(unread);

  if (newHits.length > 0 && !isBaselineInit && s.watchNotify !== false && chrome.notifications && chrome.notifications.create) {
    const topHit = newHits[0];
    const more = newHits.length > 1 ? `（等 ${newHits.length} 条新命中）` : '';
    try {
      chrome.notifications.create('ld-watch-' + topHit.id, {
        type: 'basic',
        iconUrl: 'icons/icon128.png',
        title: 'LinuxDo 蹲帖命中' + more,
        message: topHit.title
      });
    } catch (e) {}
  }

  return { ok: true, matched: newHits.length, unread, totalHits: mergedHits.length };
}

if (chrome.alarms && chrome.alarms.onAlarm) {
  chrome.alarms.onAlarm.addListener(alarm => {
    if (alarm && alarm.name === WATCH_ALARM_NAME) {
      runWatchPoll(false).catch(() => {});
    }
  });
}

if (chrome.notifications && chrome.notifications.onClicked) {
  chrome.notifications.onClicked.addListener(async notifId => {
    if (!String(notifId || '').startsWith('ld-watch-')) return;
    const id = Number(String(notifId).replace('ld-watch-', ''));
    try {
      const r = await chrome.storage.local.get('ld_watch_state');
      const st = (r && r.ld_watch_state) || {};
      const hits = Array.isArray(st.hits) ? st.hits : [];
      const hit = hits.find(h => h && h.id === id);
      const targetUrl = (hit && hit.url) || (id ? `https://linux.do/t/topic/${id}` : 'https://linux.do/latest');
      if (hit) {
        hit.seen = true;
        await chrome.storage.local.set({ ld_watch_state: st });
      }
      await chrome.tabs.create({ url: targetUrl });
      if (chrome.notifications.clear) chrome.notifications.clear(notifId);
    } catch (e) {}
  });
}

// ---------- 流式 AI 总结通道 ----------
chrome.runtime.onConnect.addListener(function (port) {
  if (port.name !== 'ld-ai-summarize') return;
  let controller = null;
  port.onDisconnect.addListener(function () {
    if (controller) { try { controller.abort(); } catch (e) {} }
  });
  port.onMessage.addListener(function (msg) {
    if (!msg || msg.type !== 'summarize') return;
    controller = new AbortController();
    const send = function (m) { try { port.postMessage(m); } catch (e) {} };
    runAiSummary({ text: msg.text, style: msg.style, title: msg.title, signal: controller.signal, send: send, stream: true })
      .then(function (res) { send({ type: 'done', meta: res.meta }); })
      .catch(function (e) {
        if (controller.signal.aborted) send({ type: 'error', error: '已停止' });
        else send({ type: 'error', error: String(e.message || e) });
      });
  });
});

// ---------- 消息路由 ----------
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg.type === 'check-ext-update') { checkExtensionUpdate().then(sendResponse).catch(e => sendResponse({ ok: false, error: String(e.message || e) })); return true; }
  if (msg.type === 'auto-pass-cf') { runAutoPassCF(msg.kind, msg.url).then(sendResponse); return true; }
  if (msg.type === 'set-panel-behavior') { applyPanelBehavior().then(() => sendResponse({ ok: true })); return true; }
  if (msg.type === 'run-watch-now') { runWatchPoll(true).then(sendResponse).catch(e => sendResponse({ ok: false, error: String(e.message || e) })); return true; }
  if (msg.type === 'fetch-topic-detail') {
    fetchTopicDetailForAi(msg.topicId).then(sendResponse).catch(e => sendResponse({ ok: false, error: String(e.message || e) }));
    return true;
  }
  if (msg.type === 'fetch-categories') {
    (async () => {
      const s = ((await chrome.storage.local.get('ld_settings')).ld_settings) || {};
      const res = await fetchLinuxDoJson('https://linux.do/categories.json', { allowAutoCF: s.autoCF !== false, kind: 'top' });
      if (!res || !res.ok || !res.data) {
        sendResponse({ ok: false, error: (res && res.error) || '拉取分类失败' });
        return;
      }
      const rawCats = (res.data.category_list && res.data.category_list.categories) || [];
      const categories = [];
      rawCats.forEach(c => {
        if (!c || !c.id || !c.name) return;
        categories.push({ id: c.id, name: c.name, slug: c.slug || '', color: c.color || '0ea5e9', topic_count: c.topic_count || 0 });
      });
      sendResponse({ ok: true, categories });
    })();
    return true;
  }
  if (msg.type === 'fetch-connect') {
    fetchConnectHtml().then(sendResponse);
    return true;
  }
  if (msg.type === 'fetch-ldc') {
    fetchLdcUserInfo().then(sendResponse);
    return true;
  }
  // 安全受限的 GM 跨域桥接：仅向白名单内子站（connect.linux.do / credit.linux.do）开放 GET，供上游 IM 皮肤读取等级卡片
  if (msg.type === 'gm-xhr') {
    (async () => {
      try {
        const u = new URL(String(msg.url || ''));
        if (u.protocol !== 'https:' || !ALLOWED_GM_HOSTS.has(u.hostname)) {
          sendResponse({ ok: false, status: 403, error: '不允许的跨域目标：' + u.hostname });
          return;
        }
        if (String(msg.method || 'GET').toUpperCase() !== 'GET') {
          sendResponse({ ok: false, status: 405, error: '仅允许 GET 请求' });
          return;
        }
        if (u.hostname === 'connect.linux.do' && (u.pathname === '/' || u.pathname === '')) {
          const cRes = await fetchConnectHtml();
          if (cRes && cRes.ok) sendResponse({ ok: true, status: 200, responseText: cRes.html });
          else sendResponse({ ok: false, status: 502, error: (cRes && cRes.error) || '读取 Connect 失败' });
          return;
        }
        if (u.hostname === 'credit.linux.do' && u.pathname === '/api/v1/oauth/user-info') {
          const lRes = await fetchLdcUserInfo();
          if (lRes && lRes.ok) sendResponse({ ok: true, status: 200, responseText: lRes.text || JSON.stringify(lRes.data) });
          else sendResponse({ ok: false, status: 502, error: (lRes && lRes.error) || '读取 LDC 失败' });
          return;
        }
        const r = await fetch(u.href, { credentials: 'include', cache: 'no-store', headers: msg.headers || {} });
        const text = await r.text();
        sendResponse({ ok: r.ok, status: r.status, responseText: text });
      } catch (e) {
        sendResponse({ ok: false, status: 0, error: String(e.message || e) });
      }
    })();
    return true;
  }
  if (msg.type === 'fetch-level') {
    (async () => {
      const tabs = await chrome.tabs.query({ url: 'https://linux.do/*' });
      for (const tab of tabs) {
        try { const r = await chrome.tabs.sendMessage(tab.id, { type: 'get-level-data' }); if (r && r.ok) { sendResponse(r); return; } } catch (e) {}
      }
      const res = await withHiddenTab('https://linux.do/', async tabId => {
        try { return await chrome.tabs.sendMessage(tabId, { type: 'get-level-data' }); }
        catch (e) { return { ok: false }; }
      }, 25000, true);
      if (res && res.ok) sendResponse(res);
      else sendResponse({ ok: false, error: (res && res.error) || '没能读取等级数据，请确认已登录 linux.do' });
    })();
    return true;
  }
  if (msg.type === 'fetch-title') {
    fetch(msg.url, { credentials: 'omit', headers: { 'Accept': 'text/html,application/xhtml+xml' } })
      .then(async r => {
        if (!r.ok) throw new Error('HTTP ' + r.status);
        const html = await r.text();
        const m = html.match(/<title[^>]*>([^<]+)<\/title>/i);
        const title = m ? m[1].replace(/\s+/g, ' ').trim() : '';
        if (!title) throw new Error('没有 title');
        sendResponse({ ok: true, title });
      })
      .catch(e => sendResponse({ ok: false, error: String(e.message || e) }));
    return true;
  }
  if (msg.type === 'ai-test') {
    (async () => {
      try {
        const cfg = await aiConfig();
        let lastErr = '';
        try {
          const r = await fetch(cfg.base + '/models', { headers: { 'Authorization': 'Bearer ' + cfg.key } });
          if (r.ok) { sendResponse({ ok: true }); return; }
          lastErr = 'GET /models 返回 HTTP ' + r.status;
        } catch (e) { lastErr = '连不上 ' + cfg.base + '：' + (e.message || e); }
        try {
          const r2 = await fetch(cfg.base + '/chat/completions', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + cfg.key },
            body: JSON.stringify({ model: cfg.model, max_tokens: 1, messages: [{ role: 'user', content: 'hi' }] })
          });
          if (r2.ok) { sendResponse({ ok: true }); return; }
          throw new Error('POST /chat/completions 返回 HTTP ' + r2.status + '：' + (await r2.text()).slice(0, 200));
        } catch (e) { throw new Error(lastErr + '；聊天接口也失败：' + (e.message || e)); }
      } catch (e) { sendResponse({ ok: false, error: String(e.message || e) }); }
    })();
    return true;
  }
  if (msg.type === 'ai-summarize') {
    (async () => {
      try {
        const res = await runAiSummary({ text: msg.text, style: msg.style, title: msg.title, stream: false });
        sendResponse({ ok: true, summary: res.text, meta: res.meta });
      } catch (e) { sendResponse({ ok: false, error: String(e.message || e) }); }
    })();
    return true;
  }
  if (msg.type !== 'fetch-topics') return;
  (async () => {
    const customFilter = !!(msg.categoryId || (Number(msg.page) > 0) || msg.kind === 'unread');
    const url = buildTopicsUrl({ kind: msg.kind, categoryId: msg.categoryId, categorySlug: msg.categorySlug, page: msg.page });
    let directErr = '';
    try {
      const r = await fetch(url, { credentials: 'include', cache: 'no-store', headers: { 'Accept': 'application/json' } });
      if (r.status === 403 && msg.kind === 'unread') throw new Error('需要先登录 linux.do 才能查看未读跟踪帖');
      if (!r.ok) throw new Error('HTTP ' + r.status);
      const text = await r.text();
      if (text.trim().startsWith('<')) throw new Error('Cloudflare 验证页');
      sendResponse({ ok: true, data: JSON.parse(text), via: 'fetch' });
      return;
    } catch (e) {
      directErr = String(e.message || e);
    }
    if (msg.kind === 'unread' && directErr.includes('需要先登录')) {
      sendResponse({ ok: false, error: directErr });
      return;
    }
    const auto = await runAutoPassCF(msg.kind, customFilter ? url : undefined);
    if (auto && auto.ok) sendResponse(auto);
    else sendResponse({ ok: false, error: (auto && auto.error) || directErr });
  })();
  return true;
});
