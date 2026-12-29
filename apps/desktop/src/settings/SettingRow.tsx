/**
 * One setting's row, from its declaration: a switch for a boolean, a popup
 * for an enumeration, a field for a number or a string, a field for each
 * entry of a list whose row says how one is added. The one row for
 * DevHub's settings (`model/configTables/`) and the Editor's
 * (`model/editorSettings.ts`).
 *
 * Any other list or object is shown as its JSON and set in the file, not by
 * a form.
 */

import { SETTINGS_FILE_NAME } from "../model/workspaceSettings";
import { splitList } from "../model/argumentWords";
import type { Config } from "../model/config";
import type { SettingValue } from "../model/settingLayers";
import type { ReactNode } from "react";
import { isStructured, shown, type Schema } from "../model/schema";
import {
  settledSetting,
  type ConfigSetting,
  type ConfigTable,
  type TableKeys,
  type SettingRowWords,
  type TableValues,
} from "../model/configTables/declare";
import {
  NumberField,
  Popup,
  Row,
  SwitchRow,
  TextField,
  TokenList,
  WideRow,
} from "./controls";
import { diagnosticReason } from "../model/diagnosticReason";
import { listEdits, putAt, type SettingsEdit } from "../model/settingsChange";
import { withEntryAt } from "./rules";

/** A screen says what it changes, all of it taken or none. */
export type ApplyEdits = (edits: readonly SettingsEdit[]) => void;

/** What a part of the settings is drawn from: the settings in effect, and how it changes them. */
export interface SettingsPartProps {
  readonly config: Config;
  readonly change: ApplyEdits;
}

/** A setting whose declaration gives it a row. */
type RowSetting = Required<Pick<ConfigSetting, "schema" | "row">>;

/** What is under the label of a setting's row: its `help`, and how a list written in one field is. */
export function helpOf({ schema, row }: RowSetting): string | undefined {
  return schema.type === "list" && row.add === undefined
    ? `カンマ区切り。${row.help ?? ""}`
    : row.help;
}

export function SettingRow({
  setting,
  schema,
  words,
  value,
  help = words.help,
  disabled,
  placeholder,
  problem,
  wide,
  onChange,
  onEntries,
}: {
  /** Its key in the file, where the page's reset is of its rows (`useSettingShown`). */
  readonly setting?: string;
  readonly schema: Schema;
  readonly words: SettingRowWords;
  readonly value: unknown;
  /** What is under the label; absent: the words' own. */
  readonly help?: ReactNode;
  readonly disabled?: boolean;
  /** What an empty text field shows. */
  readonly placeholder?: string;
  /** Why the text typed in the field (a list's: that of the entry at `index`) is not a value; absent: the field's own words. */
  readonly problem?: (typed: string, index?: number) => string | undefined;
  /** A list with a field for each entry is under its group's heading alone, across both columns. */
  readonly wide?: boolean;
  readonly onChange: (next: SettingValue) => void;
  /** Takes the entries of a list with a field for each. */
  readonly onEntries?: (next: readonly string[]) => void;
}) {
  const { label, name = label, mono } = words;
  const row = (control: ReactNode) => (
    <Row label={label} named={name} help={help} setting={setting}>
      {control}
    </Row>
  );
  switch (schema.type) {
    case "boolean":
      return (
        <SwitchRow
          label={label}
          help={help}
          setting={setting}
          checked={value === true}
          disabled={disabled}
          onChange={onChange}
        />
      );
    case "enum":
      return row(
        <Popup
          label={name}
          value={String(value)}
          options={
            words.values === undefined
              ? schema.values.map(
                  (one) =>
                    [
                      String(one),
                      one === "" ? "（なし）" : String(one),
                    ] as const,
                )
              : Object.entries(words.values)
          }
          onChange={(next) => {
            onChange(schema.values.find((one) => String(one) === next)!);
          }}
        />,
      );
    case "number":
      return row(
        <NumberField
          label={name}
          value={value as number}
          schema={{
            ...schema,
            ...(words.least === undefined ? {} : { minimum: words.least }),
            ...(words.most === undefined ? {} : { maximum: words.most }),
          }}
          unit={words.unit}
          mono={mono}
          disabled={disabled}
          problem={problem}
          onCommit={onChange}
        />,
      );
    case "string":
    case "words":
      return row(
        <TextField
          label={name}
          value={String(value)}
          placeholder={placeholder}
          mono={mono}
          narrow={words.narrow}
          disabled={disabled}
          validate={problem}
          onCommit={onChange}
        />,
      );
    default:
      if (words.add !== undefined && onEntries !== undefined) {
        const list = (
          <TokenList
            label={name}
            addLabel={words.add}
            values={value as readonly string[]}
            placeholder={placeholder}
            validate={problem}
            onChange={onEntries}
          />
        );
        return wide ? <WideRow>{list}</WideRow> : row(list);
      }
      return (
        <Row
          label={label}
          setting={setting}
          help={`${words.help ?? ""}${isStructured(schema) ? ` ${SETTINGS_FILE_NAME} で設定する。` : ""}`}
        >
          <code className="sf-command">{shown(value)}</code>
        </Row>
      );
  }
}

/** The settings of `T` whose declaration has a row. */
type RowKey<T extends Pick<TableKeys, "keys">> = {
  [K in keyof T["keys"]]: T["keys"][K] extends RowSetting ? K : never;
}[keyof T["keys"]];

/** The text of what is typed in a setting's field, without what is not part of it. */
function typedText({ row }: ConfigSetting, typed: string): string {
  return row?.trimmed === true ? typed.trim() : typed;
}

/**
 * What the text typed in the field of `setting` is as its value: a list's
 * entries are divided by commas, and an empty field is the setting unset where
 * it may be, or its default where the row says so (`emptyAtDefault`).
 */
function typedValue(setting: ConfigSetting, typed: string): unknown {
  const text = typedText(setting, typed);
  if (setting.row?.emptyAtDefault === true && text === "")
    return setting.default;
  switch (setting.schema.type) {
    case "number":
      return Number(text);
    case "list":
      return splitList(text);
    default:
      return text === "" && setting.default === undefined ? undefined : text;
  }
}

/**
 * Why `value`, read from the text typed, is not a value of `setting`: the
 * row's own sentence, else what a refused save says (`diagnosticReason`).
 */
function valueProblem(
  setting: ConfigSetting,
  value: unknown,
  typed: string,
): string | undefined {
  const read = settledSetting(setting, value);
  return "refusal" in read
    ? (setting.row?.refused?.(typedText(setting, typed)) ??
        diagnosticReason(read.refusal))
    : undefined;
}

/** Why the text typed in the field of `setting` is not a value of it. */
export function textProblem(
  setting: ConfigSetting,
  typed: string,
): string | undefined {
  return valueProblem(setting, typedValue(setting, typed), typed);
}

/** The field of a list, and of a setting whose field may be empty, is a text's. */
const TEXT: Schema = { type: "string" };

/** A value as the text of its one field: a list's entries are divided by commas. */
function fieldText(value: unknown): string {
  return Array.isArray(value) ? value.join(", ") : String(value ?? "");
}

/** What a row says of the moment, which its declaration cannot. */
type RowState = Partial<
  Pick<Parameters<typeof SettingRow>[0], "help" | "placeholder" | "disabled">
>;

/** The rows of `table`'s settings over its values in `config`, each by its key; `within`: the table `config` is, in the file. */
export function settingRows<
  const T extends ConfigTable,
  C extends { readonly [K in T["name"]]: TableValues<T> },
>(table: T, config: C, change: ApplyEdits, within?: string) {
  const values = config[table.name as T["name"]] as Readonly<
    Record<string, unknown>
  >;
  const at = [...(within === undefined ? [] : [within]), table.name];
  return (
    key: RowKey<T> & string,
    { help, placeholder, disabled }: RowState = {},
  ) => {
    const setting = table.keys[key] as ConfigSetting;
    const { schema, row } = setting;
    if (row === undefined) throw new Error(`${table.name}.${key} has no row`);
    const value = values[key];
    // Each entry has a field, or the list one of its own.
    const entries =
      row.add === undefined ? undefined : (value as readonly string[]);
    // What is one field of text whatever the value is.
    const asText =
      row.emptyAtDefault === true ||
      (schema.type === "list" && entries === undefined);
    const text = fieldText(value);
    const shown =
      entries ??
      (!asText
        ? (value ?? "")
        : row.emptyAtDefault === true && text === fieldText(setting.default)
          ? ""
          : text);
    const empty =
      placeholder ??
      row.placeholder ??
      (asText ? fieldText(setting.default) : setting.default);
    const take = (next: unknown) => {
      const read = settledSetting(setting, next);
      // Its control offers, and lets through, only what the setting takes.
      if ("refusal" in read)
        throw new Error(
          `${table.name}.${key} does not take ${JSON.stringify(next)}`,
        );
      change(
        entries === undefined
          ? [putAt([...at, key], read.value)]
          : listEdits([...at, key], entries, read.value as typeof entries),
      );
    };
    return (
      <SettingRow
        key={key}
        setting={[...at, key].join(".")}
        schema={asText ? TEXT : schema}
        words={row}
        value={shown}
        help={help ?? helpOf({ schema, row })}
        disabled={disabled}
        placeholder={typeof empty === "string" ? empty : undefined}
        problem={
          schema.type === "number" && !asText && row.refused === undefined
            ? undefined
            : (typed, index) =>
                entries === undefined || index === undefined
                  ? textProblem(setting, typed)
                  : valueProblem(
                      setting,
                      withEntryAt(entries, index, typedText(setting, typed)),
                      typed,
                    )
        }
        onChange={(next) => {
          take(typeof next === "string" ? typedValue(setting, next) : next);
        }}
        onEntries={(next) => {
          take(next.map((one) => typedText(setting, one)));
        }}
      />
    );
  };
}

/** What the page says of an entry's row, which its declaration cannot. */
interface EntryRowState<E> extends Omit<RowState, "disabled"> {
  /** In place of the declaration's: what the control is called, for a key that is another thing in this entry. */
  readonly name?: string;
  readonly wide?: true;
  /** The entry with `next` in the field, where more than the key's own value follows from it. */
  readonly to?: (next: string) => E;
}

/**
 * The rows of one entry of a collection (a profile, a source, an action), each
 * by its key among `keys`. `problem`: why the entry cannot be `next`.
 */
export function entryRows<
  const K extends TableKeys["keys"],
  E extends { readonly [key in RowKey<{ readonly keys: K }>]?: unknown },
>(
  keys: K,
  entry: E,
  replace: (next: E) => void,
  problem: (next: E) => string | undefined,
) {
  return (
    key: RowKey<{ readonly keys: K }> & string,
    { help, placeholder, name, wide, to }: EntryRowState<E> = {},
  ) => {
    const setting = keys[key] as ConfigSetting;
    const { schema, row: words } = setting;
    if (words === undefined) throw new Error(`${key} has no row`);
    const row = name === undefined ? words : { ...words, name };
    const value = (entry as Readonly<Record<string, unknown>>)[key];
    const holding = (next: unknown): E => ({ ...entry, [key]: next });
    const typed = (text: string): E => {
      if (to !== undefined) return to(text);
      // Nothing typed is the key unset, where it may be.
      return setting.required !== true && text.trim() === ""
        ? holding(undefined)
        : holding(setting.kept?.(text) ?? text);
    };
    const entries = value as readonly string[];
    return (
      <SettingRow
        key={key}
        schema={schema}
        words={row}
        value={value ?? ""}
        help={help}
        placeholder={placeholder ?? row.placeholder}
        wide={wide}
        problem={
          schema.type === "number"
            ? undefined
            : (text, index) =>
                problem(
                  index === undefined
                    ? typed(text)
                    : holding(withEntryAt(entries, index, text)),
                )
        }
        onChange={(next) => {
          replace(typeof next === "string" ? typed(next) : holding(next));
        }}
        onEntries={(next) => {
          replace(holding(next));
        }}
      />
    );
  };
}
