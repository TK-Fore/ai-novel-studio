#!/usr/bin/env node
/**
 * scan-secrets.mjs — CI 密钥泄露扫描（门禁）
 *
 * 扫描范围：
 *   1) apps/dream-shell/dist/**  —— 构建产物（防止 DEEPSEEK_API_KEY 被注入前端 bundle）
 *   2) 仓库 git 跟踪文件        —— 防止真实 key 入库
 *
 * 命中规则：
 *   - 明确前缀：sk-[A-Za-z0-9]{16,} / sk-ant-[A-Za-z0-9_-]{16,}
 *   - 高熵长串：长度 32~256、Shannon 熵 > 4.5、字母+数字混合（启发式）
 *
 * 输出约定：只打印「相对路径:行号 + 命中标签」，绝不打印命中内容本身。
 * 退出码：命中 >=1 处 → 1；干净 → 0。
 */

import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { relative, join, resolve, sep } from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const DIST_DIR = join(ROOT, 'apps', 'dream-shell', 'dist');
const SELF = resolve(fileURLToPath(import.meta.url));

const PREFIX_RULES = [
  { label: 'PREFIX:sk', re: /sk-[A-Za-z0-9]{16,}/g },
  { label: 'PREFIX:sk-ant', re: /sk-ant-[A-Za-z0-9_-]{16,}/g },
  // minisign 私钥（签名密钥）：明文或 base64 形态都不许入库。公钥不在此列（见 PUBLIC_KEY_MARKER）。
  {
    label: 'PREFIX:minisign-secret',
    re: /(?:untrusted comment: minisign (?:encrypted )?secret key|dW50cnVzdGVkIGNvbW1lbnQ6IG1pbmlzaWduIGVuY3J5cHRlZCBzZWNyZXQga2V5|dW50cnVzdGVkIGNvbW1lbnQ6IG1pbmlzaWduIHNlY3JldCBrZXk)/g,
  },
];

const MAX_BYTES = 5 * 1024 * 1024; // 跳过 >5MB 文件
const ENTROPY_MIN_LEN = 32;
const ENTROPY_MAX_LEN = 256;
const ENTROPY_THRESHOLD = 4.5;

// lockfile 的 integrity/resolved 是结构性 base64 hash，非密钥；整体跳过熵检测。
const LOCKFILES = new Set(['package-lock.json', 'npm-shrinkwrap.json', 'yarn.lock', 'pnpm-lock.yaml', 'bun.lockb']);
// 含这些标记的行是依赖完整性哈希/source map，跳过熵检测。
const HASH_LINE = /data:|sourceMappingURL|integrity|resolved|sha1-|sha256-|sha384-|sha512-|"hash"\s*:/i;
// Tauri updater 的 minisign **公钥**：本身就是要随应用分发的公开信息（base64 形态必然触发熵规则）。
// 只跳过「看起来确实是 minisign 公钥」的行；公钥字段里若塞了私钥 / 其它高熵串，仍会被上面两条规则拦下。
const PUBLIC_KEY_MARKER = /dW50cnVzdGVkIGNvbW1lbnQ6IG1pbmlzaWduIHB1YmxpYyBrZXk/;
const isPublicKeyLine = (line) => /"pubkey"\s*:/.test(line) && PUBLIC_KEY_MARKER.test(line);

function shannon(s) {
  const freq = new Map();
  for (const ch of s) freq.set(ch, (freq.get(ch) ?? 0) + 1);
  let h = 0;
  for (const n of freq.values()) {
    const p = n / s.length;
    h -= p * Math.log2(p);
  }
  return h;
}

function walk(dir, out) {
  if (!existsSync(dir)) return;
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    const st = statSync(p);
    if (st.isDirectory()) walk(p, out);
    else if (st.isFile()) out.add(p);
  }
}

function trackedFiles() {
  try {
    const out = execFileSync('git', ['ls-files', '-z'], { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    return out.split('\0').filter(Boolean).map((f) => join(ROOT, f));
  } catch {
    return []; // 尚未 git init 时优雅降级：仅扫 dist
  }
}

function rel(abs) {
  return relative(ROOT, abs).split(sep).join('/');
}

const candidates = new Set();
walk(DIST_DIR, candidates); // dist 文件
for (const f of trackedFiles()) candidates.add(f);

const findings = [];
let scanned = 0;

for (const abs of candidates) {
  if (resolve(abs) === SELF) continue; // 排除脚本自身（含规则字面量）
  let st;
  try { st = statSync(abs); } catch { continue; }
  if (!st.isFile() || st.size > MAX_BYTES) continue;
  let text;
  try { text = readFileSync(abs, 'utf8'); } catch { continue; }
  scanned++;
  const file = rel(abs);
  const basename = abs.split(sep).pop() ?? '';
  const isLock = LOCKFILES.has(basename);
  const lines = text.split(/\r?\n/);

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const lineNo = i + 1;

    // 明确前缀
    for (const rule of PREFIX_RULES) {
      rule.re.lastIndex = 0;
      if (rule.re.test(line)) findings.push(`${file}:${lineNo}\t${rule.label}`);
    }

    // 高熵长串（lockfile、哈希行与 minisign 公钥字段跳过，避免 base64 integrity / 公钥误报）
    if (isLock || HASH_LINE.test(line) || isPublicKeyLine(line)) continue;
    const tokens = line.match(/[A-Za-z0-9_-]{32,256}/g) ?? [];
    for (const tok of tokens) {
      if (!/[a-z]/.test(tok) || !/[A-Z]/.test(tok) || !/[0-9]/.test(tok)) continue;
      if (shannon(tok) > ENTROPY_THRESHOLD) {
        findings.push(`${file}:${lineNo}\tENTROPY`);
        break; // 同一行只报一次熵命中
      }
    }
  }
}

if (findings.length > 0) {
  console.error(`[scan-secrets] FAIL — ${findings.length} finding(s):`);
  for (const f of findings) console.error(`  ${f}`);
  process.exit(1);
}

console.log(`[scan-secrets] OK — ${scanned} file(s) scanned, no secrets found.`);
process.exit(0);
