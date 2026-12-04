/**
 * LifeHud — browser half（B 版：苹果风 · 便当盒）
 *
 * 视觉基调参考 apple.com：
 *   纯黑底 / 卡片 #1c1c1e 无边框 / 大圆角 26px / 标题 13px 灰 / 数字超大 / 发丝线分隔
 *
 * 布局：flex 便当盒，两行
 *   行 1（更高）：天气(宽) · 体重(v1.1.0，可关) · 任务
 *   行 2：专注 · 会话 · 倒计时 · 热力
 *
 * 重要：这个包可能被执行不止一次（热装插件后 DSH 的 client-modules 会重复求值），
 * 重复调用 __ModuleLoader__.load 会抛 "duplicate factory registration"，
 * 而 DSH 把插件导入失败视为启动致命错误 → 整个 app 起不来。
 * 所以这里做一个幂等哨兵：只注册一次，后续执行直接返回。
 */
if (!window.__lifehudClientRegistered) {
  window.__lifehudClientRegistered = true;
  window.__ModuleLoader__.load({
    id: 'dsh-lifehud',
    factory: (require) => {
      const React = require('react');
      const h = React.createElement;

      const PANEL_ID = 'lifehud';
      const NS = 'lifehud';
      /** 客户端构建标记：改这里 → 页面上能一眼看出加载的是哪一版。 */
      const BUILD = '1.2.0';
      const HUD_URL = '/lifehud/api/hud';
      const WEIGHT_URL = '/lifehud/api/weight';
      const SETTINGS_URL = '/lifehud/api/settings';
      const SESSION_EXISTS_URL = '/lifehud/api/session-exists';
      const UPDATE_URL = '/lifehud/api/update';
      /** 收件箱录入（v1.1.8）：POST {title, note} → 往 NowTree 的 Inbox 追加一条。 */
      const INBOX_URL = '/lifehud/api/inbox';
      const SETTINGS_KEY = 'lifehud.settings.v1';
      /** 上次「检查更新」的结果（用户只手动查，所以要记住上次查到了什么）。 */
      const UPDATE_STORE_KEY = 'lifehud.update.v1';

      /* ------------------------------------------------------------ 设计令牌 */

      const T = {
        bg: '#000000',
        card: '#1c1c1e',
        cardHover: '#232325',
        line: '#2c2c2e',
        text: '#f5f5f7',
        text2: '#86868b',
        text3: '#5a5a5e',
        accent: '#2997ff',
        radius: 26,
        radiusSm: 12,

        /* ---- v1.2 设计变量（ROADMAP §4）：新代码只许用这几档 ---- */
        fs: { micro: 10.5, small: 12.5, mid: 17, large: 22, xl: 32, hero: 52 },
        sp: { xs: 4, sm: 8, md: 12, lg: 16, xl: 20, xxl: 24 },
        r: { card: 22, pane: 26, sm: 8, pill: 999 },
        hair: 'inset 0 0 0 0.5px rgba(128,128,128,.22)',
        hairHi: 'inset 0 0 0 0.5px rgba(128,128,128,.32)',
        shadow: '0 10px 30px -14px rgba(0,0,0,.35)',
        shadowHi: '0 22px 48px -18px rgba(0,0,0,.45)',
        ease: 'cubic-bezier(.2,.8,.3,1)',
        easePane: 'cubic-bezier(.2,.82,.24,1)',
        /* 灰阶分级（分类环、柱图）：只靠明度表达大小，不用色相（D35） */
        gray: ['rgba(128,128,128,.62)', 'rgba(128,128,128,.48)', 'rgba(128,128,128,.36)', 'rgba(128,128,128,.26)', 'rgba(128,128,128,.18)'],
      };

      /** @type {{at:number,value:object}|null} */
      let hudCache = null;
      const HUD_TTL = 60 * 1000;
      /**
       * 定时自动刷新间隔（5 分钟）。
       * 为什么是 5 分钟：一次 /hud 要开 NowTree 的库、扫会话文件、算热力，
       * 30 秒一次等于让后台一直干活、笔记本风扇都听得见；5 分钟够让人「抬头看见变化」，
       * 真着急的时候还有工具条上的「刷新」按钮。
       */
      const HUD_REFRESH_MS = 5 * 60 * 1000;
      let prefetch = null;
      /** 任何 `/hud` 在飞的数量（含 force）。定时器只认它——否则手动刷新在飞时又会被拉一次。 */
      let hudInFlight = 0;
      /** 请求序号：强制刷新取代先前在飞的普通请求时，旧响应不许回写 hudCache。 */
      let hudSeq = 0;

      /**
       * @param {boolean} [force] 用户自己点了「刷新」→ 带 ?force=1，
       *   Host 侧天气跳过 10 分钟 TTL **和失败冷却**（v1.1.8）。不带 force 时行为与旧版一致。
       */
      function fetchHud(force = false) {
        if (!force && prefetch) return prefetch;
        const seq = ++hudSeq;
        hudInFlight += 1;
        const request = fetch(force ? `${HUD_URL}?force=1` : HUD_URL, { headers: { accept: 'application/json' } })
          .then((res) => {
            if (!res.ok) throw new Error(`HTTP ${res.status}`);
            return res.json();
          })
          .then((data) => {
            if (seq === hudSeq) hudCache = { at: Date.now(), value: data };
            return data;
          })
          .catch(() => null)
          .finally(() => {
            hudInFlight = Math.max(0, hudInFlight - 1);
            if (prefetch === request) prefetch = null;
          });
        if (!force) prefetch = request;
        return request;
      }

      function defaultSettings() {
        return {
          background: 'none',
          gradient: 'aurora',
          solidColor: '#000000',
          bgImage: '',
          weatherHours: 8,
          chatUrl: 'https://chat.deepseek.com/',
          /**
           * 卡片开关（v1.2 / D39）：只有这三张可选。
           * 专注、热力、天气、会话、倒计时常开 —— 专注是插件自己采的，不需要外部软件。
           * 老版本里的 `weightCard` / `focusCapture` 不再读取：focusCapture 整条删除，
           * weightCard 改名 weightOn（readSettings 会把它丢掉）。
           */
          weightOn: true,
          tasksOn: true,
          booksOn: true,
          /** 蜂记账的库路径（留空 = 不读；卡片显示「读不到记账数据」，不报错）。 */
          booksDbPath: '',
          /** 主账本 id（留空 = 取第一个 owner 账本）。 */
          booksLedgerId: '',
          /** 记账详情右上角 ↗ 的去处。 */
          booksUrl: 'http://localhost:8869/app/overview',
        };
      }

      /** 记账 ↗ 的目标地址（设置里可改，留空回落到默认）。 */
      function booksUrlOf(settings) {
        return String(settings?.booksUrl ?? '') || 'http://localhost:8869/app/overview';
      }

      /** 体重卡开关（老字段叫 weightCard，v1.2 改名 weightOn；两个都认，删了也不出错）。 */
      function weightOnOf(settings) {
        if (!settings) return true;
        if (settings.weightOn === false) return false;
        if (settings.weightOn === true) return true;
        return settings.weightCard !== false;
      }

      /**
       * 记账/任务这几项 Host 也要知道（要读库、要在 /hud 里下发），
       * 所以改动时把它们镜像到 Host 的 lifehud-settings.json。
       * 其余纯前端设置（背景、小时数…）仍只留 localStorage。
       * 带去重：输入框每敲一个字都会走 onChange，不能每次都写一次文件。
       * `omitEmptyPath`：**首次挂载**时不把「空的库路径」推过去——localStorage 里没有这个键时，
       * 推一个空串会把 Host 上已经配好的路径抹掉（用户会看到「明明配过，刷新后又读不到」）。
       * 用户主动清空输入框是另一回事（走 onChange，照常推空串）。
       */
      let lastHostSettings = '';
      function syncHostSettings(value, options = {}) {
        const patch = {
          booksDbPath: String(value.booksDbPath ?? ''),
          booksLedgerId: String(value.booksLedgerId ?? ''),
          booksOn: value.booksOn !== false,
          tasksOn: value.tasksOn !== false,
        };
        if (options.omitEmptyPath && !patch.booksDbPath) delete patch.booksDbPath;
        const signature = JSON.stringify(patch);
        if (signature === lastHostSettings) return Promise.resolve(null);
        lastHostSettings = signature;
        return fetch(SETTINGS_URL, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ settings: patch }),
        }).catch(() => null);
      }

      function readSettings() {
        try {
          const raw = localStorage.getItem(SETTINGS_KEY);
          if (raw) return { ...defaultSettings(), ...JSON.parse(raw) };
        } catch { /* ignore */ }
        return defaultSettings();
      }

      function writeSettings(value) {
        try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(value)); } catch { /* ignore */ }
      }

      /* ---------------------------------------------------- 检查更新（手动） */

      /**
       * 上次「检查更新」的结果。用户明确选了「只在设置里手动点」，
       * 所以页面加载**不**请求 /update；这里只是让下次打开设置还能看到上次查到什么。
       * 快照里带着当时的 Host 版本：插件升级过（版本变了）就作废，避免拿旧结论误导。
       * @returns {object|null}
       */
      function readUpdateSnapshot() {
        try {
          const raw = localStorage.getItem(UPDATE_STORE_KEY);
          if (!raw) return null;
          const snapshot = JSON.parse(raw);
          if (!snapshot || typeof snapshot !== 'object' || snapshot.current !== BUILD) return null;
          return snapshot;
        } catch { return null; }
      }

      /** @param {object|null} snapshot */
      function writeUpdateSnapshot(snapshot) {
        try {
          if (!snapshot || snapshot.ok === false) return;
          localStorage.setItem(UPDATE_STORE_KEY, JSON.stringify(snapshot));
        } catch { /* ignore */ }
      }

      /** Host 只给 reason 码，中文翻译放页面（Host 不做 i18n）。 */
      function updateReasonText(reason) {
        const map = {
          disabled: 'Host 配置里关了更新检查（updateCheck: false）',
          'no-fetch': '当前 Node 没有 fetch，无法检查',
          network: '连不上 GitHub（可能离线，或被网络策略挡住）',
          timeout: 'GitHub 8 秒没响应，稍后再试',
          'rate-limited': 'GitHub 限流了（未登录每小时 60 次），过一会儿再试',
          'not-found': '仓库或发布页不存在（updateRepo 配错了？）',
          'bad-payload': 'GitHub 返回的内容看不懂',
          'bad-repo': 'updateRepo 格式不对（要 owner/name）',
          'no-tags': '远端还没有可识别的版本号',
        };
        return map[reason] ?? `检查失败（${reason || '未知原因'}）`;
      }

      /**
       * 设置里那行状态文案。优先级：失败 → 有新版 → 本地更新 → 已是最新 → 没查过。
       * @param {object|null} u
       * @returns {string}
       */
      function updateStatusText(u) {
        if (!u) return '未检查（点下面按钮查一次，只有手动点才会联网）';
        if (u.reason === 'disabled') return updateReasonText('disabled');
        if (!u.current) return '读不到本地版本（plugin/package.json 缺失或损坏）';
        if (u.stale && u.reason) {
          const tail = u.latest ? `；缓存里最新 v${u.latest}` : '';
          return `${updateReasonText(u.reason)}${tail}`;
        }
        if (u.hasUpdate) {
          const when = u.publishedAt ? `，${new Date(u.publishedAt).toLocaleDateString('zh-CN')} 发布` : '';
          return `发现新版本 v${u.latest}${when}（当前 v${u.current}）`;
        }
        if (u.ahead) return `本地 v${u.current} 比远端新（这个版本还没发布）`;
        if (u.latest) return `已是最新 v${u.latest}`;
        return updateReasonText(u.reason || 'no-tags');
      }

      /** @param {object|null} u @returns {string} */
      function updateCheckedText(u) {
        if (!u?.checkedAt) return '还没成功检查过';
        const ms = Date.parse(u.checkedAt);
        if (!Number.isFinite(ms)) return '上次检查时间未知';
        return `上次成功检查：${relTime(ms)}`;
      }

      function backgroundStyle(s) {
        const gradients = {
          aurora: 'linear-gradient(135deg, rgba(41,64,92,0.30) 0%, rgba(0,0,0,0) 55%, rgba(78,52,92,0.22) 100%)',
          dusk: 'linear-gradient(160deg, rgba(92,54,54,0.28) 0%, rgba(0,0,0,0) 60%, rgba(46,40,70,0.26) 100%)',
          forest: 'linear-gradient(150deg, rgba(30,68,56,0.26) 0%, rgba(0,0,0,0) 60%, rgba(40,58,42,0.22) 100%)',
        };
        if (s.background === 'gradient') return { background: gradients[s.gradient] ?? gradients.aurora };
        if (s.background === 'solid') return { background: s.solidColor };
        if (s.background === 'image' && s.bgImage) {
          return { backgroundImage: `url(${s.bgImage})`, backgroundSize: 'cover', backgroundPosition: 'center' };
        }
        return {};
      }

      function relTime(ms) {
        if (!ms) return '';
        const min = Math.round((Date.now() - ms) / 60000);
        if (min < 1) return '刚刚';
        if (min < 60) return `${min} 分钟前`;
        const hours = Math.round(min / 60);
        if (hours < 24) return `${hours} 小时前`;
        const days = Math.round(hours / 24);
        if (days === 1) return '昨天';
        if (days < 30) return `${days} 天前`;
        return new Date(ms).toLocaleDateString('zh-CN', { month: 'numeric', day: 'numeric' });
      }

      function fmtDuration(minutes) {
        const total = Math.round(minutes);
        const hours = Math.floor(total / 60);
        const mins = total % 60;
        if (hours <= 0) return `${mins} 分钟`;
        if (mins === 0) return `${hours} 小时`;
        return `${hours} 小时 ${mins} 分`;
      }

      /** 'YYYY-MM-DD' → '11/3'（日期标签用，不本地化，纯数字最短）。 */
      function fmtMonthDay(date) {
        const m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(String(date ?? ''));
        if (!m) return String(date ?? '');
        return `${Number(m[2])}/${Number(m[3])}`;
      }

      /** 天气备注在 1 小时以内不吭声：预报本来就是按小时用的，报一次只会让人对提示脱敏。 */
      const WEATHER_QUIET_MS = 60 * 60 * 1000;
      /** 超过一天就换一种说法（带上日期，并提亮颜色）。 */
      const WEATHER_OLD_MS = 24 * 60 * 60 * 1000;

      /**
       * 天气卡那句时效备注——纯函数，方便静态审查（照 `updateStatusText()` 的先例）。
       *
       * 语义：只看**数据有多旧**，不看"上次取数成没成"。失败信息只进 tooltip：
       * 它解释"为什么旧"，不该自己变成一句主文案（以前一失败就报警，10 分钟也报）。
       * @param {{cachedAt?:number, failedAt?:number, now?:number}} input
       * @returns {{text:string,title:string,warn:boolean}|null} 不需要提示时返回 null
       */
      function weatherNoteOf({ cachedAt, failedAt, now = Date.now() } = {}) {
        if (!cachedAt) return null; // 完全没有缓存：卡片自己的空态已经说了「天气取不到」
        const age = Math.max(0, now - cachedAt);
        if (age < WEATHER_QUIET_MS) return null; // 1 小时以内：安静
        const failed = failedAt
          ? `最近一次取数没成功：${hhmm(failedAt)}`
          : '最近没有失败记录（可能这段时间页面没打开过）';
        const title = `${failed}；工具条「刷新」可强制重取`;
        if (age < WEATHER_OLD_MS) {
          return { text: `预报已 ${Math.floor(age / 3600000)} 小时没更新 · 取自 ${hhmm(cachedAt)}`, title, warn: false };
        }
        const date = new Date(cachedAt);
        return {
          text: `预报是 ${Math.floor(age / 86400000)} 天前的 · 取自 ${date.getMonth() + 1}/${date.getDate()} ${hhmm(cachedAt)}`,
          title,
          warn: true,
        };
      }

      function useHud() {
        const [state, setState] = React.useState({
          loading: !hudCache, data: hudCache?.value ?? null, error: null,
        });
        const [tick, setTick] = React.useState(0);
        // 这次 tick 要不要强制刷新（工具条「刷新」按钮 = true）。
        const forceRef = React.useRef(false);
        React.useEffect(() => {
          const force = forceRef.current;
          forceRef.current = false;
          if (!force && tick === 0 && hudCache && Date.now() - hudCache.at < HUD_TTL) return undefined;
          let alive = true;
          prefetch = null;
          fetchHud(force).then((data) => {
            if (!alive) return;
            if (data) setState({ loading: false, data, error: null });
            else setState({ loading: false, data: hudCache?.value ?? null, error: '请求失败' });
          });
          return () => { alive = false; };
        }, [tick]);

        /**
         * 定时 + 回页自动刷新（v1.1.1）。
         * 以前只有体重卡有后台同步，其余卡片不点「刷新」就一直停在打开页面那一刻的快照上，
         * 天气、任务、会话都可能是几小时前的。这里补上「自己会变」。
         *
         * 刻意做成"安静"的刷新，三道护栏（避免和首屏 prefetch、手动刷新打架）：
         *   1. 页面不可见（切到别的窗口/标签）时一个请求都不发，回来再补；
         *   2. 已经有请求在飞（`prefetch` 非空）就跳过——fetchHud 本身是单飞的，
         *      再调也只是拿回同一个 Promise，这里先挡一道免得重复 setState；
         *   3. 缓存还新鲜（< HUD_TTL）就跳过，避免「刚刷新完定时器紧接着又刷一次」。
         * 失败也不弹错：保留上一次的数据，等下一个周期再试（不要每 5 分钟红条一次）。
         */
        React.useEffect(() => {
          let alive = true;
          const refreshQuietly = () => {
            if (!alive || document.hidden) return;
            // 只要有请求在飞（普通或手动刷新）就跳过：force 不登记 prefetch，
            // 以前这里会判空通过、再起一次 /hud（v1.1.10 修）。
            if (hudInFlight > 0) return;
            if (hudCache && Date.now() - hudCache.at < HUD_TTL) return;
            fetchHud().then((data) => {
              if (!alive || !data) return;
              setState({ loading: false, data, error: null });
            });
          };
          const timer = setInterval(refreshQuietly, HUD_REFRESH_MS);
          // 回到页面时补一次：隐藏期间定时器被浏览器降频，这次才是真正的"回页即新"
          const onVisibility = () => { if (!document.hidden) refreshQuietly(); };
          document.addEventListener('visibilitychange', onVisibility);
          // 卸载（离开 LifeHud 页）必须停掉定时器与监听，否则组件没了还在偷偷请求
          return () => {
            alive = false;
            clearInterval(timer);
            document.removeEventListener('visibilitychange', onVisibility);
          };
        }, []);

        return {
          ...state,
          // force=true：连 Host 侧的天气冷却也跳过（工具条「刷新」用），
          // 免得「点了刷新还是那句取不到」——那正是 v1.1.8 要修的体感。
          reload: (force) => {
            forceRef.current = Boolean(force);
            setTick((v) => v + 1);
          },
        };
      }

      /* -------------------------------------------------------------- 体重数据 */

      /** @type {{at:number,value:object}|null} */
      let weightCache = null;
      let weightPrefetch = null;
      /** 请求序号：强制刷新后，先前在飞的旧响应作废（只影响缓存写入与返回值的取舍）。 */
      let weightSeq = 0;
      const WEIGHT_TTL = 60 * 1000;

      /**
       * 体重取数：与 fetchHud 同范式（单飞 + 内存缓存 + 失败返回 null）。
       * force=true 时打 ?force=1 跳过 Host 的 10 分钟云缓存，并且不复用/不参与普通单飞。
       */
      function fetchWeight(force) {
        if (!force && weightPrefetch) return weightPrefetch;
        const seq = ++weightSeq;
        const request = fetch(force ? `${WEIGHT_URL}?force=1` : WEIGHT_URL, { headers: { accept: 'application/json' } })
          .then((res) => {
            if (!res.ok) throw new Error(`HTTP ${res.status}`);
            return res.json();
          })
          .then((data) => {
            if (!force) weightPrefetch = null;
            // 被更新的请求取代 → 丢弃这次结果，避免旧数据回写缓存
            if (seq !== weightSeq) return null;
            if (!data || data.ok === false) return null;
            weightCache = { at: Date.now(), value: data };
            return data;
          })
          .catch(() => {
            if (!force) weightPrefetch = null;
            return null;
          });
        if (!force) weightPrefetch = request;
        return request;
      }

      /** 同 useHud：tick 重取；reload(true) = 强制打云（刷新按钮走这条路）。 */
      function useWeight(enabled) {
        const [state, setState] = React.useState({
          loading: !weightCache, data: weightCache?.value ?? null, error: null,
        });
        const [tick, setTick] = React.useState(0);
        const forceRef = React.useRef(false);
        React.useEffect(() => {
          if (!enabled) return undefined;
          const force = forceRef.current;
          forceRef.current = false;
          // 首次挂载且缓存仍新鲜 → 直接用缓存（模块 apply 里已经预取过一次）
          if (!force && tick === 0 && weightCache && Date.now() - weightCache.at < WEIGHT_TTL) {
            setState({ loading: false, data: weightCache.value, error: null });
            return undefined;
          }
          let alive = true;
          fetchWeight(force).then((data) => {
            if (!alive) return;
            if (data) setState({ loading: false, data, error: null });
            else setState({ loading: false, data: weightCache?.value ?? null, error: '请求失败' });
          });
          return () => { alive = false; };
        }, [tick, enabled]);
        return { ...state, reload: (force) => { forceRef.current = Boolean(force); setTick((v) => v + 1); } };
      }

      /* ---------------------------------------------------------------- 样式 */

      const S = {
        page: {
          padding: '22px 30px 24px', color: T.text,
          height: '100%', boxSizing: 'border-box',
          display: 'flex', flexDirection: 'column', overflow: 'hidden',
        },
        header: { display: 'flex', alignItems: 'flex-end', justifyContent: 'space-between', marginBottom: 14, gap: 16, flex: 'none' },
        brand: { fontSize: 22, fontWeight: 600, letterSpacing: '-0.02em', color: T.text },
        headRight: { display: 'flex', alignItems: 'center', gap: 14 },
        clockTime: { fontSize: 22, fontWeight: 600, fontVariantNumeric: 'tabular-nums', textAlign: 'right', lineHeight: 1.1, letterSpacing: '-0.01em' },
        clockDate: { fontSize: 12, color: T.text2, textAlign: 'right', marginTop: 3 },
        toolbar: { display: 'flex', alignItems: 'center', gap: 18, marginBottom: 18, flex: 'none' },
        tab: {
          fontSize: 13, padding: '4px 2px', background: 'none', border: 'none',
          color: T.text2, cursor: 'pointer',
        },
        tabActive: { color: T.text, fontWeight: 600 },
        card: {
          background: T.card, borderRadius: T.r.card,
          padding: '14px 16px', boxSizing: 'border-box',
          display: 'flex', flexDirection: 'column',
          flex: '1 1 auto', minHeight: 0, overflow: 'hidden',
        },
        cardTitle: { fontSize: 12.5, color: T.text2, marginBottom: 8, flex: 'none' },
        item: { display: 'flex', alignItems: 'center', gap: 8, fontSize: 13.5, color: T.text, lineHeight: 1.35 },
        dim: { color: T.text3, fontSize: 11.5 },
        more: { fontSize: 11.5, color: T.text2, textAlign: 'right', marginTop: 4, flex: 'none' },
        empty: { fontSize: 13, color: T.text3, padding: '4px 0' },
        err: { fontSize: 13, color: '#ff453a', marginBottom: 10, flex: 'none' },
        btn: {
          fontSize: 12.5, color: T.text2, background: 'none',
          border: 'none', padding: '2px 0', cursor: 'pointer',
        },
        toast: {
          position: 'fixed', left: '50%', bottom: 36, transform: 'translateX(-50%)',
          zIndex: 10000, padding: '12px 20px', borderRadius: 14, fontSize: 14,
          background: 'rgba(28,28,30,0.96)', color: T.text,
          border: '1px solid rgba(255,255,255,0.12)', boxShadow: '0 10px 30px rgba(0,0,0,0.45)',
          maxWidth: '70vw', textAlign: 'center', backdropFilter: 'blur(20px)',
        },
      };

      const CSS = [
        '@keyframes lifehud-spin{to{transform:rotate(360deg)}}',
        '@keyframes lifehud-toast{from{opacity:0;transform:translate(-50%,10px)}to{opacity:1;transform:translate(-50%,0)}}',

        /* ---------------- 卡片墙（v1.2）：12 格栅格 + 行高均分（一屏塞满） ----------------
         * 宽屏（墙 ≥1200）：8 张卡一样大，4×2 —— 节奏最整齐；
         * 窄一点：退回「2 大 + 3 + 3」（天气/体重各半，底下两行各三张）。
         * 行高用 minmax(170px,1fr) + align-content:stretch：把可视高度均分，不出现滚动条；
         * 窗口矮到装不下 170 的地板时才回退成滚动。
         * 容器查询的锚必须是墙**外面**那一层（@container 只能作用于容器的后代）。 */
        '.lh-wall-box{container-type:inline-size;display:flex;flex-direction:column;flex:1 1 auto;min-height:0}',
        '.lh-wall{display:grid;grid-template-columns:repeat(12,minmax(0,1fr));gap:12px;' +
          'grid-auto-flow:row dense;grid-auto-rows:minmax(170px,1fr);align-content:stretch;' +
          'flex:1 1 auto;min-height:0;width:100%;padding:2px;overflow:auto;overscroll-behavior:contain}',
        /* 卡片：外壳只负责圆角/描边/hover。内部一律 flex 纵向流 —— block 会让换行内容的
           max-content 被低估，行高不够就从底下把内容裁掉。 */
        '.lh-cell{position:relative;display:flex;flex-direction:column;min-height:170px;' +
          'border-radius:22px;overflow:hidden;cursor:pointer;' +
          'box-shadow:inset 0 0 0 0.5px rgba(128,128,128,.22),0 10px 30px -14px rgba(0,0,0,.35);' +
          'transition:transform .2s cubic-bezier(.2,.8,.3,1),box-shadow .2s cubic-bezier(.2,.8,.3,1)}',
        /* 卡片占格：墙 ≥1000 就用 4×2（8 张一样大）；
           更窄才退回「2 大 + 3 + 3」。
           阈值按 **CSS 像素**算：1920 屏 + 125% 缩放的墙只有 ~1096px，
           所以别写成 1200（那样 4×2 永远不会生效）。 */
        '.lh-cell.u3{grid-column:span 4}',
        '.lh-cell.u3:nth-child(1),.lh-cell.u3:nth-child(2){grid-column:span 6}',
        '@container (min-width:1000px){' +
          '.lh-cell.u3,.lh-cell.u3:nth-child(1),.lh-cell.u3:nth-child(2){grid-column:span 3}}',
        /* 窄屏：12 格 → 6 格（每行 2 张），前两张占满 */
        '@container (max-width:700px){.lh-wall{grid-template-columns:repeat(6,minmax(0,1fr))}' +
          '.lh-cell.u3,.lh-cell.u3:nth-child(1),.lh-cell.u3:nth-child(2){grid-column:span 3}' +
          '.lh-cell.u3:nth-child(1),.lh-cell.u3:nth-child(2){grid-column:span 6}}',
        '@container (max-width:420px){.lh-wall{grid-template-columns:1fr}' +
          '.lh-cell,.lh-cell.u3,.lh-cell.u3:nth-child(1),.lh-cell.u3:nth-child(2){grid-column:1/-1 !important;grid-row:auto !important}}',
        '@media (hover:hover) and (pointer:fine){' +
          '.lh-cell:hover{transform:translateY(-3px);' +
          'box-shadow:inset 0 0 0 0.5px rgba(128,128,128,.32),0 22px 48px -18px rgba(0,0,0,.45)}}',
        '.lh-cell:focus-visible{outline:2px solid currentColor;outline-offset:2px}',
        '@media (prefers-reduced-motion:reduce){.lh-cell{transition:none}}',
        /* 卡片内的行距/字号比详情层紧一档（一屏要塞 8 张） */
        '.lh-card-head{display:flex;align-items:center;justify-content:space-between;gap:10px;' +
          'font-size:12.5px;color:#86868b;margin-bottom:8px;flex:none}',
        '.lh-more{font-size:11.5px;color:#86868b;text-align:right;margin-top:4px;' +
          'white-space:nowrap;overflow:hidden;text-overflow:ellipsis;flex:none}',
        '.lh-item{display:flex;align-items:center;gap:8px;font-size:13.5px;line-height:1.35;padding:3px 0;color:#f5f5f7}',

        /* ---------------- 详情层（v1.2）：墙虚化 + 从源卡左上角等比长大 ---------------- */
        '.lh-layer{position:fixed;inset:0;z-index:60;display:flex;align-items:center;justify-content:center;' +
          'background:rgba(0,0,0,.18);animation:lh-fade .2s ease both}',
        '.lh-pane{display:flex;flex-direction:column;width:75%;max-width:1180px;height:82%;max-height:900px;' +
          'background:#1c1c1e;border-radius:26px;overflow:hidden;' +
          'box-shadow:inset 0 0 0 0.5px rgba(128,128,128,.26),0 30px 70px -24px rgba(0,0,0,.55);' +
          'transform-origin:top left;animation:lh-grow .36s cubic-bezier(.2,.82,.24,1) both}',
        '.lh-pane-head{display:flex;align-items:center;justify-content:space-between;padding:16px 20px 4px;flex:none}',
        '.lh-pane-title{font-size:17px;font-weight:600;letter-spacing:-.01em}',
        '.lh-pane-x{width:28px;height:28px;border:0;border-radius:8px;background:transparent;color:inherit;' +
          'font-size:17px;line-height:1;cursor:pointer;opacity:.55}',
        '.lh-pane-x:hover{opacity:1;background:rgba(128,128,128,.14)}',
        '.lh-pane-body{flex:1;min-height:0;overflow:auto;overscroll-behavior:contain;scrollbar-gutter:stable;' +
          'padding:6px 20px 22px}',
        '.lh-wall.is-blurred{filter:blur(9px) saturate(.85);opacity:.45;transform:scale(.985);pointer-events:none}',
        '@keyframes lh-fade{from{opacity:0}to{opacity:1}}',
        '@keyframes lh-grow{from{opacity:.3;border-radius:22px;' +
          'transform:translate3d(var(--lh-dx,0px),var(--lh-dy,0px),0) scale(var(--lh-sc,.8))}' +
          'to{opacity:1;border-radius:26px;transform:none}}',
        '@media (prefers-reduced-motion:reduce){.lh-layer,.lh-pane{animation:none}}',

        /* 详情层内的通用件 */
        '.lh-pane-body.fixed{overflow:hidden;display:flex;flex-direction:column}',
        /* 滚动区底部淡出：最后一行不会被"齐根切断"，也提示下面还有内容 */
        '.lh-scroll-y{flex:1 1 auto;min-height:0;overflow:auto;overscroll-behavior:contain;' +
          'padding-right:6px;padding-bottom:10px;' +
          '-webkit-mask-image:linear-gradient(to bottom,#000 calc(100% - 16px),transparent);' +
          'mask-image:linear-gradient(to bottom,#000 calc(100% - 16px),transparent)}',
        '.lh-cols{display:flex;gap:20px;align-items:stretch}',
        '.lh-cols > .lh-d-block{margin-top:0}',
        '.lh-seg{display:inline-flex;gap:4px;padding:3px;border-radius:999px;background:rgba(0,0,0,.28);flex:none}',
        '.lh-seg button{border:0;background:none;color:#86868b;font-family:inherit;font-size:12.5px;' +
          'padding:5px 12px;border-radius:999px;cursor:pointer}',
        '.lh-seg button.on{background:rgba(128,128,128,.26);color:#f5f5f7;font-weight:600}',
        '.lh-d-sum{font-size:12.5px;color:#86868b;margin:14px 0 10px}',
        '.lh-d-block{margin-top:16px}',
        '.lh-d-title{font-size:12.5px;color:#86868b;letter-spacing:.02em;margin-bottom:10px}',
        '.lh-rhythm{display:flex;align-items:flex-end;gap:3px;height:84px}',
        '.lh-rhythm i{flex:1;min-width:0;background:currentColor;opacity:.55;border-radius:3px 3px 0 0}',
        '.lh-rhythm-axis{display:flex;justify-content:space-between;margin-top:6px;font-size:12.5px;color:#86868b}',
        '.lh-app{display:flex;align-items:center;gap:12px;padding:5px 0}',
        '.lh-app .n{width:132px;flex:none;font-size:14px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
        '.lh-app .track{flex:1;height:6px;border-radius:3px;background:#2c2c2e;overflow:hidden}',
        '.lh-app .fill{height:100%;border-radius:3px;background:currentColor;opacity:.8}',
        '.lh-app .d{width:76px;flex:none;text-align:right;font-size:12.5px;color:#86868b}',
        '.lh-app .p{width:44px;flex:none;text-align:right;font-size:12.5px;color:#86868b}',
        '.lh-foot-line{display:flex;gap:24px;font-size:12.5px;color:#86868b;margin-top:16px}',
        '.lh-foot-line b{color:#f5f5f7;font-weight:600;font-size:17px}',
        '.lh-big{display:flex;align-items:baseline;gap:8px;margin:14px 0 10px}',
        '.lh-big .v{font-size:32px;font-weight:600;letter-spacing:-.03em;line-height:1}',
        '.lh-big .u{font-size:12.5px;color:#86868b}',
        '.lh-big .d{margin-left:auto;font-size:12.5px;color:#86868b}',
        '.lh-comp{display:grid;grid-template-columns:1fr 1fr;gap:20px;margin-top:10px}',
        '.lh-comp .k{font-size:12.5px;color:#86868b}',
        '.lh-comp .v{font-size:17px;font-weight:600;margin-top:2px}',
        '.lh-comp svg{width:100%;height:48px;margin-top:6px;display:block;overflow:visible}',
        '.lh-table{width:100%;border-collapse:collapse}',
        '.lh-table th{text-align:right;font-weight:400;font-size:12.5px;color:#86868b;padding:0 0 6px;' +
          'border-bottom:1px solid #2c2c2e;position:sticky;top:0;background:#1c1c1e;z-index:1}',
        '.lh-table th:first-child,.lh-table td:first-child{text-align:left}',
        '.lh-table td{height:28px;text-align:right;font-size:12.5px;color:#86868b;' +
          'border-bottom:1px solid rgba(128,128,128,.12)}',
        '.lh-table td.w{color:#f5f5f7}',
        '.lh-table-wrap{display:flex;align-items:stretch;gap:16px;min-height:0}',
        '.lh-table-wrap .lh-table{flex:1;min-width:0}',
        '.lh-kpi{display:flex;gap:24px;margin-top:14px;flex-wrap:wrap;flex:none}',
        '.lh-kpi .k{font-size:12.5px;color:#86868b}',
        '.lh-kpi .v{font-size:17px;font-weight:600;margin-top:2px}',
        '.lh-donut-wrap{display:flex;align-items:center;gap:16px;flex-wrap:nowrap}',
        '.lh-donut{width:116px;height:116px;flex:none}',
        '.lh-cats{flex:1;min-width:0}',
        '.lh-cat{display:flex;align-items:center;gap:8px;padding:4px 0;font-size:12.5px}',
        '.lh-cat .sw{width:8px;height:8px;border-radius:2px;flex:none}',
        '.lh-cat .n{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:#f5f5f7}',
        '.lh-cat .p{width:30px;flex:none;text-align:right;color:#86868b}',
        '.lh-cat .a{width:62px;flex:none;text-align:right;color:#86868b}',
        '.lh-week{display:flex;align-items:flex-end;gap:12px;height:132px}',
        '.lh-week .b{flex:1;display:flex;flex-direction:column;justify-content:flex-end;align-items:center;' +
          'gap:8px;height:100%}',
        '.lh-week .b i{display:block;width:100%;border-radius:4px 4px 0 0;background:currentColor;opacity:.28}',
        '.lh-week .b.today i{opacity:.55}',
        '.lh-week .b span{font-size:12.5px;color:#86868b}',
        '.lh-ledger{display:flex;align-items:center;gap:12px;padding:7px 0;font-size:14px;' +
          'border-bottom:1px solid rgba(128,128,128,.12)}',
        '.lh-ledger .n{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
        '.lh-ledger .c{font-size:12.5px;color:#86868b}',
        '.lh-ledger .a{width:84px;text-align:right;font-size:12.5px;color:#86868b}',
        '.lh-loading-line{height:1px;background:currentColor;opacity:.4;transform-origin:left;' +
          'animation:lh-load 1.1s ease-in-out infinite}',
        '@keyframes lh-load{0%{transform:scaleX(.05)}50%{transform:scaleX(.7)}100%{transform:scaleX(.05)}}',

        // 热力：7×5 的格子保持近似正方形（宽格子会变成"色块条"），整体居中
        '.lh-heat{display:grid;grid-template-columns:repeat(7,minmax(0,1fr));grid-template-rows:repeat(5,minmax(0,1fr));' +
          'gap:4px;height:100%;aspect-ratio:7/5;width:auto;max-width:100%;margin:0 auto;align-self:center}',
        '.lh-heat-cell{border-radius:6px;background:currentColor;min-height:6px}',
        // 倒计时卡：键帽（预设按钮）的手感 + 到点那一下的轻微脉冲
        '@keyframes lifehud-cd-pop{0%{transform:scale(1)}45%{transform:scale(1.035)}100%{transform:scale(1)}}',
        '.lh-cd-key{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:2px;',
        'border:none;border-radius:12px;background:rgba(128,128,128,.13);color:currentColor;cursor:pointer;',
        'padding:4px 0;transition:background .15s ease,transform .12s ease}',
        '.lh-cd-key:hover{background:rgba(128,128,128,.22)}',
        '.lh-cd-key:active{transform:scale(.96)}',
        '.lh-cd-key:disabled{opacity:.45;cursor:default}',
        '.lh-cd-key strong{font-size:16px;font-weight:600;line-height:1;letter-spacing:-.02em;font-variant-numeric:tabular-nums}',
        '.lh-cd-key span{font-size:10px;opacity:.55;letter-spacing:.02em}',
        '.lh-cd-link{border:none;background:none;color:currentColor;opacity:.55;font-size:12px;cursor:pointer;padding:4px 2px;transition:opacity .15s ease}',
        '.lh-cd-link:hover{opacity:.9}',
        '.lh-cd-link:disabled{opacity:.3;cursor:default}',
        '.lh-cd-pop{animation:lifehud-cd-pop .7s ease-out 2}',
        // 预设键帽铺满可用高度（否则卡片高时中间会空一大块）
        '.lh-cd-grid{flex:1 1 auto;min-height:0;display:grid;grid-template-columns:1fr 1fr;grid-auto-rows:minmax(0,1fr);gap:8px}',
        // 数字块在剩余空间里垂直居中（卡片高时不再顶在上沿）
        '.lh-cd-stage{flex:1 1 auto;min-height:0;display:flex;flex-direction:column;justify-content:center}',
        // 记账卡：近 7 天迷你柱（灰阶，今天亮一档）
        '.lh-books-week{display:flex;align-items:flex-end;gap:4px;height:34px;flex:none}',
        '.lh-books-week i{flex:1;background:currentColor;opacity:.28;border-radius:2px 2px 0 0}',
        '.lh-books-week i.today{opacity:.55}',
      ].join('');

      /* ------------------------------------------------------ 详情层（v1.2） */

      /**
       * 浮层终态尺寸 —— 必须与 CSS 里 `.lh-pane` 的 width/height/max-* 一个字不差，
       * 否则「从卡片左上角长大」的起点会偏。
       */
      const PANE = { w: 0.75, maxW: 1180, h: 0.82, maxH: 900 };

      /**
       * 起点：源卡左上角，按「源卡宽 / 目标宽」**等比**缩放。
       * 只有宽度是准的：起点高度 = 目标高 × scale，与卡片高度无关。
       * 要完全同尺寸必须 scaleX/scaleY 双轴，那会在 360ms 里把内容拉变形 —— 不做。
       * @param {{left:number,top:number,width:number}} rect
       * @returns {{dx:number,dy:number,scale:number}}
       */
      function measureOrigin(rect) {
        const tw = Math.min(window.innerWidth * PANE.w, PANE.maxW);
        // 必须夹 maxH：屏高 > 1098 时 82% 会被 900 夹住，居中位置不再是 H×9%。
        const th = Math.min(window.innerHeight * PANE.h, PANE.maxH);
        const cx = (window.innerWidth - tw) / 2;
        const cy = (window.innerHeight - th) / 2;
        return { dx: rect.left - cx, dy: rect.top - cy, scale: rect.width / tw };
      }

      /** 详情层的开关状态。起点必须在墙加 is-blurred 之前量（虚化会改 transform）。 */
      function useDetailLayer() {
        const [detail, setDetail] = React.useState(null);
        const open = React.useCallback((kind) => (e) => {
          const el = e && e.currentTarget ? e.currentTarget : null;
          const rect = el
            ? el.getBoundingClientRect()
            : { left: 0, top: 0, width: 320 };
          setDetail({ kind, origin: measureOrigin(rect) });
        }, []);
        const close = React.useCallback(() => setDetail(null), []);
        React.useEffect(() => {
          if (!detail) return undefined;
          const onKey = (ev) => { if (ev.key === 'Escape') close(); };
          window.addEventListener('keydown', onKey);
          return () => window.removeEventListener('keydown', onKey);
        }, [detail, close]);
        return { detail, open, close };
      }

      function DetailLayer(props) {
        const { detail, onClose } = props;
        if (!detail) return null;
        const focus = detail.kind === 'focus';
        const weight = detail.kind === 'weight';
        const title = focus ? '专注' : weight ? '体重' : '记账';
        return h('div', {
          className: 'lh-layer',
          onMouseDown: (e) => { if (e.target === e.currentTarget) onClose(); },
        }, h('div', {
          className: 'lh-pane',
          role: 'dialog',
          'aria-modal': true,
          'aria-label': `${title}详情`,
          style: {
            '--lh-dx': `${detail.origin.dx}px`,
            '--lh-dy': `${detail.origin.dy}px`,
            '--lh-sc': String(detail.origin.scale),
          },
        }, [
          h('div', { key: 'head', className: 'lh-pane-head' }, [
            h('span', { key: 't', className: 'lh-pane-title' }, title),
            h('div', { key: 'a', style: { display: 'flex', alignItems: 'center', gap: 12 } }, [
              !focus && !weight ? h('button', {
                key: 'open',
                type: 'button',
                className: 'lh-pane-x',
                title: '在浏览器里打开蜂记账',
                onClick: () => window.open(props.booksUrl, '_blank', 'noopener'),
              }, '↗') : null,
              h('button', {
                key: 'x', type: 'button', className: 'lh-pane-x', onClick: onClose,
                autoFocus: true, 'aria-label': '关闭',
              }, '×'),
            ]),
          ]),
          h('div', {
            key: 'body',
            className: `lh-pane-body${weight || !focus ? ' fixed' : ''}`,
          },
            focus ? h(FocusDetail) : weight ? h(WeightDetail) : h(BooksDetail, { books: props.books })),
        ]));
      }

      /* ---------------------------------------------------------------- 卡片 */

      /** 卡片最小高度：行高由墙均分（CSS 的 minmax(170px,1fr)），这里只在窄屏兜底。 */
      function cellMinHeight() {
        return 170;
      }

      function Card(props) {
        // `action`（v1.1.8）：标题右侧的卡片级操作，目前只有任务卡的「+」（记一条到收件箱）。
        // 做成标题行的右端，而不是浮在卡片角上，这样标题与按钮共用一条基线，换字号也不会错位。
        // `units`：在 12 格栅格里占几格（6 = 半行，4 = 一行三张）。
        const units = props.units ?? 3;
        const clickable = typeof props.onOpen === 'function';
        const head = props.title || props.action
          ? h('div', {
            key: 'head',
            style: {
              ...S.cardTitle,
              display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10,
              ...(props.titleStyle ?? {}),
            },
          }, [
            h('div', {
              key: 't',
              style: { minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
            }, props.title ?? ''),
            props.action ? h('div', { key: 'a', style: { flex: 'none', display: 'flex' } }, props.action) : null,
          ])
          : null;
        // 可点性只靠 cursor + 上浮 + 焦点环表达，不加任何「点击查看」提示（宪法第 1 条）
        return h('div', {
          className: `lh-cell u${units}`,
          style: {
            minHeight: cellMinHeight(),
            cursor: clickable ? 'pointer' : 'default',
            ...(props.cellStyle ?? {}),
          },
          tabIndex: clickable ? 0 : undefined,
          role: clickable ? 'button' : undefined,
          'aria-label': clickable ? `${props.title ?? ''}详情` : undefined,
          onClick: clickable ? props.onOpen : undefined,
          onKeyDown: clickable ? (e) => {
            if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); props.onOpen(e); }
          } : undefined,
        },
          h('div', { style: { ...S.card, ...(props.style ?? {}) } }, [
            head,
            h('div', {
              key: 'body',
              style: { flex: 1, minHeight: 0, overflow: 'hidden', display: 'flex', flexDirection: 'column' },
            }, props.children),
          ]));
      }

      function Spinner() {
        return h('span', {
          style: {
            width: 11, height: 11, borderRadius: '50%', display: 'inline-block', flex: 'none',
            border: '1.5px solid currentColor', borderTopColor: 'transparent',
            animation: 'lifehud-spin 0.9s linear infinite', opacity: 0.8,
          },
        });
      }

      function Toast(props) {
        if (!props.text) return null;
        return h('div', { style: { ...S.toast, animation: 'lifehud-toast .18s ease-out' } }, props.text);
      }

      /* ------------------------------------------------------------ 视觉元素 */

      function WeatherIcon(props) {
        const size = props.size ?? 22;
        const common = { fill: 'none', stroke: 'currentColor', strokeWidth: 1.4, strokeLinecap: 'round', strokeLinejoin: 'round' };
        const circle = (cx, cy, r, opacity = 0.85) => h('circle', { cx, cy, r, fill: 'currentColor', opacity, key: `c${cx}${cy}` });
        const cloud = (opacity = 0.8) => h('path', {
          key: 'cloud',
          d: 'M6 15.5a3.2 3.2 0 0 1 .4-6.37 4.4 4.4 0 0 1 8.4-.73A3 3 0 0 1 17.8 15.5H6Z',
          fill: 'currentColor', opacity,
        });
        const parts = {
          sun: [circle(12, 12, 4.2), h('g', { key: 'rays', ...common }, [
            h('path', { key: 'u', d: 'M12 2.6v1.8' }), h('path', { key: 'd', d: 'M12 19.6v1.8' }),
            h('path', { key: 'l', d: 'M2.6 12h1.8' }), h('path', { key: 'r', d: 'M19.6 12h1.8' }),
          ])],
          moon: [h('path', { key: 'm', d: 'M15.6 3.4a8.4 8.4 0 1 0 5 11.4 6.6 6.6 0 0 1-5-11.4Z', fill: 'currentColor', opacity: 0.9 })],
          partly: [circle(8.5, 8.5, 3.4, 0.9), cloud(0.75)],
          'moon-cloud': [h('path', { key: 'm', d: 'M13 3.6a6 6 0 0 0 3.8 8.8 5 5 0 0 1-3.8-8.8Z', fill: 'currentColor', opacity: 0.85 }), cloud(0.65)],
          cloud: [cloud(0.8)],
          fog: [cloud(0.6), h('g', { key: 'f', ...common }, [h('path', { key: 'a', d: 'M5 19h14' }), h('path', { key: 'b', d: 'M7 21.5h10' })])],
          drizzle: [cloud(0.8), h('g', { key: 'd', ...common }, [h('path', { key: 'a', d: 'M9 18.5l-1 2' }), h('path', { key: 'b', d: 'M14 18.5l-1 2' })])],
          rain: [cloud(0.8), h('g', { key: 'r', ...common }, [
            h('path', { key: 'a', d: 'M8 18l-1.4 3' }), h('path', { key: 'b', d: 'M12 18l-1.4 3' }), h('path', { key: 'c', d: 'M16 18l-1.4 3' }),
          ])],
          snow: [cloud(0.8), h('g', { key: 's', ...common }, [
            h('path', { key: 'a', d: 'M8 20h.01' }), h('path', { key: 'b', d: 'M12 21h.01' }), h('path', { key: 'c', d: 'M16 20h.01' }),
          ])],
          storm: [cloud(0.8), h('path', { key: 'b', d: 'M13 17l-3 4h3l-1 3 4-5h-3l1-2Z', fill: 'currentColor', opacity: 0.95 })],
        };
        return h('svg', {
          width: size, height: size, viewBox: '0 0 24 24',
          'aria-hidden': 'true', focusable: 'false', style: { display: 'block' },
        }, parts[props.kind] ?? parts.cloud);
      }

      /** 逐小时条：从 nowIndex 起连续取 count 个（可跨午夜）。尺寸收紧以适配固定行高。 */
      /** 时间戳 → `HH:mm`（本机时区），用来把「取数时刻」说清楚。 */
      function hhmm(ms) {
        if (!ms) return '';
        return new Date(ms).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
      }

      function HourlyStrip(props) {
        const start = Number.isFinite(props.nowIndex) ? props.nowIndex : new Date().getHours();
        const items = (props.hourly ?? []).slice(start, start + (props.count ?? 8));
        if (items.length === 0) return null;
        const today = new Date().getDate();
        return h('div', {
          style: { display: 'flex', justifyContent: 'space-between', gap: 4, paddingTop: 10 },
        }, items.map((p) => h('div', {
          key: p.i ?? `${p.day}-${p.h}`,
          title: `${p.day === today ? '' : '次日 '}${String(p.h).padStart(2, '0')}:00 ${p.text} ${p.t}℃`,
          style: {
            flex: 1, textAlign: 'center', minWidth: 0, padding: '6px 0', borderRadius: 12,
            background: p.i === start ? 'rgba(255,255,255,0.14)' : 'transparent',
          },
        }, [
          // 数据陈旧时不要自称「现在」：那一格是取数时刻的预报值，不是实测。
          h('div', { key: 'h', style: { fontSize: 11, opacity: p.i === start ? 0.95 : 0.6, marginBottom: 5, lineHeight: 1.2 } },
            p.i === start && !props.stale ? '现在' : (p.day !== today ? `次${p.h}时` : `${p.h}时`)),
          h('div', { key: 'i', style: { display: 'flex', justifyContent: 'center' } }, h(WeatherIcon, { kind: p.icon, size: 19 })),
          h('div', {
            key: 't',
            style: { fontSize: 12.5, fontWeight: 600, marginTop: 5, fontVariantNumeric: 'tabular-nums', lineHeight: 1.2 },
          }, `${Math.round(p.t)}°`),
        ])));
      }

      /** 专注条形：只保留前 5 条，整行等高分布。 */
      function BarRows(props) {
        const items = (props.items ?? []).slice(0, props.limit ?? 5);
        if (items.length === 0) return h('div', { style: S.empty }, '这段时间还没有记录');
        const max = Math.max(1, ...items.map((i) => i.minutes));
        return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 6, height: '100%' } },
          items.map((item) => h('div', {
            key: item.app,
            style: { flex: '1 1 0', minHeight: 0, display: 'flex', flexDirection: 'column', justifyContent: 'center' },
            title: `${item.app} · ${fmtDuration(item.minutes)}`,
          }, [
            h('div', { key: 'top', style: { display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', marginBottom: 3 } }, [
              h('span', { key: 'n', style: { fontSize: 12.5, color: T.text, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', minWidth: 0 } }, item.app),
              h('span', { key: 'm', style: { fontSize: 12, color: T.text2, fontVariantNumeric: 'tabular-nums', marginLeft: 8 } }, fmtDuration(item.minutes)),
            ]),
            h('div', {
              key: 'track',
              style: { height: 5, borderRadius: 3, background: T.line, overflow: 'hidden' },
            }, h('div', {
              style: {
                width: `${Math.max(3, (item.minutes / max) * 100)}%`, height: '100%',
                background: T.text, opacity: 0.8, borderRadius: 3,
              },
            })),
          ])));
      }

      /** 当月热力：7 列日历，颜色按当月分位数分档。 */
      function MonthHeat(props) {
        const days = props.days ?? [];
        const now = new Date();
        const prefix = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
        const monthDays = days.filter((d) => d.d.startsWith(prefix));
        if (monthDays.length === 0) return h('div', { style: S.empty }, '本月还没有数据');

        const values = monthDays.map((d) => d.m).filter((m) => m > 0).sort((a, b) => a - b);
        const q = (p) => (values.length ? values[Math.min(values.length - 1, Math.floor(p * values.length))] : 0);
        const cuts = [q(0.2), q(0.4), q(0.6), q(0.8)];
        const level = (m) => {
          if (m <= 0) return 0;
          if (m <= cuts[0]) return 1;
          if (m <= cuts[1]) return 2;
          if (m <= cuts[2]) return 3;
          return 4;
        };
        const alpha = [0.07, 0.3, 0.5, 0.72, 0.96];

        const first = new Date(now.getFullYear(), now.getMonth(), 1);
        const lead = (first.getDay() + 6) % 7;
        const byDate = new Map(monthDays.map((d) => [d.d.slice(8), d.m]));
        const total = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
        const cells = [];
        for (let i = 0; i < lead; i += 1) cells.push({ blank: true, key: `b${i}` });
        for (let day = 1; day <= total; day += 1) {
          const key = String(day).padStart(2, '0');
          cells.push({ day, m: byDate.get(key) ?? 0 });
        }

        return h('div', { className: 'lh-heat' }, cells.map((c) => (c.blank
          ? h('div', { key: c.key })
          : h('div', {
            key: c.day,
            className: 'lh-heat-cell',
            title: `${now.getMonth() + 1}月${c.day}日`,
            style: { opacity: alpha[level(c.m)], color: T.text },
          }))));
      }

      /* ---------------------------------------------------------------- 体重 */

      /** 纵轴候选步长（kg）：优先挑让刻度落在 65.5 / 66.0 这种整数感的步长。 */
      const WEIGHT_STEPS = [0.1, 0.2, 0.25, 0.5, 1, 2, 5];
      const WEIGHT_VIEW = { w: 260, h: 84 };
      /**
       * 左侧纵轴数字栏宽度：刻度是 HTML 覆盖层，得给它留出一条 gutter 来。
       * 刻度字号与天气卡逐小时温度一致（12.5），"67.0" 这种 4 字符在 12.5px 下约 26px，
       * 所以栏要留到 34px（含 2px 右内边距）。
       */
      const WEIGHT_GUTTER = 34;
      /** 绘图区上下留白：端点刻度（12.5px 文字，居中于网格线）不至于被卡片裁掉。 */
      const WEIGHT_INSET_Y = 9;
      const WEIGHT_EPS = 1e-6;

      const round6 = (v) => Math.round(v * 1e6) / 1e6;

      /** 点值：最多 2 位小数、去掉末尾的 0（小米秤精度到 0.01，别硬截成 1 位）。 */
      function fmtWeightValue(value) {
        return Number(value.toFixed(2)).toString();
      }

      /**
       * nice 纵轴：固定 4 个刻度（3 段）。
       * 先从 WEIGHT_STEPS 里挑「圆整后正好 3 段」的步长（66 上下：0.5 一步 → 65.5 / 66.0 / 66.5 / 67.0）；
       * 挑不到就用第一个段数 ≤3 的步长，再靠裁边 / 补边收敛到 3 段。
       * y 映射用这个圆整范围、不用数据 min/max —— 刻度是整齐的，点也不会贴到图边上。
       */
      function niceWeightAxis(values) {
        const lo = Math.min(...values);
        const hi = Math.max(...values);
        const span = hi - lo;
        let axis = null;
        for (const step of WEIGHT_STEPS) {
          if (span > step * 3 - WEIGHT_EPS) continue;          // 这个步长太细，段数会超过 3
          const cand = {
            min: round6(Math.floor(lo / step + WEIGHT_EPS) * step),
            max: round6(Math.ceil(hi / step - WEIGHT_EPS) * step),
            step,
          };
          cand.segments = Math.round((cand.max - cand.min) / step);
          if (cand.segments === 3) { axis = cand; break; }     // 正好 4 个刻度，收工
          if (!axis) axis = cand;                              // 先留住最细的合格步长，别被更粗的覆盖
        }
        if (!axis) {                                            // 跨度 >15kg 的兜底：自己算步长
          const step = Math.max(1, Math.ceil((span / 3) * 10) / 10);
          axis = {
            min: round6(Math.floor(lo / step) * step),
            max: round6(Math.ceil(hi / step) * step),
            step,
          };
          axis.segments = Math.round((axis.max - axis.min) / step);
        }
        // 段数 >3 → 裁掉多余的边（数据仍在范围内）；<3 → 上下轮流补边。最终固定 3 段。
        let guard = 0;
        while (axis.segments > 3 && guard < 4) {
          guard += 1;
          if (lo - axis.min >= axis.step - WEIGHT_EPS) axis.min = round6(axis.min + axis.step);
          else if (axis.max - hi >= axis.step - WEIGHT_EPS) axis.max = round6(axis.max - axis.step);
          else break;
          axis.segments -= 1;
        }
        while (axis.segments < 3 && guard < 8) {
          guard += 1;
          if (axis.segments % 2 === 0) axis.min = round6(axis.min - axis.step);
          else axis.max = round6(axis.max + axis.step);
          axis.segments += 1;
        }
        const ticks = [];
        for (let i = 0; i <= axis.segments; i += 1) ticks.push(round6(axis.min + i * axis.step));
        return { min: axis.min, max: axis.max, step: axis.step, ticks };
      }

      /**
       * 曲线布局（纯计算，方便单独验证）：
       * x 取每格中心 (i+0.5)/n —— 与下方 flex:1 的日期标签中心、与点值标签的 left% 三者完全一致；
       * y 用 nice 轴范围归一，同时给出百分比（HTML 覆盖层用）和 viewBox 坐标（SVG 用）。
       */
      function weightLayout(points) {
        const axis = niceWeightAxis(points.map((p) => p.weight_kg));
        const span = axis.max - axis.min || 1;
        const n = points.length;
        const W = WEIGHT_VIEW.w;
        const H = WEIGHT_VIEW.h;
        const yPctOf = (v) => ((axis.max - v) / span) * 100;
        const xPct = points.map((_, i) => ((i + 0.5) / n) * 100);
        const yPct = points.map((p) => yPctOf(p.weight_kg));
        const coords = points.map((_, i) => [(xPct[i] / 100) * W, (yPct[i] / 100) * H]);
        const line = coords.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(' ');
        const area = n >= 2
          ? `${line} ${coords[n - 1][0].toFixed(1)},${H} ${coords[0][0].toFixed(1)},${H}`
          : null;
        const ticks = axis.ticks.map((value) => ({ value, yPct: yPctOf(value) }));
        return { axis, ticks, xPct, yPct, coords, line, area, n };
      }

      /**
       * 悬停标签：同一时刻只显示一个，所以不需要跟邻居做防重叠；
       * 只保留「太靠上就翻到点下方」这一条规则。只显示数值（日期在下方横轴上已经有了）。
       */
      function weightHoverLabel(points, layout, index) {
        if (index === null || index === undefined || index < 0 || index >= points.length) return null;
        const y = layout.yPct[index];
        return {
          key: `${points[index].date}-${index}`,
          text: fmtWeightValue(points[index].weight_kg),
          left: layout.xPct[index],
          top: y,
          below: y < 20,
        };
      }

      /**
       * 折线 SVG：每档刻度一条虚线网格 + 面积淡层 + 一条连续 polyline + 每个点一个圆点。
       * 悬停命中区是「整列矩形」（比 2.3px 的圆点好点中，鼠标不用瞄准），
       * 悬停到的点会放大 + 一条竖向虚线辅助读数。
       */
      function WeightPlotSvg(props) {
        const { ticks, n, coords, line, area } = props.layout;
        const hover = Number.isInteger(props.hoverIndex) ? props.hoverIndex : null;
        const avgY = Number.isFinite(props.avgY) ? props.avgY : null;
        const W = WEIGHT_VIEW.w;
        const H = WEIGHT_VIEW.h;
        const grid = ticks.map((t) => h('line', {
          key: `g${t.value}`,
          x1: 0, x2: W,
          y1: round6((t.yPct / 100) * H),
          y2: round6((t.yPct / 100) * H),
          stroke: 'rgba(128,128,128,0.18)',
          strokeWidth: 1,
          strokeDasharray: '2 3',
          vectorEffect: 'non-scaling-stroke',
        }));
        const guide = hover !== null && coords[hover]
          ? h('line', {
            key: 'guide',
            x1: coords[hover][0], x2: coords[hover][0], y1: 0, y2: H,
            stroke: 'rgba(128,128,128,0.35)',
            strokeWidth: 1,
            strokeDasharray: '2 3',
            vectorEffect: 'non-scaling-stroke',
          })
          : null;
        // 每列一个透明矩形做悬停命中区（fill:none + pointer-events:all 一样能收到事件，
        // 而且不用往 SVG 里塞一个「看起来是颜色但其实透明」的 fill）
        const cols = coords.map((_, i) => h('rect', {
          key: `h${i}`,
          x: (i / n) * W,
          y: 0,
          width: W / n,
          height: H,
          fill: 'none',
          stroke: 'none',
          pointerEvents: 'all',
          style: { cursor: 'crosshair' },
          onMouseEnter: () => props.onHover?.(i),
          onMouseLeave: () => props.onHover?.(null),
        }));
        return h('svg', {
          viewBox: `0 0 ${W} ${H}`,
          preserveAspectRatio: 'none',
          width: '100%', height: '100%',
          'aria-hidden': 'true', focusable: 'false',
          style: { display: 'block', flex: '1 1 auto', minWidth: 0, minHeight: 0, overflow: 'visible' },
        }, [
          ...grid,
          // 均值虚线（v1.1.8）：画在网格之上、折线之下。虚线间隔比网格粗一档（5 4 vs 2 3），
          // 一眼能分清「这是均值、不是纵轴刻度」。
          avgY !== null
            ? h('line', {
              key: 'avg',
              x1: 0, x2: W,
              y1: round6((avgY / 100) * H),
              y2: round6((avgY / 100) * H),
              stroke: 'rgba(128,128,128,0.6)',
              strokeWidth: 1,
              strokeDasharray: '5 4',
              vectorEffect: 'non-scaling-stroke',
            })
            : null,
          guide,
          area
            ? h('polygon', { key: 'area', points: area, fill: 'rgba(128,128,128,0.12)', stroke: 'none' })
            : null,
          n >= 2
            ? h('polyline', {
              key: 'line',
              points: line,
              fill: 'none',
              stroke: 'currentColor',
              strokeWidth: 2,
              strokeLinecap: 'round',
              strokeLinejoin: 'round',
              vectorEffect: 'non-scaling-stroke',
              opacity: 0.92,
            })
            : null,
          ...coords.map(([x, y], i) => h('circle', {
            key: `d${i}`, cx: x, cy: y,
            r: i === hover ? 3.6 : 2.3,
            fill: 'currentColor', stroke: 'none',
            opacity: i === hover ? 1 : 0.95,
            vectorEffect: 'non-scaling-stroke',
          })),
          ...cols,
        ]);
      }

      /**
       * 日期标签：纯 HTML flex 行（不画进 SVG，避免被非等比拉伸变形），与点一一对应。
       * 左侧要让出纵轴 gutter 的宽度，否则整行会比点左移一截、和点中心错位。
       */
      function WeightLabels(props) {
        const points = props.points ?? [];
        return h('div', {
          style: { display: 'flex', flex: 'none', paddingLeft: props.gutter ?? 0, marginTop: 1 },
        }, points.map((p, i) => h('div', {
          key: `${p.date}-${i}`,
          style: {
            flex: 1, minWidth: 0, textAlign: 'center', fontSize: 12.5, lineHeight: 1.4,
            color: 'rgba(128,128,128,0.85)', fontVariantNumeric: 'tabular-nums',
          },
        }, fmtMonthDay(p.date))));
      }

      /**
       * 体重图：左侧纵轴刻度 + 绘图区 + 悬停显示的点值 + 下方日期行。
       * 所有文字都是 HTML 绝对定位覆盖层 —— SVG 用 preserveAspectRatio="none" 做自适应拉伸，
       * 画进 SVG 的 <text> 会被非等比拉变形（这是踩过的坑）。
       * 点值默认不显示（7 个标签并排会挤），鼠标移到某一天上才浮现，字号对标天气卡逐小时的温度。
       */
      function WeightChart(props) {
        const points = props.points ?? [];
        const [hover, setHover] = React.useState(null);
        // 换一批点（刷新 / 换日期窗口）时清掉悬停态，免得标到旧位置上
        React.useEffect(() => { setHover(null); }, [points.length]);
        if (points.length === 0) return null;
        const layout = weightLayout(points);
        const label = weightHoverLabel(points, layout, hover);
        // 均值线（v1.1.8）：Host 直接给 `average`（7 个测量日的算术平均）。
        // 旧 Host 没这个字段时自己按同一批点算一遍——「虚线的位置」和「画出来的点」
        // 永远来自同一组数，不会因为缓存/过滤不一致而错位。
        const average = Number.isFinite(props.average)
          ? props.average
          : points.reduce((sum, p) => sum + p.weight_kg, 0) / points.length;
        const avgY = ((layout.axis.max - average) / ((layout.axis.max - layout.axis.min) || 1)) * 100;
        return h('div', {
          style: { flex: '1 1 auto', minHeight: 0, display: 'flex', flexDirection: 'column', marginTop: 6 },
        }, [
          h('div', { key: 'plot', style: { position: 'relative', flex: '1 1 auto', minHeight: 60 } }, [
            h('div', {
              key: 'frame',
              style: { position: 'absolute', left: 0, right: 0, top: WEIGHT_INSET_Y, bottom: WEIGHT_INSET_Y },
            }, [
              // 纵轴刻度数字（右对齐在 gutter 里，vertical 居中于各自的网格线）
              h('div', {
                key: 'axis',
                style: { position: 'absolute', left: 0, top: 0, bottom: 0, width: WEIGHT_GUTTER },
              }, layout.ticks.map((tick) => h('div', {
                key: `t${tick.value}`,
                style: {
                  position: 'absolute', right: 2, top: `${tick.yPct}%`, transform: 'translateY(-50%)',
                  fontSize: 12.5, lineHeight: 1, whiteSpace: 'nowrap',
                  color: 'rgba(128,128,128,0.85)', fontVariantNumeric: 'tabular-nums',
                },
              }, tick.value.toFixed(1)))),
              h('div', {
                key: 'svg',
                style: { position: 'absolute', left: WEIGHT_GUTTER, right: 0, top: 0, bottom: 0, display: 'flex' },
              }, h(WeightPlotSvg, { layout, hoverIndex: hover, onHover: setHover, avgY })),
              // 悬停点值 + 均值标注：同一时刻只有一个悬停标签，字号与天气卡逐小时温度一致（12.5 / 600）
              h('div', {
                key: 'vals',
                style: {
                  position: 'absolute', left: WEIGHT_GUTTER, right: 0, top: 0, bottom: 0,
                  pointerEvents: 'none',
                },
              }, [
                // 均值：贴在虚线右端上方，解释那条虚线；和点值标签分开（点值只在悬停时出现）。
                h('div', {
                  key: 'avg',
                  style: {
                    position: 'absolute', right: 0, top: `${avgY}%`,
                    transform: 'translateY(-118%)',
                    fontSize: 11, lineHeight: 1, whiteSpace: 'nowrap',
                    color: 'rgba(128,128,128,0.9)', fontVariantNumeric: 'tabular-nums',
                  },
                }, `均值 ${fmtWeightValue(average)}`),
                label ? h('div', {
                  key: label.key,
                  style: {
                    position: 'absolute', left: `${label.left}%`, top: `${label.top}%`,
                    // 往上多抬一点（-150% ≈ 与圆点留 ~7px 空隙），读数时不压住那条线
                    transform: `translate(-50%, ${label.below ? '22%' : '-150%'})`,
                    fontSize: 12.5, fontWeight: 600, lineHeight: 1.1, whiteSpace: 'nowrap',
                    color: 'currentColor', fontVariantNumeric: 'tabular-nums',
                  },
                }, label.text) : null,
              ]),
            ]),
          ]),
          h(WeightLabels, { key: 'lbl', points, gutter: WEIGHT_GUTTER }),
        ]);
      }

      function WeightBody(props) {
        const data = props.data ?? null;
        const points = Array.isArray(data?.points)
          ? data.points.filter((p) => p && typeof p.date === 'string' && Number.isFinite(p.weight_kg))
          : [];
        if (!data) return h('div', { style: S.empty }, props.loading ? '加载中…' : '体重数据取不到');
        if (points.length === 0) return h('div', { style: S.empty }, '还没有体重记录');

        const latest = points[points.length - 1];
        // Host 的 reason 有四种：session-expired / network / cloud / local。
        // 都会走到这里的只有「这次没同步成功」，文案要区分清楚，否则会误报「会话过期」。
        const staleText = data.stale === true
          ? ({
            network: '小米云连不上，显示的是本地缓存',
            'session-expired': '小米云会话已过期，请重新登录',
            local: '本地缓存读不到，稍后再试',
            cloud: '小米云返回异常，显示的是本地缓存',
            config: '没找到体脂秤设备，检查小米账号或 miDid',
          }[data.reason] ?? '同步失败，显示的是本地缓存')
          : null;

        return h('div', { style: { display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0 } }, [
          h('div', {
            key: 'top',
            style: {
              display: 'flex', alignItems: 'baseline', justifyContent: 'space-between',
              gap: 8, flexWrap: 'wrap', flex: 'none',
            },
          }, [
            h('div', { key: 'n', style: { display: 'flex', alignItems: 'baseline', gap: 4, minWidth: 0 } }, [
              h('span', {
                key: 'v',
                style: {
                  fontSize: 26, fontWeight: 600, lineHeight: 1, letterSpacing: '-0.03em',
                  fontVariantNumeric: 'tabular-nums',
                },
              }, fmtWeightValue(latest.weight_kg)),
              h('span', { key: 'u', style: { fontSize: 12, color: T.text2 } }, 'kg'),
            ]),
            // v1.2：删掉「最后同步：X 前」。成功态不需要这行——曲线本身就是数据；
            // 失败态下面那五行提示全部保留（静默失败比多一行字糟得多）。
          ]),
          h(WeightChart, { key: 'chart', points, average: data.average }),
          staleText
            ? h('div', {
              key: 'stale',
              style: { ...S.err, marginBottom: 0, marginTop: 6, fontSize: 11.5, lineHeight: 1.4 },
            }, staleText)
            : null,
        ]);
      }

      /* ---------------------------------------------------------------- 倒计时 */

      const COUNTDOWN_URL = '/lifehud/api/countdown';
      const PRESETS = [5, 15, 25, 45];

      /** 毫秒 → `25:00`；超过 1 小时 → `1:25:00`。 */
      function fmtCountdown(ms) {
        const total = Math.max(0, Math.ceil(ms / 1000));
        const hh = Math.floor(total / 3600);
        const mm = String(Math.floor((total % 3600) / 60)).padStart(2, '0');
        const ss = String(total % 60).padStart(2, '0');
        return hh > 0 ? `${hh}:${mm}:${ss}` : `${mm}:${ss}`;
      }

      /**
       * 滚轮列：中间是当前值，上下各露一个相邻值（绕圈：23 的上一个是 00）。
       * 鼠标滚轮 / 点上下那一行 / ↑↓ 方向键都能改。
       *
       * 为什么不用 `<select>`：原生 select 的滚轮只在展开面板里生效，而展开面板会盖住卡片；
       * 要「鼠标悬停就能滚」只能自己接 wheel。接 wheel 又必须用**原生**监听并 `passive:false`——
       * React 合成事件的 wheel 是 passive 的，`preventDefault()` 拦不住页面滚动。
       */
      function WheelColumn(props) {
        const { value, max, unit, disabled } = props;
        const ref = React.useRef(null);
        // 用 ref 存最新回调，避免父组件每次渲染都重建监听
        const cb = React.useRef(props.onChange);
        cb.current = props.onChange;
        const wrap = (v) => ((v % (max + 1)) + (max + 1)) % (max + 1);

        React.useEffect(() => {
          const el = ref.current;
          if (!el) return undefined;
          let last = 0;
          const onWheel = (event) => {
            event.preventDefault();
            if (disabled) return;
            const t = Date.now();
            if (t - last < 70) return; // 触控板会连发 wheel，限流免得一次跳过好几格
            last = t;
            cb.current(wrap(value + (event.deltaY < 0 ? 1 : -1)));
          };
          el.addEventListener('wheel', onWheel, { passive: false });
          return () => el.removeEventListener('wheel', onWheel);
        }, [value, max, disabled]);

        const row = (v, isCurrent) => h('div', {
          key: isCurrent ? 'cur' : `o${v}`,
          onClick: isCurrent || disabled ? undefined : () => cb.current(v),
          style: {
            height: 32, display: 'flex', alignItems: 'center', justifyContent: 'center',
            borderRadius: 12,
            // 当前值坐一条浅色“窗口”，一眼看出哪一格在中间
            background: isCurrent ? 'rgba(128,128,128,0.14)' : 'transparent',
            fontSize: isCurrent ? 30 : 13,
            fontWeight: isCurrent ? 600 : 400,
            opacity: isCurrent ? 1 : 0.3,
            cursor: isCurrent || disabled ? 'default' : 'pointer',
            fontVariantNumeric: 'tabular-nums', letterSpacing: '-0.02em', userSelect: 'none',
          },
        }, String(v).padStart(2, '0'));

        return h('div', {
          ref,
          tabIndex: 0,
          role: 'spinbutton',
          'aria-label': unit,
          'aria-valuenow': value,
          'aria-valuemin': 0,
          'aria-valuemax': max,
          onKeyDown: (event) => {
            if (disabled) return;
            if (event.key === 'ArrowUp' || event.key === 'ArrowRight') {
              event.preventDefault();
              cb.current(wrap(value + 1));
            } else if (event.key === 'ArrowDown' || event.key === 'ArrowLeft') {
              event.preventDefault();
              cb.current(wrap(value - 1));
            }
          },
          style: {
            flex: '1 1 0', minWidth: 0, display: 'flex', flexDirection: 'column',
            alignItems: 'stretch', justifyContent: 'center',
            outline: 'none', borderRadius: 12,
            cursor: disabled ? 'default' : 'ns-resize',
          },
        }, [
          row(wrap(value + 1), false),
          row(value, true),
          row(wrap(value - 1), false),
          h('div', {
            key: 'u',
            style: { textAlign: 'center', fontSize: 11, opacity: 0.45, marginTop: 2, letterSpacing: '.02em' },
          }, unit),
        ]);
      }

      /**
       * 倒计时卡（v1.1.6）。状态以 Host 为准（`/hud` 的 countdown 字段下发），
       * 页面只做两件事：本地每秒重绘剩余时间、把按钮点按 POST 给 Host。
       * 计时真值在 Host —— 这样切去对话（本组件被卸载）也不影响到点提醒。
       */
      function CountdownBody(props) {
        const [st, setSt] = React.useState(props.initial ?? { phase: 'idle', totalMs: 0, remainingMs: 0 });
        const [now, setNow] = React.useState(Date.now());
        const [busy, setBusy] = React.useState(false);
        const [err, setErr] = React.useState(null);
        const [custom, setCustom] = React.useState(false);
        const [hh, setHh] = React.useState(0);
        const [mm, setMm] = React.useState(25);
        const [ss, setSs] = React.useState(0);

        React.useEffect(() => { if (props.initial) setSt(props.initial); }, [props.initial]);

        // 只有跑着的时候才每秒重绘
        React.useEffect(() => {
          if (st.phase !== 'running') return undefined;
          const t = setInterval(() => setNow(Date.now()), 1000);
          return () => clearInterval(t);
        }, [st.phase]);

        // 走到 0 时主动问一次 Host：状态以 Host 为准。
        // 少了这段，卡片会停在「运行中 00:00」直到下一次 `/hud`（最多 5 分钟）或你切走再回来
        // ——2026-11-19 用户实测就是这个现象。重试若干次覆盖 Host 那 1 秒的 tick 间隔。
        React.useEffect(() => {
          if (st.phase !== 'running') return undefined;
          if ((st.endsAt || 0) - Date.now() > 0) return undefined;
          let alive = true;
          let tries = 0;
          const pull = async () => {
            tries += 1;
            try {
              const res = await fetch(COUNTDOWN_URL, { cache: 'no-store' });
              const payload = await res.json();
              if (!alive || !payload?.countdown) return;
              setSt(payload.countdown);
              if (payload.countdown.phase !== 'running') clearInterval(timer);
            } catch { /* 抖动就下一轮再试 */ }
            if (tries >= 12) clearInterval(timer);
          };
          const timer = setInterval(pull, 700);
          pull();
          return () => { alive = false; clearInterval(timer); };
        }, [st.phase, st.endsAt, now]);

        const post = async (action, ms) => {
          setBusy(true); setErr(null);
          try {
            const res = await fetch(COUNTDOWN_URL, {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ action, ms }),
            });
            const payload = await res.json();
            if (!payload.ok) throw new Error(payload.error ?? '操作失败');
            setSt(payload.countdown);
            setNow(Date.now());
          } catch (e) {
            setErr(e?.message ?? String(e));
          } finally {
            setBusy(false);
          }
        };

        const remaining = st.phase === 'running'
          ? Math.max(0, (st.endsAt || 0) - now)
          : Math.max(0, st.remainingMs || 0);
        const pct = st.totalMs > 0 ? Math.max(0, Math.min(100, (remaining / st.totalMs) * 100)) : 0;
        /**
         * 视觉主角是那个大数字，其余元素都给它让路：
         *   - 状态徽标（运行中 / 已暂停 / 已结束）11px + 拉宽字距，只做层级标签，不当标题；
         *   - 进度是一条贴边细线，不抢数字；
         *   - 主操作实心胶囊，「取消」这类次级动作退成文字链接。
         */
        const badge = (text) => h('span', {
          key: 'b',
          style: { fontSize: 11, letterSpacing: '0.14em', opacity: 0.5, textTransform: 'uppercase' },
        }, text);
        const bigNumber = (text, color) => {
          // 卡片只有 ~190px 高：MM:SS 用 44px，`H:MM:SS` 再收一档免得顶边。
          const len = String(text).length;
          const size = len >= 8 ? 34 : len >= 6 ? 40 : 44;
          return h('div', {
            key: 'n',
            style: {
              fontSize: size, fontWeight: 600, lineHeight: 1, letterSpacing: '-0.035em',
              fontVariantNumeric: 'tabular-nums', marginTop: 4, color: color ?? T.text,
              whiteSpace: 'nowrap',
            },
          }, text);
        };
        const primary = (label, onClick, disabled, title) => h('button', {
          type: 'button',
          onClick,
          title,
          disabled: disabled || busy,
          style: {
            fontSize: 12.5, fontWeight: 600, border: 'none', borderRadius: 980, padding: '7px 18px',
            cursor: disabled || busy ? 'default' : 'pointer',
            background: T.text, color: T.bg, opacity: disabled || busy ? 0.5 : 1,
          },
        }, label);
        const ghost = (label, onClick) => h('button', {
          key: label, type: 'button', className: 'lh-cd-link', onClick, disabled: busy,
        }, label);
        // 进度线：读「已经用掉多少」而不是「还剩多少」——后者越走越短，容易被当成
        // 数字下面的下划线（2026-11-19 独立评审实测反馈）。剩余量由大数字负责。
        const bar = h('div', {
          key: 'bar',
          title: `已用 ${Math.round(100 - pct)}%`,
          style: { height: 3, borderRadius: 2, background: 'rgba(128,128,128,0.18)', marginTop: 10, overflow: 'hidden' },
        }, h('div', {
          style: {
            width: `${Math.max(0, Math.min(100, 100 - pct))}%`, height: '100%', borderRadius: 2,
            background: T.text2, transition: 'width .4s linear',
          },
        }));
        const errLine = err ? h('div', { key: 'e', style: { ...S.dim, color: '#ff453a', marginTop: 8 } }, err) : null;

        // 待设置·自定义：预设整块收起来 —— 已经选了自定义，再摆四个按钮就是多余，
        // 而且挤在一格里两边都变弱（2026-11-19 用户反馈）。这里只留三个滚轮 + 开始。
        if (st.phase === 'idle' && custom) {
          const totalMs = ((hh * 3600 + mm * 60 + ss) * 1000);
          return h('div', {
            style: { display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0 },
          }, [
            h('div', {
              key: 'w',
              style: { flex: '1 1 auto', minHeight: 0, display: 'flex', gap: 6, alignItems: 'center' },
            }, [
              h(WheelColumn, { key: 'h', value: hh, max: 23, unit: '时', disabled: busy, onChange: setHh }),
              h(WheelColumn, { key: 'm', value: mm, max: 59, unit: '分', disabled: busy, onChange: setMm }),
              h(WheelColumn, { key: 's', value: ss, max: 59, unit: '秒', disabled: busy, onChange: setSs }),
            ]),
            h('div', {
              key: 'foot',
              style: { display: 'flex', alignItems: 'center', gap: 14, marginTop: 10, flex: 'none' },
            }, [
              primary('开始', () => post('start', totalMs), totalMs <= 0, totalMs <= 0 ? '先用滚轮拨一个时长' : undefined),
              ghost('收起', () => setCustom(false)),
            ]),
            errLine,
          ]);
        }

        // 待设置：2×2 键帽（数字大、单位小），自定义收在右下角
        if (st.phase === 'idle') {
          return h('div', {
            style: { display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0, justifyContent: 'space-between' },
          }, [
            h('div', {
              key: 'top',
              style: { flex: '1 1 auto', minHeight: 0, display: 'flex', flexDirection: 'column' },
            }, [
              h('div', { key: 'p', className: 'lh-cd-grid' },
                PRESETS.map((v) => h('button', {
                  key: v,
                  type: 'button',
                  className: 'lh-cd-key',
                  disabled: busy,
                  onClick: () => post('start', v * 60000),
                }, [
                  h('strong', { key: 'n' }, String(v)),
                  h('span', { key: 'u' }, '分钟'),
                ]))),
            ]),
            h('div', {
              key: 'foot',
              title: '到点会弹 Windows 系统通知；单次最多 24 小时',
              style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, marginTop: 6, flex: 'none' },
            }, [
              // v1.2：删掉「最多 24 小时」这行可见文字（tooltip 保留在整行上）。
              // 每次进自定义都从 00:00:00 起（不沿用上一次的设定，2026-11-19 用户要求）
              ghost('自定义…', () => { setHh(0); setMm(0); setSs(0); setCustom(true); }),
            ]),
            errLine,
          ]);
        }

        // 已结束：00:00 变红 + 一次轻微脉冲，主操作是「再来一次」
        if (st.phase === 'done') {
          return h('div', {
            className: 'lh-cd-pop',
            style: { display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0, justifyContent: 'space-between' },
          }, [
            h('div', { key: 'top', className: 'lh-cd-stage' }, [
              badge('已结束'),
              bigNumber('00:00', '#ff453a'),
              h('div', { key: 't', style: { fontSize: 11.5, color: T.text2, marginTop: 8 } }, `${hhmm(st.finishedAt)} 结束`),
            ]),
            h('div', { key: 'act', style: { display: 'flex', alignItems: 'center', gap: 14, marginTop: 6 } }, [
              primary('再来一次', () => post('start', st.totalMs)),
              // 结束后也要能回到「重新设一段」，否则只剩再来一次这一条路
              ghost('完成', () => post('cancel')),
            ]),
            errLine,
          ]);
        }

        // 跑着 / 暂停：大数字 + 贴边细进度线 + 暂停·继续（主）/ 取消（次）
        const paused = st.phase === 'paused';
        return h('div', {
          style: { display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0, justifyContent: 'space-between' },
        }, [
          h('div', { key: 'top', className: 'lh-cd-stage' }, [
            badge(paused ? '已暂停' : '运行中'),
            bigNumber(fmtCountdown(remaining), T.text),
            bar,
          ]),
          h('div', { key: 'act', style: { display: 'flex', alignItems: 'center', gap: 14, marginTop: 10 } }, [
            primary(paused ? '继续' : '暂停', () => post(paused ? 'resume' : 'pause')),
            ghost('取消', () => post('cancel')),
          ]),
          errLine,
        ]);
      }

      /* -------------------------------------------------------- 详情层内容 */

      const FOCUS_URL = '/lifehud/api/focus';

      /** 极简取数：打开浮层才请求（懒加载），切范围才重取。加载态只画一条 1px 进度线。 */
      function useJson(url) {
        const [state, setState] = React.useState({ loading: true, data: null });
        React.useEffect(() => {
          let alive = true;
          setState({ loading: true, data: null });
          fetch(url, { headers: { accept: 'application/json' } })
            .then((res) => (res.ok ? res.json() : null))
            .then((data) => { if (alive) setState({ loading: false, data }); })
            .catch(() => { if (alive) setState({ loading: false, data: null }); });
          return () => { alive = false; };
        }, [url]);
        return state;
      }

      /** 范围切换：两/三枚胶囊。 */
      function Seg(props) {
        return h('div', { className: 'lh-seg' }, props.options.map((opt) => h('button', {
          key: String(opt.value),
          type: 'button',
          className: opt.value === props.value ? 'on' : undefined,
          onClick: () => props.onChange(opt.value),
        }, opt.label)));
      }

      function FocusDetail() {
        const [range, setRange] = React.useState('today');
        const { loading, data } = useJson(`${FOCUS_URL}?range=${range}`);
        const seg = h(Seg, {
          value: range,
          onChange: setRange,
          options: [
            { value: 'today', label: '今天' },
            { value: '7d', label: '近 7 天' },
            { value: '30d', label: '近 30 天' },
          ],
        });
        if (loading && !data) {
          return h('div', null, [seg, h('div', { key: 'l', className: 'lh-loading-line', style: { marginTop: 16 } })]);
        }
        if (!data || data.available === false) {
          return h('div', null, [seg, h('div', { key: 'e', style: { ...S.empty, marginTop: 16 } }, '还没有采集到数据')]);
        }
        const totals = data.totals ?? {};
        const tracked = Number(totals.trackedSec ?? 0);
        const afk = Number(totals.afkSec ?? 0);
        const afkShare = tracked + afk > 0 ? Math.round((afk / (tracked + afk)) * 100) : null;
        const buckets = range === 'today' ? (data.hourly ?? []) : (data.days ?? []);
        const bucketMax = Math.max(1, ...buckets.map((b) => Number(b.sec ?? 0)));
        const apps = (data.apps ?? []).slice(0, 8);
        return h('div', null, [
          seg,
          h('div', { key: 'sum', className: 'lh-d-sum num' },
            `追踪 ${fmtDuration(tracked / 60)} · AFK ${afkShare === null ? '—' : `${afkShare}%`}`),
          h('div', { key: 'rhythm', className: 'lh-d-block' }, [
            h('div', { key: 't', className: 'lh-d-title' },
              range === 'today' ? '今天每小时' : (range === '7d' ? '近 7 天' : '近 30 天')),
            h('div', { key: 'r', className: 'lh-rhythm' }, buckets.map((b, i) => h('i', {
              key: i,
              title: range === 'today'
                ? `${i} 时 · ${fmtDuration(Number(b.sec ?? 0) / 60)}`
                : `${b.date} · ${fmtDuration(Number(b.sec ?? 0) / 60)}`,
              style: { height: `${Math.max(2, (Number(b.sec ?? 0) / bucketMax) * 100)}%`, opacity: Number(b.sec ?? 0) > 0 ? 0.55 : 0.1 },
            }))),
            range === 'today'
              ? h('div', { key: 'ax', className: 'lh-rhythm-axis' }, ['0', '6', '12', '18', '23'].map((x) => h('span', { key: x }, x)))
              : h('div', { key: 'ax', className: 'lh-rhythm-axis' }, buckets.length >= 3
                ? [buckets[0], buckets[Math.floor(buckets.length / 2)], buckets[buckets.length - 1]]
                  .map((b, i) => h('span', { key: i }, fmtMonthDay(b.date)))
                : buckets.map((b) => h('span', { key: b.date }, fmtMonthDay(b.date)))),
          ]),
          h('div', { key: 'apps', className: 'lh-d-block' }, [
            h('div', { key: 't', className: 'lh-d-title' }, '应用 Top 8'),
            apps.length === 0
              ? h('div', { key: 'e', style: S.empty }, '这段时间没有记录')
              : h('div', { key: 'l' }, apps.map((a) => h('div', { key: a.app, className: 'lh-app' }, [
                h('span', { key: 'n', className: 'n' }, a.app),
                h('span', { key: 't', className: 'track' },
                  h('span', { className: 'fill', style: { display: 'block', width: `${Math.max(2, (a.share ?? 0) * 100)}%` } })),
                h('span', { key: 'd', className: 'd num' }, fmtDuration(Number(a.sec ?? 0) / 60)),
                h('span', { key: 'p', className: 'p num' }, `${Math.round((a.share ?? 0) * 100)}%`),
              ]))),
          ]),
          h('div', { key: 'foot', className: 'lh-foot-line' }, [
            h('span', { key: 's' }, ['切换 ', h('b', { key: 'n', className: 'num' }, String(data.switches?.count ?? 0)), ' 次']),
            h('span', { key: 'a' }, ['平均每段 ', h('b', { key: 'n', className: 'num' }, String(Math.round((data.switches?.avgRunSec ?? 0) / 60))), ' 分']),
          ]),
        ]);
      }

      /** 体脂 / 肌肉小图：纵轴按数据范围取（不是 0 起，否则曲线是一条直线）。 */
      function CompChart(props) {
        const values = props.values ?? [];
        if (values.length < 2) return null;
        const lo = Math.min(...values);
        const hi = Math.max(...values);
        const pad = Math.max(0.2, (hi - lo) * 0.25);
        const min = lo - pad;
        const max = hi + pad;
        const W = 260;
        const H = 64;
        const pts = values.map((v, i) => [
          ((i + 0.5) / values.length) * W,
          ((max - v) / ((max - min) || 1)) * H,
        ]);
        return h('svg', { viewBox: `0 0 ${W} ${H}`, preserveAspectRatio: 'none', 'aria-hidden': 'true' }, [
          h('line', {
            key: 'g', x1: 0, x2: W, y1: H / 2, y2: H / 2,
            stroke: 'rgba(128,128,128,0.18)', strokeWidth: 1, strokeDasharray: '2 3',
            vectorEffect: 'non-scaling-stroke',
          }),
          h('polyline', {
            key: 'l',
            points: pts.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(' '),
            fill: 'none', stroke: 'currentColor', strokeWidth: 1.6,
            strokeLinecap: 'round', strokeLinejoin: 'round',
            vectorEffect: 'non-scaling-stroke', opacity: 0.8,
          }),
        ]);
      }

      /**
       * 固定形态的小剪影（D18：不做体型映射，恒定不变）。
       * 2026-12-04 重画：旧版是三块方矩形，用户说"有点丑"。现在按肩/腰/腿的比例拼，
       * 用圆角矩形 + 收腰路径，缩到 52×112 仍读得出是人。
       */
      function BodyGlyph() {
        const c = 'rgba(128,128,128,.30)';
        return h('svg', {
          width: 52, height: 112, viewBox: '0 0 56 122', 'aria-hidden': 'true',
          style: { flex: 'none', marginTop: 4 },
        }, h('g', { fill: c }, [
          h('circle', { key: 'h', cx: 28, cy: 12, r: 8.5 }),
          h('rect', { key: 'n', x: 25.5, y: 19, width: 5, height: 6, rx: 2.5 }),
          h('path', { key: 'b', d: 'M18.5 30q0-4.5 4.5-4.5h10q4.5 0 4.5 4.5l-2 30q0 3-3 3h-9q-3 0-3-3z' }),
          h('rect', { key: 'a1', x: 13.5, y: 29, width: 5.5, height: 33, rx: 2.75 }),
          h('rect', { key: 'a2', x: 37, y: 29, width: 5.5, height: 33, rx: 2.75 }),
          h('rect', { key: 'l1', x: 21, y: 62, width: 6.5, height: 48, rx: 3.25 }),
          h('rect', { key: 'l2', x: 28.5, y: 62, width: 6.5, height: 48, rx: 3.25 }),
        ]));
      }

      const fmtNum = (v, digits = 1) => (Number.isFinite(Number(v)) ? Number(Number(v).toFixed(digits)).toString() : '—');
      const fmtMoney = (v) => (Number.isFinite(Number(v)) ? `¥${fmtNum(v, 2)}` : '—');

      function WeightDetail() {
        const [days, setDays] = React.useState(30);
        const { loading, data } = useJson(`${WEIGHT_URL}?local=1&days=${days}`);
        const seg = h(Seg, {
          value: days,
          onChange: setDays,
          // 90 天去掉了：跨度太长，曲线看不出近况（用户 2026-12-04 定）
          options: [{ value: 7, label: '7 天' }, { value: 30, label: '30 天' }],
        });
        const samples = Array.isArray(data?.samples) ? data.samples : [];
        const points = samples
          .filter((p) => p && typeof p.date === 'string' && Number.isFinite(p.weight_kg))
          .map((p) => ({ date: p.date, weight_kg: p.weight_kg }));
        if (loading && !data) {
          return h('div', null, [seg, h('div', { key: 'l', className: 'lh-loading-line', style: { marginTop: 16 } })]);
        }
        if (points.length === 0) {
          return h('div', null, [seg, h('div', { key: 'e', style: { ...S.empty, marginTop: 16 } }, '还没有体重记录')]);
        }
        const latest = samples[samples.length - 1];
        const first = samples[0];
        const delta = Number(latest.weight_kg) - Number(first.weight_kg);
        const withComp = samples.filter((s) => Number.isFinite(s.fatRate) && Number.isFinite(s.muscleRate));
        // 整页不滚：曲线固定在上面，只有「测量明细」那块自己滚（用户 2026-12-04 要求）
        return h('div', {
          key: 'w', style: { display: 'flex', flexDirection: 'column', flex: '1 1 auto', minHeight: 0 },
        }, [
          seg,
          h('div', { key: 'big', className: 'lh-big' }, [
            h('span', { key: 'v', className: 'v num' }, fmtWeightValue(Number(latest.weight_kg))),
            h('span', { key: 'u', className: 'u' }, 'kg'),
            h('span', { key: 'd', className: 'd num' },
              `${fmtMonthDay(latest.date)} · 比 ${days} 天前 ${delta >= 0 ? '+' : '−'}${fmtWeightValue(Math.abs(delta))}`),
          ]),
          h('div', { key: 'chart', style: { height: 150, flex: 'none' } }, h(WeightChart, { points })),
          data?.hasBodyComp && withComp.length >= 2
            ? h('div', { key: 'comp', className: 'lh-comp', style: { flex: 'none' } }, [
              h('div', { key: 'fat', className: 'c' }, [
                h('span', { key: 'k', className: 'k' }, '体脂率'),
                h('span', { key: 'v', className: 'v num' }, `${fmtNum(latest.fatRate)}%`),
                h(CompChart, { key: 'g', values: withComp.map((s) => Number(s.fatRate)) }),
              ]),
              h('div', { key: 'mus', className: 'c' }, [
                h('span', { key: 'k', className: 'k' }, '肌肉率'),
                h('span', { key: 'v', className: 'v num' }, `${fmtNum(latest.muscleRate)}%`),
                h(CompChart, { key: 'g', values: withComp.map((s) => Number(s.muscleRate)) }),
              ]),
            ])
            : null,
          h('div', {
            key: 'tbl',
            style: { flex: '1 1 auto', minHeight: 0, display: 'flex', flexDirection: 'column', marginTop: 12 },
          }, [
            h('div', { key: 't', className: 'lh-d-title', style: { marginBottom: 6, flex: 'none' } }, '测量明细'),
            h('div', { key: 'w', className: 'lh-table-wrap' }, [
              h('div', { key: 'sc', className: 'lh-scroll-y' },
                h('table', { key: 'tb', className: 'lh-table' }, [
                  h('thead', { key: 'h' }, h('tr', null, ['日期', '体重', '体脂', '肌肉', 'BMI']
                    .map((c) => h('th', { key: c }, c)))),
                  h('tbody', { key: 'b' }, samples.slice(-20).reverse().map((s) => h('tr', { key: `${s.date}` }, [
                    h('td', { key: 'd' }, fmtMonthDay(s.date)),
                    h('td', { key: 'w', className: 'w num' }, fmtWeightValue(Number(s.weight_kg))),
                    h('td', { key: 'f', className: 'num' }, Number.isFinite(s.fatRate) ? `${fmtNum(s.fatRate)}%` : '—'),
                    h('td', { key: 'm', className: 'num' }, Number.isFinite(s.muscleRate) ? `${fmtNum(s.muscleRate)}%` : '—'),
                    h('td', { key: 'i', className: 'num' }, Number.isFinite(s.bmi) ? fmtNum(s.bmi) : '—'),
                  ]))),
                ])),
              h(BodyGlyph, { key: 'g' }),
            ]),
          ]),
        ]);
      }

      /* ---------------------------------------------------------- 记账（v1.2） */

      /** 卡片：今日支出 + 本月结余，只有这两个数字（宪法第 1 条）。 */
      function BooksBody(props) {
        const data = props.data ?? null;
        if (!data || data.ok === false) {
          return h('div', { style: S.empty }, '读不到记账数据');
        }
        const kpi = data.kpi ?? {};
        // 近 7 天迷你柱：把卡片的右半边填上（原来只有两个数，一片空白）
        const daily = Array.isArray(data.daily) ? data.daily : [];
        const weekMax = Math.max(1, ...daily.map((d) => Number(d.expense ?? 0)));
        return h('div', {
          key: 'w',
          style: { display: 'flex', flexDirection: 'column', justifyContent: 'center', gap: 10, height: '100%', minHeight: 0 },
        }, [
          h('div', { key: 'top', style: { display: 'flex', alignItems: 'baseline', gap: 4 } }, [
            h('span', {
              key: 'v',
              style: {
                fontSize: 26, fontWeight: 600, lineHeight: 1, letterSpacing: '-0.03em',
                fontVariantNumeric: 'tabular-nums',
              },
            }, fmtMoney(kpi.todayExpense)),
            h('span', { key: 'u', style: { fontSize: T.fs.small, color: T.text2 } }, '今日支出'),
          ]),
          h('div', {
            key: 'sub',
            style: { fontSize: T.fs.small, color: T.text2, marginTop: T.sp.xs, fontVariantNumeric: 'tabular-nums' },
          }, `本月结余 ${fmtMoney(kpi.balance)}`),
          daily.length > 0
            ? h('div', { key: 'wk', className: 'lh-books-week', title: '近 7 天支出' }, daily.map((d, i) => h('i', {
              key: d.date,
              className: i === daily.length - 1 ? 'today' : undefined,
              title: `${fmtMonthDay(d.date)} · ${fmtMoney(d.expense)}`,
              style: {
                display: 'block',
                height: `${Number(d.expense ?? 0) === 0 ? 2 : Math.max(6, (Number(d.expense) / weekMax) * 100)}%`,
              },
            })))
            : null,
        ]);
      }

      function Donut(props) {
        const items = props.items ?? [];
        const R = 56;
        const C = 2 * Math.PI * R;
        let offset = 0;
        return h('svg', { className: 'lh-donut', viewBox: '0 0 148 148', 'aria-hidden': 'true' }, [
          h('circle', {
            key: 'bg', cx: 74, cy: 74, r: R, fill: 'none',
            stroke: 'rgba(128,128,128,.10)', strokeWidth: 16,
          }),
          h('g', { key: 'g', transform: 'rotate(-90 74 74)' }, items.map((item, i) => {
            const len = Math.max(0, (item.share ?? 0) * C);
            const dash = Math.max(0, len - 2);
            const seg = h('circle', {
              key: item.name,
              cx: 74, cy: 74, r: R, fill: 'none',
              stroke: T.gray[i] ?? T.gray[T.gray.length - 1],
              strokeWidth: 16,
              strokeDasharray: `${dash.toFixed(2)} ${(C - dash).toFixed(2)}`,
              strokeDashoffset: (-offset).toFixed(2),
            });
            offset += len;
            return seg;
          })),
        ]);
      }

      function BooksDetail(props) {
        const books = props.books ?? null;
        if (!books || books.ok === false) {
          return h('div', { style: { ...S.empty, marginTop: 16 } }, '读不到记账数据');
        }
        const kpi = books.kpi ?? {};
        const cats = books.categories ?? [];
        const daily = books.daily ?? [];
        const weekMax = Math.max(1, ...daily.map((d) => Number(d.expense ?? 0)));
        const today = daily.length ? daily[daily.length - 1].date : '';
        return h('div', {
          key: 'w', style: { display: 'flex', flexDirection: 'column', flex: '1 1 auto', minHeight: 0 },
        }, [
          h('div', { key: 'kpi', className: 'lh-kpi' }, [
            h('div', { key: 'e' }, [h('div', { className: 'k' }, '本月支出'), h('div', { className: 'v num' }, fmtMoney(kpi.monthExpense))]),
            h('div', { key: 'i' }, [h('div', { className: 'k' }, '本月收入'), h('div', { className: 'v num' }, fmtMoney(kpi.monthIncome))]),
            h('div', { key: 'b' }, [h('div', { className: 'k' }, '结余'), h('div', { className: 'v num' }, fmtMoney(kpi.balance))]),
          ]),
          // 左：分类环 + Top5（压紧，名字/占比/金额挨着）；右：近 7 天。
          // 整页不滚，只有下面的「最近 10 笔」自己滚（用户 2026-12-04 要求）。
          h('div', { key: 'cols', className: 'lh-cols', style: { marginTop: 14, flex: 'none' } }, [
            h('div', { key: 'cats', className: 'lh-d-block' }, [
              h('div', { key: 't', className: 'lh-d-title' }, '本月支出分类'),
              h('div', { key: 'w', className: 'lh-donut-wrap' }, [
                h(Donut, { key: 'd', items: cats }),
                h('div', { key: 'l', className: 'lh-cats' }, cats.map((c, i) => h('div', { key: c.name, className: 'lh-cat' }, [
                  h('i', { key: 's', className: 'sw', style: { background: T.gray[i] ?? T.gray[4] } }),
                  h('span', { key: 'n', className: 'n' }, c.name),
                  h('span', { key: 'p', className: 'p num' }, `${Math.round((c.share ?? 0) * 100)}%`),
                  h('span', { key: 'a', className: 'a num' }, fmtMoney(c.total)),
                ]))),
              ]),
            ]),
            h('div', { key: 'week', className: 'lh-d-block' }, [
              h('div', { key: 't', className: 'lh-d-title' }, '近 7 天'),
              h('div', { key: 'w', className: 'lh-week' }, daily.map((d) => h('div', {
                key: d.date, className: `b${d.date === today ? ' today' : ''}`,
              }, [
                h('i', { key: 'i', style: { height: `${Number(d.expense ?? 0) === 0 ? 2 : Math.max(6, (Number(d.expense) / weekMax) * 100)}%` } }),
                h('span', { key: 'd' }, fmtMonthDay(d.date)),
              ]))),
            ]),
          ]),
          h('div', {
            key: 'recent',
            style: { flex: '1 1 auto', minHeight: 0, display: 'flex', flexDirection: 'column', marginTop: 14 },
          }, [
            h('div', { key: 't', className: 'lh-d-title', style: { flex: 'none' } }, '最近 10 笔'),
            h('div', { key: 'l', className: 'lh-scroll-y' }, (books.recent ?? []).map((r, i) => h('div', {
              key: `${r.at}-${i}`, className: 'lh-ledger',
            }, [
              h('span', { key: 'n', className: 'n' }, [
                r.note || r.category || '—',
                h('span', { key: 'c', className: 'c', style: { marginLeft: 8 } }, r.category ?? ''),
              ]),
              h('span', {
                key: 'a',
                className: 'a num',
                style: { color: r.type === 'expense' ? T.text : T.text2 },
              }, `${r.type === 'expense' ? '−' : '+'}${fmtMoney(r.amount)}`),
              h('span', { key: 't', className: 'c num', style: { textAlign: 'right' } },
                String(r.at ?? '').slice(5, 16).replace('T', ' ')),
            ]))),
          ]),
        ]);
      }

      /* ------------------------------------------------------------ 设置弹窗 */

      /* ------------------------------------------------------------ 设置弹窗 */

      /** 一行设置：左标签、右控件（行高统一 40px）。 */
      function SettingRow(props) {
        return h('div', {
          style: {
            display: 'flex', alignItems: 'center', justifyContent: 'space-between',
            gap: T.sp.lg, minHeight: 40,
          },
        }, [
          h('span', { key: 'l', style: { fontSize: T.fs.small, color: T.text2, flex: 'none' } }, props.label),
          h('div', {
            key: 'c',
            style: { display: 'flex', alignItems: 'center', gap: T.sp.sm, flex: '0 1 auto', minWidth: 0 },
          }, props.children),
        ]);
      }

      /** 开关：靠滑块位置 + 轨道明度表达开/关（不靠颜色，D35 的同一条纪律）。 */
      function Switch(props) {
        const on = Boolean(props.value);
        return h('button', {
          type: 'button',
          role: 'switch',
          'aria-checked': on,
          'aria-label': props.label,
          onClick: () => props.onChange(!on),
          style: {
            width: 40, height: 24, borderRadius: 12, border: 'none', padding: 2, cursor: 'pointer',
            background: on ? 'rgba(128,128,128,.55)' : 'rgba(128,128,128,.22)',
            display: 'flex', alignItems: 'center', justifyContent: on ? 'flex-end' : 'flex-start',
            transition: 'background .15s ease',
          },
        }, h('span', {
          style: {
            width: 20, height: 20, borderRadius: 10, display: 'block',
            background: on ? T.text : 'rgba(128,128,128,.9)',
            transition: 'transform .15s ease',
          },
        }));
      }

      /** 分段按钮：选项少、看得全（背景模式、天气小时数）。 */
      function SegButtons(props) {
        return h('div', { style: { display: 'flex', gap: T.sp.xs, flexWrap: 'wrap', justifyContent: 'flex-end' } },
          props.options.map(([value, label]) => h('button', {
            key: String(value),
            type: 'button',
            onClick: () => props.onChange(value),
            style: {
              fontSize: T.fs.small, padding: '5px 12px', borderRadius: T.r.pill, border: 'none',
              cursor: 'pointer', fontFamily: 'inherit',
              background: props.value === value ? T.text : 'rgba(128,128,128,.16)',
              color: props.value === value ? '#000' : T.text2,
            },
          }, label)));
      }

      /** 输入框：占满一行（路径/URL 都长）。 */
      const settingsInput = {
        width: '100%', boxSizing: 'border-box', padding: '8px 11px', fontSize: T.fs.small,
        color: T.text, background: '#2c2c2e', border: 'none', borderRadius: T.r.sm, fontFamily: 'inherit',
      };

      function SettingField(props) {
        return h('div', { style: { marginTop: T.sp.md, display: 'grid', gap: T.sp.sm } }, [
          h('span', { key: 'l', style: { fontSize: T.fs.small, color: T.text2 } }, props.label),
          h('input', {
            key: 'i',
            style: settingsInput,
            value: props.value,
            placeholder: props.placeholder,
            onChange: (e) => props.onChange(e.target.value),
          }),
        ]);
      }

      /** 一组设置：卡片外壳 + 12.5px 组标题。 */
      function SettingGroup(props) {
        return h('div', {
          style: {
            background: 'rgba(128,128,128,.06)', borderRadius: T.r.card, padding: '16px 20px',
            boxShadow: T.hair,
          },
        }, [
          h('div', {
            key: 't',
            style: { fontSize: T.fs.small, fontWeight: 600, color: T.text2, letterSpacing: '.02em', marginBottom: T.sp.sm },
          }, props.title),
          props.children,
        ]);
      }

      /**
       * 设置（v1.2 重做）：四组 —— 外观 / 卡片 / 数据源 / 版本与更新。
       * 纪律：开关只有标签不带解释文字；输入框用 placeholder 给例子；
       * 只有「诊断」保留长文本，那是排错用的。
       */
      function SettingsDialog(props) {
        const s = props.settings;
        const set = (patch) => props.onChange({ ...s, ...patch });
        const clock = props.clock ?? {};
        // 天气一句话状态：只保留「正常 / 用缓存 / 取不到」三态 + 时间，不做花哨展示。
        const wd = props.weatherDiag;
        const weatherLine = !wd ? '' : wd.cached
          ? `天气：${wd.failed ? '这次没取到，用的是上次的数据' : '正常'} · ${relTime(wd.cached.at)}更新`
          : `天气：取不到${wd.failed ? ` · ${relTime(wd.failed.at)}失败过` : '（还没成功过）'}`;
        const ledgers = props.books?.ledgers ?? [];
        return h('div', {
          style: {
            position: 'fixed', inset: 0, zIndex: 9999, background: 'rgba(0,0,0,0.55)',
            display: 'flex', alignItems: 'center', justifyContent: 'center', backdropFilter: 'blur(6px)',
          },
          onClick: props.onClose,
        }, h('div', {
          style: {
            width: 560, maxWidth: '92vw', maxHeight: '80vh', display: 'flex', flexDirection: 'column',
            background: '#1c1c1e', color: T.text, borderRadius: T.r.pane,
            boxShadow: T.hairHi, overflow: 'hidden',
          },
          onClick: (e) => e.stopPropagation(),
        }, [
          // 头部固定：滚到底也能关
          h('div', {
            key: 'h',
            style: {
              display: 'flex', alignItems: 'center', justifyContent: 'space-between',
              padding: '16px 20px 8px', flex: 'none',
            },
          }, [
            h('div', { key: 't', style: { fontSize: T.fs.mid, fontWeight: 600 } }, '设置'),
            h('button', { key: 'x', type: 'button', className: 'lh-pane-x', onClick: props.onClose, 'aria-label': '关闭' }, '×'),
          ]),
          h('div', {
            key: 'b',
            style: {
              flex: '1 1 auto', minHeight: 0, overflow: 'auto', padding: '0 20px 20px',
              display: 'grid', gap: T.sp.xxl, alignContent: 'start',
            },
          }, [
            /* ---------------- 外观 ---------------- */
            h(SettingGroup, { key: 'look', title: '外观' }, [
              h(SettingRow, { key: 'bg', label: '背景' },
                h(SegButtons, {
                  value: s.background,
                  onChange: (v) => set({ background: v }),
                  options: [['none', '无'], ['gradient', '渐变'], ['solid', '纯色'], ['image', '图片']],
                })),
              s.background === 'gradient'
                ? h(SettingRow, { key: 'g', label: '渐变' },
                  h(SegButtons, {
                    value: s.gradient,
                    onChange: (v) => set({ gradient: v }),
                    options: [['aurora', '极光'], ['dusk', '暮色'], ['forest', '森林']],
                  }))
                : null,
              s.background === 'solid'
                ? h(SettingField, {
                  key: 'sc', label: '纯色值', value: s.solidColor,
                  placeholder: '#000000', onChange: (v) => set({ solidColor: v }),
                })
                : null,
              s.background === 'image'
                ? h(SettingField, {
                  key: 'bi', label: '背景图片 URL', value: s.bgImage,
                  placeholder: 'https://…', onChange: (v) => set({ bgImage: v }),
                })
                : null,
              h(SettingRow, { key: 'wh', label: '天气小时数' },
                h(SegButtons, {
                  value: s.weatherHours,
                  onChange: (v) => set({ weatherHours: v }),
                  options: [4, 6, 8, 10, 12].map((n) => [n, String(n)]),
                })),
            ]),

            /* ---------------- 卡片 ---------------- */
            h(SettingGroup, { key: 'cards', title: '卡片' }, [
              h(SettingRow, { key: 'w', label: '体重' },
                h(Switch, { value: weightOnOf(s), label: '体重卡', onChange: (v) => set({ weightOn: v }) })),
              h(SettingRow, { key: 't', label: '任务' },
                h(Switch, { value: s.tasksOn !== false, label: '任务卡', onChange: (v) => set({ tasksOn: v }) })),
              h(SettingRow, { key: 'b', label: '记账' },
                h(Switch, { value: s.booksOn !== false, label: '记账卡', onChange: (v) => set({ booksOn: v }) })),
            ]),

            /* ---------------- 数据源 ---------------- */
            h(SettingGroup, { key: 'src', title: '数据源' }, [
              h(SettingField, {
                key: 'chat', label: '网页对话地址', value: s.chatUrl,
                placeholder: 'https://chat.deepseek.com/', onChange: (v) => set({ chatUrl: v }),
              }),
              h(SettingField, {
                key: 'books', label: '记账数据库', value: s.booksDbPath,
                placeholder: 'D:\\beecount\\data\\beecount.db', onChange: (v) => set({ booksDbPath: v }),
              }),
              ledgers.length > 1
                ? h(SettingRow, { key: 'ledger', label: '主账本' }, h('select', {
                  value: s.booksLedgerId || ledgers[0].id,
                  onChange: (e) => set({ booksLedgerId: e.target.value }),
                  style: { ...settingsInput, width: 200 },
                }, ledgers.map((l) => h('option', { key: l.id, value: l.id }, l.name))))
                : null,
              h(SettingRow, { key: 'loc', label: '天气位置' }, [
                h('button', {
                  key: 'g',
                  type: 'button',
                  onClick: () => {
                    if (!navigator.geolocation) { props.onLocateError('浏览器不支持定位'); return; }
                    navigator.geolocation.getCurrentPosition(
                      (pos) => props.onLocate(pos.coords.latitude, pos.coords.longitude),
                      (e) => props.onLocateError(e?.message ?? '定位失败'),
                      { timeout: 8000 },
                    );
                  },
                  style: {
                    fontSize: T.fs.small, padding: '5px 12px', borderRadius: T.r.pill, border: 'none',
                    cursor: 'pointer', background: 'rgba(128,128,128,.16)', color: T.text2,
                  },
                }, '使用我的位置'),
                props.locationLat
                  ? h('span', { key: 'c', style: S.dim }, `${props.locationLat.toFixed(2)}, ${props.locationLon.toFixed(2)}`)
                  : null,
              ]),
              props.locateError
                ? h('div', { key: 'le', style: { ...S.dim, color: '#ff453a', marginTop: 6 } }, props.locateError)
                : null,
            ]),

            /* ---------------- 版本与更新 ---------------- */
            h(SettingGroup, { key: 'about', title: '版本与更新' }, [
              h('div', { key: 'cur', style: { ...S.dim, lineHeight: 1.8 } },
                `Host v${props.version || '未知'} · 页面 v${BUILD}`
                + (props.version && props.version !== BUILD ? '（页面资源还是旧的，按 Ctrl+R 刷新）' : '')),
              h('div', { key: 'st', style: { ...S.dim, lineHeight: 1.8 } }, updateStatusText(props.update)),
              h('div', { key: 'ck', style: S.dim }, updateCheckedText(props.update)),
              props.update?.notes
                ? h('div', {
                  key: 'notes',
                  style: { ...S.dim, marginTop: 8, lineHeight: 1.65, whiteSpace: 'pre-wrap', maxHeight: 96, overflow: 'hidden' },
                }, props.update.notes)
                : null,
              h('div', { key: 'acts', style: { display: 'flex', gap: 10, alignItems: 'center', marginTop: 10, flexWrap: 'wrap' } }, [
                h('button', {
                  key: 'b',
                  type: 'button',
                  disabled: Boolean(props.updateBusy),
                  onClick: props.onCheckUpdate,
                  style: {
                    fontSize: T.fs.small, padding: '5px 12px', borderRadius: T.r.pill, border: 'none',
                    cursor: props.updateBusy ? 'default' : 'pointer',
                    background: 'rgba(128,128,128,.16)', color: T.text2,
                    opacity: props.updateBusy ? 0.5 : 1,
                  },
                }, props.updateBusy ? '检查中…' : '检查更新'),
                props.update?.hasUpdate
                  ? h('button', {
                    key: 'o',
                    type: 'button',
                    onClick: () => { if (props.update?.url) window.open(props.update.url, '_blank', 'noopener'); },
                    style: {
                      fontSize: T.fs.small, padding: '5px 12px', borderRadius: T.r.pill, border: 'none',
                      cursor: 'pointer', background: 'rgba(128,128,128,.16)', color: T.text2,
                    },
                  }, '打开发布页 ↗')
                  : null,
              ]),
              h('div', { key: 'steps', style: { ...S.dim, lineHeight: 1.7, marginTop: 10 } },
                '升级步骤：git pull → plugin_manager remove_bundle → install_bundle → 刷新页面（Host 代码必须重装才生效）'),
              h('div', { key: 'diag', style: { marginTop: 14, borderTop: `1px solid ${T.line}`, paddingTop: 12 } }, [
                h('div', { key: 'b', style: { ...S.dim, lineHeight: 1.8 } },
                  `时段分界：${clock.boundsSource === 'nowtree' ? '读自 NowTree' : '默认值'} `
                  + `${clock.bounds?.morningStart ?? '-'}/${clock.bounds?.noonStart ?? '-'}/${clock.bounds?.eveningStart ?? '-'}`
                  + ` · 当前 ${clock.label ?? '-'} ${clock.range ?? ''}`),
                h('div', { key: 'w', style: S.dim },
                  props.warnings?.length ? `⚠ ${props.warnings.join(' / ')}` : '数据源正常'),
                weatherLine ? h('div', { key: 'wx', style: S.dim }, weatherLine) : null,
              ]),
            ]),
          ]),
        ]));
      }

      /* ------------------------------------------------------------ 收件箱弹窗 */

      /**
       * 「+」→ 记一条到 NowTree 的 Inbox（v1.1.8）。
       *
       * 为什么是弹窗而不是标题行里塞个输入框：要填「标题 + 备注」两栏，标题行只有 13px 高；
       * 而且这是 LifeHud **唯一一处往别人的库里写**，值得一次明确的动作。
       * 只发一次 POST：成功立刻关窗 + toast；失败把 Host 的中文原因原样显示，不自动重试。
       */
      function InboxDialog(props) {
        const [title, setTitle] = React.useState('');
        const [note, setNote] = React.useState('');
        const [busy, setBusy] = React.useState(false);
        const [err, setErr] = React.useState(null);
        const titleRef = React.useRef(null);
        React.useEffect(() => {
          try { titleRef.current?.focus(); } catch { /* 某些环境不支持 focus，忽略 */ }
        }, []);

        const field = { display: 'grid', gap: 8, marginBottom: 16, fontSize: 13.5 };
        const input = {
          width: '100%', boxSizing: 'border-box', padding: '8px 11px', fontSize: 13.5,
          color: T.text, background: '#2c2c2e', border: 'none', borderRadius: 10,
          fontFamily: 'inherit',
        };
        const pill = (primary) => ({
          fontSize: 13, padding: '8px 18px', borderRadius: 980, border: 'none',
          cursor: busy ? 'default' : 'pointer', opacity: busy ? 0.6 : 1,
          background: primary ? T.text : '#2c2c2e', color: primary ? '#000' : T.text2,
        });

        const submit = async () => {
          if (busy) return;
          const clean = title.trim();
          if (!clean) { setErr('标题不能为空'); return; }
          setBusy(true);
          setErr(null);
          try {
            const res = await fetch(INBOX_URL, {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ title: clean, note }),
            });
            const payload = await res.json().catch(() => null);
            if (!res.ok || !payload?.ok) throw new Error(payload?.error ?? `HTTP ${res.status}`);
            props.onDone(payload.task ?? { title: clean });
          } catch (e) {
            setErr(e?.message ?? String(e));
            setBusy(false);
          }
        };

        return h('div', {
          style: {
            position: 'fixed', inset: 0, zIndex: 9999, background: 'rgba(0,0,0,0.55)',
            display: 'flex', alignItems: 'center', justifyContent: 'center', backdropFilter: 'blur(6px)',
          },
          onClick: busy ? undefined : props.onClose,
        }, h('div', {
          style: {
            width: 420, maxWidth: '92vw', background: '#1c1c1e', color: T.text, borderRadius: 22,
            padding: 22, border: '1px solid rgba(255,255,255,0.08)',
          },
          onClick: (e) => e.stopPropagation(),
        }, [
          h('div', {
            key: 'h',
            style: { display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', marginBottom: 16 },
          }, [
            h('div', { key: 't', style: { fontSize: 17, fontWeight: 600 } }, '记一条到收件箱'),
            h('button', { key: 'x', type: 'button', style: S.btn, onClick: props.onClose }, '取消'),
          ]),
          h('div', { key: 'title', style: field }, [
            h('div', { key: 'l', style: { color: T.text2 } }, '标题'),
            h('input', {
              key: 'i',
              ref: titleRef,
              style: input,
              value: title,
              maxLength: 200,
              placeholder: '想到什么就写什么',
              onChange: (e) => setTitle(e.target.value),
              onKeyDown: (e) => { if (e.key === 'Enter') { e.preventDefault(); void submit(); } },
            }),
          ]),
          h('div', { key: 'note', style: field }, [
            h('div', { key: 'l', style: { color: T.text2 } }, '备注'),
            h('textarea', {
              key: 'i',
              style: { ...input, minHeight: 74, resize: 'vertical', lineHeight: 1.5 },
              value: note,
              maxLength: 2000,
              placeholder: '补充说明（可以空着）',
              onChange: (e) => setNote(e.target.value),
            }),
          ]),
          h('div', { key: 'hint', style: { ...S.dim, marginBottom: 12 } },
            '记到 NowTree 的 Inbox：不分类、不排时段，之后在 NowTree 里再整理'),
          err ? h('div', { key: 'e', style: { fontSize: 12.5, color: '#ff453a', marginBottom: 10 } }, err) : null,
          h('div', { key: 'acts', style: { display: 'flex', justifyContent: 'flex-end', gap: 10 } }, [
            h('button', { key: 'c', type: 'button', style: pill(false), onClick: props.onClose }, '取消'),
            h('button', {
              key: 's', type: 'button', style: pill(true), disabled: busy, onClick: () => void submit(),
            }, busy ? '记录中…' : '记到收件箱'),
          ]),
        ]));
      }

      /* ---------------------------------------------------------------- 页面 */

      function createPage(ctx) {
        return function Page() {
          const { loading, data, error, reload } = useHud();
          const [settings, setSettings] = React.useState(readSettings);
          const [showSettings, setShowSettings] = React.useState(false);
          // 卡片开关（v1.2）：体重 / 任务 / 记账。专注、热力、天气、会话、倒计时常开。
          const weightOn = weightOnOf(settings);
          const tasksOn = settings.tasksOn !== false;
          const booksOn = settings.booksOn !== false;
          const weight = useWeight(weightOn);
          const { detail, open, close } = useDetailLayer();
          // Host 读不到 localStorage：挂载时把记账相关设置推过去一次，
          // 否则「填好路径 → 刷新页面」之后 Host 仍然以为没配（卡片一直降级）。
          // 反向也补一次：Host 上已经配好、而浏览器这边空着（换机器 / 清了 localStorage），
          // 就把 Host 的值拉回来填进设置——不然后面随便改个开关都会把空路径推回去，卡片又降级。
          React.useEffect(() => {
            let alive = true;
            fetch(SETTINGS_URL, { headers: { accept: 'application/json' } })
              .then((res) => (res.ok ? res.json() : null))
              .then((payload) => {
                const host = payload?.settings ?? null;
                if (!alive || !host) return;
                setSettings((current) => {
                  const next = { ...current };
                  let changed = false;
                  if (!next.booksDbPath && host.booksDbPath) { next.booksDbPath = String(host.booksDbPath); changed = true; }
                  if (!next.booksLedgerId && host.booksLedgerId) { next.booksLedgerId = String(host.booksLedgerId); changed = true; }
                  if (!changed) return current;
                  writeSettings(next);
                  return next;
                });
              })
              .catch(() => {});
            void syncHostSettings(readSettings(), { omitEmptyPath: true });
            return () => { alive = false; };
          }, []);
          const [locateError, setLocateError] = React.useState(null);
          const [toast, setToastText] = React.useState(null);
          const toastTimer = React.useRef(null);
          // 检查更新的结果：初始值 = 上次手动查到的快照（版本变了会自动作废）。
          // 页面加载**不发** /update 请求（用户选择「只在设置里手动点」）。
          const [updateState, setUpdateState] = React.useState(readUpdateSnapshot);
          const [updateBusy, setUpdateBusy] = React.useState(false);
          // 收件箱弹窗（任务卡右上角「+」）
          const [showInbox, setShowInbox] = React.useState(false);

          const say = React.useCallback((text) => {
            setToastText(text);
            if (toastTimer.current) clearTimeout(toastTimer.current);
            toastTimer.current = setTimeout(() => setToastText(null), 3600);
          }, []);

          React.useEffect(() => () => {
            if (toastTimer.current) clearTimeout(toastTimer.current);
          }, []);

          /**
           * 手动检查更新：点了就真打一次 GitHub（Host 不做 TTL 缓存，只做并发单飞）。
           * 结果同时进 state 与 localStorage；失败也只提示，不影响页面其它部分。
           */
          const checkUpdate = React.useCallback(async () => {
            if (updateBusy) return;
            setUpdateBusy(true);
            try {
              const res = await fetch(UPDATE_URL, { headers: { accept: 'application/json' } });
              if (!res.ok) throw new Error(`HTTP ${res.status}`);
              const snapshot = await res.json();
              setUpdateState(snapshot);
              writeUpdateSnapshot(snapshot);
              if (snapshot?.hasUpdate) say(`发现新版本 v${snapshot.latest}`);
              else if (snapshot?.ahead) say(`本地 v${snapshot.current} 比远端新（这个版本还没发布）`);
              else if (snapshot?.reason && snapshot.reason !== 'disabled') say(updateReasonText(snapshot.reason));
              else say(snapshot?.latest ? `已是最新 v${snapshot.latest}` : '远端还没有版本号');
            } catch (e) {
              say(`检查更新失败：${e?.message ?? e}`);
            } finally {
              setUpdateBusy(false);
            }
          }, [updateBusy, say]);

          const onChangeSettings = (value) => {
            setSettings(value);
            writeSettings(value);
            // 记账库路径/主账本/开关必须让 Host 也知道（读取库、组装 /hud 都在 Host 侧）。
            void syncHostSettings(value);
          };

          /**
           * 顶部「刷新」：一次动作同时刷新 HUD 快照与体重。
           * 两边都带 force：体重跳过 Host 的 10 分钟云缓存（刚踩秤立刻可见）；
           * HUD 侧 force 让**天气**跳过 TTL 与失败冷却（v1.1.8）——以前冷却期内点刷新
           * 只会拿回上一次的旧值，于是「点了几次刷新，卡片还是那份旧预报」。
           * （hudCache 只在请求成功时被替换：失败时页面继续显示上一次的数据。）
           */
          const onRefresh = () => {
            reload(true);
            weight.reload(true);
          };

          const onLocate = async (latitude, longitude) => {
            setLocateError(null);
            try {
              const res = await fetch(SETTINGS_URL, {
                method: 'POST', headers: { 'content-type': 'application/json' },
                body: JSON.stringify({ settings: { latitude, longitude } }),
              });
              const payload = await res.json();
              if (!payload.ok) throw new Error(payload.error ?? '保存失败');
              hudCache = null;
              prefetch = null;
              reload();
              say('位置已更新');
            } catch (e) {
              setLocateError(e?.message ?? String(e));
            }
          };

          const openSession = async (session) => {
            let exists = true;
            try {
              const res = await fetch(`${SESSION_EXISTS_URL}?id=${encodeURIComponent(session.id)}`);
              const payload = await res.json();
              if (payload?.ok) exists = payload.exists !== false;
            } catch { /* network hiccup */ }
            if (!exists) {
              say(`「${session.title}」已经不存在了（可能被删除或归档）`);
              return;
            }
            const ui = ctx?.uiWorkspace;
            if (!ui || typeof ui.openSession !== 'function') {
              say('DSH 未暴露会话切换能力，无法跳转');
              return;
            }
            try {
              ui.openSession(session.id);
            } catch (e) {
              say(`打开失败：${e?.message ?? e}`);
            }
          };

          const clock = data?.clock ?? {};
          const tasks = data?.tasks ?? { items: [] };
          const weather = data?.weather;
          const sessions = data?.sessions ?? [];
          const focus = data?.focus;
          const nowMonth = new Date().getMonth() + 1;

          const openChat = () => window.open(settings.chatUrl || 'https://chat.deepseek.com/', '_blank', 'noopener');

          /* ---- 卡片 ---- */
          // 天气卡那句时效备注：**只看数据有多旧**，不看「上次请求成没成」（v1.1.10 改）。
          // 以前是「上次失败就提示」，于是 10 分钟没取到也会在卡片上报一次警——但天气是预报，
          // 十几分钟前取的照样能用，频繁报警只会让人对这句提示脱敏（2026-11-20 用户反馈）。
          // 现在：< 1 小时不吭声；1–23 小时说「已 N 小时没更新」；≥ 24 小时说「N 天前的」。
          const weatherDiag = data?.weatherDiag ?? null;
          const weatherNote = weatherNoteOf({
            cachedAt: weatherDiag?.cached?.at,
            failedAt: weatherDiag?.failed?.at,
          });
          // 数据够旧时，逐小时条里那一格就别自称「现在」了
          const weatherStale = Boolean(weatherDiag?.cached?.at)
            && Date.now() - weatherDiag.cached.at >= WEATHER_QUIET_MS;

          const weatherCard = h(Card, {
            key: 'weather',
            units: 3,
            style: {
              background: 'linear-gradient(135deg, #0b2545 0%, #123a63 55%, #1d5b8f 100%)',
              color: '#ffffff',
            },
            title: '天气',
            titleStyle: { color: '#9ec6ee' },
          }, h('div', { key: 'wcol', style: { display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0 } }, [
            weather
              ? h('div', { key: 'wb', style: { display: 'flex', flexDirection: 'column', alignItems: 'stretch', gap: 12, justifyContent: 'center', flex: '1 1 auto', minHeight: 0 } }, [
                // 上：大温度 + 一句话 +（断线时）数据时效；下：连续 8 小时（竖排，窄卡也不挤）
                h('div', { key: 'left', style: { flex: '0 0 auto', minWidth: 0 } }, [
                  h('div', { key: 'row', style: { display: 'flex', alignItems: 'baseline', gap: 10 } }, [
                    h(WeatherIcon, { key: 'i', kind: weather.nowIcon ?? 'cloud', size: 26 }),
                    h('div', { key: 'n', style: { fontSize: 38, fontWeight: 600, letterSpacing: '-0.04em', lineHeight: 1 } }, `${Math.round(weather.now)}`),
                    h('div', { key: 'u', style: { fontSize: 12.5, color: '#c9def5' } }, `℃ ${weather.nowText ?? ''}`),
                  ]),
                  h('div', { key: 's', style: { fontSize: 12, color: '#c9def5', marginTop: 4 } }, weather.summary),
                  // 时效提示紧贴温度：贴在卡片右下角离数字太远，等于没写（v1.1.8 用户实测）。
                  // v1.1.10 起只有「数据真的旧了」才出现（≥1 小时），措辞也不再是"取不到"。
                  weatherNote
                    ? h('div', {
                      key: 'wn',
                      title: weatherNote.title,
                      style: {
                        fontSize: 11.5, marginTop: 5, lineHeight: 1.5, opacity: 0.9,
                        color: weatherNote.warn ? '#ffd9a0' : '#9ec6ee',
                      },
                    }, weatherNote.text)
                    : null,
                ]),
                h('div', { key: 'right', style: { flex: '0 0 auto', minWidth: 0 } },
                  h(HourlyStrip, {
                    key: 'hs', hourly: weather.hourly, nowIndex: weather.nowIndex, count: settings.weatherHours,
                    stale: weatherStale,
                  })),
              ])
              : h('div', { key: 'e', style: { ...S.empty, color: '#c9def5' } }, '天气取不到'),
          ]));

          const tasksCard = tasksOn ? h(Card, {
            key: 'tasks',
            units: 3,
            title: '当前时段任务',
            // 右上角「+」：直接记一条到 NowTree 的 Inbox（v1.1.8，唯一的写入路径）。
            action: h('button', {
              type: 'button',
              title: '记一条到 NowTree 收件箱',
              'aria-label': '记一条到 NowTree 收件箱',
              onClick: () => setShowInbox(true),
              style: {
                width: 22, height: 22, borderRadius: 11, padding: 0, border: 'none', cursor: 'pointer',
                display: 'flex', alignItems: 'center', justifyContent: 'center',
                background: 'rgba(128,128,128,0.16)', color: T.text2,
                transition: 'background .15s ease, color .15s ease',
              },
              onMouseEnter: (e) => {
                e.currentTarget.style.background = 'rgba(128,128,128,0.3)';
                e.currentTarget.style.color = T.text;
              },
              onMouseLeave: (e) => {
                e.currentTarget.style.background = 'rgba(128,128,128,0.16)';
                e.currentTarget.style.color = T.text2;
              },
            }, h('svg', {
              key: 'plus', width: 12, height: 12, viewBox: '0 0 12 12', 'aria-hidden': 'true', focusable: 'false',
            }, h('path', {
              d: 'M6 1.6v8.8M1.6 6h8.8', stroke: 'currentColor', strokeWidth: 1.7, strokeLinecap: 'round',
            }))),
          }, h('div', {
            key: 'w', style: { display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0 },
          }, [
            tasks.items.length === 0
              ? h('div', { key: 'e', style: { ...S.empty, flex: '1 1 auto' } }, `${clock.label ?? '这个时段'}没有安排任务`)
              : h('div', { key: 'items', style: { flex: '1 1 auto', minHeight: 0 } },
                tasks.items.slice(0, 5).map((item) => h('div', {
                  key: item.id, style: { ...S.item, padding: '7px 0' },
                }, [
                  h('span', { key: 'd', style: { width: 6, height: 6, borderRadius: 3, background: T.text2, flex: 'none' } }),
                  h('span', { key: 't', style: { flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, item.title),
                ]))),
            tasks.items.length > 5
              ? h('div', { key: 'm', style: S.more }, `余下 ${tasks.items.length - 5} 条`)
              : null,
            // v1.2：删掉「NowTree 收件箱 N 条」——它只是录入后的下落反馈，
            // 而「+」成功后的 toast 已经在说同一件事（宪法第 1 条）。
          ])) : null;

          // 专注卡（v1.2 起常开、可点开详情）：
          // 「连续最长」（v1.1.8，原来叫「最长」）= 同一应用连续使用最久的一段；
          // 老口径是「单个窗口事件」，换个视频标题一变就断，于是 27 分钟连续看 B 站只报 10 分钟。
          const focusCard = h(Card, { key: 'focus', units: 3, title: '专注', onOpen: open('focus') },
            focus?.available
              ? h('div', { key: 'body', style: { display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0 } }, [
                h('div', { key: 'bars', style: { flex: '1 1 auto', minHeight: 0 } },
                  h(BarRows, { items: focus.top, limit: 4 })),
                focus.longest?.app && focus.longest?.minutes > 0
                  ? h('div', {
                    key: 'longest',
                    style: {
                      ...S.dim, flex: 'none', marginTop: 8, overflow: 'hidden',
                      textOverflow: 'ellipsis', whiteSpace: 'nowrap',
                    },
                    title: `同一应用连续使用最久的一段（中间切走不超过 1 分钟算连续，已扣掉离开时间）`
                      + (focus.longest.title ? `\n${focus.longest.title}` : ''),
                  }, `连续最长：${focus.longest.app} · ${fmtDuration(focus.longest.minutes)}`)
                  : null,
              ])
              : h('div', { key: 'e', style: S.empty }, '还没有采集到数据'));

          const heatCard = h(Card, { key: 'heat', units: 3, title: `${nowMonth}月活跃热力` },
            h(MonthHeat, { days: data?.heatmap ?? [] }));

          const sessionsCard = h(Card, { key: 'sessions', units: 3, title: '最近会话' },
            sessions.length === 0
              ? h('div', { key: 'e', style: S.empty }, '还没有会话')
              : h('div', { key: 'l', style: { display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0 } },
                sessions.slice(0, 5).map((s, index) => h('div', {
                  key: s.id + s.at,
                  style: {
                    ...S.item, cursor: 'pointer', flex: '1 1 0', minHeight: 24,
                    borderTop: index === 0 ? 'none' : `1px solid ${T.line}`,
                    borderRadius: 0, padding: '3px 0',
                  },
                  onMouseEnter: (e) => { e.currentTarget.style.opacity = '0.65'; },
                  onMouseLeave: (e) => { e.currentTarget.style.opacity = '1'; },
                  onClick: () => openSession(s),
                }, [
                  s.running ? h(Spinner, { key: 'sp' }) : null,
                  h('span', {
                    key: 't',
                    style: {
                      flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap', fontSize: 13,
                    },
                  }, s.title),
                  h('span', { key: 'a', style: { ...S.dim, flex: 'none' } }, relTime(s.at)),
                ]))));

          const countdownCard = h(Card, { key: 'countdown', units: 3, title: '倒计时' },
            h(CountdownBody, { initial: data?.countdown ?? null }));

          // 体重卡：2 宽，可点开详情（详情走只读出口，不触发云端同步）。
          // 关掉时返回 null，墙自动收拢、不留空位。
          const weightCard = weightOn
            ? h(Card, {
              key: 'weight',
              units: 3,
              title: '体重',
              onOpen: open('weight'),
            }, h(WeightBody, { data: weight.data, loading: weight.loading }))
            : null;

          // 记账卡（v1.2）：只读本机蜂记账的库，数据由 /hud 的 books 字段下发。
          // 降级只影响这一张卡（一行「读不到记账数据」），页面其余照常。
          const booksCard = booksOn
            ? h(Card, {
              key: 'books',
              units: 3,
              title: '记账',
              onOpen: open('books'),
            }, h(BooksBody, { data: data?.books ?? null }))
            : null;

          // 4 列下的排布（dense 回填）：天气(2)+体重(2) / 专注(2)+记账(2) / 任务+会话+倒计时+热力
          const wall = h('div', {
            key: 'wall',
            className: `lh-wall${detail ? ' is-blurred' : ''}`,
            inert: detail ? '' : undefined,
          }, [
            weatherCard,
            weightCard,
            tasksCard,
            focusCard,
            booksCard,
            sessionsCard,
            countdownCard,
            heatCard,
          ].filter(Boolean));
          // 容器查询的锚：@container 只能作用在容器的后代上
          const wallBox = h('div', { key: 'wallbox', className: 'lh-wall-box' }, wall);

          return h('div', { style: { ...S.page, background: T.bg, ...backgroundStyle(settings) } }, [
            h('style', { key: 'css' }, CSS),
            h('div', { key: 'hdr', style: S.header }, [
              h('div', { key: 'b' }, h('div', { style: S.brand }, 'LifeHud')),
              h('div', { key: 'r', style: S.headRight }, [
                h('div', { key: 'c' }, [
                  h('div', { key: 't', style: S.clockTime }, clock.hhmm ?? '--:--'),
                  h('div', { key: 'd', style: S.clockDate }, clock.date ?? ''),
                ]),
              ]),
            ]),

            h('div', { key: 'tb', style: S.toolbar }, [
              h('button', { key: 'ov', type: 'button', style: { ...S.tab, ...S.tabActive } }, '总览'),
              h('button', { key: 'chat', type: 'button', style: S.tab, onClick: openChat, title: settings.chatUrl }, '网页对话 ↗'),
              h('button', { key: 's', type: 'button', style: { ...S.tab, marginLeft: 'auto' }, onClick: () => setShowSettings(true) }, '设置'),
              h('button', { key: 'rf', type: 'button', style: S.tab, onClick: onRefresh }, '刷新'),
              // 版本号：平时是纯文本；只有「上次手动检查发现了新版」时才变成可点的小标记，
              // 点开设置看升级步骤（不直接跳外站，避免把「发布页」当成「安装器」）。
              updateState?.hasUpdate && !updateState.stale
                ? h('button', {
                  key: 'v', type: 'button',
                  style: { ...S.tab, fontSize: T.fs.small, fontWeight: 600 },
                  title: `有新版本 v${updateState.latest}，点击查看升级步骤`,
                  onClick: () => setShowSettings(true),
                }, `v${BUILD} ↓ v${updateState.latest}`)
                : h('span', {
                  key: 'v',
                  style: { fontSize: T.fs.small, color: T.text2 },
                  title: '客户端构建版本',
                }, `v${BUILD}`),
            ]),

            error ? h('div', { key: 'err', style: S.err }, `数据源异常：${error}（显示上次缓存）`) : null,
            loading && !data
              ? h('div', { key: 'loading', style: S.empty }, '加载中…')
              : wallBox,

            // 浮层必须挂在墙外面：墙加了 filter 之后会成为 fixed 后代的包含块。
            h(DetailLayer, {
              key: 'detail', detail, onClose: close,
              booksUrl: booksUrlOf(settings), books: data?.books ?? null,
            }),

            h(Toast, { key: 'toast', text: toast }),
            showInbox ? h(InboxDialog, {
              key: 'inbox',
              onClose: () => setShowInbox(false),
              onDone: (task) => {
                setShowInbox(false);
                say(`已记到 NowTree 收件箱：${task?.title ?? ''}`);
                // 普通刷新即可（不要 force：这条路径不需要为了一个计数去打天气）。
                reload();
              },
            }) : null,
            showSettings ? h(SettingsDialog, {
              key: 'dlg', settings, onChange: onChangeSettings,
              onClose: () => setShowSettings(false),
              clock, warnings: data?.warnings ?? [],
              weatherDiag: data?.weatherDiag ?? null,
              locationLat: data?.location?.latitude ?? null,
              locationLon: data?.location?.longitude ?? null,
              onLocate, locateError,
              version: data?.version ?? null,
              update: updateState,
              updateBusy,
              onCheckUpdate: checkUpdate,
              books: data?.books ?? null,
            }) : null,
          ]);
        };
      }

      function PanelIcon(props) {
        const size = typeof props?.size === 'number' ? props.size : 16;
        return h('svg', {
          width: size, height: size, viewBox: '0 0 24 24', fill: 'none',
          stroke: 'currentColor', strokeWidth: 1.7, strokeLinejoin: 'round',
          'aria-hidden': 'true', focusable: 'false',
        }, [
          h('rect', { key: 'a', x: 3.5, y: 3.5, width: 7.5, height: 7.5, rx: 1.6 }),
          h('rect', { key: 'b', x: 13, y: 3.5, width: 7.5, height: 7.5, rx: 1.6 }),
          h('rect', { key: 'c', x: 3.5, y: 13, width: 7.5, height: 7.5, rx: 1.6 }),
          h('rect', { key: 'd', x: 13, y: 13, width: 7.5, height: 7.5, rx: 1.6 }),
        ]);
      }

      function apply(ctx) {
        try {
          ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
            name: 'sidebar.panellist', id: PANEL_ID, order: 20, locale: NS,
            label: () => 'LifeHud',
          }, PanelIcon));
        } catch (error) {
          console.error('[lifehud] sidebar entry registration failed', error);
        }
        try {
          ctx.effect(() => ctx.locale.register(NS, { zh: {}, en: {} }), 'lifehud:dictionaries');
        } catch { /* ignore */ }
        try {
          void fetchHud();
        } catch { /* ignore */ }
        try {
          // 体重预取：尊重 localStorage 里的开关（关了就不打 /weight）
          if (weightOnOf(readSettings())) void fetchWeight();
        } catch { /* ignore */ }
        try {
          ctx.slots.inject('main', () => ctx.slots.register({ name: 'main', key: PANEL_ID, locale: NS }, createPage(ctx)));
        } catch (error) {
          console.error('[lifehud] main panel registration failed', error);
        }
      }

      return { inject: ['slots', 'locale', 'workspaces', 'sessions', 'uiWorkspace'], apply };
    },
  });
}
