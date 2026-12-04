// spike/probe-client.mjs — 浏览器端的**冒烟渲染**（不打开浏览器）。
//
//   node spike/probe-client.mjs
//
// 为什么需要它：`node --check` 只查语法；client.js 里一个拼错的标识符要到浏览器
// 渲染到那段代码时才炸（整个 LifeHud 页面白屏）。这个脚本用一个极小的 React 替身把
// 「模块加载 → apply() → 渲染卡片墙 → 点开详情层 → 打开设置」走一遍。
//
// 它**不是** React：hooks 状态按「组件路径 + 序号」存，useEffect 只在该路径首次出现时跑
// 一次（模拟 mount），setState 触发重渲染（最多 8 pass，中间让出两轮微任务给 fetch）。
// 样式、布局、事件时序一概不管 —— 那些靠真机验收。
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const repo = join(here, '..');

/* ---------------------------------------------------------------- 环境替身 */

const storage = new Map();
globalThis.localStorage = {
  getItem: (k) => (storage.has(k) ? storage.get(k) : null),
  setItem: (k, v) => storage.set(k, String(v)),
  removeItem: (k) => storage.delete(k),
};
globalThis.document = {
  hidden: false,
  addEventListener() {},
  removeEventListener() {},
  querySelector() { return null; },
  createElement() { return { style: {}, setAttribute() {}, appendChild() {}, addEventListener() {} }; },
  body: { appendChild() {} },
};
globalThis.window = globalThis;
globalThis.innerWidth = 1280;
globalThis.innerHeight = 860;
globalThis.addEventListener = () => {};
globalThis.removeEventListener = () => {};

const now = Date.now();
const dayKey = (offset) => {
  const d = new Date(now - offset * 86400000);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

const HUD = {
  ok: true,
  generatedAt: new Date(now).toISOString(),
  version: '1.2.0',
  clock: {
    hhmm: '21:04', date: '12月3日 周三', slot: 'evening', label: '晚', range: '18:00–24:00',
    bounds: { morningStart: 6, noonStart: 13, eveningStart: 18 }, boundsSource: 'nowtree',
  },
  tasks: {
    slot: 'evening', label: '晚', range: '18:00–24:00',
    items: Array.from({ length: 6 }, (_, i) => ({ id: `t${i}`, title: `任务 ${i}`, next: i === 0 })),
    inboxCount: 3,
  },
  weather: {
    now: 18, nowText: '晴', nowIcon: 'sun', summary: '晴，12–21℃', nowIndex: 0,
    hourly: Array.from({ length: 12 }, (_, i) => ({
      i, day: new Date(now).getDate(), h: (new Date(now).getHours() + i) % 24, t: 18 - i, icon: 'sun', text: '晴',
    })),
  },
  location: { latitude: 31.2, longitude: 121.4, name: null },
  sessions: [
    { id: 's1', title: '会话标题很长很长很长很长', at: now - 60000, running: true },
    { id: 's2', title: '另一个会话', at: now - 7200000, running: false },
  ],
  focus: {
    available: true, window: '24h', trackingMinutes: 132,
    top: Array.from({ length: 6 }, (_, i) => ({ app: `卡片应用${i}`, minutes: 60 - i * 5 })),
    longest: { app: '卡片应用0', title: 'x.js', minutes: 61 },
  },
  heatmap: [{ d: dayKey(0), m: 42 }, { d: dayKey(1), m: 0 }],
  idle: { window: '24h', levels: [] },
  capture: { running: true, warnings: [] },
  books: {
    ok: true, reason: null,
    ledger: { id: 'L1', name: '微信', currency: 'CNY', monthStartDay: 1 },
    ledgers: [{ id: 'L1', name: '微信', role: 'owner' }, { id: 'L2', name: '银行卡', role: 'owner' }],
    kpi: { todayExpense: 128.5, monthExpense: 2102.69, monthIncome: 3150, balance: 1047.31 },
    categories: [
      { name: '餐饮', total: 786.4, share: 0.374, txCount: 12 },
      { name: '购物', total: 512, share: 0.243, txCount: 3 },
    ],
    daily: Array.from({ length: 7 }, (_, i) => ({ date: dayKey(6 - i), expense: i * 10 })),
    recent: Array.from({ length: 10 }, (_, i) => ({
      at: `2026-12-0${(i % 3) + 1}T09:12:00`, type: i === 4 ? 'income' : 'expense',
      amount: 10 + i, note: `备注${i}`, category: '午餐', account: '微信',
    })),
    generatedAt: now,
  },
  booksDiag: { cached: { ok: true }, lastMs: 3 },
  weatherDiag: { cached: { at: now }, failed: null },
  warnings: [],
  countdown: { phase: 'idle', totalMs: 0, remainingMs: 0 },
};

const WEIGHT = {
  ok: true, stale: false, reason: null, lastSyncAt: now,
  points: Array.from({ length: 7 }, (_, i) => ({ date: dayKey(6 - i), weight_kg: 67 + i * 0.1 })),
  average: 67.3,
};

const WEIGHT_LOCAL = {
  ok: true,
  lastSyncAt: new Date(now).toISOString(),
  hasBodyComp: true,
  samples: Array.from({ length: 12 }, (_, i) => ({
    date: dayKey(11 - i),
    ts: Math.floor((now - (11 - i) * 86400000) / 1000),
    weight_kg: 67.4 + i * 0.05,
    fatRate: 12.1 + i * 0.05,
    muscleRate: 46.4 - i * 0.03,
    waterRate: 62.5,
    bmi: 21.0,
    height: 179,
  })),
};

const FOCUS = {
  ok: true, available: true, range: 'today',
  totals: { trackedSec: 18720, afkSec: 2400, apps: 6 },
  hourly: Array.from({ length: 24 }, (_, h) => ({ hour: h, sec: h * 37 })),
  days: [],
  apps: Array.from({ length: 8 }, (_, i) => ({ app: `应用${i}`, sec: 3000 - i * 300, share: 0.3 - i * 0.02 })),
  switches: { count: 42, avgRunSec: 420 },
};

const FOCUS7 = {
  ...FOCUS,
  range: '7d',
  hourly: [],
  days: Array.from({ length: 7 }, (_, i) => ({ date: dayKey(6 - i), sec: 3600 + i * 60 })),
};

const requests = [];
globalThis.fetch = async (url, opts = {}) => {
  const path = String(url);
  requests.push(`${String(opts.method ?? 'GET').toUpperCase()} ${path}`);
  const json = (value) => ({ ok: true, status: 200, json: async () => value, headers: { get: () => 'application/json' } });
  if (path.includes('/api/focus')) return json(path.includes('7d') ? FOCUS7 : FOCUS);
  if (path.includes('/api/weight?local=1')) return json(WEIGHT_LOCAL);
  if (path.includes('/api/weight')) return json(WEIGHT);
  if (path.includes('/api/hud')) return json(HUD);
  return json({ ok: true });
};

/* ------------------------------------------------------- 迷你 React（真渲染） */

const HOOK_STATE = {};
const seenEffects = new Set();
let curPath = '';
let curSlot = 0;
let dirty = false;
let effectQueue = [];

const Mini = {
  createElement(type, props, ...children) {
    const flat = [];
    for (const c of children) {
      if (Array.isArray(c)) flat.push(...c);
      else if (c !== null && c !== undefined && c !== false) flat.push(c);
    }
    return { type, props: { ...(props ?? {}), children: flat } };
  },
  useState(initial) {
    const key = `${curPath}#${curSlot}`;
    curSlot += 1;
    if (!(key in HOOK_STATE)) HOOK_STATE[key] = typeof initial === 'function' ? initial() : initial;
    const set = (next) => {
      const value = typeof next === 'function' ? next(HOOK_STATE[key]) : next;
      if (value !== HOOK_STATE[key]) {
        HOOK_STATE[key] = value;
        dirty = true;
      }
    };
    return [HOOK_STATE[key], set];
  },
  useEffect(fn, deps) {
    const key = `${curPath}#effect${curSlot}`;
    curSlot += 1;
    const signature = deps === undefined ? `every-${Math.random()}` : JSON.stringify(deps);
    if (HOOK_STATE[`${key}:sig`] !== signature) {
      HOOK_STATE[`${key}:sig`] = signature;
      effectQueue.push(fn);
    }
  },
  useRef(initial) {
    const key = `${curPath}#ref${curSlot}`;
    curSlot += 1;
    if (!(key in HOOK_STATE)) HOOK_STATE[key] = { current: initial };
    return HOOK_STATE[key];
  },
  useCallback(fn) { curSlot += 1; return fn; },
  useMemo(fn) { curSlot += 1; return fn(); },
};

const TEXT = [];

const visited = new Set();

/** vnode → 只含宿主元素的树（函数组件就地调用、返回值接到原位）。 */
function expand(node, path = '0', depth = 0) {
  if (node === null || node === undefined || node === false || node === true) return null;
  if (depth > 200) throw new Error('render 深度超过 200（可能死循环）');
  if (typeof node === 'string' || typeof node === 'number') { TEXT.push(String(node)); return node; }
  if (Array.isArray(node)) {
    return node.map((child, i) => expand(child, `${path}.${i}`, depth + 1)).filter((c) => c !== null);
  }
  if (typeof node !== 'object') return null;
  const { type, props } = node;
  if (typeof type === 'function') {
    // 路径里带组件名：同一个位置上换成另一个组件（专注 ↔ 体重详情）时不会被当成同一个实例
    const componentPath = `${path}>${type.name || 'anon'}`;
    visited.add(componentPath);
    const savedPath = curPath;
    const savedSlot = curSlot;
    curPath = componentPath;
    curSlot = 0;
    let out;
    try {
      out = type(props);
    } finally {
      curPath = savedPath;
      curSlot = savedSlot;
    }
    return expand(out, componentPath, depth + 1);
  }
  return { type, props: { ...props, children: expand(props?.children, `${path}.c`, depth + 1) } };
}

/** 卸载语义：这一轮没再出现的组件，状态清掉（相当于 React unmount）。 */
function dropUnmounted() {
  for (const key of Object.keys(HOOK_STATE)) {
    const path = key.split('#')[0];
    if (path && !visited.has(path)) delete HOOK_STATE[key];
  }
}

async function settle(component, passes = 8) {
  let tree = null;
  for (let i = 0; i < passes; i += 1) {
    dirty = false;
    TEXT.length = 0;
    effectQueue = [];
    visited.clear();
    tree = expand(Mini.createElement(component, {}), 'root');
    for (const fn of effectQueue.slice()) fn();
    await new Promise((resolve) => setTimeout(resolve, 0));
    await new Promise((resolve) => setTimeout(resolve, 0));
    dropUnmounted();
    if (!dirty) break;
  }
  return tree;
}

function walk(node, visit, depth = 0) {
  if (!node || typeof node !== 'object' || depth > 200) return;
  if (Array.isArray(node)) { node.forEach((n) => walk(n, visit, depth + 1)); return; }
  visit(node);
  walk(node.props?.children, visit, depth + 1);
}

function findCards(root) {
  const out = [];
  walk(root, (node) => { if (node.props?.role === 'button') out.push(node); });
  return out;
}

function findButton(root, label) {
  let found = null;
  walk(root, (node) => {
    if (found) return;
    const p = node.props ?? {};
    if (typeof p.onClick !== 'function') return;
    const kids = Array.isArray(p.children) ? p.children : [p.children];
    if (kids.filter((c) => typeof c === 'string').join('') === label) found = node;
  });
  return found;
}

function findByPlaceholder(root, part) {
  let found = null;
  walk(root, (node) => {
    if (found) return;
    const p = node.props ?? {};
    if (p.value !== undefined && typeof p.onChange === 'function' && String(p.placeholder ?? '').includes(part)) found = node;
  });
  return found;
}

/* ------------------------------------------------------------- 加载 client.js */

let factory = null;
globalThis.__ModuleLoader__ = { load: ({ factory: f }) => { factory = f; } };

const source = readFileSync(join(repo, 'plugin', 'client.js'), 'utf8');
const run = new Function('window', 'document', 'localStorage', 'navigator', 'fetch', 'require', source);
run(globalThis, globalThis.document, globalThis.localStorage, globalThis.navigator ?? {}, globalThis.fetch, () => Mini);
if (!factory) throw new Error('client.js 没有调用 __ModuleLoader__.load');
const mod = factory(() => Mini);

/* --------------------------------------------------------------- 断言小工具 */

let passCount = 0;
const failures = [];
async function check(name, fn) {
  try {
    const detail = await fn();
    passCount += 1;
    console.log(`PASS  ${name}${detail ? `  — ${detail}` : ''}`);
  } catch (error) {
    failures.push(name);
    console.log(`FAIL  ${name}  — ${error instanceof Error ? error.message : String(error)}`);
  }
}
const assert = (cond, message) => { if (!cond) throw new Error(message); };
const textHas = (s) => { assert(TEXT.some((t) => t.includes(s)), `渲染结果里没有「${s}」`); return s; };
const textLacks = (s) => { assert(!TEXT.some((t) => t.includes(s)), `渲染结果里不该有「${s}」`); return s; };
const textDump = () => TEXT.filter((t) => t.length < 40).slice(-25).join('|');

/* ------------------------------------------------------------------ 场景 */

let Page = null;
let lastTree = null;

await check('apply() 能跑完并注册侧栏 + 主页面', () => {
  const info = { panels: [], main: [] };
  const ctx = {
    slots: {
      inject: (name, cb) => cb(),
      register: (meta, component) => {
        if (meta.name === 'sidebar.panellist') info.panels.push({ meta, component });
        if (meta.name === 'main') info.main.push({ meta, component });
        return () => {};
      },
    },
    locale: { register: () => () => {} },
    effect: (fn) => { const d = fn(); return typeof d === 'function' ? d : () => {}; },
    get: () => null,
    logger: { warn() {}, info() {} },
  };
  mod.apply(ctx);
  assert(info.panels.length === 1, `侧栏入口注册了 ${info.panels.length} 次`);
  assert(info.main.length === 1, `主页面注册了 ${info.main.length} 次`);
  Page = info.main[0].component;
  assert(typeof Page === 'function', 'main 注册的第二个参数不是组件');
  return `inject=${(mod.inject ?? []).join(',')}`;
});

await check('首屏渲染（等 fetch 回来）没有异常', async () => {
  lastTree = await settle(Page);
  assert(lastTree, '页面组件没有返回任何节点');
  return `文本片段 ${TEXT.length} 个`;
});

await check('卡片墙：八张卡的标题都在', () => {
  for (const title of ['天气', '体重', '当前时段任务', '专注', '记账', '最近会话', '倒计时', '12月活跃热力']) {
    assert(TEXT.some((t) => t.includes(title)), `缺卡片标题：${title}`);
  }
  return '8 张';
});

await check('卡片里的数字/文案都渲染出来了', () => {
  textHas('67.6');
  textHas('¥128.5');
  textHas('本月结余');
  textHas('连续最长');
  textHas('任务 0');
  return 'ok';
});

await check('专注卡只画 4 条（第 5、6 条留给详情）', () => {
  for (const i of [0, 1, 2, 3]) textHas(`卡片应用${i}`);
  for (const i of [4, 5]) {
    assert(!TEXT.some((t) => t.includes(`卡片应用${i}`)), `卡片不该出现「卡片应用${i}」`);
  }
  return '4 条';
});

await check('v1.2 删掉的文案确实不在了', () => {
  textLacks('NowTree 收件箱');
  textLacks('最后同步');
  textLacks('最多 24 小时');
  textLacks('专注 · 最近 24 小时');
  return '4 条';
});

await check('工具条与版本号', () => {
  textHas('LifeHud');
  textHas('v1.2.0');
  return 'ok';
});

await check('只有专注 / 体重 / 记账三张卡可点（role=button）', () => {
  const cards = findCards(lastTree);
  const labels = cards.map((c) => String(c.props['aria-label'] ?? ''));
  assert(cards.length === 3, `可点卡片应为 3 张，实际 ${cards.length}：${labels.join('|')}`);
  for (const want of ['专注', '体重', '记账']) {
    assert(labels.some((l) => l.includes(want)), `缺可点卡片：${want}（${labels.join('|')}）`);
  }
  return labels.join(' / ');
});

function clickCard(label) {
  const card = findCards(lastTree).find((c) => String(c.props['aria-label'] ?? '').includes(label));
  assert(card, `没找到可点卡片：${label}`);
  card.props.onClick({ currentTarget: { getBoundingClientRect: () => ({ left: 20, top: 40, width: 300 }) } });
  assert(dirty, `点了「${label}」之后状态没有变化（open 没生效）`);
}

await check('点开专注卡 → 详情层（汇总 / 节律 / Top 8 / 切换）', async () => {
  clickCard('专注');
  lastTree = await settle(Page);
  for (const s of ['今天', '近 7 天', '近 30 天', '应用 Top 8', '切换', '追踪']) textHas(s);
  assert(requests.some((r) => r.includes('/api/focus?range=today')), '没有请求 /api/focus?range=today');
  return '专注详情 ok';
});

await check('切「近 7 天」→ 重新请求 range=7d', async () => {
  const seg = findButton(lastTree, '近 7 天');
  assert(seg, `详情里没找到「近 7 天」按钮；文本=${textDump()}`);
  seg.props.onClick();
  lastTree = await settle(Page);
  assert(requests.some((r) => r.includes('range=7d')), '切近 7 天后没有请求 range=7d');
  return 'range=7d';
});

await check('点 × 关闭 → 回到卡片墙', async () => {
  const close = findButton(lastTree, '×');
  assert(close, `浮层里没找到关闭按钮；文本=${textDump()}`);
  close.props.onClick();
  lastTree = await settle(Page);
  assert(findCards(lastTree).length === 3, '关闭后卡片墙的可点卡没回来');
  textHas('12月活跃热力');
  return 'ok';
});

await check('点开体重卡 → 体重详情（体成分 / 明细）', async () => {
  clickCard('体重');
  lastTree = await settle(Page);
  for (const s of ['7 天', '30 天', '体脂率', '肌肉率', '测量明细', 'BMI']) {
    assert(TEXT.some((t) => t.includes(s)), `体重详情缺「${s}」；文本=${textDump()}`);
  }
  assert(!TEXT.some((t) => t.includes('90 天')), '90 天 tab 应该已经删掉');
  assert(requests.some((r) => r.includes('/api/weight?local=1&days=30')), '没有请求 /api/weight?local=1&days=30');
  return '体重详情 ok';
});

await check('体重详情只要只读数据（没有 force=1）', () => {
  assert(!requests.some((r) => r.includes('/api/weight?force=1')), '发出了 force=1（会打小米云）');
  assert(requests.some((r) => r.includes('/api/weight?local=1')), '没有 local=1 请求');
  return [...new Set(requests.filter((r) => r.includes('/api/weight')))].join('；');
});

await check('点开记账卡 → KPI / 分类 / 近 7 天 / 最近 10 笔', async () => {
  clickCard('记账');
  lastTree = await settle(Page);
  for (const s of ['本月支出', '本月收入', '结余', '本月支出分类', '最近 10 笔', '餐饮']) {
    assert(TEXT.some((t) => t.includes(s)), `记账详情缺「${s}」；文本=${textDump()}`);
  }
  return '记账详情 ok';
});

await check('打开设置 → 四组都在、专注开关已消失', async () => {
  const close = findButton(lastTree, '×');
  if (close) { close.props.onClick(); lastTree = await settle(Page); }
  const settingsBtn = findButton(lastTree, '设置');
  assert(settingsBtn, `工具条上没找到「设置」；文本=${textDump()}`);
  settingsBtn.props.onClick();
  lastTree = await settle(Page);
  for (const s of ['外观', '卡片', '数据源', '版本与更新', '记账数据库', '主账本']) {
    assert(TEXT.some((t) => t.includes(s)), `设置缺「${s}」；文本=${textDump()}`);
  }
  textLacks('专注卡');
  return '四组';
});

await check('改记账库路径 → 镜像给 Host（POST /settings）', async () => {
  const before = requests.filter((r) => r.startsWith('POST /settings') || r.startsWith('POST /lifehud/api/settings')).length;
  const input = findByPlaceholder(lastTree, 'beecount');
  assert(input, `没找到记账数据库输入框；文本=${textDump()}`);
  input.props.onChange({ target: { value: 'D:\\beecount\\data\\beecount.db' } });
  lastTree = await settle(Page);
  const after = requests.filter((r) => r.startsWith('POST /settings') || r.startsWith('POST /lifehud/api/settings')).length;
  assert(after > before, `没有发出 POST /settings（before=${before} after=${after}）`);
  return `POST /settings ×${after}`;
});

/* ------------------------------------------------------------------- 收尾 */

console.log('\n' + '='.repeat(60));
const total = passCount + failures.length;
console.log(`probe-client: ${passCount}/${total} 通过`);
for (const f of failures) console.log(`  FAIL ${f}`);
console.log(`发出的请求：${[...new Set(requests)].join(' , ')}`);
process.exit(failures.length ? 1 : 0);
