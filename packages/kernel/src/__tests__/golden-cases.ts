/**
 * QA 基线 docs/H1-H7-golden-cases.md 的 TS 夹具转写（49 条）。
 * E()/BASE 工厂直接复用文档约定；每条用例字段齐全。
 * H7 存在性建模：夹具默认登记所有引用实体/时间线，仅 H7 冲突用例显式声明未登记项。
 */

import type { WorldEvent, HardConflictCode } from '@novel/contracts';

export const BASE: WorldEvent = {
  id: 'evt-0',
  projectId: 'proj-demo',
  branchId: 'branch-main',
  timelineId: 'tl-main',
  storyTime: 0,
  type: 'assert',
  entityId: 'entity-0',
  entityType: 'character',
  attribute: 'alive',
  value: true,
  valid: { from: 0, to: null },
  causeEventIds: [],
  requires: [],
  source: 'user',
  contentHash: 'sha256:base0000',
  recordedAt: '2026-01-01T00:00:00.000Z',
};

export const E = (o: Partial<WorldEvent>): WorldEvent => ({ ...BASE, ...o });

export interface GoldenCase {
  id: string;
  group: 'H1' | 'H2' | 'H3' | 'H4' | 'H5' | 'H6' | 'H7' | 'G';
  kind: 'conflict' | 'allow';
  events: WorldEvent[];
  expectCodes: HardConflictCode[];
  /** H7 用：这些实体 id 在世界中未登记 */
  unregisteredEntities?: string[];
  /** H7 用：这些时间线 id 在世界中未登记 */
  unregisteredTimelines?: string[];
}

export const GOLDEN_CASES: GoldenCase[] = [
  // ---------- H1 ----------
  {
    id: 'C-H1-1', group: 'H1', kind: 'conflict', expectCodes: ['H1_OVERLAP'],
    events: [
      E({ id: 'e1', contentHash: 'h1', entityId: 'item-sword', entityType: 'item', attribute: 'location', value: 'room-A', storyTime: 10, valid: { from: 10, to: 30 } }),
      E({ id: 'e2', contentHash: 'h2', entityId: 'item-sword', entityType: 'item', attribute: 'location', value: 'room-B', storyTime: 20, valid: { from: 20, to: 40 } }),
    ],
  },
  {
    id: 'C-H1-2', group: 'H1', kind: 'conflict', expectCodes: ['H1_OVERLAP'],
    events: [
      E({ id: 'e3', contentHash: 'h3', entityId: 'char-hero', entityType: 'character', attribute: 'location', value: 'city-X', storyTime: 5, valid: { from: 5, to: 20 } }),
      E({ id: 'e4', contentHash: 'h4', entityId: 'char-hero', entityType: 'character', attribute: 'location', value: 'city-Y', storyTime: 12, valid: { from: 12, to: null } }),
    ],
  },
  {
    id: 'C-H1-3', group: 'H1', kind: 'conflict', expectCodes: ['H1_DUPLICATE_AT'],
    events: [
      E({ id: 'e5', contentHash: 'h5', entityId: 'char-hero', entityType: 'character', attribute: 'age', value: 20, storyTime: 8, valid: { from: 8, to: null } }),
      E({ id: 'e6', contentHash: 'h6', entityId: 'char-hero', entityType: 'character', attribute: 'age', value: 21, storyTime: 8, valid: { from: 8, to: null } }),
    ],
  },
  { id: 'A-H1-1', group: 'H1', kind: 'allow', expectCodes: [], events: [
    E({ id: 'e7', contentHash: 'h7', entityId: 'item-sword', entityType: 'item', attribute: 'location', value: 'room-A', storyTime: 10, valid: { from: 10, to: 20 } }),
    E({ id: 'e8', contentHash: 'h8', entityId: 'item-sword', entityType: 'item', attribute: 'location', value: 'room-B', storyTime: 20, valid: { from: 20, to: 40 } }),
  ] },
  { id: 'A-H1-2', group: 'H1', kind: 'allow', expectCodes: [], events: [
    E({ id: 'e9', contentHash: 'h9', entityId: 'char-hero', attribute: 'location', value: 'room-A', storyTime: 5, valid: { from: 5, to: null } }),
    E({ id: 'e10', contentHash: 'h10', entityId: 'char-hero', attribute: 'age', value: 20, storyTime: 5, valid: { from: 5, to: null } }),
  ] },
  { id: 'A-H1-3', group: 'H1', kind: 'allow', expectCodes: [], events: [
    E({ id: 'e11', contentHash: 'h11', entityId: 'char-hero', attribute: 'location', value: 'room-X', storyTime: 5, valid: { from: 5, to: null } }),
  ] },
  { id: 'A-H1-4', group: 'H1', kind: 'allow', expectCodes: [], events: [
    E({ id: 'e12', contentHash: 'h12', branchId: 'branch-main', entityId: 'item-sword', attribute: 'location', value: 'room-A', storyTime: 10, valid: { from: 10, to: 20 } }),
    E({ id: 'e13', contentHash: 'h13', branchId: 'branch-alt', entityId: 'item-sword', attribute: 'location', value: 'room-B', storyTime: 10, valid: { from: 10, to: 20 } }),
  ] },
  { id: 'A-H1-5', group: 'H1', kind: 'allow', expectCodes: [], events: [
    E({ id: 'e14', contentHash: 'h14', timelineId: 'tl-main', entityId: 'char-hero', attribute: 'location', value: 'city-A', storyTime: 5, valid: { from: 5, to: null } }),
    E({ id: 'e15', contentHash: 'h15', timelineId: 'tl-alt', entityId: 'char-hero', attribute: 'location', value: 'city-B', storyTime: 5, valid: { from: 5, to: null } }),
  ] },

  // ---------- H2 ----------
  {
    id: 'C-H2-1', group: 'H2', kind: 'conflict', expectCodes: ['H2_ILLEGAL_TRANSITION'],
    events: [
      E({ id: 'e1', contentHash: 'h1', entityId: 'char-hero', entityType: 'character', attribute: 'alive', value: false, storyTime: 5, valid: { from: 5, to: 10 } }),
      E({ id: 'e2', contentHash: 'h2', entityId: 'char-hero', entityType: 'character', attribute: 'alive', value: true, storyTime: 10, valid: { from: 10, to: null } }),
    ],
  },
  {
    id: 'C-H2-2', group: 'H2', kind: 'conflict', expectCodes: ['H2_ILLEGAL_TRANSITION'],
    events: [
      E({ id: 'e3', contentHash: 'h3', type: 'assert', entityId: 'item-cup', entityType: 'item', attribute: 'alive', value: false, storyTime: 5, valid: { from: 5, to: null } }),
      E({ id: 'e4', contentHash: 'h4', type: 'use', entityId: 'item-cup', entityType: 'item', attribute: 'alive', value: true, storyTime: 12, valid: { from: 12, to: null } }),
    ],
  },
  { id: 'A-H2-1', group: 'H2', kind: 'allow', expectCodes: [], events: [
    E({ id: 'e5', contentHash: 'h5', entityId: 'char-hero', attribute: 'alive', value: true, storyTime: 5, valid: { from: 5, to: 10 } }),
    E({ id: 'e6', contentHash: 'h6', entityId: 'char-hero', attribute: 'alive', value: false, storyTime: 10, valid: { from: 10, to: null } }),
  ] },
  { id: 'A-H2-2', group: 'H2', kind: 'allow', expectCodes: [], events: [
    E({ id: 'e7', contentHash: 'h7', entityId: 'char-hero', attribute: 'alive', value: true, storyTime: 5, valid: { from: 5, to: 10 } }),
    E({ id: 'e8', contentHash: 'h8', entityId: 'char-hero', attribute: 'alive', value: true, storyTime: 10, valid: { from: 10, to: 20 } }),
  ] },
  { id: 'A-H2-3', group: 'H2', kind: 'allow', expectCodes: [], events: [
    E({ id: 'e9', contentHash: 'h9', entityId: 'char-a', attribute: 'alive', value: false, storyTime: 5, valid: { from: 5, to: null } }),
    E({ id: 'e10', contentHash: 'h10', entityId: 'char-b', attribute: 'alive', value: true, storyTime: 10, valid: { from: 10, to: null } }),
  ] },
  { id: 'A-H2-4', group: 'H2', kind: 'allow', expectCodes: [], events: [
    E({ id: 'e11', contentHash: 'h11', branchId: 'branch-main', entityId: 'char-hero', attribute: 'alive', value: false, storyTime: 5, valid: { from: 5, to: null } }),
    E({ id: 'e12', contentHash: 'h12', branchId: 'branch-alt', entityId: 'char-hero', attribute: 'alive', value: true, storyTime: 10, valid: { from: 10, to: null } }),
  ] },

  // ---------- H3 ----------
  {
    id: 'C-H3-1', group: 'H3', kind: 'conflict', expectCodes: ['H3_PRECONDITION'],
    events: [
      E({ id: 'e1', contentHash: 'h1', entityId: 'char-victim', entityType: 'character', attribute: 'alive', value: false, storyTime: 10, valid: { from: 10, to: null } }),
      E({ id: 'e2', contentHash: 'h2', type: 'assert', entityId: 'char-victim', entityType: 'character', attribute: 'location', value: 'stage', storyTime: 20, valid: { from: 20, to: 30 }, requires: [{ entityId: 'char-victim', attribute: 'alive', op: 'eq', value: true }] }),
    ],
  },
  {
    id: 'C-H3-2', group: 'H3', kind: 'conflict', expectCodes: ['H3_PRECONDITION'],
    events: [
      E({ id: 'e3', contentHash: 'h3', entityId: 'key-master', entityType: 'item', attribute: 'owner', value: 'antagonist', storyTime: 0, valid: { from: 0, to: null } }),
      E({ id: 'e4', contentHash: 'h4', type: 'use', entityId: 'char-hero', entityType: 'character', attribute: 'location', value: 'vault', storyTime: 8, valid: { from: 8, to: 12 }, requires: [{ entityId: 'key-master', attribute: 'owner', op: 'eq', value: 'char-hero' }] }),
    ],
  },
  {
    id: 'C-H3-3', group: 'H3', kind: 'conflict', expectCodes: ['H3_PRECONDITION'],
    events: [
      E({ id: 'e11', contentHash: 'h11', entityId: 'char-x', attribute: 'alive', value: false, storyTime: 10, valid: { from: 10, to: null } }),
      E({ id: 'e12', contentHash: 'h12', entityId: 'char-x', attribute: 'location', value: 'stage', storyTime: 10, valid: { from: 10, to: 20 }, requires: [{ entityId: 'char-x', attribute: 'alive', op: 'eq', value: true }] }),
    ],
  },
  { id: 'A-H3-1', group: 'H3', kind: 'allow', expectCodes: [], events: [
    E({ id: 'e5', contentHash: 'h5', entityId: 'char-hero', attribute: 'alive', value: true, storyTime: 0, valid: { from: 0, to: null } }),
    E({ id: 'e6', contentHash: 'h6', entityId: 'char-hero', attribute: 'location', value: 'room-A', storyTime: 5, valid: { from: 5, to: 10 }, requires: [{ entityId: 'char-hero', attribute: 'alive', op: 'eq', value: true }] }),
  ] },
  { id: 'A-H3-2', group: 'H3', kind: 'allow', expectCodes: [], events: [
    E({ id: 'e7', contentHash: 'h7', entityId: 'item-lamp', entityType: 'item', attribute: 'owner', value: 'char-hero', storyTime: 0, valid: { from: 0, to: null } }),
    E({ id: 'e8', contentHash: 'h8', entityId: 'char-hero', attribute: 'location', value: 'room-B', storyTime: 6, valid: { from: 6, to: 9 }, requires: [{ entityId: 'item-lamp', attribute: 'owner', op: 'exists' }] }),
  ] },
  { id: 'A-H3-3', group: 'H3', kind: 'allow', expectCodes: [], events: [
    E({ id: 'e9', contentHash: 'h9', entityId: 'door-vault', entityType: 'item', attribute: 'owner', value: 'antagonist', storyTime: 0, valid: { from: 0, to: null } }),
    E({ id: 'e10', contentHash: 'h10', entityId: 'char-hero', attribute: 'location', value: 'vault', storyTime: 6, valid: { from: 6, to: 9 }, requires: [{ entityId: 'door-vault', attribute: 'owner', op: 'neq', value: 'char-hero' }] }),
  ] },
  { id: 'A-H3-4', group: 'H3', kind: 'allow', expectCodes: [], events: [
    E({ id: 'e13', contentHash: 'h13', entityId: 'char-x', attribute: 'alive', value: false, storyTime: 10, valid: { from: 10, to: null } }),
    E({ id: 'e14', contentHash: 'h14', entityId: 'char-x', attribute: 'location', value: 'stage', storyTime: 9, valid: { from: 9, to: 10 }, requires: [{ entityId: 'char-x', attribute: 'alive', op: 'eq', value: true }] }),
  ] },

  // ---------- H4 ----------
  {
    id: 'C-H4-1', group: 'H4', kind: 'conflict', expectCodes: ['H4_CAUSAL_INVERSION'],
    events: [
      E({ id: 'e1', contentHash: 'h1', entityId: 'item-key', attribute: 'owner', value: 'char-hero', storyTime: 20, valid: { from: 20, to: null } }),
      E({ id: 'e2', contentHash: 'h2', entityId: 'char-hero', attribute: 'location', value: 'vault', storyTime: 10, valid: { from: 10, to: 15 }, causeEventIds: ['e1'] }),
    ],
  },
  {
    id: 'C-H4-2', group: 'H4', kind: 'conflict', expectCodes: ['H4_CAUSAL_INVERSION'],
    events: [
      E({ id: 'e3', contentHash: 'h3', entityId: 'char-a', attribute: 'location', value: 'room-A', storyTime: 10, valid: { from: 10, to: 20 } }),
      E({ id: 'e4', contentHash: 'h4', entityId: 'char-b', attribute: 'location', value: 'room-B', storyTime: 10, valid: { from: 10, to: 20 }, causeEventIds: ['e3'] }),
    ],
  },
  { id: 'A-H4-1', group: 'H4', kind: 'allow', expectCodes: [], events: [
    E({ id: 'e5', contentHash: 'h5', entityId: 'item-key', attribute: 'owner', value: 'char-hero', storyTime: 5, valid: { from: 5, to: null } }),
    E({ id: 'e6', contentHash: 'h6', entityId: 'char-hero', attribute: 'location', value: 'vault', storyTime: 10, valid: { from: 10, to: 15 }, causeEventIds: ['e5'] }),
  ] },
  { id: 'A-H4-2', group: 'H4', kind: 'allow', expectCodes: [], events: [
    E({ id: 'e7', contentHash: 'h7', entityId: 'char-hero', attribute: 'location', value: 'room-A', storyTime: 10, valid: { from: 10, to: 20 }, causeEventIds: [] }),
  ] },
  { id: 'A-H4-3', group: 'H4', kind: 'allow', expectCodes: [], events: [
    E({ id: 'e8', contentHash: 'h8', branchId: 'branch-main', entityId: 'char-a', attribute: 'location', value: 'room-A', storyTime: 2, valid: { from: 2, to: null } }),
    E({ id: 'e9', contentHash: 'h9', branchId: 'branch-alt', entityId: 'char-b', attribute: 'location', value: 'room-B', storyTime: 10, valid: { from: 10, to: 20 }, causeEventIds: ['e8'] }),
  ] },
  { id: 'A-H4-4', group: 'H4', kind: 'allow', expectCodes: [], events: [
    E({ id: 'e10', contentHash: 'h10', entityId: 'char-a', attribute: 'location', value: 'room-A', storyTime: 3, valid: { from: 3, to: null }, recordedAt: '2026-01-05T00:00:00.000Z' }),
    E({ id: 'e11', contentHash: 'h11', entityId: 'char-b', attribute: 'location', value: 'room-B', storyTime: 8, valid: { from: 8, to: 20 }, causeEventIds: ['e10'], recordedAt: '2026-01-01T00:00:00.000Z' }),
  ] },

  // ---------- H5 ----------
  {
    id: 'C-H5-1', group: 'H5', kind: 'conflict', expectCodes: ['H5_TIME_MONOTONICITY'],
    events: [
      E({ id: 'e1', contentHash: 'h1', entityId: 'char-hero', entityType: 'character', attribute: 'age', value: 30, storyTime: 10, valid: { from: 10, to: 20 } }),
      E({ id: 'e2', contentHash: 'h2', entityId: 'char-hero', entityType: 'character', attribute: 'age', value: 25, storyTime: 20, valid: { from: 20, to: null } }),
    ],
  },
  {
    id: 'C-H5-2', group: 'H5', kind: 'conflict', expectCodes: ['H5_TIME_MONOTONICITY'],
    events: [
      E({ id: 'e3', contentHash: 'h3', type: 'birth', entityId: 'char-baby', entityType: 'character', attribute: 'alive', value: true, storyTime: 20, valid: { from: 20, to: null } }),
      E({ id: 'e4', contentHash: 'h4', type: 'assert', entityId: 'char-baby', entityType: 'character', attribute: 'location', value: 'room-A', storyTime: 10, valid: { from: 10, to: 20 } }),
    ],
  },
  { id: 'A-H5-1', group: 'H5', kind: 'allow', expectCodes: [], events: [
    E({ id: 'e5', contentHash: 'h5', entityId: 'char-hero', attribute: 'age', value: 20, storyTime: 5, valid: { from: 5, to: 10 } }),
    E({ id: 'e6', contentHash: 'h6', entityId: 'char-hero', attribute: 'age', value: 25, storyTime: 10, valid: { from: 10, to: null } }),
  ] },
  { id: 'A-H5-2', group: 'H5', kind: 'allow', expectCodes: [], events: [
    E({ id: 'e7', contentHash: 'h7', entityId: 'char-hero', attribute: 'age', value: 20, storyTime: 5, valid: { from: 5, to: 10 } }),
    E({ id: 'e8', contentHash: 'h8', entityId: 'char-hero', attribute: 'age', value: 20, storyTime: 10, valid: { from: 10, to: 20 } }),
  ] },
  { id: 'A-H5-3', group: 'H5', kind: 'allow', expectCodes: [], events: [
    E({ id: 'e9', contentHash: 'h9', type: 'birth', entityId: 'char-baby', attribute: 'alive', value: true, storyTime: 0, valid: { from: 0, to: null } }),
    E({ id: 'e10', contentHash: 'h10', entityId: 'char-baby', attribute: 'location', value: 'room-A', storyTime: 10, valid: { from: 10, to: 20 } }),
  ] },
  { id: 'A-H5-4', group: 'H5', kind: 'allow', expectCodes: [], events: [
    E({ id: 'e11', contentHash: 'h11', entityId: 'char-old', attribute: 'age', value: 60, storyTime: 5, valid: { from: 5, to: null } }),
    E({ id: 'e12', contentHash: 'h12', entityId: 'char-young', attribute: 'age', value: 10, storyTime: 10, valid: { from: 10, to: null } }),
  ] },

  // ---------- H6 ----------
  {
    id: 'C-H6-1', group: 'H6', kind: 'conflict', expectCodes: ['H6_UNIQUENESS'],
    events: [
      E({ id: 'e1', contentHash: 'h1', entityId: 'item-sword', entityType: 'item', attribute: 'owner', value: 'alice', storyTime: 10, valid: { from: 10, to: 30 } }),
      E({ id: 'e2', contentHash: 'h2', entityId: 'item-sword', entityType: 'item', attribute: 'owner', value: 'bob', storyTime: 15, valid: { from: 15, to: 25 } }),
    ],
  },
  {
    id: 'C-H6-2', group: 'H6', kind: 'conflict', expectCodes: ['H6_UNIQUENESS'],
    events: [
      E({ id: 'e3', contentHash: 'h3', entityId: 'loc-capital', entityType: 'location', attribute: 'owner', value: 'faction-A', storyTime: 5, valid: { from: 5, to: 20 } }),
      E({ id: 'e4', contentHash: 'h4', entityId: 'loc-capital', entityType: 'location', attribute: 'owner', value: 'faction-B', storyTime: 8, valid: { from: 8, to: null } }),
    ],
  },
  { id: 'A-H6-1', group: 'H6', kind: 'allow', expectCodes: [], events: [
    E({ id: 'e5', contentHash: 'h5', entityId: 'item-sword', attribute: 'owner', value: 'alice', storyTime: 10, valid: { from: 10, to: 20 } }),
    E({ id: 'e6', contentHash: 'h6', entityId: 'item-sword', attribute: 'owner', value: 'bob', storyTime: 20, valid: { from: 20, to: null } }),
  ] },
  { id: 'A-H6-2', group: 'H6', kind: 'allow', expectCodes: [], events: [
    E({ id: 'e7', contentHash: 'h7', entityId: 'item-sword', attribute: 'owner', value: 'alice', storyTime: 5, valid: { from: 5, to: 15 } }),
    E({ id: 'e8', contentHash: 'h8', entityId: 'item-sword', attribute: 'owner', value: 'alice', storyTime: 10, valid: { from: 10, to: 20 } }),
  ] },
  { id: 'A-H6-3', group: 'H6', kind: 'allow', expectCodes: [], events: [
    E({ id: 'e9', contentHash: 'h9', entityId: 'item-sword', entityType: 'item', attribute: 'owner', value: 'alice', storyTime: 5, valid: { from: 5, to: null } }),
    E({ id: 'e10', contentHash: 'h10', entityId: 'item-shield', entityType: 'item', attribute: 'owner', value: 'bob', storyTime: 5, valid: { from: 5, to: null } }),
  ] },
  { id: 'A-H6-4', group: 'H6', kind: 'allow', expectCodes: [], events: [
    E({ id: 'e11', contentHash: 'h11', branchId: 'branch-main', entityId: 'item-sword', attribute: 'owner', value: 'alice', storyTime: 5, valid: { from: 5, to: null } }),
    E({ id: 'e12', contentHash: 'h12', branchId: 'branch-alt', entityId: 'item-sword', attribute: 'owner', value: 'bob', storyTime: 5, valid: { from: 5, to: null } }),
  ] },

  // ---------- H7 ----------
  {
    id: 'C-H7-1', group: 'H7', kind: 'conflict', expectCodes: ['H7_DANGLING_REF'],
    unregisteredEntities: ['char-ghost'],
    events: [
      E({ id: 'e1', contentHash: 'h1', entityId: 'char-ghost', entityType: 'character', attribute: 'location', value: 'room-A', storyTime: 5, valid: { from: 5, to: null } }),
    ],
  },
  {
    id: 'C-H7-2', group: 'H7', kind: 'conflict', expectCodes: ['H7_DANGLING_REF'],
    unregisteredTimelines: ['tl-deleted'],
    events: [
      E({ id: 'e2', contentHash: 'h2', timelineId: 'tl-deleted', entityId: 'char-hero', attribute: 'location', value: 'room-A', storyTime: 5, valid: { from: 5, to: null } }),
    ],
  },
  { id: 'A-H7-1', group: 'H7', kind: 'allow', expectCodes: [], events: [
    E({ id: 'e3', contentHash: 'h3', entityId: 'char-hero', entityType: 'character', attribute: 'alive', value: true, storyTime: 0, valid: { from: 0, to: null } }),
    E({ id: 'e4', contentHash: 'h4', entityId: 'char-hero', attribute: 'location', value: 'room-A', storyTime: 5, valid: { from: 5, to: null } }),
  ] },
  { id: 'A-H7-2', group: 'H7', kind: 'allow', expectCodes: [], events: [
    E({ id: 'e5', contentHash: 'h5', timelineId: 'tl-main', entityId: 'char-hero', attribute: 'location', value: 'room-A', storyTime: 5, valid: { from: 5, to: null } }),
  ] },
  { id: 'A-H7-3', group: 'H7', kind: 'allow', expectCodes: [], events: [
    E({ id: 'e6', contentHash: 'h6', branchId: 'branch-main', entityId: 'char-hero', attribute: 'alive', value: true, storyTime: 0, valid: { from: 0, to: null } }),
    E({ id: 'e7', contentHash: 'h7', branchId: 'branch-alt', entityId: 'char-hero', attribute: 'alive', value: true, storyTime: 0, valid: { from: 0, to: null } }),
    E({ id: 'e8', contentHash: 'h8', branchId: 'branch-alt', entityId: 'char-hero', attribute: 'location', value: 'room-B', storyTime: 5, valid: { from: 5, to: null } }),
  ] },
  { id: 'A-H7-4', group: 'H7', kind: 'allow', expectCodes: [], events: [
    E({ id: 'e9', contentHash: 'h9', entityId: 'char-a', attribute: 'location', value: 'room-A', storyTime: 2, valid: { from: 2, to: null } }),
    E({ id: 'e10', contentHash: 'h10', entityId: 'char-b', attribute: 'location', value: 'room-B', storyTime: 8, valid: { from: 8, to: 20 }, causeEventIds: ['e9'] }),
  ] },

  // ---------- G 组 ----------
  {
    id: 'G-1', group: 'G', kind: 'conflict', expectCodes: ['H1_OVERLAP'],
    events: [
      E({ id: 'g1', contentHash: 'g1h', entityId: 'char-a', attribute: 'location', value: 'room-A', storyTime: 5, valid: { from: 5, to: null } }),
      E({ id: 'g2', contentHash: 'g2h', entityId: 'item-sword', attribute: 'location', value: 'room-B', storyTime: 5, valid: { from: 5, to: null } }),
      E({ id: 'g3', contentHash: 'g3h', entityId: 'item-sword', attribute: 'location', value: 'room-C', storyTime: 6, valid: { from: 6, to: null } }),
    ],
  },
  { id: 'G-2', group: 'G', kind: 'allow', expectCodes: [], events: [
    E({ id: 'g4', contentHash: 'SAME-HASH', entityId: 'char-a', attribute: 'location', value: 'room-A', storyTime: 5, valid: { from: 5, to: null } }),
    E({ id: 'g4', contentHash: 'SAME-HASH', entityId: 'char-a', attribute: 'location', value: 'room-A', storyTime: 5, valid: { from: 5, to: null } }),
  ] },
  {
    id: 'G-3', group: 'G', kind: 'conflict', expectCodes: ['H2_ILLEGAL_TRANSITION'],
    events: [
      E({ id: 'g5', contentHash: 'g5h', entityId: 'char-hero', attribute: 'alive', value: false, storyTime: 5, valid: { from: 5, to: 10 } }),
      E({ id: 'g6', contentHash: 'g6h', entityId: 'char-hero', attribute: 'alive', value: true, storyTime: 10, valid: { from: 10, to: null } }),
    ],
  },
  { id: 'G-4', group: 'G', kind: 'allow', expectCodes: [], events: [
    E({ id: 'g7', contentHash: 'g7h', entityId: 'char-a', attribute: 'age', value: 999, storyTime: 5, valid: { from: 5, to: null } }),
  ] },
];
