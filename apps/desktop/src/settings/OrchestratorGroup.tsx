/**
 * General ▸ Orchestrator. Its single values are declared
 * (`model/configTables/orchestrator.ts`); drawn here is what is a list with an
 * editor of its own, or depends on another setting.
 */

import {
  noSuchProfileWords,
  settingsProfile,
} from "../model/configuredProfiles";
import { CLAUDE_EFFORTS } from "../model/cliDefaults";
import type { Config } from "../model/config";
import { listEdits, setTo } from "../model/settingsChange";
import { splitList } from "../model/configTables/declare";
import { ORCHESTRATOR } from "../model/configTables/orchestrator";
import { PURPOSES } from "../model/orchestratorPurposes";
import { partProblem, withEntryAt } from "./rules";
import { helpOf, settingRows, type ApplyEdits } from "./SettingRow";
import {
  EntryList,
  Group,
  Popup,
  Row,
  TextArea,
  TextField,
  TokenList,
} from "./controls";

type Timer = Config["orchestrator"]["timers"][number];

export function OrchestratorGroup({
  config,
  change,
}: {
  readonly config: Config;
  readonly change: ApplyEdits;
}) {
  // The words of the rows drawn here, not by `settingRows`.
  const { keys } = ORCHESTRATOR;
  const effort = keys.effort.row;
  const guide = keys.worker_guide.row;
  const projects = keys.github.keys.projects.row;
  const night = keys.auto_off.keys;
  const timer = keys.timers.entry.keys;
  const orchestrator = settingRows(ORCHESTRATOR, config, change);
  const autoOff = settingRows(
    { name: "auto_off", ...ORCHESTRATOR.keys.auto_off },
    config.orchestrator,
    change,
    "orchestrator",
  );
  const github = settingRows(
    { name: "github", ...ORCHESTRATOR.keys.github },
    config.orchestrator,
    change,
    "orchestrator",
  );
  return (
    <Group heading="Orchestrator">
      {orchestrator("root")}
      {orchestrator("model", {
        placeholder: config.agents.claude.model,
      })}
      <Row label={effort.label} setting="orchestrator.effort">
        <Popup
          label={effort.name}
          value={config.orchestrator.effort ?? ""}
          options={[
            ["", `エージェントと同じ（${config.agents.claude.effort}）`],
            ...CLAUDE_EFFORTS.map((one) => [one, one] as const),
          ]}
          onChange={(next) => {
            change([
              setTo(["orchestrator", "effort"], next === "" ? undefined : next),
            ]);
          }}
        />
      </Row>
      {PURPOSES.map((purpose) => {
        const { row } = keys.purposes.keys[purpose];
        return (
          <Row
            key={purpose}
            label={row.label}
            setting="orchestrator.purposes"
            help={row.help}
          >
            <TokenList
              label={row.name}
              addLabel={row.add}
              values={config.orchestrator.purposes[purpose] ?? []}
              placeholder={row.placeholder}
              validate={(next) => {
                const id = next.trim();
                return settingsProfile(config, id) === undefined
                  ? noSuchProfileWords(id)
                  : undefined;
              }}
              onChange={(next) => {
                const ids = next
                  .map((one) => one.trim())
                  .filter((one) => one !== "");
                change([
                  setTo(
                    ["orchestrator", "purposes", purpose],
                    ids.length === 0 ? undefined : ids,
                  ),
                ]);
              }}
            />
          </Row>
        );
      })}
      {orchestrator("event_prompt")}
      <Row
        label={guide.label}
        setting="orchestrator.worker_guide"
        help={guide.help}
      >
        <TextArea
          label={guide.name}
          rows={5}
          value={config.orchestrator.worker_guide ?? ""}
          placeholder={guide.placeholder}
          onCommit={(next) => {
            change([
              setTo(
                ["orchestrator", "worker_guide"],
                next.trim() === "" ? undefined : next,
              ),
            ]);
          }}
        />
      </Row>
      {orchestrator("init_prompt")}
      {orchestrator("events")}
      {orchestrator("permissions")}
      {orchestrator("saving_threshold")}
      {orchestrator("max_running")}
      {autoOff("enabled")}
      {config.orchestrator.auto_off.enabled ? (
        <Row
          label={night.from.row.label}
          setting="orchestrator.auto_off"
          help={night.from.row.help}
        >
          {(["from", "until"] as const).map((end) => {
            const hours = (typed: string) => ({
              ...config.orchestrator.auto_off,
              [end]: typed.trim() === "" ? night[end].default : typed.trim(),
            });
            return (
              <TextField
                key={end}
                label={night[end].row.name}
                value={config.orchestrator.auto_off[end]}
                placeholder={night[end].default}
                mono
                validate={(next) => partProblem(keys.auto_off, hours(next))}
                onCommit={(next) => {
                  change([
                    setTo(["orchestrator", "auto_off", end], hours(next)[end]),
                  ]);
                }}
              />
            );
          })}
        </Row>
      ) : null}
      {orchestrator("fork_deliveries")}
      <Row
        label={projects.label}
        setting="orchestrator.github.projects"
        help={helpOf(keys.github.keys.projects)}
      >
        <TextField
          label={projects.name}
          value={config.orchestrator.github.projects.join(", ")}
          placeholder={projects.placeholder}
          mono={projects.mono}
          validate={(next) =>
            partProblem(keys.github, {
              ...config.orchestrator.github,
              projects: splitList(next),
            })
          }
          onCommit={(next) => {
            change(
              listEdits(
                ["orchestrator", "github", "projects"],
                config.orchestrator.github.projects,
                splitList(next),
              ),
            );
          }}
        />
      </Row>
      {github("interval")}
      <Row
        label="タイマー"
        setting="orchestrator.timers"
        help="間隔ごとに Orchestrator を起こす。"
      >
        <EntryList<Timer>
          label="Orchestrator のタイマー"
          addLabel="タイマーを追加"
          empty="タイマーはまだない。「タイマーを追加」で加える。"
          removeLabel={(_, index) =>
            `Orchestrator のタイマー ${String(index + 1)} を削除`
          }
          values={config.orchestrator.timers}
          blank={{ name: "", interval: "" }}
          fields={(["name", "interval"] as const).map((key) => ({
            key,
            label: (_, index) =>
              `Orchestrator のタイマー ${String(index + 1)} の${timer[key].row.label}`,
            text: (one) => one[key],
            typed: (one, typed) => ({ ...one, [key]: typed.trim() }),
            placeholder: timer[key].row.placeholder,
            mono: true,
          }))}
          // One half typed is judged by what is typed in it.
          problem={(next, index, key) =>
            next.name === "" || next.interval === ""
              ? partProblem(timer[key as keyof Timer], next[key as keyof Timer])
              : partProblem(
                  keys.timers,
                  withEntryAt(config.orchestrator.timers, index, next),
                )
          }
          onChange={(timers) => {
            change(
              listEdits(
                ["orchestrator", "timers"],
                config.orchestrator.timers,
                timers,
              ),
            );
          }}
        />
      </Row>
    </Group>
  );
}
