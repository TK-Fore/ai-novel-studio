/**
 * 梦境步骤纯逻辑（阶段 3 从 app.js 抽出）：离线模板取步、模型请求体、流式预览、
 * effects 收敛与步骤解析。零 DOM 依赖、不碰 app.js 闭包状态；调用方把 docId / 数据传进来。
 */

import { DREAM_STEPS_D1, genericSteps, type SeedStep } from './seed-data.js';

/** 梦境步骤（脚本或模型产出）：叙述 + 2~3 个选项；src 标注来源 script / ai。 */
export interface DreamStepLike {
  narration: string;
  options: DreamOptionLike[];
  src?: string;
}
export interface DreamOptionLike {
  title: string;
  desc: string;
  effects: AnyEffect[];
}
/** 原始/脚本层可能出现的 effect（模型输出被 dreamEffects 收敛前）。 */
export interface AnyEffect {
  type: string;
  texts?: string[];
  text?: string;
  srcId?: string;
}
/** dreamEffects 收敛后的 effect：只保留 applyEffects 真正支持的 add / replaceLast。 */
export type OutputEffect =
  | { type: 'add'; texts: string[] }
  | { type: 'replaceLast'; text: string };

export function cleanDreamText(s: unknown, max: number): string {
  return String(s || '').replace(/\s*\n+\s*/g, ' ').trim().slice(0, max);
}
export function fallbackDreamStep(): DreamStepLike {
  return {
    narration: '线索已经摊开，下一步由你定方向。',
    options: [
      { title: '顺着刚才往下写', desc: '让情节再进一层', effects: [{ type: 'add', texts: ['他把刚才的念头按了下去，转而看向还亮着的那盏灯。'] }] },
      { title: '添一点意外', desc: '让事情不那么顺', effects: [{ type: 'add', texts: ['就在这时，背后传来一声很轻的响动。'] }] },
      { title: '改写末段收一下', desc: '换个落点', effects: [{ type: 'replaceLast', text: '他停在门口，最终还是没有回头。' }] }
    ]
  };
}
/** 脚本模式的步骤表：d1 用专属步骤，其余文档给通用步骤（调用方按需 Object.assign 标 src）。 */
export function scriptStepsFor(docId: string): SeedStep[] {
  return docId === 'd1' ? DREAM_STEPS_D1 : genericSteps();
}
/** 脚本模式（或模型失败回退）按 stepIdx 取步骤；越界给一句通用步骤。 */
export function scriptStepAt(docId: string, idx: number): DreamStepLike {
  const list = scriptStepsFor(docId);
  const s = idx < list.length ? list[idx]! : fallbackDreamStep();
  return Object.assign({}, s, { src: 'script' });
}

export function dreamRequest(seedTexts: string[], idea: string, history: Array<{ title: string }>) {
  const sys = '你是中文小说的 DM（主持人）。根据用户给出的正文全文与已选历史，给出下一步的三种不同走向。' +
    '只输出严格 JSON，不要解释、不要 Markdown 代码块。格式：' +
    '{"narration":"甄别式一句，点出当前处境并抛出下一步问题","options":[{"title":"≤14字标题","desc":"≤24字场景","effects":[{"type":"add","texts":["20到60字中文短段"]}]}]}。' +
    'options 必须 3 个且走向互不相同；effects 只能是 add（1到2段，每段20到60字中文）或 replaceLast（把末段改写为不超过60字），禁止 replace/remove 与其他字段。';
  const recent = (history || []).slice(-5).map(function (h, i) { return '第 ' + (i + 1) + ' 步：' + h.title; }).join('\n') || '（尚未选择）';
  const body = '【正文全文】\n' + (seedTexts || []).join('\n') +
    '\n\n【最近已选】\n' + recent +
    '\n\n【本次自由输入】\n' + (idea || '（无）') +
    '\n\n请只输出上述 JSON。';
  return {
    messages: [{ role: 'system', content: sys }, { role: 'user', content: body }],
    temperature: 0.9,
    maxTokens: 700,
    // 本机 Ollama 会映射为 format:'json'；其余 BYOK 协议忽略此字段，保持既有行为。
    jsonMode: true
  };
}

/** onToken 打字机：优先显示已经流到的 narration，否则显示原文前缀（都被截断）。 */
export function dreamStreamPreview(raw: unknown): string {
  const s = String(raw || '');
  const m = s.match(/"narration"\s*:\s*"((?:\\.|[^"\\])*)/);
  let v = m ? m[1]! : s;
  if (m) { try { v = JSON.parse('"' + v + '"'); } catch (e) { /* 半截转义序列：保持原文前缀 */ } }
  return String(v).replace(/\s*\n+\s*/g, ' ').slice(0, 140);
}

/** 把模型给的 effects 收敛到 applyEffects 真正支持的 add / replaceLast；replace/remove 一律降级为 add。 */
export function dreamEffects(raw: unknown, opt?: { desc?: string; title?: string }): OutputEffect[] {
  if (!Array.isArray(raw)) return [];
  const adds: string[] = [];
  let last: string | null = null;
  raw.forEach(function (e: any) {
    if (!e || typeof e !== 'object') return;
    if (e.type === 'add' && Array.isArray(e.texts)) {
      e.texts.forEach(function (t: unknown) {
        const v = cleanDreamText(t, 80);
        if (v && adds.length < 2 && adds.indexOf(v) < 0) adds.push(v);
      });
    } else if (e.type === 'replaceLast') {
      const v = cleanDreamText(e.text, 80);
      if (v && !last) last = v;
    } else if (e.type === 'replace' || e.type === 'remove') {
      // 模型越权给 replace/remove：绝不引用可能不存在的 srcId，改写为新增短段
      const v2 = cleanDreamText(e.text || (opt && opt.desc) || (opt && opt.title), 80);
      if (v2 && adds.length < 2 && adds.indexOf(v2) < 0) adds.push(v2);
    }
  });
  const out: OutputEffect[] = [];
  if (adds.length) out.push({ type: 'add', texts: adds });
  if (last) out.push({ type: 'replaceLast', text: last });
  return out;
}

/** 严格 JSON 优先；容忍 ```json 代码块与前后解释文字（截首 { 到末 }）。解析失败返回 null。 */
export function parseDreamStep(raw: unknown): (DreamStepLike & { src: 'ai' }) | null {
  const s = String(raw || '');
  const a = s.indexOf('{');
  const b = s.lastIndexOf('}');
  if (a < 0 || b <= a) return null;
  let obj: any;
  try { obj = JSON.parse(s.slice(a, b + 1)); } catch (e) { return null; }
  if (!obj || typeof obj.narration !== 'string' || !obj.narration.trim()) return null;
  if (!Array.isArray(obj.options)) return null;
  const opts: DreamOptionLike[] = [];
  obj.options.forEach(function (o: any) {
    if (opts.length >= 3 || !o || typeof o.title !== 'string' || !o.title.trim()) return;
    const effects = dreamEffects(o.effects, o);
    if (!effects.length) return;
    opts.push({
      title: o.title.trim().slice(0, 14),
      desc: typeof o.desc === 'string' ? o.desc.trim().slice(0, 24) : '',
      effects: effects
    });
  });
  if (opts.length < 2) return null;
  return { narration: obj.narration.trim().slice(0, 200), options: opts, src: 'ai' };
}
