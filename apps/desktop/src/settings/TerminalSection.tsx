/**
 * Where DevHub's terminal sessions live: the tmux it runs, its socket and the
 * flags of its client. How an agent's pane is drawn is General's.
 */

import { AskButton } from "../shell/components/AskButton";
import { TMUX_OPTIONS, TMUX_SOCKET } from "../model/settingsSections";
import type { ConfiguredProgram } from "../model/configuredProgram";
import { listEdits } from "../model/settingsChange";
import { RUNTIMES, TMUX_ARGUMENTS } from "../model/configTables/runtimes";
import { TERMINAL } from "../model/configTables/terminal";
import { ResolvedValue } from "./ResolvedValue";
import { settingRows, textProblem, type SettingsPartProps } from "./SettingRow";
import { Form, Group, ResetLink, Row, TextField } from "./controls";

/** The button that moves DevHub to another socket. */
const MOVE_SOCKET = "変更…";

export function TerminalSection({
  config,
  change,
  socketDraft,
  onSocketDraft,
  onSocketChange,
  effectiveSocket,
  shell,
}: SettingsPartProps & {
  readonly socketDraft: string;
  readonly onSocketDraft: (next: string) => void;
  readonly onSocketChange: () => Promise<unknown>;
  readonly effectiveSocket: string;
  /** What the shell comes to on this machine. */
  readonly shell: ConfiguredProgram;
}) {
  const socketProblem = (name: string) =>
    textProblem(RUNTIMES.keys.tmux_socket_name, name);
  const args = config.runtimes.tmux_args;
  const setArgs = (option: string, on: boolean) => {
    change(
      listEdits(
        ["runtimes", "tmux_args"],
        args,
        on ? [...args, option] : args.filter((item) => item !== option),
      ),
    );
  };
  const terminal = settingRows(TERMINAL, config, change);
  const asked = socketDraft.trim();
  const moved = asked.length > 0 && asked !== effectiveSocket;

  return (
    <Form
      reset={
        <ResetLink
          keeps={`tmux のソケットだけはそのままです。ソケットの「${MOVE_SOCKET}」で変えます。`}
        />
      }
    >
      {/*
        The one setting in this window that is a decision rather than a value.
        Everything above applies where it is typed; DevHub's live sessions are
        on this socket, so moving to another one moves them — the field holds
        what is being asked for, and the button (with the ellipsis a Mac uses to
        say "this will ask first") is what actually moves them.
      */}
      <Group
        heading="tmux"
        note="ソケットを変えると、そこにある DevHub のセッションを閉じる。"
      >
        <Row
          label={TMUX_SOCKET}
          help={
            moved
              ? `未反映 — DevHub はまだ「${effectiveSocket}」を使っています。`
              : undefined
          }
        >
          <TextField
            label="tmux のソケット名"
            value={socketDraft}
            mono
            validate={socketProblem}
            onCommit={onSocketDraft}
            trailing={
              <AskButton
                disabled={!moved || socketProblem(asked) !== undefined}
                ask={onSocketChange}
              >
                {MOVE_SOCKET}
              </AskButton>
            }
          />
        </Row>
        <Row label={TMUX_OPTIONS} setting="runtimes.tmux_args">
          <div className="sf-checks">
            {[...TMUX_ARGUMENTS].map(([option, says]) => (
              <label key={option} className="sf-check">
                <input
                  type="checkbox"
                  className="mac-checkbox"
                  checked={args.includes(option)}
                  onChange={(event) => {
                    setArgs(option, event.target.checked);
                  }}
                />
                <span>
                  {says} <code className="mac-mono">{option}</code>
                </span>
              </label>
            ))}
          </div>
        </Row>
      </Group>

      <Group heading="シェル">
        {terminal("shell", { help: <ResolvedValue value={shell} /> })}
      </Group>

      <Group heading="履歴">{terminal("history_lines")}</Group>

      <Group heading="キー">{terminal("mac_option_is_meta")}</Group>

      <Group heading="クリップボード">
        {terminal("remote_clipboard_read")}
      </Group>
    </Form>
  );
}
