/**
 * electron-builder 配置（替代旧 Tauri bundle 配置）。
 *
 * 约定：
 * - 产物输出到 `dist-electron/`（已 .gitignore）；buildResources 指 `electron/assets`（图标）；
 * - `files` 只收三样：渲染层构建产物（`apps/dream-shell/dist/**`）、主进程产物（`electron/dist/**`）、
 *   图标资源（`electron/assets/**`），外加 package.json；node_modules 由 electron-builder 依
 *   dependencies 自动裁剪（better-sqlite3 是 dependencies，会被打进去）；
 * - `asarUnpack: ['**\/*.node']`：原生模块必须解包到 asar 外才能加载；
 * - `extraMetadata.main` 指向 `electron/dist/main.cjs`（根 package.json 的 type 是 module）。
 */

module.exports = {
  appId: 'com.ainovelstudio.desktop',
  productName: 'AI 小说工坊',
  directories: {
    output: 'dist-electron',
    buildResources: 'electron/assets',
  },
  files: [
    'apps/dream-shell/dist/**',
    'electron/dist/**',
    'electron/assets/**',
    'package.json',
  ],
  extraMetadata: {
    main: 'electron/dist/main.cjs',
  },
  asarUnpack: ['**/*.node'],
  mac: {
    target: ['dmg', 'zip'],
    icon: 'electron/assets/icons/icon.icns',
    category: 'public.app-category.productivity',
    artifactName: 'ai-novel-studio_${version}_${arch}.${ext}',
  },
  win: {
    target: ['nsis'],
    icon: 'electron/assets/icons/icon.ico',
    artifactName: 'ai-novel-studio_${version}_${arch}.${ext}',
  },
  nsis: {
    oneClick: false,
    allowToChangeInstallationDirectory: true,
  },
  linux: {
    target: ['AppImage'],
    icon: 'electron/assets/icons/128x128.png',
    category: 'Office',
    artifactName: 'ai-novel-studio_${version}_${arch}.${ext}',
  },
};