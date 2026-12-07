# LinuxDo 看帖 Lite

[![Download Latest Release](https://img.shields.io/badge/下载最新版-linuxdo--lite.zip-0ea5e9?style=for-the-badge&logo=googlechrome&logoColor=white)](https://github.com/Luvroxanne/linuxdo-lite/releases/latest/download/linuxdo-lite.zip)
[![Releases](https://img.shields.io/github/v/release/Luvroxanne/linuxdo-lite?style=for-the-badge&label=版本)](https://github.com/Luvroxanne/linuxdo-lite/releases/latest)
[![License: MIT](https://img.shields.io/badge/License-MIT-10b981?style=for-the-badge)](LICENSE)

专为 **[LINUX DO](https://linux.do)** 打造的轻量、低内存 Chrome / Edge 浏览器扩展：原生侧边栏刷帖、板块快筛、**免开帖 AI 速读（自动提炼高赞评论并过滤前排水楼）**、福利/关键词蹲帖提醒、Lv3 近 100 天精确进度与 LDC 积分看板，以及钉钉/飞书/企微全链路摸鱼伪装。

当前版本：**v1.10.0**

---

## 为什么选择 LinuxDo Lite？

| 痛点场景 | LinuxDo 看帖 Lite 的做法 |
| :--- | :--- |
| **浏览器常驻扩展卡顿、占内存** | **零构建纯原生 MV3**：后台按需唤醒（0 常驻内存），隐藏标签页自动挂起 DOM 观察，精简列表缓存体积 ~85%。 |
| **标题党/几百楼长帖不想挨个点开** | **侧边栏免开帖 AI 速读**：每条帖子旁点 `✦` 直接拉正文与 Discourse 高赞精选（自动过滤“前排/插眼/感谢分享”水楼），看完 5 秒总结不感兴趣一键标已读划走。 |
| **公益站 / 自建 NewAPI 跨域连不上** | **全兼容动态域名授权**：内置 DeepSeek、硅基流动、OpenRouter、OpenAI 预设，任意第三方中转 / NewAPI 公益站一键授权直连。 |
| **总是错过抽奖、邀请码、限时福利** | **低功耗后台蹲帖监控**：支持关键词与 `/正则/` 监控，每 5 分钟静默扫描最新帖，命中即亮图标红点角标与桌面通知。 |
| **查 Lv3 考核和 LDC 余额要开三个站** | **免开网页自动同步**：只开侧边栏也能后台静默过 Cloudflare，一屏聚合 `linux.do`、`connect.linux.do` 近 100 天差额进度条与 `credit.linux.do` 可用余额。 |
| **按老板键切走了网页，右侧边栏还露馅** | **全链路摸鱼联动**：支持飞书/钉钉/企微 IM 外观（已打通跨域等级卡片）；按 `Alt+M` 同时把网页伪装成当月 Excel（含标签页标题与图标）并把侧边栏切换为待办备忘录。 |

---

## 下载与安装（30 秒）

> 暂未上架 Chrome 应用商店，下载解压后开启“开发者模式”加载即可，全程无需命令行。

### 1. 下载最新版

👉 **[点击下载最新版 `linuxdo-lite.zip`](https://github.com/Luvroxanne/linuxdo-lite/releases/latest/download/linuxdo-lite.zip)**

备用下载（尚未发布对应 Release 时使用）：[下载 main 分支源码 zip](https://github.com/Luvroxanne/linuxdo-lite/archive/refs/heads/main.zip)（解压后选择内层文件夹）。

### 2. 加载到 Chrome / Edge

1. 将 `linuxdo-lite.zip` 解压到一个**固定文件夹**（例如 `D:\linuxdo-lite`，后续不要移动或删除）。
2. 打开 `chrome://extensions/`（Edge 打开 `edge://extensions/`），开启右上角 **开发者模式**。
3. 点击 **加载已解压的扩展程序**，选择刚才解压的文件夹即可。

### 3. 无缝更新（保留全部配置）

1. 打开侧边栏 → **设置 → 版本更新与配置备份 → 检查更新**。
2. 发现新版后点击 **下载 vX.Y.Z**（扩展会自动先导出一份 `linuxdo-lite-backup.json` 备份，含 AI Key、蹲帖与屏蔽规则、收藏和已读记录）。
3. 将新压缩包**解压覆盖原扩展目录**，回到扩展管理页点击刷新（↻），扩展 ID 不变，全部配置原样保留；若换了新目录，点击 **导入配置备份** 即可一键恢复。

**命令行一键覆盖更新（已安装用户可选）：**

Windows (PowerShell)：
```powershell
$dir="$env:USERPROFILE\linuxdo-lite"; New-Item -ItemType Directory -Force $dir | Out-Null; Invoke-WebRequest "https://github.com/Luvroxanne/linuxdo-lite/releases/latest/download/linuxdo-lite.zip" -OutFile "$dir\pkg.zip"; Expand-Archive -Force "$dir\pkg.zip" $dir; Remove-Item "$dir\pkg.zip"; Write-Host "已更新到 $dir，请在 chrome://extensions/ 点击刷新按钮"
```

macOS / Linux：
```bash
mkdir -p ~/linuxdo-lite && curl -fsSL "https://github.com/Luvroxanne/linuxdo-lite/releases/latest/download/linuxdo-lite.zip" -o /tmp/linuxdo-lite.zip && unzip -oq /tmp/linuxdo-lite.zip -d ~/linuxdo-lite && rm -f /tmp/linuxdo-lite.zip && echo "已更新到 ~/linuxdo-lite，请在 chrome://extensions/ 点击刷新按钮"
```

---

## 核心功能一览

- **侧边栏刷帖 · 板块快筛 · 无限翻页**：支持 `最热 / 最新 / 未读` 切换，自动同步 L 站板块胶囊快筛（福利羊毛、开发调优、资源荟萃、前沿快讯、搞七捻三等），支持加载下一页、收藏夹与已读自动隐藏。
- **免开帖 & 页内双入口 AI 速读**：
  - 侧边栏列表每条右侧点 `✦` 免开帖直接生成速读卡，支持一键打开原帖或直接标已读移除；帖子页内点右下角 `✦ AI 速读`（或按 `Alt+S`）弹出沉浸式速读面板。
  - 针对超过 35 楼的热帖自动拉取 `?filter=summary` 高赞精选回复并剔除纯水评，长帖 Map-Reduce 并发分段汇总 + 流式 Markdown 渲染 + 本地 7 天缓存秒开。
- **福利 / 关键词蹲帖提醒**：支持普通词（如 `抽奖`、`公益`、`邀请码`）与正则表达式（如 `/送码|福利/`），自动联动黑名单排除干扰，命中时显示图标角标与系统通知，点击通知直达原帖。
- **Lv3 近 100 天考核 & LDC 积分看板**：直观展示距离升级或保级还差哪几项指标、今日已读帖数、LDC 可用余额与今日实时未结转增量，支持自定义快捷外链。
- **精准屏蔽与快捷交互**：
  - **精确用户屏蔽**：按完整用户名精确匹配，彻底杜绝短名字子串误伤正常佬友；关键词支持 `/正则/` 并在添加时实时校验语法。
  - **论坛页增强**：真实虚拟列表楼层号、只看楼主、`Ctrl+K` 快速搜帖、发帖框与右下角浮动快捷回复、隐私模式（头像变文字圆点、标题伪装为工作文档）。
- **可选实验项 ReadBoost**：默认**关闭且不注入**，仅在用户确认社区规则风险并手动开启后加载。

---

## 界面预览

### 侧边栏看帖
![侧边栏看帖](docs/screenshots/sidebar.png)

### 等级 / LDC 看板
![等级与 LDC](docs/screenshots/level.png)

### 设置页
![设置页](docs/screenshots/settings.png)

---

## 本地校验与发版

```bash
# 运行全部自动化测试（版本更新检测、AI 速读安全与分段、自动过 CF、L 站特色增强与白名单安全）
node tests/update-check.test.js
node tests/ai-summary.test.js
node tests/auto-fetch.test.js
node tests/lstation-features.test.js

# 推送标签自动校验 manifest 版本并打包发布 GitHub Release
git tag v1.10.0 && git push origin v1.10.0
```

---

## 🙏 致谢与开源协议

本项目基于 [MIT License](LICENSE) 开源。感谢 [LINUX DO](https://linux.do/) 社区及以下开源项目：

- [linuxdo-idea-ui](https://github.com/czm15053/linuxdo-idea-ui) — 飞书 / 钉钉 / 企微 IM 外观（MIT，集成 v1.3.7 并通过扩展后台打通跨域等级卡片）。
- [linuxdo-scripts](https://github.com/anghunk/linuxdo-scripts) — 部分看帖交互思路参考（Apache-2.0）。
- [LINUXDO ReadBoost](https://greasyfork.org/zh-CN/scripts/519843-linuxdo-readboost) — 可选读帖辅助模块（v2.2，默认关闭）。
- [Discourse](https://www.discourse.org/) — 论坛底层系统与开放 JSON 接口。
