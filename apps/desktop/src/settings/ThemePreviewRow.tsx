/** Appearance's Preview row. Nothing here writes a setting. */

import { useCallback, useState } from "react";
import type { SettingsApi, SettingsThemesWire } from "../ipc/settings";
import { Waiting } from "../shell/components/shell/SurfaceState";
import { ReadAgain, Row } from "./controls";
import { useReading } from "../shell/useReading";
import { runCommandLine } from "../shell/window/runCommandLine";

export function ThemePreviewRow({
  client,
}: {
  readonly client: Pick<SettingsApi, "themes">;
}) {
  const [themes, setThemes] = useState<SettingsThemesWire>();
  const { failure, again } = useReading(
    useCallback(() => client.themes(), [client]),
    setThemes,
  );

  return (
    <Row
      label="プレビュー"
      help={
        themes === undefined ? (
          failure === undefined ? (
            <Waiting line label="テーマの一覧を読み込み中…" />
          ) : (
            <>
              {`テーマの一覧を読み込めませんでした: ${failure} `}
              <ReadAgain again={again} />
            </>
          )
        ) : themes.temporary ? (
          `このセッションで適用中: ${themes.temporary}。次に設定を適用すると上の設定に戻る。`
        ) : (
          `${String(themes.available.length)} 個のテーマを指定できる。プレビューではカーソルを合わせている間だけこのセッションに適用し、設定は変更しない。`
        )
      }
    >
      <button
        type="button"
        className="mac-button"
        onClick={() => {
          runCommandLine("preview_color_theme");
        }}
      >
        テーマをプレビュー…
      </button>
    </Row>
  );
}
