/**
 * npm run dream —— 无 key 端到端演示。
 * 全程 MockAdapter（模板提案，明确标注「非 AI 生成」），离线跑通完整一轮梦境：
 * 定基调 → 提案 → 选卡 → 预览 → precheck → commit → 快照刷新 →
 * 硬冲突 Blocked + resolutionOptions → 裁决 → 重检 → 再提交。
 * 若检测到 DEEPSEEK_API_KEY，会打印一行提示（演示脚本仍固定用 Mock 以保证可复现）。
 */

import { createKernel } from '@novel/kernel';
import {
  DreamMachine,
  MockAdapter,
  readDeepSeekKey,
  summarizeSnapshot,
} from '@novel/dream-core';
import { CONFLICT_PROPOSAL, ENTITIES, MOCK_SCRIPT, ORIGIN, SCOPE, TONE } from './fixture.js';

const rule = (ch = '─', n = 66): string => ch.repeat(n);
const section = (title: string): void => {
  console.log(`\n${rule('═')}\n  ${title}\n${rule('═')}`);
};

async function main(): Promise<void> {
  const key = readDeepSeekKey();
  console.log(`${rule('═')}`);
  console.log('  🌙 梦境模式 · 端到端原型演示（无 key / 离线）');
  console.log(`${rule('═')}`);
  console.log(key
    ? '  检测到 DEEPSEEK_API_KEY：浏览器界面可切到 BYOK 路径；本演示固定用 Mock 保证可复现。'
    : '  未检测到 DEEPSEEK_API_KEY：使用离线模板提案（模板提案 · 非 AI 生成）。');

  const kernel = createKernel();
  const adapter = new MockAdapter(MOCK_SCRIPT);
  const machine = new DreamMachine({ kernel, adapter, scope: SCOPE, at: 12 });

  // ---- ① 定基调 ----
  section('① 定基调 → 建立时间线 / 登记实体 / 提交起点事件');
  console.log(`  基调：${TONE.genre} · ${TONE.theme} · ${TONE.protagonist}`);
  const p1 = await machine.startTone(TONE, ENTITIES, ORIGIN);
  console.log(`  相位：${machine.phase}　提案来源：${p1.origin === 'template' ? '模板提案 · 非 AI 生成' : 'AI 生成'}`);
  console.log(`  DM：${p1.narration}`);
  for (const c of p1.choices) {
    console.log(`    〔${c.id}〕${c.title}`);
    c.consequences.forEach((x) => console.log(`        ↳ 将影响：${x}`));
  }

  // ---- ② 选卡 → 预览 → 提交 ----
  section('② 选择 / 预览 / precheck / commit / 快照刷新');
  const preview = machine.previewChoice('c-take-key');
  console.log(`  相位：${machine.phase}`);
  console.log(`  后果预告：${preview.consequences.join('；')}`);
  console.log(`  待写入事件：${preview.events.map((e) => `${e.entityId}.${e.attribute}=${JSON.stringify(e.value)}@${e.storyTime}`).join(', ')}`);
  const r1 = await machine.commitPreview();
  console.log(`  precheck/commit：ok=${r1.ok}　硬冲突=${r1.hardConflicts.length}　相位=${machine.phase}`);
  console.log('  世界事实常驻区（snapshotAt(12)）：');
  console.log(summarizeSnapshot(machine.snapshot).split('\n').map((l) => '    ' + l).join('\n'));

  // ---- ③ 第二轮：自由输入 + 提案 ----
  section('③ 自由输入优先 + 第二轮提案');
  const p2 = await machine.freeInput('走廊尽头好像有人，我想看看是谁。');
  console.log(`  DM：${p2.narration}`);
  p2.choices.forEach((c) => console.log(`    〔${c.id}〕${c.title}　↳ ${c.consequences.join('；')}`));
  machine.previewChoice('c-greet');
  const r2 = await machine.commitPreview();
  console.log(`  提交：ok=${r2.ok}　相位=${machine.phase}`);

  // ---- ④ 硬冲突 → Blocked → 裁决 ----
  section('④ 硬冲突拦截 → Blocked + resolutionOptions → 裁决');
  // 用冲突提案再走一轮（直接注入一段新脚本）
  const conflictMachine = new DreamMachine({
    kernel,
    adapter: new MockAdapter([CONFLICT_PROPOSAL]),
    scope: SCOPE,
    at: 12,
  });
  // 复用已落库世界：重新登记 + 重放起点（kernel 里已有，commit 幂等）
  const p3 = await conflictMachine.propose(CONFLICT_PROPOSAL);
  console.log(`  DM：${p3.narration}`);
  conflictMachine.previewChoice('c-hand-over');
  const blocked = await conflictMachine.commitPreview();
  console.log(`  precheck/commit：ok=${blocked.ok}　相位=${conflictMachine.phase}`);
  for (const hc of blocked.hardConflicts) {
    console.log(`    ⛔ 硬冲突 ${hc.code}：${hc.message}`);
    console.log(`       可裁决：${hc.resolutionOptions.map((o) => o.label).join(' / ')}`);
  }
  if (conflictMachine.phase === 'blocked' && conflictMachine.blocked) {
    // 演示用 change_state 裁决：把 owner 改为一个不与现有值冲突的占位（语义演示）
    const revised = conflictMachine.resolveBlock('change_state', { newValue: 'linche' });
    console.log(`  应用裁决 change_state → 新事件：${revised.events.map((e) => `${e.attribute}=${JSON.stringify(e.value)}`).join(', ')}`);
    const r3 = await conflictMachine.commitPreview();
    console.log(`  重检再提交：ok=${r3.ok}　相位=${conflictMachine.phase}`);
    console.log(`  世界事实未被破坏：key.owner 仍为 "${machine.snapshot.items.find((s) => s.attribute === 'owner')?.value ?? '?'}"`);
  }

  // ---- ⑤ 领域事件与导出 ----
  section('⑤ 领域事件 / 幂等 / 快照');
  console.log(`  内核已提交世界事件数：${kernel.world.view().events.length}`);
  console.log(`  snapshotAt(12) 六组字段：${Object.keys(machine.snapshot).filter((k) => Array.isArray((machine.snapshot as unknown as Record<string, unknown>)[k])).join(', ')}`);

  section('DREAM DEMO COMPLETE');
  console.log('  一轮梦境已跑通：定基调 → 提案 → 选择 → 预览 → precheck → commit → 快照刷新 → 冲突裁决。');
  console.log('  全程仅经 KernelFacade 与梦境纯逻辑层，未改内核/契约任何源码。');
}

main().catch((err) => {
  console.error('演示失败：', err);
  process.exitCode = 1;
});
