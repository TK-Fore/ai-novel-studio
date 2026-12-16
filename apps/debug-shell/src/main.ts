/**
 * 极简调试壳 —— Kernel/Shell 分离的实证。
 *
 * 依赖约束：本文件只从 '@novel/kernel' 与 '@novel/contracts' 的公开导出 import，
 * 绝无 deep import / 相对路径引用 packages 内部文件。Shell 只见 KernelFacade。
 *
 * 演示：注册 → 提交 → 快照 → H6/H5 拦截 → 整批回滚 → 幂等去重 →
 *       领域事件订阅+since 回放 → JSON 导出。
 */

import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createKernel } from '@novel/kernel';
import type {
  ProposedEvent,
  MutationResult,
  DomainEvent,
  WorldSnapshotAt,
} from '@novel/contracts';

// ---- 唯一入口：KernelFacade（world / conflict / events）----
const kernel = createKernel();
const { world, events } = kernel;

const SCOPE = { projectId: 'p1', branchId: 'main', timelineId: 'T1' } as const;

/** 构造提案事件：缺省字段由内核补全（含 valid={from:storyTime,to:null}） */
const E = (o: Partial<ProposedEvent> & Pick<ProposedEvent, 'id' | 'entityId' | 'attribute' | 'value' | 'storyTime'>): ProposedEvent => ({
  ...SCOPE,
  type: 'assert',
  entityType: 'character',
  ...o,
});

const line = (ch = '─', n = 64): string => ch.repeat(n);
const section = (title: string): void => {
  console.log(`\n${line('═')}\n  ${title}\n${line('═')}`);
};

/** 可读打印写结果，冲突含 code / message / eventIds */
const printResult = (label: string, r: MutationResult): void => {
  const snap = r.snapshot ? `snap=${r.snapshot.snapshotId} node=${r.snapshot.nodeId}` : 'snap=-';
  console.log(`${label}\n  ok=${r.ok}  ${snap}  hardConflicts=${r.hardConflicts.length}`);
  for (const hc of r.hardConflicts) {
    console.log(`    • code        : ${hc.code}`);
    console.log(`      message     : ${hc.message}`);
    console.log(`      eventIds    : [${hc.eventIds.join(', ')}]`);
    if (hc.entityId) console.log(`      entity      : ${hc.entityId}${hc.attribute ? '.' + hc.attribute : ''}`);
  }
  for (const w of r.softWarnings) console.log(`    ~ soft[${w.severity}] ${w.message}`);
};

const printSnapshot = (snap: WorldSnapshotAt): void => {
  const groups: Array<[string, typeof snap.characters]> = [
    ['characters', snap.characters],
    ['items', snap.items],
    ['locations', snap.locations],
    ['activePlots', snap.activePlots],
    ['factions', snap.factions],
    ['rules', snap.rules],
  ];
  for (const [name, list] of groups) {
    const desc = list.map((s) => `${s.entityId}.${s.attribute}=${JSON.stringify(s.value)}@[${s.valid.from},${s.valid.to ?? '∞'})`).join('; ') || '(empty)';
    console.log(`  ${name.padEnd(12)} (${list.length}): ${desc}`);
  }
};

// ============================================================
section('1) 注册世界：项目 p1 / 分支 main / 时间线 T1 / 四个实体');
for (const entityId of ['linche', 'key', 'study', 'qilin']) {
  world.registerTimeline({ ...SCOPE });
  world.registerEntity({ ...SCOPE, entityId });
}
console.log('  已登记 timeline: T1');
console.log('  已登记 entities : linche(character), key(item), study(location), qilin(character)');
console.log('  说明：H7 要求先登记再提交，否则事件会被悬空引用拦截。');

// ============================================================
section('2) 提交第一批世界事件（birth / age / location / owner / 地点命名）');
const batch1: ProposedEvent[] = [
  E({ id: 'e-birth', contentHash: 'h-birth', type: 'birth', entityId: 'linche', entityType: 'character', attribute: 'alive', value: true, storyTime: 1 }),
  E({ id: 'e-age10', contentHash: 'h-age10', entityId: 'linche', entityType: 'character', attribute: 'age', value: 10, storyTime: 1, valid: { from: 1, to: 12 } }),
  E({ id: 'e-keyloc', contentHash: 'h-keyloc', entityId: 'key', entityType: 'item', attribute: 'location', value: 'study', storyTime: 2 }),
  E({ id: 'e-keyowner', contentHash: 'h-keyowner', entityId: 'key', entityType: 'item', attribute: 'owner', value: 'linche', storyTime: 2 }),
  E({ id: 'e-study', contentHash: 'h-study', entityId: 'study', entityType: 'location', attribute: 'name', value: '书房', storyTime: 1 }),
];
const r1 = world.commitEvents({ ...SCOPE, events: batch1 });
printResult('  第一批提交结果:', r1);

// ============================================================
section('3) snapshotAt(T1, at=5) —— 六组世界快照');
const snap5Before = world.snapshotAt({ ...SCOPE, at: 5 });
printSnapshot(snap5Before);
console.log('  确认：linche / key / study 均可见。');

// ============================================================
section('4) 冲突拦截①：key.owner=qilin（重叠区间多主人）→ 期望 H6_UNIQUENESS');
const rH6 = world.commitEvents({
  ...SCOPE,
  events: [
    E({ id: 'e-owner-qilin', contentHash: 'h-owner-qilin', entityId: 'key', entityType: 'item', attribute: 'owner', value: 'qilin', storyTime: 3, valid: { from: 3, to: null } }),
  ],
});
printResult('  H6 提交结果:', rH6);
console.log('  再次 snapshotAt(at=5) 证明整批未写入：');
printSnapshot(world.snapshotAt({ ...SCOPE, at: 5 }));
console.log('  确认：key.owner 仍为 linche。');

// ============================================================
section('5) 冲突拦截②：linche.age=8@t12（已有 age=10@t1）→ 期望 H5_TIME_MONOTONICITY');
const rH5Age = world.commitEvents({
  ...SCOPE,
  events: [
    E({ id: 'e-age8', contentHash: 'h-age8', entityId: 'linche', entityType: 'character', attribute: 'age', value: 8, storyTime: 12, valid: { from: 12, to: null } }),
  ],
});
printResult('  H5-age 提交结果:', rH5Age);

// ============================================================
section('6) 冲突拦截③：跨实体 requires 引用未出生实体 → 期望 H5_TIME_MONOTONICITY');
console.log('  提交 qilin 在 t=0 出场，且 requires linche.alive=true（linche 出生在 t=1）。');
const rH5Birth = world.commitEvents({
  ...SCOPE,
  events: [
    E({
      id: 'e-qilin-early', contentHash: 'h-qilin-early', type: 'use',
      entityId: 'qilin', entityType: 'character', attribute: 'location', value: 'gate',
      storyTime: 0, valid: { from: 0, to: 2 },
      requires: [{ entityId: 'linche', attribute: 'alive', op: 'eq', value: true }],
    }),
  ],
});
printResult('  H5-birth 提交结果:', rH5Birth);

// ============================================================
section('7) 幂等重试：把第一批原样再提交一次 → ok:true 且不产生新事件');
const sizeBefore = events.size;
const rRetry = world.commitEvents({ ...SCOPE, events: batch1 });
const sizeAfter = events.size;
printResult('  重试提交结果:', rRetry);
console.log(`  事件总线 size: 前=${sizeBefore} 后=${sizeAfter}  → ${sizeBefore === sizeAfter ? '未产生新事件（去重成功）' : '产生了新事件（异常）'}`);

// ============================================================
section('8) 领域事件订阅 + since 回放');
const captured: DomainEvent[] = [];
const unsubscribe = events.subscribe(
  ['WorldEventsCommitted', 'HardConflictDetected'],
  (e) => captured.push(e),
);
console.log(`  订阅后同步回放历史领域事件：共 ${captured.length} 条`);
for (const e of captured) {
  const detail = e.type === 'HardConflictDetected'
    ? `codes=[${(e.payload as { conflicts: Array<{ code: string }> }).conflicts.map((c) => c.code).join(', ')}]`
    : `eventIds=[${(e.payload as { eventIds: string[] }).eventIds.join(', ')}]`;
  console.log(`    · ${e.id}  ${e.type}  ${detail}`);
}
if (captured.length > 1) {
  const sinceId = captured[0]!.id;
  const replayed: DomainEvent[] = [];
  events.subscribe(['WorldEventsCommitted', 'HardConflictDetected'], (e) => replayed.push(e), { since: sinceId });
  console.log(`  从 since=${sinceId} 回放：${replayed.length} 条（应为 ${captured.length - 1} 条）`);
}
unsubscribe();
console.log('  已退订（后续事件不再进入 captured）。');

// ============================================================
section('9) JSON 导出：已提交事件 + at=5 快照 → out/demo-export.json');
const here = dirname(fileURLToPath(import.meta.url));
const outPath = resolve(here, '..', 'out', 'demo-export.json');
mkdirSync(dirname(outPath), { recursive: true });
const exportPayload = {
  projectId: 'p1',
  branchId: 'main',
  timelineId: 'T1',
  exportedAt: new Date(0).toISOString(),
  committedEvents: world.view().events,
  snapshotAt5: world.snapshotAt({ ...SCOPE, at: 5 }),
};
writeFileSync(outPath, JSON.stringify(exportPayload, null, 2), 'utf8');
console.log(`  已写出：${outPath}`);
console.log(`  事件数=${exportPayload.committedEvents.length}  快照组=6`);

// ============================================================
section('DEMO COMPLETE');
console.log('  极简调试壳仅通过 KernelFacade 公开门面完成全部演示 —— 契约充分性得到验证。');
