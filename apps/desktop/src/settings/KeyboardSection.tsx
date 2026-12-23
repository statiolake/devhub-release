/**
 * The keys of every line DevHub binds, by the place they work in, and what
 * each is without the person's own.
 */

import { useEffect, useState } from "react";
import {
  type CommandDefinition,
  NEEDS_PHRASE,
  COMMANDS,
} from "../model/commands";
import type { Config } from "../model/config";
import { listEdits } from "../model/settingsChange";
import { keyLineName } from "../model/keyLineName";
import { displayKeys, hostPlatform } from "../model/keyNotation";
import {
  type Binding,
  checkKeybindings,
  describeKeys,
  type KeyLine,
  keyLines,
  type BindingPlace,
  PLACE_NAMES,
  rebindLine,
  resetLine,
} from "../model/keybindings";
import { isPagePlace, pagePlace } from "../model/pagePlaces";
import { type Key, printKeys, readKey } from "../model/vimKeys";
import type { ApplyEdits } from "./SettingRow";
import {
  Form,
  Group,
  ResetLink,
  useSettingShown,
  Row,
  WideRow,
} from "./controls";
import { spelled } from "../model/tomlPath";

const definitionOf = (line: KeyLine): CommandDefinition | undefined =>
  COMMANDS.find((one) => one.id === line.command);

const lineId = ({ command, args }: KeyLine) => [command, ...args].join(" ");

/** The heading a line is under: its first place; what is no command of DevHub's has one of its own among what works everywhere. */
function headingOf(line: KeyLine): string {
  const place = line.places[0] ?? "global";
  return place === "global" && definitionOf(line) === undefined
    ? "どこでも: ペーンの操作、拡張機能や自分のコマンド"
    : PLACE_NAMES[place];
}

const bindingId = (b: { keys: readonly Key[]; place: string }) =>
  `${b.place}\u0000${printKeys(b.keys)}`;

/** Whether a line is bound to exactly what DevHub ships it bound to. */
function isAtDefault({ bindings, defaults }: KeyLine): boolean {
  const now = bindings.map(bindingId).sort();
  const shipped = defaults.map(bindingId).sort();
  return (
    now.length === shipped.length &&
    now.every((one, index) => one === shipped[index])
  );
}

/** Each of a line's keys once, with where it works unless that is where the line's keys are. */
function keysOf(
  { places }: KeyLine,
  bindings: readonly Binding[],
): readonly string[] {
  const at = new Map<string, BindingPlace[]>();
  for (const one of bindings) {
    const keys = displayKeys(describeKeys(one.keys));
    at.set(keys, [...(at.get(keys) ?? []), one.place]);
  }
  return [...at].map(([keys, on]) =>
    on.length === places.length && on.every((one) => places.includes(one))
      ? keys
      : `${keys}（${on.map((one) => PLACE_NAMES[one]).join("、")}）`,
  );
}

/**
 * One row: the line, its keys, and the three things that can be done to it.
 *
 * Recording is keypresses, not typing: each key down is read by the same
 * reader main's layer and the Editor use (`model/vimKeys.ts`' `readKey`),
 * so what is recorded is what will match; Return ends the sequence and
 * Escape abandons it. Where one key is all there can be (a picker, a field),
 * the first is the whole, Return too. A modifier on its own is no key. Main is told while it
 * records (`onRecording`): else main's layer, which is in front of every
 * page, would take the prefix and run the chord that was to be recorded.
 */
function KeyboardRow({
  line,
  takenBy,
  onRebind,
  onUnbind,
  onReset,
  onRecording,
}: {
  readonly line: KeyLine;
  /** What recorded keys would be taken from, by name, if they run something else in the same place. */
  readonly takenBy: (keys: readonly Key[]) => string | undefined;
  readonly onRebind: (keys: readonly Key[]) => void;
  readonly onUnbind: () => void;
  readonly onReset: () => void;
  readonly onRecording: (recording: boolean) => void;
}) {
  const [recorded, setRecorded] = useState<readonly Key[] | undefined>(
    undefined,
  );
  const [conflict, setConflict] = useState<string | undefined>(undefined);
  const said = keyLineName(line.command, line.args);
  const { name } = said;
  const needs = definitionOf(line)?.needs;
  const bound = keysOf(line, line.bindings);
  const single = line.places.some(
    (place) => isPagePlace(place) && !pagePlace(place).sequences,
  );
  const recording = recorded !== undefined;
  useEffect(() => {
    if (!recording) return;
    onRecording(true);
    return () => {
      onRecording(false);
    };
  }, [recording, onRecording]);

  const save = (keys: readonly Key[]) => {
    setRecorded(undefined);
    const owner = takenBy(keys);
    // Said before the save, not after it: taking keys from another
    // command is a real thing to want, and also the mistake this
    // control makes easiest.
    setConflict(
      owner !== undefined
        ? `${displayKeys(describeKeys(keys))} は「${owner}」に割り当てられていました。これからはこちらに割り当てます。`
        : undefined,
    );
    onRebind(keys);
  };

  return (
    <Row
      label={name}
      help={
        said.line ??
        (needs === undefined || needs === "nothing"
          ? undefined
          : `${NEEDS_PHRASE[needs]}だけ使える。`)
      }
    >
      <div className="keyboard-row">
        <div className="keyboard-controls">
          <button
            type="button"
            className="mac-button"
            disabled={isAtDefault(line)}
            title={`デフォルト: ${keysOf(line, line.defaults).join("、") || "なし"}`}
            onClick={onReset}
          >
            リセット
          </button>
          <button
            type="button"
            className="mac-button"
            disabled={bound.length === 0}
            onClick={onUnbind}
          >
            割り当て解除
          </button>
          <button
            type="button"
            className={`mac-button keyboard-record${recording ? " is-recording" : ""}`}
            aria-label={`${name} のキーを変更`}
            onClick={() => {
              setConflict(undefined);
              setRecorded([]);
            }}
            onBlur={() => {
              setRecorded(undefined);
            }}
            onKeyDown={(event) => {
              if (recorded === undefined) return;
              event.preventDefault();
              if (event.code === "Escape") {
                setRecorded(undefined);
                return;
              }
              if (
                !single &&
                event.key === "Enter" &&
                !event.metaKey &&
                !event.ctrlKey
              ) {
                if (recorded.length === 0) setRecorded(undefined);
                else save(recorded);
                return;
              }
              const read = readKey(event, false, { base: () => undefined });
              if (read.kind !== "key") return;
              if (single) save([read.key]);
              else setRecorded([...recorded, read.key]);
            }}
          >
            <span className="keyboard-keys">
              {recording
                ? single
                  ? "キーを押す…"
                  : recorded.length === 0
                    ? "キーを押して Return…"
                    : `${displayKeys(describeKeys(recorded))}…（Return で確定）`
                : bound.length === 0
                  ? "未割り当て"
                  : bound.map((one) => <span key={one}>{one}</span>)}
            </span>
          </button>
        </div>
        {conflict ? <p className="mac-field-note">{conflict}</p> : null}
      </div>
    </Row>
  );
}

/**
 * The Keyboard screen: every line of the one table (`docs/keybindings.md`),
 * under the place its keys work in. The rows are the table's (`keyLines`) — a
 * command added to DevHub appears here without anybody remembering to add
 * it. Keys recorded here are bound where the line's own are. What the
 * Editor's modes ship is its registry's, which only it reads: that is
 * written in `settings.toml` (`[[keybindings]]`), and the screen says so.
 *
 * What is saved is *overrides*, never the whole table: a file that stated
 * everything would delete whatever DevHub adds next.
 */
export function KeyboardSection({
  config,
  change,
  onRecording,
}: {
  /** A row begins (true) or ends recording the keys pressed. */
  readonly onRecording: (recording: boolean) => void;
  readonly config: Config;
  readonly change: ApplyEdits;
}) {
  useSettingShown("keybindings");
  const keybindings = config.keybindings;
  const platform = hostPlatform();
  const lines = keyLines(keybindings, platform);
  const headings = [...new Set(lines.map(headingOf))];
  const problems = checkKeybindings(keybindings);
  const set = (next: Config["keybindings"]) => {
    change(listEdits(["keybindings"], keybindings, next));
  };

  return (
    <Form reset={<ResetLink />}>
      {problems.length > 0 ? (
        <Group heading="問題">
          <WideRow>
            <ul className="keyboard-problems">
              {problems.map((problem) => (
                <li
                  key={`${problem.code}:${spelled(problem.path)}:${problem.detail}`}
                >
                  {spelled(problem.path)} — {problem.detail}
                </li>
              ))}
            </ul>
          </WideRow>
        </Group>
      ) : null}

      {headings.map((heading, index) => (
        <Group
          key={heading}
          heading={heading}
          note={
            index === 0
              ? "記録したキーは、見出しの場所で効く。エディタの各モードがはじめから持つキーはエディタだけが読むので、ここには並ばない。変えるときは settings.toml の `[[keybindings]]` に書く。"
              : undefined
          }
        >
          {lines
            .filter((line) => headingOf(line) === heading)
            .map((line) => (
              <KeyboardRow
                key={lineId(line)}
                line={line}
                takenBy={(keys) => {
                  const owner = lines.find(
                    (one) =>
                      one !== line &&
                      one.bindings.some(
                        (b) =>
                          line.places.includes(b.place) &&
                          printKeys(b.keys) === printKeys(keys),
                      ),
                  );
                  return owner === undefined
                    ? undefined
                    : keyLineName(owner.command, owner.args).name;
                }}
                onRecording={onRecording}
                onRebind={(keys) => {
                  set(rebindLine(keybindings, line, keys, platform));
                }}
                onUnbind={() => {
                  set(rebindLine(keybindings, line, undefined, platform));
                }}
                onReset={() => {
                  set(resetLine(keybindings, line, platform));
                }}
              />
            ))}
        </Group>
      ))}
    </Form>
  );
}
