// LinuxDo 看帖 Lite - content.js：论坛页增强、精确/正则屏蔽、高赞 AI 速读、双向老板键与跨域桥接
const DEFAULTS = {
  theme: 'default', newTab: true, showTime: true, showFloor: false,
  hideSignature: true, hideImages: false, onlyOP: false, privacy: false,
  blockUsers: '', blockKeywords: '', quickReplies: '感谢分享！\n学习了，收藏了\n+1，支持一下', quickReplyBtn: true,
  customCSS: '', bossKey: true, openSidebarOnClick: true, floatSidebar: false, floatOpen: false,
  upstreamIM: false, upstreamSkin: 'dingtalk', upstreamVersion: '1.3.7', hideRead: true, readBoost: false, autoCF: true,
  aiStyle: 'brief'
};

const MAX_READ_TOPICS = 400;
const BOSS_ICON_SVG = 'data:image/svg+xml;utf8,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="6" fill="#217346"/><path d="M8 9h16v3H8zm0 6h16v3H8zm0 6h10v3H8z" fill="#fff"/></svg>');
const WORK_TITLES = ['项目进度同步', '需求评审纪要', '本周工作汇报', '接口联调记录', '测试用例评审', '上线检查清单', '技术方案讨论', '会议纪要-周会'];

const markedReadSession = new Set();
let lastMarkedTopic = '';

async function markReadHere(id) {
  const sid = id ? String(id) : '';
  if (!sid || markedReadSession.has(sid)) return;
  markedReadSession.add(sid);
  try {
    const r = await chrome.storage.local.get('ld_read_topics');
    const read = r.ld_read_topics || {};
    read[sid] = Date.now();
    const keys = Object.keys(read);
    if (keys.length > MAX_READ_TOPICS) {
      keys.sort((a, b) => read[b] - read[a]).slice(MAX_READ_TOPICS).forEach(k => delete read[k]);
    }
    await chrome.storage.local.set({ ld_read_topics: read });
  } catch (e) {}
}

function markReadCurrentTopic() {
  const m = location.pathname.match(/\/t\/[^/]+\/(\d+)/);
  const tid = m ? m[1] : '';
  if (tid && tid !== lastMarkedTopic) {
    lastMarkedTopic = tid;
    markReadHere(tid);
  }
}

let S = { ...DEFAULTS };
let onlyOPOn = false;
let cachedBlockRules = { users: new Set(), keywords: [] };
let privacyActive = false;

function refreshBlockRules() {
  cachedBlockRules = {
    users: LDUtils.compileUserRules(S.blockUsers || ''),
    keywords: LDUtils.compileKeywordRules(S.blockKeywords || '')
  };
}

async function loadSettings() {
  try {
    const r = await chrome.storage.local.get(['ld_settings', 'ld_boss_active']);
    S = { ...DEFAULTS, ...(r.ld_settings || {}) };
    applyBossOverlay(!!(r && r.ld_boss_active));
  } catch (e) {}
  refreshBlockRules();
  applyTheme();
  applyCustomCSS();
}

function applyTheme() {
  const h = document.documentElement;
  h.classList.remove('ld-theme-dark', 'ld-theme-eye', 'ld-theme-moyu', 'ld-theme-dingtalk', 'ld-theme-feishu', 'ld-im');
  if (S.theme === 'dark') h.classList.add('ld-theme-dark');
  if (S.theme === 'eye') h.classList.add('ld-theme-eye');
  if (S.theme === 'moyu') h.classList.add('ld-theme-moyu');

  const upstreamOn = S.upstreamIM !== false && ['dingtalk', 'feishu', 'wecom'].includes(S.theme);
  if (upstreamOn) {
    try { localStorage.setItem('linuxdo-im-skin', S.theme); localStorage.setItem('linuxdo-im-view', 'im'); } catch (e) {}
  }
  h.classList.toggle('ld-hide-sig', !!S.hideSignature);
  h.classList.toggle('ld-hide-img', !!S.hideImages);
  h.classList.toggle('ld-privacy', !!S.privacy);
  applyPrivacy();
  const oldSw = document.getElementById('ld-skin-switcher');
  if (oldSw) oldSw.remove();
}

function applyPrivacy() {
  if (!S.privacy && !privacyActive) return;
  privacyActive = !!S.privacy;
  document.querySelectorAll('.topic-list-item a.title, .main-link a.title').forEach(a => {
    if (S.privacy) {
      if (!a.dataset.orig) a.dataset.orig = a.textContent;
      if (!a.dataset.privacyTitle) a.dataset.privacyTitle = WORK_TITLES[Math.floor(Math.random() * WORK_TITLES.length)];
      a.textContent = a.dataset.privacyTitle;
    } else if (a.dataset.orig) {
      a.textContent = a.dataset.orig;
      delete a.dataset.orig;
      delete a.dataset.privacyTitle;
    }
  });
  document.querySelectorAll('img.avatar').forEach(img => {
    const parent = img.parentElement;
    if (S.privacy) {
      img.style.display = 'none';
      if (parent && !parent.querySelector('.ld-privacy-avatar')) {
        const s = document.createElement('span');
        s.className = 'ld-privacy-avatar';
        s.textContent = (img.alt || '工').trim().charAt(0) || '工';
        parent.insertBefore(s, img);
      }
    } else {
      img.style.display = '';
      if (parent) parent.querySelectorAll('.ld-privacy-avatar').forEach(x => x.remove());
    }
  });
}

// Ctrl+K 全局搜索：安全转义标题，避免注入
function openSearch() {
  if (document.getElementById('ld-search-overlay')) return;
  const ov = document.createElement('div');
  ov.id = 'ld-search-overlay';
  ov.innerHTML = '<div id="ld-search-box"><input placeholder="搜帖子 / 关键词，Ctrl+K 打开，Esc 关闭" autofocus><div class="res"></div><div style="color:#888;font-size:12px;margin-top:8px">回车打开第一个结果</div></div>';
  ov.onclick = e => { if (e.target === ov) ov.remove(); };
  document.body.appendChild(ov);
  const input = ov.querySelector('input');
  const res = ov.querySelector('.res');
  let t = null;
  input.oninput = () => {
    clearTimeout(t);
    t = setTimeout(async () => {
      const q = input.value.trim();
      if (!q) { res.innerHTML = ''; return; }
      try {
        const r = await fetch('/search.json?q=' + encodeURIComponent(q), { credentials: 'include' });
        const j = await r.json();
        const topics = (j.topics || []).slice(0, 12);
        res.innerHTML = '';
        if (!topics.length) {
          res.innerHTML = '<div style="padding:8px;color:#888">没搜到相关帖子</div>';
          return;
        }
        topics.forEach(x => {
          const a = document.createElement('a');
          a.href = `/t/${x.slug || 'topic'}/${x.id}`;
          a.textContent = x.title || '(无标题)';
          res.appendChild(a);
        });
      } catch (e) {
        res.innerHTML = '<div style="padding:8px;color:#d33">搜索失败，可能被 Cloudflare 拦截</div>';
      }
    }, 280);
  };
  input.onkeydown = e => {
    if (e.key === 'Enter') {
      const a = res.querySelector('a');
      if (a) location.href = a.getAttribute('href');
    }
  };
}

function applyCustomCSS() {
  let el = document.getElementById('ld-custom-css');
  if (!el) {
    el = document.createElement('style');
    el.id = 'ld-custom-css';
    document.head.appendChild(el);
  }
  el.textContent = S.customCSS || '';
}

// --- 统一精确用户名匹配 + 正则/关键词匹配 ---
function collectElementNames(el) {
  const names = new Set();
  if (!el) return [];
  el.querySelectorAll('a[href^="/u/"]').forEach(a => {
    const m = (a.getAttribute('href') || '').match(/^\/u\/([^/?#]+)/);
    if (m) {
      try { names.add(LDUtils.normalizeUsername(decodeURIComponent(m[1]))); }
      catch (e) { names.add(LDUtils.normalizeUsername(m[1])); }
    }
    const t = LDUtils.normalizeUsername(a.textContent || '');
    if (t) names.add(t);
  });
  el.querySelectorAll('[data-user-card]').forEach(n => {
    const v = LDUtils.normalizeUsername(n.getAttribute('data-user-card') || '');
    if (v) names.add(v);
  });
  el.querySelectorAll('.username, .full-name, .im-conv-name, .im-msg-name').forEach(n => {
    const v = LDUtils.normalizeUsername(n.textContent || '');
    if (v) names.add(v);
  });
  el.querySelectorAll('img.avatar[title], img.avatar[alt]').forEach(img => {
    const raw = img.getAttribute('title') || img.getAttribute('alt') || '';
    const firstPart = raw.split(/\s*[-—·|]\s*/)[0];
    const v = LDUtils.normalizeUsername(firstPart);
    if (v) names.add(v);
  });
  return [...names];
}

let imBlockingApplied = false;
function enhanceIMBlocking() {
  const { users, keywords } = cachedBlockRules;
  const hasRules = users.size > 0 || keywords.length > 0;
  if (!hasRules && !imBlockingApplied) return;
  imBlockingApplied = hasRules;
  document.querySelectorAll('.im-conv').forEach(row => {
    if (!hasRules) { row.style.display = ''; return; }
    const blocked = (users.size && LDUtils.matchUser(collectElementNames(row), users))
      || (keywords.length && LDUtils.matchKeyword(row.textContent || '', keywords));
    row.style.display = blocked ? 'none' : '';
  });
  document.querySelectorAll('.im-msg').forEach(msg => {
    if (!hasRules) { msg.style.display = ''; return; }
    const body = (msg.querySelector('.im-msg-content') || msg).textContent || '';
    const blocked = (users.size && LDUtils.matchUser(collectElementNames(msg), users))
      || (keywords.length && LDUtils.matchKeyword(body, keywords));
    msg.style.display = blocked ? 'none' : '';
  });
}

let listBlockingApplied = false;
function enhanceList() {
  const { users, keywords } = cachedBlockRules;
  const hasRules = users.size > 0 || keywords.length > 0;
  if (S.newTab || S.showTime || hasRules || listBlockingApplied) {
    listBlockingApplied = hasRules;
    document.querySelectorAll('.topic-list-item, tr[data-topic-id]').forEach(row => {
      const link = (S.newTab || S.showTime) ? row.querySelector('a.title, .main-link a, a.raw-topic-link') : null;
      if (link && S.newTab && link.getAttribute('target') !== '_blank') link.setAttribute('target', '_blank');
      if (hasRules) {
        const blocked = (users.size && LDUtils.matchUser(collectElementNames(row), users))
          || (keywords.length && LDUtils.matchKeyword(row.textContent || '', keywords));
        row.style.display = blocked ? 'none' : '';
      } else if (row.style.display === 'none') {
        row.style.display = '';
      }
      if (link && S.showTime && !row.querySelector('.ld-time-badge')) {
        const t = row.querySelector('time[datetime]');
        if (t && t.getAttribute('datetime')) {
          const d = new Date(t.getAttribute('datetime'));
          const b = document.createElement('span');
          b.className = 'ld-time-badge';
          b.textContent = (d.getMonth() + 1) + '-' + d.getDate() + ' ' + String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
          if (link.parentElement) link.parentElement.appendChild(b);
        }
      }
    });
  }
  enhanceIMBlocking();
}

// --- 帖子页：真实楼层号 / 只看楼主 / 楼层屏蔽 ---
function getPostNumber(p, i) {
  if (postNumberMap && p.dataset && p.dataset.postId && postNumberMap[p.dataset.postId]) return String(postNumberMap[p.dataset.postId]);
  const byId = p.querySelector && p.querySelector('[data-post-id]');
  if (byId && postNumberMap && postNumberMap[byId.dataset.postId]) return String(postNumberMap[byId.dataset.postId]);
  const direct = p.dataset && p.dataset.postNumber;
  if (direct && /^\d+$/.test(direct)) return direct;
  const inner = p.querySelector && p.querySelector('[data-post-number]');
  if (inner && inner.dataset.postNumber && /^\d+$/.test(inner.dataset.postNumber)) return inner.dataset.postNumber;
  const dateLink = p.querySelector && (p.querySelector('a.post-date') || p.querySelector('.topic-meta-data a[href*="/t/"]') || p.querySelector('a[href*="#post_"]'));
  if (dateLink) {
    const m = (dateLink.getAttribute('href') || '').match(/\/t\/[^/]+\/\d+\/(\d+)/);
    if (m) return m[1];
  }
  return String(i + 1);
}

let postNumberMap = null, postNumberTopic = null;
async function fetchPostNumbers() {
  const m = location.pathname.match(/\/t\/[^/]+\/(\d+)/);
  if (!S.showFloor || !m) {
    if (postNumberMap) { postNumberMap = null; postNumberTopic = null; }
    return;
  }
  if (postNumberTopic === m[1] && postNumberMap) return;
  try {
    const r = await fetch(`/t/${m[1]}.json`, { credentials: 'include', headers: { 'Accept': 'application/json' } });
    if (!r.ok) return;
    const j = await r.json();
    const posts = (j.post_stream && j.post_stream.posts) || [];
    const map = {};
    posts.forEach(x => { if (x.id != null && x.post_number != null) map[String(x.id)] = x.post_number; });
    if (Object.keys(map).length) { postNumberMap = map; postNumberTopic = m[1]; enhancePosts(); }
  } catch (e) {}
}

let postsTouched = false;
function enhancePosts() {
  const { users, keywords } = cachedBlockRules;
  const hasRules = users.size > 0 || keywords.length > 0;
  if (!S.showFloor && !onlyOPOn && !hasRules && !postsTouched) return;
  postsTouched = !!(S.showFloor || onlyOPOn || hasRules);
  const posts = [...document.querySelectorAll('.topic-post, article[data-post-id]')];
  if (!posts.length) return;
  const opEl = onlyOPOn ? posts[0].querySelector('.username, .names .username a') : null;
  const opName = opEl ? opEl.textContent.trim() : '';
  posts.forEach((p, i) => {
    if (S.showFloor) {
      const num = getPostNumber(p, i) + '楼';
      const old = p.querySelector('.ld-floor');
      if (old) { if (old.textContent !== num) old.textContent = num; }
      else {
        const b = document.createElement('span');
        b.className = 'ld-floor';
        b.textContent = num;
        p.style.position = 'relative';
        p.appendChild(b);
      }
    } else {
      const old = p.querySelector('.ld-floor');
      if (old) old.remove();
    }
    let isBlockedPost = false;
    if (hasRules) {
      const postBody = keywords.length ? ((p.querySelector('.cooked, .post-body') || p).textContent || '') : '';
      isBlockedPost = (users.size && LDUtils.matchUser(collectElementNames(p), users))
        || (keywords.length && LDUtils.matchKeyword(postBody, keywords));
    }
    if (isBlockedPost) {
      p.style.display = 'none';
    } else if (onlyOPOn) {
      const me = p.querySelector('.username, .names .username a');
      const myName = me ? me.textContent.trim() : '';
      p.style.display = (getPostNumber(p, i) === '1' || (opName && opName === myName)) ? '' : 'none';
    } else if (p.style.display === 'none') {
      p.style.display = '';
    }
  });
}

// --- 快捷回复 ---
function getQuickReplies() {
  return String(S.quickReplies || '').split('\n').map(x => x.trim()).filter(Boolean);
}

function findComposerArea() {
  const list = document.querySelectorAll('.d-editor-input, textarea#reply-control textarea');
  for (const el of list) if (el.getClientRects().length) return el;
  return null;
}

function insertQuickReply(text) {
  const area = findComposerArea();
  if (!area) return false;
  if (!text) { area.focus(); return true; }
  const wasFocused = document.activeElement === area;
  area.focus();
  if (typeof area.setRangeText === 'function') {
    const start = wasFocused && area.selectionStart != null ? area.selectionStart : area.value.length;
    const end = wasFocused && area.selectionEnd != null ? area.selectionEnd : start;
    const before = area.value.slice(0, start);
    const glue = before && !before.endsWith('\n') ? '\n' : '';
    area.setRangeText(glue + text, start, end, 'end');
    area.dispatchEvent(new Event('input', { bubbles: true }));
  } else if (area.isContentEditable) {
    document.execCommand('insertText', false, text);
  } else {
    area.value = (area.value ? area.value + '\n' : '') + text;
    area.dispatchEvent(new Event('input', { bubbles: true }));
  }
  area.focus();
  return true;
}

let qrOpenTimer = null;
let qrOpening = false;
function qrNote(msg) {
  const pop = document.getElementById('ld-qr-pop');
  if (!pop) return;
  let n = pop.querySelector('.ld-qr-note');
  if (!n) { n = document.createElement('div'); n.className = 'ld-qr-note'; pop.appendChild(n); }
  n.textContent = msg;
}

function openQuickReply(text) {
  if (insertQuickReply(text)) return;
  const createBtn = document.querySelector(
    '#topic-footer-buttons button.create, .topic-footer-main-buttons button.create, ' +
    '.timeline-footer-controls button.create, button[title="开始撰写此话题的回复"], ' +
    '#topic-footer-buttons button[title*="开始撰写"], .timeline-footer-controls button[title*="开始撰写"]'
  );
  if (!createBtn) { qrNote('没找到回复按钮，请先登录，或手动点“回复”后再点快捷回复。'); return; }
  qrOpening = true;
  createBtn.click();
  clearTimeout(qrOpenTimer);
  let tries = 0;
  const retry = () => {
    if (insertQuickReply(text)) {
      qrOpening = false;
      const pop = document.getElementById('ld-qr-pop');
      if (pop) pop.remove();
      return;
    }
    if (++tries > 25) { qrOpening = false; qrNote('回复框打开较慢，请等回复框出现后再点一次。'); return; }
    qrOpenTimer = setTimeout(retry, 150);
  };
  qrOpenTimer = setTimeout(retry, 200);
}

function toggleQuickReplyPanel() {
  const old = document.getElementById('ld-qr-pop');
  if (old) { old.remove(); return; }
  const replies = getQuickReplies();
  const pop = document.createElement('div');
  pop.id = 'ld-qr-pop';
  pop.dataset.sig = replies.join('\n');
  const head = document.createElement('div');
  head.className = 'ld-qr-head';
  head.innerHTML = '<b>快捷回复</b><span>点一条填入，或手动输入</span>';
  pop.appendChild(head);
  const manual = document.createElement('button');
  manual.type = 'button';
  manual.className = 'ld-qr-item ld-qr-manual';
  manual.textContent = '✏️ 手动输入（留空）';
  manual.title = '打开回复框，自己打字';
  manual.onclick = () => { pop.remove(); openQuickReply(''); };
  pop.appendChild(manual);
  replies.forEach(txt => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'ld-qr-item';
    b.textContent = txt;
    b.title = txt;
    b.onclick = () => openQuickReply(txt);
    pop.appendChild(b);
  });
  document.body.appendChild(pop);
  const qrBtn = document.getElementById('ld-qr-btn');
  if (qrBtn) {
    const top = qrBtn.getBoundingClientRect().top;
    pop.style.bottom = Math.max(12, Math.round(window.innerHeight - top + 8)) + 'px';
  }
}

let qrOutsideBound = false;
function onQrDocClick(e) {
  if (qrOpening) return;
  const pop = document.getElementById('ld-qr-pop');
  if (!pop) return;
  const btn = document.getElementById('ld-qr-btn');
  if (pop.contains(e.target) || (btn && btn.contains(e.target))) return;
  pop.remove();
}

function ensureQuickReplyEntry() {
  const isTopic = /^\/t\/[^/]+\/\d+/.test(location.pathname);
  const replies = getQuickReplies();
  const on = isTopic && S.quickReplyBtn !== false;
  let btn = document.getElementById('ld-qr-btn');
  if (!on) {
    if (btn) btn.remove();
    const pop = document.getElementById('ld-qr-pop');
    if (pop) pop.remove();
    return;
  }
  if (!btn) {
    btn = document.createElement('button');
    btn.id = 'ld-qr-btn';
    btn.type = 'button';
    btn.textContent = '快捷回复';
    btn.title = '快捷回复：点一条填入，或手动输入';
    btn.onclick = toggleQuickReplyPanel;
    getFabStack().appendChild(btn);
  }
  if (!qrOutsideBound) { qrOutsideBound = true; document.addEventListener('click', onQrDocClick, true); }
  const pop = document.getElementById('ld-qr-pop');
  if (pop && pop.dataset.sig !== replies.join('\n')) pop.remove();
}

function enhanceComposer() {
  const area = document.querySelector('.d-editor-input, textarea#reply-control textarea');
  const replies = getQuickReplies();
  const old = document.getElementById('ld-qr-bar');
  if (!area || !replies.length) { if (old) old.remove(); return; }
  const sig = replies.join('\n');
  if (old && old.dataset.sig === sig) return;
  if (old) old.remove();
  const div = document.createElement('div');
  div.id = 'ld-qr-bar';
  div.dataset.sig = sig;
  replies.forEach(txt => {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = txt.length > 14 ? txt.slice(0, 14) + '…' : txt;
    b.title = txt;
    b.onclick = () => insertQuickReply(txt);
    div.appendChild(b);
  });
  area.parentElement.insertBefore(div, area);
}

// --- 固定按钮：统一右侧栈，回顶部 / 只看楼主 / 收藏 ---
function getFabStack() {
  let el = document.getElementById('ld-fab-stack');
  if (!el) {
    el = document.createElement('div');
    el.id = 'ld-fab-stack';
    document.body.appendChild(el);
  }
  return el;
}

function currentTopicInfo() {
  const m = location.pathname.match(/\/t\/([^/]+)\/(\d+)/);
  if (!m) return null;
  const titleEl = document.querySelector('#topic-title h1, .fancy-title h1, h1');
  let title = ((titleEl && titleEl.textContent) || document.title || '').trim();
  title = title.replace(/\s*[-–|]\s*Linux\s*Do.*$/i, '').trim();
  if (!title) title = '话题 ' + m[2];
  return { id: Number(m[2]), slug: m[1], title, url: location.origin + '/t/' + m[1] + '/' + m[2] };
}

let favTopicKey = '';
async function refreshFavBtn() {
  const btn = document.getElementById('ld-fav-btn');
  const info = currentTopicInfo();
  if (!btn || !info) return;
  const r = await chrome.storage.local.get('ld_favorites');
  const on = (r.ld_favorites || []).some(f => String(f.id) === String(info.id));
  btn.textContent = on ? '★ 已收藏' : '☆ 收藏';
  btn.title = on ? '取消收藏当前页' : '收藏当前页';
  btn.classList.toggle('on', on);
}

async function toggleFavorite() {
  const info = currentTopicInfo();
  if (!info) return;
  const r = await chrome.storage.local.get('ld_favorites');
  const favs = r.ld_favorites || [];
  const i = favs.findIndex(f => String(f.id) === String(info.id));
  if (i >= 0) favs.splice(i, 1);
  else favs.unshift({ id: info.id, slug: info.slug, title: info.title, url: info.url });
  await chrome.storage.local.set({ ld_favorites: favs });
  refreshFavBtn();
}

function ensureFavoriteEntry() {
  const info = currentTopicInfo();
  let btn = document.getElementById('ld-fav-btn');
  if (!info) {
    if (btn) btn.remove();
    favTopicKey = '';
    return;
  }
  if (!btn) {
    btn = document.createElement('button');
    btn.id = 'ld-fav-btn';
    btn.type = 'button';
    btn.textContent = '☆ 收藏';
    btn.title = '收藏当前页';
    btn.onclick = toggleFavorite;
    getFabStack().appendChild(btn);
  }
  if (favTopicKey !== String(info.id)) {
    favTopicKey = String(info.id);
    refreshFavBtn();
  }
}

function ensureButtons() {
  if (!document.getElementById('ld-top-btn')) {
    const b = document.createElement('button');
    b.id = 'ld-top-btn';
    b.textContent = '↑';
    b.title = '回顶部';
    b.onclick = () => window.scrollTo({ top: 0, behavior: 'smooth' });
    getFabStack().appendChild(b);
  }
  const isTopic = /^\/t\/[^/]+\/\d+/.test(location.pathname);
  let opBtn = document.getElementById('ld-op-btn');
  if (isTopic) {
    if (!opBtn) {
      opBtn = document.createElement('button');
      opBtn.id = 'ld-op-btn';
      opBtn.textContent = '只看楼主';
      opBtn.onclick = () => {
        onlyOPOn = !onlyOPOn;
        opBtn.classList.toggle('on', onlyOPOn);
        opBtn.textContent = onlyOPOn ? '只看楼主 ✓' : '只看楼主';
        enhancePosts();
      };
      getFabStack().appendChild(opBtn);
    }
    opBtn.style.display = '';
  } else if (opBtn) {
    opBtn.style.display = 'none';
    onlyOPOn = false;
  }
}

// --- 老板键全链路伪装（动态年月 + 标签页标题/图标替换 + 侧边栏状态同步） ---
let savedPageTitle = '';
let savedFavicons = [];

function applyBossOverlay(active) {
  const shouldShow = !!(active && S.bossKey !== false);
  let ov = document.getElementById('ld-moyu-overlay');
  if (!shouldShow) {
    if (ov) ov.remove();
    if (savedPageTitle) {
      document.title = savedPageTitle;
      savedPageTitle = '';
    }
    if (savedFavicons.length) {
      savedFavicons.forEach(item => { if (item.el) item.el.href = item.href; });
      savedFavicons = [];
    }
    return;
  }
  if (ov) return;

  const now = new Date();
  const ym = LDUtils.formatCurrentYearMonth(now);
  const mm = String(now.getMonth() + 1).padStart(2, '0');

  savedPageTitle = document.title;
  document.title = `${ym}工作数据汇总.xlsx - Excel`;
  savedFavicons = [];
  document.querySelectorAll('link[rel*="icon"]').forEach(link => {
    savedFavicons.push({ el: link, href: link.href });
    link.href = BOSS_ICON_SVG;
  });

  ov = document.createElement('div');
  ov.id = 'ld-moyu-overlay';
  ov.innerHTML = `<div class="bar">📊 ${ym}工作数据汇总.xlsx - Excel &nbsp; <span style="font-weight:400;font-size:12px">按 Alt+M 恢复视图</span></div>
  <table><tr><th>项目模块</th><th>负责人</th><th>完成率</th><th>计划节点</th><th>当前状态</th></tr>
  <tr><td>核心服务接口联调</td><td>张工</td><td>85%</td><td>${mm}-15</td><td>联调验证中</td></tr>
  <tr><td>异常监控告警收敛</td><td>李工</td><td>70%</td><td>${mm}-20</td><td>规则灰度中</td></tr>
  <tr><td>回归自动化用例补充</td><td>王工</td><td>55%</td><td>${mm}-25</td><td>持续推进</td></tr>
  <tr><td>版本发布检查清单</td><td>赵工</td><td>30%</td><td>${mm}-28</td><td>待评审</td></tr></table>
  <p style="padding:12px;color:#888;font-size:12px">就绪 · 工作表 1 / 共 3 个工作表（按 Alt+M 退出）</p>`;
  document.body.appendChild(ov);
}

async function toggleMoyu() {
  const isShowing = !!document.getElementById('ld-moyu-overlay');
  const next = !isShowing;
  applyBossOverlay(next);
  try { await chrome.storage.local.set({ ld_boss_active: next }); } catch (e) {}
}

document.addEventListener('keydown', e => {
  if (S.bossKey && e.altKey && (e.key === 'm' || e.key === 'M' || e.key === 'ß')) { e.preventDefault(); toggleMoyu(); }
  if (e.altKey && (e.key === 's' || e.key === 'S') && /^\/t\/[^/]+\/\d+/.test(location.pathname)) { e.preventDefault(); toggleAiPanel(); }
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); openSearch(); }
  if (e.key === 'Escape') {
    const ov = document.getElementById('ld-search-overlay');
    if (ov) ov.remove();
    const qr = document.getElementById('ld-qr-pop');
    if (qr) qr.remove();
    if (aiPanel && !aiPanel.overlay.hidden) closeAiPanel();
  }
});

// --- 页内悬浮侧栏 ---
let floatKind = 'top';
async function ensureFloatSidebar() {
  if (!S.floatSidebar) {
    const old = document.getElementById('ld-float-sidebar'); if (old) old.remove();
    const b = document.getElementById('ld-float-btn'); if (b) b.remove();
    return;
  }
  const existing = document.getElementById('ld-float-sidebar');
  if (existing) {
    existing.style.display = S.floatOpen ? '' : 'none';
    const b = document.getElementById('ld-float-btn');
    if (b) b.style.display = S.floatOpen ? 'none' : 'block';
    if (S.floatOpen && !existing.querySelector('.ld-float-item')) loadFloatTopics();
    return;
  }
  const box = document.createElement('div');
  box.id = 'ld-float-sidebar';
  box.innerHTML = '<div class="ld-float-head"><span><b>L站</b> <button data-k="top" class="on">最热</button> <button data-k="new">最新</button></span><span><button class="ld-float-refresh" title="刷新">↻</button> <button class="ld-float-close" title="收起">—</button></span></div><div class="ld-float-list">加载中…</div><div class="ld-float-foot">点标题新标签页打开 · 状态已记住</div>';
  document.body.appendChild(box);
  const btn = document.createElement('button');
  btn.id = 'ld-float-btn';
  btn.textContent = 'L站';
  btn.title = '打开悬浮侧栏';
  btn.onclick = async () => { S.floatOpen = true; await chrome.storage.local.set({ ld_settings: S }); box.style.display = ''; btn.style.display = 'none'; loadFloatTopics(); };
  getFabStack().appendChild(btn);
  box.querySelectorAll('[data-k]').forEach(b => {
    b.onclick = () => { floatKind = b.dataset.k; box.querySelectorAll('[data-k]').forEach(x => x.classList.toggle('on', x === b)); loadFloatTopics(); };
  });
  box.querySelector('.ld-float-refresh').onclick = loadFloatTopics;
  box.querySelector('.ld-float-close').onclick = async () => { S.floatOpen = false; await chrome.storage.local.set({ ld_settings: S }); box.style.display = 'none'; btn.style.display = 'block'; };
  if (!S.floatOpen) { box.style.display = 'none'; btn.style.display = 'block'; }
  else { btn.style.display = 'none'; loadFloatTopics(); }
}

async function loadFloatTopics() {
  const list = document.querySelector('#ld-float-sidebar .ld-float-list');
  if (!list) return;
  try {
    const url = floatKind === 'new' ? 'https://linux.do/latest.json' : 'https://linux.do/top.json';
    const r = await fetch(url, { credentials: 'include', headers: { 'Accept': 'application/json' } });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const j = await r.json();
    const { users: bUsers, keywords: bKws } = cachedBlockRules;
    const uMap = {};
    (j.users || []).forEach(u => { if (u && u.id != null) uMap[u.id] = u.username || ''; });
    const topics = ((j.topic_list && j.topic_list.topics) || []).filter(tp => {
      if (LDUtils.matchKeyword((tp.title || '') + ' ' + (tp.excerpt || ''), bKws)) return false;
      if (!bUsers.size) return true;
      const names = [];
      if (tp.last_poster_username) names.push(tp.last_poster_username);
      (tp.posters || []).forEach(pr => { if (pr.user_id != null && uMap[pr.user_id]) names.push(uMap[pr.user_id]); });
      return !LDUtils.matchUser(names, bUsers);
    }).slice(0, 20);
    list.innerHTML = '';
    topics.forEach(t => {
      const a = document.createElement('a');
      a.href = `https://linux.do/t/${t.slug || 'topic'}/${t.id}`;
      a.target = '_blank';
      a.className = 'ld-float-item';
      a.innerHTML = `<div class="t"></div><div class="m">${Math.max(0, (t.posts_count || 1) - 1)} 回复 · ${t.views || 0} 浏览</div>`;
      a.querySelector('.t').textContent = t.title;
      list.appendChild(a);
    });
    if (!topics.length) list.textContent = '没拿到帖子，点 ↻ 试试';
  } catch (e) { list.textContent = '拉不到：' + e.message + '，先在首页过验证再点 ↻'; }
}

// --- 等级数据 ---
async function handleLevelData(sendResponse) {
  try {
    const cur = await fetch('/session/current.json', { credentials: 'include', headers: { 'Accept': 'application/json' } });
    if (!cur.ok) throw new Error('HTTP ' + cur.status + '（先登录 linux.do）');
    const curJ = await cur.json();
    const me = curJ.current_user && curJ.current_user.username;
    if (!me) throw new Error('没拿到当前用户名（先登录 linux.do）');
    const [uR, sR] = await Promise.all([
      fetch(`/u/${encodeURIComponent(me)}.json`, { credentials: 'include', headers: { 'Accept': 'application/json' } }),
      fetch(`/u/${encodeURIComponent(me)}/summary.json`, { credentials: 'include', headers: { 'Accept': 'application/json' } })
    ]);
    if (!uR.ok || !sR.ok) throw new Error('拉用户数据失败 HTTP ' + uR.status + '/' + sR.status);
    const uJ = await uR.json(), sJ = await sR.json();
    sendResponse({
      ok: true,
      data: {
        username: me,
        trust_level: (uJ.user && uJ.user.trust_level) || 0,
        created_at: uJ.user && uJ.user.created_at,
        gamification_score: (uJ.user && uJ.user.gamification_score) || 0,
        summary: sJ.user_summary || {}
      }
    });
  } catch (e) { sendResponse({ ok: false, error: String(e.message || e) }); }
}

// ---------- AI 速读：优先结合 ?filter=summary 高赞精选提取 ----------
async function collectTopicPayload() {
  const m = location.pathname.match(/\/t\/[^/]+\/(\d+)/);
  if (!m) return null;
  const topicId = m[1];

  try {
    const r = await fetch('/t/' + topicId + '.json', { credentials: 'include', headers: { Accept: 'application/json' } });
    if (r.ok) {
      const baseJson = await r.json();
      let summaryJson = null;
      if (baseJson.has_summary || (baseJson.posts_count || 0) >= 35) {
        try {
          const sr = await fetch('/t/' + topicId + '.json?filter=summary', { credentials: 'include', headers: { Accept: 'application/json' } });
          if (sr.ok) summaryJson = await sr.json();
        } catch (e) {}
      }
      const built = LDUtils.buildTopicPayloadFromJson(baseJson, summaryJson);
      if (built) return built;
    }
  } catch (e) {}

  // DOM 兜底提取
  const titleEl = document.querySelector('#topic-title h1, .fancy-title, h1');
  const title = ((titleEl && titleEl.textContent) || document.title || '').trim();
  const seen = new Set();
  const chunks = [];
  document.querySelectorAll('article[data-post-id], .topic-post').forEach((node, idx) => {
    const cooked = node.querySelector('.cooked, .post-body');
    if (!cooked) return;
    const postId = node.getAttribute('data-post-id') || '';
    if (postId) { if (seen.has(postId)) return; seen.add(postId); }
    const nameEl = node.querySelector('.creator .username, .username, [itemprop="name"]');
    const name = ((nameEl && nameEl.textContent) || '匿名').trim();
    const floor = (node.id || '').match(/post_(\d+)/);
    const fNum = floor ? Number(floor[1]) : (idx + 1);
    const plain = LDUtils.stripHtmlToPlain(cooked.innerHTML || '');
    if (!plain || LDUtils.isWaterReply(plain, fNum, 0)) return;
    chunks.push('【' + fNum + '楼' + (fNum === 1 ? ' · 楼主' : '') + '】' + name + '\n' + plain);
  });
  const text = chunks.join('\n\n---\n\n');
  if (!text.trim()) return null;
  return {
    topicId,
    title,
    meta: '共 ' + chunks.length + ' 楼 · ' + text.length + ' 字',
    text,
    posts: chunks.length,
    chars: text.length
  };
}

let aiPanel = null;
let aiJob = null;
let aiRawText = '';
let aiRunning = false;
let aiRenderTimer = null;

function renderAiPanelBody(ui) {
  ui.body.innerHTML = LDAI.renderMarkdown(aiRawText) || '<div class="ld-ai-empty">正在生成…</div>';
}

function scheduleAiRender(ui) {
  if (aiRenderTimer) return;
  aiRenderTimer = setTimeout(() => {
    aiRenderTimer = null;
    renderAiPanelBody(ui);
    ui.body.scrollTop = ui.body.scrollHeight;
  }, 80);
}

function closeAiPanel() {
  if (!aiPanel) return;
  if (aiJob) { aiJob.cancel(); aiJob = null; }
  aiRunning = false;
  aiPanel.overlay.hidden = true;
}

function ensureAiPanel() {
  if (aiPanel) return aiPanel;
  const overlay = document.createElement('div');
  overlay.id = 'ld-ai-overlay';
  overlay.hidden = true;
  overlay.innerHTML =
    '<div id="ld-ai-panel" role="dialog" aria-modal="true" aria-label="AI 速读">' +
      '<div class="ld-ai-head">' +
        '<div class="ld-ai-heading"><span class="ld-ai-badge">AI 速读</span><span class="ld-ai-topic"></span></div>' +
        '<div class="ld-ai-tools">' +
          '<button type="button" class="ld-ai-copy" disabled>复制</button>' +
          '<button type="button" class="ld-ai-retry" disabled>重新生成</button>' +
          '<button type="button" class="ld-ai-stop" hidden>停止</button>' +
          '<button type="button" class="ld-ai-x" aria-label="关闭">×</button>' +
        '</div>' +
      '</div>' +
      '<div class="ld-ai-meta"></div>' +
      '<div class="ld-ai-body"></div>' +
      '<div class="ld-ai-stage"></div>' +
      '<div class="ld-ai-foot">Alt+S 开关 · 自动聚合楼主与高赞回复并过滤水评 · 缓存 7 天</div>' +
    '</div>';
  document.body.appendChild(overlay);

  const q = s => overlay.querySelector(s);
  const ui = {
    overlay,
    topic: q('.ld-ai-topic'),
    meta: q('.ld-ai-meta'),
    body: q('.ld-ai-body'),
    stage: q('.ld-ai-stage'),
    copy: q('.ld-ai-copy'),
    retry: q('.ld-ai-retry'),
    stop: q('.ld-ai-stop')
  };
  q('.ld-ai-x').onclick = closeAiPanel;
  overlay.addEventListener('click', e => { if (e.target === overlay) closeAiPanel(); });
  ui.copy.onclick = async () => {
    try {
      await navigator.clipboard.writeText(aiRawText);
      ui.copy.textContent = '已复制';
      setTimeout(() => { ui.copy.textContent = '复制'; }, 1200);
    } catch (e) {}
  };
  ui.retry.onclick = () => { if (!aiRunning) runAiPanel(true); };
  ui.stop.onclick = () => { if (aiJob) { aiJob.cancel(); aiJob = null; } };
  aiPanel = ui;
  return ui;
}

async function runAiPanel(force) {
  const ui = ensureAiPanel();
  aiRunning = true;
  aiRawText = '';
  ui.copy.disabled = true;
  ui.retry.disabled = true;
  ui.stop.hidden = false;
  ui.meta.textContent = '';
  ui.stage.textContent = '正在读取正文与高赞评论…';
  ui.body.innerHTML = '<div class="ld-ai-skeleton"><i></i><i></i><i></i><i></i></div>';

  const payload = await collectTopicPayload();
  if (!payload) {
    aiRunning = false;
    ui.stop.hidden = true;
    ui.retry.disabled = false;
    ui.stage.textContent = '';
    ui.body.innerHTML = '<div class="ld-ai-err">当前页面未检测到帖子正文。</div>';
    return;
  }

  ui.topic.textContent = payload.title || '当前帖子';
  ui.meta.textContent = payload.meta;

  if (!S.aiKey) {
    aiRunning = false;
    ui.stop.hidden = true;
    ui.retry.disabled = false;
    ui.stage.textContent = '';
    ui.body.innerHTML = '<div class="ld-ai-err">还没配置 AI Key。打开侧边栏 → 设置 → AI 速读，填写一个 Key 即可使用。</div>';
    return;
  }

  const started = Date.now();
  const job = LDAI.summarize({
    text: payload.text,
    style: S.aiStyle === 'deep' ? 'deep' : 'brief',
    title: payload.title,
    topicKey: 't' + payload.topicId + ':' + payload.posts,
    force: !!force,
    onStage: t => { if (t) ui.stage.textContent = t; },
    onDelta: (d, full) => { aiRawText = full; scheduleAiRender(ui); }
  });
  aiJob = job;

  try {
    const res = await job.promise;
    aiRawText = res.text || aiRawText;
    renderAiPanelBody(ui);
    ui.copy.disabled = false;
    const meta = res.meta || {};
    ui.meta.textContent = [
      payload.meta,
      res.cached ? '本地缓存' : (meta.model || S.aiModel || ''),
      res.cached ? '' : ((Date.now() - started) / 1000).toFixed(1) + 's',
      aiRawText.length + ' 字'
    ].filter(Boolean).join(' · ');
  } catch (e) {
    const msg = String(e.message || e);
    if (msg === '已停止') { renderAiPanelBody(ui); ui.meta.textContent = '已停止生成'; }
    else {
      ui.body.innerHTML = '<div class="ld-ai-err"></div>';
      ui.body.firstChild.textContent = '总结失败：' + msg;
    }
  } finally {
    aiRunning = false;
    aiJob = null;
    ui.stop.hidden = true;
    ui.retry.disabled = false;
    ui.stage.textContent = '';
  }
}

function openAiPanel(force) {
  const ui = ensureAiPanel();
  ui.overlay.hidden = false;
  if (!aiRunning) runAiPanel(!!force);
}

function toggleAiPanel() {
  const ui = ensureAiPanel();
  if (!ui.overlay.hidden) { closeAiPanel(); return; }
  ui.overlay.hidden = false;
  if (!aiRunning) runAiPanel(false);
}

function ensureAiEntry() {
  const isTopic = /^\/t\/[^/]+\/\d+/.test(location.pathname);
  let btn = document.getElementById('ld-ai-btn');
  if (isTopic) {
    if (!btn) {
      btn = document.createElement('button');
      btn.id = 'ld-ai-btn';
      btn.type = 'button';
      btn.innerHTML = '<span class="ld-ai-spark">✦</span><span>AI 速读</span>';
      btn.title = 'AI 速读这篇帖子（Alt+S）';
      btn.addEventListener('click', () => openAiPanel(false));
      getFabStack().appendChild(btn);
    }
    btn.style.display = '';
  } else if (btn) {
    btn.style.display = 'none';
  }
}

// --- 上游 GM 跨域请求桥接（仅限后台白名单子站） ---
window.addEventListener('message', e => {
  if (e.source !== window || !e.data || e.data.source !== 'ld-lite-gm-xhr' || !e.data.reqId) return;
  const reqId = e.data.reqId;
  chrome.runtime.sendMessage({
    type: 'gm-xhr',
    url: e.data.url,
    method: e.data.method || 'GET',
    headers: e.data.headers || {}
  }).then(res => {
    window.postMessage({
      source: 'ld-lite-gm-xhr-res',
      reqId,
      ok: !!(res && res.ok),
      status: (res && res.status) || 0,
      responseText: (res && res.responseText) || '',
      error: (res && res.error) || ''
    }, '*');
  }).catch(err => {
    window.postMessage({
      source: 'ld-lite-gm-xhr-res',
      reqId,
      ok: false,
      status: 0,
      error: String(err.message || err)
    }, '*');
  });
});

// --- ReadBoost 自动读帖（默认关闭，仅在用户显式启用时注入） ---
let readBoostInjected = false;
function ensureReadBoost() {
  if (!S.readBoost) return;
  if (readBoostInjected) return;
  if (window.top !== window.self) return;
  if (location.pathname.indexOf('/pub/') === 0) return;
  readBoostInjected = true;
  const parent = document.documentElement || document.head || document.body;
  if (!parent) return;
  const shim = document.createElement('script');
  shim.src = chrome.runtime.getURL('upstream/gm-readboost-shim.js');
  shim.onload = () => {
    const rb = document.createElement('script');
    rb.src = chrome.runtime.getURL('upstream/linuxdo-readboost.user.js');
    parent.appendChild(rb);
  };
  parent.appendChild(shim);
}

function sendReadBoostCmd(cmd) {
  return new Promise(resolve => {
    if (!S.readBoost) {
      resolve({ ok: false, error: 'ReadBoost 默认未开启，请先在侧边栏设置里勾选启用并刷新页面' });
      return;
    }
    ensureReadBoost();
    const reqId = 'rb_' + Date.now() + '_' + Math.random().toString(36).slice(2);
    let done = false;
    const onMsg = e => {
      if (e.source !== window || !e.data || e.data.source !== 'ld-lite-readboost-res' || e.data.reqId !== reqId) return;
      done = true;
      window.removeEventListener('message', onMsg);
      resolve({ ok: !!e.data.ok, error: e.data.error || '', loaded: e.data.loaded, isTopic: e.data.isTopic, status: e.data.status || '' });
    };
    window.addEventListener('message', onMsg);
    window.postMessage({ source: 'ld-lite-readboost', cmd, reqId }, '*');
    setTimeout(() => {
      if (done) return;
      window.removeEventListener('message', onMsg);
      resolve({ ok: false, error: '页面尚未响应 ReadBoost（请刷新当前 linux.do 帖子页后重试）' });
    }, 1500);
  });
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg.type === 'readboost-cmd') { sendReadBoostCmd(msg.cmd).then(sendResponse); return true; }
  if (msg.type === 'get-level-data') { handleLevelData(sendResponse); return true; }
  if (msg.type === 'apply-theme-now') {
    try {
      if (msg.skin && ['dingtalk', 'feishu', 'wecom'].includes(msg.skin)) {
        localStorage.setItem('linuxdo-im-skin', msg.skin);
        localStorage.setItem('linuxdo-im-view', 'im');
      } else {
        localStorage.setItem('linuxdo-im-view', 'native');
      }
    } catch (e) {}
    sendResponse({ ok: true });
    location.reload();
    return true;
  }
  if (msg.type === 'get-topic-content') {
    collectTopicPayload().then(payload => {
      if (!payload) sendResponse({ ok: false, error: '当前页不是帖子页（先打开一个帖子）' });
      else sendResponse({ ok: true, topicId: payload.topicId, title: payload.title, meta: payload.meta, text: payload.text, posts: payload.posts, chars: payload.chars });
    }).catch(e => sendResponse({ ok: false, error: String(e.message || e) }));
    return true;
  }
  if (msg.type === 'fetch-via-dom') {
    try {
      const topics = [];
      document.querySelectorAll('a[href*="/t/"]').forEach(a => {
        const m = a.href.match(/\/t\/([^/]+)\/(\d+)/);
        if (!m) return;
        const title = (a.textContent || '').trim();
        if (!title || title.length < 2) return;
        if (topics.some(t => t.id === Number(m[2]))) return;
        topics.push({ id: Number(m[2]), slug: m[1], title, posts_count: 1, views: 0, created_at: '', last_posted_at: '' });
      });
      if (topics.length) sendResponse({ ok: true, data: { topic_list: { topics: topics.slice(0, 30) } } });
      else sendResponse({ ok: false, error: '页面里没找到帖子列表' });
    } catch (e) { sendResponse({ ok: false, error: String(e.message || e) }); }
    return true;
  }
  if (msg.type !== 'fetch-via-page') return;

  let url = msg.kind === 'new' ? 'https://linux.do/latest.json' : (msg.kind === 'unread' ? 'https://linux.do/unread.json' : 'https://linux.do/top.json');
  if (msg.url && /^https:\/\/linux\.do\//.test(String(msg.url))) {
    url = String(msg.url);
  }
  fetch(url, { credentials: 'include', headers: { 'Accept': 'application/json' } })
    .then(async r => {
      if (!r.ok) throw new Error('HTTP ' + r.status);
      const t = await r.text();
      if (t.trim().startsWith('<')) throw new Error('Cloudflare 验证页');
      sendResponse({ ok: true, data: JSON.parse(t) });
    })
    .catch(e => sendResponse({ ok: false, error: String(e.message || e) }));
  return true;
});

document.addEventListener('click', e => {
  const a = e.target && e.target.closest ? e.target.closest('a[href*="/t/"]') : null;
  if (!a) return;
  const m = a.href.match(/\/t\/[^/]+\/(\d+)/);
  if (m) markReadHere(m[1]);
}, true);

// 轻量 SPA 调度：后台页暂停扫描，前台防抖 + 空闲回调执行
let timer = null;
let idleId = null;
function runAll() {
  if (document.hidden) return;
  try {
    ensureReadBoost();
    markReadCurrentTopic();
    fetchPostNumbers();
    enhanceList();
    enhancePosts();
    if (S.quickReplies) enhanceComposer();
    ensureQuickReplyEntry();
    ensureButtons();
    ensureAiEntry();
    ensureFavoriteEntry();
    applyPrivacy();
    ensureFloatSidebar();
    if (S.theme !== 'dingtalk' && S.theme !== 'feishu') {
      const r = document.getElementById('ld-im-rail');
      if (r) r.remove();
    }
  } catch (e) {}
}

function scheduleRun() {
  if (document.hidden) return;
  clearTimeout(timer);
  if (idleId && typeof cancelIdleCallback === 'function') { cancelIdleCallback(idleId); idleId = null; }
  timer = setTimeout(() => {
    if (typeof requestIdleCallback === 'function') {
      idleId = requestIdleCallback(() => { idleId = null; runAll(); }, { timeout: 800 });
    } else {
      runAll();
    }
  }, 450);
}

new MutationObserver(scheduleRun).observe(document.body || document.documentElement, { childList: true, subtree: true });
document.addEventListener('visibilitychange', () => { if (!document.hidden) scheduleRun(); });
chrome.storage.onChanged.addListener((ch, area) => {
  if (area !== 'local') return;
  if (ch.ld_settings) loadSettings().then(runAll);
  if (ch.ld_favorites) refreshFavBtn();
  if (ch.ld_boss_active) applyBossOverlay(!!ch.ld_boss_active.newValue);
});
loadSettings().then(runAll);
