// LinuxDo 看帖 Lite - popup.js（弹窗和侧边栏共用）
// 侧边栏看帖（最热/最新/未读 + 板块快筛 + 分页）+ 免开帖 AI 速读 + 蹲帖提醒 + 等级/LDC + 设置

const $ = id => document.getElementById(id);
const listEl = $('list');
const statusEl = $('status');

const MAX_READ_TOPICS = 400;
const CATEGORY_CACHE_TTL = 12 * 3600 * 1000;
const PREFERRED_CATEGORIES = ['福利羊毛', '开发调优', '资源荟萃', '前沿快讯', '搞七捻三', '人工智能', '文档共建', '跳蚤市场', '扬帆起航'];
const WATCH_PRESET_KEYWORDS = ['抽奖', '福利', '公益', '邀请码', '送码'];

const AI_PRESETS = {
  deepseek: { base: 'https://api.deepseek.com/v1', model: 'deepseek-chat', label: 'DeepSeek' },
  siliconflow: { base: 'https://api.siliconflow.cn/v1', model: 'deepseek-ai/DeepSeek-V3', label: '硅基流动' },
  openrouter: { base: 'https://openrouter.ai/api/v1', model: 'deepseek/deepseek-chat-v3-0324:free', label: 'OpenRouter' },
  openai: { base: 'https://api.openai.com/v1', model: 'gpt-4o-mini', label: 'OpenAI' }
};

const DEFAULTS = {
  theme: 'default', newTab: true, showTime: true, showFloor: false,
  hideSignature: true, hideImages: false, onlyOP: false, privacy: false,
  blockUsers: '', blockKeywords: '', quickReplies: '感谢分享！\n学习了，收藏了\n+1，支持一下', quickReplyBtn: true,
  customCSS: '', bossKey: true, openSidebarOnClick: true, floatSidebar: false, floatOpen: false,
  upstreamIM: false, upstreamSkin: 'dingtalk', upstreamVersion: '1.3.7', hideRead: true, readBoost: false, autoCF: true,
  watchEnabled: false, watchNotify: true, watchKeywords: '',
  aiProvider: 'openai', aiKey: '', aiModel: 'gpt-4o-mini', aiBaseUrl: 'https://api.openai.com/v1', aiStyle: 'brief',
  ldcLinks: 'LDC 余额|https://credit.linux.do\nLD士多|https://ldcstore.com/\nHUB 站|https://hub.linux.do\n排行榜|https://linux.do/leaderboard/1'
};

let kind = 'top';
let activeCategory = null; // { id, slug, name } | null
let categoriesMap = {};    // id -> { id, name, slug, color }
let currentPage = 0;
let loadedTopics = [];
let hasMoreTopics = false;
let loadingMore = false;

let settings = { ...DEFAULTS };
let settingsLoaded = false;
let showRead = false;

function relTime(s) {
  if (!s) return '';
  const d = (Date.now() - new Date(s).getTime()) / 1000;
  if (d < 60) return '刚刚';
  if (d < 3600) return Math.floor(d / 60) + '分钟前';
  if (d < 86400) return Math.floor(d / 3600) + '小时前';
  return Math.floor(d / 86400) + '天前';
}

function showStatus(msg, isErr) {
  if (!statusEl) return;
  statusEl.textContent = msg;
  statusEl.className = 'show' + (isErr ? ' err' : '');
}

function hideStatus() {
  if (!statusEl) return;
  statusEl.className = '';
  statusEl.textContent = '';
}

let toastTimer = null;
function showToast(msg) {
  const el = $('set-saved');
  if (!el || !msg) return;
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 2400);
}

// ---------- 老板键侧边栏联动伪装 ----------
function applyBossMask(active) {
  const mask = $('boss-side-mask');
  if (!mask) return;
  const on = !!(active && settings.bossKey !== false);
  mask.hidden = !on;
  document.title = on ? '今日待办备忘录' : (document.body.classList.contains('is-sidepanel') ? 'LinuxDo 看帖 - 侧边栏' : 'LinuxDo 看帖');
}

async function toggleBossState() {
  if (settings.bossKey === false) return;
  const r = await chrome.storage.local.get('ld_boss_active');
  const next = !r.ld_boss_active;
  await chrome.storage.local.set({ ld_boss_active: next });
  applyBossMask(next);
}

// ---------- 收藏 ----------
async function getFavs() {
  const r = await chrome.storage.local.get('ld_favorites');
  return r.ld_favorites || [];
}

async function toggleFav(t) {
  const favs = await getFavs();
  const i = favs.findIndex(f => f.id === t.id);
  if (i >= 0) favs.splice(i, 1);
  else favs.unshift({ id: t.id, slug: t.slug || 'topic', title: t.title, url: `https://linux.do/t/${t.slug || 'topic'}/${t.id}` });
  await chrome.storage.local.set({ ld_favorites: favs });
  await renderFavs();
  if (loadedTopics.length) renderTopicList(loadedTopics);
}

async function renderFavs() {
  const el = $('fav-list');
  if (!el) return;
  const emptyEl = $('fav-empty');
  const favs = await getFavs();
  el.innerHTML = '';
  if (emptyEl) emptyEl.hidden = favs.length > 0;
  if (!favs.length) return;
  favs.forEach(f => {
    const wrap = document.createElement('div');
    wrap.className = 'item';
    const a = document.createElement('a');
    a.style.flex = '1';
    a.style.color = 'inherit';
    a.href = f.url;
    a.target = '_blank';
    a.innerHTML = '<div class="t"></div>';
    a.querySelector('.t').textContent = f.title;
    a.addEventListener('click', e => { e.preventDefault(); chrome.tabs.create({ url: f.url }); });

    const actions = document.createElement('div');
    actions.className = 'item-actions';

    const aiBtnItem = document.createElement('button');
    aiBtnItem.type = 'button';
    aiBtnItem.className = 'item-ai';
    aiBtnItem.textContent = '✦';
    aiBtnItem.title = '免开帖 AI 速读';
    aiBtnItem.onclick = e => {
      e.stopPropagation();
      runAiForTopic({ id: f.id, title: f.title, url: f.url }, 'favs');
    };

    const rm = document.createElement('button');
    rm.type = 'button';
    rm.className = 'item-star on';
    rm.textContent = '★';
    rm.title = '取消收藏';
    rm.onclick = e => { e.stopPropagation(); toggleFav({ id: f.id, title: f.title, slug: f.slug || 'topic' }); };

    actions.appendChild(aiBtnItem);
    actions.appendChild(rm);
    wrap.appendChild(a);
    wrap.appendChild(actions);
    el.appendChild(wrap);
  });
}

// ---------- 已读管理 ----------
async function getRead() {
  const r = await chrome.storage.local.get('ld_read_topics');
  return r.ld_read_topics || {};
}

async function markRead(id) {
  if (!id) return;
  const read = await getRead();
  read[String(id)] = Date.now();
  const keys = Object.keys(read);
  if (keys.length > MAX_READ_TOPICS) {
    keys.sort((a, b) => read[b] - read[a]).slice(MAX_READ_TOPICS).forEach(k => delete read[k]);
  }
  await chrome.storage.local.set({ ld_read_topics: read });
}

async function clearRead() {
  await chrome.storage.local.set({ ld_read_topics: {} });
  showRead = false;
  updateReadBar(0);
  if (loadedTopics.length) renderTopicList(loadedTopics);
  else load();
}

function updateReadBar(hiddenCount) {
  const bar = $('read-bar');
  if (!bar) return;
  if (!settings.hideRead || (hiddenCount <= 0 && !showRead)) {
    bar.innerHTML = '';
    return;
  }
  bar.innerHTML = '';
  const span = document.createElement('span');
  span.textContent = showRead ? `正在显示已读（共 ${hiddenCount} 个已读）` : `已隐藏 ${hiddenCount} 个看过的帖子`;
  const btn = document.createElement('button');
  btn.textContent = showRead ? '只看未读' : '显示已读';
  btn.onclick = () => {
    showRead = !showRead;
    if (loadedTopics.length) renderTopicList(loadedTopics);
    else load();
  };
  const clr = document.createElement('button');
  clr.textContent = '清空已读';
  clr.onclick = clearRead;
  bar.appendChild(span);
  bar.appendChild(btn);
  bar.appendChild(clr);
}

// ---------- 板块分类栏 ----------
function sortCategoriesForBar(list) {
  return [...list].sort((a, b) => {
    const ia = PREFERRED_CATEGORIES.indexOf(a.name);
    const ib = PREFERRED_CATEGORIES.indexOf(b.name);
    if (ia >= 0 && ib >= 0) return ia - ib;
    if (ia >= 0) return -1;
    if (ib >= 0) return 1;
    return (b.topic_count || 0) - (a.topic_count || 0);
  });
}

function renderCategoryBar(categories) {
  const bar = $('cat-bar');
  if (!bar) return;
  categoriesMap = {};
  (categories || []).forEach(c => { if (c && c.id != null) categoriesMap[c.id] = c; });
  if (!categories || !categories.length) {
    bar.hidden = true;
    return;
  }
  bar.hidden = false;
  bar.innerHTML = '';

  const allBtn = document.createElement('button');
  allBtn.type = 'button';
  allBtn.className = 'cat-pill' + (!activeCategory ? ' active' : '');
  allBtn.textContent = '全部';
  allBtn.onclick = () => {
    if (!activeCategory) return;
    activeCategory = null;
    renderCategoryBar(categories);
    load(false);
  };
  bar.appendChild(allBtn);

  sortCategoriesForBar(categories).forEach(cat => {
    const pill = document.createElement('button');
    pill.type = 'button';
    const isAct = activeCategory && String(activeCategory.id) === String(cat.id);
    pill.className = 'cat-pill' + (isAct ? ' active' : '');
    const dot = document.createElement('i');
    dot.className = 'cat-dot';
    dot.style.background = '#' + String(cat.color || '0ea5e9').replace(/^#/, '');
    const txt = document.createElement('span');
    txt.textContent = cat.name;
    pill.appendChild(dot);
    pill.appendChild(txt);
    pill.onclick = () => {
      activeCategory = isAct ? null : { id: cat.id, slug: cat.slug || '', name: cat.name };
      renderCategoryBar(categories);
      load(false);
    };
    bar.appendChild(pill);
  });
}

async function initCategories() {
  try {
    const cached = (await chrome.storage.local.get('cache_categories')).cache_categories;
    if (cached && Array.isArray(cached.list) && cached.list.length) {
      renderCategoryBar(cached.list);
      if (Date.now() - (cached.at || 0) < CATEGORY_CACHE_TTL) return;
    }
  } catch (e) {}

  try {
    const res = await chrome.runtime.sendMessage({ type: 'fetch-categories' });
    if (res && res.ok && Array.isArray(res.categories) && res.categories.length) {
      await chrome.storage.local.set({ cache_categories: { list: res.categories, at: Date.now() } });
      renderCategoryBar(res.categories);
      if (loadedTopics.length) renderTopicList(loadedTopics);
    }
  } catch (e) {}
}

// ---------- 蹲帖命中横幅 ----------
async function renderWatchBar() {
  const bar = $('watch-bar');
  const statusNode = $('watch-status');
  const r = await chrome.storage.local.get('ld_watch_state');
  const st = (r && r.ld_watch_state) || {};
  const hits = Array.isArray(st.hits) ? st.hits : [];
  const unread = hits.filter(h => h && !h.seen);

  if (statusNode && st.checkedAt) {
    statusNode.textContent = `上次检测：${relTime(st.checkedAt)} · 累计命中 ${hits.length} 条（未读 ${unread.length} 条）`;
  }

  if (!bar) return;
  if (!unread.length) {
    bar.hidden = true;
    bar.innerHTML = '';
    return;
  }

  bar.hidden = false;
  bar.innerHTML = '';
  const head = document.createElement('div');
  head.className = 'watch-head';
  const titleSpan = document.createElement('span');
  titleSpan.textContent = `🔔 蹲帖新命中 ${unread.length} 条`;
  const markAllBtn = document.createElement('button');
  markAllBtn.type = 'button';
  markAllBtn.textContent = '全部已读';
  markAllBtn.onclick = async () => {
    hits.forEach(h => { if (h) h.seen = true; });
    await chrome.storage.local.set({ ld_watch_state: st });
    renderWatchBar();
  };
  head.appendChild(titleSpan);
  head.appendChild(markAllBtn);
  bar.appendChild(head);

  const listWrap = document.createElement('div');
  listWrap.className = 'watch-hits';
  unread.slice(0, 6).forEach(hit => {
    const a = document.createElement('a');
    a.className = 'watch-hit';
    a.href = hit.url;
    const tSpan = document.createElement('span');
    tSpan.textContent = hit.title;
    const tm = document.createElement('small');
    tm.style.color = 'var(--text-3)';
    tm.style.flex = 'none';
    tm.textContent = relTime(hit.createdAt);
    a.appendChild(tSpan);
    a.appendChild(tm);
    a.onclick = async e => {
      e.preventDefault();
      hit.seen = true;
      await chrome.storage.local.set({ ld_watch_state: st });
      await markRead(hit.id);
      renderWatchBar();
      chrome.tabs.create({ url: hit.url });
    };
    listWrap.appendChild(a);
  });
  bar.appendChild(listWrap);
}

// ---------- 等级与 LDC 看板 ----------
const TL_NAMES = ['新用户', '基本用户', '成员', '常客', '领导者'];
const TL_SECTIONS = {
  0: [{ title: '活跃', items: [{ label: '浏览话题', target: 5, v: s => s.topics_entered }, { label: '已读帖子', target: 30, v: s => s.posts_read_count }] }, { title: '互动', items: [{ label: '阅读时间', target: 10, unit: '分钟', v: s => Math.floor((s.time_read || 0) / 60) }] }],
  1: [{ title: '活跃', items: [{ label: '访问天数', target: 15, v: s => s.days_visited }, { label: '浏览话题', target: 20, v: s => s.topics_entered }, { label: '已读帖子', target: 100, v: s => s.posts_read_count }] }, { title: '互动', items: [{ label: '给出赞', target: 1, v: s => s.likes_given }, { label: '获得赞', target: 1, v: s => s.likes_received }, { label: '回复话题', target: 3, approx: true, v: s => Math.max(0, (s.post_count || 0) - (s.topic_count || 0)) }, { label: '阅读时间', target: 60, unit: '分钟', v: s => Math.floor((s.time_read || 0) / 60) }] }],
  2: [{ title: '活跃（近 100 天，参考）', items: [{ label: '访问天数', target: 50, approx: true, v: s => s.days_visited }, { label: '浏览话题', target: 500, approx: true, v: s => s.topics_entered }, { label: '浏览帖子', target: 20000, approx: true, v: s => s.posts_read_count }] }, { title: '互动', items: [{ label: '回复话题', target: 10, approx: true, v: s => Math.max(0, (s.post_count || 0) - (s.topic_count || 0)) }, { label: '点赞', target: 30, approx: true, v: s => s.likes_given }, { label: '获赞', target: 20, approx: true, v: s => s.likes_received }, { label: '浏览话题（全周期）', target: 200, v: s => s.topics_entered }, { label: '已读帖子（全周期）', target: 500, v: s => s.posts_read_count }] }]
};

function parseConnect(html) {
  try {
    const doc = new DOMParser().parseFromString(html, 'text/html');
    const card = [...doc.querySelectorAll('div.card, .card')].find(d => /信任级别.*的要求/.test(((d.querySelector('h2, [class*="card-title"]') || {}).textContent) || ''));
    if (!card) return null;
    const title = ((card.querySelector('h2, [class*="card-title"]') || {}).textContent) || '';
    const m = title.match(/信任级别\s*(\d+)/);
    const targetLevel = m ? Number(m[1]) : null;
    const achieved = /已达到|已达标/.test(((card.querySelector('.badge, [class*="badge"]') || {}).textContent) || '');
    const num = x => parseFloat(String(x ?? '0').replace(/[,\s]/g, '')) || 0;
    const leafByText = (scope, text) => [...scope.querySelectorAll('*')].find(el => !el.children.length && el.textContent.trim() === text);
    const sectionOf = title2 => { const leaf = leafByText(card, title2); return (leaf && leaf.nextElementSibling) || null; };
    const pairOf = (scope, label) => {
      if (!scope) return null;
      let node = (leafByText(scope, label) || {}).parentElement;
      while (node && node !== card) {
        const mm = (node.textContent || '').match(/([\d,]+)\s*\/\s*([\d,]+)/);
        if (mm) return { label, cur: num(mm[1]), target: num(mm[2]) };
        node = node.parentElement;
      }
      return null;
    };
    const activity = sectionOf('活跃程度');
    const interaction = sectionOf('互动参与');
    const compliance = sectionOf('合规记录');
    if (!activity || !interaction) return null;
    return {
      targetLevel, achieved,
      activity: ['访问天数', '浏览话题', '浏览帖子'].map(l => pairOf(activity, l)).filter(Boolean),
      interaction: ['回复话题', '点赞', '获赞', '获赞天数', '获赞用户'].map(l => pairOf(interaction, l)).filter(Boolean),
      quota: compliance ? ['被举报帖子', '举报用户'].map(l => pairOf(compliance, l)).filter(Boolean) : []
    };
  } catch (e) { return null; }
}

async function fetchConnectViaTab() {
  const tabs = await chrome.tabs.query({ url: 'https://connect.linux.do/*' });
  const tab = tabs[0];
  if (!tab) return null;
  try {
    const r = await chrome.tabs.sendMessage(tab.id, { type: 'get-page-html' });
    if (r && r.ok && r.html && r.html.length > 1000) return { html: r.html, tabId: tab.id };
  } catch (e) {}
  return null;
}

async function fetchLdcViaTab() {
  const tabs = await chrome.tabs.query({ url: 'https://credit.linux.do/*' });
  const tab = tabs[0];
  if (!tab) return null;
  try {
    const r = await chrome.tabs.sendMessage(tab.id, { type: 'same-origin-fetch', url: 'https://credit.linux.do/api/v1/oauth/user-info', accept: 'application/json' });
    if (r && r.ok && r.text) { const j = JSON.parse(r.text); if (j && j.data) return j.data; }
  } catch (e) {}
  return null;
}

async function renderLevel() {
  const el = $('level-body');
  if (!el) return;
  let hadCache = false;
  try {
    const ch = (await chrome.storage.local.get('cache_level_html')).cache_level_html;
    if (ch && ch.html) { el.innerHTML = ch.html; bindLevelActions(); hadCache = true; }
  } catch (e) {}
  if (!hadCache) el.innerHTML = '<div class="empty" style="padding:14px">正在自动同步等级 / LDC 数据…首次会自动开一个后台页面过 Cloudflare，约需几秒。</div>';

  const levelPromise = chrome.runtime.sendMessage({ type: 'fetch-level' }).catch(e => ({ ok: false, error: String(e.message || e) }));
  const ldcPromise = chrome.runtime.sendMessage({ type: 'fetch-ldc' }).catch(e => ({ ok: false, error: String(e.message || e) }));

  let connect = null;
  try { const r = await chrome.runtime.sendMessage({ type: 'fetch-connect' }); if (r && r.ok) connect = parseConnect(r.html); } catch (e) {}
  if (!connect) {
    try { const via = await fetchConnectViaTab(); if (via) connect = parseConnect(via.html); } catch (e) {}
  }
  if (connect) {
    chrome.storage.local.set({ cache_level_connect: { data: connect, at: Date.now() } }).catch(() => {});
  } else {
    try {
      const cr = await chrome.storage.local.get(['cache_level_connect', 'cache_connect_html']);
      if (cr.cache_connect_html && cr.cache_connect_html.html) connect = parseConnect(cr.cache_connect_html.html);
      if (!connect && cr.cache_level_connect && cr.cache_level_connect.data) connect = cr.cache_level_connect.data;
    } catch (e) {}
  }

  const res = await levelPromise;
  if (!res || !res.ok) {
    if (!hadCache) el.innerHTML = '<div class="empty">拉不到等级数据：' + ((res && res.error) || '未知') + '。请确认浏览器里已登录 linux.do。</div>';
    else el.insertAdjacentHTML('afterbegin', '<div class="status-msg err" style="margin:0 0 6px">自动同步失败，显示上次缓存：' + ((res && res.error) || '未知') + '</div>');
    return;
  }

  const d = res.data;
  const s = d.summary || {};
  const level = d.trust_level || 0;
  const read = await getRead();
  const today = Object.values(read).filter(x => new Date(x).toDateString() === new Date().toDateString()).length;

  let ldcData = null, ldcErr = '', ldcFromCache = false;
  const lr = await ldcPromise;
  if (lr && lr.ok && lr.data) {
    ldcData = lr.data.data || (lr.data.available_balance != null ? lr.data : null);
    if (!ldcData) ldcErr = '接口返回格式变更';
  } else if (lr && lr.error) {
    ldcErr = lr.error;
  }
  if (!ldcData) { try { ldcData = await fetchLdcViaTab(); } catch (e) {} }
  if (ldcData) {
    chrome.storage.local.set({ cache_level_ldc: { data: ldcData, at: Date.now() } }).catch(() => {});
  } else {
    try {
      const c = (await chrome.storage.local.get('cache_level_ldc')).cache_level_ldc;
      if (c && c.data) { ldcData = c.data; ldcFromCache = true; }
    } catch (e) {}
  }

  let ldcLine = '';
  if (ldcData) {
    const avail = ldcData.available_balance ?? ldcData.balance;
    const comm = ldcData.community_balance;
    const inc = (d.gamification_score && comm != null) ? Math.max(0, d.gamification_score - comm) : null;
    ldcLine = '可用 ' + (avail != null ? avail : '—') + (inc != null ? ' · 今日约 +' + inc : '') + (ldcFromCache ? '（缓存）' : '');
  } else {
    ldcLine = ldcErr ? ('未获取：' + ldcErr + '，点下方 LDC 余额登录一次即可同步') : '未获取，点下方 LDC 余额登录一次即可同步';
  }

  const ldcLinks = parseLdcLinks(settings.ldcLinks);
  const ldcLinksHtml = ldcLinks.map(l => `<a class="lvl-link-chip" href="${LDAI.escapeHtml(l.url)}" target="_blank">${LDAI.escapeHtml(l.name)}</a>`).join('');

  let items, sourceNote, exact = false;
  if (connect && ((connect.activity && connect.activity.length) || (connect.interaction && connect.interaction.length))) {
    exact = true;
    items = [...(connect.activity || []), ...(connect.interaction || [])].map(it => ({ ...it, invert: false }));
    (connect.quota || []).forEach(it => items.push({ ...it, invert: true }));
    sourceNote = '精确数（Connect，近 100 天）';
  } else {
    const secs = TL_SECTIONS[level] || TL_SECTIONS[2];
    items = [];
    secs.forEach(sec => sec.items.forEach(it => { const cur = Number(it.v(s)) || 0; items.push({ label: it.label, cur, target: it.target, invert: false }); }));
    sourceNote = '参考数（全周期，非 100 天窗口）';
  }

  const isPass = it => it.invert ? it.cur <= it.target : it.cur >= it.target;
  const failing = items.filter(it => !isPass(it));
  const passing = items.filter(it => isPass(it));
  const row = it => {
    const pct = Math.max(0, Math.min(100, it.target > 0 ? (it.cur / it.target * 100) : 100));
    const bad = !isPass(it);
    return `<div class="lvl-row"><div class="lvl-head"><span>${LDAI.escapeHtml(it.label)}</span><b>${it.cur.toLocaleString()} / ${it.target.toLocaleString()}</b></div><div class="lvl-bar"><i class="${bad ? 'warn' : ''}" style="width:${pct}%"></i></div></div>`;
  };
  const pill = exact ? (failing.length ? '未达到' : '已达标') : '未确认';
  const next = level >= 3
    ? (exact && failing.length ? `Lv3 保级预警，还差 ${failing.length} 项：${failing.map(f => f.label + ' ' + f.cur.toLocaleString() + '/' + f.target.toLocaleString()).join('，')}。` : 'Lv3 保持中：近 100 天持续达标即可保级。')
    : (exact
      ? (failing.length ? `升 Lv${connect.targetLevel || (level + 1)} 还差 ${failing.length} 项：${failing.map(f => f.label + ' ' + f.cur.toLocaleString() + '/' + f.target.toLocaleString()).join('，')}。` : '各项指标已达标，等每日凌晨统计晋升。')
      : '未同步到 Connect 100 天精确数据，当前显示全周期参考（确认已登录 <a href="https://connect.linux.do" target="_blank">connect.linux.do</a>）。');

  const rbQuickHtml = settings.readBoost
    ? `<div class="lvl-btns" style="margin-top:8px"><button id="lvl-rb-start" class="primary">自动读帖</button><button id="lvl-rb-stop" class="danger">停止</button><button id="lvl-rb-settings">参数</button></div><div class="status-msg" id="lvl-rb-msg"></div>`
    : '';

  el.innerHTML = `
    <div class="lvl-wrap">
      <div class="card">
        <div class="lvl-head2"><span class="lvl-cur">Lv${level}</span><b>${TL_NAMES[level] || ''}</b><span style="color:var(--text-2)">${LDAI.escapeHtml(d.username || '')}</span><span class="lvl-pill ${exact && !failing.length ? 'ok' : ''}">${pill}</span></div>
        <div class="lvl-sub">${next}</div>
        <div class="lvl-sub">今日已读 ${today} 帖 · ${sourceNote}</div>
      </div>
      <div class="card">
        ${failing.map(row).join('') || '<div class="lvl-sub" style="margin-top:0">当前各项考核指标均已达标</div>'}
        ${passing.length ? `<details style="margin-top:8px"><summary style="cursor:pointer;font-size:12px;color:var(--text-2)">已达标 ${passing.length} 项</summary><div style="margin-top:6px">${passing.map(row).join('')}</div></details>` : ''}
      </div>
      <div class="card">
        <div class="lvl-head"><b>LDC</b><span style="color:var(--text-2)">${LDAI.escapeHtml(ldcLine)}</span></div>
        <div class="lvl-links">${ldcLinksHtml}</div>
      </div>
      <div class="card">
        <div class="lvl-btns"><button id="lvl-go-latest">最新帖</button><button id="lvl-go-top">最热帖</button></div>
        ${rbQuickHtml}
      </div>
    </div>`;
  bindLevelActions();
  try { await chrome.storage.local.set({ cache_level_html: { html: el.innerHTML, at: Date.now() } }); } catch (e) {}
}

function bindLevelActions() {
  const gl = $('lvl-go-latest'); if (gl) gl.onclick = () => chrome.tabs.create({ url: 'https://linux.do/latest' });
  const gt = $('lvl-go-top'); if (gt) gt.onclick = () => chrome.tabs.create({ url: 'https://linux.do/top' });
  const lrs = $('lvl-rb-start'); if (lrs) lrs.onclick = () => triggerReadBoost('start', $('lvl-rb-msg'));
  const lrp = $('lvl-rb-stop'); if (lrp) lrp.onclick = () => triggerReadBoost('stop', $('lvl-rb-msg'));
  const lrc = $('lvl-rb-settings'); if (lrc) lrc.onclick = () => triggerReadBoost('settings', $('lvl-rb-msg'));
}

function parseLdcLinks(raw) {
  const def = DEFAULTS.ldcLinks;
  const lines = String(raw || def).split('\n').map(x => x.trim()).filter(Boolean);
  return lines.map(line => {
    const i = line.indexOf('|');
    if (i < 0) {
      let host = line;
      try { host = new URL(line.startsWith('http') ? line : 'https://' + line).hostname.replace(/^www\./, ''); } catch (e) {}
      const url = /^https?:\/\//i.test(line) ? line : 'https://' + line;
      return { name: host, url };
    }
    const name = line.slice(0, i).trim();
    const rawUrl = line.slice(i + 1).trim();
    const url = /^https?:\/\//i.test(rawUrl) ? rawUrl : (rawUrl ? 'https://' + rawUrl : '');
    return { name: name || url, url };
  }).filter(l => l.url);
}

// ---------- 看帖列表与分页 ----------
function slimTopicList(data) {
  const usersById = {};
  (data && data.users ? data.users : []).forEach(u => { if (u && u.id != null) usersById[u.id] = u.username || ''; });
  const rawTopics = (data && data.topic_list && data.topic_list.topics) || [];
  const topics = rawTopics.slice(0, 60).map(tp => {
    const authors = [];
    if (tp.last_poster_username) authors.push(tp.last_poster_username);
    (tp.posters || []).forEach(pr => {
      const name = pr && pr.user_id != null ? usersById[pr.user_id] : '';
      if (name && !authors.includes(name)) authors.push(name);
    });
    return {
      id: tp.id,
      slug: tp.slug || 'topic',
      title: tp.title || '',
      excerpt: tp.excerpt ? String(tp.excerpt).slice(0, 120) : '',
      category_id: tp.category_id || null,
      tags: Array.isArray(tp.tags) ? tp.tags.slice(0, 3) : [],
      like_count: tp.like_count || 0,
      posts_count: tp.posts_count || 0,
      views: tp.views || 0,
      pinned: !!tp.pinned,
      created_at: tp.created_at || '',
      last_posted_at: tp.last_posted_at || '',
      last_poster_username: tp.last_poster_username || '',
      _authors: authors
    };
  });
  const more = !!(data && data.topic_list && data.topic_list.more_topics_url) || rawTopics.length >= 25;
  return { topics, more };
}

function updateLoadMoreUi() {
  const wrap = $('load-more-wrap');
  const btn = $('load-more-btn');
  if (!wrap || !btn) return;
  const canPage = kind === 'new' || !!activeCategory;
  wrap.hidden = !(canPage && hasMoreTopics && loadedTopics.length > 0);
  btn.disabled = loadingMore;
  btn.textContent = loadingMore ? '加载中…' : '加载下一页';
}

async function renderTopicList(allRaw) {
  if (!listEl) return;
  const bUsers = LDUtils.compileUserRules(settings.blockUsers);
  const bKws = LDUtils.compileKeywordRules(settings.blockKeywords);

  const filteredByBlock = (allRaw || []).filter(tp => {
    const hay = (tp.title || '') + ' ' + (tp.excerpt || '') + ' ' + ((tp.tags || []).join(' '));
    if (LDUtils.matchKeyword(hay, bKws)) return false;
    if (!bUsers.size) return true;
    const names = [];
    if (tp.last_poster_username) names.push(tp.last_poster_username);
    (tp._authors || []).forEach(a => { if (a) names.push(a); });
    return !LDUtils.matchUser(names, bUsers);
  });

  const read = await getRead();
  const hiddenCount = settings.hideRead && !showRead ? filteredByBlock.filter(t => read[String(t.id)]).length : 0;
  const visible = settings.hideRead && !showRead ? filteredByBlock.filter(t => !read[String(t.id)]) : filteredByBlock;
  const favs = await getFavs();
  updateReadBar(hiddenCount);

  if (!visible.length) {
    listEl.innerHTML = '<div class="empty">' + (hiddenCount > 0 ? '当前加载的帖子都看过了，可点上方“显示已读”或下方“加载下一页”' : '暂无符合条件的帖子，点右上角刷新试试') + '</div>';
    updateLoadMoreUi();
    return;
  }

  listEl.innerHTML = '';
  const frag = document.createDocumentFragment();
  visible.forEach(t => {
    const wrap = document.createElement('div');
    wrap.className = 'item';

    const a = document.createElement('a');
    a.style.flex = '1';
    a.style.minWidth = '0';
    a.style.color = 'inherit';
    const topicUrl = `https://linux.do/t/${t.slug || 'topic'}/${t.id}`;
    a.href = topicUrl;

    const titleDiv = document.createElement('div');
    titleDiv.className = 't';
    titleDiv.textContent = (t.pinned ? '📌 ' : '') + (t.title || '(无标题)');

    const metaDiv = document.createElement('div');
    metaDiv.className = 'm';

    const cat = t.category_id && categoriesMap[t.category_id];
    if (cat && (!activeCategory || String(activeCategory.id) !== String(cat.id))) {
      const cb = document.createElement('span');
      cb.className = 'cat-badge';
      const dot = document.createElement('i');
      dot.className = 'cat-dot';
      dot.style.background = '#' + String(cat.color || '0ea5e9').replace(/^#/, '');
      cb.appendChild(dot);
      cb.appendChild(document.createTextNode(cat.name));
      metaDiv.appendChild(cb);
    }

    (t.tags || []).slice(0, 2).forEach(tg => {
      const tb = document.createElement('span');
      tb.className = 'tag-badge';
      tb.textContent = '#' + tg;
      metaDiv.appendChild(tb);
    });

    const statsText = [
      (Math.max(0, (t.posts_count || 1) - 1)) + ' 回复',
      t.like_count ? ('♥ ' + t.like_count) : '',
      (t.views || 0) + ' 浏览',
      relTime(t.last_posted_at || t.created_at)
    ].filter(Boolean).join(' · ');
    const statSpan = document.createElement('span');
    statSpan.textContent = statsText;
    metaDiv.appendChild(statSpan);

    a.appendChild(titleDiv);
    a.appendChild(metaDiv);
    a.addEventListener('click', async e => {
      e.preventDefault();
      await markRead(t.id);
      if (settings.hideRead && !showRead) wrap.remove();
      const r2 = await getRead();
      updateReadBar(filteredByBlock.filter(x => r2[String(x.id)]).length);
      chrome.tabs.create({ url: topicUrl });
    });

    const actions = document.createElement('div');
    actions.className = 'item-actions';

    const aiItemBtn = document.createElement('button');
    aiItemBtn.type = 'button';
    aiItemBtn.className = 'item-ai';
    aiItemBtn.textContent = '✦';
    aiItemBtn.title = '免开帖 AI 速读';
    aiItemBtn.onclick = e => {
      e.stopPropagation();
      runAiForTopic({ id: t.id, slug: t.slug, title: t.title, url: topicUrl, wrapEl: wrap }, 'posts');
    };

    const isFav = favs.some(f => f.id === t.id);
    const star = document.createElement('button');
    star.type = 'button';
    star.className = 'item-star' + (isFav ? ' on' : '');
    star.textContent = isFav ? '★' : '☆';
    star.title = isFav ? '取消收藏' : '收藏';
    star.onclick = e => { e.stopPropagation(); toggleFav(t); };

    actions.appendChild(aiItemBtn);
    actions.appendChild(star);
    wrap.appendChild(a);
    wrap.appendChild(actions);
    frag.appendChild(wrap);
  });

  listEl.appendChild(frag);
  updateLoadMoreUi();
}

function buildCurrentFeedUrl(page) {
  const feed = kind === 'new' ? 'latest' : (kind === 'unread' ? 'unread' : 'top');
  let path = '/' + feed + '.json';
  if (activeCategory && activeCategory.id) {
    const seg = activeCategory.slug
      ? (encodeURIComponent(activeCategory.slug) + '/' + encodeURIComponent(activeCategory.id))
      : encodeURIComponent(activeCategory.id);
    path = '/c/' + seg + '/l/' + feed + '.json';
  }
  return 'https://linux.do' + path + (page > 0 ? ('?page=' + page) : '');
}

async function fetchViaPage(msgType, targetUrl) {
  const tabs = await chrome.tabs.query({ url: 'https://linux.do/*' });
  for (const tab of tabs) {
    try {
      const res = await chrome.tabs.sendMessage(tab.id, { type: msgType || 'fetch-via-page', kind, url: targetUrl });
      if (res && res.ok) return res;
    } catch (e) {}
  }
  return { ok: false, error: '没有已打开的 linux.do 页面可中转' };
}

async function load(append) {
  if (!listEl) return;
  const isAppend = !!append;
  if (isAppend) {
    if (loadingMore) return;
    loadingMore = true;
    updateLoadMoreUi();
  } else {
    currentPage = 0;
    hasMoreTopics = false;
  }

  const nextPage = isAppend ? (currentPage + 1) : 0;
  const targetUrl = buildCurrentFeedUrl(nextPage);
  const cacheKey = 'cache_' + kind + (activeCategory ? ('_c' + activeCategory.id) : '');

  let cached = null;
  if (!isAppend) {
    cached = (await chrome.storage.local.get(cacheKey))[cacheKey];
    if (cached && cached.data && Array.isArray(cached.data.topics)) {
      loadedTopics = cached.data.topics;
      hasMoreTopics = !!cached.data.more;
      renderTopicList(loadedTopics);
      if ($('time')) $('time').textContent = '缓存 · ' + new Date(cached.at).toLocaleTimeString();
    } else if (cached && cached.data && cached.data.topic_list) {
      const legacy = slimTopicList(cached.data);
      loadedTopics = legacy.topics;
      hasMoreTopics = legacy.more;
      renderTopicList(loadedTopics);
    } else {
      showStatus('加载中…');
      listEl.innerHTML = '';
      updateLoadMoreUi();
    }
  }

  let lastErr = '';
  let res = await fetchViaPage('fetch-via-page', targetUrl);
  if (!res || !res.ok) {
    try {
      const bg = await chrome.runtime.sendMessage({
        type: 'fetch-topics',
        kind,
        categoryId: activeCategory ? activeCategory.id : '',
        categorySlug: activeCategory ? activeCategory.slug : '',
        page: nextPage
      });
      if (bg && bg.ok) res = bg;
      else if (bg && bg.error) lastErr = bg.error;
    } catch (e) { lastErr = String(e.message || e); }
  }
  if ((!res || !res.ok) && !isAppend && !activeCategory && kind !== 'unread') {
    const dom = await fetchViaPage('fetch-via-dom');
    if (dom && dom.ok) res = dom;
  }
  if ((!res || !res.ok) && settings.autoCF !== false && kind !== 'unread') {
    if (!isAppend) showStatus('正在后台自动过 Cloudflare 验证…');
    try {
      const cf = await chrome.runtime.sendMessage({ type: 'auto-pass-cf', kind, url: targetUrl });
      if (cf && cf.ok) res = cf;
      else if (cf && cf.error) lastErr = cf.error;
    } catch (e) { lastErr = String(e.message || e); }
  }

  loadingMore = false;

  if (res && res.ok && res.data) {
    const parsed = slimTopicList(res.data);
    hasMoreTopics = parsed.more;
    if (isAppend) {
      currentPage = nextPage;
      const seen = new Set(loadedTopics.map(x => x.id));
      parsed.topics.forEach(tp => { if (!seen.has(tp.id)) { seen.add(tp.id); loadedTopics.push(tp); } });
    } else {
      currentPage = 0;
      loadedTopics = parsed.topics;
      await chrome.storage.local.set({ [cacheKey]: { data: parsed, at: Date.now() } });
    }
    hideStatus();
    await renderTopicList(loadedTopics);
    if ($('time')) $('time').textContent = '刚刚更新';
    return;
  }

  updateLoadMoreUi();
  if (!isAppend && (!cached || !loadedTopics.length)) {
    listEl.innerHTML = '<div class="empty">暂未获取到帖子</div>';
  }
  showStatus('拉取失败：' + (lastErr || (res && res.error) || '未知'), true);
}

// ---------- 动态申请自定义 AI 接口域名权限 ----------
async function ensureAiOriginPermission(baseUrl) {
  const pattern = LDUtils.toOriginPattern(baseUrl);
  if (!pattern) throw new Error('接口地址格式无效，请以 https:// 或 http:// 开头');
  if (!chrome.permissions || !chrome.permissions.contains || !chrome.permissions.request) return true;
  const already = await chrome.permissions.contains({ origins: [pattern] });
  if (already) return true;
  const granted = await chrome.permissions.request({ origins: [pattern] });
  if (!granted) throw new Error('未授予访问 ' + pattern + ' 的权限，无法请求该接口');
  return true;
}

// ---------- 设置读写与可视化编辑 ----------
async function loadSettings() {
  const r = await chrome.storage.local.get(['ld_settings', 'ld_boss_active']);
  let stored = r && r.ld_settings;
  if (!stored || !Object.keys(stored).length) {
    try {
      const sr = await chrome.storage.sync.get('ld_settings_backup');
      if (sr && sr.ld_settings_backup && Object.keys(sr.ld_settings_backup).length) {
        stored = sr.ld_settings_backup;
        await chrome.storage.local.set({ ld_settings: stored });
      }
    } catch (e) {}
  }
  settings = { ...DEFAULTS, ...(stored || {}) };
  settingsLoaded = true;

  const set = (id, v) => { const el = $(id); if (el) el.value = v; };
  const chk = (id, v) => { const el = $(id); if (el) el.checked = !!v; };

  set('set-theme', settings.theme);
  chk('set-newTab', settings.newTab);
  chk('set-showTime', settings.showTime);
  chk('set-showFloor', settings.showFloor);
  chk('set-hideSignature', settings.hideSignature);
  chk('set-hideImages', settings.hideImages);
  chk('set-bossKey', settings.bossKey);
  chk('set-privacy', settings.privacy);
  chk('set-openSidebarOnClick', settings.openSidebarOnClick !== false);
  chk('set-floatSidebar', !!settings.floatSidebar);
  chk('set-hideRead', settings.hideRead !== false);
  chk('set-readBoost', !!settings.readBoost);
  chk('set-autoCF', settings.autoCF !== false);
  chk('set-watchEnabled', !!settings.watchEnabled);
  chk('set-watchNotify', settings.watchNotify !== false);
  set('set-watchKeywords', settings.watchKeywords || '');
  set('set-blockUsers', settings.blockUsers);
  set('set-blockKeywords', settings.blockKeywords);
  set('set-aiProvider', settings.aiProvider || 'openai');
  set('set-aiKey', settings.aiKey || '');
  set('set-aiModel', settings.aiModel || 'gpt-4o-mini');
  set('set-aiBaseUrl', settings.aiBaseUrl || 'https://api.openai.com/v1');
  set('set-aiStyle', settings.aiStyle || 'brief');
  set('set-ldcLinks', settings.ldcLinks || '');
  set('set-quickReplies', settings.quickReplies);
  chk('set-quickReplyBtn', settings.quickReplyBtn !== false);
  set('set-customCSS', settings.customCSS);

  document.body.classList.toggle('theme-dark', settings.theme === 'dark');
  syncThemeGrid(settings.theme);
  syncAllChipEditors();
  renderLdcLinkRows();
  applyBossMask(!!(r && r.ld_boss_active));
}

async function saveSettings() {
  if (!settingsLoaded) return;
  const val = id => { const el = $(id); return el ? el.value : settings[id.replace('set-', '')]; };
  const checked = id => { const el = $(id); return el ? el.checked : settings[id.replace('set-', '')]; };

  const oldTheme = settings.theme;
  const themeVal = val('set-theme') || settings.theme;
  const upstreamSkins = ['dingtalk', 'feishu', 'wecom'];
  const upstreamIM = upstreamSkins.includes(themeVal);

  settings = {
    theme: themeVal,
    upstreamIM,
    upstreamSkin: upstreamIM ? themeVal : (settings.upstreamSkin || 'dingtalk'),
    upstreamVersion: settings.upstreamVersion || '1.3.7',
    newTab: checked('set-newTab'),
    showTime: checked('set-showTime'),
    showFloor: checked('set-showFloor'),
    hideSignature: checked('set-hideSignature'),
    hideImages: checked('set-hideImages'),
    bossKey: checked('set-bossKey'),
    privacy: checked('set-privacy'),
    openSidebarOnClick: checked('set-openSidebarOnClick'),
    floatSidebar: checked('set-floatSidebar'),
    floatOpen: settings.floatOpen !== false,
    hideRead: checked('set-hideRead'),
    readBoost: checked('set-readBoost'),
    autoCF: checked('set-autoCF'),
    watchEnabled: checked('set-watchEnabled'),
    watchNotify: checked('set-watchNotify'),
    watchKeywords: val('set-watchKeywords') || '',
    blockUsers: val('set-blockUsers'),
    blockKeywords: val('set-blockKeywords'),
    quickReplies: val('set-quickReplies'),
    quickReplyBtn: checked('set-quickReplyBtn'),
    customCSS: val('set-customCSS'),
    onlyOP: settings.onlyOP,
    aiProvider: val('set-aiProvider') || 'openai',
    aiKey: val('set-aiKey') || '',
    aiModel: val('set-aiModel') || 'gpt-4o-mini',
    aiBaseUrl: val('set-aiBaseUrl') || 'https://api.openai.com/v1',
    aiStyle: val('set-aiStyle') || 'brief',
    ldcLinks: val('set-ldcLinks') || ''
  };

  await chrome.storage.local.set({ ld_settings: settings });
  try { await chrome.storage.sync.set({ ld_settings_backup: settings }); } catch (e) {}
  try { await chrome.runtime.sendMessage({ type: 'set-panel-behavior' }); } catch (e) {}
  document.body.classList.toggle('theme-dark', settings.theme === 'dark');
  syncThemeGrid(settings.theme);
  showToast('设置已保存');

  if (loadedTopics.length) renderTopicList(loadedTopics);
  if (themeVal !== oldTheme) {
    const tabs = await chrome.tabs.query({ url: 'https://linux.do/*' });
    for (const tab of tabs) {
      try { await chrome.tabs.sendMessage(tab.id, { type: 'apply-theme-now', skin: themeVal }); }
      catch (e) { try { await chrome.tabs.reload(tab.id); } catch (e2) {} }
    }
  }
}

function syncThemeGrid(val) {
  document.querySelectorAll('#theme-grid .theme-pill').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.theme === val);
  });
}

function renderChipEditor(box) {
  const target = $(box.dataset.target);
  const list = box.querySelector('.chip-list');
  if (!target || !list) return;
  const items = String(target.value || '').split('\n').map(x => x.trim()).filter(Boolean);
  list.innerHTML = '';
  items.forEach((txt, idx) => {
    const chip = document.createElement('span');
    chip.className = 'chip';
    const span = document.createElement('span');
    span.textContent = txt;
    span.title = txt;
    const del = document.createElement('button');
    del.type = 'button';
    del.textContent = '×';
    del.title = '删除';
    del.onclick = () => {
      items.splice(idx, 1);
      target.value = items.join('\n');
      renderChipEditor(box);
      saveSettings();
    };
    chip.appendChild(span);
    chip.appendChild(del);
    list.appendChild(chip);
  });
}

function syncAllChipEditors() {
  document.querySelectorAll('.chip-editor').forEach(renderChipEditor);
}

function bindVisualEditors() {
  document.querySelectorAll('#theme-grid .theme-pill').forEach(btn => {
    btn.onclick = () => {
      const sel = $('set-theme');
      if (!sel) return;
      sel.value = btn.dataset.theme;
      syncThemeGrid(btn.dataset.theme);
      saveSettings();
    };
  });

  document.querySelectorAll('.chip-editor').forEach(box => {
    const target = $(box.dataset.target);
    const input = box.querySelector('.chip-add input');
    const addBtn = box.querySelector('.chip-add button');
    const validateMode = box.dataset.validate || '';
    if (!target || !input || !addBtn) return;

    const addItem = () => {
      let v = input.value.trim();
      if (!v) return;
      if (validateMode === 'user') {
        v = LDUtils.normalizeUsername(v);
        if (!v) return;
      } else if (validateMode === 'keyword') {
        const parsed = LDUtils.parseKeywordRule(v);
        if (!parsed) return;
        if (parsed.kind === 'invalid') {
          showToast(parsed.error);
          return;
        }
      }
      const items = String(target.value || '').split('\n').map(x => x.trim()).filter(Boolean);
      if (!items.includes(v)) items.push(v);
      target.value = items.join('\n');
      input.value = '';
      renderChipEditor(box);
      saveSettings();
    };
    addBtn.onclick = addItem;
    input.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); addItem(); } });
  });

  const addLinkBtn = $('ldc-link-add');
  if (addLinkBtn) {
    addLinkBtn.onclick = () => {
      const box = $('ldc-link-rows');
      if (!box) return;
      box.appendChild(createLdcRow('', ''));
      const last = box.lastElementChild && box.lastElementChild.querySelector('input');
      if (last) last.focus();
    };
  }
}

function syncLdcTextareaFromRows() {
  const box = $('ldc-link-rows');
  const ta = $('set-ldcLinks');
  if (!box || !ta) return;
  const lines = [];
  box.querySelectorAll('.link-row').forEach(row => {
    const inputs = row.querySelectorAll('input');
    const name = ((inputs[0] && inputs[0].value) || '').trim();
    const url = ((inputs[1] && inputs[1].value) || '').trim();
    if (!url) return;
    lines.push(name ? (name + '|' + url) : url);
  });
  ta.value = lines.join('\n');
  saveSettings();
}

function createLdcRow(name, url) {
  const row = document.createElement('div');
  row.className = 'link-row';
  const nameIn = document.createElement('input');
  nameIn.type = 'text';
  nameIn.placeholder = '名称';
  nameIn.value = name || '';
  const urlIn = document.createElement('input');
  urlIn.type = 'text';
  urlIn.placeholder = 'https://...';
  urlIn.value = url || '';
  const del = document.createElement('button');
  del.type = 'button';
  del.textContent = '×';
  del.title = '删除';
  let rowTimer = null;
  const syncSoon = () => { clearTimeout(rowTimer); rowTimer = setTimeout(syncLdcTextareaFromRows, 250); };
  nameIn.addEventListener('input', syncSoon);
  urlIn.addEventListener('input', syncSoon);
  nameIn.addEventListener('change', syncLdcTextareaFromRows);
  urlIn.addEventListener('change', syncLdcTextareaFromRows);
  del.onclick = () => { row.remove(); syncLdcTextareaFromRows(); };
  row.appendChild(nameIn);
  row.appendChild(urlIn);
  row.appendChild(del);
  return row;
}

function renderLdcLinkRows() {
  const box = $('ldc-link-rows');
  const ta = $('set-ldcLinks');
  if (!box || !ta) return;
  box.innerHTML = '';
  const raw = String(ta.value || '').split('\n').map(x => x.trim()).filter(Boolean);
  raw.forEach(line => {
    const i = line.indexOf('|');
    const name = i >= 0 ? line.slice(0, i).trim() : '';
    const url = (i >= 0 ? line.slice(i + 1) : line).trim();
    box.appendChild(createLdcRow(name, url));
  });
}

function bindSettings() {
  let inputSaveTimer = null;
  const saveOnInput = () => { clearTimeout(inputSaveTimer); inputSaveTimer = setTimeout(saveSettings, 250); };

  const rbToggle = $('set-readBoost');
  if (rbToggle) {
    rbToggle.addEventListener('change', () => {
      if (rbToggle.checked && !confirm('开启 ReadBoost 模块提示：\n自动刷阅读进度存在违反 LINUX DO 社区规则并导致限流/封号的风险。\n确定要启用该模块吗？')) {
        rbToggle.checked = false;
        return;
      }
      saveSettings();
    });
  }

  ['set-theme', 'set-newTab', 'set-showTime', 'set-showFloor', 'set-hideSignature', 'set-hideImages', 'set-bossKey', 'set-privacy', 'set-openSidebarOnClick', 'set-floatSidebar', 'set-hideRead', 'set-autoCF', 'set-watchEnabled', 'set-watchNotify', 'set-watchKeywords', 'set-aiProvider', 'set-aiKey', 'set-aiModel', 'set-aiBaseUrl', 'set-aiStyle', 'set-ldcLinks',
   'set-blockUsers', 'set-blockKeywords', 'set-quickReplies', 'set-quickReplyBtn', 'set-customCSS'].forEach(id => {
    const el = $(id);
    if (!el) return;
    el.addEventListener('change', saveSettings);
    if (el.tagName === 'TEXTAREA' || (el.tagName === 'INPUT' && el.type !== 'checkbox')) {
      el.addEventListener('input', saveOnInput);
    }
  });

  async function exportSettingsFile() {
    let favs = [];
    let read = {};
    try { favs = await getFavs(); } catch (e) {}
    try { read = await getRead(); } catch (e) {}
    const payload = {
      app: 'linuxdo-lite',
      schema: 2,
      exportedAt: new Date().toISOString(),
      settings: settings,
      favorites: favs,
      readTopics: read
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'linuxdo-lite-backup.json';
    a.click();
    URL.revokeObjectURL(url);
  }

  const extExportBtn = $('ext-export-backup');
  const extImportBtn = $('ext-import-backup');
  const file = $('set-import-file');
  if (extExportBtn) extExportBtn.onclick = async () => { await exportSettingsFile(); showToast('已导出配置备份'); };
  if (extImportBtn && file) {
    extImportBtn.onclick = () => file.click();
    file.onchange = async () => {
      const f = file.files[0];
      if (!f) return;
      try {
        const raw = JSON.parse(await f.text());
        const s = raw && raw.settings ? raw.settings : raw;
        if (!s || typeof s !== 'object') throw new Error('格式不对');
        settings = { ...DEFAULTS, ...s };
        await chrome.storage.local.set({ ld_settings: settings });
        if (raw && Array.isArray(raw.favorites)) await chrome.storage.local.set({ ld_favorites: raw.favorites });
        if (raw && raw.readTopics && typeof raw.readTopics === 'object') await chrome.storage.local.set({ ld_read_topics: raw.readTopics });
        try { await chrome.storage.sync.set({ ld_settings_backup: settings }); } catch (e) {}
        await loadSettings();
        await renderFavs();
        if (listEl) load(false);
        showToast('配置已导入');
      } catch (e) { showToast('导入失败：JSON 格式无效'); }
      file.value = '';
    };
  }

  const reset = $('set-reset');
  if (reset) {
    reset.onclick = async () => {
      if (!confirm('确定恢复默认设置吗？自定义链接和 AI Key 也会被重置。')) return;
      settings = { ...DEFAULTS };
      await chrome.storage.local.set({ ld_settings: settings });
      try { await chrome.storage.sync.set({ ld_settings_backup: settings }); } catch (e) {}
      await loadSettings();
      showToast('已恢复默认设置');
    };
  }

  // 扩展更新检测
  const curVerEl = $('ext-cur-ver');
  if (curVerEl && chrome.runtime && chrome.runtime.getManifest) {
    curVerEl.textContent = 'v' + chrome.runtime.getManifest().version;
  }
  const chkUpdBtn = $('ext-check-update');
  const dlUpdBtn = $('ext-download-update');
  const updStat = $('ext-update-status');
  let latestDownloadUrl = '';
  if (dlUpdBtn) {
    dlUpdBtn.onclick = () => {
      if (!latestDownloadUrl) return;
      exportSettingsFile().catch(() => {});
      chrome.tabs.create({ url: latestDownloadUrl });
    };
  }
  if (chkUpdBtn) {
    chkUpdBtn.onclick = async () => {
      if (updStat) updStat.textContent = '正在检查 GitHub 最新版本…';
      if (dlUpdBtn) dlUpdBtn.hidden = true;
      try {
        const r = await chrome.runtime.sendMessage({ type: 'check-ext-update' });
        if (!r || !r.ok) throw new Error((r && r.error) || '检查失败');
        if (r.hasUpdate) {
          latestDownloadUrl = r.downloadUrl || r.releaseUrl;
          const sourceZip = r.downloadKind === 'source';
          if (dlUpdBtn) {
            dlUpdBtn.hidden = false;
            dlUpdBtn.textContent = sourceZip ? '下载源码包 v' + r.latestVersion : '下载 v' + r.latestVersion;
            dlUpdBtn.title = sourceZip ? '将下载 linuxdo-lite-main.zip，解压后选内层文件夹' : '将下载 linuxdo-lite.zip';
          }
          if (updStat) {
            updStat.textContent = '发现新版本 v' + r.latestVersion + '：点下载会自动先导出一份配置备份，解压覆盖原扩展目录并刷新即可升级。';
          }
          showToast('发现新版本 v' + r.latestVersion);
        } else {
          if (updStat) updStat.textContent = '已是最新版本（v' + r.currentVersion + '）。';
          showToast('已是最新版本');
        }
      } catch (e) {
        const msg = '检查失败：' + (e.message || e);
        if (updStat) updStat.textContent = msg;
        showToast(msg);
      }
    };
  }

  // 蹲帖监控操作
  const watchPresetBtn = $('set-watch-preset');
  if (watchPresetBtn) {
    watchPresetBtn.onclick = async () => {
      const ta = $('set-watchKeywords');
      if (!ta) return;
      const existing = String(ta.value || '').split('\n').map(x => x.trim()).filter(Boolean);
      WATCH_PRESET_KEYWORDS.forEach(k => { if (!existing.includes(k)) existing.push(k); });
      ta.value = existing.join('\n');
      syncAllChipEditors();
      await saveSettings();
      showToast('已填入常用福利监控词');
    };
  }
  const watchNowBtn = $('watch-check-now');
  if (watchNowBtn) {
    watchNowBtn.onclick = async () => {
      await saveSettings();
      const stNode = $('watch-status');
      if (stNode) stNode.textContent = '正在扫描最新帖…';
      try {
        const r = await chrome.runtime.sendMessage({ type: 'run-watch-now' });
        if (!r || !r.ok) throw new Error((r && r.error) || '检测失败');
        await renderWatchBar();
        showToast(r.matched > 0 ? `新命中 ${r.matched} 条帖子！` : '检测完成，暂无新命中');
      } catch (e) {
        if (stNode) stNode.textContent = '检测失败：' + (e.message || e);
        showToast('检测失败：' + (e.message || e));
      }
    };
  }
  const watchClearBtn = $('watch-clear-hits');
  if (watchClearBtn) {
    watchClearBtn.onclick = async () => {
      await chrome.storage.local.set({ ld_watch_state: { lastTopicId: 0, checkedAt: 0, hits: [] } });
      await renderWatchBar();
      showToast('已清空蹲帖记录');
    };
  }
}

// 自定义 CSS 示例与 LDC 标题补全
const cssEx = $('set-customCSS-example');
if (cssEx) {
  cssEx.onclick = async () => {
    const el = $('set-customCSS');
    if (el) el.value = '.topic-list-item { background: #fffbe6; }\n.topic-list { font-size: 15px; }\n.d-header { display: none; }';
    await saveSettings();
    showToast('已填入示例 CSS');
  };
}

const ldcTitleBtn = $('set-ldcLinks-titles');
if (ldcTitleBtn) {
  ldcTitleBtn.onclick = async () => {
    const el = $('set-ldcLinks');
    if (!el) return;
    const lines = el.value.split('\n').map(x => x.trim()).filter(Boolean);
    if (!lines.length) { showToast('请先添加链接网址'); return; }
    showToast('正在获取标题…');
    const out = [];
    for (const line of lines) {
      const i = line.indexOf('|');
      const url = (i >= 0 ? line.slice(i + 1) : line).trim();
      const oldName = i >= 0 ? line.slice(0, i).trim() : '';
      if (oldName) { out.push(line); continue; }
      let name = '';
      try {
        const r = await chrome.runtime.sendMessage({ type: 'fetch-title', url });
        if (r && r.ok && r.title) name = r.title;
        else { try { name = new URL(url.startsWith('http') ? url : 'https://' + url).hostname.replace(/^www\./, ''); } catch (e) { name = url; } }
      } catch (e) { name = url; }
      out.push(name + '|' + url);
    }
    el.value = out.join('\n');
    await saveSettings();
    renderLdcLinkRows();
    showToast('标题已补全');
  };
}

// ---------- AI 预设与动态授权连接测试 ----------
function bindAiPreset(btnId, presetKey) {
  const btn = $(btnId);
  const preset = AI_PRESETS[presetKey];
  if (!btn || !preset) return;
  btn.onclick = async () => {
    if ($('set-aiBaseUrl')) $('set-aiBaseUrl').value = preset.base;
    if ($('set-aiModel')) $('set-aiModel').value = preset.model;
    try { await ensureAiOriginPermission(preset.base); } catch (e) {}
    await saveSettings();
    showToast(`已填入 ${preset.label} 地址与模型，请填写 API Key`);
  };
}
bindAiPreset('set-ai-preset-deepseek', 'deepseek');
bindAiPreset('set-ai-preset-siliconflow', 'siliconflow');
bindAiPreset('set-ai-preset-openrouter', 'openrouter');
bindAiPreset('set-ai-preset-openai', 'openai');

const aiTest = $('set-test-ai');
if (aiTest) {
  aiTest.onclick = async () => {
    const baseVal = ($('set-aiBaseUrl') && $('set-aiBaseUrl').value.trim()) || settings.aiBaseUrl || 'https://api.openai.com/v1';
    try {
      await ensureAiOriginPermission(baseVal);
    } catch (e) {
      showToast(String(e.message || e));
      return;
    }
    await saveSettings();
    showToast('正在测试连接…');
    try {
      const r = await chrome.runtime.sendMessage({ type: 'ai-test' });
      showToast((r && r.ok) ? 'API 授权与连接正常' : '测试失败：' + ((r && r.error) || '未知'));
    } catch (e) {
      showToast('测试失败：' + (e.message || e));
    }
  };
}

const aiClear = $('set-ai-clear-cache');
if (aiClear) aiClear.onclick = async () => { await LDAI.clearCache(); showToast('速读缓存已清除'); };

// ---------- 侧边栏免开帖 / 当前页 AI 速读卡 ----------
const aiBtn = $('ai-summary-btn');
const aiOut = $('ai-summary-result');
const aiDefaultParent = aiOut ? aiOut.parentElement : null;
const aiDefaultNext = aiOut ? aiOut.nextSibling : null;

let aiUi = null;
let aiJob = null;
let aiRaw = '';
let aiRunning = false;
let aiRenderTimer = null;
let aiTargetTopic = null; // { id, url, wrapEl } | null

function placeAiCardForContext(contextView) {
  if (!aiOut) return;
  const favHolder = $('fav-ai-holder');
  if (contextView === 'favs' && favHolder) {
    favHolder.appendChild(aiOut);
  } else if (aiDefaultParent) {
    aiDefaultParent.insertBefore(aiOut, aiDefaultNext);
  }
}

function renderAiCardBody() {
  if (!aiUi) return;
  aiUi.body.innerHTML = LDAI.renderMarkdown(aiRaw) || '<div class="ai-empty">正在生成…</div>';
}

function scheduleAiCardRender() {
  if (aiRenderTimer) return;
  aiRenderTimer = setTimeout(() => {
    aiRenderTimer = null;
    renderAiCardBody();
    if (aiUi) aiUi.body.scrollTop = aiUi.body.scrollHeight;
  }, 80);
}

function ensureAiCard() {
  if (!aiOut) return null;
  if (aiUi) return aiUi;
  aiOut.hidden = false;
  aiOut.innerHTML =
    '<div class="ai-card">' +
      '<div class="ai-head">' +
        '<div class="ai-heading"><span class="ai-badge">AI 速读</span><span class="ai-topic">当前帖子</span></div>' +
        '<div class="ai-acts">' +
          '<button type="button" class="ai-act ai-open" hidden>原帖</button>' +
          '<button type="button" class="ai-act ai-mark" hidden title="标为已读并从列表移除">已读</button>' +
          '<button type="button" class="ai-act ai-copy" disabled>复制</button>' +
          '<button type="button" class="ai-act ai-retry" disabled>重试</button>' +
          '<button type="button" class="ai-act ai-stop" hidden>停止</button>' +
          '<button type="button" class="ai-close" title="关闭">×</button>' +
        '</div>' +
      '</div>' +
      '<div class="ai-meta"></div>' +
      '<div class="ai-body"></div>' +
      '<div class="ai-stage"></div>' +
    '</div>';
  const q = s => aiOut.querySelector(s);
  aiUi = {
    topic: q('.ai-topic'),
    meta: q('.ai-meta'),
    body: q('.ai-body'),
    stage: q('.ai-stage'),
    open: q('.ai-open'),
    mark: q('.ai-mark'),
    copy: q('.ai-copy'),
    retry: q('.ai-retry'),
    stop: q('.ai-stop')
  };
  q('.ai-close').onclick = () => {
    if (aiJob) { aiJob.cancel(); aiJob = null; }
    aiRunning = false;
    aiOut.hidden = true;
  };
  aiUi.open.onclick = async () => {
    if (!aiTargetTopic || !aiTargetTopic.url) return;
    if (aiTargetTopic.id) await markRead(aiTargetTopic.id);
    chrome.tabs.create({ url: aiTargetTopic.url });
  };
  aiUi.mark.onclick = async () => {
    if (!aiTargetTopic || !aiTargetTopic.id) return;
    await markRead(aiTargetTopic.id);
    if (aiTargetTopic.wrapEl && settings.hideRead && !showRead) aiTargetTopic.wrapEl.remove();
    else if (loadedTopics.length) renderTopicList(loadedTopics);
    aiOut.hidden = true;
    showToast('已标为已读');
  };
  aiUi.copy.onclick = async () => {
    try {
      await navigator.clipboard.writeText(aiRaw);
      aiUi.copy.textContent = '已复制';
      setTimeout(() => { if (aiUi) aiUi.copy.textContent = '复制'; }, 1200);
    } catch (e) {}
  };
  aiUi.retry.onclick = () => {
    if (aiRunning) return;
    if (aiTargetTopic && aiTargetTopic.id) runAiForTopic(aiTargetTopic, aiTargetTopic.contextView || 'posts', true);
    else runAiCurrentTab(true);
  };
  aiUi.stop.onclick = () => { if (aiJob) { aiJob.cancel(); aiJob = null; } };
  return aiUi;
}

function aiFail(ui, msg) {
  aiRunning = false;
  aiJob = null;
  ui.stop.hidden = true;
  ui.retry.disabled = false;
  ui.stage.textContent = '';
  ui.body.innerHTML = '<div class="ai-err"></div>';
  ui.body.firstChild.textContent = msg;
}

async function streamPayloadToAiCard(ui, payload, force) {
  ui.topic.textContent = payload.title || '当前帖子';
  ui.topic.title = payload.title || '';
  ui.meta.textContent = payload.meta || '';

  const started = Date.now();
  const job = LDAI.summarize({
    text: payload.text,
    style: settings.aiStyle === 'deep' ? 'deep' : 'brief',
    title: payload.title,
    topicKey: 't' + payload.topicId + ':' + payload.posts,
    force: !!force,
    onStage: t => { if (t) ui.stage.textContent = t; },
    onDelta: (d, full) => { aiRaw = full; scheduleAiCardRender(); }
  });
  aiJob = job;
  try {
    const res = await job.promise;
    aiRaw = res.text || aiRaw;
    renderAiCardBody();
    ui.copy.disabled = false;
    const meta = res.meta || {};
    ui.meta.textContent = [
      payload.meta,
      res.cached ? '本地缓存' : (meta.model || settings.aiModel || ''),
      res.cached ? '' : ((Date.now() - started) / 1000).toFixed(1) + 's',
      aiRaw.length + ' 字'
    ].filter(Boolean).join(' · ');
  } catch (e) {
    const msg = String(e.message || e);
    if (msg === '已停止') { renderAiCardBody(); ui.meta.textContent = '已停止生成'; }
    else { ui.body.innerHTML = '<div class="ai-err"></div>'; ui.body.firstChild.textContent = '总结失败：' + msg; }
  } finally {
    aiRunning = false;
    aiJob = null;
    ui.stop.hidden = true;
    ui.retry.disabled = false;
    ui.stage.textContent = '';
  }
}

// 免开帖直接速读列表中的任意话题
async function runAiForTopic(topic, contextView, force) {
  if (aiJob) { aiJob.cancel(); aiJob = null; }
  placeAiCardForContext(contextView || 'posts');
  const ui = ensureAiCard();
  if (!ui) return;

  aiTargetTopic = { ...topic, contextView: contextView || 'posts' };
  aiOut.hidden = false;
  aiOut.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  aiRunning = true;
  aiRaw = '';
  ui.open.hidden = !topic.url;
  ui.mark.hidden = (contextView === 'favs');
  ui.copy.disabled = true;
  ui.retry.disabled = true;
  ui.stop.hidden = false;
  ui.topic.textContent = topic.title || '正在读取…';
  ui.meta.textContent = '';
  ui.stage.textContent = '正在免开帖拉取正文与高赞评论…';
  ui.body.innerHTML = '<div class="ai-skeleton"><i></i><i></i><i></i><i></i></div>';

  if (!settings.aiKey) {
    aiFail(ui, '还没配置 AI Key：点上方“设置 → AI 速读”填写 Key 后即可一键速读。');
    return;
  }

  try {
    const r = await chrome.runtime.sendMessage({ type: 'fetch-topic-detail', topicId: topic.id });
    if (!r || !r.ok) throw new Error((r && r.error) || '拉取帖子失败');
    await streamPayloadToAiCard(ui, r, !!force);
  } catch (e) {
    aiFail(ui, '读取帖子失败：' + String(e.message || e));
  }
}

async function findTopicTab() {
  const tabs = await chrome.tabs.query({ url: 'https://linux.do/*' });
  const isTopic = t => /^https:\/\/linux\.do\/t\/[^/]+\/\d+/.test(t.url || '');
  return tabs.find(t => t.active && isTopic(t)) || tabs.find(isTopic) || null;
}

async function runAiCurrentTab(force) {
  if (aiJob) { aiJob.cancel(); aiJob = null; }
  placeAiCardForContext('posts');
  const ui = ensureAiCard();
  if (!ui) return;

  aiTargetTopic = null;
  aiOut.hidden = false;
  aiRunning = true;
  aiRaw = '';
  ui.open.hidden = true;
  ui.mark.hidden = true;
  ui.copy.disabled = true;
  ui.retry.disabled = true;
  ui.stop.hidden = false;
  ui.topic.textContent = '当前帖子';
  ui.meta.textContent = '';
  ui.stage.textContent = '正在读取当前标签页帖子…';
  ui.body.innerHTML = '<div class="ai-skeleton"><i></i><i></i><i></i><i></i></div>';

  if (!settings.aiKey) {
    aiFail(ui, '还没配置 AI Key：在“设置 → AI 速读”里填一个 Key 即可使用。');
    return;
  }

  const tab = await findTopicTab();
  if (!tab) {
    aiFail(ui, '当前没有已打开的帖子标签页。提示：直接点下方列表每条右侧的 ✦ 即可免开帖速读！');
    return;
  }

  let payload = null;
  try {
    const r = await chrome.tabs.sendMessage(tab.id, { type: 'get-topic-content' });
    if (r && r.ok) payload = r;
  } catch (e) {}

  // 标签页未刷新时直接按 URL 中的话题 ID 走后台接口提取，不要求用户手动刷新页面
  if (!payload && tab.url) {
    const m = tab.url.match(/\/t\/[^/]+\/(\d+)/);
    if (m) {
      try {
        const bg = await chrome.runtime.sendMessage({ type: 'fetch-topic-detail', topicId: m[1] });
        if (bg && bg.ok) payload = bg;
      } catch (e) {}
    }
  }

  if (!payload) {
    aiFail(ui, '未能读取帖子内容，请刷新帖子页后重试。');
    return;
  }
  await streamPayloadToAiCard(ui, payload, !!force);
}

if (aiBtn) aiBtn.onclick = () => runAiCurrentTab(false);

// ---------- ReadBoost 自动读帖控制 ----------
async function triggerReadBoost(cmd, outEl) {
  const show = msg => {
    if (outEl) outEl.textContent = msg;
    showToast(msg);
  };
  if (!settings.readBoost) {
    show('ReadBoost 当前默认关闭，请先在“设置 → ReadBoost”中勾选启用并刷新论坛页。');
    return;
  }
  const tabs = await chrome.tabs.query({ url: 'https://linux.do/*' });
  if (!tabs.length) {
    show('请先打开一个 linux.do 帖子页。');
    return;
  }
  const isTopic = t => /^https:\/\/linux\.do\/t\/[^/]+\/\d+/.test(t.url || '');
  const target = tabs.find(t => t.active && isTopic(t))
    || tabs.find(t => isTopic(t))
    || tabs.find(t => t.active)
    || tabs[0];
  if (cmd === 'start' && !isTopic(target)) {
    show('当前没有打开帖子页（/t/...），请先点开一篇帖子再点开始执行。');
    return;
  }
  try {
    const res = await chrome.tabs.sendMessage(target.id, { type: 'readboost-cmd', cmd });
    if (res && res.ok) {
      const labels = { start: '已发送“开始执行”，可在帖子页顶栏查看进度。', stop: '已发送“停止执行”。', settings: '已在 linux.do 页面打开 ReadBoost 设置弹窗。' };
      show(labels[cmd] || '已执行。');
    } else {
      show('操作失败：' + ((res && res.error) || '请刷新帖子页后重试'));
    }
  } catch (e) {
    show('无法连接页面，请刷新 linux.do 帖子页后重试。');
  }
}

const rbStartBtn = $('rb-start'), rbStopBtn = $('rb-stop'), rbSetBtn = $('rb-settings');
if (rbStartBtn) rbStartBtn.onclick = () => triggerReadBoost('start', $('rb-status'));
if (rbStopBtn) rbStopBtn.onclick = () => triggerReadBoost('stop', $('rb-status'));
if (rbSetBtn) rbSetBtn.onclick = () => triggerReadBoost('settings', $('rb-status'));

// ---------- 导航与顶部切换 ----------
function showView(name) {
  const map = { posts: 'view-posts', level: 'view-level', favs: 'view-favs', settings: 'view-settings' };
  Object.entries(map).forEach(([k, id]) => { const el = $(id); if (el) el.hidden = (k !== name); });
  ['nav-posts', 'nav-level', 'nav-favs', 'nav-settings'].forEach((id, i) => {
    const el = $(id);
    if (el) el.classList.toggle('active', ['posts', 'level', 'favs', 'settings'][i] === name);
  });
  chrome.storage.local.set({ ld_last_view: name });
  if (name === 'favs') renderFavs();
  if (name === 'level') renderLevel();
  if (name === 'settings') renderWatchBar();
}

function bindNav() {
  const p = $('nav-posts'), l = $('nav-level'), f = $('nav-favs'), s = $('nav-settings');
  if (p) p.onclick = () => showView('posts');
  if (l) l.onclick = () => showView('level');
  const lr = $('level-refresh'); if (lr) lr.onclick = renderLevel;
  if (f) f.onclick = () => showView('favs');
  if (s) s.onclick = () => showView('settings');
}

function switchFeedKind(nextKind) {
  kind = nextKind;
  ['top', 'new', 'unread'].forEach(k => {
    const btn = $('tab-' + k);
    if (btn) btn.classList.toggle('active', k === nextKind);
  });
  load(false);
}

if ($('tab-top')) $('tab-top').onclick = () => switchFeedKind('top');
if ($('tab-new')) $('tab-new').onclick = () => switchFeedKind('new');
if ($('tab-unread')) $('tab-unread').onclick = () => switchFeedKind('unread');
if ($('refresh')) $('refresh').onclick = () => load(false);
if ($('load-more-btn')) $('load-more-btn').onclick = () => load(true);
if ($('open-site')) $('open-site').onclick = () => chrome.tabs.create({ url: 'https://linux.do/' });

const bossExitBtn = $('boss-side-exit');
if (bossExitBtn) bossExitBtn.onclick = () => chrome.storage.local.set({ ld_boss_active: false });

document.addEventListener('keydown', e => {
  if (settings.bossKey !== false && e.altKey && (e.key === 'm' || e.key === 'M' || e.key === 'ß')) {
    e.preventDefault();
    toggleBossState();
  }
});

chrome.storage.onChanged.addListener((ch, area) => {
  if (area === 'local' && ch.ld_boss_active) {
    applyBossMask(!!ch.ld_boss_active.newValue);
  }
  if (area === 'local' && ch.ld_watch_state) {
    renderWatchBar();
  }
});

const sideBtn = $('open-sidepanel');
if (sideBtn) {
  sideBtn.onclick = async () => {
    try {
      const win = await chrome.windows.getCurrent();
      await chrome.sidePanel.open({ windowId: win.id });
      window.close();
    } catch (e) {
      showStatus('打不开侧边栏：' + (e.message || e) + '，请确认 Chrome 版本 ≥ 114', true);
    }
  };
}

(async () => {
  bindVisualEditors();
  await loadSettings();
  bindSettings();
  bindNav();
  const r = await chrome.storage.local.get('ld_last_view');
  if (r.ld_last_view && $('view-' + r.ld_last_view)) showView(r.ld_last_view);
  await Promise.all([renderFavs(), renderWatchBar(), initCategories()]);
  load(false);
})();
