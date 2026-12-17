/**
 * 文档 / 段落的 id 序号分配器。
 *
 * 背景：id 形如 `d1`、`p2`，序号由内存计数器累加。重启后计数器从 0 开始，
 * 而工作区里已经存在 `d1`、`p1`… 的 id —— 不先把已有序号「吸收」进来，
 * 新建章节拿到的 `d1` 就会和第一章撞 id（两章同时选中、编辑器改错章）。
 *
 * - createIdSeq()：全局序号，absorb() 只升不降；next() 先自增再拼前缀。
 * - healDocumentIds()：加载存档时先吸收全部 id、再把空/重复 id 重新分配（原地修改）。
 */

export interface IdSeq {
  /** 自增序号并返回 `prefix + n`（prefix 缺省为 'id'）。 */
  next(prefix?: string): string;
  /** 把已有 id 的尾部数字吸收进序号（只升不降）；非字符串 / 无数字后缀一律忽略。 */
  absorb(id: unknown): void;
  /** 批量 absorb。 */
  absorbAll(ids: Iterable<unknown>): void;
}

const TRAILING_DIGITS = /(\d+)$/;

export function createIdSeq(): IdSeq {
  let n = 0;

  const seq: IdSeq = {
    next(prefix = 'id'): string {
      n += 1;
      return prefix + n;
    },
    absorb(id: unknown): void {
      if (typeof id !== 'string') return;
      const m = TRAILING_DIGITS.exec(id);
      if (!m) return;
      const num = Number.parseInt(m[1] as string, 10);
      if (Number.isFinite(num) && num > n) n = num;
    },
    absorbAll(ids: Iterable<unknown>): void {
      for (const id of ids) seq.absorb(id);
    },
  };

  return seq;
}

/**
 * 修复加载出来的文档树里的 id（原地修改），返回被重新分配的 id 总数：
 * - 第一遍：把所有 doc.id 与 para.id 吸收进 seq —— 必须先全部吸收再生成，
 *   否则新生成的 id 仍可能撞上后面才出现的既有编号；
 * - 第二遍：doc.id 为空或重复 → seq.next('d')；para.id 为空或重复（全局 seen）→ seq.next('p')。
 * docs / paras 的相对顺序保持不变。
 */
export function healDocumentIds(
  docs: Array<{ id: string; paras: Array<{ id: string }> }>,
  seq: IdSeq,
): number {
  for (const doc of docs) {
    seq.absorb(doc.id);
    for (const para of doc.paras) seq.absorb(para.id);
  }

  let healed = 0;
  const seen = new Set<string>();

  for (const doc of docs) {
    if (!doc.id || seen.has(doc.id)) {
      doc.id = seq.next('d');
      healed += 1;
    }
    seen.add(doc.id);
  }

  for (const doc of docs) {
    for (const para of doc.paras) {
      if (!para.id || seen.has(para.id)) {
        para.id = seq.next('p');
        healed += 1;
      }
      seen.add(para.id);
    }
  }

  return healed;
}
