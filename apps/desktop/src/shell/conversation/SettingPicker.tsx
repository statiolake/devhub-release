/**
 * One picker of the composer's toolbar: a setting's value, and its list.
 *
 * A picker is DevHub's own list, not a `<select>`: the platform's menu for a
 * `<select>` is drawn by macOS at the page's font size beside a check of the
 * menu's own size, and nothing on the page can set either. Opened, a picker
 * is a small panel of DevHub's list rows (`mac-list-row`), as the `/`
 * command list is, with a check the size of the row's words on the current
 * value. It is a select-only combobox: the keyboard stays on the button and
 * the arrows walk the rows (`aria-activedescendant`).
 *
 * The list is not `OptionList`, which is what a text field offers while it
 * is typed in: options without a value of their own, taken with Tab too,
 * whose highlighted one is described under the list. A picker's list is a
 * menu of values: a check on the one that is set, a highlight that follows
 * the pointer, Home and End, Space, and a second act on a row (below). No
 * other list has any of these, so each would be a switch in `OptionList`
 * for this one user.
 *
 * # The defaults for new sessions
 *
 * Choosing a row changes this session only. Beside the rows of the model,
 * the effort and the permission mode, the picker also says which one new
 * sessions of this
 * Agent's profile start on (`model/cliDefaults.ts`), with a mark at the
 * row's right end, and every other row has a button that makes it that
 * default: DevHub's own `[agents.<cli>]` in `settings.toml` is changed, and
 * this session is left where it is. Option-Return does the same for the
 * highlighted row. When the profile's own arguments name the setting, they
 * win over `[agents.<cli>]`. The effort and mode pickers then only mark the
 * profile default. The model picker still lets the user set a default for
 * other profiles.
 */

import { busyMarks } from "../components/busyMarks";
import { MAKE_DEFAULT_LABEL } from "../../model/configTables/agents";
import { isAlone } from "../../model/keyPress";
import {
  type SessionAsk,
  type AgentSetting,
  type SettingName,
  agentSettingLabel,
} from "../../model/conversation";
import {
  CLI_WORDS,
  type CliDefault,
  type CliDefaults,
  savedIn,
} from "../../model/cliDefaults";
import {
  type KeyboardEvent,
  type RefObject,
  useId,
  useImperativeHandle,
  useRef,
  useState,
} from "react";
import { useConversationActions } from "./ConversationContext";
import { BusyGlyph } from "../components/BusyGlyph";
import { Lingers } from "../motion";
import { ChevronDownIcon } from "./icons";
import { placeCommandOf, placeKeys } from "../../editor/page/personKeymap";
import {
  ListRow,
  rowId,
  useCurrentInSight,
  walks,
} from "../components/ListRow";
import { optionKeyMove } from "../components/OptionList";
import type { ComposerProps } from "./Composer";

/** What a picker chooses: one of the session's settings, or the profile. */
export type PickerName = SettingName | "profile";

export const SETTING_LABELS: Readonly<Record<PickerName, string>> = {
  model: "モデル",
  effort: "Effort",
  mode: "権限",
  profile: "プロファイル",
};

/**
 * Why a picker's value is not known: DevHub starts every session on a model
 * and an effort it names, so only the moment before the CLI has answered is
 * not. A profile is not when the one the Agent was started from is in the
 * settings no more.
 */
const UNKNOWN_HINT: Readonly<Record<PickerName, string>> = {
  model: "エージェントがまだ応答していない: 応答するとモデルを表示",
  effort: "エージェントがまだ応答していない: 応答すると Effort を表示",
  mode: "最初のターンが始まると、エージェントが権限を知らせる",
  profile: "このエージェントを始めたプロファイルは設定から削除されている",
};

/** The row that is the default: the one of that value, else the one that resolves to it. */
function defaultRow(
  rows: readonly SettingChoice[],
  known: CliDefault,
): SettingChoice | undefined {
  return (
    rows.find((row) => row.id === known.value) ??
    rows.find(
      (row) => row.resolved !== undefined && row.resolved === known.value,
    )
  );
}

/** Who says the default, in the words a hint says it. */
function sourceSentence(offer: DefaultOffer): string {
  return offer.known.source === "profile"
    ? "エージェントプロファイル自身の引数で設定"
    : `${savedIn(offer.defaults.cli)} で設定`;
}

/**
 * Why making a row the default would not reach this profile's new sessions
 * — its own arguments name the setting — or undefined when it would.
 */
function shadowedBy(offer: DefaultOffer): string | undefined {
  return offer.known.source === "profile"
    ? `このエージェントのプロファイルは引数で独自に指定しているため、新しいセッションもそれを使う。既定値は ${CLI_WORDS[offer.defaults.cli]} のほかのプロファイル用`
    : undefined;
}

/** What a picker of a setting with a default is given of it. */
export interface DefaultOffer {
  /** Both defaults, and which CLI's they are. */
  readonly defaults: CliDefaults;
  /** This setting's. */
  readonly known: CliDefault;
  /** Make the row `id` the default, when the picker offers that action. */
  readonly set?: (id: string) => void;
}

/** What the composer holds a picker by: a command that changes a setting opens it. */
export interface SettingPickerHandle {
  /** Take the keyboard and show the list, on the current value. */
  readonly open: () => void;
}

/** A row: a choice of the setting, with a second line where the list has one. */
export type SettingChoice = AgentSetting["choices"][number] & {
  readonly subtitle?: string;
};

/**
 * The rows a picker lists: the session's choices, and a current value the
 * choices do not name ahead of them — it is still the truth, so it is a row
 * too rather than a picker showing something else.
 */
function rowsOf(setting: AgentSetting): readonly SettingChoice[] {
  const current = setting.current;
  if (
    current === undefined ||
    setting.choices.some((choice) => choice.id === current)
  ) {
    return setting.choices;
  }
  return [{ id: current, label: current }, ...setting.choices];
}

/**
 * A closed picker's tooltip: which setting it is — the face shows only the
 * value, cut where it is long — its value whole, and whatever more there is
 * to say about it.
 */
function settingTitle(
  name: PickerName,
  setting: AgentSetting,
  ...more: readonly (string | undefined)[]
): string {
  const said = [...new Set([agentSettingLabel(setting), ...more])].filter(
    (part) => part !== undefined,
  );
  return said.length === 0
    ? SETTING_LABELS[name]
    : `${SETTING_LABELS[name]}: ${said.join(" — ")}`;
}

/**
 * What a Busy picker says when it is not the session that is slow: the turn
 * running has to end first, and then the setting is `value`. Said in its
 * tooltip and its accessible name, so that Busy for minutes is not read as
 * a session that hangs.
 */
function afterTurnWords(setting: AgentSetting, value: string): string {
  return `今のターンが終わると ${agentSettingLabel({ ...setting, current: value }) ?? value} に変わる`;
}

/**
 * A setting's word and its value, as the closed picker and the fact read
 * alike. Only the value is seen: the word is the picker's accessible name
 * and its tooltip, kept in the face for both. A value not known is not
 * spoken of there: the word is what is seen.
 */
function SettingWords({
  name,
  setting,
  labelId,
}: {
  readonly name: PickerName;
  readonly setting: AgentSetting;
  readonly labelId?: string;
}) {
  const said = agentSettingLabel(setting);
  return (
    <>
      <span className="mac-sr-only conversation-setting-label" id={labelId}>
        {SETTING_LABELS[name]}
      </span>
      <span
        className="conversation-setting-value"
        aria-hidden={said === undefined || undefined}
      >
        {said ?? SETTING_LABELS[name]}
      </span>
    </>
  );
}

/** A setting with nothing to choose from: its value, and why there is no choice. */
export function SettingFact({
  name,
  setting,
}: {
  readonly name: PickerName;
  readonly setting: AgentSetting;
}) {
  return (
    <span className="conversation-setting" data-setting={name}>
      <span
        className="conversation-setting-face"
        title={settingTitle(name, setting, setting.unchangeable)}
      >
        <SettingWords name={name} setting={setting} />
        {setting.unchangeable === undefined ? null : (
          <span className="mac-sr-only">{setting.unchangeable}</span>
        )}
      </span>
    </span>
  );
}

export function SettingPicker({
  name,
  setting,
  disabled,
  ask,
  askSession,
  pickerRef,
  offer,
}: {
  readonly name: SettingName;
  readonly setting: AgentSetting;
  readonly disabled: boolean;
  /** The change asked for last and not made yet. */
  readonly ask: SessionAsk | undefined;
  readonly askSession: ComposerProps["askSession"];
  readonly pickerRef: RefObject<SettingPickerHandle | null>;
  readonly offer: DefaultOffer | undefined;
}) {
  const { setSetting } = useConversationActions();
  // Nothing to choose from: the value is a fact to read.
  if (setting.choices.length === 0)
    return <SettingFact name={name} setting={setting} />;
  return (
    <ChoosableSetting
      name={name}
      setting={setting}
      disabled={disabled}
      busy={ask !== undefined}
      afterTurn={ask?.afterTurn}
      pickerRef={pickerRef}
      offer={offer}
      choose={(id) => askSession(setSetting(name, id))}
    />
  );
}

export function ChoosableSetting({
  name,
  setting,
  disabled,
  busy,
  afterTurn,
  pickerRef,
  offer,
  choose: chosen,
  onOpen,
}: {
  readonly name: PickerName;
  readonly setting: AgentSetting & {
    readonly choices: readonly SettingChoice[];
  };
  readonly disabled: boolean;
  /** A row was chosen, and what became of it is not known yet. */
  readonly busy: boolean;
  /** What it changes to once the turn running has ended (`SessionAsk.afterTurn`). */
  readonly afterTurn?: string | undefined;
  readonly pickerRef?: RefObject<SettingPickerHandle | null>;
  readonly offer: DefaultOffer | undefined;
  /** What choosing the row `id` other than the current one does. */
  readonly choose: (id: string) => void;
  /** The list is opened: what it lists may be read again now. */
  readonly onOpen?: () => void;
}) {
  const id = useId();
  const button = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const rows = rowsOf(setting);
  const currentIndex = rows.findIndex((row) => row.id === setting.current);
  /** The highlighted row while the list is open; closed, nothing. */
  const [highlighted, setHighlighted] = useState<number | undefined>(undefined);
  // A picker that can't be used now (the Agent is rewinding) closes, and
  // stays closed when it can be used again.
  if (disabled && highlighted !== undefined) setHighlighted(undefined);
  const open = highlighted !== undefined;
  const unknown = setting.current === undefined;
  const current = rows[currentIndex];
  const waits =
    afterTurn === undefined ? undefined : afterTurnWords(setting, afterTurn);
  const byDefault =
    offer === undefined ? undefined : defaultRow(rows, offer.known);
  const makeDefault = (row: SettingChoice) => {
    if (row !== byDefault) offer?.set?.(row.id);
  };

  const makeDefaultKeys = placeKeys("picker", "makeDefault");

  const show = () => {
    onOpen?.();
    setHighlighted(Math.max(currentIndex, 0));
  };
  const close = () => setHighlighted(undefined);
  const choose = (row: SettingChoice) => {
    close();
    if (row.id === setting.current) return;
    chosen(row.id);
  };
  /** A list with second lines has them on every row (`.mac-list-row[data-lines]`). */
  const listId = `${id}-list`;
  const lines = rows.some((row) => row.subtitle !== undefined) ? 2 : 1;

  useImperativeHandle(pickerRef, () => ({
    open: () => {
      if (disabled) {
        // As the platform's picker refused to open disabled: said, not
        // swallowed, since the command did nothing.
        throw new Error(
          `The ${SETTING_LABELS[name]} picker can't be opened until the Agent can take a change`,
        );
      }
      button.current?.focus();
      show();
    },
  }));

  useCurrentInSight(list, highlighted ?? -1, open);

  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (
      open &&
      offer?.set !== undefined &&
      placeCommandOf("picker", event.nativeEvent) === "makeDefault"
    ) {
      // The highlighted row becomes the default.
      event.preventDefault();
      const row = rows[highlighted ?? 0];
      if (row !== undefined) makeDefault(row);
      return;
    }
    const plain = isAlone(event);
    const at = highlighted ?? 0;
    const to = open
      ? optionKeyMove(event, at, rows.length, { ends: true })
      : undefined;
    if (to !== undefined) {
      event.preventDefault();
      setHighlighted(to);
      return;
    }
    if (!open) {
      if (plain && ["ArrowDown", "ArrowUp", "Enter", " "].includes(event.key)) {
        event.preventDefault();
        show();
      }
      return;
    }
    if (
      placeCommandOf("picker", event.nativeEvent) === "choose" ||
      (plain && event.key === " ")
    ) {
      event.preventDefault();
      choose(rows[at]!);
    } else if (placeCommandOf("picker", event.nativeEvent) === "cancel") {
      // This list's, and nothing's behind it: the conversation's Ctrl+C.
      event.preventDefault();
      event.stopPropagation();
      close();
    } else if (plain && event.key === "Tab") {
      close();
    }
  };

  return (
    <span className="conversation-setting" data-setting={name}>
      <button
        ref={button}
        type="button"
        role="combobox"
        className="mac-button conversation-setting-face"
        data-kind="quiet"
        aria-labelledby={
          waits === undefined ? `${id}-label` : `${id}-label ${id}-waits`
        }
        aria-haspopup="listbox"
        aria-expanded={open}
        {...walks(open ? listId : undefined, highlighted ?? -1)}
        disabled={disabled}
        {...busyMarks(busy)}
        title={
          open
            ? undefined
            : settingTitle(
                name,
                setting,
                waits,
                unknown ? UNKNOWN_HINT[name] : current?.detail,
              )
        }
        onClick={() => {
          button.current?.focus();
          if (open) close();
          else show();
        }}
        onKeyDown={onKeyDown}
        onBlur={close}
      >
        <SettingWords name={name} setting={setting} labelId={`${id}-label`} />
        {waits === undefined ? null : (
          <span className="mac-sr-only" id={`${id}-waits`}>
            {waits}
          </span>
        )}
        <BusyGlyph>
          <span className="conversation-setting-chevron">
            <ChevronDownIcon />
          </span>
        </BusyGlyph>
      </button>
      <Lingers>
        {open ? (
          <div
            className="conversation-setting-menu mac mac-float"
            data-over="control"
          >
            <ul
              ref={list}
              id={listId}
              className="mac-list mac-menu conversation-setting-list"
              role="listbox"
              aria-labelledby={`${id}-label`}
            >
              {rows.map((row, index) => (
                <li key={row.id} role="presentation">
                  <ListRow
                    id={rowId(listId, index)}
                    current={index === highlighted}
                    aria-checked={index === currentIndex}
                    className="conversation-setting-choice"
                    lines={lines}
                    title={row.detail}
                    onMouseMove={() => {
                      if (index !== highlighted) setHighlighted(index);
                    }}
                    onTake={() => choose(row)}
                  >
                    <span
                      className="mac-list-glyph mac-menu-check"
                      aria-hidden="true"
                    />
                    {lines === 1 ? (
                      <span className="mac-list-title">{row.label}</span>
                    ) : (
                      <span className="mac-list-text">
                        <span className="mac-list-title">{row.label}</span>
                        <span className="mac-list-subtitle">
                          {row.subtitle}
                        </span>
                      </span>
                    )}
                    {offer === undefined ? null : row === byDefault ? (
                      <span
                        className="mac-caption conversation-setting-default"
                        data-default="true"
                        title={`新しいセッションはこれで開始: ${sourceSentence(offer)}`}
                      >
                        既定
                      </span>
                    ) : offer.set === undefined ? null : (
                      <span
                        role="button"
                        aria-label={`${row.label} を新しいセッションの既定にする`}
                        className="mac-caption conversation-setting-default"
                        data-make-default="true"
                        title={[
                          `${savedIn(offer.defaults.cli)} で、これを新しいセッションの既定にする。このセッションは変わらない。${makeDefaultKeys === undefined ? "" : `（${makeDefaultKeys}）`}`,
                          shadowedBy(offer),
                        ]
                          .filter((each) => each !== undefined)
                          .join(" — ")}
                        onClick={(event) => {
                          event.stopPropagation();
                          makeDefault(row);
                        }}
                      >
                        {MAKE_DEFAULT_LABEL}
                      </span>
                    )}
                  </ListRow>
                </li>
              ))}
            </ul>
          </div>
        ) : null}
      </Lingers>
    </span>
  );
}
