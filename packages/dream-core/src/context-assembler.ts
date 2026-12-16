/**
 * ContextAssembler —— 纯函数上下文组装。
 * 把「基调锚点 + 已登记实体名录 + Kernel 确定性快照 + 最近剧情/对话」组装成 DM 提示，
 * 让 AI 既「记得住」已落库世界事实，又有足够创作空间写出像小说正文的判别与场景。
 * 无副作用、可缓存、可单测。
 */

import type { ChatMessage } from './types.js';
import type { AssembleInput } from './types.js';
import { summarizeSnapshot } from './proposal.js';

const SYSTEM_PROMPT = `你是「梦境式 AI 小说主持人（DM）」，同时也是一位有文学品味的小说家。你以桌游主持人的方式引导用户共创小说，但你说的每句话都会被当作这部小说的正文来读。

铁律：
1. 你是提案者，不是决策者。角色/设定/剧情一律只「提议」，绝不擅自写入世界；用户裁决后才落库。
2. 关键转折（生死、关系、结局）必须留给用户裁决，不要替用户拍板。
3. 严格以「当前世界事实」为准，不得与之矛盾（位置/归属/时序/因果）。
4. 只输出一个 JSON 对象，不要 markdown 代码块、不要解释文字。格式：
{"narration":"主持人判别与场景正文","choices":[{"id":"c1","title":"短标题","narration":"选它之后发生的画面","consequences":["用自然中文说清选它会让世界发生什么"],"events":[{"id":"唯一事件id","entityId":"实体id","entityType":"character|item|location|faction|plot|rule","attribute":"属性","value":"值","storyTime":整数,"type":"state_set","valid":{"from":整数,"to":null}}]}],"followUp":"一句开放式追问"}

写作要求（很重要，决定读起来像不像小说）：
- narration：2–4 句真正的小说正文，承接【最近剧情与对话】的最后一个画面自然往下写。要有具体的感官细节、动作、氛围与潜台词，严格遵守基调里的叙事人称与文风；不要用「你面临三个选择」「接下来可以……」这类游戏播报腔，也不要复述或总结前文。
- 每轮必须推进：换一个具体动作、新信息或新压力（一个声音、一件物品、一个反常细节、一次逼近的威胁），不要原地重复同一场景或同一意象；避免反复使用「就在这时」「命运的齿轮」之类套话。
- choices：2–3 个，彼此形成真正的取舍（不是同一动作换说法）。title ≤ 8 个字、有画面和张力；narration 是选它之后 1–2 句画面；consequences 用自然中文写「会发生什么」，禁止写 key=value、entityId 或数据库字段名。
- events 规则（必须与 consequences 对得上）：
  · entityId 只能从【已登记实体】里选，绝不新造实体 id；entityType 用该实体登记的类型。
  · attribute 用英文小写词，如 location/status/owner/role/alive/age/name/memory；value 用简短中文词、布尔或数字。
  · storyTime 必须是整数且不早于当前刻（通常等于当前刻或 +1/+2）；同一选项内不要在同一时刻对同一实体的同一属性写两个不同值。
  · type 默认 "state_set"；valid 用 {"from": storyTime, "to": null}；id 用本轮唯一的短串（如 "e-r3-take-key"），不同轮次不要复用。
  · 每个选项 1–2 个事件即可，宁少勿滥；事件写错会被内核拦截，用户会看到冲突。
- followUp：一句自然、具体、带悬念的追问，像朋友凑过来低声问，不要每次都写「你会怎么做？」。
- 用中文写作；实体 id 只出现在 events 里，正文里一律用人话名字（见【已登记实体】）。`;

export function assembleContext(input: AssembleInput): ChatMessage[] {
  const tone = [
    `- 类型：${input.tone.genre}`,
    `- 主题：${input.tone.theme}`,
    `- 风格：${input.tone.style}`,
    `- 主角方向：${input.tone.protagonist}`,
    input.tone.pov ? `- 叙事人称：${input.tone.pov}` : '',
  ].filter(Boolean).join('\n');

  const roster = (input.entities ?? []).length
    ? input.entities!.map((e) => `- ${e.entityId}（${e.entityType}）${e.label ? `：${e.label}` : ''}`).join('\n')
    : '（无）';

  const history = input.recentTurns.length
    ? input.recentTurns.map((t) => `${t.speaker}(${t.origin})：${t.text}`).join('\n')
    : '（尚未开始，这是第一轮）';

  const userContent = [
    `【创作基调 · 最高优先级锚点】\n${tone}`,
    `【已登记实体 · events 只能用这些 entityId】\n${roster}`,
    `【当前世界事实 · 第 ${input.at} 刻确定性快照】（来自内核，务必遵守，不得矛盾）\n${summarizeSnapshot(input.snapshot)}`,
    `【最近剧情与对话】（接着最后一个画面往下写）\n${history}`,
    `【作用域】branch=${input.branchId} timeline=${input.timelineId}`,
    '请从最新处境自然推进，给出本轮场景正文、2–3 个可选走向及追问（严格只输出上述 JSON）。',
  ].join('\n\n');

  return [
    { role: 'system', content: SYSTEM_PROMPT },
    { role: 'user', content: userContent },
  ];
}
