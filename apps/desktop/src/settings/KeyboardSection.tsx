/**
 * The keys of every line DevHub binds, by the place they work in, and what
 * each is without the person's own.
 */

import { sequenceId } from "../model/keySequence";
import { SETTINGS_FILE_NAME } from "../model/workspaceSettings";
import { sameList } from "../model/sameList";
import { useEffect, useState } from "react";
import {
  type CommandDefinition,
  NEEDS_PHRASE,
  commandById,
} from "../model/commands";
import type { Config } from "../model/config";
import { listEdits } from "../model/settingsChange";
import { keyLineName } from "../model/keyLineName";
import { displayKeys, hostPlatform, NO_KEYS } from "../model/keyNotation";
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
  lineText,
} from "../model/keybindings";
import {
  type Key,
  type KeyInput,
  keyParts,
  NAVIGATION_SAID,
  printKeys,
  readKey,
} from "../model/vimKeys";
import type { SettingsPartProps } from "./SettingRow";
import {
  Form,
  Group,
  ResetLink,
  useSettingShown,
  Row,
  WideRow,
} from "./controls";
import { spelled } from "../model/tomlPath";
import { optionIsMeta, takesOneKey } from "../model/pagePlaces";
import { isChord, typesCharacter } from "../model/keyPress";
import { US_ONLY } from "../shell/surfaces/baseKeys";

const definitionOf = (line: KeyLine): CommandDefinition | undefined =>
  commandById(line.command);

/** The heading a line is under: its first place; what is no command of DevHub's has one of its own among what works everywhere. */
function headingOf(line: KeyLine): string {
  const place = line.places[0] ?? "global";
  return place === "global" && definitionOf(line) === undefined
    ? `${PLACE_NAMES[place]}: ペーンの操作、拡張機能や自分のコマンド`
    : PLACE_NAMES[place];
}

const bindingId = (b: Pick<Binding, "keys" | "place">) =>
  `${b.place}\u0000${printKeys(b.keys)}`;

/** Whether a line is bound to exactly what DevHub ships it bound to. */
function isAtDefault({ bindings, defaults }: KeyLine): boolean {
  return sameList(
    bindings.map(bindingId).sort(),
    defaults.map(bindingId).sort(),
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
      : `${keys}（${on.map((one) => `「${PLACE_NAMES[one]}」`).join("、")}）`,
  );
}

/**
 * What a press is recorded as for a line of `places`: the key as those places
 * read it, or why it can be no key there; undefined while it is none (a
 * modifier on its own). Where Option types, a key it changes nothing of
 * (Return, any on Windows and Linux) would be recorded, and work, as that key
 * without it.
 */
function pressed(
  event: KeyInput,
  places: readonly BindingPlace[],
): { readonly key: Key } | { readonly refused: string } | undefined {
  const meta = places.every(optionIsMeta);
  const read = readKey(event, meta, US_ONLY);
  if (read.kind !== "key") return undefined;
  const lost =
    event.altKey &&
    !keyParts(read.key).modifiers.has("M") &&
    (!typesCharacter(event.key) || hostPlatform() !== "mac");
  if (!lost) return { key: read.key };
  const wanted = readKey(event, true, US_ONLY);
  const said = displayKeys(
    describeKeys([wanted.kind === "key" ? wanted.key : read.key]),
  );
  const option = hostPlatform() === "mac" ? "Option" : "Alt";
  return {
    refused: `${said} は割り当てられません。${places
      .map((one) => `「${PLACE_NAMES[one]}」`)
      .join(
        "",
      )}では、${option} との組み合わせとして届くのは${NAVIGATION_SAID} だけです。別のキーを押してください。`,
  };
}

/**
 * One row: the line, its keys, and the three things that can be done to it.
 *
 * Recording is keypresses, not typing: each key down is read as the line's
 * places read it (`pressed`), so what is recorded is what will match; Return
 * alone ends the sequence and Escape abandons it. Where one key is all there can be (a picker, a field),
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
  /** What the last press came to that the row does not show: the keys were another's, or can be none here. */
  const [note, setNote] = useState<string | undefined>(undefined);
  const said = keyLineName(line.command, line.args);
  const { name } = said;
  const needs = definitionOf(line)?.needs;
  const bound = keysOf(line, line.bindings);
  const single = line.places.some(takesOneKey);
  const recording = recorded !== undefined;
  useEffect(() => {
    if (!recording) return;
    onRecording(true);
    return () => {
      onRecording(false);
    };
  }, [recording, onRecording]);

  /** Ends a recording with nothing recorded, and what was said to it. */
  const leave = () => {
    if (!recording) return;
    setRecorded(undefined);
    setNote(undefined);
  };

  const save = (keys: readonly Key[]) => {
    setRecorded(undefined);
    const owner = takenBy(keys);
    // Said before the save, not after it: taking keys from another
    // command is a real thing to want, and also the mistake this
    // control makes easiest.
    setNote(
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
              setNote(undefined);
              setRecorded([]);
            }}
            onBlur={leave}
            onKeyDown={(event) => {
              if (recorded === undefined) return;
              event.preventDefault();
              // A key held is one key, and the Return that began it, held,
              // does not end it.
              if (event.repeat) return;
              if (event.code === "Escape") {
                leave();
                return;
              }
              if (!single && event.key === "Enter" && !isChord(event)) {
                if (recorded.length === 0) leave();
                else save(recorded);
                return;
              }
              const press = pressed(event.nativeEvent, line.places);
              if (press === undefined) return;
              if ("refused" in press) {
                setNote(press.refused);
                return;
              }
              setNote(undefined);
              if (single) save([press.key]);
              else setRecorded([...recorded, press.key]);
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
                  ? NO_KEYS
                  : bound.map((one) => <span key={one}>{one}</span>)}
            </span>
          </button>
        </div>
        {note ? <p className="mac-field-note">{note}</p> : null}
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
}: SettingsPartProps & {
  /** A row begins (true) or ends recording the keys pressed. */
  readonly onRecording: (recording: boolean) => void;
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
              ? `記録したキーは、見出しの場所で効く。エディタの各モードがはじめから持つキーはエディタだけが読むので、ここには並ばない。変えるときは ${SETTINGS_FILE_NAME} の \`[[keybindings]]\` に書く。`
              : undefined
          }
        >
          {lines
            .filter((line) => headingOf(line) === heading)
            .map((line) => (
              <KeyboardRow
                key={lineText(line)}
                line={line}
                takenBy={(keys) => {
                  const owner = lines.find(
                    (one) =>
                      one !== line &&
                      one.bindings.some(
                        (b) =>
                          line.places.includes(b.place) &&
                          sequenceId(b.keys) === sequenceId(keys),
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
