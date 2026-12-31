/** Theme: Preview… (`main/shell/themePreview.ts`): the row under the cursor is worn. */

import type { ModalShows } from "../../ipc/modals";
import { useCallback, useMemo } from "react";
import { Picker, type PickerItem } from "../components/shell/Picker";
import { shellBridge } from "../window/bridge";

interface ThemeRow extends PickerItem {
  readonly index: number;
}

export interface ThemePickerProps extends ModalShows<"theme-preview"> {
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
      preview={{ kind: "none" }}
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
