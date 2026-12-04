// spike/probe-books.mjs — 记账卡（v1.2）的回归探针。
//
//   node spike/probe-books.mjs
//
// 纪律：**绝不碰真账本库**。所有用例都在 mkdtemp 里自建 fixture（只建用到的列），
// 不读 %APPDATA%、不读蜂记账的 data 目录、不发任何网络请求。
//
// 覆盖：路径降级 / 主账本选择 / 今日支出 / 本期收支 / 排除 exclude_from_stats /
//       transfer 不计收支 / 分类 Top5 排序与占比 / 近 7 天补 0 / 最近 10 笔排序 /
//       month_start_day 的期边界 / 缺列降级成 schema / 空文件不抛错 / 通道的 TTL 与冷却。
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { readBooks, createBooksSource, periodOf } from '../plugin/lib/books.js';

let pass = 0;
const failures = [];

async function check(name, fn) {
  try {
    const detail = await fn();
    pass += 1;
    console.log(`PASS  ${name}${detail ? `  — ${detail}` : ''}`);
  } catch (error) {
    failures.push(name);
    console.log(`FAIL  ${name}  — ${error instanceof Error ? error.message : String(error)}`);
  }
}

function assert(cond, message) {
  if (!cond) throw new Error(message);
}

function eq(actual, expected, label) {
  if (actual !== expected) throw new Error(`${label}: 实际 ${JSON.stringify(actual)}，期望 ${JSON.stringify(expected)}`);
}

const dir = mkdtempSync(join(tmpdir(), 'lifehud-books-'));
const today = new Date();
const key = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const todayKey = key(today);
const dayBefore = (n) => key(new Date(today.getFullYear(), today.getMonth(), today.getDate() - n));
// 蜂记账把时间按 **UTC** 存（`YYYY-MM-DD HH:MM:SS`，空格分隔），App 显示本地时间。
// 所以 fixture 要"本地几点"就反算成 UTC 写进去，否则 UTC+8 的凌晨会掉到前一天。
const at = (d, hhmm = '09:00:00') => {
  const local = new Date(`${d}T${hhmm}`);
  return local.toISOString().slice(0, 19).replace('T', ' ');
};

/** 建一个最小 fixture 库（只有用到的列）。 */
function makeFixture(file, rows) {
  const db = new DatabaseSync(file);
  db.exec(`
    CREATE TABLE ledgers (
      id TEXT PRIMARY KEY, user_id TEXT, external_id TEXT, name TEXT,
      currency TEXT, created_at TEXT, month_start_day INTEGER
    );
    CREATE TABLE ledger_members (ledger_id TEXT, user_id TEXT, role TEXT);
    CREATE TABLE read_tx_projection (
      ledger_id TEXT, tx_type TEXT, amount REAL, happened_at TEXT, note TEXT,
      category_name TEXT, account_name TEXT, from_account_name TEXT, to_account_name TEXT,
      exclude_from_stats INTEGER
    );
  `);
  const led = db.prepare('INSERT INTO ledgers (id,user_id,external_id,name,currency,created_at,month_start_day) VALUES (?,?,?,?,?,?,?)');
  led.run('L1', 'U1', 'e1', '微信', 'CNY', '2026-11-01 00:00:00', 1);
  led.run('L2', 'U1', 'e2', '银行卡', 'CNY', '2026-11-02 00:00:00', 1);
  const mem = db.prepare('INSERT INTO ledger_members (ledger_id,user_id,role) VALUES (?,?,?)');
  mem.run('L1', 'U1', 'owner');
  mem.run('L2', 'U1', 'owner');
  const tx = db.prepare(`INSERT INTO read_tx_projection
    (ledger_id,tx_type,amount,happened_at,note,category_name,account_name,from_account_name,to_account_name,exclude_from_stats)
    VALUES (?,?,?,?,?,?,?,?,?,?)`);
  for (const r of rows) tx.run(...r);
  db.close();
}

const fixture = join(dir, 'beecount.db');
makeFixture(fixture, [
  // 账本 L1
  ['L1', 'expense', 12.5, at(todayKey), '午饭', '午餐', '微信', null, null, 0],
  ['L1', 'expense', 6.0, at(todayKey, '12:30:00'), '加餐', '午餐', '微信', null, null, 0],
  ['L1', 'expense', 4.0, at(todayKey, '15:10:00'), '不算的账', '加餐', '微信', null, null, 1],
  ['L1', 'income', 3150.0, at(todayKey, '10:00:00'), '工资', '收入', '微信', null, null, 0],
  ['L1', 'transfer', 100.0, at(todayKey, '11:00:00'), '转出', null, '微信', '微信', '银行卡', 0],
  ['L1', 'expense', 30.0, at(dayBefore(2), '19:00:00'), '超市', '购物', '微信', null, null, 0],
  ['L1', 'expense', 999.0, at(dayBefore(40), '19:00:00'), '旧账', '购物', '微信', null, null, 0],
  // 账本 L2（用于验证「按账本过滤」）
  ['L2', 'expense', 7.0, at(todayKey), 'L2 午饭', '午餐', '银行卡', null, null, 0],
]);

console.log('\n1) 降级：路径没填 / 文件不存在 / 结构不对');
await check('1.1 路径为空 → no-path，字段齐全', () => {
  const r = readBooks({}, { dbPath: '' });
  eq(r.ok, false, 'ok');
  eq(r.reason, 'no-path', 'reason');
  for (const k of ['ledger', 'ledgers', 'kpi', 'categories', 'daily', 'recent']) {
    assert(k in r, `降级对象缺字段 ${k}`);
  }
  return `reason=${r.reason}`;
});
await check('1.2 文件不存在 → missing（不建库、不抛错）', () => {
  const r = readBooks({}, { dbPath: join(dir, 'nope.db') });
  eq(r.reason, 'missing', 'reason');
  return r.reason;
});
await check('1.3 enabled=false → off（关掉这张卡就不读库）', () => {
  eq(readBooks({}, { dbPath: fixture, enabled: false }).reason, 'off', 'reason');
  return 'off';
});
await check('1.4 空文件（0 字节）不抛错，降级成 schema', () => {
  const empty = join(dir, 'empty.db');
  writeFileSync(empty, '');
  const r = readBooks({}, { dbPath: empty });
  eq(r.ok, false, 'ok');
  assert(r.reason === 'schema' || r.reason === 'error', `reason=${r.reason}`);
  return r.reason;
});
await check('1.5 缺列（没有 exclude_from_stats）→ schema', () => {
  const broken = join(dir, 'broken.db');
  const db = new DatabaseSync(broken);
  db.exec(`
    CREATE TABLE ledgers (id TEXT PRIMARY KEY, name TEXT, currency TEXT, month_start_day INTEGER, user_id TEXT, created_at TEXT);
    CREATE TABLE read_tx_projection (ledger_id TEXT, tx_type TEXT, amount REAL, happened_at TEXT, note TEXT, category_name TEXT, account_name TEXT);
  `);
  db.close();
  eq(readBooks({}, { dbPath: broken }).reason, 'schema', 'reason');
  return 'schema';
});

console.log('\n2) 账本与主账本');
const snap = readBooks({}, { dbPath: fixture });
await check('2.1 读得出来 + ok=true', () => {
  eq(snap.ok, true, 'ok');
  eq(snap.reason, null, 'reason');
  return `ledger=${snap.ledger?.name}`;
});
await check('2.2 主账本默认选第一个 owner', () => {
  eq(snap.ledger.id, 'L1', 'ledger.id');
  eq(snap.ledger.currency, 'CNY', 'currency');
  eq(snap.ledger.monthStartDay, 1, 'monthStartDay');
  return snap.ledger.id;
});
await check('2.3 ledgers 清单带 role（给设置页下拉）', () => {
  eq(snap.ledgers.length, 2, 'ledgers.length');
  eq(snap.ledgers.map((l) => l.role).join(','), 'owner,owner', 'roles');
  return snap.ledgers.map((l) => l.name).join('/');
});
await check('2.4 指定 ledgerId 时按它算（L2 只有 7 元）', () => {
  const r = readBooks({}, { dbPath: fixture, ledgerId: 'L2' });
  eq(r.ledger.id, 'L2', 'ledger.id');
  eq(r.kpi.todayExpense, 7, 'todayExpense');
  return `today=${r.kpi.todayExpense}`;
});

console.log('\n3) 数字口径');
await check('3.1 今日支出排除 exclude_from_stats（12.5 + 6 = 18.5，不含被排除的 4）', () => {
  eq(snap.kpi.todayExpense, 18.5, 'todayExpense');
  return snap.kpi.todayExpense;
});
await check('3.2 transfer 不算收支（本期支出 = 18.5 + 30）', () => {
  eq(snap.kpi.monthExpense, 48.5, 'monthExpense');
  return snap.kpi.monthExpense;
});
await check('3.3 本期收入 / 结余', () => {
  eq(snap.kpi.monthIncome, 3150, 'monthIncome');
  eq(snap.kpi.balance, 3101.5, 'balance');
  return `${snap.kpi.monthIncome} / ${snap.kpi.balance}`;
});
await check('3.4 分类 Top5 按金额降序 + 占比之和 ≈ 1', () => {
  assert(snap.categories.length >= 2, `categories=${snap.categories.length}`);
  eq(snap.categories[0].name, '购物', '第一名分类');
  eq(snap.categories[0].total, 30, '第一名金额');
  assert(snap.categories[1].total <= snap.categories[0].total, '没有降序');
  const sum = snap.categories.reduce((s, c) => s + c.share, 0);
  assert(Math.abs(sum - 1) < 0.01, `share 之和 = ${sum}`);
  return snap.categories.map((c) => `${c.name}:${c.total}`).join(' ');
});
await check('3.5 近 7 天：7 项、今天在最后、缺的日子补 0', () => {
  eq(snap.daily.length, 7, 'daily.length');
  eq(snap.daily[6].date, todayKey, '最后一项是今天');
  eq(snap.daily[6].expense, 18.5, '今天');
  eq(snap.daily[4].expense, 30, '前天');
  const zeros = snap.daily.filter((d) => d.expense === 0).length;
  assert(zeros > 0, '没有补 0 的日子（fixture 应该有）');
  return snap.daily.map((d) => `${d.date.slice(5)}=${d.expense}`).join(' ');
});
await check('3.6 最近 10 笔：降序、字段齐全、含 transfer', () => {
  eq(snap.recent.length, 7, 'recent.length');
  const times = snap.recent.map((r) => r.at);
  const sorted = [...times].sort().reverse();
  eq(times.join(','), sorted.join(','), '排序（新→旧）');
  for (const r of snap.recent) {
    assert(typeof r.at === 'string' && typeof r.type === 'string', '缺少 at/type');
    assert(Number.isFinite(r.amount), 'amount 不是数字');
    assert('category' in r && 'account' in r && 'note' in r, '缺字段');
  }
  assert(snap.recent.some((r) => r.type === 'transfer'), 'transfer 应出现在明细里（只是不算收支）');
  return `${snap.recent.length} 笔`;
});
await check('3.7 金额是元（不再 ÷100）', () => {
  assert(snap.recent.every((r) => r.amount < 10000), '出现了 10 万级数字，可能被当成"分"处理了');
  return 'ok';
});

await check('3.8 时区：本地 00:20 的账算今天（库里的 UTC 还是昨天）', () => {
  // 这条是真实踩到的坑：12-01 00:20 的收入在库里是 `11-30 16:20`，按字符串比较会算进 11 月。
  const tzDb = join(dir, 'tz.db');
  makeFixture(tzDb, [
    ['L1', 'expense', 9.9, at(todayKey, '00:20:00'), '凌晨', '加餐', '微信', null, null, 0],
  ]);
  const r = readBooks({}, { dbPath: tzDb });
  eq(r.kpi.todayExpense, 9.9, '今天（本地）');
  const stored = new Date(`${at(todayKey, '00:20:00')}Z`);
  return `库里=${at(todayKey, '00:20:00')}（UTC），本地=${stored.toLocaleString('zh-CN', { hour12: false })}`;
});

console.log('\n4) month_start_day 的期边界');
await check('4.1 monthStartDay=5：今天 3 号 → 期从 11/5 到 12/5', () => {
  const p = periodOf(5, new Date(2026, 11, 3));
  eq(p.start, '2026-11-05', 'start');
  eq(p.end, '2026-12-05', 'end');
  return `${p.start} → ${p.end}`;
});
await check('4.2 monthStartDay=5：今天 10 号 → 期从 12/5 到次年 1/5', () => {
  const p = periodOf(5, new Date(2026, 11, 10));
  eq(p.start, '2026-12-05', 'start');
  eq(p.end, '2027-01-05', 'end');
  return `${p.start} → ${p.end}`;
});
await check('4.3 非法 monthStartDay（0/99）回落到 1', () => {
  eq(periodOf(0, new Date(2026, 11, 10)).start, '2026-12-01', 'start');
  eq(periodOf(99, new Date(2026, 11, 10)).start, '2026-12-01', 'start');
  return 'ok';
});

console.log('\n5) 快照通道（TTL / 冷却 / 单飞）');
await check('5.1 TTL 内重复读返回同一个对象（没有重复读库）', async () => {
  const src = createBooksSource({ ttlMs: 60000 });
  const [x, y] = await Promise.all([
    src.read({ dbPath: fixture, ledgerId: '' }),
    src.read({ dbPath: fixture, ledgerId: '' }),
  ]);
  assert(x === y, 'TTL 内两次读返回了不同对象');
  const peek = src.peek();
  assert(peek.cached && peek.cached.ok, `peek=${JSON.stringify(peek)}`);
  return `ttl=${peek.ttlMs} cooldown=${peek.failCooldownMs}`;
});
await check('5.2 失败也会被缓存住（冷却期内不再读库）', async () => {
  const src = createBooksSource({ ttlMs: 60000, failCooldownMs: 60000 });
  const first = await src.read({ dbPath: join(dir, 'missing.db') });
  const second = await src.read({ dbPath: join(dir, 'missing.db') });
  eq(first.reason, 'missing', 'first.reason');
  assert(first === second, '失败结果没有复用（冷却失效）');
  return 'missing 复用';
});
await check('5.3 clear() 后重新读', async () => {
  const src = createBooksSource();
  const a = await src.read({ dbPath: fixture });
  src.clear();
  assert(src.peek().cached === null, 'clear() 没清掉缓存');
  const b = await src.read({ dbPath: fixture });
  assert(a !== b, 'clear() 后仍返回旧对象');
  return 'ok';
});

// 全部用例都是 await 过的，这里直接收尾
rmSync(dir, { recursive: true, force: true });

console.log('\n' + '='.repeat(60));
const total = pass + failures.length;
if (failures.length === 0) {
  console.log(`probe-books: ${pass}/${total} 通过`);
} else {
  console.log(`probe-books: ${pass}/${total} 通过`);
  for (const f of failures) console.log(`  FAIL ${f}`);
  process.exitCode = 1;
}
