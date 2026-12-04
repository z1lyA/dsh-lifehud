# dsh-lifehud

> **抬头（LifeHud）** —— 长在 DeepSeek Harness 里的个人工作台：一屏看完今天该干什么、外面什么情况、我昨天停在哪里。

**v1.2.0** · 零依赖 · 单个 DSH 插件 · 只读聚合别人的数据（唯一例外：任务卡的「+」会往 NowTree 的 Inbox 追加一条，见下）

## 装什么、读什么

LifeHud 自己**几乎不产生数据**：只有「专注 / 热力」是它自己采的（本机 Windows API → 自己的 SQLite），其余全是聚合：

| 卡片 | 数据来源 | 读法 |
|---|---|---|
| 当前时段任务 | [NowTree](https://github.com/z1lyA/NowTree) 的 `nowtree.sqlite` | `node:sqlite` 只读打开，按 `time_slot` 过滤；右上角「+」（v1.1.8）会**只追加**一条 Inbox 记录 |
| 天气 | Open-Meteo（无需 key） | 48 小时逐时数据，可跨午夜；取不到时显示上次成功的预报并标清取数时刻，「刷新」会强制重试 |
| 最近会话 | DSH 的 `session_projcache` | 读 json；已删除的会话（无日志目录）不显示 |
| 专注（v1.1.1） | **本机自采集**：`plugin/collector.ps1` 每 2 秒读前台窗口与空闲时间 | 减掉 AFK 区间，按应用聚合最近 24 小时，并显示「连续最长」的一段；**v1.2 起可点开详情**（今天 24 小时节律 / 近 7 天 / 应用 Top 8 / 切换次数） |
| 热力日历 | 同一份本地采集库 `<dataDir>/capture.db` | 当月每日活跃分钟，分位数分档 |
| 倒计时（v1.1.6） | 无外部数据源：状态写 `<dataDir>/countdown.json` | 单个 · 一段时长（≤24 小时）· **计时器在 Host 侧**，到点弹 Windows 系统通知（页面切走也照弹） |
| 体重（v1.1.0） | 小米云 `user/get_user_device_data`（MX80 体脂秤） | 只读拉取，落地到自己的 SQLite 镜像；画最近有数据的 7 个测量日；**v1.2 起可点开详情**（7 / 30 天、体脂率与肌肉率、测量明细；**不再联网**） |
| 记账（v1.2） | 本机 **蜂记账 BeeCount** 的 SQLite（`<beecount>/data/beecount.db`，路径在设置里填） | **只读**打开、**不发任何网络请求**；卡片显示今日支出 + 本月结余 + 近 7 天迷你柱，详情有四块（本期收支 / 分类环 + Top5 / 近 7 天 / 最近 10 笔）与 `↗` 出口。「本月」跟随账本自己的 `month_start_day` |

### 记账卡怎么接蜂记账（v1.2）

蜂记账是「本地 App + 自建服务」的形态：自己起一个容器（镜像 `sunxiao0721/beecount-cloud`），数据落在 `./data/beecount.db`。
LifeHud 不调它的接口、不登录、不同步，**只把这个 SQLite 当只读文件读**：

| 它怎么存 | LifeHud 怎么读 |
|---|---|
| 表 `read_tx_projection`（每笔明细的读模型）+ `ledgers`（账本，含 `month_start_day`）+ `ledger_members`（谁在哪个账本） | 只 `SELECT`，先 `PRAGMA table_info` 校验列；缺列就降级成 `reason: 'schema'`，不抛错 |
| `amount` 是**元**（浮点，不是分） | 直接显示，不再除 100 |
| `tx_type` = `income` / `expense` / `transfer`；`exclude_from_stats=1` 表示"不计入统计" | 只统计前两种，排除标记行；转账不算收支 |
| `happened_at` 存的是 **UTC**（`YYYY-MM-DD HH:MM:SS`，空格分隔） | 按本地日历日分组前先 `datetime(happened_at,'localtime')`，否则跨零点的账会算进前一天（真踩到过） |
| 「本月」从哪天算，跟账本的 `month_start_day`（1–28） | 原样跟随，不硬编码 1 号 |

接线三步：「设置 → 数据源 → 记账数据库」填 `beecount.db` 的绝对路径 → 选主账本（多人共享时默认取你自己的）→ 想关就在「卡片」里关掉，Host 直接不再读库。
**它永远不写这个库**：路径填错、库被占用、库是旧版本，都只会让卡片降级显示（`no-path / missing / schema / locked`），不会动你的账本。

体重卡的取数细节（RC4 签名、会话过期后怎么重新登录）见 [`docs/小米云取数.md`](docs/小米云取数.md)。

「网页对话 ↗」直接调系统浏览器打开（内嵌 webview 会被 DeepSeek 风控判定"环境不安全"）。

## 卡片墙与详情层（v1.2）

- **布局**：12 格栅格，固定 **2 + 3 + 3** —— 第一行天气 / 体重各占一半（两张主卡），底下两行各 3 张等宽，整行铺满没有空洞；行高等分可视高度，**一屏放下 8 张卡**（窗口矮到装不下 170px 才回退成滚动）。断点按**墙的宽度**（容器查询）：≤700 每行 2 张、≤420 单列。**不按内容算尺寸**，所以数据变多也不会把布局撑乱。
- **卡片可点**（专注 / 体重 / 记账）：墙虚化，浮层从**那张卡的左上角**长大；`Esc`、点灰区、右上 × 都能关；**不写 URL、不进浏览器历史**，刷新永远回卡片墙。
- **详情页整页不滚**（体重 / 记账）：只有「测量明细」/「最近 10 笔」自己滚，并带底部淡出，不会把最后一行切在卡片边上。
- 设置重做成四组（外观 / 卡片 / 数据源 / 版本与更新）。可选卡只有**体重 / 任务 / 记账**三张，关掉即从墙里消失；专注、热力、天气、会话、倒计时常开（专注是插件自己采的，不需要外部软件）。
- 详情里的数据都是**只读**的：专注读 `capture.db`，体重读本地镜像库（**不会**因为点开详情去同步小米云），记账读蜂记账的库。

## 专注 / 热力：自己采集，不再需要 ActivityWatch（v1.1.1）

v1.1.0 之前这两张卡读 ActivityWatch 的本地 API，关掉 AW 就没数据。v1.1.1 起改成自己采：

- **采集器** `plugin/collector.ps1`：Windows 自带的 PowerShell 5.1 + 内存里编译的 C# P/Invoke，每 2 秒取「前台窗口的进程名 / 标题」和「键鼠空闲秒数」，`idle ≥ 180s` 记为 `afk`。零安装、不联网、不读其它应用的数据。
- **落库** `<dataDir>/capture.db`，通用模型：`buckets`（哪几条数据流）+ `events`（`data` 列存**原始 JSON**）+ `meta`。连续同应用的心跳会合并成一条带 `duration` 的事件，所以"8 小时都在 VS Code"只占一行，而不是 14,400 行。
- **一次性迁移 AW 历史**：首次启动时把 ActivityWatch 库里**所有 bucket**（窗口 / AFK / stopwatch）和分类规则 `classes` 全量搬进 `capture.db`，之后可以卸载 AW。迁移幂等，只做一次；AW 原库只读、不修改。
- **隐私**：默认保存窗口标题，配置 `storeTitles: false` 就只存应用名；数据只在本机 `dataDir`，不出网、不上传。
- **开关**：v1.2 起这条设置**已删除**——专注卡常开（数据本来就在采，加一个「只影响展示」的开关只会让人以为关了就不采）。不想看这张卡时它也不会消失，这是有意的：它是 LifeHud 唯一自己产的数据。

## 安装

```js
// 在 DSH 里执行（需要 Full access）
plugin_manager({ action: 'install_bundle', target: '<本仓库路径>/plugin' })
```

安装后刷新页面即生效。**改 Host 代码（`plugin/index.js`）需要 `remove_bundle` → `install_bundle` 重新加载；改 Client（`plugin/client.js`）只需刷新页面。**

## 检查更新（v1.1.2）

页面「设置 → 版本与更新」里有一个「检查更新」按钮：点一下才知道远端有没有新版本，**不会自动联网**。

- 数据源：公开仓库 `z1lyA/dsh-lifehud` 的 GitHub Release / Tag（只读）。有 Release 就显示发布页、发布日期与正文，没有就回退到 tags 取最大的 `vX.Y.Z`。
- 只带 `user-agent: dsh-lifehud/<版本>`，不带账号、设备号或 token；Host 只把最近一次结果留在内存里（仅用于失败降级），页面把上次手动查到的结果显示在设置里（localStorage，不发请求）。
- 同时显示 Host 版本与页面资源版本；两者不一致会提示按 `Ctrl+R`，避免「Host 升级了、浏览器还在跑旧代码」的假故障。
- 升级步骤就写在弹窗里：`git pull` → `plugin_manager` remove_bundle → install_bundle → 刷新页面。
- 离线、超时、GitHub 限流、仓库名写错都有中文提示，并保留上一次查到的结果（标 `stale`）。

## 配置

数据源路径写在 `plugin/cordis.patch.yml` 的 `config` 里：

数据源路径**都有默认值**，装完通常一行配置都不用改（想覆盖再改 `plugin/cordis.patch.yml`）：

| 配置项 | 默认值 | 说明 |
|---|---|---|
| `weatherPollMs` | `1800000` | Host 侧天气定时刷新（30 分钟）；`0` 关掉，退回「只有页面请求才取数」 |
| `nowtreeDb` | `%APPDATA%\com.nowtree.app\nowtree.sqlite` | NowTree 的任务库（读；「+」录入时**只追加**） |
| `nowtreeWrite` | `true` | 允许任务卡「+」往 NowTree 的 Inbox 追加记录；设 `false` 就完全不给写 |
| `leveldbDir` | `%LOCALAPPDATA%\com.nowtree.app\EBWebView\Default\Local Storage\leveldb` | NowTree 的早/午/晚分界（只读） |
| `dataDir` | `~/.dsh/lifehud` | LifeHud 自己的可写状态（设置、倒计时、天气缓存、体重镜像库） |
| `weightDb` | `<dataDir>/lifehud-weight.db` | 体重镜像库（只读云、只写本地） |
| `miSession` | `<dataDir>/mi-session.json` | 小米云会话文件，**自己放进去、别提交**（格式见 `docs/小米云取数.md`） |
| `miDid` | 自动发现 | 体脂秤设备号：插件会从账号设备列表里找，不用手填 |
| `weightTtlMs` | `600000` | 体重同步 TTL（10 分钟），手动「刷新」会强制跳过 |
| `captureDb` | `<dataDir>/capture.db` | 专注自采集库（LifeHud 唯一自己写的库） |
| `capturePollSeconds` | `2` | 采样间隔（秒）；想省资源可以调 5 |
| `afkThresholdSeconds` | `180` | 空闲超过这么多秒算「离开」 |
| `storeTitles` | `true` | 是否落库窗口标题；`false` 只存应用名（更隐私） |
| `historyImport` | `'once'` | `'never'` 表示不迁移 ActivityWatch 历史 |
| `historySource` | 自动推导 | ActivityWatch 库路径，正常情况不用填 |
| `updateCheck` | `true` | `false` 完全关掉检查更新（不联网，路由返回 `disabled`） |
| `updateRepo` | `z1lyA/dsh-lifehud` | 检查哪个仓库；fork 时改成自己的 `owner/name` |

天气位置也可以在页面「设置」里点「使用我的位置」自动写入。
体重卡、「记账」两个开关都在「设置 → 卡片」里（存 localStorage）。

**记账那几项不在上面这张表里**：它是「设置 → 数据源」里的 `记账数据库` / `主账本`，页面会把它镜像到 Host 的
`<dataDir>/lifehud-settings.json`（Host 读不到浏览器的 localStorage），所以换机器时从 Host 那侧能把路径拉回来。
其余界面设置（背景、天气小时数、卡片开关、网页对话地址）都只存在 localStorage。

## 安全边界

- 所有 HTTP 路由**只接受 loopback**（`127.0.0.1` / `::1`）——DSH 不会给插件路由加鉴权，这层必须自己做。
- **只读聚合，唯一例外是 NowTree 的 Inbox 录入（v1.1.8）**：DSH 会话 / 小米云 / ActivityWatch / **蜂记账** 全部只读；ActivityWatch 只在**首次迁移**时读一次库文件，运行期零依赖；蜂记账的 `beecount.db` 每次都只在只读连接里 `SELECT`（WAL 允许并发读，打不开就把 `db + -wal + -shm` 拷到临时目录再读，绝不原地写）。任务卡的「+」会往 `nowtree.sqlite` **INSERT 一行**（`status='inbox'`、`category=NULL`、`time_slot='none'`），**从不 UPDATE / DELETE**，也不碰任何已有记录；写入前校验标题/备注长度，失败就整笔放弃（`BEGIN IMMEDIATE` + 回滚），并在页面显示原因。不想要这个能力就把 `nowtreeWrite` 设成 `false`。
- LifeHud 自己的可写状态只在 `dataDir`：设置、倒计时状态 `countdown.json`、天气兜底 `weather-cache.json`、体重镜像库、专注采集库 `capture.db`。
- **专注采集不越界**：只读 Windows 的前台窗口进程名/标题和键鼠空闲时间；不采键鼠具体输入、不采屏幕内容、不采浏览器 URL，也不联网。
- 小米云会话文件**只读**，不进 git、不进日志、不打印明文；不自动登录、不保存小米密码。
- 设备号不写死：插件从账号设备列表里自动发现体脂秤，配置里不需要出现任何人的设备 id。
- 面板里没有任何 `eval`、没有外链脚本、零第三方依赖。

## 目录

```
plugin/        唯一被 DSH 加载的包（index.js = Host 入口，lib/ = Host 实现，client.js = 浏览器，collector.ps1 = 专注采集器）
docs/          ADR（架构决策）+ 小米云取数方法 + BACKLOG（评审里先不做的事，含拆法与验收标准）
spike/         独立探针与验证脚本（不依赖 DSH 也能跑）+ RESULT.md 结论
AGENTS.md      给接手 AI 的协作手册（含所有踩过的坑）
```

## 免责声明

- 小米云那段取数走的是**非公开接口**（从米家插件里逆出来的），不是官方 API，随时可能改或失效；
  仅供**个人备份自己的数据**，用之前想清楚小米的服务条款。项目不提供自动登录、不保存你的密码。
- 其余数据源（NowTree / DSH 会话 / 小米云）默认**只读**，本插件从不改动它们的既有内容；ActivityWatch 只在首次迁移时读一次库文件。唯一的写入是你主动点任务卡「+」时往 NowTree 的 Inbox **追加**一条（可用 `nowtreeWrite: false` 关掉）。

## 已知限制

- 打开 DSH 后**不会自动停在这一页**，也不会自动收起侧边栏——DSH 没有公开对应接口。
- 天气的「一句话」是规则拼接，不是模型生成。
- HUD 快照（任务/天气/会话/专注/热力）现在每 **5 分钟**自动刷新一次（页面隐藏时不拉，回到页面补一次）；体重仍由 Host 每 10 分钟自动同步。
- 专注数据**只在 DSH 运行期间采集**：DSH 关着的时间段没有数据（7×24 采集不做）。
- 空闲强度（`idle_seconds` 四档）从 v1.1.2 起已落库，但页面还没展示（v1.2 也没做）。
- 专注卡**一直采**：1.2 已经把「专注开关」删掉了（数据本来就在采，加一个只影响展示的开关会让人以为关了就不采）。
- **检查更新只在手动点按钮时联网**（这是刻意的：不想让页面加载时替你发请求）；GitHub 未登录限流 60 次/小时，限流时会显示提示并沿用上次结果。插件是 `link:` 安装，所以升级要 `git pull` + 重装，没有「点一下自动更新」。
- 小米云会话过期后要**手动重新登录一次**才能续上（卡片会红字提示，历史数据不丢）——步骤见 [`docs/小米云取数.md`](docs/小米云取数.md)。
- 布局是**固定 2 + 3 + 3 的 12 格栅格**（不是瀑布流、也不按内容自适应）：这个排法是用户逐版对比后拍板的，改之前先看 `AGENTS.md` §7。
- 记账卡**只读主账本**：多人共享账本时不会把别人的账合进来；想看别的账本要在设置里切换「主账本」。
- NowTree 的 Inbox 录入是**直接写它的库**：NowTree 自己的界面可能要切一下页/重开才会显示新记录（它不会监听外部写入）。
- **天气有 Host 侧定时器**（v1.1.10）：即使页面关着，Host 每 30 分钟也会自己去取一次（`weatherPollMs`，设 `0` 关闭），所以「打开就是新的」。页面开着时另有每 5 分钟一次 `/hud`（可见才发），Host 侧 10 分钟内直接复用缓存。取不到时会显示一句「预报已 N 小时没更新」——**只看数据有多旧**，1 小时以内不吭声（十几分钟前的预报照样能用）。
- 「连续最长」扣掉的是**AFK**（≥180 秒没有键鼠输入就算离开）。看视频不属于键鼠输入，所以「看了 30 分钟视频」仍可能只算十几分钟——这是采样口径的固有边界，不是 bug。

## 许可

MIT
