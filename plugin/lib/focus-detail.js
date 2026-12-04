/**
 * 专注详情（v1.2）：`capture.db` → 「今天过得怎么样」的聚合。
 *
 * 与卡片上的专注数据刻意不同口径（D26）：
 *   - 卡片 = 滚动 24 小时（"我现在在干什么"）；
 *   - 详情 = **本地日历日 00:00 起**（"今天过得怎么样"），或近 7 个日历日。
 * 所以两边的数字天然不同，这不是 bug。
 *
 * 复用纪律（D29）：AFK 切分、事件解析、应用显示名、连续段合并的阈值
 * **只有 activity.js 那一份实现**，这里 import，不复制。
 * 但不复用它的聚合循环：`readOwnActivity` 只给 {focus, heatmap, idle}，
 * 没有小时桶 / 日桶 / 切换次数 / AFK 秒数，24h 还是滚动窗口。
 */
import { DatabaseSync } from 'node:sqlite';
import { existsSync } from 'node:fs';
import { captureDbPath } from './capture.js';
import { createAfkIndex, parseEventData, appDisplayName, FOCUS_RUN_GAP_MS } from './activity.js';

/** 本地日期键 `YYYY-MM-DD`。 */
function dayKey(ms) {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** 「没有采集库 / 读不出来」时的空态对象：字段齐全、逐项 0 / []（前端只判 available）。 */
function emptyFocusDetail(range) {
  return {
    ok: false,
    available: false,
    range,
    totals: { trackedSec: 0, afkSec: 0, apps: 0 },
    hourly: [],
    days: [],
    apps: [],
    switches: { count: 0, avgRunSec: 0 },
  };
}

/**
 * 把一段活跃时间按自然小时 / 自然日切开累加。
 * 长事件（比如连着写两小时代码）不能整段记到"开始的那个小时"，否则节律条会骗人。
 * @param {(key:number|string, sec:number)=>void} add
 * @param {(ms:number)=>number|string} keyOf
 * @param {number} startMs @param {number} endMs
 * @param {number} activeRatio 这段里"非 AFK"的占比
 */
function splitByBoundary(add, keyOf, startMs, endMs, activeRatio) {
  let cursor = startMs;
  let guard = 0;
  while (cursor < endMs && guard < 2000) {
    guard += 1;
    const d = new Date(cursor);
    const nextBoundary = new Date(d.getFullYear(), d.getMonth(), d.getDate(), d.getHours() + 1).getTime();
    const chunkEnd = Math.min(endMs, nextBoundary);
    add(keyOf(cursor), ((chunkEnd - cursor) / 1000) * activeRatio);
    cursor = chunkEnd;
  }
}

/**
 * @param {object} [config] Host 配置（库路径走 captureDbPath，不要直接读 config.captureDb）
 * @param {'today'|'7d'} [range]
 * @param {Record<string,string>} [aliases] 应用别名（与卡片同一套）
 * @returns {object} 见文件头与恢复契约
 */
export function readFocusDetail(config = {}, range = 'today', aliases = {}) {
  const want = range === '7d' ? '7d' : range === '30d' ? '30d' : 'today';
  const empty = emptyFocusDetail(want);
  const dbPath = captureDbPath(config);
  if (!existsSync(dbPath)) return empty;

  const now = Date.now();
  const nowDate = new Date(now);
  const todayStart = new Date(nowDate.getFullYear(), nowDate.getMonth(), nowDate.getDate()).getTime();
  const spanDays = want === '30d' ? 30 : want === '7d' ? 7 : 1;
  const from = todayStart - (spanDays - 1) * 86400000;
  const fromIso = new Date(from).toISOString();

  let winRows = [];
  let afkRows = [];
  try {
    const db = new DatabaseSync(dbPath, { readOnly: true });
    try {
      // 写句柄（采集器）随时可能落盘：只读连接也要给 busy_timeout。
      db.exec('PRAGMA busy_timeout = 3000');
      // 桶名是 currentwindow / afkstatus —— 不是 window / afk（写错的表现最阴：
      // SQL 返回 0 行 → available:false → 页面永远「还没有采集到数据」，还不报错）。
      winRows = db.prepare(`
        SELECT e.ts AS ts, e.duration AS duration, e.data AS data
          FROM events e JOIN buckets b ON b.id = e.bucket_id
         WHERE b.type = 'currentwindow' AND e.ts >= ? AND e.duration > 0
         ORDER BY e.ts`).all(fromIso);
      afkRows = db.prepare(`
        SELECT e.ts AS ts, e.duration AS duration, e.data AS data
          FROM events e JOIN buckets b ON b.id = e.bucket_id
         WHERE b.type = 'afkstatus' AND e.ts >= ? AND e.duration > 0
         ORDER BY e.ts`).all(fromIso);
    } finally {
      db.close();
    }
  } catch {
    return empty;
  }
  if (winRows.length === 0) return empty;

  /** AFK 区间（毫秒）。 */
  const afkSpans = [];
  for (const row of afkRows) {
    const data = parseEventData(row.data);
    if (!data || String(data.status) !== 'afk') continue;
    const start = Date.parse(row.ts);
    if (!Number.isFinite(start)) continue;
    afkSpans.push([start, start + Math.max(0, Number(row.duration) || 0) * 1000]);
  }
  const activeSeconds = createAfkIndex(afkSpans);

  /**
   * 被扣掉的秒数 = 「窗口开着、但人不在」的那部分时间（逐事件累加）。
   * 不要拿全天 AFK 区间求和：夜里挂着锁屏也算 AFK，那会得出「AFK 70%」这种
   * 与「追踪 6 小时」明显自相矛盾的数。这里的分母是 tracked + afk，两者都只来自窗口事件。
   */
  let afkSec = 0;

  const byApp = new Map();
  const byHour = new Array(24).fill(0);
  const byDay = new Map();
  let tracked = 0;
  /** 合并后的段数（60s 内切回来算同一段）；切换次数 = 段数 − 1。 */
  let segments = 0;
  let run = null;

  for (const row of winRows) {
    const startMs = Date.parse(row.ts);
    const duration = Number(row.duration) || 0;
    if (!Number.isFinite(startMs) || duration <= 0) continue;
    const data = parseEventData(row.data);
    if (!data) continue;

    const appRaw = String(data.app ?? '未知');
    const title = String(data.title ?? '');
    // 锁屏 / 桌面焦点不是真实工作（与卡片同一口径）。
    if (/^explorer\.exe$/i.test(appRaw) && /program manager/i.test(title)) continue;

    const endMs = startMs + duration * 1000;
    const clampStart = Math.max(startMs, from);
    const clampEnd = Math.min(endMs, now);
    if (clampEnd <= clampStart) continue;

    // 秒数扣 AFK（与 top / tracking 同一口径），再按落在窗口里的比例摊开。
    const seconds = afkSpans.length > 0 ? activeSeconds(startMs, endMs) : duration;
    const ratio = Math.max(0, Math.min(1, seconds / duration));
    const inside = ((clampEnd - clampStart) / 1000) * ratio;
    afkSec += ((clampEnd - clampStart) / 1000) * (1 - ratio);

    // 合并：同一应用相邻出现、间隔 ≤ 60s 不算断（FOCUS_RUN_GAP_MS 只有 activity.js 那一份）。
    if (run && run.app === appRaw && startMs - run.endMs <= FOCUS_RUN_GAP_MS) {
      run.endMs = Math.max(run.endMs, endMs);
    } else {
      run = { app: appRaw, endMs };
      segments += 1;
    }

    tracked += inside;
    const name = appDisplayName(appRaw, aliases);
    byApp.set(name, (byApp.get(name) ?? 0) + inside);
    if (want === 'today') {
      // 按自然小时切（跨小时的长事件不会被整段记到开始那一小时）
      splitByBoundary((hour, sec) => { byHour[hour] += sec; }, (ms) => new Date(ms).getHours(), clampStart, clampEnd, ratio);
    } else {
      splitByBoundary((key, sec) => { byDay.set(key, (byDay.get(key) ?? 0) + sec); }, dayKey, clampStart, clampEnd, ratio);
    }
  }

  const trackedSec = Math.round(tracked);
  const apps = [...byApp.entries()]
    .map(([app, sec]) => ({ app, sec: Math.round(sec), share: tracked > 0 ? Math.round((sec / tracked) * 1000) / 1000 : 0 }))
    .sort((a, b) => b.sec - a.sec)
    .slice(0, 8);

  const hourly = want === 'today'
    ? byHour.map((sec, hour) => ({ hour, sec: Math.round(sec) }))
    : [];
  const days = want === 'today'
    ? []
    : Array.from({ length: spanDays }, (_, i) => {
      const key = dayKey(from + i * 86400000);
      return { date: key, sec: Math.round(byDay.get(key) ?? 0) };
    });

  return {
    ok: true,
    available: true,
    range: want,
    totals: { trackedSec, afkSec: Math.round(afkSec), apps: byApp.size },
    hourly,
    days,
    apps,
    switches: {
      count: Math.max(0, segments - 1),
      avgRunSec: segments > 0 ? Math.round(tracked / segments) : 0,
    },
  };
}
