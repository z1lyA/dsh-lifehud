/**
 * 最近会话卡的自检（v1.1.11）。只读、只写 tmpdir、不联网。
 *
 * 覆盖：子会话不纳入、根会话按 lastPromptAt 倒序、blank 与无标题被排除、
 *       已删会话（日志目录没了）被排除、limit 生效、dshHome 为空时的降级，
 *       以及用真实投影库做一次交叉校验（只数条数，不打印任何标题）。
 *
 * Run: node spike/probe-sessions.mjs
 */
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { homedir } from 'node:os';

import { readSessions } from '../plugin/index.js';

const results = [];
function check(name, pass, detail = '') {
  results.push({ name, pass: Boolean(pass), detail });
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${detail ? `  — ${detail}` : ''}`);
}

const workDir = mkdtempSync(join(tmpdir(), 'lifehud-sessions-'));
const projDir = join(workDir, 'proj');
const dshHome = join(workDir, 'dsh');
mkdirSync(projDir, { recursive: true });

const SUB1 = '11111111-1111-4111-8111-111111111111';
const SUB2 = '22222222-2222-4222-8222-222222222222';
const ROOT1 = 'session-aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const ROOT2 = 'session-bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const BLANK = 'session-cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const GONE = 'session-dddddddd-dddd-4ddd-8ddd-dddddddddddd';

/** 写一个投影文件；subagent 传 true 就是子会话。 */
function proj(id, { title, at = 0, blank = false, subagent = false, subagentEmpty = false } = {}) {
  const rows = {
    sessionListMetadata: { val: { blank, lastPromptAt: at } },
  };
  if (typeof title !== 'undefined') rows.title = { val: title };
  if (subagent) rows.subagent = { val: { identity: { mode: 'continuable', label: '只读调查', seq: 0 } } };
  if (subagentEmpty) rows.subagent = { val: {} };
  writeFileSync(join(projDir, `${id}.json`), JSON.stringify({ version: 1, record: { identity: {}, rows } }), 'utf8');
}

/** 建一个日志目录（根会话带 session- 前缀，子会话是裸 uuid）。 */
function logDir(id) {
  mkdirSync(join(dshHome, 'sessions', '--proj--', id), { recursive: true });
}

try {
  proj(ROOT1, { title: '根一', at: 100 });
  proj(ROOT2, { title: '根二', at: 300 });
  proj(SUB1, { title: '子一', at: 500, subagent: true });      // 最新，但必须被排除
  proj(SUB2, { title: '子二', at: 400, subagent: true });
  proj(BLANK, { title: '空会话', at: 600, blank: true });
  proj(GONE, { title: '已删的', at: 700 });                     // 没有日志目录
  proj('session-eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee', { at: 800 }); // 没有标题
  proj('session-ffffffff-ffff-4fff-8fff-ffffffffffff', { title: '根三（subagent 空对象）', at: 200, subagentEmpty: true });

  logDir(ROOT1); logDir(ROOT2); logDir(SUB1); logDir(SUB2); logDir(BLANK); logDir('session-eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee');
  logDir('session-ffffffff-ffff-4fff-8fff-ffffffffffff');
  // GONE 故意不建

  /* ------------------------------------------------------------ 1. 基本过滤 */
  const list = readSessions(projDir, 10, dshHome);
  const ids = list.map((s) => s.id);
  check('只返回根会话（3 条：根一/根二/根三）', list.length === 3, ids.join(', '));
  check('子会话不出现在结果里', !ids.includes(SUB1) && !ids.includes(SUB2));
  check('最新的子会话也不出现（核心修复）', list[0]?.id !== SUB1 && !ids.includes(SUB1));
  check('blank=true 被排除', !ids.includes(BLANK));
  check('没有标题的被排除', !ids.some((i) => i.includes('eeeeeeee')));
  check('已删会话（日志目录不在）被排除', !ids.includes(GONE));
  check('根会话的 subagent 是空对象时仍保留', ids.includes('session-ffffffff-ffff-4fff-8fff-ffffffffffff'));

  /* ---------------------------------------------------------------- 2. 排序 */
  check('按 lastPromptAt 倒序（根二 300 → 根三 200 → 根一 100）',
    ids[0] === ROOT2 && ids[1] === 'session-ffffffff-ffff-4fff-8fff-ffffffffffff' && ids[2] === ROOT1,
    ids.join(' → '));

  /* ----------------------------------------------------------------- 3. limit */
  const one = readSessions(projDir, 1, dshHome);
  check('limit=1 只返回最新那条', one.length === 1 && one[0].id === ROOT2, one[0]?.id);

  /* --------------------------------------------------- 4. dshHome 为空时降级 */
  const noHome = readSessions(projDir, 10, null);
  check('dshHome 为 null 时不按日志判活（已删的会回来）', noHome.length === 4 && noHome.some((s) => s.id === GONE), String(noHome.length));

  /* ------------------------------------------------------------ 5. 目录不存在 */
  check('投影目录不存在时返回空数组', readSessions(join(workDir, 'nope'), 10, dshHome).length === 0);

  /* --------------------------------------- 6. 真实库交叉校验（只数条数） */
  const realProj = join(homedir(), '.dsh', 'storages', 'session_projcache', 'sessions');
  const realHome = join(homedir(), '.dsh');
  try {
    const realList = readSessions(realProj, 500, realHome);
    const flagged = realList.filter((s) => s.title && s.id); // 只证明能读出来
    check('真实投影库可读（至少 1 条根会话）', flagged.length >= 1, `${flagged.length} 条`);
    // 交叉校验：真实库里所有带 subagent.identity 的文件名（裸 uuid）都不应出现在结果里
    const { readdirSync, readFileSync } = await import('node:fs');
    const names = readdirSync(realProj).filter((n) => n.endsWith('.json'));
    const subIds = new Set();
    for (const n of names) {
      try {
        const rec = JSON.parse(readFileSync(join(realProj, n), 'utf8'));
        if (rec?.record?.rows?.subagent?.val?.identity) subIds.add(n.replace(/\.json$/, ''));
      } catch { /* 坏文件跳过 */ }
    }
    const leaked = realList.filter((s) => subIds.has(s.id));
    check('真实库里没有子会话漏进结果', leaked.length === 0, `子会话 ${subIds.size} 个，漏 ${leaked.length} 个`);
  } catch (e) {
    check('真实投影库不可读时跳过（不算失败）', true, '跳过：' + (e && e.message));
  }
} finally {
  rmSync(workDir, { recursive: true, force: true });
}

const failed = results.filter((r) => !r.pass);
console.log(`\n${results.length - failed.length}/${results.length} 通过`);
if (failed.length) {
  console.log('失败项：');
  for (const f of failed) console.log(' -', f.name, f.detail);
  process.exitCode = 1;
}
