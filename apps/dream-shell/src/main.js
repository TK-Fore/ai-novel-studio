import './shell/shell.css';

/**
 * 入口编排：
 * - 桌面（Tauri）下：先 await 取回 SQLite 工作区快照（空库且 localStorage 有旧数据时做一次性
 *   legacy 迁移），把结果挂到 window 后再启动 app.js —— app.js 启动区会优先使用它。
 * - 浏览器下：直接启动 app.js，行为与之前完全一致。
 * 引导失败也不白屏：记录错误后照常启动，app.js 回退 localStorage / 默认文档。
 */
async function boot() {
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
      window.__WORKSPACE_BOOTSTRAP__ = null;
    }
    window.__WORKSPACE_BOOTSTRAP_READY__ = true;
  }

  await import('./shell/app.js');
}

void boot();
