/**
 * What can be launched in a workspace: a collection of profiles.
 */

import { PROFILE_LIST } from "../model/configTables/orchestrator";
import type { SettingsRuntimeWire } from "../ipc/settings";
import { PROFILE_COMMAND_MISSING } from "../model/runtimeMissing";
import { kindTakes, type AgentProfileKind } from "../model/agentProfile";
import {
  AGENT_PROFILES,
  asKind,
  withCommand,
  withProgram,
  type ConfiguredAgentProfile,
} from "../model/configTables/agentProfiles";
import { Collection, freeName, useEntries } from "./Collection";
import { ResolvedValue } from "./ResolvedValue";
import { entryRows, type SettingsPartProps } from "./SettingRow";
import {
  Group,
  EntryList,
  ResetLink,
  useSettingShown,
  WideRow,
} from "./controls";
import { entryProblem, withEntryAt } from "./rules";

function AgentGlyph() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true" focusable="false">
      <rect x="2.6" y="4.6" width="10.8" height="8" rx="2" />
      <circle cx="5.9" cy="8.6" r="0.85" />
      <circle cx="10.1" cy="8.6" r="0.85" />
      <path d="M8 2.2v2.4" />
    </svg>
  );
}

export function AgentsSection({
  config,
  change,
  programs,
}: SettingsPartProps & {
  /** Each profile's command as it was found on this machine, as last looked up. */
  readonly programs: SettingsRuntimeWire["agentPrograms"];
}) {
  useSettingShown("agent_profiles");
  const profiles = config.agent_profiles;
  const {
    selected,
    form,
    select,
    entry: profile,
    replace,
    insert,
    remove,
  } = useEntries("agent_profiles", profiles, change);
  /** Why the selected profile cannot be `next`. */
  const problem = (next: ConfiguredAgentProfile) =>
    entryProblem(AGENT_PROFILES, profiles, selected ?? 0, next, "プロファイル");

  const row =
    profile && entryRows(AGENT_PROFILES.entry.keys, profile, replace, problem);

  return (
    <Collection
      label="エージェントプロファイル"
      entries={profiles.map((item) => ({
        key: item.id,
        title: item.display_name,
        note: item.id,
        ...(programs[item.id]?.kind === "unavailable"
          ? { problem: PROFILE_COMMAND_MISSING }
          : {}),
        glyph: <AgentGlyph />,
      }))}
      selected={selected}
      form={form}
      onSelect={select}
      addLabel={PROFILE_LIST.add}
      onAdd={() => {
        insert(
          profiles.length,
          withProgram({
            id: freeName(
              "agent-",
              profiles.map((item) => item.id),
            ),
            display_name: "新しいプロファイル",
            kind: "codex",
            args: [],
            env: {},
          }),
        );
      }}
      removeLabel="プロファイルを削除"
      onRemove={remove}
      reset={<ResetLink />}
      empty={{
        title: "エージェントプロファイルがありません",
        message: "起動するプログラムと引数を追加する。",
      }}
    >
      {profile && row ? (
        <>
          <Group heading="プロファイル">
            {row("display_name")}
            {row("id")}
            {row("command", {
              help: (
                <>
                  {AGENT_PROFILES.entry.keys.command.row.help}
                  {programs[profile.id] === undefined ? null : (
                    <ResolvedValue value={programs[profile.id]!} />
                  )}
                </>
              ),
              to: (typed) => withCommand(profile, typed),
            })}
            {row("kind", {
              to: (kind) => asKind(profile, kind as AgentProfileKind),
            })}
            {row("hidden")}
            {row("description")}
            {kindTakes(profile.kind, "bare") ? row("bare") : null}
            {kindTakes(profile.kind, "advisor") ? row("advisor") : null}
          </Group>

          <Group heading="引数">{row("args", { wide: true })}</Group>

          <Group heading={ENVIRONMENT} note="このマシンにだけ保存する。">
            <WideRow>
              <EnvironmentList
                env={profile.env}
                problem={(env) => problem({ ...profile, env })}
                onChange={(env) => {
                  replace({ ...profile, env });
                }}
              />
            </WideRow>
          </Group>
        </>
      ) : null}
    </Collection>
  );
}

const ENVIRONMENT = "環境";

/** A variable a profile adds, as its row has it. */
type Variable = readonly [name: string, value: string];

/**
 * The environment a profile adds, as ordered pairs.
 *
 * The wire shape is a map, but a map has no order and the rows on screen do, so
 * the edit is done over the entries and turned back into a map at the end. A
 * rename therefore stays where it was rather than jumping to the bottom, which
 * is what deleting and re-adding the key would do.
 */
function EnvironmentList({
  env,
  problem,
  onChange,
}: {
  readonly env: Record<string, string>;
  /** Why the profile cannot have `next`. */
  readonly problem: (next: Record<string, string>) => string | undefined;
  readonly onChange: (next: Record<string, string>) => void;
}) {
  const entries: readonly Variable[] = Object.entries(env);
  const nth = (index: number) => `環境変数 ${String(index + 1)}`;
  return (
    <EntryList<Variable>
      label={ENVIRONMENT}
      addLabel="変数を追加"
      empty="環境変数はまだない。"
      removeLabel={([name], index) =>
        `${name === "" ? nth(index) : name} を削除`
      }
      values={entries}
      blank={["", ""]}
      fields={[
        {
          key: "name",
          label: (_, index) => `${nth(index)} の名前`,
          text: ([name]) => name,
          typed: ([, value], name) => [name, value],
          mono: true,
        },
        {
          key: "value",
          label: ([name], index) => `${name === "" ? nth(index) : name} の値`,
          text: ([, value]) => value,
          typed: ([name], value) => [name, value],
          mono: true,
          mayBeEmpty: true,
        },
      ]}
      problem={(next, index, key) => {
        // Its value may be typed before its name.
        if (key === "value" && next[0] === "") return undefined;
        return entries.some(
          ([other], position) => position !== index && other === next[0],
        )
          ? "その変数はすでに上で設定されています。"
          : problem(Object.fromEntries(withEntryAt(entries, index, next)));
      }}
      onChange={(next) => {
        onChange(Object.fromEntries(next));
      }}
    />
  );
}
