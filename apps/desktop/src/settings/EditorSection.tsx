/**
 * The Editor's settings, a control for each `[editor]` takes.
 */

import { Fragment, useState } from "react";
import type { Config } from "../model/config";
import { putAt, setTo } from "../model/settingsChange";
import {
  FILE_SETTINGS,
  fileName,
  LANGUAGE_FILE_SETTINGS,
} from "../model/editorSettings";
import {
  KNOWN_LANGUAGE_SERVERS,
  knownServerFor,
  serverTable,
} from "../model/knownLanguageServers";
import { checkValue, describeSchema } from "../model/schema";
import { joined } from "../model/japaneseSpacing";
import {
  type SettingValue,
  LANGUAGE_ID,
  type SettingDeclaration,
} from "../model/settingLayers";
import { SettingRow, type ApplyEdits } from "./SettingRow";
import {
  EmptyLine,
  Form,
  Group,
  ResetLink,
  useSettingShown,
  Row,
  rowName,
  TextField,
} from "./controls";

const ADDABLE_SERVERS = "追加できる言語サーバー";

/** The row that adds the server of a language, for `:lsp add` to go to. */
export function addServerRow(language: string): string | undefined {
  const known = knownServerFor(language);
  return known === undefined ? undefined : rowName(ADDABLE_SERVERS, known.name);
}

/**
 * The Editor's settings and its language servers, as `settings.toml` has
 * them. A server's table is edited in the file (a shell command line does
 * not become a form); what the window does is show it, and write the table
 * of a common one (`model/knownLanguageServers.ts`).
 */
export function EditorSection({
  config,
  change,
}: {
  readonly config: Config;
  readonly change: ApplyEdits;
}) {
  useSettingShown("editor");
  const servers = Object.entries(config.editor.language_servers);
  const addable = KNOWN_LANGUAGE_SERVERS.filter(
    (known) =>
      !servers.some(
        ([name, server]) =>
          name === known.name || server.package === known.name,
      ),
  );
  const values = config.editor.settings;
  const set = (key: string, value: SettingValue) => {
    const declared = FILE_SETTINGS.find((one) => one.key === key);
    // The default is no value: the key leaves the file.
    change([
      putAt(
        ["editor", "settings", key],
        value === declared?.default ? undefined : value,
      ),
    ]);
  };
  const languages = config.editor.languages;
  const [adding, setAdding] = useState(false);
  // A language's value equal to the global one is no value: the key
  // leaves its section, and the global one shows through.
  const setFor = (language: string, key: string, value: SettingValue) => {
    const declared = FILE_SETTINGS.find((one) => one.key === key);
    change([
      putAt(
        ["editor", "languages", language, key],
        value === (values[key] ?? declared?.default) ? undefined : value,
      ),
    ]);
  };
  return (
    <Form reset={<ResetLink />}>
      <Group
        heading="設定"
        note="エディタの :set で変えられるのはこの実行のあいだだけで、:set --persist はここと同じ書き込みをする。"
      >
        {FILE_SETTINGS.map((setting) => (
          <EditorSettingRow
            key={setting.key}
            setting={setting}
            value={values[setting.key]}
            onChange={(value) => {
              set(setting.key, value);
            }}
          />
        ))}
      </Group>
      {Object.entries(languages).map(([language, own]) => (
        <Group
          key={language}
          heading={`言語: ${language}`}
          note={`${language} のバッファでは、ここにある値が上の設定より優先される（:setlanguage --persist はここに書く）。`}
        >
          {LANGUAGE_FILE_SETTINGS.map((setting) => (
            <EditorSettingRow
              key={setting.key}
              setting={setting}
              value={own[setting.key]}
              fallback={values[setting.key]}
              onChange={(value) => {
                setFor(language, setting.key, value);
              }}
            />
          ))}
        </Group>
      ))}
      <Group
        heading="言語ごとの設定"
        note="言語 ID（Monaco の editor.language、例: go, markdown, gitcommit）ごとに、上の設定の一部を変える。"
      >
        {adding ? (
          <Row label="言語 ID">
            <TextField
              label="言語 ID"
              value=""
              placeholder="go"
              mono
              autoFocus
              validate={(next) =>
                !LANGUAGE_ID.test(next.trim())
                  ? "言語 ID は英数字と _ + - だけ"
                  : Object.hasOwn(languages, next.trim())
                    ? `${next.trim()} はもうある`
                    : undefined
              }
              onCommit={(next) => {
                setAdding(false);
                change([setTo(["editor", "languages", next.trim()], {})]);
              }}
              onAbandon={() => {
                setAdding(false);
              }}
            />
          </Row>
        ) : (
          <Row label="言語を追加">
            <button
              type="button"
              className="mac-button"
              onClick={() => {
                setAdding(true);
              }}
            >
              追加…
            </button>
          </Row>
        )}
      </Group>
      <Group
        heading="言語サーバー"
        note="補完、診断、定義へのジャンプは言語サーバーが行う。くわしい設定は settings.toml の [editor.language_servers.<名前>] で。変更はすぐに反映する。"
      >
        {servers.length === 0 ? (
          <EmptyLine>まだひとつもない。下から追加できる。</EmptyLine>
        ) : (
          servers.map(([name, server]) => (
            <Row
              key={name}
              label={name}
              help={`言語: ${server.languages.join(", ")}。${
                server.root_markers.length === 0
                  ? ""
                  : ` ルート: 最も近い ${server.root_markers.join(", ")}${server.root_required ? "（必須）" : ""}。`
              }${
                server.disable.length === 0
                  ? ""
                  : ` オフ: ${server.disable.join(", ")}。`
              }`}
            >
              <code className="sf-command">
                {server.command.map((token, at) => (
                  <Fragment key={`${String(at)} ${token}`}>
                    {at === 0 ? null : " "}
                    <span className="sf-command-token" title={token}>
                      {token}
                    </span>
                  </Fragment>
                ))}
              </code>
              {server.package === undefined ? null : (
                <span className="mac-caption">
                  {server.command.length === 0 ? "" : " "}
                  {`mason-registry から: ${server.package}${server.version === undefined ? "" : ` ${server.version}`}`}
                </span>
              )}
            </Row>
          ))
        )}
      </Group>
      {addable.length === 0 ? null : (
        <Group
          heading={ADDABLE_SERVERS}
          note="追加すると settings.toml に書き、その言語のファイルを開いたときに DevHub が mason-registry からダウンロードして動かす。"
        >
          {addable.map((known) => (
            <Row
              key={known.name}
              label={known.name}
              help={`言語: ${known.languages.join(", ")}。${known.needs ?? ""}`}
            >
              <button
                type="button"
                className="mac-button"
                aria-label={`${known.name} を追加`}
                onClick={() => {
                  change([
                    setTo(
                      ["editor", "language_servers", known.name],
                      serverTable(known),
                    ),
                  ]);
                }}
              >
                追加
              </button>
            </Row>
          ))}
        </Group>
      )}
    </Form>
  );
}

/** One Editor setting's row: its name in the file, and its words. */
function EditorSettingRow({
  setting,
  value,
  fallback,
  onChange,
}: {
  readonly setting: SettingDeclaration;
  readonly value: SettingValue | undefined;
  /** What shows without a value: the global one, for a language's row. */
  readonly fallback?: SettingValue;
  readonly onChange: (next: SettingValue) => void;
}) {
  const { schema } = setting;
  const label = fileName(setting.key);
  return (
    <SettingRow
      schema={schema}
      words={{ label, help: setting.description, mono: true }}
      value={value ?? fallback ?? setting.default}
      problem={(typed) => {
        if (schema.type === "number" && typed.trim() === "")
          return `${label}: ${joined(describeSchema(schema), "を入力してください")}`;
        const checked = checkValue(
          schema,
          schema.type === "number" ? Number(typed.trim()) : typed,
        );
        return "error" in checked ? `${label}: ${checked.error}` : undefined;
      }}
      onChange={onChange}
    />
  );
}
