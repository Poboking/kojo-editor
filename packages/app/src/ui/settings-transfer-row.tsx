/**
 * 设置导入导出的那一行（EDW-POLISH 2026-12-01）。
 *
 * 单独成文件、且由设置页 `lazy()` 装载：判据模块 `settings-transfer.ts` 已按需装载，
 * 行本身也只在作者真打开设置页时才有用——不拿它的字节去挤开机图预算（PS-10）。
 * 导出走 `export_file`（对话框即授权，铁律 6）；导入只写本机 localStorage 的 `kojo.` 偏好键。
 */

import { useState, type ReactElement } from 'react';
import { errorText } from '@kojo/plugin-api';
import { base64ToBytes, bytesToBase64, invoke } from '../bridge/invoke';
import { KitField } from '../ui-kit/kit-field';

export function SettingsTransferRow(): ReactElement {
  const [busy, setBusy] = useState<null | 'export' | 'import'>(null);
  const [hint, setHint] = useState<string | null>(null);

  const doExport = async (): Promise<void> => {
    setBusy('export');
    setHint(null);
    try {
      const mod = await import('./settings-transfer');
      const pairs: Array<readonly [string, string]> = [];
      for (let i = 0; i < window.localStorage.length; i++) {
        const key = window.localStorage.key(i);
        const value = key === null ? null : window.localStorage.getItem(key);
        if (key !== null && value !== null) pairs.push([key, value]);
      }
      const text = mod.serializeSettings(mod.collectSettings(pairs));
      const saved = await invoke<string | null>('export_file', {
        fileName: 'kojo-settings.json',
        data: bytesToBase64(new TextEncoder().encode(text)),
        title: '导出设置',
      });
      setHint(saved === null ? '已取消导出。' : `已导出到 ${saved}`);
    } catch (e: unknown) {
      setHint(`导出失败：${errorText(e)}`);
    } finally {
      setBusy(null);
    }
  };

  const doImport = async (): Promise<void> => {
    setBusy('import');
    setHint(null);
    try {
      const mod = await import('./settings-transfer');
      const path = await invoke<string | null>('choose_file', { title: '选择设置文件' });
      if (path === null) {
        setHint('已取消导入。');
        return;
      }
      const b64 = await invoke<string>('read_file_bytes', { path });
      const text = new TextDecoder().decode(base64ToBytes(b64));
      const plan = mod.planSettingsImport(JSON.parse(text) as unknown);
      if (!plan.ok) {
        setHint(plan.error);
        return;
      }
      const result = mod.applySettingsImport(plan, window.localStorage);
      setHint(mod.importReceipt(result.written, plan.skipped.length, result.failed.length));
    } catch (e: unknown) {
      setHint(`导入失败：${errorText(e)}`);
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="settings-kit-row" data-settings-key="general.settingsTransfer">
      <KitField
        as="label"
        title="设置导入导出"
        description="把本机的编辑器偏好打包成一份 JSON，或从另一台机器导回来（只含 kojo. 前缀的偏好键，不碰项目与写权限）。"
        control={
          <span className="settings-ws-ops">
            <button type="button" className="ghost small" disabled={busy !== null} onClick={() => void doExport()}>
              导出设置…
            </button>
            <button type="button" className="ghost small" disabled={busy !== null} onClick={() => void doImport()}>
              导入设置…
            </button>
          </span>
        }
      />
      {hint === null ? null : <span className="settings-hint">{hint}</span>}
    </div>
  );
}
