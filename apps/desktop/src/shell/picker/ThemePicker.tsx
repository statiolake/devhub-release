/**
 * Theme: Preview… — every colour theme DevHub can wear, worn while the
 * cursor is on it.
 *
 * The rows arrive from main (`WindowLook.themePreview`), the theme
 * worn now first, so the sheet opens on what is already on screen. Moving
 * through the list tells main which row is under the cursor and main wears
 * that theme at once — the window, the Editor and the terminals — for the
 * moment only. Return keeps it for the session
 * (never written to `settings.toml`); Escape puts back what was worn before.
 */

import type { ModalShows } from "../../ipc/modals";
import { useCallback, useMemo } from "react";
import { Picker, type PickerItem } from "../components/shell/Picker";
import { shellBridge } from "../window/bridge";

interface ThemeRow extends PickerItem {
  readonly index: number;
}

export interface ThemePickerProps extends ModalShows<"theme-preview"> {
  /** The index of the row chosen, or nothing when the sheet was cancelled. */
  readonly onDismiss: (chosen?: number) => void;
}

export function ThemePicker({ rows, current, onDismiss }: ThemePickerProps) {
  const items = useMemo((): readonly ThemeRow[] => {
    const all = rows.map((row, index) => ({
      id: String(index),
      index,
      ...row,
    }));
    const first = all[current];
    return first ? [first, ...all.filter((item) => item !== first)] : all;
  }, [rows, current]);

  const onActiveChange = useCallback((row: ThemeRow | undefined) => {
    if (row) void shellBridge().previewColorTheme(row.label);
  }, []);

  return (
    <Picker
      preview="none"
      title="テーマのプレビュー"
      question="設定は変えず、このセッションだけに適用します。"
      items={items}
      emptyNoMatch="一致するテーマはありません。"
      emptyNoItems="カラーテーマがインストールされていません。"
      note="Return で DevHub の再起動か設定の適用まで維持し、Escape で元に戻します。設定は変更しません。"
      onActiveChange={onActiveChange}
      onChoose={({ row }) => {
        onDismiss(row.index);
      }}
      onCancel={() => {
        onDismiss();
      }}
    />
  );
}
