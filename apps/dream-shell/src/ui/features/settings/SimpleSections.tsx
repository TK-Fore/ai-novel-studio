/** 设置弹窗的四个小段：主题 / 导出排版 / 错误日志 / 关于（都很短，放一个文件）。 */
import { useSyncExternalStore } from 'react';
import { getLog, logCountText, subscribeLog } from '../log/log-store';
import { SettingsOptsInline, ThemeGridInline } from './SettingsIsland';
import type { SettingsActions } from './types';

export function ThemeSection() {
  return (
    <section className="set-section">
      <h3>主题</h3>
      <ThemeGridInline />
    </section>
  );
}

export function ExportSection() {
  return (
    <section className="set-section">
      <h3>导出排版</h3>
      <div className="opts">
        <SettingsOptsInline />
      </div>
    </section>
  );
}

export function LogSection({ actions }: { actions: SettingsActions }) {
  const logList = useSyncExternalStore(subscribeLog, getLog);
  return (
    <section className="set-section">
      <div className="ms-sec-head">
        <h3>错误日志</h3>
        <span className="ms-count" id="logCount">
          {logCountText(logList.length)}
        </span>
      </div>
      <p className="ms-hint">
        请求模型、保存稿件等出错时会自动记录（对已知密钥形态自动脱敏，非穷举；可能含请求地址与堆栈）；仅存本机、保留最近 100 条 / 7 天，可随时清空。
      </p>
      <button type="button" className="ms-add" id="btnOpenLog" onClick={() => actions.openLog()}>
        查看日志
      </button>
    </section>
  );
}

export function AboutSection() {
  return (
    <section className="set-section">
      <h3>关于</h3>
      <p className="set-about">
        写稿时一段一行：行尾折行只是软折行，仍属同一段；只有 <kbd>Enter</kbd> 才开新段。
        <br />
        梦境（= 抉择模式）里的选项只写进暂存稿，点「确定合并」才会动中栏正文。
      </p>
    </section>
  );
}
