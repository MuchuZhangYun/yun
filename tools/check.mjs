#!/usr/bin/env node
/* yun · 断链 / 死锁 / 可达性 / 时间戳一致性自检
 *
 * 用法：node tools/check.mjs
 * 退出码：有 ERROR 时为 1，只有 WARN 时为 0。可以塞进 CI。
 *
 * 查四件事（对应 开发步骤.txt 4.6）：
 *   1 链接指向的文件不存在
 *   2 data-require 要求了一条全站没人给的线索 —— 这就是死锁
 *   3 从 index.html 走不到的页面（hidden/ 与 404 除外，它们本来就该藏起来）
 *   4 某个时间戳写成了标准时间线附近的值（23:31 打成 23:30 这类笔误）
 */

import { readFileSync, readdirSync, existsSync, statSync } from 'node:fs';
import { join, dirname, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SKIP_DIRS = new Set(['.git', 'node_modules', 'tools', '.qoder']);
const ID_RE = /^T-\d{2}$/;
const HEX64_RE = /^[0-9a-f]{64}$/;

/* 5.2.1 的权威时间线。改剧情就改这里，全站以它为准 */
const CANON = {
  '14:20': '主力手机送修',
  '15:20': '手环拆封',
  '23:04': '周恒进入',
  '23:15': '阳台灯定时亮起',
  '23:20': '楼勇目击',
  '23:31': '心率终止（真实死亡时刻）',
  '23:33': '旧手机掉线',
  '23:36': '周恒离开',
  '23:52': '伪造记录的客户端时间',
  '23:56': '直播开播',
  '00:21': 'build 1115-0021 生成',
  '00:32': '伪造的真实时刻 / 服务端接收时间',
  '06:40': '宋昭平板登录 / 目录删除时刻',
  '07:10': '发现尸体',
  '23:40': '警方推定坠落区间内 / 家用平板最后在线',
};
const NEAR_MIN = 6;
/* 不在标准时间线上、但确实是有意写下的时刻。逐条注明它是什么——
   第四项检查的意义是抓"把 23:31 打成 23:30"这类笔误，不是禁止页面出现邻近分钟。
   加条目前有门槛：得能说清这个数字为什么必须在那儿。 */
const INTENTIONAL = {
  '23:22': 'c1-02 手环心率采样序列（死亡前爬升）',
  '23:26': 'c1-02 手环心率采样序列',
  '23:29': 'c1-02 手环心率采样序列',
  '14:26': 'c1-03 维修受理系统发信时刻（受理本身是 14:20）',
  '23:00': 'c1-04 警方推定坠落区间的起点',
  '00:00': 'c1-04 警方推定坠落区间的终点',
  '23:45': 'c1-04 阳台灯带 timer 30 分钟关闭',
};
/* 这些页面本来就允许走不到 */
const UNREACHABLE_OK = [/^hidden[\\/]/, /^404\.html$/, /^sitemap\.xml$/, /^robots\.txt$/];

const errors = [];
const warns = [];
const err = (file, msg) => errors.push(`${rel(file)} · ${msg}`);
const warn = (file, msg) => warns.push(`${rel(file)} · ${msg}`);
const rel = (p) => relative(ROOT, p).split(sep).join('/');

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    if (SKIP_DIRS.has(name)) continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else out.push(p);
  }
  return out;
}

const files = walk(ROOT);
const htmls = files.filter((f) => f.endsWith('.html'));
const granted = new Map();   // 线索号 -> 给出它的页面
const required = new Map();  // 线索号 -> 要求它的页面
const times = new Map();     // HH:MM -> 出现的页面集合

/* 正则只吃开始标签本身，不跨标签 */
function tags(src) {
  return src.match(/<[a-zA-Z][^>]*>/g) || [];
}

function attr(tag, name) {
  const m = tag.match(new RegExp(name + '\\s*=\\s*"([^"]*)"|' + name + "\\s*=\\s*'([^']*)'", 'i'));
  return m ? (m[1] ?? m[2]) : null;
}

function toMinutes(t) {
  const [h, m] = t.split(':').map(Number);
  return h * 60 + m;
}
function circleDist(a, b) {
  const d = Math.abs(a - b);
  return Math.min(d, 1440 - d);
}

for (const file of htmls) {
  const src = readFileSync(file, 'utf8');
  const base = dirname(file);

  for (const tag of tags(src)) {
    for (const key of ['href', 'src']) {
      const raw = attr(tag, key);
      if (!raw) continue;
      if (/^https?:/i.test(raw)) {
        err(file, `${key}="${raw}" 是绝对地址，违反第 3 节的"全部相对路径"约定（本地双击打开会失效）`);
        continue;
      }
      if (/^(mailto:|tel:|data:|javascript:)/i.test(raw)) continue;
      const clean = raw.split('#')[0].split('?')[0].trim();
      if (!clean) continue;
      const target = resolve(base, decodeURI(clean));
      if (!existsSync(target)) err(file, `${key}="${raw}" 指向的文件不存在`);
    }

    for (const id of (attr(tag, 'data-clue') || '').split(',')) {
      const v = id.trim();
      if (!v) continue;
      if (!ID_RE.test(v)) err(file, `data-clue 编号非法：${v}`);
      else if (!granted.has(v)) granted.set(v, []);
      granted.get(v)?.push(rel(file));
    }

    const auto = attr(tag, 'data-clue-auto');
    if (auto) {
      if (!ID_RE.test(auto)) err(file, `data-clue-auto 编号非法：${auto}`);
      else { if (!granted.has(auto)) granted.set(auto, []); granted.get(auto).push(rel(file)); }
    }

    const need = attr(tag, 'data-require');
    if (need) {
      for (const id of need.split(',')) {
        const v = id.trim();
        if (!v) continue;
        if (!ID_RE.test(v)) err(file, `data-require 编号非法：${v}`);
        else { if (!required.has(v)) required.set(v, []); required.get(v).push(rel(file)); }
      }
      if (!attr(tag, 'data-lockhint')) warn(file, `锁住的链接没写 data-lockhint：${attr(tag, 'href')}`);
    }

    const gate = attr(tag, 'data-gate');
    if (gate && !HEX64_RE.test(gate)) err(file, `data-gate 不是 64 位十六进制：${gate}`);
    for (const id of (attr(tag, 'data-gate-clue') || '').split(',')) {
      const v = id.trim();
      if (!v) continue;
      if (!ID_RE.test(v)) err(file, `data-gate-clue 编号非法：${v}`);
      else { if (!granted.has(v)) granted.set(v, []); granted.get(v).push(rel(file)); }
    }
  }

  for (const m of src.matchAll(/(?:^|[^\d:])([01]?\d|2[0-3]):([0-5]\d)(?![\d:])/g)) {
    const t = `${m[1].padStart(2, '0')}:${m[2]}`;
    if (!times.has(t)) times.set(t, []);
    times.get(t).push(rel(file));
  }
}

/* 2. 死锁：要求了却全站没人给 */
for (const [id, users] of required) {
  if (!granted.has(id)) {
    err(users.map((u) => join(ROOT, u))[0] || ROOT, `死锁：${id} 被 ${users.join(' / ')} 要求，但没有任何页面给出`);
  }
}

/* 3. 可达性 */
const start = join(ROOT, 'index.html');
const seen = new Set();
const queue = existsSync(start) ? [start] : [];
while (queue.length) {
  const file = queue.shift();
  if (seen.has(file)) continue;
  seen.add(file);
  const src = readFileSync(file, 'utf8');
  const base = dirname(file);
  for (const tag of tags(src)) {
    for (const key of ['href', 'src']) {
      const raw = attr(tag, key);
      if (!raw || /^(https?:|mailto:|tel:|data:|javascript:)/i.test(raw)) continue;
      const clean = raw.split('#')[0].split('?')[0].trim();
      if (!clean || !clean.endsWith('.html')) continue;
      const target = resolve(base, decodeURI(clean));
      if (existsSync(target) && !seen.has(target)) queue.push(target);
    }
  }
}
for (const file of htmls) {
  const r = rel(file);
  if (seen.has(file)) continue;
  if (UNREACHABLE_OK.some((re) => re.test(r))) continue;
  warn(file, `从 index.html 走不到（漏链，或是故意藏的页？）：${r}`);
}

/* 4. 时间戳 */
for (const [t, where] of times) {
  if (CANON[t] || INTENTIONAL[t]) continue;
  const min = toMinutes(t);
  const hit = Object.keys(CANON).find((c) => circleDist(min, toMinutes(c)) <= NEAR_MIN);
  if (hit) {
    warn(join(ROOT, where[0]), `时间戳 ${t} 疑似 "${CANON[hit]}"（${hit}）写歪了：出现在 ${where.join(' / ')}`);
  }
}

console.log(`扫描 ${htmls.length} 个 HTML · 线索给出 ${granted.size} 个 · 被要求 ${required.size} 个 · 时间戳 ${times.size} 种`);
console.log('可达页面 ' + seen.size + '/' + htmls.length +
  ' · 已登记标准时刻 ' + Object.keys(CANON).filter((c) => times.has(c)).length + '/' + Object.keys(CANON).length);

if (warns.length) {
  console.log('\nWARN (' + warns.length + ')');
  warns.forEach((w) => console.log('  - ' + w));
}
if (errors.length) {
  console.log('\nERROR (' + errors.length + ')');
  errors.forEach((e) => console.log('  ! ' + e));
  process.exit(1);
}
console.log('\n0 个错误。');
