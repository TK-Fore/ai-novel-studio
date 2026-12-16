/**
 * Wave 0 · P0 止血回归测试。
 * 覆盖：来源诚实（绝不采信模型自报 origin）、JSON 宽松兜底、baseUrl 凭据拦截、
 * proposedBy + 真实时间戳、contentHash 幂等不被时间戳破坏。
 */
import { describe, it, expect } from 'vitest';
import {
  parseProposal,
  parseProposalLoose,
  seedToEvents,
  baseUrlCredentialHint,
  validateProvider,
  normalizeProviderBaseUrl,
} from '../index.js';
import type { DreamScope } from '../index.js';

const scope: DreamScope = { projectId: 'p', branchId: 'main', timelineId: 'T1' };

function cardRaw(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    narration: '灯亮了。',
    choices: [{
      id: 'c1', title: '取钥匙', narration: '林澈取下钥匙。',
      consequences: ['钥匙归林澈'], origin: 'template', // 模型自报 template —— 必须被忽略
      events: [{ id: 'e1', entityId: 'key', entityType: 'item', attribute: 'owner', value: 'linche', storyTime: 5 }],
      ...overrides,
    }],
    followUp: '然后呢？',
    origin: 'template', // 顶层也自报 template
  });
}

describe('P0-1 来源诚实：不采信模型自报 origin', () => {
  it('parseProposal 默认 origin=ai，忽略 JSON 内自报的 template', () => {
    const p = parseProposal(cardRaw());
    expect(p.origin).toBe('ai');
    expect(p.choices[0]!.origin).toBe('ai');
  });

  it('parseProposal 注入 origin=template 时，即使模型自报 ai 也强制为 template', () => {
    const raw = cardRaw().replace(/"origin":"template"/g, '"origin":"ai"');
    const p = parseProposal(raw, 'template');
    expect(p.origin).toBe('template');
    expect(p.choices[0]!.origin).toBe('template');
  });
});

describe('P0-2 JSON 宽松兜底 parseProposalLoose', () => {
  it('合法 JSON：repaired=false', () => {
    const out = parseProposalLoose(cardRaw(), 'ai');
    expect(out.ok).toBe(true);
    if (out.ok) expect(out.repaired).toBe(false);
  });

  it('尾逗号可修复，repaired=true', () => {
    const raw = '{"narration":"灯亮了。","choices":[],}';
    const out = parseProposalLoose(raw, 'template');
    expect(out.ok).toBe(true);
    if (out.ok) { expect(out.repaired).toBe(true); expect(out.proposal.origin).toBe('template'); }
  });

  it('截断 JSON 补全括号可修复', () => {
    const raw = '{"narration":"灯亮了。","choices":[]';
    const out = parseProposalLoose(raw, 'ai');
    expect(out.ok).toBe(true);
    if (out.ok) expect(out.proposal.narration).toBe('灯亮了。');
  });

  it('字符串内裸换行转义后可解析', () => {
    const raw = '{"narration":"第一行\n第二行","choices":[]}';
    const out = parseProposalLoose(raw, 'ai');
    expect(out.ok).toBe(true);
    if (out.ok) expect(out.proposal.narration).toContain('第二行');
  });

  it('不可修复时返回失败原因，且不含原文/密钥', () => {
    const out = parseProposalLoose('sk-secret-abc 不是 JSON', 'ai');
    expect(out.ok).toBe(false);
    if (!out.ok) expect(out.error).not.toContain('sk-secret-abc');
  });
});

describe('P0-3 baseUrl 凭据拦截', () => {
  it('命中常见凭据参数名', () => {
    expect(baseUrlCredentialHint('https://api.x.com/v1?api_key=sk-123')).toBe('api_key');
    expect(baseUrlCredentialHint('https://api.x.com/v1?key=abc')).toBe('key');
    expect(baseUrlCredentialHint('https://api.x.com/v1?token=abc')).toBe('token');
    expect(baseUrlCredentialHint('https://api.x.com/v1?access_token=abc')).not.toBeNull();
  });

  it('命中 userinfo（URL 内嵌账号密码）', () => {
    expect(baseUrlCredentialHint('https://user:pass@api.x.com/v1')).toBe('userinfo');
  });

  it('普通地址不误报', () => {
    expect(baseUrlCredentialHint('https://api.x.com/v1')).toBeNull();
    expect(baseUrlCredentialHint('https://api.x.com/v1?model=gpt-4')).toBeNull();
  });

  it('validateProvider 拒绝带凭据的地址（领域层硬拦截）', () => {
    const draft = { id: 'x', name: 'X', baseUrl: 'https://api.x.com/v1?key=sk-123', protocol: 'openai-chat', models: [] };
    const r = validateProvider(draft);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors.baseUrl).toContain('密钥');
  });

  it('normalize 后仍保留路径，但校验层已拦截', () => {
    expect(normalizeProviderBaseUrl('https://api.x.com/v1/')).toBe('https://api.x.com/v1');
  });
});

describe('P0-4 proposedBy + 真实时间戳', () => {
  it('seedToEvents 写入 proposedBy，recordedAt 非 epoch', () => {
    const fixed = '2026-06-01T12:00:00.000Z';
    const events = seedToEvents(
      [{ id: 'e1', entityId: 'key', entityType: 'item', attribute: 'owner', value: 'linche', storyTime: 5 }],
      scope,
      { proposedBy: 'ai', now: () => fixed },
    );
    expect(events[0]!.source).toBe('user');
    expect(events[0]!.proposedBy).toBe('ai');
    expect(events[0]!.recordedAt).toBe(fixed);
    expect(events[0]!.recordedAt).not.toBe(new Date(0).toISOString());
  });

  it('默认 proposedBy=user，recordedAt 是真实时间（非 epoch）', () => {
    const events = seedToEvents(
      [{ id: 'e1', entityId: 'key', entityType: 'item', attribute: 'owner', value: 'linche', storyTime: 5 }],
      scope,
    );
    expect(events[0]!.proposedBy).toBe('user');
    expect(events[0]!.recordedAt).not.toBe(new Date(0).toISOString());
  });

  it('proposedBy/时间戳变化不破坏 contentHash 幂等', () => {
    const seed = { id: 'e1', entityId: 'key', entityType: 'item' as const, attribute: 'owner', value: 'linche', storyTime: 5 };
    const a = seedToEvents([seed], scope, { proposedBy: 'ai', now: () => '2026-01-01T00:00:00.000Z' });
    const b = seedToEvents([seed], scope, { proposedBy: 'template', now: () => '2026-12-31T00:00:00.000Z' });
    expect(a[0]!.contentHash).toBe(b[0]!.contentHash);
  });
});
