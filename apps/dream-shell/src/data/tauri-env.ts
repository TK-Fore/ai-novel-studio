/**
 * Tauri 运行时探测（零依赖，可在 node/vitest 下安全求值）。
 * Tauri 2 在 webview 注入 window.__TAURI_INTERNALS__；浏览器里不存在。
 */
export function isTauriRuntime(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof (window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__ !== 'undefined'
  );
}
