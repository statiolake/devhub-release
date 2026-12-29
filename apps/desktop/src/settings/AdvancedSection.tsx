/**
 * The programs DevHub runs, what of the file it does not use, and diagnostics.
 */

import { NAMED_BEFORE, SETTINGS_FILE_NAME } from "../model/workspaceSettings";
import { type ConfigDiagnostic, isProblemAt } from "../model/configError";
import { AskButton } from "../shell/components/AskButton";
import { fileManager } from "../model/machineName";
import { useState } from "react";
import { baseName } from "../model/pathNames";
import {
  type SettingsSnapshotWire,
  type SettingsRuntimeWire,
} from "../ipc/settings";
import {
  SETTINGS_HEADINGS,
  REMOVE_ENTRY_LABEL,
} from "../model/settingsSections";
import { RUNTIMES } from "../model/configTables/runtimes";
import { Dialog } from "../shell/components/shell/Dialog";
import { settingRows, type SettingsPartProps } from "./SettingRow";
import {
  Form,
  Group,
  losesAnything,
  LossNote,
  ResetLink,
  Row,
} from "./controls";
import { ResolvedValue } from "./ResolvedValue";
import { leftOutText } from "./fileDiagnostic";
import { spelled, type TomlPath } from "../model/tomlPath";

const DELETE_LEFT_OUT = "devhub:delete-left-out";

/**
 * An entry of the file DevHub runs without: what it is and why, and what can be
 * done about it here. Deleting it asks only where the person loses more than a
 * value DevHub does not use (`Loss`).
 */
function LeftOutRow({
  leftOut,
  onDelete,
  onReplace,
  underWay,
}: {
  readonly leftOut: ConfigDiagnostic;
  readonly onDelete: (path: TomlPath) => void;
  readonly onReplace: (path: TomlPath) => void;
  /** One of the two was pressed, and main has not taken it yet. */
  readonly underWay: boolean;
}) {
  const [asking, setAsking] = useState(false);
  const { path, entry, deletes, now } = leftOut;
  const name = (deletes ?? [entry ?? path ?? []]).map(spelled).join("、");
  return (
    <Row label={name} help={leftOutText(leftOut)}>
      {deletes === undefined || path === undefined ? null : (
        <div className="sf-actions">
          {now === undefined ? null : (
            <button
              type="button"
              className="mac-button"
              aria-label={`${name} を今の値に置き換え`}
              onClick={() => {
                onReplace(path);
              }}
              disabled={underWay}
            >
              今の値に置き換え
            </button>
          )}
          <button
            type="button"
            className="mac-button"
            aria-label={`${name} を削除`}
            onClick={() => {
              if (losesAnything(leftOut)) setAsking(true);
              else onDelete(path);
            }}
            disabled={underWay}
          >
            {REMOVE_ENTRY_LABEL}
          </button>
        </div>
      )}
      {asking && path !== undefined ? (
        <Dialog
          title={`${name} を削除しますか？`}
          question={`${SETTINGS_FILE_NAME} から削除します。元に戻せません。`}
          note={<LossNote {...leftOut} />}
          size="wide"
          answers={{
            destructive: { id: DELETE_LEFT_OUT, label: REMOVE_ENTRY_LABEL },
          }}
          onChoose={() => {
            setAsking(false);
            onDelete(path);
          }}
          onCancel={() => {
            setAsking(false);
          }}
        />
      ) : null}
    </Row>
  );
}

export function AdvancedSection({
  config,
  change,
  runtime,
  diagnostics,
  leftOut,
  unreadFiles,
  onDeleteLeftOut,
  onReplaceLeftOut,
  onRecheck,
  onOpenLogs,
  onCopyDiagnostics,
  status,
  underWay,
}: SettingsPartProps & {
  readonly runtime: SettingsRuntimeWire;
  readonly diagnostics: SettingsSnapshotWire["diagnostics"];
  /** The entries of the file DevHub runs without. */
  readonly leftOut: NonNullable<SettingsSnapshotWire["leftOut"]>;
  /** The settings files by names DevHub no longer reads. */
  readonly unreadFiles: SettingsSnapshotWire["unreadFiles"];
  /** Take the one of this path out of the file. */
  readonly onDeleteLeftOut: (path: TomlPath) => void;
  /** Write the value in force in place of the one of this path. */
  readonly onReplaceLeftOut: (path: TomlPath) => void;
  readonly onRecheck: () => Promise<unknown>;
  readonly onOpenLogs: () => Promise<unknown>;
  readonly onCopyDiagnostics: () => Promise<unknown>;
  readonly status?: string;
  /** The paths of those a press of either kind has not been taken of yet. */
  readonly underWay: readonly TomlPath[];
}) {
  const program = settingRows(RUNTIMES, config, change);

  return (
    <Form reset={<ResetLink />}>
      {leftOut.length === 0 ? null : (
        <Group heading={`${SETTINGS_FILE_NAME} で使っていない項目`}>
          {leftOut.map((one) => (
            <LeftOutRow
              key={one.path === undefined ? one.code : spelled(one.path)}
              leftOut={one}
              onDelete={onDeleteLeftOut}
              onReplace={onReplaceLeftOut}
              underWay={underWay.some((path) => isProblemAt(one, path))}
            />
          ))}
        </Group>
      )}

      {unreadFiles.length === 0 ? null : (
        <Group heading="読んでいない設定ファイル" note={NAMED_BEFORE.note}>
          {unreadFiles.map((path) => (
            <Row key={path} label={baseName(path)}>
              <span className="sf-fact">{path}</span>
            </Row>
          ))}
        </Group>
      )}

      <Group
        heading={SETTINGS_HEADINGS.programs}
        note="名前だけなら PATH から探す。"
      >
        {(["git", "op"] as const).map((one) =>
          program(one, {
            help: <ResolvedValue value={runtime.resolved[one]} />,
          }),
        )}
        {/*
          Not a setting: DevHub runs its own tmux, inside the app, never one
          from the PATH (the same one an SSH host is given).
        */}
        <Row label="tmux" help="PATH 上の tmux は使わない。">
          <ResolvedValue value={runtime.resolved.tmux} />
        </Row>
      </Group>

      <Group heading="診断">
        <Row label="このセッション">
          <code className="mac-mono">{diagnostics.runId}</code>
        </Row>
        <Row label="前回の終了">
          <span>
            {diagnostics.previousExit === "clean"
              ? "正常"
              : diagnostics.previousExit === "unclean"
                ? "異常"
                : "不明"}
          </span>
        </Row>
        <Row>
          <div className="sf-actions">
            <AskButton ask={onRecheck}>再確認</AskButton>
            <AskButton ask={onOpenLogs}>
              {fileManager("で表示", "ログを")}
            </AskButton>
            <AskButton ask={onCopyDiagnostics}>概要をコピー</AskButton>
            {status ? (
              <span className="mac-caption" role="status" aria-live="polite">
                {status}
              </span>
            ) : null}
          </div>
        </Row>
      </Group>
    </Form>
  );
}
