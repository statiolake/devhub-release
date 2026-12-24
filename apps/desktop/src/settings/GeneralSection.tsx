/**
 * What DevHub does for the whole app. Voice input, the phone and the
 * Orchestrator are groups in files of their own.
 */

import { Fragment } from "react";
import type { KeyStateWire } from "../ipc/appShell";
import type { SettingsRuntimeWire } from "../ipc/settings";
import type { VoiceSetupApi } from "../ipc/voice";
import type { WebSignInApi } from "../ipc/web";
import { CLI_NAMES } from "../model/cliDefaults";
import { commandAskGap } from "../model/commandAsk";
import type { Config } from "../model/config";
import { listEdits } from "../model/settingsChange";
import { AGENTS } from "../model/configTables/agents";
import { APPEARANCE } from "../model/configTables/appearance";
import { BROWSER } from "../model/configTables/browser";
import { CLAUDE } from "../model/configTables/claude";
import { GENERAL } from "../model/configTables/general";
import { PROJECTS } from "../model/configTables/projects";
import { SCRATCH } from "../model/configTables/scratch";
import { SECRETS } from "../model/configTables/secrets";
import { SSH } from "../model/configTables/ssh";
import { TERMINAL } from "../model/configTables/terminal";
import { type Grant, GRANT_LIST, withGrant } from "../model/grants";
import { RETRY_LABEL } from "../model/noticeWords";
import { DEFAULT_API_KEY, REGISTER_SECRET } from "../model/secretRef";
import { OrchestratorGroup } from "./OrchestratorGroup";
import { PhoneGroup } from "./PhoneGroup";
import { helpOf, settingRows, type ApplyEdits } from "./SettingRow";
import { ThemePreviewRow, type ThemesClient } from "./ThemePreviewRow";
import { VoiceGroup } from "./VoiceGroup";
import { Form, Group, ResetLink, Row, SwitchRow } from "./controls";

/** The tables whose `agent_access` gives the grants, each with what its rows say it is of, where that is not the Agent. */
const GRANTED = [
  [TERMINAL, "（ターミナル）"],
  [BROWSER, "（ブラウザ）"],
  [SECRETS, ""],
  [SSH, ""],
  [AGENTS, ""],
] as const;

/**
 * Whether Claude's API key is registered, never the key; where it is not, the
 * button that registers it, and where it could not be read, the one that reads
 * it once more.
 */
function ClaudeKey({
  status,
  first,
  onRegister,
  onReadAgain,
}: {
  readonly status: KeyStateWire | undefined;
  readonly first: string | undefined;
  readonly onRegister: ((ref: string) => void) | undefined;
  readonly onReadAgain: (() => void) | undefined;
}) {
  const ref = first ?? DEFAULT_API_KEY;
  // One that may be there is not offered to be registered: why it cannot be
  // read is the row's help.
  if (first !== undefined && typeof status === "object")
    return (
      <div className="sf-actions">
        <span className="mac-caption">読めない</span>
        <button
          type="button"
          className="mac-button"
          disabled={onReadAgain === undefined}
          onClick={onReadAgain}
        >
          {RETRY_LABEL}
        </button>
      </div>
    );
  if (first !== undefined && status !== "missing")
    return (
      <span className="mac-caption">
        {status === "registered" ? "登録済み" : "設定済み"}
      </span>
    );
  return (
    <button
      type="button"
      className="mac-button"
      disabled={onRegister === undefined}
      onClick={() => {
        onRegister?.(ref);
      }}
    >
      {REGISTER_SECRET}
    </button>
  );
}

/**
 * What the list of commands asked about does, and the profiles it does not
 * reach, each with why (`commandAskGap`).
 */
function askBeforeHelp(profiles: Config["agent_profiles"]): string {
  const without = (gap: ReturnType<typeof commandAskGap>) =>
    profiles
      .filter((one) => commandAskGap(one.kind, one.args) === gap)
      .map((one) => `「${one.display_name}」`)
      .join("");
  const cli = without("cli");
  const file = without("settings_file");
  return [
    helpOf(AGENTS.keys.ask_before_commands),
    cli === ""
      ? ""
      : `${cli}には効かない: 起動時にこの確認を頼む方法があるのは Claude Code だけ。`,
    file === ""
      ? ""
      : `${file}には効かない: 引数の \`--settings\` が設定ファイルを渡しているので、そのファイルの \`permissions.ask\` に書く。`,
  ].join("");
}

export function GeneralSection({
  config,
  change,
  runtime,
  themes,
  voice,
  web,
  onRegister,
  onReadKeyAgain,
}: {
  /** Go to シークレット at the row for a reference; absent in a harness without it. */
  readonly onRegister?: (ref: string) => void;
  /** Read Claude's API key once more; absent in a harness without it. */
  readonly onReadKeyAgain?: () => void;
  /** Voice input's setup; absent in a harness without it. */
  readonly voice?: VoiceSetupApi;
  /** Phone sign-in; absent in a harness without it. */
  readonly web?: WebSignInApi;
  /** The colour themes and the library; absent in a harness without them. */
  readonly themes?: ThemesClient;
  readonly config: Config;
  readonly change: ApplyEdits;
  /**
   * Only for the environment status: the option above says what DevHub should
   * do, and this says what happened when it did it. Reading one without the
   * other is how a failed import looks like a missing tmux.
   */
  readonly runtime: SettingsRuntimeWire;
}) {
  const general = settingRows(GENERAL, config, change);
  const appearance = settingRows(APPEARANCE, config, change);
  const agents = settingRows(AGENTS, config, change);
  const { claude: claudeStart, codex, antigravity } = AGENTS.keys;
  const start = {
    claude: settingRows(
      { name: "claude", ...claudeStart },
      config.agents,
      change,
      "agents",
    ),
    codex: settingRows(
      { name: "codex", ...codex },
      config.agents,
      change,
      "agents",
    ),
    antigravity: settingRows(
      { name: "antigravity", ...antigravity },
      config.agents,
      change,
      "agents",
    ),
  };
  const claude = settingRows(CLAUDE, config, change);
  return (
    <Form reset={<ResetLink />}>
      <Group heading="環境" note={runtime.loginEnvironment}>
        {general("import_login_environment")}
      </Group>

      <Group heading="通知">
        {general("notify_on_idle")}
        {general("notify_sound")}
        {general("notice_seconds")}
      </Group>

      {voice ? <VoiceGroup client={voice} change={change} /> : null}

      {web ? <PhoneGroup client={web} config={config} change={change} /> : null}

      <Group heading="ターミナル">{general("terminal_idle_seconds")}</Group>

      <Group heading="ブラウザ">
        {settingRows(BROWSER, config, change)("sleep_minutes")}
      </Group>

      <Group heading="外観">
        {appearance("theme")}
        {themes ? <ThemePreviewRow client={themes} /> : null}
        {appearance("mode")}
        {appearance("title_bar")}
      </Group>

      <Group heading="エージェント">
        {CLI_NAMES.map((cli) => (
          <Fragment key={cli}>
            {start[cli]("model")}
            {start[cli]("effort")}
            {start[cli]("mode")}
          </Fragment>
        ))}
        {start.antigravity("mode")}
        {agents("ask_before_commands", {
          help: askBeforeHelp(config.agent_profiles),
        })}
        {agents("resume_after_limit")}
        {agents("auto_compact_before_cache_expiry")}
        {agents("auto_compact_min_tokens", {
          disabled: !config.agents.auto_compact_before_cache_expiry,
        })}
        {agents("auto_compact_lead_seconds")}
        {agents("sleep_idle_after_seconds")}
        {agents("goal_max_checks")}
        {agents("loop_max_runs")}
        {agents("loop_max_days")}
        {agents("group_budget")}
        {agents("resume_after_limit_message")}
      </Group>

      <Group
        heading="エージェントの許可の既定"
        note="どのエージェントにもこの値が効き、ここでの変更は動いているエージェントにもすぐ届く。そのエージェントのステータスバーの許可の項目で変えた許可だけは、そのエージェントでの値が優先する（DevHub を終了するまで）。（ターミナル）の付いた項目は、ターミナルがエージェントに許可すること: 同じように、そのターミナルのステータスバーのターミナルの項目で、ターミナルごとに変えられる。"
      >
        {GRANT_LIST.map(({ grant, label, hint }) => {
          const [table, holder] = GRANTED.find(([one]) =>
            (
              one.keys.agent_access.schema.of.values as readonly Grant[]
            ).includes(grant),
          )!;
          const access: readonly Grant[] = config[table.name].agent_access;
          return (
            <SwitchRow
              key={grant}
              label={`${label}${holder}`}
              setting={`${table.name}.agent_access`}
              help={hint}
              checked={access.includes(grant)}
              onChange={(on) => {
                change(
                  listEdits(
                    [table.name, "agent_access"],
                    access,
                    withGrant(access, grant, on),
                  ),
                );
              }}
            />
          );
        })}
      </Group>

      <Group heading="Claude の課金: サブスクリプション、次に API キー">
        {claude("api_switch", {
          help:
            config.claude.api_keys.length === 0
              ? "下の API キーを登録しないと切り替わらない。"
              : undefined,
        })}
        {claude("api_switch_five_hour")}
        {claude("api_switch_weekly_percent")}
        {claude("api_before_extra_usage")}
        <Row
          label="API キー"
          help={
            config.claude.api_keys.length === 0
              ? "登録すると、下の一覧にも加わる。"
              : typeof runtime.claudeApiKey === "object"
                ? runtime.claudeApiKey.unread
                : undefined
          }
        >
          <ClaudeKey
            status={runtime.claudeApiKey}
            first={config.claude.api_keys[0]}
            onRegister={onRegister}
            onReadAgain={onReadKeyAgain}
          />
        </Row>
        {claude("api_keys")}
        {claude("api_monthly_limit_usd", {
          help:
            config.claude.api_monthly_limit_usd > 0
              ? undefined
              : "米ドル。0 なら API で動かさない。",
        })}
      </Group>

      <Group heading="Scratch">
        {settingRows(SCRATCH, config, change)("daily")}
      </Group>

      <Group heading="プロジェクト">
        {settingRows(PROJECTS, config, change)("directory")}
      </Group>

      <OrchestratorGroup config={config} change={change} />

      <Group
        heading="エージェントペーン"
        note="このフォント・サイズ・行の高さは Editor にも使われる。フォントは DevHub 全体の等幅フォントにもなる。"
      >
        {(
          [
            "terminal_font_family",
            "terminal_font_size",
            "terminal_line_height",
            "terminal_font_thicken",
            "terminal_scroll_sensitivity",
            "terminal_margin",
          ] as const
        ).map((key) => appearance(key))}
      </Group>
    </Form>
  );
}
