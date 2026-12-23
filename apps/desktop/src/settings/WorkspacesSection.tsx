/**
 * Where the workspace picker looks: a collection of sources.
 */

import type { Config } from "../model/config";
import { DEPTHS, SOURCE_KEYS } from "../model/configTables/sourceKeys";
import {
  newSource,
  WORKSPACE_SOURCES,
  type FilesystemSource,
  type WorkspaceSource,
} from "../model/configTables/workspaceSources";
import {
  type CollectionEntry,
  Collection,
  freeName,
  useEntries,
} from "./Collection";
import { entryRows, type ApplyEdits } from "./SettingRow";
import {
  Group,
  NumberField,
  Popup,
  ResetLink,
  useSettingShown,
  Row,
  TextField,
} from "./controls";
import {
  choiceOf,
  entryProblem,
  workspaceKindsOf,
  MATCH_CHOICES,
  type MatchChoice,
} from "./rules";

function FolderGlyph() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true" focusable="false">
      <path d="M1.8 4.4a1.1 1.1 0 0 1 1.1-1.1h2.9l1.4 1.6h5.1a1.1 1.1 0 0 1 1.1 1.1v5.6a1.1 1.1 0 0 1-1.1 1.1H2.9a1.1 1.1 0 0 1-1.1-1.1z" />
    </svg>
  );
}

function CommandGlyph() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true" focusable="false">
      <rect x="1.8" y="2.8" width="12.4" height="10.4" rx="1.6" />
      <path d="M4.6 6.4 6.6 8.4l-2 2M8.6 10.6h3" />
    </svg>
  );
}

export function WorkspacesSection({
  config,
  change,
}: {
  readonly config: Config;
  readonly change: ApplyEdits;
}) {
  useSettingShown("workspace_sources");
  const sources = config.workspace_sources;
  const {
    selected,
    form,
    select,
    entry: source,
    replace,
    insert,
    remove,
  } = useEntries("workspace_sources", sources, change);
  /** Why the selected source cannot be `next`. */
  const problem = (next: WorkspaceSource) =>
    entryProblem(WORKSPACE_SOURCES, sources, selected ?? 0, next, "ソース");

  const row =
    source &&
    entryRows<typeof SOURCE_KEYS, WorkspaceSource>(
      SOURCE_KEYS,
      source,
      replace,
      problem,
    );

  return (
    <Collection
      label="ワークスペースのソース"
      entries={sources.map((item) => ({
        key: item.id,
        title: item.id,
        ...sourceAbout(item),
        glyph: item.type === "command" ? <CommandGlyph /> : <FolderGlyph />,
      }))}
      selected={selected}
      form={form}
      onSelect={select}
      addLabel="ソースを追加"
      onAdd={() => {
        insert(
          sources.length,
          newSource(
            "filesystem",
            freeName(
              "source-",
              sources.map((item) => item.id),
            ),
          ),
        );
      }}
      removeLabel="ソースを削除"
      onRemove={remove}
      reset={<ResetLink />}
      empty={{
        title: "ワークスペースのソースがありません",
        message: "ワークスペースピッカーが探す場所を追加する。",
      }}
    >
      {source && row ? (
        <>
          <Group heading="ソース">
            {row("id")}
            {row("type", {
              to: (type) =>
                newSource(type as WorkspaceSource["type"], source.id),
            })}
          </Group>

          {source.type === "filesystem" ? (
            <>
              <Group heading="探す場所">
                {row("path")}
                <DepthRow
                  source={source}
                  problem={problem}
                  onChange={replace}
                />
                <Row label={SOURCE_KEYS.kinds.row.label}>
                  <Popup<MatchChoice>
                    label={SOURCE_KEYS.kinds.row.name}
                    value={choiceOf(source.kinds)}
                    options={MATCH_CHOICES}
                    onChange={(choice) => {
                      replace({ ...source, kinds: workspaceKindsOf(choice) });
                    }}
                  />
                </Row>
                {row("include_hidden")}
              </Group>

              <Group heading="除外">
                {row("exclude_names", { wide: true })}
              </Group>
            </>
          ) : source.type === "date" ? (
            <Group
              heading="探す場所"
              note="YYYY、YY、MM、DD、MMDD、HH、mm、ss が日時になる。[ ] 内はそのまま。"
            >
              {row("path", {
                name: "日付付きワークスペースのパス",
                placeholder: "~/workspace/daily/YYYY/MMDD",
              })}
              {row("create_if_missing")}
            </Group>
          ) : (
            <>
              <Group heading="コマンド" note="シェルを通さずに実行する。">
                {row("command", { wide: true })}
              </Group>
              <Group heading="制限">{row("timeout_ms")}</Group>
            </>
          )}
        </>
      ) : null}
    </Collection>
  );
}

/**
 * What a source's row says under its name: the thing it is about.
 *
 * A path for the two kinds that name one, and the command line for the kind
 * that runs a program. The date source shows its template unexpanded, because
 * the template is what the person wrote and what they would edit; the row is
 * about the setting, not about today.
 */
function sourceAbout(
  source: WorkspaceSource,
): Pick<CollectionEntry, "note" | "path"> {
  return source.type === "command"
    ? { note: source.command.join(" ") }
    : { path: source.path };
}

/**
 * How far below the folder to look.
 *
 * One row, because it is one decision: a maximum below the minimum is not a
 * narrower search, it is a config the loader refuses. Leaving the maximum empty
 * means "exactly the minimum", which is what the file means when the key is
 * absent, so the empty field says the same thing the absent key does.
 */
function DepthRow({
  source,
  problem,
  onChange,
}: {
  readonly source: FilesystemSource;
  readonly problem: (next: FilesystemSource) => string | undefined;
  readonly onChange: (next: FilesystemSource) => void;
}) {
  const { min_depth: least, max_depth: most } = source;
  const to = (typed: string): FilesystemSource => ({
    ...source,
    max_depth: typed.trim().length === 0 ? undefined : Number(typed.trim()),
  });
  return (
    <Row label={SOURCE_KEYS.min_depth.row.label}>
      <NumberField
        label={SOURCE_KEYS.min_depth.row.name}
        value={least}
        min={DEPTHS.least}
        max={DEPTHS.most}
        onCommit={(next) => {
          onChange({
            ...source,
            min_depth: next,
            max_depth: most !== undefined && most < next ? next : most,
          });
        }}
      />
      <span className="mac-caption">〜</span>
      <TextField
        label={SOURCE_KEYS.max_depth.row.name}
        value={String(most ?? "")}
        narrow
        placeholder={String(least)}
        validate={(typed) => problem(to(typed))}
        onCommit={(typed) => {
          onChange(to(typed));
        }}
      />
    </Row>
  );
}
