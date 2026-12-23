#!/usr/bin/env node
/**
 * build-electron.mjs — 用 esbuild 把 Electron 主进程 / 预加载脚本打成 CJS。
 *
 * 产出（两个文件，根 package.json 是 "type":"module" 所以必须是 .cjs）：
 *   electron/dist/main.cjs      入口 electron/main.ts
 *   electron/dist/preload.cjs   入口 electron/preload.ts（sandbox preload 必须是 CJS）
 *
 * 约束：
 * - `external: ['electron', 'better-sqlite3']` —— electron 由运行时提供；better-sqlite3 是原生模块，
 *   必须留在 node_modules 里由 Node 直接加载（不能打进 bundle）。
 * - 入口缺失（例如清理后误跑）→ 非 0 退出并把缺的路径打出来。
 * - 产物落在 electron/dist/（.gitignore 已忽略），打包时由 electron-builder 收进 asar。
 */

import { build } from 'esbuild';
import { existsSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const OUT_DIR = resolve(ROOT, 'electron', 'dist');

/** 入口 → 产物 的映射（顺序固定，日志可读）。 */
const TARGETS = [
  { entry: 'electron/main.ts', out: 'electron/dist/main.cjs' },
  { entry: 'electron/preload.ts', out: 'electron/dist/preload.cjs' },
];

const missing = TARGETS.map((t) => resolve(ROOT, t.entry)).filter((p) => !existsSync(p));
if (missing.length > 0) {
  console.error('build-electron: 缺少入口文件：');
  for (const p of missing) console.error(`  - ${p}`);
  process.exit(1);
}

mkdirSync(OUT_DIR, { recursive: true });

try {
  for (const target of TARGETS) {
    const entry = resolve(ROOT, target.entry);
    const outfile = resolve(ROOT, target.out);
    mkdirSync(dirname(outfile), { recursive: true });
    await build({
      entryPoints: [entry],
      outfile,
      bundle: true,
      platform: 'node',
      format: 'cjs',
      target: 'node22',
      external: ['electron', 'better-sqlite3'],
      // 主进程里 __dirname 指向 electron/dist，preload 路径与 dist 根都按它定位。
      // esbuild 在 CJS 输出下保留原生 __dirname，无需 banner。
      sourcemap: false,
      minify: false,
      logLevel: 'warning',
    });
    console.log(`build-electron: ${target.entry} -> ${target.out}`);
  }
} catch (err) {
  console.error('build-electron 失败：', err instanceof Error ? err.message : err);
  process.exit(1);
}
