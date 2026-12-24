/**
 * 书封配色（从 app.js 搬出的纯逻辑，F5 起是唯一一份）。
 *
 * app.js 的书架卡片（`.book` / `.list-row`，F9 才迁）与 alerts 岛的书架回收站色条共用：
 *  - coverStyle(seed) 返回 CSS 声明串（旧 app.js 的 style.cssText 写法）；
 *  - coverVars(seed) 返回 React style 对象（--cv-*-l 明色 / --cv-*-d 暗色两组原值；
 *    实际用的 --cv-spine 由 CSS 按主题映射，见 shell.css 的 .shelf-trash-swatch）。
 */

export interface CoverPalette {
  l: readonly [string, string, string];
  d: readonly [string, string, string];
}

export const COVERS: readonly CoverPalette[] = [
  { l: ['#e7dfcf', '#8a8171', '#5f5849'], d: ['#2a3038', '#3f4854', '#c9d1d9'] },
  { l: ['#dce7e2', '#547268', '#42615a'], d: ['#22302e', '#39514b', '#bfd6d0'] },
  { l: ['#eae0dc', '#9c7b73', '#6f564f'], d: ['#2f2725', '#4e3f3b', '#d6c3bd'] },
  { l: ['#e4e2e9', '#767389', '#575470'], d: ['#2a2833', '#45425a', '#cdc9dd'] },
  { l: ['#e3e6dd', '#7e8a6c', '#5d6a4c'], d: ['#272e24', '#3f4b38', '#c5d2b6'] },
  { l: ['#ece7d9', '#8d8663', '#66603f'], d: ['#2e2b22', '#4a4636', '#d3cdb4'] },
];

export function hashStr(s: string): number {
  let h = 0;
  const str = String(s);
  for (let i = 0; i < str.length; i++) h = (h * 31 + str.charCodeAt(i)) >>> 0;
  return h;
}

function paletteOf(seed: string): CoverPalette {
  return COVERS[hashStr(seed) % COVERS.length]!;
}

/** 旧 app.js coverStyle：CSS 声明串（给 style.cssText 用）。 */
export function coverStyle(seed: string): string {
  const p = paletteOf(seed);
  return (
    '--cv-bg-l:' + p.l[0] + ';--cv-spine-l:' + p.l[1] + ';--cv-ink-l:' + p.l[2] +
    ';--cv-bg-d:' + p.d[0] + ';--cv-spine-d:' + p.d[1] + ';--cv-ink-d:' + p.d[2]
  );
}

/** React style 对象形态（自定义属性名不是 CSSProperties 的已知键，调用方断言成 CSSProperties 用）。 */
export function coverVars(seed: string): Record<string, string> {
  const p = paletteOf(seed);
  return {
    '--cv-bg-l': p.l[0],
    '--cv-spine-l': p.l[1],
    '--cv-ink-l': p.l[2],
    '--cv-bg-d': p.d[0],
    '--cv-spine-d': p.d[1],
    '--cv-ink-d': p.d[2],
  };
}