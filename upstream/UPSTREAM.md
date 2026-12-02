# 上游原版引用说明

本扩展的钉钉 / 飞书 / 企业微信 IM 外观，**不是我们自己写的简化版**，是原样捆绑的上游开源代码。

- 项目：czm15053/linuxdo-idea-ui
- 文件：`linuxdo-im.user.js`（IM 三合一：钉钉 / 飞书 / 企业微信）
- 版本：**1.3.7**
- 上游提交：507549bcc61ad91dac9b7ec177b6e423e8a37433（2026-11-19）
- 来源：https://github.com/czm15053/linuxdo-idea-ui/raw/main/linuxdo-im.user.js
- 协议：MIT，见本目录 `LICENSE`，版权 (c) 2026 czm15053
- SHA-256：`3f4c983280f1c8d07cba4489842f87acf9eb23e6472275b0d973c43a53e51577`
- 体积：877 KB，19,500 行（构建后的单文件）

## 为什么能原样嵌

上游全文件只用到了一个油猴 API：`GM_xmlhttpRequest`，只在拉
`https://connect.linux.do/` 信任级别卡片时用一次。
其余全部是 `localStorage` + DOM + fetch，和普通网页脚本一样。
所以扩展里用 `upstream/gm-im-shim.js` 给它补一个支持跨域桥接的
`GM_xmlhttpRequest` 就能跑，不用改上游代码一行：同源请求直接走页面 `fetch`，
跨域读取 `connect.linux.do` / `credit.linux.do` 时通过 `content.js` 转发到扩展后台执行，
完整保留信任级别卡片能力。

旧的独立版 `linuxdo-dingtalk.user.js`（0.5.0）和
`linuxdo-feishu.user.js`（0.3.0）上游已停止更新，README 明确说
改用 IM 三合一，所以这里没捆绑旧版，只捆了三合一。

## 版本更新

因 `linux.do` 的 CSP 策略禁止内联脚本注入，扩展始终通过外链方式加载随包捆绑的 `upstream/linuxdo-im.user.js`。当上游发布新版时，随扩展新 Release 一并更新打包即可。

---

## LINUXDO ReadBoost（自动读帖脚本）

本扩展同时原样捆绑了自动读帖油猴脚本，未修改其核心逻辑：

- 项目：LINUXDO ReadBoost（作者：Do）
- 文件：`upstream/linuxdo-readboost.user.js`
- 版本：**2.2**
- Greasy Fork 来源：https://greasyfork.org/zh-CN/scripts/519843-linuxdo-readboost
- GitHub 仓库：https://github.com/dosomethingspace/LINUXDO_ReadBoost
- 兼容层：`upstream/gm-readboost-shim.js`（在页面主世界提供 `GM_getValue`、`GM_setValue`、`GM_registerMenuCommand`，把配置存到 `localStorage` 的 `ld_readboost_*` 键，并在页面顶栏与扩展侧边栏提供“开始执行 / 停止执行 / 设置”入口）
