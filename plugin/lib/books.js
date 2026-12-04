/**
 * 记账（v1.2）：**只读**本机蜂记账的 SQLite 库。
 *
 * 为什么不走网络（D32）：蜂记账的账务接口全要 token，浏览器还被 CORS 挡。
 * 这条链路一个网络请求都不发；库路径是设置项，空着就降级成「读不到记账数据」。
 *
 * 三条硬纪律（都是踩过的）：
 *   1. 金额是**元**（float），不是分，不要 ÷100 / ×100；
 *   2. 统计要排除 `exclude_from_stats = 1` 的账，`transfer` 不算收支；
 *   3. 「本月」跟随账本的 `month_start_day`（1–28），不是自然月 ——
 *      不跟随它，你算出来的数会跟蜂记账 App 对不上（对不上数的仪表盘比不显示更糟）。
 */
import { existsSync, mkdtempSync, copyFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const SCHEMA_COLUMNS = {
  read_tx_projection: ['ledger_id', 'tx_type', 'amount', 'happened_at', 'note', 'category_name', 'account_name', 'exclude_from_stats'],
  ledgers: ['id', 'name', 'currency', 'month_start_day', 'user_id'],
};

/**
 * 账务时间字段是 **UTC**（`YYYY-MM-DD HH:MM:SS.ffffff`，用空格分隔），
 * 而蜂记账 App 显示的是本机时区。按"本地日历日"分组必须先转一次，
 * 否则 UTC+8 的 00:00–08:00 会被算进前一天 —— 实测踩到：
 * 「12-01 00:20 的收入」在库里是 `11-30 16:20`，于是它被算进了 11 月。
 */
const LOCAL_DAY = "substr(datetime(happened_at, 'localtime'), 1, 10)";

/** 本地日期键（账务表里的 happened_at 是本地时区的 `YYYY-MM-DD HH:MM:SS` 字符串）。 */
function dateKey(d) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/**
 * 「本期」= 账本自定义的记账周期。`monthStartDay` 是 1–28。
 * 今天 `d >= monthStartDay` → 本月的 day，否则上月的 day；终点是下一个周期起点（不含）。
 * @param {number} monthStartDay @param {Date} [now]
 * @returns {{start:string,end:string}}
 */
export function periodOf(monthStartDay, now = new Date()) {
  const raw = Number(monthStartDay);
  const day = raw >= 1 && raw <= 28 ? Math.floor(raw) : 1;
  const anchor = new Date(now.getFullYear(), now.getMonth(), day);
  const start = now.getDate() >= day ? anchor : new Date(now.getFullYear(), now.getMonth() - 1, day);
  const end = new Date(start.getFullYear(), start.getMonth() + 1, day);
  return { start: dateKey(start), end: dateKey(end) };
}

/** 降级对象：字段必须齐全（前端只判 ok / reason）。 */
function degraded(reason) {
  return {
    ok: false,
    reason,
    ledger: null,
    ledgers: [],
    kpi: null,
    categories: [],
    daily: [],
    recent: [],
    generatedAt: Date.now(),
  };
}

/**
 * 只读打开一个 SQLite 文件；WAL 模式下优先原地读（允许并发读），
 * 打不开才把 db + -wal + -shm 三件套拷到 tmp 再读（撕裂快照风险，只走失败路径、只重试一次）。
 * @param {string} dbPath @returns {{db:import('node:sqlite').DatabaseSync, cleanup:()=>void}}
 */
function openReadOnly(dbPath) {
  const tryOpen = (path) => {
    const db = new DatabaseSync(path, { readOnly: true });
    db.exec('PRAGMA busy_timeout = 3000');
    return db;
  };
  try {
    return { db: tryOpen(dbPath), cleanup: () => {} };
  } catch (firstError) {
    const dir = mkdtempSync(join(tmpdir(), 'lifehud-books-'));
    const copy = join(dir, 'beecount.db');
    try {
      copyFileSync(dbPath, copy);
      for (const suffix of ['-wal', '-shm']) {
        try { copyFileSync(dbPath + suffix, copy + suffix); } catch { /* 没有就是没有 */ }
      }
    } catch (copyError) {
      rmSync(dir, { recursive: true, force: true });
      throw copyError instanceof Error ? copyError : firstError;
    }
    try {
      return { db: tryOpen(copy), cleanup: () => rmSync(dir, { recursive: true, force: true }) };
    } catch (secondError) {
      rmSync(dir, { recursive: true, force: true });
      throw secondError instanceof Error ? secondError : firstError;
    }
  }
}

/** 列保护：镜像是 `latest`，升级可能改表；缺列就降级成 schema，**不要抛错**。 */
function hasColumns(db, table, wanted) {
  try {
    const cols = db.prepare(`PRAGMA table_info(${table})`).all().map((c) => String(c.name));
    if (cols.length === 0) return false;
    return wanted.every((c) => cols.includes(c));
  } catch {
    return false;
  }
}

/**
 * 记账快照通道（D38）：TTL + 失败冷却 + 并发单飞，与 `lib/weather.js` 同构。
 *
 * 和天气不同的一点写在明处：`readBooks` 是**同步** SQLite 读，Promise.race 抢不动它
 * （JS 单线程，同步读一旦开始就只能等它读完）。所以这里不做 1.5s 超时，
 * 而是把「失败只让 books 字段变旧」交给 TTL + 2 分钟冷却，并在 `peek()` 里暴露耗时，
 * 真出现慢查（库被锁、盘慢）能一眼看出来。
 * @param {{ttlMs?:number, failCooldownMs?:number}} [options]
 */
export function createBooksSource(options = {}) {
  const ttlMs = Math.max(0, Number(options.ttlMs ?? 5 * 60 * 1000));
  const failCooldownMs = Math.max(0, Number(options.failCooldownMs ?? 2 * 60 * 1000));
  /** @type {{key:string, at:number, value:object}|null} */
  let cached = null;
  /** @type {{key:string, at:number}|null} */
  let failed = null;
  /** @type {{key:string, promise:Promise<object>}|null} */
  let inflight = null;
  let lastMs = 0;

  const keyOf = (opts) => `${opts.enabled === false ? 'off' : 'on'}|${opts.dbPath ?? ''}|${opts.ledgerId ?? ''}`;

  return {
    /** @param {{enabled?:boolean, dbPath?:string, ledgerId?:string}} [opts] */
    read(opts = {}) {
      const key = keyOf(opts);
      const now = Date.now();
      if (cached && cached.key === key && now - cached.at < ttlMs) return Promise.resolve(cached.value);
      if (inflight && inflight.key === key) return inflight.promise;
      // 冷却期内：直接返回上次的结果（毫秒返回，不再碰库）；没有上次结果就返回失败对象。
      if (cached && cached.key === key && failed && failed.key === key && now - failed.at < failCooldownMs) {
        return Promise.resolve(cached.value);
      }
      if (!cached || cached.key !== key) {
        const startedAt = Date.now();
        const fresh = readBooks({}, opts);
        lastMs = Date.now() - startedAt;
        cached = { key, at: Date.now(), value: fresh };
        if (fresh.ok === false) failed = { key, at: Date.now() };
        return Promise.resolve(fresh);
      }

      const startedAt = Date.now();
      const promise = Promise.resolve()
        .then(() => readBooks({}, opts))
        .catch(() => degraded('error'))
        .then((value) => {
          lastMs = Date.now() - startedAt;
          cached = { key, at: Date.now(), value };
          failed = value.ok === false ? { key, at: Date.now() } : null;
          return value;
        })
        .finally(() => { if (inflight && inflight.key === key) inflight = null; });
      inflight = { key, promise };
      return promise;
    },
    /** 诊断用（不触发读库）。 */
    peek() {
      return {
        cached: cached ? { key: cached.key, at: cached.at, ok: cached.value?.ok !== false, reason: cached.value?.reason ?? null } : null,
        failedAt: failed?.at ?? null,
        inflight: Boolean(inflight),
        lastMs,
        ttlMs,
        failCooldownMs,
      };
    },
    /** 设置变了（路径/主账本）→ 让下次请求重新读。 */
    clear() { cached = null; failed = null; },
  };
}

/**
 * 读一次记账快照。**永不抛错**，失败只降级。
 * @param {object} [config] Host 配置（`booksDb` 可整段覆盖路径）
 * @param {{dbPath?:string, ledgerId?:string, enabled?:boolean}} [options]
 * @returns {object} 见 §8.2 契约
 */
export function readBooks(config = {}, options = {}) {
  if (options.enabled === false) return degraded('off');
  const dbPath = String(options.dbPath ?? config.booksDb ?? '');
  if (!dbPath) return degraded('no-path');
  if (!existsSync(dbPath)) return degraded('missing');

  let handle = null;
  try {
    handle = openReadOnly(dbPath);
  } catch {
    return degraded('locked');
  }
  const { db, cleanup } = handle;
  try {
    if (!hasColumns(db, 'read_tx_projection', SCHEMA_COLUMNS.read_tx_projection)
      || !hasColumns(db, 'ledgers', SCHEMA_COLUMNS.ledgers)) {
      return degraded('schema');
    }

    // (a) 账本清单 + 主账本
    const ledgerRows = db.prepare('SELECT id, name, currency, month_start_day, user_id FROM ledgers ORDER BY created_at, name').all();
    if (ledgerRows.length === 0) return degraded('schema');
    const roles = new Map();
    try {
      for (const row of db.prepare('SELECT ledger_id, role FROM ledger_members').all()) {
        roles.set(String(row.ledger_id), String(row.role ?? ''));
      }
    } catch { /* 没有 members 表也能继续：role 留空 */ }
    const ledgers = ledgerRows.map((r) => ({
      id: String(r.id),
      name: String(r.name ?? '未命名账本'),
      role: roles.get(String(r.id)) ?? 'owner',
    }));
    const wanted = String(options.ledgerId ?? '');
    const chosen = ledgerRows.find((r) => String(r.id) === wanted)
      ?? ledgerRows.find((r) => (roles.get(String(r.id)) ?? 'owner') === 'owner')
      ?? ledgerRows[0];
    const ledgerId = String(chosen.id);
    const monthStartDay = Number(chosen.month_start_day ?? 1);
    const currency = String(chosen.currency ?? 'CNY');

    const period = periodOf(monthStartDay);
    const today = dateKey(new Date());
    const stats = "(exclude_from_stats = 0 OR exclude_from_stats IS NULL)";

    // (b) 本期收支
    const sums = db.prepare(`
      SELECT tx_type, SUM(amount) AS s FROM read_tx_projection
       WHERE ledger_id = ? AND ${LOCAL_DAY} >= ? AND ${LOCAL_DAY} < ?
         AND tx_type IN ('income','expense') AND ${stats}
       GROUP BY tx_type`).all(ledgerId, period.start, period.end);
    const sumOf = (type) => {
      const row = sums.find((s) => String(s.tx_type) === type);
      return Math.round(Number(row?.s ?? 0) * 100) / 100;
    };
    const monthExpense = sumOf('expense');
    const monthIncome = sumOf('income');

    // (c) 今日支出
    const todayRow = db.prepare(`
      SELECT COALESCE(SUM(amount),0) AS s FROM read_tx_projection
       WHERE ledger_id = ? AND tx_type = 'expense' AND ${LOCAL_DAY} = ? AND ${stats}`).get(ledgerId, today);
    const todayExpense = Math.round(Number(todayRow?.s ?? 0) * 100) / 100;

    // (d) 分类 Top 5（本期）
    const catRows = db.prepare(`
      SELECT category_name, SUM(amount) AS total, COUNT(*) AS n FROM read_tx_projection
       WHERE ledger_id = ? AND tx_type = 'expense'
         AND ${LOCAL_DAY} >= ? AND ${LOCAL_DAY} < ? AND ${stats}
       GROUP BY category_name ORDER BY total DESC LIMIT 5`).all(ledgerId, period.start, period.end);
    const categories = catRows.map((r) => ({
      name: String(r.category_name ?? '未分类'),
      total: Math.round(Number(r.total ?? 0) * 100) / 100,
      share: monthExpense > 0 ? Math.round((Number(r.total ?? 0) / monthExpense) * 1000) / 1000 : 0,
      txCount: Number(r.n ?? 0),
    }));

    // (e) 近 7 天每日支出（缺的日子在 JS 里补 0）
    const from7 = dateKey(new Date(Date.now() - 6 * 86400000));
    const dayRows = db.prepare(`
      SELECT ${LOCAL_DAY} AS d, SUM(amount) AS s FROM read_tx_projection
       WHERE ledger_id = ? AND tx_type = 'expense' AND ${LOCAL_DAY} >= ? AND ${stats}
       GROUP BY d`).all(ledgerId, from7);
    const byDate = new Map(dayRows.map((r) => [String(r.d), Math.round(Number(r.s ?? 0) * 100) / 100]));
    const daily = Array.from({ length: 7 }, (_, i) => {
      const key = dateKey(new Date(Date.now() - (6 - i) * 86400000));
      return { date: key, expense: byDate.get(key) ?? 0 };
    });

    // (f) 最近 10 笔（时间统一转成本地时区再给页面）
    const recentRows = db.prepare(`
      SELECT tx_type, amount, datetime(happened_at, 'localtime') AS at_local,
             note, category_name, account_name, from_account_name, to_account_name
        FROM read_tx_projection WHERE ledger_id = ? ORDER BY happened_at DESC LIMIT 10`).all(ledgerId);
    const recent = recentRows.map((r) => ({
      at: String(r.at_local ?? '').replace(' ', 'T'),
      type: String(r.tx_type ?? ''),
      amount: Math.round(Number(r.amount ?? 0) * 100) / 100,
      note: r.note == null ? '' : String(r.note),
      category: r.category_name == null ? '' : String(r.category_name),
      account: String(r.account_name ?? r.from_account_name ?? r.to_account_name ?? ''),
    }));

    return {
      ok: true,
      reason: null,
      ledger: { id: ledgerId, name: String(chosen.name ?? ''), currency, monthStartDay },
      ledgers,
      kpi: {
        todayExpense,
        monthExpense,
        monthIncome,
        balance: Math.round((monthIncome - monthExpense) * 100) / 100,
      },
      categories,
      daily,
      recent,
      generatedAt: Date.now(),
    };
  } catch (error) {
    const message = String(error?.message ?? error);
    const reason = /no such (table|column)/i.test(message) ? 'schema'
      : /SQLITE_BUSY|database is locked/i.test(message) ? 'locked'
        : 'error';
    return degraded(reason);
  } finally {
    try { db.close(); } catch { /* ignore */ }
    cleanup();
  }
}
