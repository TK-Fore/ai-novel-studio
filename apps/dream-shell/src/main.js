import './shell/shell.css';
import { initErrorLog, recordError } from './shell/error-log.ts';

/**
 * 入口编排：
 * - 桌面（Tauri）下：先 await 取回 SQLite 工作区快照（空库且 localStorage 有旧数据时做一次性
 *   legacy 迁移），把结果挂到 window 后再启动 app.js —— app.js 启动区会优先使用它。
 * - 浏览器下：直接启动 app.js，行为与之前完全一致。
 * 引导失败也不白屏：记录错误后照常启动，app.js 回退 localStorage / 默认文档。
 *
 * 错误日志：这里先把日志读出来（并裁剪），再挂全局兜底监听，最后才启动 app.js，
 * 这样 boot 期间与之后任何未捕获错误都有记录可查（设置 → 错误日志）。
 */

initErrorLog();

if (typeof window !== 'undefined') {
  // 同步 / 异步未捕获错误：写入错误日志（scope=window），不影响原有控制台报错
  window.addEventListener('error', (event) => {
    // 取 event.error（出错对象）优先，退回 event.message（如脚本加载失败的纯文案）
    recordError('window', event && (event.error || event.message));
  });
  window.addEventListener('unhandledrejection', (event) => {
    recordError('window', event ? event.reason : undefined, 'unhandledrejection');
  });
}

async function boot() {
  // 开发模式设备预览（PC / 手机 / 平板）：仅 import.meta.env.DEV 时存在，生产构建整块被摇掉。
  // 返回 'host' 表示当前是「设备外框」页：应用本体只在框内 iframe 里启动，这里直接 return。
  if (import.meta.env.DEV) {
    const { initDevPreview } = await import('./shell/dev-preview.ts');
    if (initDevPreview() === 'host') return;
  }

  const tauri =
    typeof window !== 'undefined' &&
    typeof window.__TAURI_INTERNALS__ !== 'undefined';

  if (tauri) {
    try {
      const { bootstrapDesktopWorkspace } = await import('./data/desktop-bootstrap.ts');
      const result = await bootstrapDesktopWorkspace();
      window.__WORKSPACE_BOOTSTRAP__ = result ? result.snapshot : null;
    } catch (err) {
      console.error('[desktop] 启动引导失败，回退本地存储：', err);
      recordError('desktop.bootstrap', err);
      window.__WORKSPACE_BOOTSTRAP__ = null;
    }
    window.__WORKSPACE_BOOTSTRAP_READY__ = true;
  }

  await import('./shell/app.js');
}

void boot();
