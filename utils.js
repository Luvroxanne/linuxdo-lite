// utils.js — 跨端共享纯函数：精确用户匹配、正则/关键词编译、AI 话题高赞提取与权限源解析
(function (root) {
  'use strict';

  const WATER_TOKEN = '(?:前排(?:围观)?|插眼|帮顶|顶一下|支持(?:一下|佬|大佬|楼主)?|(?:感谢|谢谢|多谢)(?:佬|大佬|楼主)?(?:的)?(?:分享|开源|喂饭)?|mark|mk|bd|cy|666+|\\+1|👍+|收藏了?|已收藏|学习了?|好帖|牛逼|nb|沙发|板凳|火钳刘明|先码后看)';
  const WATER_REPLY_RE = new RegExp('^' + WATER_TOKEN + '(?:[，,、!！.~～。\\s]*' + WATER_TOKEN + ')*[!！.~～。\\s]*$', 'i');

  function normalizeUsername(raw) {
    return String(raw || '').trim().replace(/^@+/, '').toLowerCase();
  }

  // 解析单条关键词规则：支持 /pattern/flags 正则，语法错误时返回 error 供 UI 显式提示
  function parseKeywordRule(raw) {
    const line = String(raw || '').trim();
    if (!line) return null;
    if (line.length >= 2 && line.charAt(0) === '/') {
      const lastSlash = line.lastIndexOf('/');
      if (lastSlash > 0) {
        const body = line.slice(1, lastSlash);
        const flagsRaw = line.slice(lastSlash + 1);
        if (/^[gimsuy]*$/.test(flagsRaw)) {
          try {
            const cleanFlags = flagsRaw.replace(/[gy]/g, '');
            const finalFlags = cleanFlags.includes('i') ? cleanFlags : cleanFlags + 'i';
            return { raw: line, kind: 'regex', regex: new RegExp(body, finalFlags) };
          } catch (e) {
            return { raw: line, kind: 'invalid', error: '正则表达式无效：' + e.message };
          }
        }
      }
    }
    return { raw: line, kind: 'plain', needle: line.toLowerCase() };
  }

  function compileUserRules(rawText) {
    const set = new Set();
    String(rawText || '').split('\n').forEach(function (line) {
      const u = normalizeUsername(line);
      if (u) set.add(u);
    });
    return set;
  }

  function compileKeywordRules(rawText) {
    const rules = [];
    String(rawText || '').split('\n').forEach(function (line) {
      const parsed = parseKeywordRule(line);
      if (parsed && parsed.kind !== 'invalid') rules.push(parsed);
    });
    return rules;
  }

  // 严格按完整用户名/显示名精确匹配，彻底避免短名字子串误杀
  function matchUser(candidateNames, userSet) {
    if (!userSet || !userSet.size || !candidateNames) return false;
    const list = Array.isArray(candidateNames) ? candidateNames : Array.from(candidateNames);
    for (let i = 0; i < list.length; i++) {
      const u = normalizeUsername(list[i]);
      if (u && userSet.has(u)) return true;
    }
    return false;
  }

  function matchKeyword(text, compiledRules) {
    if (!compiledRules || !compiledRules.length || !text) return false;
    const str = String(text);
    const lower = str.toLowerCase();
    for (let i = 0; i < compiledRules.length; i++) {
      const r = compiledRules[i];
      if (r.kind === 'regex') {
        if (r.regex.test(str)) return true;
      } else if (r.needle && lower.indexOf(r.needle) >= 0) {
        return true;
      }
    }
    return false;
  }

  function stripHtmlToPlain(html) {
    const src = String(html || '');
    if (!src) return '';
    if (typeof DOMParser !== 'undefined') {
      try {
        const doc = new DOMParser().parseFromString('<div id="ld-plain-root">' + src + '</div>', 'text/html');
        const container = doc.getElementById('ld-plain-root');
        container.querySelectorAll('aside.quote, .quote, script, style, svg, .post-menu-area, .actions, .meta').forEach(function (el) { el.remove(); });
        container.querySelectorAll('img').forEach(function (img) {
          const alt = (img.getAttribute('alt') || '').trim();
          if (alt && !/^:[\w+-]+:$/.test(alt)) img.replaceWith(doc.createTextNode('[图:' + alt + ']'));
          else img.remove();
        });
        container.querySelectorAll('br').forEach(function (br) { br.replaceWith(doc.createTextNode('\n')); });
        container.querySelectorAll('p, li, h1, h2, h3, h4, h5, pre, blockquote, div, tr').forEach(function (el) {
          el.append(doc.createTextNode('\n'));
        });
        return (container.textContent || '')
          .replace(/[ \t]+\n/g, '\n')
          .replace(/\n{3,}/g, '\n\n')
          .trim();
      } catch (e) {}
    }
    return src
      .replace(/<aside[\s\S]*?<\/aside>/gi, '')
      .replace(/<(script|style|svg)[\s\S]*?<\/\1>/gi, '')
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<\/(p|li|h[1-6]|pre|blockquote|div|tr)>/gi, '\n')
      .replace(/<img[^>]*alt="([^"]*)"[^>]*>/gi, function (_, alt) { return alt ? '[图:' + alt + ']' : ''; })
      .replace(/<[^>]+>/g, '')
      .replace(/&nbsp;/g, ' ')
      .replace(/&amp;/g, '&')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"')
      .replace(/&#39;/g, "'")
      .replace(/[ \t]+\n/g, '\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  }

  function isWaterReply(plainText, floor, likeCount) {
    if (floor === 1 || (likeCount || 0) >= 2) return false;
    const trimmed = String(plainText || '').trim();
    if (!trimmed) return true;
    if (trimmed.length <= 16 && WATER_REPLY_RE.test(trimmed)) return true;
    return false;
  }

  // 合并首屏 JSON 与高赞 Summary JSON，去重、按楼层排序并过滤纯水楼回复
  function buildTopicPayloadFromJson(baseJson, summaryJson) {
    if (!baseJson || typeof baseJson !== 'object') return null;
    const basePosts = (baseJson.post_stream && Array.isArray(baseJson.post_stream.posts)) ? baseJson.post_stream.posts : [];
    const sumPosts = (summaryJson && summaryJson.post_stream && Array.isArray(summaryJson.post_stream.posts)) ? summaryJson.post_stream.posts : [];
    const byNumber = new Map();
    basePosts.concat(sumPosts).forEach(function (p) {
      if (!p || p.post_number == null) return;
      const existing = byNumber.get(p.post_number);
      if (!existing || (p.cooked && !existing.cooked)) byNumber.set(p.post_number, p);
    });

    const sorted = Array.from(byNumber.values()).sort(function (a, b) {
      return (a.post_number || 0) - (b.post_number || 0);
    });
    const totalPosts = baseJson.posts_count || sorted.length;
    const filterWater = totalPosts > 12;
    const formatted = [];
    let skippedWater = 0;

    for (let i = 0; i < sorted.length; i++) {
      const p = sorted[i];
      const floor = p.post_number || (i + 1);
      const plain = stripHtmlToPlain(p.cooked || '');
      if (!plain) continue;
      if (filterWater && isWaterReply(plain, floor, p.like_count)) {
        skippedWater++;
        continue;
      }
      const likeTag = p.like_count ? ' · 赞' + p.like_count : '';
      const roleTag = floor === 1 ? ' · 楼主' : '';
      formatted.push('【' + floor + '楼' + roleTag + '】' + (p.username || '匿名') + likeTag + '\n' + plain);
    }

    const text = formatted.join('\n\n---\n\n');
    if (!text.trim()) return null;

    const tags = Array.isArray(baseJson.tags) && baseJson.tags.length ? ' · #' + baseJson.tags.slice(0, 3).join(' #') : '';
    const modeNote = sumPosts.length ? ' · 含高赞精选' : (skippedWater > 0 ? ' · 已滤 ' + skippedWater + ' 条水评' : '');
    const meta = '回复 ' + totalPosts +
      ' · 浏览 ' + (baseJson.views || 0) +
      ' · 参与 ' + (baseJson.participant_count || 0) + ' 人' +
      (baseJson.created_at ? ' · ' + String(baseJson.created_at).slice(0, 10) : '') +
      tags + modeNote;

    return {
      topicId: String(baseJson.id || ''),
      title: baseJson.title || '',
      meta: meta,
      text: text,
      posts: totalPosts,
      chars: text.length,
      usedSummary: sumPosts.length > 0
    };
  }

  // 从用户填写的 API Base URL 提取 Chrome 权限匹配模式（如 https://api.example.com/*）
  function toOriginPattern(rawUrl) {
    const trimmed = String(rawUrl || '').trim();
    if (!trimmed) return null;
    try {
      const u = new URL(trimmed);
      if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
      return u.protocol + '//' + u.host + '/*';
    } catch (e) {
      return null;
    }
  }

  function formatCurrentYearMonth(now) {
    const d = now instanceof Date ? now : new Date();
    return d.getFullYear() + '年' + (d.getMonth() + 1) + '月';
  }

  const api = {
    normalizeUsername: normalizeUsername,
    parseKeywordRule: parseKeywordRule,
    compileUserRules: compileUserRules,
    compileKeywordRules: compileKeywordRules,
    matchUser: matchUser,
    matchKeyword: matchKeyword,
    stripHtmlToPlain: stripHtmlToPlain,
    isWaterReply: isWaterReply,
    buildTopicPayloadFromJson: buildTopicPayloadFromJson,
    toOriginPattern: toOriginPattern,
    formatCurrentYearMonth: formatCurrentYearMonth
  };

  root.LDUtils = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
