// 自动化测试：验证 L 站核心增强（精确用户屏蔽、正则规则校验、高赞聚合与水评过滤、板块分页 URL、蹲帖监控、跨域安全白名单及打包完整性）
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = path.resolve(__dirname, '..');
const LDUtils = require(path.join(root, 'utils.js'));
const bgCode = fs.readFileSync(path.join(root, 'background.js'), 'utf8');
const utilsCode = fs.readFileSync(path.join(root, 'utils.js'), 'utf8');

function createFullBgSandbox(mockFetch, initialStorage) {
  let msgHandler = null;
  const store = { ...(initialStorage || {}) };
  let badgeText = '';
  const notifications = [];

  const sandbox = {
    console,
    URL,
    Date,
    setTimeout,
    clearTimeout,
    TextDecoder,
    AbortController,
    fetch: mockFetch,
    importScripts: file => {
      if (file === 'utils.js') vm.runInContext(utilsCode, sandbox);
    },
    chrome: {
      runtime: {
        getManifest: () => ({ version: '1.9.0' }),
        onInstalled: { addListener: () => {} },
        onStartup: { addListener: () => {} },
        onConnect: { addListener: () => {} },
        onMessage: { addListener: fn => { msgHandler = fn; } }
      },
      storage: {
        local: {
          get: async keys => {
            if (typeof keys === 'string') return { [keys]: store[keys] };
            if (Array.isArray(keys)) {
              const out = {};
              keys.forEach(k => { out[k] = store[k]; });
              return out;
            }
            return { ...store };
          },
          set: async obj => { Object.assign(store, obj); }
        },
        sync: { get: async () => ({}), set: async () => {} },
        onChanged: { addListener: () => {} }
      },
      alarms: {
        create: async () => {},
        clear: async () => {},
        onAlarm: { addListener: () => {} }
      },
      notifications: {
        create: (id, opts) => { notifications.push({ id, ...opts }); },
        clear: () => {},
        onClicked: { addListener: () => {} }
      },
      action: {
        setBadgeText: async ({ text }) => { badgeText = text; },
        setBadgeBackgroundColor: async () => {}
      },
      permissions: {
        contains: async () => true
      },
      sidePanel: { setPanelBehavior: async () => {} },
      tabs: { query: async () => [], create: async () => ({ id: 1, status: 'complete' }), get: async () => ({ id: 1, status: 'complete' }), remove: async () => {}, sendMessage: async () => ({ ok: false }) }
    }
  };
  vm.createContext(sandbox);
  vm.runInContext(bgCode, sandbox);
  return {
    sandbox,
    store,
    getBadge: () => badgeText,
    notifications,
    sendMessage: msg => new Promise(resolve => msgHandler(msg, {}, resolve))
  };
}

async function runTests() {
  // 1. 精确用户名匹配：不误伤包含相同子串的其他用户
  const userSet = LDUtils.compileUserRules('@lee\nSpamBot');
  assert.strictEqual(LDUtils.matchUser(['lee'], userSet), true, '应精确匹配目标用户');
  assert.strictEqual(LDUtils.matchUser(['@LEE'], userSet), true, '应忽略大小写和前缀 @');
  assert.strictEqual(LDUtils.matchUser(['leehom', 'alice_lee', 'sleepy'], userSet), false, '绝不能误伤包含子串的正常用户');
  console.log('[PASS] 1. 屏蔽用户精确匹配无子串误杀');

  // 2. 关键词与正则表达式解析校验
  const validRegex = LDUtils.parseKeywordRule('/抽奖|送码/');
  assert.strictEqual(validRegex.kind, 'regex');
  const invalidRegex = LDUtils.parseKeywordRule('/[unclosed/');
  assert.strictEqual(invalidRegex.kind, 'invalid');
  assert.ok(invalidRegex.error.includes('正则表达式无效'), '非法正则应显式返回错误原因');

  const kwRules = LDUtils.compileKeywordRules('aff\n/拼车|合租/');
  assert.strictEqual(LDUtils.matchKeyword('发个 AFF 链接', kwRules), true);
  assert.strictEqual(LDUtils.matchKeyword('ChatGPT Team 拼车发车', kwRules), true);
  assert.strictEqual(LDUtils.matchKeyword('开源项目技术分享', kwRules), false);
  console.log('[PASS] 2. 普通关键词与正则规则编译及语法校验');

  // 3. 高赞回复聚合 + 纯水楼过滤
  const baseJson = {
    id: 888,
    title: '自建 NewAPI 踩坑指南',
    posts_count: 65,
    views: 1200,
    participant_count: 30,
    created_at: '2026-12-01T10:00:00Z',
    tags: ['开发调优'],
    post_stream: {
      posts: [
        { post_number: 1, username: 'op_author', like_count: 42, cooked: '<p>这是楼主总结的核心配置步骤与反代参数。</p>' },
        { post_number: 2, username: 'water1', like_count: 0, cooked: '<p>前排支持！</p>' },
        { post_number: 3, username: 'water2', like_count: 0, cooked: '<p>感谢佬分享</p>' },
        { post_number: 4, username: 'water3', like_count: 0, cooked: '<p>插眼</p>' }
      ]
    }
  };
  const summaryJson = {
    post_stream: {
      posts: [
        { post_number: 1, username: 'op_author', like_count: 42, cooked: '<p>这是楼主总结的核心配置步骤与反代参数。</p>' },
        { post_number: 28, username: 'expert_user', like_count: 19, cooked: '<p>补充一个坑：Nginx 需要关掉 proxy_buffering 否则流式输出会卡顿。</p>' }
      ]
    }
  };
  const payload = LDUtils.buildTopicPayloadFromJson(baseJson, summaryJson);
  assert.ok(payload, '应成功生成话题摘要输入');
  assert.strictEqual(payload.usedSummary, true);
  assert.ok(payload.text.includes('op_author'), '应保留楼主正文');
  assert.ok(payload.text.includes('proxy_buffering'), '应合入 28 楼高赞补充');
  assert.ok(!payload.text.includes('前排支持'), '应过滤无赞前排水评');
  assert.ok(!payload.text.includes('插眼'), '应过滤插眼水评');
  console.log('[PASS] 3. 高赞 Summary 聚合与前排水评过滤');

  // 4. 板块筛选与分页 URL 构建 + 免开帖话题详情拉取
  const env = createFullBgSandbox(async url => {
    if (url.includes('/t/888.json?filter=summary')) {
      return { ok: true, status: 200, text: async () => JSON.stringify(summaryJson) };
    }
    if (url.includes('/t/888.json')) {
      return { ok: true, status: 200, text: async () => JSON.stringify({ ...baseJson, has_summary: true }) };
    }
    if (url.includes('/latest.json')) {
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({
          users: [{ id: 10, username: 'kind_author' }, { id: 11, username: 'blocked_guy' }],
          topic_list: {
            topics: [
              { id: 501, slug: 'welfare-1', title: '周末抽奖送 10 个 Claude 兑换码', posts_count: 5, posters: [{ user_id: 10 }] },
              { id: 502, slug: 'spam-1', title: '抽奖但来自被屏蔽用户', posts_count: 2, posters: [{ user_id: 11 }] },
              { id: 503, slug: 'normal-1', title: 'Linux 内核编译记录', posts_count: 3, posters: [{ user_id: 10 }] }
            ]
          }
        })
      };
    }
    if (url === 'https://connect.linux.do/') {
      return { ok: true, status: 200, text: async () => '<html><body>' + 'x'.repeat(1100) + '信任级别 3 的要求</body></html>' };
    }
    throw new Error('Unexpected fetch: ' + url);
  }, {
    ld_settings: {
      watchEnabled: true,
      watchNotify: true,
      watchKeywords: '抽奖\n公益',
      blockUsers: 'blocked_guy',
      blockKeywords: '拼车'
    }
  });

  assert.strictEqual(
    env.sandbox.buildTopicsUrl({ kind: 'new', categoryId: 36, categorySlug: 'welfare', page: 2 }),
    'https://linux.do/c/welfare/36/l/latest.json?page=2'
  );
  const detail = await env.sendMessage({ type: 'fetch-topic-detail', topicId: 888 });
  assert.strictEqual(detail.ok, true);
  assert.ok(detail.text.includes('proxy_buffering'), '后台免开帖提取应自动合并高赞楼层');
  console.log('[PASS] 4. 板块分页 URL 构建与后台免开帖高赞提取');

  // 5. 蹲帖监控命中、屏蔽联动与角标通知
  const watchRes = await env.sendMessage({ type: 'run-watch-now' });
  assert.strictEqual(watchRes.ok, true);
  assert.strictEqual(watchRes.matched, 1, '应命中福利帖且自动排除被屏蔽用户的帖子');
  assert.strictEqual(env.getBadge(), '1', '扩展图标应更新未读命中数角标');
  assert.strictEqual(env.notifications.length, 1, '手动/增量命中应发送通知');
  console.log('[PASS] 5. 新帖关键词蹲守监控与黑名单联动过滤');

  // 6. GM 跨域桥接安全白名单校验
  const allowedGm = await env.sendMessage({ type: 'gm-xhr', url: 'https://connect.linux.do/', method: 'GET' });
  assert.strictEqual(allowedGm.ok, true);
  assert.ok(allowedGm.responseText.includes('信任级别'));

  const blockedGm = await env.sendMessage({ type: 'gm-xhr', url: 'https://evil.example.com/steal', method: 'GET' });
  assert.strictEqual(blockedGm.ok, false);
  assert.strictEqual(blockedGm.status, 403, '非白名单域名必须被拒绝，防止开放代理风险');
  console.log('[PASS] 6. 上游 GM 跨域桥接白名单安全校验');

  // 7. 自定义接口域名模式转换与发版打包清单校验
  assert.strictEqual(LDUtils.toOriginPattern('https://api.siliconflow.cn/v1'), 'https://api.siliconflow.cn/*');
  assert.strictEqual(LDUtils.toOriginPattern('http://127.0.0.1:11434/v1/'), 'http://127.0.0.1:11434/*');
  assert.strictEqual(LDUtils.toOriginPattern('not-a-url'), null);

  const workflow = fs.readFileSync(path.join(root, '.github/workflows/release.yml'), 'utf8');
  assert.ok(workflow.includes('utils.js'), 'release.yml 必须打包 utils.js');
  assert.ok(workflow.includes('LICENSE'), 'release.yml 必须打包 LICENSE');
  assert.ok(fs.existsSync(path.join(root, 'LICENSE')), '根目录必须包含 LICENSE');
  console.log('[PASS] 7. 动态域名解析与发版资源清单校验');

  console.log('\nALL 7 L-STATION FEATURE TESTS PASSED');
}

runTests().catch(err => {
  console.error('TEST FAILED:', err);
  process.exit(1);
});
