/**
 * 世界快照数据源（WorldEvent → WorldSnapshotAt）：纯函数测试（零 IO）。
 * 覆盖：normalize 补默认（与内核同口径）、snapshot 的 scope/半开区间/六桶、草稿校验与组装。
 */
import { describe, expect, it } from 'vitest';
import type { ProposedEvent, WorldEvent, WorldSnapshotAt } from '@novel/contracts';
import {
  ENTITY_TYPES,
  WORLD_EVENT_TYPES,
  buildProposedEvent,
  isEntityType,
  isWorldEventType,
  normalizeWorldEvent,
  snapshotFromEvents,
  stableHash,
} from '../world/snapshot.js';

const SCOPE = { projectId: 'p-dream', branchId: 'main', timelineId: 'T1' };

function ev(over: Partial<ProposedEvent> = {}): WorldEvent {
  return normalizeWorldEvent({
    projectId: SCOPE.projectId,
    branchId: SCOPE.branchId,
    timelineId: SCOPE.timelineId,
    storyTime: 1,
    type: 'state_set',
    entityId: 'linche',
    entityType: 'character',
    attribute: 'alive',
    value: true,
    ...over,
  });
}

describe('normalizeWorldEvent（与内核 normalize 同口径）', () => {
  it('缺省 valid = {from: storyTime, to: null}，id = contentHash，recordedAt = epoch，source = user', () => {
    const e = ev({ storyTime: 3 });
    expect(e.valid).toEqual({ from: 3, to: null });
    expect(e.id).toBe(e.contentHash);
    expect(e.recordedAt).toBe(new Date(0).toISOString());
    expect(e.source).toBe('user');
    expect(e.causeEventIds).toEqual([]);
    expect(e.requires).toEqual([]);
  });

  it('显式 valid / contentHash / id / recordedAt / source 原样保留（不被覆盖）', () => {
    const e = ev({
      valid: { from: 1, to: 5 },
      contentHash: 'h:custom',
      id: 'e1',
      recordedAt: '2026-12-29T00:00:00.000Z',
      source: 'test',
    });
    expect(e.valid).toEqual({ from: 1, to: 5 });
    expect(e.contentHash).toBe('h:custom');
    expect(e.id).toBe('e1');
    expect(e.recordedAt).toBe('2026-12-29T00:00:00.000Z');
    expect(e.source).toBe('test');
  });

  it('同一输入得到相同 contentHash（determinism），且对 content 敏感', () => {
    const a = ev();
    const b = ev();
    expect(a.contentHash).toBe(b.contentHash);
    expect(a.contentHash).toBe(stableHash(JSON.stringify([
      SCOPE.projectId, SCOPE.branchId, SCOPE.timelineId, 1, 'state_set', 'linche', 'alive', true, { from: 1, to: null }, [],
    ])));
    expect(ev({ value: false }).contentHash).not.toBe(a.contentHash);
    expect(ev({ attribute: 'age' }).contentHash).not.toBe(a.contentHash);
  });

  it('不改输入、产出是新对象（valid/causeEventIds/requires 都是拷贝）', () => {
    const p: ProposedEvent = {
      projectId: 'p', branchId: 'main', timelineId: 'T1', storyTime: 2, type: 'assert',
      entityId: 'e', entityType: 'item', attribute: 'name', value: '钥匙',
    };
    const e = normalizeWorldEvent(p);
    expect(e.valid).not.toBe(p.valid);
    e.valid.from = 99;
    expect(p.valid).toBeUndefined();
  });
});

describe('snapshotFromEvents（T 时刻快照）', () => {
  const events: WorldEvent[] = [
    ev({ storyTime: 1, attribute: 'name', value: '林澈' }),
    ev({ storyTime: 2, attribute: 'alive', value: true }),
    ev({ storyTime: 3, entityId: 'key', entityType: 'item', attribute: 'owner', value: { id: 'linche' } }),
    ev({ storyTime: 4, entityId: 'lab', entityType: 'location', attribute: 'name', value: '实验室' }),
    ev({ storyTime: 5, entityId: 'f1', entityType: 'faction', attribute: 'name', value: '调查组' }),
    ev({ storyTime: 6, entityId: 'plot1', entityType: 'plot', attribute: 'status', value: 'active' }),
    ev({ storyTime: 7, entityId: 'r1', entityType: 'rule', attribute: 'text', value: '不可复活' }),
    ev({ storyTime: 2, entityId: 'linche', attribute: 'age', value: 20, valid: { from: 2, to: 4 } }),
  ];

  it('六桶按 entityType 分；六个桶全在（空桶也有）', () => {
    const s = snapshotFromEvents(events, SCOPE, 10);
    expect(s.branchId).toBe('main');
    expect(s.timelineId).toBe('T1');
    expect(s.at).toBe(10);
    expect(s.characters.map((e) => e.entityId)).toEqual(['linche', 'linche']);
    expect(s.items.map((e) => e.entityId)).toEqual(['key']);
    expect(s.locations.map((e) => e.entityId)).toEqual(['lab']);
    expect(s.factions.map((e) => e.entityId)).toEqual(['f1']);
    expect(s.activePlots.map((e) => e.entityId)).toEqual(['plot1']);
    expect(s.rules.map((e) => e.entityId)).toEqual(['r1']);
  });

  it('半开区间：valid.from <= at < valid.to（端点相等不算）', () => {
    const at4 = snapshotFromEvents(events, SCOPE, 4);
    // age [2,4) 在 at=4 已失效
    expect(at4.characters.filter((e) => e.attribute === 'age')).toHaveLength(0);
    const at3 = snapshotFromEvents(events, SCOPE, 3);
    expect(at3.characters.filter((e) => e.attribute === 'age')).toHaveLength(1);
    // age 从 2 起，at=1 看不到
    expect(snapshotFromEvents(events, SCOPE, 1).characters.map((e) => e.attribute)).toEqual(['name']);
  });

  it('只取同 branch/timeline 的事件（跨 branch/跨 timeline 隔离）', () => {
    const mixed = [
      ...events,
      ev({ branchId: 'alt', entityId: 'x-branch', attribute: 'name', value: 'B' }),
      ev({ timelineId: 'T2', entityId: 'x-timeline', attribute: 'name', value: 'B' }),
    ];
    const s = snapshotFromEvents(mixed, SCOPE, 10);
    const ids = [...s.characters, ...s.items, ...s.locations, ...s.factions, ...s.activePlots, ...s.rules].map((e) => e.entityId);
    expect(ids).not.toContain('x-branch');
    expect(ids).not.toContain('x-timeline');
  });

  it('EntityState 形状对齐内核 toState（id=sourceEventId、contentHash 一致）', () => {
    const e = events[0]!;
    const s = snapshotFromEvents([e], SCOPE, 10);
    expect(s.characters[0]).toEqual({
      id: e.id,
      projectId: e.projectId,
      branchId: e.branchId,
      timelineId: e.timelineId,
      entityId: e.entityId,
      entityType: e.entityType,
      attribute: e.attribute,
      value: e.value,
      valid: e.valid,
      sourceEventId: e.id,
      storyTime: e.storyTime,
      contentHash: e.contentHash,
    });
  });

  it('返回拷贝：改快照不影响原事件；空事件 → 六空桶', () => {
    const s = snapshotFromEvents([ev()], SCOPE, 5);
    s.characters[0]!.valid.to = 9;
    expect(events[0]!.valid.to).toBeNull();
    const empty: WorldSnapshotAt = snapshotFromEvents([], SCOPE, 0);
    expect(empty).toEqual({
      branchId: 'main', timelineId: 'T1', at: 0,
      characters: [], items: [], activePlots: [], factions: [], rules: [], locations: [],
    });
  });
});

describe('buildProposedEvent（录入草稿 → ProposedEvent）', () => {
  const okDraft = {
    entityId: 'linche', entityType: 'character', attribute: 'name', value: '林澈', storyTime: '3', type: 'state_set',
  };

  it('合法草稿 → ProposedEvent（scope 字段补齐，valid 默认 {from:storyTime,to:null}，source=user）', () => {
    const r = buildProposedEvent(okDraft, SCOPE);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.event).toEqual({
      projectId: 'p-dream', branchId: 'main', timelineId: 'T1',
      storyTime: 3, type: 'state_set', entityId: 'linche', entityType: 'character',
      attribute: 'name', value: '林澈', valid: { from: 3, to: null }, source: 'user',
    });
  });

  it('去首尾空白；空串报对应 code', () => {
    const r = buildProposedEvent({ ...okDraft, entityId: '  linche  ', attribute: ' name ' }, SCOPE);
    expect(r.ok && r.event.entityId).toBe('linche');
    expect(r.ok && r.event.attribute).toBe('name');
    expect(buildProposedEvent({ ...okDraft, entityId: '   ' }, SCOPE)).toMatchObject({ ok: false, code: 'entityId' });
    expect(buildProposedEvent({ ...okDraft, attribute: '' }, SCOPE)).toMatchObject({ ok: false, code: 'attribute' });
    expect(buildProposedEvent({ ...okDraft, value: '  ' }, SCOPE)).toMatchObject({ ok: false, code: 'value' });
  });

  it('entityType / type 枚举校验；storyTime 必须是非负整数', () => {
    expect(buildProposedEvent({ ...okDraft, entityType: 'god' }, SCOPE)).toMatchObject({ ok: false, code: 'entityType' });
    expect(buildProposedEvent({ ...okDraft, type: 'teleport' }, SCOPE)).toMatchObject({ ok: false, code: 'type' });
    for (const bad of ['', 'abc', '-1', '1.5']) {
      expect(buildProposedEvent({ ...okDraft, storyTime: bad }, SCOPE)).toMatchObject({ ok: false, code: 'storyTime' });
    }
    expect(buildProposedEvent({ ...okDraft, storyTime: 0 }, SCOPE)).toMatchObject({ ok: true });
  });

  it('枚举工具与常量一致', () => {
    expect(ENTITY_TYPES).toHaveLength(6);
    expect(WORLD_EVENT_TYPES).toHaveLength(8);
    expect(isEntityType('character')).toBe(true);
    expect(isEntityType('Character')).toBe(false);
    expect(isWorldEventType('move')).toBe(true);
    expect(isWorldEventType('nope')).toBe(false);
  });

  it('草稿 → normalize → 快照：一条录入能立刻在快照里看到', () => {
    const r = buildProposedEvent(okDraft, SCOPE);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const e = normalizeWorldEvent(r.event);
    const s = snapshotFromEvents([e], SCOPE, 3);
    expect(s.characters).toHaveLength(1);
    expect(s.characters[0]!.value).toBe('林澈');
    expect(s.characters[0]!.valid).toEqual({ from: 3, to: null });
  });
});
