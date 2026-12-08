/**
 * Appearance's Preview row: how many themes `[appearance] theme` can name,
 * which one is worn for the session only (if any), and Theme: Preview… to
 * try them on in the main window. Nothing here writes a setting.
 */

import { useEffect, useState } from "react";
import type { SettingsThemesWire } from "../ipc/settings";
import { Row } from "./controls";

export interface ThemesClient {
  themes(): Promise<SettingsThemesWire>;
  preview(): Promise<void>;
}

export function ThemePreviewRow({ client }: { readonly client: ThemesClient }) {
  const [themes, setThemes] = useState<SettingsThemesWire>();

  useEffect(() => {
    let live = true;
    void client.themes().then(
      (next) => {
        if (live) setThemes(next);
      },
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [client]);

  return (
    <Row
      label="プレビュー"
      help={
        themes?.temporary
          ? `このセッションで適用中: ${themes.temporary}。次に設定を適用すると上の設定に戻る。`
          : `${String(themes?.available.length ?? 0)} 個のテーマを指定できる。プレビューではカーソルを合わせている間だけこのセッションに適用し、設定は変更しない。`
      }
    >
      <button
        type="button"
        className="mac-button"
        onClick={() => {
          void client.preview();
        }}
      >
        テーマをプレビュー…
      </button>
    </Row>
  );
}
