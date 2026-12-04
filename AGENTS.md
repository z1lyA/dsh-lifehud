# AGENTS.md — dsh-lifehud 协作手册

> 给接手的 AI：读这一份就能继续开发。**只写长期稳定的事实**，版本细节写 `spike/RESULT.md`。
> 最后更新：2026-12-03 ｜ 插件版本：1.2.0

---

## 0. 三十秒上手

| 我要… | 怎么做 |
|---|---|
| 改 Host（`plugin/index.js`） | 改完 **`plugin_manager` remove_bundle → install_bundle**（不重载等于没改），再 `curl` 一下路由验证 |
| 改 Client（`plugin/client.js`） | 改完 `node --check plugin/client.js`，然后**刷新页面**（Ctrl+R），不用重装 |
| 改采集器（`plugin/collector.ps1`） | 它是 Host spawn 的长驻 PowerShell 子进程；改完同样 remove → install（Host 会重启它），再 `node spike/probe-capture.mjs` |
| 验证 Host 逻辑（不碰浏览器） | `node spike/probe-hud.mjs`（聚合卡，确定性 61 项）／`node spike/probe-hud.mjs --real`（真实采集库）／`node spike/probe-capture.mjs`（采集器 50 项）／`node spike/probe-countdown.mjs`（倒计时状态机 31 项）／`node spike/probe-weight.mjs [http://127.0.0.1:<DSH 端口>]`（体重链路 53 项）／`node spike/probe-inbox.mjs [http://127.0.0.1:<DSH 端口>]`（收件箱写入 38 项）／`node spike/probe-books.mjs`（记账卡，22 项，只在 tmp 建 fixture 库）／`node spike/probe-update.mjs [http://127.0.0.1:<DSH 端口>] [--live]`（检查更新，离线可跑） |
| 验证 **Client** 逻辑（不打开浏览器） | `node spike/probe-client.mjs`（15 项：用迷你 React 真渲染卡片墙 / 三个详情层 / 设置弹窗，抓「引用不到 / 字段读错 / 组件崩」；`node --check` 抓不到这些） |
| 小米云会话过期了 | 开始菜单「小米体重登录」→ `notes/tools/mi-login.cmd` → `notes/tools/mi-login.mjs`：脚本自己把二维码存盘并用系统「照片」打开，手机扫码确认后写回 `mi-session.json`，再顺手 `force` 刷一次体重卡（**本地工具，未随仓库发布**）。细节见 `docs/小米云取数.md` §4 |
| 提交前自查隐私 | `node spike/prepublish-check.mjs`（扫绝对路径 / 邮箱 / 设备号 / 凭据） |
| 认识体重卡那条链路 | `docs/小米云取数.md`，代码入口 `readWeight()` |
| 认识专注卡那条链路 | 本文件 §7「专注卡怎么工作」+ `plugin/collector.ps1`，代码入口 `startCollector()` / `readOwnActivity()` |
| 看踩过的坑 | 本文件 §6 + `spike/RESULT.md` |

**仓库身份**：`z1lyA/dsh-lifehud`（**公开、唯一仓库**，`origin` 指向它）。本机目录名 `dsh-lifehud`；插件注册的是 `link:<仓库>/plugin`。

**阅读顺序**：本文件 → `README.md`（对外说明）→ `docs/小米云取数.md`（体重链路细节）→ `spike/RESULT.md`（历史结论与验证记录）。

---

## 1. 这是什么

**LifeHud** 是长在 DeepSeek Harness（DSH）里的个人工作台：一块「抬头就能看见」的页面。
它自己**几乎不产生数据**：只把已有的东西聚到一屏——NowTree 的任务、Open-Meteo 的天气、DSH 的会话；
唯一自己产的是「专注 / 热力」（v1.1.1 起由 `plugin/collector.ps1` 采本机前台窗口与空闲状态，写进 `<dataDir>/capture.db`）。

- 语言：**纯 JavaScript（ESM）**，零第三方依赖，不打包、不编译
- 前端：`React.createElement`（**不要写 JSX**，这里没有编译器）
- **仓库里不写任何人的绝对路径**：能推导的都推导（`%APPDATA%` / `%LOCALAPPDATA%` / `~`），见 `plugin/index.js` 顶部的「默认路径」一节与 `spike/paths.mjs`

## 2. DSH 是怎么读到这个插件的（关键机制）

```
<仓库>/plugin/                              ← 插件包（package.json 里带 dsh.bundle / dsh.client）
        │  plugin_manager(install_bundle) 把本地路径 link 进 profile
        ▼
%USERPROFILE%\.dsh\profiles\<profile>\package.json
        dependencies: "dsh-lifehud": "link:<仓库>/plugin"
        dsh.profile.bundles: [ …, "dsh-lifehud" ]
        │  DSH 启动时读 profile
        ▼
cordis.patch.yml  (dsh.bundle.patch)  → 注册 Host 侧的那一行（index.js 的 apply）
package.json 的 dsh.client + exports["./client"] → 浏览器加载 client.js
```

要点：

- **Host 侧（`index.js`）**：`apply(ctx, config)`，用 `ctx.inject(['webServer'], …)` 注册 HTTP 路由。
- **Client 侧（`client.js`）**：`window.__ModuleLoader__.load({ id, factory })`，用 `ctx.slots.register` 往 `sidebar.panellist`（侧栏入口）和 `main`（页面）注册。
- 配置（数据库路径、weather 默认坐标）写 `plugin/cordis.patch.yml` 的 `config` 里，Host 启动时以第二个参数传入。
- **装/换插件不需要重启 DSH**，但 **Host 代码改动要重新加载**：`plugin_manager(remove_bundle)` → `plugin_manager(install_bundle)`。直接再 install 会报 `already-installed`。
- **Client 改动只需刷新页面**（Ctrl+R）。

## 3. 目录

```
plugin/            ← 唯一会被 DSH 加载的东西
  package.json     dsh.bundle / dsh.client / exports / files
  cordis.patch.yml Host 行的 config（默认值都在代码里推导，这里通常不用改）
  index.js         Host 入口：apply / 路由注册 + 对 lib 的再导出
  lib/             Host 实现：capture（采集/迁移）、activity（专注聚合）、weight、weather（天气通道）、update、hud、settings、util、inbox（收件箱写入）
  client.js        浏览器：设置、卡片、渲染
  collector.ps1    专注采集器：长驻 PowerShell 子进程，每 N 秒输出一行 JSON
spike/             探查脚本与结论（probe-*.mjs、paths.mjs、RESULT.md）
docs/              公开文档：ADR（架构决策）+ 小米云取数方法 + BACKLOG（评审里先不做的事）
notes/             **本地私人笔记**（调研 / 心智记录 / 私人文档/原型），整目录被 `.gitignore` 忽略
```

> `notes/` 和代码放在同一个文件夹里，方便一起看；但它**永远不进 git**（`git status` 里看不到，`.gitignore` 已挡整目录）。
> 公开的部分只包含"能跑的东西 + 说明它为什么这么做"。

## 4. 数据源契约（除 NowTree 收件箱外都是只读）

| 源 | 位置 | 取法 | 注意 |
|---|---|---|---|
| NowTree 任务 | `%APPDATA%\com.nowtree.app\nowtree.sqlite` | `node:sqlite`（Node 24 内置）`readOnly` 打开，**每请求开关一次** | 表 `transactions`；`status='active'`、`deleted=0`、按 `time_slot` 过滤；Inbox = `status='inbox'` + `category IS NULL` |
| NowTree 收件箱录入（v1.1.8） | 同一个库，**读写** | `POST /lifehud/api/inbox {title,note}` → `lib/inbox.js addInboxTask()`：`BEGIN IMMEDIATE` + 一条 INSERT + COMMIT | **唯一一处写别人的库**：只 INSERT（`status='inbox'`/`category=NULL`/`time_slot='none'`/`priority=1`），从不 UPDATE/DELETE；`created_time` 必须是 UTC + **9 位小数秒** + `+00:00`；库是 rollback journal（不是 WAL），写事务靠 `busy_timeout=3000` 等锁；**路径不存在时绝不能 `new DatabaseSync()`（会造出空库）**；`nowtreeWrite:false` 可整体关掉 |
| NowTree 时段分界 | `%LOCALAPPDATA%\com.nowtree.app\EBWebView\Default\Local Storage\leveldb` | 字节搜索 `nowtree_slot_bounds`，取后面的 `{"morningStart":…}` | 值可能是 UTF-16，用 latin1 + 正则兜底；读不到就回退 6/13/18 |
| 天气 | `https://api.open-meteo.com/v1/forecast` | 无需 key；`hourly=temperature_2m,precipitation_probability,weather_code,is_day` | Host 缓存 10 分钟；换位置后置空缓存；**单次超时 5s、失败后 2 分钟冷却、并发单飞**（`readWeather`，见 §6——别把超时调大，它挡在整页首屏前面） |
| DSH 会话 | `$DSH_HOME/storages/session_projcache/sessions/session-<uuid>.json` | 读 json，`rows.title.val` + `rows.sessionListMetadata.val.lastPromptAt` | **sessionId 就是文件名里的 uuid**（去掉 `session-` 前缀）。不要解压 `session.v4.jsonl.zstd` |
| 专注 / 热力 | **自采集**：`plugin/collector.ps1` → `<dataDir>/capture.db` | Host spawn 长驻 PowerShell 子进程，stdout 每 2 秒一行 JSON；Host 合并成带 `duration` 的事件写库（窗口 / AFK / 空闲强度三条流）；页面只读库 | 零安装（PowerShell 5.1 + C# P/Invoke）；`storeTitles:false` 只存应用名；**AFK 区间必须从窗口事件里扣掉**，否则 explorer.exe 会占几百分钟；采集器只能由 Host 启停（见 §6 孤儿进程）；`idle_seconds` 只存**离散档位**（`0-10/10-60/60-180/180+`），别存原始秒数 |
| ActivityWatch（历史） | `%LOCALAPPDATA%\activitywatch\activitywatch\aw-server\peewee-sqlite.v2.db` | 只在 **首次迁移** 时读一次文件（先复制含 -wal/-shm 的副本到 tmpdir 再只读打开），把全部 bucket + `events.data` 原始 JSON + `settings.json` 的 `classes` 搬进 `capture.db` | **`eventmodel.bucket_id` 指向 `bucketmodel.key`（INTEGER），不是 `bucketmodel.id`（TEXT）**——用 id 文本查会静默返回 0 行；迁移幂等（`meta.history_imported`）；运行期**零 AW 依赖** |
| 体重 | 小米云 `https://api.io.mi.com/app/user/get_user_device_data` | POST，`type=weight` / `key=bodyInfo` / `group=raw`，**时间单位是秒**；RC4 签名 + 会话文件 | 会话默认读 `<dataDir>/mi-session.json`（**不进 git**）；设备号**自动发现**（`/home/device_list` 里 model 带 `scales` 的那台），不写死；`weightId` 必须按 TEXT 存；Host 每 10 分钟自动同步，`?force=1` 跳过 TTL；**会话过期长什么样见 §6 与 `docs/小米云取数.md` §4**（不止 401，还有 426） |
| 蜂记账（v1.2） | `<beecount>/data/beecount.db`（SQLite，路径是**设置项**，代码里没有默认值） | `lib/books.js` **只读**打开：优先原地 `readOnly`（WAL 允许并发读），打不开才把 `db + -wal + -shm` 三件套拷到 tmpdir 再读（只重试一次）。**不发任何网络请求** | 表 `read_tx_projection` / `ledgers` / `ledger_members`；`amount` 是**元**（float，别 ÷100）；统计排除 `exclude_from_stats = 1`，`tx_type='transfer'` 不算收支；**`happened_at` 是 UTC**（`YYYY-MM-DD HH:MM:SS`，空格分隔）→ 按本地日历日分组必须 `datetime(happened_at,'localtime')`，否则 UTC+8 的凌晨会算进前一天（真机踩到：12-01 00:20 的收入在库里是 `11-30 16:20`）；「本月」跟随 `ledgers.month_start_day`（1–28）；镜像是 `latest`，读前 `PRAGMA table_info` 校验列，缺列降级 `reason:'schema'` 不抛错 |
| 检查更新（v1.1.2） | GitHub REST：`/repos/<owner>/<repo>/releases/latest`，404 时回退 `/tags?per_page=30` | 只在页面手动点「检查更新」时请求；`user-agent: dsh-lifehud/<版本>`，不带任何凭据 | 取 tags 里**最大**的语义版本，不取第一个；**没有 TTL 缓存**（手动点就该真打一次），只保留最近一次成功结果用于失败降级；并发连点由单飞合并；失败返回 `stale` 快照，从不抛给页面 |

## 5. 约定（照做）

1. **零依赖**。不要 `pnpm add`：这个插件靠 Node 内置模块 + 原生 fetch 跑。
2. **所有路由必须自己鉴权**。DSH **不会**给插件路由加会话保护——页面 `/` 返回 401，但 `/lifehud/api/*` 是裸的。现有做法：`isLocalPeer(req)` 只放行 `127.0.0.1 / ::1 / ::ffff:127.0.0.1`。新增路由必须照抄。
3. **外部数据源默认只读，唯一例外是 NowTree 收件箱录入（v1.1.8）**。NowTree 的库只在你点任务卡「+」时**追加一行**（`lib/inbox.js`，只 INSERT，不 UPDATE/DELETE）；AW 的库只在首次迁移时读一次文件；DSH 会话永远只读；**蜂记账的库只读**（连 `-wal`/`-shm` 一起读，绝不写）。LifeHud 自己的可写状态只放在 `dataDir`（默认 `~/.dsh/lifehud`）：设置、倒计时状态 `countdown.json`、天气兜底 `weather-cache.json`、体重镜像库、专注采集库 `capture.db`。
   **设置分两处**（v1.2）：界面设置在浏览器 localStorage（`lifehud.settings.v1`）；`lifehud-settings.json` 存 Host 需要的那几项（`latitude/longitude/locationName/appAliases` + `booksDbPath/booksLedgerId/booksOn/tasksOn`）。记账那几项由页面在挂载时与变更时 `POST /settings` 镜像过去——Host 读不到 localStorage；挂载时还会 `GET /settings` 把 Host 上已有的记账路径**拉回来补齐**（换机器 / 清了 localStorage 时不至于一改开关就把空路径推回去）。
4. **界面文案中文**（"LifeHud" 这个品牌名除外，保持英文）。
5. **主题适配**：只用 `currentColor` 和 `rgba(128,128,128,α)`，不写死颜色，深/浅主题都要看一眼。
6. **改 Host 就重新装一次**（remove → install），**改 Client 就刷新页面**。
7. 新增卡片 = 在 Host 的 `buildHud` 里加一个数据块 + 在 Client 的 `page` 里 `h(Card, { units: 3, … })`（排法由 CSS 按墙宽决定，不要在卡片里写 span）；别忘了设置里「卡片」组的开关（只有体重 / 任务 / 记账三张是可选的）。
8. 每次改动**自己先跑一遍** `node --check plugin/client.js`，再用 `spike/probe-hud.mjs` 之类独立脚本验证 Host 逻辑——不要靠"打开页面看看"。
9. **视觉验证走设计工作台**：设计稿放 `notes/design/`，用 `preview_page` 打开、`check_design` 量（两种尺寸组）、`look_design` 看深色。**不要**为了能量到而给插件加 HTML 路由、起自己的服务或开浏览器截图（`notes/` 不进 git，但它是产物、不是检查页）。

## 6. 坑（踩过的）

- **天气不可达时，别让整页陪它等超时**（2026-11-15）：`readWeather()` 原来是「超时 6s + 失败不重试」，于是天气一断，**每一次** `/hud` 都要 6.02s（实测四连），任务/会话/专注/热力全跟着慢——用户体感就是「重启后 LifeHud 加载变慢」。现在：**超时 5s**（2026-11-17 从 3s 调回：同链路实测耗时 0.27/0.33/0.48/**2.04/2.75** 秒，3s 只比长尾多 0.25s，太贴边，会把本来能成的请求判成超时）+ **失败后 2 分钟冷却**（冷却期内直接返回上次的值或 null，毫秒返回，不再打网络）+ **并发单飞**（N 个并发只打一次）；另外**上次成功的天气会落盘到 `<dataDir>/weather-cache.json`**（原来只在内存，一重启就没了 —— 于是断线 + 重启 = 既没新数据也没旧数据可兜底，卡片只能干说「取不到」）。回归用例：`probe-hud.mjs` 天气那几组（第 2–11 组：超时 / 冷却 / 到期重试 / 单飞 / 当前小时 / refresh / 补拉 / 备注阈值）。**判活口径**：`/hud` 的 `weatherDiag` 字段——字段在＝新代码生效，缺失＝进程里还是旧 `hud.js`。卡片上的时效备注从 v1.1.10 起贴在大温度下方、按**小时**计（< 1 小时不显示），设置页诊断区另有一行。
- **缓存里的「当前小时」必须按请求时刻重算**（2026-11-18）：天气 payload 是整包缓存的，`nowIndex`/`now`/`nowText` 是**取数那一刻**算好的。断线几小时后直接渲染，卡片会冻在取数时的小时上——真机踩到过「13:22 还显示 09:00 的 22.4℃」。现在 `buildHud` 出口统一过一遍 `refreshCurrentHour()`，按「今天 + 当前小时」重新定位当前点。回归用例：`probe-hud.mjs` 的「当前小时按请求时刻重算」。
- **倒计时的计时器和提醒都必须活在 Host**（2026-11-19）：用户会切去对话——那一刻 LifeHud 的 React 组件被**卸载**，纯前端 `setInterval` 连同提醒一起消失。所以计时器在 `lib/countdown.js`（1 秒 tick，状态落盘 `<dataDir>/countdown.json`），到点用 **Windows PowerShell 5.1 + WinRT toast** 发系统通知。两个坑：① 中文文案必须走 **`-EncodedCommand`**（UTF-16LE base64）——写 `.ps1` 文件或直接塞进命令行都会乱码（PS 5.1 按 ANSI 读）；② 通知**入系统库有 1–3 秒延迟**，`wpndatabase.db` 里查不到不代表没发出去。AppID 用 `com.deepseek.dsh`（零配置，通知里显示 DeepSeek Harness）。**第三个坑（2026-11-19 实测）**：`spawn` 绝对不能带 `detached: true`——四组对照里只有「不 detached」的两组真正进了系统，带 detached 的退出码 0 但 toast 静默丢失。现在固定 `stdio: ['ignore','ignore','pipe']` 并把 stderr 收进 `notifyLast`（`/lifehud/api/countdown` 里能看到 `{at, code, err}`），出问题不用猜。验证：`spike/probe-countdown.mjs`（31 项，注入假 notifier 断言文案与"只发一次"）。
- **「天气备注有滞后性」的真相 = 冷却挡住了刷新，不是备注算错**（2026-11-20，v1.1.8 修）：用户看到「数据明明更新了，卡片还写着『数据取于 00:28（10 小时前）』」。查下来是两件事叠在一起——① 卡片上的温度是**按当前小时从这份预报里重新挑的**（`refreshCurrentHour`），小时一过数字就变，看起来像「刚更新过」；② 那次真的是 10 小时没取到（机器睡了一夜，第一条请求撞上 5s 超时），而工具条「刷新」以前**不带 force**，落在 2 分钟冷却里只会原样返回旧值，于是「点刷新也没用」。现在：`/hud?force=1` 让 `readWeather` 跳过 TTL **和**冷却（单飞仍然生效），「刷新」按钮走这条；备注也从卡片右下角挪到**大温度正下方**、措辞改成「这份预报取于 HH:mm（X 前）」。回归用例：`probe-hud.mjs` 第 9 组（force 跳冷却 / 跳 TTL / 仍旧单飞 / 页面确实传了 force）。
- **天气「按需取数」→ 有定时器了**（2026-11-20，v1.1.9 补拉、v1.1.10 定时）：v1.1.9 之前页面关着就**一次也不取**（`/hud` 请求才有机会取），于是「几小时前的预报」通常不是"一直在失败"，而是"这几个小时没人问过"。现在两层：① **Host 侧 30 分钟定时暖缓存**（`weatherPollMs`，与体重同一个 `ctx.effect` 写法，`0` 可关；每次 tick 重读设置，所以改位置不用重启）；② **失败后 25 秒后台补拉一次**（`mode:'retry'` —— 强制但不再排下一次，断网时不变成轮询；`clearWeatherCache()` 会取消待办；`weatherDiag.retryPending` 可观测）。页面侧仍然是每 5 分钟 `/hud`（可见才发）。
- **「连续最长」不等于「单个窗口事件」**（2026-11-20，v1.1.8 改口径）：老口径取**单个事件**里扣掉 AFK 后最长的那个，于是「连续看了 27 分钟 B 站」被换视频切断，卡片只报 10 分钟，用户直接看不懂。现在 `lib/activity.js` 把**同一应用相邻出现**的段合并（`FOCUS_RUN_GAP_MS=60s`，切走一分钟内不算断），秒数仍然扣 AFK（与 top / tracking 同口径），卡片文案改成「连续最长」。**别改回按事件**，也别为了数字好看把 AFK 去掉——那会让「开着窗口去吃饭」变成最长段。
- **但 remove → install 也不保证重新 import `plugin/lib/*.js`**（2026-11-15 实测）：Cordis 确实重新 apply 了入口，Node 的 ESM 缓存却按 URL 命中，**已经求值过的 `lib/*.js` 不会再跑一遍**。症状：`install_bundle` 返回 `changed:true`、`version` 也是新的，但 `/hud` 的 `version` 还是旧值、新加副作用不出现（当时删掉 `meta.miDeviceId` 再 `?force=1`，新代码会立刻重写它，结果没写 → 证明跑的仍是旧 `weight.js`）。**判别法**：找一个「只有新代码才会做」的副作用去验，或直接看 `/hud` 的 `version`；别拿 install 的返回值当生效证据。**真要让 Host 改动生效：重启 DSH**（重启后本会话可恢复）。
  **2026-11-20 补充（v1.1.8 实测）**：这次 remove → install 之后 `hud.js` / `activity.js` / `index.js` / `inbox.js` 的新代码**确实生效了**（`/hud` 多出 `tasks.inboxCount`、`GET /inbox` 回 405 而不是 404），唯独 `update.js` 里那个「模块加载时读一次」的 `PLUGIN_VERSION` 还是旧值——说明重装大概率是**按文件重新求值**（没改动的文件继续吃旧模块）。两条结论：① 判活永远找一个「只有新代码才会做」的副作用，别信 install 的返回值；② **别把可观测状态缓存在模块顶层**，版本号就是活例子（v1.1.8 起 `pluginVersion()` 每次读 package.json）。
- **写 NowTree 的库有三个硬约束**（2026-11-20，v1.1.8）：① 它是 **rollback journal（不是 WAL）**，写的时候会短暂锁库——必须 `PRAGMA busy_timeout=3000` + `BEGIN IMMEDIATE`，否则一撞上 NowTree 自己落盘就 `SQLITE_BUSY`；② Inbox 的判定是 **`status='inbox'` 且 `category IS NULL`**（`time_slot='none'`），照抄它自己新建记录的形状（`priority=1`、`show_in_next=0`、`order_index=NULL`），`created_time` 必须是 **UTC + 9 位小数秒 + `+00:00`**；③ `new DatabaseSync(path)` 在**路径不存在时会凭空造一个空库**——写之前必须 `existsSync`，否则会在 NowTree 目录里留一个没有表结构的假库。回归用例：`probe-inbox.mjs`（38 项，含「原有行逐字节未变」「锁住时等到超时并报 busy」「不存在时不造文件」）。
- **插件路由不设防**（见约定 2）。
- **NowTree 的 `time_slot` 语义**：库里 58 条 active，但符合 NowTree 自身"Next"语义的只有 2 条。本插件的口径是**用户视角**——只要 `time_slot` 命中当前时段就显示。Host 会给每条带一个 `next` 布尔（`category='next_action'` 且顶层，或 `show_in_next=1`），但**页面不再画 NEXT 徽标**（v1.1 起只画圆点 + 标题）；要用它得先加回 UI。
- **AW 事件量**：一天 500+ 条正常，`limit=20000` 足够；不要按秒刷。
- **`window.open`** 在 DSH 里能打开外部网页（网页对话卡就是这么做的），但不能 iframe 站外页面（会被 X-Frame-Options 拒绝）。
- **会话点击跳转**走 `ctx.get('uiWorkspace')?.openSession(id)`（原生侧栏就是这么调的）。若拿不到会 `console.warn`，需要在浏览器控制台确认。
- **小米云的会话过期不只用 401 表达**（2026-11-14 实测）：token 失效时它回 **HTTP 426 + `{"code":0,"message":"SERVICETOKEN_EXPIRED"}`**。426 在标准里是 *Upgrade Required*，小米拿它当「令牌该换了」的暗号，**真相只在 body 里**。所以 `miDeviceData()` 必须先读 body 再判状态，`miFailureReason()` 同时看状态码和 body 文本；只看 401/403 会把过期报成 `cloud`，卡片就说「小米云返回异常」而不是「请重新登录」，用户没法自救。回归用例：`probe-weight.mjs` 5.13–5.16。同类坑：`spike/probe-weight.mjs` 5.7 原来打真云测「业务错误」，会话一过期就跟着红 —— 凡是判 `reason` 的用例一律用 stub fetch，别把会话状态混进断言。
- **设备指纹必须稳定，别每次请求现生成**（2026-11-15 修）：`miDeviceData()` 曾经在**每个请求**里现摇一个 6 位随机 `deviceId`（UA 尾巴也随机）。配合 Host 每 10 分钟 `force` 同步，等于同一账号同一 IP 一天冒出 144 台「新手机」——这正是盗号风控的特征，是令牌只活 7 天（2026-11-06→11-13）的主要嫌疑。现在 `miDeviceIdOf(config)` **首次生成一次 → 写进体重库 `meta.miDeviceId` → 一直复用**（DSH 重启也不变），UA 尾巴进程内固定。参考实现 Xiaomi-cloud-tokens-extractor 也是 `__init__` 里生成一次。回归用例：`probe-weight.mjs` 5.17/5.18。**别再退回「每次随机」**。
- **Node 24 没有 RC4**。`createCipheriv('rc4', …)` 抛 `digital envelope routines::unsupported`（OpenSSL 3 不带 legacy provider），所以小米云那段是**纯 JS RC4**，且必须**先吃掉 1024 字节密钥流**才和 `micloud` 对得上。
- **小米云的响应可能是密文**。不以 `{`/`[` 开头时要用同一个 `signed_nonce` 解密，别直接 `JSON.parse`。
- **`weightId` 是毫秒时间戳但必须当文本**：JSON.parse 会把它变成 number（`1786238280146`），一旦写进库成 `1786238280146.0` 就再也去不了重。
- **体重曲线是「最近有数据的 7 个测量日」**，不是连续 7 天：同一天多次只留最后一次，日期可以不连续，折线仍是一条连续 polyline（缺失日不断开）。
- **DSH Web 端口每次启动都会变**（2026-11-09 一天内就从 `59098 → 51879 → 55910 → 50073` 变过几次）。spike / 探针脚本里**别硬编码端口**：要么从运行时上下文取，要么把 URL 做成参数（`node spike/probe-weight.mjs http://127.0.0.1:<端口>`），否则重启一次就全红。
- **体重卡的图表不能用 SVG `<text>`**：SVG 走 `preserveAspectRatio="none"` 做自适应拉伸，`<text>` 会被非等比拉变形。所有文字（纵轴刻度、点值、日期）一律用 HTML 绝对定位覆盖层。
- **AW 的 `eventmodel.bucket_id` 指向 `bucketmodel.key`（INTEGER），不是 `bucketmodel.id`（TEXT）**。拿 `id` 文本去 `WHERE bucket_id = ?` 会**静默返回 0 行**（2026-11-10 实测踩到）。迁移必须 `JOIN bucketmodel b ON b.key = e.bucket_id`。
- **PowerShell 子进程的 stdout 编码**：Windows PowerShell 5.1 在管道下默认按 ANSI/OEM 输出，中文窗口标题到 Node 侧就是乱码。`collector.ps1` 开头必须 `[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)`；脚本本身保持**纯 ASCII**（PS 5.1 按 ANSI 读脚本，非 ASCII 字节会被误读）。
- **采集器绝不能靠 `spawn('powershell')` 依赖 PATH，也不要点名 `pwsh`**（本机没有）。用 `join(process.env.WINDIR, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')`；脚本路径用 `fileURLToPath(new URL('../collector.ps1', import.meta.url))`（在 `lib/capture.js` 里，所以是上一级）。
- **孤儿进程**：采集器是长驻子进程，disposer 顺序必须是 `child.kill()` → `flushPending()` → `db.close()`，另注册一次 `process.on('exit')` 兜底。重启要指数退避并封顶（5 次），收到有效样本就把计数清零（否则跑几周后被历史崩溃次数拖死）。
- **capture.db 用 WAL**（`journal_mode=WAL` + `synchronous=NORMAL` + `busy_timeout=3000`）：写句柄常驻、页面每次请求另开只读连接，没有 WAL 会偶发 `SQLITE_BUSY`。代价是 `dataDir` 里会多出 `capture.db-wal` / `-shm`（`.gitignore` 已挡 `capture.db*`）。
- **未闭合事件也要先落盘**：合并语义下"同一个应用 8 小时"只有一行，如果只在事件切换时才 INSERT，页面一小时内会一直是空的。做法是首个样本就 INSERT，之后每 `CAPTURE_FLUSH_MS`（60s）原地 `UPDATE duration`。
- **迁移与实时采集的时序**：必须在 `startCollector()` **之前**跑 `importHistory()`，靠 `meta.history_imported='1'` 保证幂等；否则两段数据会重叠。
- **「最近 24 小时」与热力日历必须同一套扣 AFK 口径**：`readOwnActivity()` 里 `seconds`（扣 AFK，给热力和过滤用）与 `inside`（24h 的 tracking/top/longest）曾经是两套口径，真机上出现过 `tracking=705.6` 而同日热力只有 `354` 分钟的自相矛盾（v1.1.0 从 AW 取数时就有的继承缺陷，2026-11-10 验收抓到，commit `69a3f02` 已修）。现在 24h 用 `inside = overlap * (seconds / duration)`。改这里先跑 `node spike/probe-focus.mjs`。
- **AW 停了以后别指望它回来**：本机 2026-11-10 按验收要求停掉了 aw-qt / aw-server / aw-watcher-afk / aw-watcher-window，插件不再依赖它们（只迁移时读文件）。要恢复 AW 得用户自己启动。
- **写库事务回滚后必须清 rowId**：`flushCapture()` 在事务里 INSERT 后把 `lastInsertRowid` 记到段上；一旦后续语句/COMMIT 失败触发 ROLLBACK，这些 rowId 已不存在。若不清空，下一轮会走 UPDATE 命中 0 行、SQLite 不报错 → **一段专注数据静默丢失**。`spike/probe-capture.mjs` E1–E4 覆盖（fake state，不碰磁盘）。
- **`idle_seconds` 只能按离散档位落库**：合并语义靠 `data` 完全相等延长事件；存每秒变化的原始值会让「8 小时一个应用」变成 14,400 行。`appendSample` 把它映射成 `0-10/10-60/60-180/180+` 四档，写进第三条流（`buckets.type='idle'`）。改档位先跑 `node spike/probe-focus.mjs` D11/D12。

## 7. 当前状态

- ✅ **八张卡**（v1.2）：当前时段任务（**v1.1.8 起右上角有「+」：弹窗填标题/备注，直接记一条到 NowTree 的 Inbox**）、天气（逐小时图标）、最近会话（运行中转圈 / hover 高亮 / 点击跳转）、专注（横向条形图 **卡片只画 4 条**（详情 Top 8；5 条会显得挤，2026-12-04 用户定）+ **连续最长**一段，**v1.1.1 起数据自己采**、**v1.2 起常开且可点开详情**）、热力日历（当月 · GitHub 风格）、**倒计时（v1.1.6）**、**体重（v1.1.0，v1.2 可点开详情）**、**记账（v1.2：只读本机蜂记账库，今日支出 + 本月结余 + 近 7 天迷你柱，详情四块 + ↗）**。
  （相框卡在 v1.1.6 移除；「网页对话 ↗」是工具条上的外链按钮，**不是卡片**。）
- ✅ 布局（v1.2）：**12 格 Grid 卡片墙 · 一屏塞满**。页面壳 `S.page` 仍是 `overflow:hidden`，墙负责滚动（只在窗口矮到装不下时才滚）。
  - `.lh-wall-box{container-type:inline-size}` 只当容器查询的锚；`.lh-wall` 是 `repeat(12,minmax(0,1fr))` + `gap:12` + `grid-auto-flow:row dense` + `grid-auto-rows:minmax(170px,1fr)` + `align-content:stretch`。
  - **行高均分可视高度**；`170px` 是地板（再压就装不下内容），低于它才出现滚动条。
  - **卡片占格固定为 2 + 3 + 3**（`Card` 的 `units` 全部是 3，实际 span 由 CSS 里的 `:nth-child` 决定）：
    首行天气/体重各占 6 格（两张主卡），底下两行各 3 张、每张 4 格 → 12 格整除、整行铺满、没有洞。
    - 别再改成「宽屏 4×2」：2026-12-04 试过，用户选 2+3+3（主卡行 + 两行等宽，视觉上更有主次）。
    - ≤700：12 格 → 6 格（每行 2 张）；≤420：单列。
    - **断点按容器宽度（CSS 像素）而不是物理像素**：1920 屏 + 125% 缩放时，墙只有 ~1096 CSS px。任何"我以为屏幕 1920 所以墙 1400"的推算都会错。
  - **DOM 顺序 = 视觉顺序**（dense 只是回填空位）：天气 · 体重 · 任务 · 专注 · 记账 · 会话 · 倒计时 · 热力。设计稿必须照这个顺序，否则和真机对不上（2026-12-04 用户发现的"排序不一样"就是这个）。
  - **卡片内部比详情层紧一档**（padding 14px 16px、标题 12.5px/8px、任务行 13.5px/3px、专注条 12.5px + 5px 轨道、倒计时数字 44px / 键 16px）。因为一张卡只有 ~190–380px 高。
  - **内容要填满，不要留白**：记账卡的数字下面有「近 7 天迷你柱」（`.lh-books-week`，数据来自 `/hud` 的 `books.daily`）；热力 7×5 格子用 `aspect-ratio:7/5` 保持方形并居中（否则会拉成色块条）；天气改成**竖排**（大温度在上、逐小时在下），窄卡也不挤。
  - **坑**：`.lh-cell` 内部必须走 flex 纵向流（`S.card` 是 `flex:1 1 auto`）。用 `block` + `min-height:100%` 会让「换行后的内容」被 max-content 低估，行高不够 → 卡片从底下裁掉内容（设计稿阶段踩过）。
- ✅ 详情层（v1.2）：点专注 / 体重 / 记账卡 → 墙 `filter:blur(9px)` + `opacity:.45` + `scale(.985)` + `inert`，浮层从**源卡左上角按源卡宽度等比缩放**长到终态（`.36s`）。`Esc` / 点灰区 / 右上 × 三种方式关闭；**URL 不变、不进历史、刷新回卡片墙**。浮层必须挂在 `.lh-wall` **外面**（墙加了 `filter` 会成为 fixed 后代的包含块）。
- ✅ 设置窗口（v1.2 重做）：四组 —— **外观**（背景 无/渐变/纯色/图片 URL、天气小时数）/ **卡片**（体重 · 任务 · 记账 三个开关）/ **数据源**（网页对话地址、记账数据库、主账本、天气位置）/ **版本与更新**（+ 诊断）。专注那条开关**已删除**（专注卡常开）。
  界面设置存在浏览器 **localStorage**（键 `lifehud.settings.v1`）；Host 侧的 `lifehud-settings.json` 存 `latitude/longitude/locationName/appAliases` + `booksDbPath/booksLedgerId/booksOn/tasksOn`（由页面镜像过去）。
- ✅ 开机预热：Host `apply()` 里先跑一次 `buildHud` + `readWeight`；Client 加载时 `fetchHud()` / `fetchWeight()` 预取。
- ✅ HUD 自动刷新（v1.1.1）：Client `useHud()` 每 5 分钟静默重取一次（页面隐藏时不发请求，`visibilitychange` 回页面补一次；三道护栏防并发：hidden / `prefetch` 在飞 / `HUD_TTL` 未过期都跳过）。
- ✅ 体重同步：Host 每 10 分钟自动拉一次小米云（定时器可 dispose）；页面「刷新」按钮带 `?force=1` 立即拉，**这是"刚踩秤就能看到"的主路径**。
- ✅ 体重健壮性（v1.1.3）：会话过期不再被误报成「云端异常」（426/SERVICETOKEN_EXPIRED → `session-expired`，卡片提示「请重新登录」）；设备指纹改成持久固定（见 §6），避免被小米风控当成盗号而提前掐会话。
- ✅ 天气（v1.1.4 / v1.1.5 / v1.1.8 / v1.1.9 / **v1.1.10**）：取数逻辑收在 `lib/weather.js` 的 `createWeatherSource()`（TTL 10 分钟 · 超时 5s · 失败冷却 2 分钟 · 并发单飞 · 落盘兜底 · 失败后 25s 补一次），`readWeather(lat, lon, mode)` 只是它的薄壳，`mode` = `cached` / `refresh` / `retry`（取代原来的 `{force}`）。**Host 每 30 分钟定时暖缓存**（`weatherPollMs`，0 可关），所以关着页面也是新的。卡片备注**按数据年龄**说话：< 1 小时不显示；1–23 小时「预报已 N 小时没更新 · 取自 HH:mm」；≥ 24 小时「预报是 N 天前的」（提亮）；失败信息只进 tooltip。`/hud` 暴露 `weatherDiag`（缓存/失败/超时/冷却/TTL/补拉待办），设置页诊断区另有一行。
- ✅ v1.1.8 的三处增量：**任务卡「+」→ 收件箱录入**（`POST /inbox`，唯一写外部库的路径；v1.1.8 曾在卡片底部显示「NowTree 收件箱 N 条」，**v1.2 已删**——成功后的 toast 已经在说同一件事）、**体重卡均值虚线**（7 个测量日的算术平均，HUD 接口新增 `average`）、**专注卡改「连续最长」**（见 §6）。
- ✅ 检查更新（v1.1.2）：页面「设置 → 版本与更新」手动点才联网（**不做启动自动检查**）；Host 读 GitHub Release/Tag，取最大语义版本，有 Release 就显示发布日期与正文；`/hud` 新增 `version` 字段（Host 版本），页面拿它和 `BUILD` 对比提示「页面资源旧了」；上次结果存 localStorage（键 `lifehud.update.v1`，版本变了自动作废，只回显不发请求）。
- ⚠️ 「打开 DSH 就默认停在这一页」与「自动收起侧边栏」**尚未实现**：DSH 的 layout/sidebar 服务没有公开的"设默认页 / 强制收起"接口，需要单独 spike。
- ⚠️ 天气的"一句话"是规则拼的，不是模型生成。

### 专注卡怎么工作（v1.1.2，重要）

```
Windows user32/kernel32
   ↑ P/Invoke（C#，靠 Windows 自带 PowerShell 5.1 在内存里编译，零安装）
plugin/collector.ps1        长驻子进程，每 2 秒 stdout 一行 JSON（UTF-8）
   └→ lib/capture.js startCollector()  spawn + readline；崩了指数退避重启（≤5 次，收到样本即清零）
      └→ appendSample()       窗口 / AFK / 空闲强度三条流各一条未闭合事件；同 data 且间隔 ≤ pulsetime(≥10s) 就延长
         └→ <dataDir>/capture.db   node:sqlite（WAL）—— buckets + events(data 原始 JSON) + meta
            └→ lib/activity.js readOwnActivity()  JOIN buckets 按 type 取三条流；窗口时长扣掉 AFK 区间
               └→ lib/hud.js buildHud() → focus / heatmap / idle
                  └→ GET /lifehud/api/hud   （另含 capture: captureStatus() 诊断字段）
```

- **写读分离**：采集只由 Host 后台做，页面请求只读本地库，不触发采集、不联网。
- **AFK**：`idle ≥ afkThresholdSeconds`（默认 180）记为 `afk` 区间。聚合时**窗口时长一律扣掉 AFK**：热力按扣后秒数算，24h 的 `tracking/top/longest` 按 `overlap × 活跃占比` 算（同一个比例，别写成两套口径）；`explorer.exe + Program Manager` 一律丢弃（锁屏/桌面焦点）。
- **空闲强度（v1.1.2）**：`idle_seconds` 映射成 `0-10 / 10-60 / 60-180 / 180+` 四档，作为第三条流写库；`/hud` 的 `idle.levels` 是 24h 内每档的分钟数。页面暂不展示，留给 1.2 详情页。
- **迁移**：首次启动 `importHistory()` → 复制 AW 库副本（含 `-wal`/`-shm`）到 tmpdir → 只读打开 → 全部 bucket + `events.data` 原样 + `settings.json` 的 `classes` 进 `meta.aw_classes` → `meta.history_imported='1'`（幂等）。**迁完就可以卸载 AW**。
- **降级**：采集库不存在（刚装、还没采到）→ `focus.available=false` + `heatmap:[]` + `idle` 四档 0，卡片显示「还没有采集到数据」，HUD 其余部分照常。
- **诊断**：`buildHud().capture` = `{running, pid, dbPath, samples, writes, pending, restarts, noise, pollSeconds, lastSampleAt, lastError, warnings[]}`（`writes` 是 INSERT+UPDATE 的写入次数，不是库内行数；v1.1.2 从 `rows` 改名）。采集器 stderr 只在进程退出时随详情进 `warnings`，另有退出码与迁移失败。这些字段只走 `/hud` 接口与探针；设置里的诊断区目前只渲染 `warnings` 文本，**不渲染 `capture.*`**。
- **改它的入口**：`plugin/collector.ps1`（采样）、`lib/capture.js`（合并/落盘/迁移）、`lib/activity.js`（聚合）、`lib/hud.js`（组装）、**`lib/focus-detail.js`（v1.2 详情页的聚合）**。
- **详情（v1.2）**：`GET /lifehud/api/focus?range=today|7d|30d` → `lib/focus-detail.js readFocusDetail(config, range, aliases)`，
  口径是**本地日历日**（不是卡片上那个滚动 24h，D26）；返回 `{available, totals:{trackedSec,afkSec,apps}, hourly, days, apps, switches:{count,avgRunSec}}`。
  它 **import** `activity.js` 的 `createAfkIndex / parseEventData / appDisplayName / FOCUS_RUN_GAP_MS`（只有一份实现），但聚合循环是新写的——
  `readOwnActivity` 没有小时桶/日桶/切换数。**桶名是 `currentwindow` / `afkstatus`**，写成 `window` / `afk` 会静默返回 0 行（页面永远"还没有采集到数据"还不报错）。
- **验证**：`node spike/probe-hud.mjs`（确定性 61 项，末组是天气超时/冷却/单飞/force）、`node spike/probe-hud.mjs --real`（真实采集库）、`node spike/probe-focus.mjs [http://127.0.0.1:<端口>]`（独立验收：模型/迁移对账、AFK 口径、合并压缩、单例、HTTP；它的 A18/A19/B1 依赖「本机 AW 已停」这个前提，AW 又被启动时会红，与代码无关）。

### 体重卡怎么工作（v1.1.0，重要）

**数据流**（注意：体重**不进** `buildHud`，避免每次开页面都打小米云）：

```
小米云 /home/device_list                 → 自动找 model 带 scales 的设备号（缓存进 meta）
   └→ user/get_user_device_data
      └→ Host pullWeight()              RC4 签名 + 会话文件（docs/小米云取数.md）
         └→ saveWeightRows()            按 weight_id upsert 到 <dataDir>/lifehud-weight.db
            └→ readWeightLocal()        取最近有数据的 7 个测量日（同日取最后一次，升序）+ 算术平均 average
               └→ GET /lifehud/api/weight [?force=1]  → {ok,stale,reason,lastSyncAt,points[],average}
                  └→ Client fetchWeight()/useWeight() → WeightBody → 体重卡
```

- **零配置**：会话文件放 `<dataDir>/mi-session.json`，设备号自动发现——不需要任何人的绝对路径或设备号写进仓库。

- **同步节奏**：Host `apply()` 启动即预热，之后每 `weightTtlMs`（默认 10 分钟）**force** 拉一次；
  页面顶部「刷新」= `reload()`（HUD）+ `weight.reload(true)`（带 `?force=1` 跳过 TTL）——**这是"刚踩秤就看见"的主路径**。
- **降级**：云不可达 / 会话过期 / 本地库报错 → 返回 `stale:true` + 本地缓存点，卡片照常画曲线，按 `reason` 显示不同提示（`session-expired` 要用户重新登录）。
  云**成功但回 0 条**时不会伪造新鲜度：本地有历史就标 `stale:'cloud'`，也不刷新 `lastSyncAt`。
- **图表规格（用户验收要求，别退回去）**：
  1. **一条**连续 polyline 穿过全部点，缺失日不断线（点之间等距，x 取每格中心 `(i+0.5)/n`）；
  2. **左侧纵轴 + 刻度数字**：4 档 nice 刻度（`0.1/0.2/0.25/0.5/1/2/5` 里挑 step），y 映射用圆整范围而不是数据 min/max，每档一条虚线网格；刻度字号 `12.5px`（与天气卡逐小时温度同档），所以左侧要留 **34px** 的 gutter；
  3. **点值默认隐藏，鼠标悬停才显示**（2026-11-09 按用户反馈调整）：鼠标移到某一天所在的整列（SVG 里每列一个 `rect`，`fill:none` + `pointer-events:all`）→ 该点放大 + 竖向虚线 + **只显示数值**的标签（`12.5px / 600`；最多 2 位小数去尾零，如 `66.5` / `66.02`；**不要带日期**，日期横轴上已经有）。顶部大数字同一精度口径；
  4. 底部日期标签行：字号同样 `12.5px`、颜色 `rgba(128,128,128,0.85)`，与点中心对齐（日期行要让出纵轴 gutter 的 34px）；
  5. 颜色只用 `currentColor` / `rgba(128,128,128,α)`，深/浅主题都要能读；
  6. **均值虚线（v1.1.8）**：横穿绘图区的一条 `strokeDasharray:'5 4'` / `rgba(128,128,128,0.6)` 细线，位置 = `average` 在 nice 轴上的百分比（值永远落在轴范围内，不需要改轴）；线右端上方一行 `11px` 的「均值 67.42」——**必须是 HTML 覆盖层**（SVG `<text>` 会被拉伸变形）；它排在网格之后、折线与圆点之前，别盖住数据。
- **改它的入口**：`client.js` 的 `useWeight` / `WeightChart` / `WeightBody` / `WeightDetail`；Host 侧 `plugin/lib/weight.js` 的 `readWeight` / `pullWeight` / `readWeightLocalOnly` / `miFailureReason`。
- **详情（v1.2）**：`GET /lifehud/api/weight?local=1&days=7|30` → `readWeightLocalOnly()`，**只读本地库、不打云、不写库**（D25）。
  **90 天去掉了**（2026-12-04 用户定：跨度太长看不出近况）；**整页不滚**，只有「测量明细」那张表自己滚（`.lh-scroll-y` + 底部淡出），人形剪影在表格右侧固定不动。
  不要拿详情去调 `readWeight`：它一进来就 `pullWeight` + `saveWeightRows`，于是每切一次范围都是一次云端请求，还会被 10 分钟 TTL 反噬。
  `days` = **最近 N 个测量日**；`samples[].*Rate` 已经是百分数（别 ×100），`ts` 是**秒**（别 `new Date(ts)`）。`hasBodyComp` 为 false 时前端整块不渲染（D19）。
- **验证**：`node spike/probe-weight.mjs [http://127.0.0.1:<端口>]`（53 项，含幂等/缺失日/stale/TTL/失败分类/设备指纹/`average` 均值/路由契约）。**路由契约里 `allowed` 字段清单是白名单**：加字段必须同步改它，否则 7.1 会红。**这个探针会写真库 + 真打小米云**，跑前先备份 `lifehud-weight.db`。

### 倒计时卡怎么工作（v1.1.6，重要）

```
Client  ──POST /lifehud/api/countdown {action, ms}──►  lib/countdown.js（Host）
   ▲                                                      │ 1 秒 tick，写 <dataDir>/countdown.json
   └────────── /hud 里带 countdown 字段（权威状态）◄───────┘
                                                          │ 到点
                                                          ▼
                                        Windows PowerShell 5.1 + WinRT toast（系统通知）
```

- **为什么在 Host**：页面切去对话 = 组件卸载 = 前端定时器消失。要"页面不在也提醒"，只能 Host 计时。
- **状态机**：`idle → running → (paused ⇄ running) → done →（再来一次）running`；`cancel` 任何时候回 `idle`。
- **落盘**：`<dataDir>/countdown.json`，字段 `{phase,totalMs,endsAt,remainingMs,startedAt,finishedAt,notified,updatedAt}`。
  `running` 时以 `endsAt` 为准（`remainingMs` 只是快照）；`paused` 时以 `remainingMs` 为准。
- **上限 24 小时**：超过 `countdownStart` 直接抛错 → 路由返回 400。
- **"离开期间到点"补偿**：`configureCountdown()`（Host 启动时调一次）发现 `running` 且 `endsAt` 已过 →
  置 `done` 并发一条「…在你离开时到点了（HH:mm）」，然后停在 00:00 等用户处理。
- **前端只做两件事**：本地每秒重绘剩余时间（`endsAt - now`）、按钮点按 POST。真实状态永远以 Host 为准。
  **走到 0 时必须主动 `GET /lifehud/api/countdown` 重取**（每 700ms 重试，最多 12 次）：否则卡片会停在「运行中 00:00」，
  最长要等下一次 `/hud`（5 分钟）或切走再回来（2026-11-19 用户实测踩到）。结束态除「再来一次」还要有「完成」（`cancel`，回待设置）。
  进「自定义」时滚轮一律重置为 `00:00:00`，不沿用上一次的设定。
- **视觉规格（2026-11-19 用户嫌"排版一般"后重做，别退回去）**：
  1. **数字是唯一主角**：`MM:SS` 52px / `H:MM:SS` 44px（按位数自适应，窄格不顶边）、`tabular-nums`、`letter-spacing:-0.035em`；
  2. 上方一枚 **11px 状态徽标**（运行中 / 已暂停 / 已结束），字距 0.14em、opacity .5——只做层级标签，不做标题；
  3. **进度是 3px 贴边细线**（不是居中的粗条），不抢数字；
  4. **主操作实心胶囊**（暂停 / 继续 / 开始 / 再来一次），「取消 / 自定义」退成文字链接（`.lh-cd-link`，opacity .55）；
  5. **待设置态 2×2 键帽**（`.lh-cd-grid` + `grid-auto-rows:1fr` 铺满高度，`.lh-cd-key` 有 hover/按压缩放），底部一行「最多 24 小时 + 自定义…」；
  5b. **进「自定义」后预设整块消失**，换成三列**滚轮**（`WheelColumn`：中间当前值坐一条 `rgba(128,128,128,.14)` 高亮带、上下各露一个相邻值并绕圈）；
  鼠标滚轮 / 点上下那一行 / ↑↓ 方向键都能改。滚轮监听必须用**原生** `addEventListener('wheel', …, { passive: false })`——
  React 合成事件的 wheel 是 passive 的，`preventDefault()` 拦不住页面滚动；触控板连发 wheel，所以带 70ms 限流；
  6. **数字块垂直居中**（`.lh-cd-stage`），卡片变高时不再顶在上沿；
  7. 已结束：`00:00` 用错误红 `#ff453a` + 一次 `.lh-cd-pop` 脉冲（0.7s × 2）。
  验证方式：把五态写成静态 HTML，用 **Edge 无头截图**（`--headless=new --force-device-scale-factor=2`）看真实渲染，覆盖 264/300/330 宽与 220/290 高、`1:25:00` 长字符串。
- **改它**：`lib/countdown.js`（状态机/落盘/通知）、`index.js`（路由与 `/hud` 注入）、`client.js` 的 `CountdownBody` + CSS（`.lh-cd-*`）。
- **验证**：`node spike/probe-countdown.mjs`（31 项）。真通知链路另外手工验过一次：
  2 秒倒计时 → 系统通知库里出现两条 `倒计时结束`（`wpndatabase.db`，**入库有 1–3 秒延迟**）。

### 详情层与记账卡怎么工作（v1.2）

```
卡片（专注 / 体重 / 记账）
  └─ onClick → useDetailLayer().open(kind)   先量 getBoundingClientRect（墙虚化前！）
       └─ DetailLayer（挂在 .lh-wall 外面）
            ├─ 专注 → GET /lifehud/api/focus?range=today|7d|30d   → lib/focus-detail.js（只读 capture.db）
            ├─ 体重 → GET /lifehud/api/weight?local=1&days=N  → lib/weight.js readWeightLocalOnly（只读、不联网）
            └─ 记账 → /hud 里的 books 字段（Host 已在 buildHud 里读好）
```

- **不写 URL、不进历史**（D2）：关掉就回卡片墙；刷新页面永远回卡片墙。
- 起点是「源卡左上角 + 按源卡宽度等比缩放」（`measureOrigin`）。起点高度 = 目标高 × scale，**不等于**卡片高度——要完全同尺寸得双轴缩放，那会在 360ms 里把内容拉变形，不做。
- 起始 `translate` 用 CSS 自定义属性传（`--lh-dx/--lh-dy/--lh-sc`，必须是字符串带单位）。
- **记账**：`lib/books.js` 的 `readBooks()` 永不抛错，只降级（`no-path/missing/schema/locked/error/off`）；`createBooksSource()` 给 /hud 加 TTL 5 分钟 + 失败冷却 2 分钟 + 单飞，**失败只让 `books` 字段变旧**。库路径/主账本/开关由页面 `POST /settings` 镜像进 `lifehud-settings.json`（Host 读不到 localStorage）；`booksOn=false` 时 Host 直接不读库。
- **`readBooks` 是同步 SQLite 读**，`Promise.race` 抢不动它（JS 单线程）——所以没做 1.5s 超时，`booksDiag.lastMs` 暴露耗时。
- **账单时间是 UTC**：`happened_at` 存的是 UTC，App 显示本地。所有"按天/按月"的口径都必须先 `datetime(happened_at,'localtime')`（常量 `LOCAL_DAY`），最近 10 笔也转成本地时间再给页面。踩过的具体例子：12-01 00:20 的收入在库里是 `11-30 16:20`，按字符串比较会算进 11 月。
- **详情页整页不滚**（体重 / 记账）：`.lh-pane-body.fixed` + 只有指定那块 `.lh-scroll-y`（带底部淡出遮罩，避免最后一行被齐根切断）。专注详情仍可整页滚（内容多、本来就短屏放不下）。
- 详情里的数字一律 `fontVariantNumeric:'tabular-nums'`；加载态只画一条 1px 进度线，不写「加载中…」。



### 内嵌网页是怎么做到的（重要）

**不是 iframe**（站外页面会被 `X-Frame-Options` 拒绝），而是走 DSH 桌面版 preload 暴露的 webview 桥：

```js
const bridge = globalThis.dshDesktop?.protocolVersion === 1 ? globalThis.dshDesktop.browser : null;
const { lease, partition } = await bridge.acquire('lifehud');   // 向 Electron 主进程申请 guest
const view = document.createElement('webview');
view.setAttribute('name', lease);
view.setAttribute('partition', partition);
view.setAttribute('src', `about:blank#${lease}`);
host.appendChild(view);
view.addEventListener('dom-ready', () => view.loadURL(url));
// 卸载时：view.remove(); bridge.release(lease)
```

主进程在 `will-attach-webview` 里校验 lease/partition 才真正挂载，所以隔离策略与内置侧栏浏览器一致。
**只有 DSH 桌面版可用**，网页版必须在 `globalThis.dshDesktop` 缺失时降级为「在系统浏览器打开」。
参考实现：[Jakcet/dsh-dschat](https://github.com/Jakcet/dsh-dschat)。

## 8. 下一步候选

1. 默认页 / 侧栏收起（需要 spike DSH 的 layout 服务）。
2. 会话卡点击跳转的兜底方案（若 `uiWorkspace` 不可达）。
3. 体重 v2：体脂 / 肌肉 / BMI 人形图（`weight.raw_json` 已经把 40 个字段全存下来了）、体重目标线。
4. ~~**专注卡详情页（1.2）**~~ —— **v1.2 已做**（`lib/focus-detail.js` + `/lifehud/api/focus` + 详情浮层）。剩下的：分类饼图（`meta.aw_classes` 的 16 条正则还没用）、标题 Top、碎片化指数。
5. 专注卡「关掉=真停采」：目前开关只影响展示（Host 仍在采集），要做需要 Client → Host 的通道（比如 `POST /lifehud/api/capture {enabled}`）。
6. 热力日历换指标（当前是本地采集库的每日活跃分钟；token 需自建日表）。
7. 检查更新「自动查/后台查」：现在刻意是手动（用户 2026-11-12 的选择）；若要改成启动自动查或发现新版弹提示，先跟用户确认联网频率。
8. **结构清理**：`index.js` 已在 v1.1.2 拆成 `lib/`（S3）；`idle_seconds` 已作为第三条流落库（P1）。剩下的后续项（检查更新自动查、1.2 空闲强度展示）与「明确不做」的清单在 [`docs/BACKLOG.md`](docs/BACKLOG.md)。
9. **收件箱录入的下一步**（v1.1.8 只做了「标题+备注 → 追加一条」）：① 记完能撤销（现在还得多开 NowTree 删）；② 弹窗里支持选时段/截止日（要真的 UPDATE 行，风险更高，得先跟用户确认）；③ 卡片里直接列出最近几条 inbox 记录（现在是只给计数）。

## 9. 与用户协作的方式

- 用户不是科班出身，**先讲清楚再动手**；术语要给类比。
- 用户偏好：**先讨论取舍，再做**；每一步给出"怎么验收"。
- 不要擅自删除用户数据、不要擅自改产品方向。
- 交付时说明：改了什么、怎么验、还有什么没做。
- **绝不用 PowerShell 的 `Get-Content`/`Set-Content`/`-replace` 改源码文本**（会破坏 UTF-8，本项目已因此两次弄坏 `client.js` 并让 DSH 启动崩溃）。一律用编辑工具或 `write` 重写文件。

## 10. 提交规范

**格式：`<type>[-<scope>]: <一句话>`**（2026-11-07 起启用）

| type | 用途 |
|---|---|
| `feat` | 新增功能模块或核心功能点 |
| `fix` | 修复功能 Bug |
| `docs` | 文档变更 |
| `style` | 代码格式调整（不影响功能逻辑） |
| `refactor` | 代码重构（不新增功能、不修复 Bug） |
| `perf` | 性能优化 |
| `test` | 测试相关 |
| `build` | 构建流程或外部依赖变更 |
| `ci` | 持续集成配置变更 |
| `chore` | 辅助工具或构建流程变更 |
| `revert` | 代码回退 |

- scope 可选，用连字符接在 type 后：`feat-cards:` `fix-layout:` `docs:` `perf-aw:`
- 冒号后一句中文，说清"改了什么"。
- **版本号不写进提交信息**——版本只体现在 git tag 与 Release 标题上。
- 例：`feat: 新增热力日历卡片`、`fix-layout: 图片删除后整行塌陷`、`docs: 补充提交规范`
- 一次提交只做一件事。

### 提交 / 推送流程（用户明确要求）

1. 开发与自测完成后：**本地** `git commit`（按上面的格式），需要发版时再打 tag（`v1.1.0`）。
2. **不要自行 `git push`**。用户在 DSH 页面上验收通过之后，才由用户（或用户点头后）推送。
3. 三处版本号保持一致：`plugin/package.json` 的 `version`、`client.js` 的 `BUILD`、git tag（如 `v1.1.0`）。
4. 交付给用户时必须写清：**改了什么 / 怎么验（具体点哪里、看什么）/ 还有什么没做**。
5. 同一版内来回微调（加刻度 → 换位置 → 悬停 → 调字号…）会产生一串碎 commit，**验收前允许 squash**：
   `git reset --soft <上一个已推送的提交>` → 按「功能 / 测试 / 文档」三类重新 `git commit`，再 `git tag -f` 指回新提交。
   注意：只有在**未 push** 时才能这么干；压完用 `git diff <旧HEAD> HEAD --stat`（应为空）证明内容零变化。

## 11. 只有一个仓库 + 发布前自查

**只有这一个仓库**（`z1lyA/dsh-lifehud`，公开）：开发、提交、推送都在这儿，没有"公开版 / 私有版"两套需要同步。

私人内容**不进任何 git 仓库**，只留本机：

| 类型 | 放哪 | 说明 |
|---|---|---|
| 调研笔记、心智记录、布局原型、写真实作息/体型的文档 | 仓库内的 `notes/`（`.gitignore` 整目录忽略） | 本地可见、和代码放一起；`git status` 不会提示，永远提交不上去 |
| 运行时私人数据（`mi-session.json`、体重库、专注采集库 `capture.db`、设置、倒计时状态 `countdown.json`） | `~/.dsh/lifehud`（仓库外） | 插件自己读写，`.gitignore` 也挡了同名文件 |

所以对本仓库的唯一要求是：**别把上面两类东西 commit 进来**。提交前跑一次：

```bash
node spike/prepublish-check.mjs      # 扫 PII：绝对路径 / 用户名 / 邮箱 / 设备号 / 会话文件
```

必守：

- **绝不提交** `mi-session.json`、`lifehud-weight.db`、`lifehud-settings.json`、`capture.db`、`.env`（`.gitignore` 已挡）；
- 文档里写路径一律用 `%APPDATA%` / `%LOCALAPPDATA%` / `~` / `<仓库>` 这类占位，不写某台机器的绝对路径；
- 代码里的默认值必须是**推导**出来的（`process.env.APPDATA`、`homedir()`），不是写死的；
- 不把任何人的设备号（`blt.3.*`）、账号 id、token 写进代码或文档；
- **commit 身份用 GitHub 匿名邮箱**（noreply），别用真实邮箱：
  `git config user.email "<数字 id>+<用户名>@users.noreply.github.com"`。

> 这个仓库的历史从**一条初始 commit** 开始（2026-11-09 首次公开）：更早的开发历史没有随仓库发布，
> 所以公开的 commit 里不存在旧邮箱、旧路径。

