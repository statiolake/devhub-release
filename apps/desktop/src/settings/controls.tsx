/**
 * The form pieces every Settings section is built from. Sections choose words
 * and values; they never choose a layout.
 *
 * Nothing here knows about the config. That is deliberate: the rules a value
 * has to satisfy live with the config (`model/config.ts`), and a section passes
 * the relevant one in as `validate`, so the window and the loader cannot come
 * to disagree about what is acceptable.
 */

import { joined } from "../model/japaneseSpacing";
import { checkValue, describeSchema, type NumberSchema } from "../model/schema";
import { SETTINGS_FILE_NAME } from "../model/workspaceSettings";
import { IconButton } from "../shell/components/IconButton";
import { hasTypedWords } from "../model/listFilter";
import type { ConfigDiagnostic } from "../model/configError";
import { numberTyped } from "../model/numberTyped";
import { entersBy } from "../shell/components/shell/entersBy";
import { leavesBy } from "../shell/components/shell/leavesBy";
import { FieldError } from "../shell/components/FieldError";
import { CHEVRON_SIGN, PLUS_SIGN } from "../shell/components/signs";
import { failureWords, reportUnhandled } from "../shell/failure";
import type { ResetRows } from "../model/settingsReset";
import {
  createContext,
  Fragment,
  useCallback,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { Dialog } from "../shell/components/shell/Dialog";
import { keepWords } from "../shell/components/shell/keepWords";
import { RETRY_LABEL } from "../model/noticeWords";
import { withEntryAt } from "./rules";

/** What stands over a screen's rows (「初期値に戻す」, another's button). */
export const ScreenHead = ({ children }: { readonly children?: ReactNode }) =>
  children ? <div className="sf-screen-head">{children}</div> : null;

/**
 * A screen that is a form. `reset` leads its column, on the line the first
 * group's heading starts, and is no group of it: it is not one of the things
 * the form sets (`ResetLink`).
 */
export function Form({
  reset,
  children,
}: {
  readonly reset?: ReactNode;
  readonly children: ReactNode;
}) {
  if (useContext(SettingsSearch).needle !== "") return children;
  return (
    <div className="sf-form">
      <div className="sf-column">
        <ScreenHead>{reset}</ScreenHead>
        {children}
      </div>
    </div>
  );
}

/** The search over every setting (`docs/window-and-pages.md`). */
export const SettingsSearch = createContext<{
  /** "": no search, every row is drawn. */
  readonly needle: string;
  /** Go to a row on the screen it is of; to the screen, with none named. */
  readonly go?: (row?: string) => void;
  readonly goneTo?: string;
}>({ needle: "" });

export const rowName = (heading: string, label: string) =>
  `${heading}\n${label}`;

const GroupHeading = createContext("");

const RowDrawn = createContext<() => () => void>(() => () => undefined);

/**
 * How many rows are drawn under a part of the window, each telling `RowDrawn`
 * as it is drawn and as it goes: a search shows no group and no screen of which
 * it found nothing.
 */
function useRowsDrawn() {
  const [rows, setRows] = useState(0);
  const above = useContext(RowDrawn);
  const drawn = useCallback(() => {
    const gone = above();
    setRows((now) => now + 1);
    return () => {
      gone();
      setRows((now) => now - 1);
    };
  }, [above]);
  return { rows, drawn };
}

/** What a search found under `children`; `none` where that is no row. */
export function Found({
  className,
  none,
  children,
}: {
  readonly className: string;
  readonly none?: ReactNode;
  readonly children: ReactNode;
}) {
  const { rows, drawn } = useRowsDrawn();
  return (
    <RowDrawn.Provider value={drawn}>
      <div className={className} hidden={rows === 0}>
        {children}
      </div>
      {rows === 0 ? none : null}
    </RowDrawn.Provider>
  );
}

function FoundName({
  title,
  onGo,
  children,
}: {
  readonly title: string;
  readonly onGo: () => void;
  readonly children: ReactNode;
}) {
  return (
    <button
      type="button"
      className="mac-item-link sf-label sf-found-label"
      title={title}
      onClick={onGo}
    >
      <span className="mac-item-link-label">{children}</span>
    </button>
  );
}

/**
 * What a search found that is a place and not a row: a screen by its name, or a
 * list on one by its title. `heading` is drawn whether or not it has the words,
 * over what was found on its screen.
 */
export function FoundPlace({
  name,
  heading,
}: {
  readonly name: string;
  readonly heading?: true;
}) {
  const { go } = useContext(SettingsSearch);
  const found = useSearched(name);
  if (!found)
    return heading ? <h1 className="settings-found-heading">{name}</h1> : null;
  const link = (
    <FoundName title="この画面を開く" onGo={() => go?.()}>
      {name}
    </FoundName>
  );
  return heading ? <h1 className="settings-found-heading">{link}</h1> : link;
}

function useSearched(...texts: readonly ReactNode[]): boolean {
  const { needle } = useContext(SettingsSearch);
  const drawn = useContext(RowDrawn);
  const has = hasTypedWords(
    needle,
    ...texts.filter((one) => typeof one === "string"),
  );
  useLayoutEffect(() => (has ? drawn() : undefined), [has, drawn]);
  return has;
}

/**
 * Help text is written with `code` in backticks, the way the config's own
 * reference writes it; this draws each such span as code.
 */
export function withCode(text: ReactNode): ReactNode {
  if (typeof text !== "string") return text;
  if (!text.includes("`")) return keepWords(text);
  return text
    .split(/`([^`]+)`/u)
    .map((part, index) =>
      index % 2 === 1 ? (
        <code key={index}>{keepWords(part)}</code>
      ) : (
        <Fragment key={index}>{keepWords(part)}</Fragment>
      ),
    );
}

/**
 * The spaces inside a command in the text (`xclip -o`, `devhub clipboard
 * paste`) are non-breaking, so the line breaks between commands and never
 * inside one.
 */
function keepCommands(text: string): string {
  return text
    .replace(/\bdevhub (?:--tell|clipboard)(?: [a-z][\w-]*){0,3}/g, (command) =>
      command.replaceAll(" ", "\u00a0"),
    )
    .replace(/(\S) (--?[A-Za-z][\w=-]*)/g, "$1\u00a0$2");
}

/**
 * `note` is what the whole group needs said once, which would otherwise be
 * repeated under every row in it.
 */
export function Group({
  heading,
  note,
  children,
}: {
  readonly heading?: string;
  readonly note?: string;
  readonly children: ReactNode;
}) {
  const { needle } = useContext(SettingsSearch);
  const { rows, drawn } = useRowsDrawn();
  return (
    <section className="sf-group" hidden={needle !== "" && rows === 0}>
      {heading ? <h2 className="sf-group-heading">{heading}</h2> : null}
      <GroupHeading.Provider value={heading ?? ""}>
        <RowDrawn.Provider value={drawn}>
          <div className="sf-box">{children}</div>
        </RowDrawn.Provider>
      </GroupHeading.Provider>
      {note ? (
        <p className="sf-group-note mac-caption">
          {withCode(keepCommands(note))}
        </p>
      ) : null}
    </section>
  );
}

/**
 * Which row a change was made in, and the rows whose change is not saved:
 * refused and put back, or kept until the file can be written.
 */
export const RowChanges = createContext<{
  readonly acting?: (row: string | undefined) => void;
  /** Why, by the row. */
  readonly unsaved?: ReadonlyMap<string, string>;
  /**
   * The fields with text typed that is not committed: commits it, or answers
   * false where it is no value.
   */
  readonly typed?: Set<() => boolean>;
  /**
   * `go` takes fields off the page: what is typed in them is committed first,
   * and what cannot be is asked about before it is dropped.
   */
  readonly leave?: (go: () => void) => void;
}>({});

export function useLeave(): (go: () => void) => void {
  return useContext(RowChanges).leave ?? goes;
}
const goes = (go: () => void) => {
  go();
};

const RowOf = createContext<string | undefined>(undefined);

/**
 * `commit` answers false also where the text is a value only by a button of its
 * form.
 */
export function useTyped(typed: boolean, commit: () => boolean) {
  const { typed: fields, acting } = useContext(RowChanges);
  const row = useContext(RowOf);
  const latest = useRef(commit);
  latest.current = commit;
  useLayoutEffect(() => {
    if (!typed || fields === undefined) return;
    const field = () => {
      acting?.(row);
      return latest.current();
    };
    fields.add(field);
    return () => {
      fields.delete(field);
    };
  }, [typed, fields, acting, row]);
}

function useRowChanges() {
  const row = useId();
  const { acting, unsaved } = useContext(RowChanges);
  const act = () => {
    acting?.(row);
  };
  const reason = unsaved?.get(row);
  return {
    row,
    heard: { onChangeCapture: act, onClickCapture: act },
    refusal:
      reason === undefined ? null : (
        // The page's notice is what is read out: the same words.
        <p className="mac-field-note" data-tone="error">
          {withCode(reason)}
        </p>
      ),
  };
}

/** A row with no name is its control alone. */
export function Row({
  label,
  named,
  help,
  setting,
  children,
}: {
  readonly label?: string;
  /** By its key in the file (`useSettingShown`). */
  readonly setting?: string;
  readonly named?: string;
  readonly help?: ReactNode;
  readonly children: ReactNode;
}) {
  useSettingShown(setting);
  const { row: id, heard, refusal } = useRowChanges();
  const { needle, go, goneTo } = useContext(SettingsSearch);
  const heading = useContext(GroupHeading);
  const name = rowName(heading, label ?? "");
  const found = useSearched(heading, label, named, help);
  const here = goneTo === name;
  const row = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!here) return;
    row.current?.scrollIntoView({ block: "center" });
    row.current
      ?.querySelector<HTMLElement>(
        ".sf-value :is(input, select, textarea, button):not(:disabled)",
      )
      ?.focus({ preventScroll: true });
  }, [here]);
  if (!found) return null;
  return (
    <div
      ref={row}
      className="sf-row"
      data-gone-to={here ? "" : undefined}
      {...heard}
    >
      {label || help || refusal ? (
        <div className="sf-name">
          {!label ? null : needle === "" ? (
            <span className="sf-label">{keepWords(label)}</span>
          ) : (
            <FoundName title="この設定がある画面で開く" onGo={() => go?.(name)}>
              {keepWords(label)}
            </FoundName>
          )}
          {help ? (
            // Not a `p`: a help may hold a list (`ResolvedValue`'s places).
            <div className="sf-help">
              {withCode(typeof help === "string" ? keepCommands(help) : help)}
            </div>
          ) : null}
          {refusal}
        </div>
      ) : null}
      <div className="sf-value">
        <RowOf.Provider value={id}>{children}</RowOf.Provider>
      </div>
    </div>
  );
}

/** A row whose control spans both columns: a list, an editor, a button bar. */
export function WideRow({ children }: { readonly children: ReactNode }) {
  const { row, heard, refusal } = useRowChanges();
  if (!useSearched(useContext(GroupHeading))) return null;
  return (
    <div className="sf-row sf-row-wide" {...heard}>
      <RowOf.Provider value={row}>{children}</RowOf.Provider>
      {refusal}
    </div>
  );
}

/** Why an act of the page's own did not happen, under what asked for it. */
export function FailureNote({
  reason,
}: {
  readonly reason: string | undefined;
}) {
  return reason === undefined ? null : (
    <p className="picker-note-failure" role="alert">
      {reason}
    </p>
  );
}

/**
 * What a press of the page asks for: `attempt` it, and its `failure` stands
 * where it was asked for until the next one (`clear`, or another press). One
 * that fails after that, or once its place is gone, is said by the window
 * (`reportUnhandled`): it stands under nothing it was not asked of.
 */
export function useAttempt() {
  const [failure, setFailure] = useState<string>();
  /** Which press the place stands for now. */
  const now = useRef(0);
  const clear = useCallback(() => {
    now.current += 1;
    setFailure(undefined);
  }, []);
  useEffect(
    () => () => {
      now.current += 1;
    },
    [],
  );
  const attempt = useCallback(
    <T,>(work: Promise<T>, done?: (value: T) => void): Promise<void> => {
      clear();
      const mine = now.current;
      return work
        .then((value) => {
          if (now.current === mine) done?.(value);
        })
        .catch((error: unknown) => {
          if (now.current === mine) setFailure(failureWords(error));
          else reportUnhandled(error);
        });
    },
    [clear],
  );
  return { failure, attempt, clear };
}

export function ReadAgain({ again }: { readonly again: () => void }) {
  return (
    <button
      type="button"
      className="mac-button"
      data-size="small"
      onClick={again}
    >
      {RETRY_LABEL}
    </button>
  );
}

export function SwitchRow({
  label,
  help,
  setting,
  checked,
  disabled,
  onChange,
}: {
  readonly label: string;
  readonly help?: ReactNode;
  readonly setting?: string;
  readonly checked: boolean;
  readonly disabled?: boolean;
  readonly onChange: (next: boolean) => void;
}) {
  return (
    <Row label={label} help={help} setting={setting}>
      <input
        type="checkbox"
        className="mac-switch"
        role="switch"
        aria-label={label}
        checked={checked}
        disabled={disabled}
        onChange={(event) => {
          onChange(event.target.checked);
        }}
      />
    </Row>
  );
}

export function Popup<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  readonly label: string;
  readonly value: T;
  readonly options: readonly (readonly [T, string])[];
  readonly onChange: (next: T) => void;
}) {
  return (
    <select
      className="mac-popup"
      aria-label={label}
      value={value}
      onChange={(event) => {
        onChange(event.target.value as T);
      }}
    >
      {options.map(([option, text]) => (
        <option key={option} value={option}>
          {text}
        </option>
      ))}
    </select>
  );
}

/**
 * A text field that is applied when it is committed, by Return or by moving
 * away, not while it is typed: between "SF Mono" and "Menlo" the field passes
 * through the empty string and through "M", and applying those would have them
 * refused, about a value nobody chose, while the word being typed is still on
 * screen. Escape puts back what is in effect.
 *
 * `validate` is the rule the config loader applies, asked here only so the
 * answer arrives before the round trip rather than instead of it.
 *
 * Every free-text field in this window is one of these: a window where one
 * field waits and the next does not is a window whose behaviour cannot be
 * guessed.
 */
export function TextField({
  label,
  value,
  placeholder,
  mono,
  narrow,
  autoFocus,
  validate,
  onCommit,
  onAbandon,
  trailing,
  disabled,
}: {
  readonly label: string;
  readonly disabled?: boolean;
  readonly value: string;
  readonly placeholder?: string;
  readonly mono?: boolean;
  readonly narrow?: boolean;
  readonly autoFocus?: boolean;
  readonly validate?: (next: string) => string | undefined;
  readonly onCommit: (next: string) => void;
  /**
   * The field was left with the value it already had, or Escape was pressed: a
   * field for an entry that does not exist yet goes away then. `from`: the
   * field; `to`: where the keys go instead, when it was left.
   */
  readonly onAbandon?: (from: HTMLElement, to: Node | null) => void;
  /** What sits on the field's trailing edge: a unit, a resolved value. */
  readonly trailing?: ReactNode;
}) {
  const [pending, setPending] = useState<string>();
  const text = pending ?? value;
  const problem = pending === undefined ? undefined : validate?.(pending);
  const uncommitted = pending !== undefined && pending !== value;

  const commit = (from?: HTMLElement, to: Node | null = null): boolean => {
    if (pending === undefined) {
      if (from !== undefined) onAbandon?.(from, to);
      return true;
    }
    if (validate?.(pending) !== undefined) return false;
    setPending(undefined);
    if (pending !== value) onCommit(pending);
    else if (from !== undefined) onAbandon?.(from, to);
    return true;
  };
  useTyped(uncommitted, commit);

  return (
    <div className={`sf-stack${narrow ? " is-narrow" : ""}`}>
      <div className="sf-line">
        <input
          className={`mac-field${narrow ? " sf-narrow" : " sf-grow"}${mono ? " sf-mono-field" : ""}`}
          // The blank row under a list is put there by a click on Add, so the
          // caret belongs in it: otherwise Add produces a row and no way of
          // knowing it wants typing.
          autoFocus={autoFocus}
          aria-label={label}
          aria-invalid={problem !== undefined}
          disabled={disabled}
          placeholder={placeholder}
          value={text}
          onChange={(event) => {
            setPending(event.target.value);
          }}
          onBlur={(event) => {
            commit(event.currentTarget, event.relatedTarget as Node | null);
          }}
          onKeyDown={(event) => {
            if (entersBy(event)) {
              commit(event.currentTarget, null);
            } else if (leavesBy(event)) {
              setPending(undefined);
              onAbandon?.(event.currentTarget, null);
            }
          }}
        />
        {trailing}
      </div>
      {problem !== undefined ? (
        <FieldError>{problem}</FieldError>
      ) : uncommitted ? (
        <p className="mac-field-note" role="status">
          未反映 — Return を押してください。
        </p>
      ) : null}
    </div>
  );
}

/**
 * Several lines of text: a prompt, a message.
 *
 * Return is a newline here, because the value is prose and a person writing the
 * second line of it has not finished. So it commits when it is left, the way a
 * Mac text area does, by Escape too, which is the window's: one key press takes
 * back a word, not a page of prose.
 */
export function TextArea({
  label,
  value,
  placeholder,
  rows = 8,
  onCommit,
}: {
  readonly label: string;
  readonly value: string;
  readonly placeholder?: string;
  readonly rows?: number;
  readonly onCommit: (next: string) => void;
}) {
  const [pending, setPending] = useState<string>();
  const text = pending ?? value;
  const commit = (): boolean => {
    if (pending === undefined) return true;
    setPending(undefined);
    if (pending !== value) onCommit(pending);
    return true;
  };
  useTyped(pending !== undefined && pending !== value, commit);

  return (
    <div className="sf-stack">
      <textarea
        className="mac-field sf-textarea sf-mono-field"
        aria-label={label}
        placeholder={placeholder}
        rows={rows}
        value={text}
        onChange={(event) => {
          setPending(event.target.value);
        }}
        onBlur={commit}
      />
    </div>
  );
}

/**
 * A number, typed rather than stepped: 13 is "1" and then "3", and a control
 * that applied each digit would ask DevHub to accept a font size of 1.
 */
export function NumberField({
  label,
  value,
  schema,
  unit,
  mono,
  disabled,
  problem,
  onCommit,
}: {
  readonly label: string;
  readonly value: number;
  readonly schema: NumberSchema;
  readonly unit?: string;
  readonly mono?: boolean;
  readonly disabled?: boolean;
  /**
   * Why the text typed is not a value; absent: that it is not what `schema`
   * takes.
   */
  readonly problem?: (typed: string) => string | undefined;
  readonly onCommit: (next: number) => void;
}) {
  const notTaken = (typed: string): string | undefined =>
    checkValue(schema, numberTyped(typed)).kind === "refused"
      ? joined(label, "は", describeSchema(schema), "です。")
      : undefined;
  return (
    <TextField
      label={label}
      value={String(value)}
      narrow
      mono={mono}
      disabled={disabled}
      validate={problem ?? notTaken}
      onCommit={(next) => {
        onCommit(numberTyped(next));
      }}
      trailing={unit ? <span className="mac-caption">{unit}</span> : undefined}
    />
  );
}

interface RowKeys {
  readonly says: readonly string[];
  readonly keys: readonly number[];
}

/**
 * A key for each row of a list whose entries have none, which stays with its
 * entry as others are taken out or moved: what is typed in a row and not
 * committed is of that entry, not of the place. `moved` says what a change of
 * the list's own did, by which row each now was; what came from elsewhere is
 * matched by what the rows say, and a row that says something new is the one
 * that was in its place.
 */
function useRowKeys(says: readonly string[]) {
  const next = useRef(0);
  const had = useRef<RowKeys>({ says: [], keys: [] });
  const was = had.current;
  if (
    says.length !== was.says.length ||
    says.some((s, i) => s !== was.says[i])
  ) {
    const left = new Set(was.keys.keys());
    const from = (at: number | undefined) =>
      at !== undefined && left.delete(at) ? was.keys[at] : undefined;
    const same = says.map((s, i) => (was.says[i] === s ? from(i) : undefined));
    const found = says.map(
      (s, i) => same[i] ?? from([...left].find((at) => was.says[at] === s)),
    );
    had.current = {
      says,
      keys: found.map((key, i) => key ?? from(i) ?? (next.current += 1)),
    };
  }
  return {
    keys: had.current.keys,
    moved: (rows: readonly number[]) => {
      const { says: said, keys } = had.current;
      had.current = {
        says: rows.map((at) => said[at]!),
        keys: rows.map((at) => keys[at]!),
      };
    },
  };
}

export interface EntryField<T> {
  readonly key: string;
  /** `index`: one past the last is the one being added. */
  readonly label: (entry: T, index: number) => string;
  readonly text: (entry: T) => string;
  readonly typed: (entry: T, typed: string) => T;
  readonly placeholder?: string;
  readonly mono?: boolean;
  /** An entry is one without it. */
  readonly mayBeEmpty?: boolean;
}

/**
 * A list a person adds to and removes from, a row for each entry with a field
 * for each thing the entry says: an argument, a variable's name and value, a
 * timer's name and interval.
 */
export function EntryList<T>({
  label,
  addLabel,
  empty,
  removeLabel,
  ordered = false,
  values,
  blank,
  fields,
  problem,
  onChange,
}: {
  readonly label: string;
  readonly addLabel: string;
  /** What is said while there is none; how to add one follows it. */
  readonly empty: string;
  readonly removeLabel: (entry: T, index: number) => string;
  /** Its order is meaning (a command's arguments): the rows move. */
  readonly ordered?: boolean;
  readonly values: readonly T[];
  readonly blank: T;
  readonly fields: readonly EntryField<T>[];
  /** `index` one past the last is a new entry; `key` is the field typed in. */
  readonly problem?: (
    next: T,
    index: number,
    key: string,
  ) => string | undefined;
  readonly onChange: (values: readonly T[]) => void;
}) {
  // The row being added is a row, not a value: a list with a blank entry is a
  // save DevHub refuses, arriving before anybody has typed a character. The row
  // joins the list once each field that must say something does, and it is the
  // same row then: the keys stay in it.
  const [adding, drawAdding] = useState<T>();
  const held = useRef(adding);
  const setAdding = (next: T | undefined) => {
    held.current = next;
    drawAdding(next);
  };
  const rows = adding === undefined ? values : [...values, adding];
  const { keys, moved } = useRowKeys(
    rows.map((entry) => JSON.stringify(fields.map(({ text }) => text(entry)))),
  );
  const rearrange = (places: readonly number[]) => {
    moved(adding === undefined ? places : [...places, values.length]);
    onChange(places.map((at) => values[at]!));
  };
  const saysNothing = (entry: T) =>
    fields.every((field) => field.text(entry) === "");
  // One that says only a part of what it must is no entry yet.
  useTyped(
    adding !== undefined,
    () => held.current === undefined || saysNothing(held.current),
  );

  const commit = (index: number, next: T) => {
    if (index < values.length) {
      onChange(withEntryAt(values, index, next));
      return;
    }
    const whole = fields.every(
      (field) => field.mayBeEmpty === true || field.text(next) !== "",
    );
    setAdding(whole ? undefined : next);
    if (whole) onChange([...values, next]);
  };

  return (
    <div className="sf-tokens" aria-label={label}>
      {rows.map((entry, index) => {
        const isAdded = index === values.length;
        return (
          <div
            className={`sf-token${fields.length > 1 ? " sf-token-pair" : ""}`}
            key={keys[index]}
          >
            {fields.map((field, at) => (
              <TextField
                key={field.key}
                label={field.label(entry, index)}
                value={field.text(entry)}
                autoFocus={isAdded && at === 0}
                placeholder={field.placeholder}
                mono={field.mono}
                validate={(typed) =>
                  problem?.(field.typed(entry, typed), index, field.key)
                }
                onCommit={(typed) => {
                  commit(index, field.typed(entry, typed));
                }}
                onAbandon={(from, to) => {
                  // From one field of the row to another it is still being
                  // added.
                  if (
                    isAdded &&
                    saysNothing(entry) &&
                    from.closest(".sf-token")?.contains(to) !== true
                  )
                    setAdding(undefined);
                }}
              />
            ))}
            {ordered ? (
              <IconButton
                label={`${fields[0]!.label(entry, index)} を上に移動`}
                disabled={index === 0 || isAdded}
                onPress={() => {
                  const places = [...values.keys()];
                  places.splice(index - 1, 2, index, index - 1);
                  rearrange(places);
                }}
              >
                <ChevronUpGlyph />
              </IconButton>
            ) : null}
            <IconButton
              label={removeLabel(entry, index)}
              onPress={() => {
                if (isAdded) setAdding(undefined);
                else rearrange([...values.keys()].filter((at) => at !== index));
              }}
            >
              <MinusGlyph />
            </IconButton>
          </div>
        );
      })}
      {rows.length === 0 ? <EmptyLine>{empty}</EmptyLine> : null}
      {adding === undefined ? (
        <button
          type="button"
          className="mac-button sf-token-add"
          data-kind="quiet"
          onClick={() => {
            setAdding(blank);
          }}
        >
          {addLabel}
        </button>
      ) : null}
    </div>
  );
}

export function TokenList({
  label,
  addLabel,
  values,
  placeholder,
  validate,
  onChange,
}: {
  readonly label: string;
  readonly addLabel: string;
  readonly values: readonly string[];
  readonly placeholder?: string;
  /** `index`: one past the last is a new one. */
  readonly validate?: (next: string, index: number) => string | undefined;
  readonly onChange: (values: readonly string[]) => void;
}) {
  const named = (index: number) =>
    index === values.length
      ? `${label}（追加）`
      : `${label} ${String(index + 1)}`;
  return (
    <EntryList
      label={label}
      addLabel={addLabel}
      empty={`${label}${/[!-~]$/u.test(label) ? " " : ""}はまだない。`}
      removeLabel={(_, index) => `${named(index)} を削除`}
      ordered
      values={values}
      blank=""
      fields={[
        {
          key: "",
          label: (_, index) => named(index),
          text: (entry) => entry,
          typed: (_, typed) => typed,
          placeholder,
        },
      ]}
      problem={validate}
      onChange={onChange}
    />
  );
}

/** `docs/design-language.md`, "Settings". */
export function EmptyLine({ children }: { readonly children: string }) {
  return <p className="sf-empty-line">{children}</p>;
}

export function ChevronUpGlyph() {
  return (
    <svg
      viewBox="0 0 16 16"
      aria-hidden="true"
      focusable="false"
      className="sf-glyph"
    >
      {CHEVRON_SIGN.up}
    </svg>
  );
}

export function ChevronDownGlyph() {
  return (
    <svg
      viewBox="0 0 16 16"
      aria-hidden="true"
      focusable="false"
      className="sf-glyph"
    >
      {CHEVRON_SIGN.down}
    </svg>
  );
}

export function MinusGlyph() {
  return (
    <svg
      viewBox="0 0 16 16"
      aria-hidden="true"
      focusable="false"
      className="sf-glyph"
    >
      <path d="M4 8h8" />
    </svg>
  );
}

export function PlusGlyph() {
  return (
    <svg
      viewBox="0 0 16 16"
      aria-hidden="true"
      focusable="false"
      className="sf-glyph"
    >
      {PLUS_SIGN}
    </svg>
  );
}

const TO_DEFAULTS = "デフォルトに戻す";
const RESET_SETTINGS = "devhub:reset-settings";

/**
 * What the person is told before an answer that takes something out of the
 * file.
 */
export type Loss = Pick<ConfigDiagnostic, "loosens" | "goes">;

export function losesAnything({ loosens = [], goes = [] }: Loss): boolean {
  return loosens.length > 0 || goes.length > 0;
}

export function LossNote({ loosens = [], goes = [] }: Loss) {
  return (
    <>
      {[
        {
          says: "次の許可は、今より広くなります（今の値 → 変わったあとの値）。",
          lines: loosens,
        },
        {
          says: `${SETTINGS_FILE_NAME} に書いた次の内容は、なくなります。`,
          lines: goes,
        },
      ].map(({ says, lines }) =>
        lines.length === 0 ? null : (
          <div key={says} className="sf-loss">
            <p>{says}</p>
            <ul>
              {lines.map((line) => (
                <li key={line}>
                  <code>{line}</code>
                </li>
              ))}
            </ul>
          </div>
        ),
      )}
    </>
  );
}

export interface ShownSettingsPage {
  readonly name: string;
  /** How many of its rows show each setting, by its key in the file. */
  readonly settings: Map<string, number>;
  readonly takes: (rows: ResetRows) => Loss & {
    /** The entries of the file DevHub runs without that go, by their keys. */
    readonly deletes: readonly string[];
  };
  readonly reset: (rows: ResetRows) => void;
}

/** Absent among the rows a search found, and while there is nothing to reset. */
export const PageShown = createContext<ShownSettingsPage | undefined>(
  undefined,
);

/**
 * The setting `key` of the file is shown here, by the page or a row of it: a
 * reset of the page takes it. The page's list of them is what is drawn, so no
 * second one can say otherwise.
 */
export function useSettingShown(key: string | undefined): void {
  const settings = useContext(PageShown)?.settings;
  useEffect(() => {
    if (settings === undefined || key === undefined) return;
    settings.set(key, (settings.get(key) ?? 0) + 1);
    return () => {
      const left = settings.get(key)! - 1;
      if (left === 0) settings.delete(key);
      else settings.set(key, left);
    };
  }, [settings, key]);
}

/**
 * "Put this screen back to its defaults" (`ConfigStore.resetRows`), one
 * component because the sections must not be allowed to disagree about what
 * resetting means.
 *
 * It is quiet, at the top of the screen, and not a button in the column of
 * settings: a reset is not something a person came here to do, it is the way
 * back when they have done something they regret, and the one control in the
 * window that can throw work away must not look like the one that turns the
 * login shell on.
 *
 * It asks first: undoing a reset means retyping whatever was in the file. The
 * question names what goes that DevHub does not use, what the person loses, and
 * what is then allowed that is not now (`Loss`).
 */
export function ResetLink({
  keeps = "",
}: {
  /**
   * What the page shows and a reset leaves as it is, and how it is changed: a
   * sentence.
   */
  readonly keeps?: string;
}) {
  /** The settings shown as it was pressed. */
  const [asking, setAsking] = useState<ResetRows>();
  const page = useContext(PageShown);
  if (page === undefined) return null;
  const { deletes = [], ...loss } =
    asking === undefined ? {} : page.takes(asking);
  return (
    <>
      <button
        type="button"
        className="mac-button"
        data-kind="quiet"
        data-size="small"
        aria-label={`「${page.name}」の設定を${TO_DEFAULTS}`}
        onClick={() => {
          setAsking([...page.settings.keys()]);
        }}
      >
        {TO_DEFAULTS}
      </button>
      {asking !== undefined ? (
        <Dialog
          title={`「${page.name}」の設定をデフォルトに戻しますか？`}
          question={`このページにある設定が、すべて DevHub のデフォルトになります。今の値は元に戻せません。${keeps}${
            deletes.length === 0
              ? ""
              : `DevHub が使っていない ${deletes.join("、")} もファイルから削除します。`
          }`}
          {...(losesAnything(loss)
            ? { size: "wide" as const, note: <LossNote {...loss} /> }
            : {})}
          cancel={{ label: "この設定のままにする" }}
          answers={{
            destructive: { id: RESET_SETTINGS, label: TO_DEFAULTS },
          }}
          onChoose={() => {
            setAsking(undefined);
            page.reset(asking);
          }}
          onCancel={() => {
            setAsking(undefined);
          }}
        />
      ) : null}
    </>
  );
}
