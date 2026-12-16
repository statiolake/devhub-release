/**
 * The five screens.
 *
 * Grouped by what a person is doing, the way a Mac's panes are — not by which
 * TOML table a value happens to live in. That is the whole of the information
 * architecture, and it is why "Runtimes" is gone: it held the four executables,
 * the tmux socket and the diagnostics, three unrelated errands under one word,
 * while everything else about the terminal sat in "Appearance". Anyone looking
 * for something about their terminal had to know which of the two to open.
 *
 * "Terminal" is smaller than it was, and deliberately: font, size, line height
 * and inset moved to General, under "Agent panes", because they no longer
 * describe a terminal. A DevHub terminal is the workbench's integrated
 * terminal, styled by the workbench's own settings; the one text surface DevHub
 * still draws is an Agent's pane. What is left here is the part that is still
 * DevHub's — the socket its sessions live on, and the flags its client runs
 * with.
 *
 *   General    what DevHub does for the whole app
 *   Workspaces where the workspace picker looks       (a collection)
 *   Agents     what can be launched in a workspace    (a collection)
 *   Terminal   where DevHub's terminal sessions live
 *   Advanced   the programs DevHub runs, and diagnostics
 *
 * The two collections are list–detail, the rest are forms. Nothing here opens a
 * second screen: the one thing in the window that is a decision rather than a
 * value — moving the tmux socket — is a sheet, because it is a question with an
 * answer, and every value is applied where it is typed.
 */

import { ThemePreviewRow, type ThemesClient } from "./ThemePreviewRow";
import { Fragment, useState } from "react";
import { runtimeUnavailableMessage } from "../ipc/settings";
import type {
  SettingsAgentProfileWire,
  SettingsConfig,
  SettingsKeybindingsWire,
  SettingsRuntimeWire,
  SettingsSnapshot,
  SettingsAgentActionWire,
  SettingsWorkspaceSourceWire,
} from "../ipc/settings";
import { displayKeys, hostKeyPlatform } from "../model/keyNotation";
import {
  COMMANDS,
  type CommandDefinition,
  type CommandNeeds,
} from "../model/commands";
import {
  checkKeybindings,
  defaultBindings,
  describeKeys,
  MainKeymap,
  type Binding,
  type KeybindingSpec,
} from "../model/keybindings";
import { parseKeys, printKeys, readKey, type Key } from "../model/vimKeys";
import { FONT_FAMILY_RULE, isValidFontFamily } from "../model/fontFamily";
import { scratchDailyProblem } from "../model/scratchDay";
import {
  DEFAULT_EVENT_PROMPT,
  DEFAULT_GITHUB_INTERVAL,
  DEFAULT_ORCHESTRATOR_EVENTS,
  DEFAULT_ORCHESTRATOR_ROOT,
  MIN_GITHUB_INTERVAL_MS,
  MIN_TIMER_INTERVAL_MS,
  ORCHESTRATOR_EVENTS_RULE,
  ORCHESTRATOR_GITHUB_RULE,
  ORCHESTRATOR_PROMPT_RULE,
  ORCHESTRATOR_ROOT_RULE,
  ORCHESTRATOR_TIMER_RULE,
  ORCHESTRATOR_SAVING_THRESHOLD_RULE,
  DEFAULT_SAVING_THRESHOLD,
  savingThresholdProblem,
  maxRunningProblem,
  ORCHESTRATOR_MAX_RUNNING_RULE,
  DEFAULT_MAX_RUNNING,
  DEFAULT_AUTO_OFF,
  ORCHESTRATOR_AUTO_OFF_RULE,
  autoOffProblem,
  eventPatternProblem,
  intervalProblem,
  isTimerName,
  orchestratorRootProblem,
  projectRefProblem,
  promptProblem,
  PURPOSES,
  type Purpose,
} from "../model/orchestratorSettings";
import { resumeMessageProblem } from "../model/conversation";
import {
  DEFAULT_ORCHESTRATOR_PERMISSIONS,
  permissionProblem,
} from "../model/orchestratorPermissions";
import {
  CLAUDE_EFFORTS,
  CLI_NAMES,
  CLI_WORDS,
  cliStartProblem,
  type CliName,
  type CliStart,
} from "../model/cliDefaults";
import { parseThemeSelection } from "../model/themes/selection";
import { presentationsFor } from "../model/domain";
import { TERMINAL_ACCESS } from "../model/terminalModes";
import {
  ACTION_VARIABLES,
  BUILT_IN_ACTIONS,
  ACTION_TRIGGERS,
  isSmartButtonTrigger,
  DEFAULT_ACTION_TEMPLATE,
  TRIGGER_NAMES,
  type AgentActionTrigger,
} from "../model/agentActions";
import { Collection } from "./Collection";
import { VoiceGroup } from "./VoiceGroup";
import { PhoneGroup } from "./PhoneGroup";
import type { WebSignInApi } from "../ipc/web";
import type { VoiceSetupApi } from "../ipc/voice";
import {
  Group,
  NumberField,
  Popup,
  ResetLink,
  Row,
  SwitchRow,
  TextArea,
  TextField,
  TokenList,
  WideRow,
} from "./controls";
import { ExtensionsGroup } from "./ExtensionsGroup";
import type { ExtensionsSettingsApi } from "../ipc/extensions";
import {
  FILE_SETTINGS,
  LANGUAGE_FILE_SETTINGS,
  fileName,
} from "../model/editorSettings";
import {
  checkValue,
  describeSchema,
  isStructured,
  shown,
} from "../model/schema";
import { LANGUAGE_ID, type SettingDeclaration } from "../model/settingLayers";
import {
  argumentProblem,
  choiceOf,
  displayNameProblem,
  environmentNameProblem,
  excludeNameProblem,
  idProblem,
  kindsOf,
  MATCH_CHOICES,
  runtimeProblem,
  socketProblem,
  dateTemplateProblem,
  projectDirectoryProblem,
  workspacePathProblem,
  SCRATCH_DAILY_RULE,
  RESUME_MESSAGE_RULE,
  type MatchChoice,
} from "./rules";

type Update = (next: SettingsConfig) => void;

// ----------------------------------------------------------------- general

const PURPOSE_LABELS: Readonly<Record<Purpose, string>> = {
  quick_text: "quick_text のプロファイル",
  screener: "screener のプロファイル",
  gate_checker: "gate_checker のプロファイル",
};

const PURPOSE_HELP: Readonly<Record<Purpose, string>> = {
  quick_text:
    "DevHub の短いテキスト処理 (問いごとに新しい GUI セッション。bare のプロファイル向け)。空: 省略する。",
  screener:
    "メンバーのエスカレーションを最初に読むスクリーナー (問いごとに新しい GUI セッション。bare のプロファイルも使える)。空: quick_text のプロファイル。",
  gate_checker:
    "ゲートの条件の確認だけをする。空: Orchestrator 自身。メンバーのプロファイルはここでは決めず、起動のたびにリーダーが各プロファイルの説明と残りの使用量から選ぶ。",
};

export function GeneralSection({
  config,
  update,
  runtime,
  onReset,
  themes,
  voice,
  web,
}: {
  /** Voice input's setup; absent in a harness without it. */
  readonly voice?: VoiceSetupApi;
  /** Phone sign-in; absent in a harness without it. */
  readonly web?: WebSignInApi;
  /** The colour themes and the library; absent in a harness without them. */
  readonly themes?: ThemesClient;
  /** Absent while there is nothing to reset against yet. */
  readonly onReset?: () => void;
  readonly config: SettingsConfig;
  readonly update: Update;
  /**
   * Only for the environment status: the option above says what DevHub should
   * do, and this says what happened when it did it. Reading one without the
   * other is how a failed import looks like a missing tmux.
   */
  readonly runtime: SettingsRuntimeWire;
}) {
  return (
    <Form reset={<ResetLink what="一般設定" onReset={onReset} />}>
      <Group heading="環境" note={runtime.loginEnvironment}>
        <SwitchRow
          label="ログインシェル"
          help="ターミナルとエージェントの環境。次回の起動時に反映。"
          checked={config.general.importLoginEnvironment}
          onChange={(importLoginEnvironment) => {
            update({
              ...config,
              general: { ...config.general, importLoginEnvironment },
            });
          }}
        />
      </Group>

      <Group heading="通知">
        <SwitchRow
          label="エージェントの通知"
          checked={config.general.notifyOnIdle}
          onChange={(notifyOnIdle) => {
            update({ ...config, general: { ...config.general, notifyOnIdle } });
          }}
        />
        <SwitchRow
          label="サウンドを鳴らす"
          checked={config.general.notifySound}
          onChange={(notifySound) => {
            update({ ...config, general: { ...config.general, notifySound } });
          }}
        />
        <Row label="お知らせの表示時間" help="0 なら閉じるまで表示する。">
          <NumberField
            label="お知らせの表示時間"
            value={config.general.noticeSeconds}
            min={0}
            max={3_600}
            unit="秒"
            onCommit={(noticeSeconds) => {
              update({
                ...config,
                general: { ...config.general, noticeSeconds },
              });
            }}
          />
        </Row>
      </Group>

      {voice ? (
        <VoiceGroup client={voice} config={config} update={update} />
      ) : null}

      {web ? <PhoneGroup client={web} /> : null}

      <Group heading="ターミナル">
        <Row label="静止とみなす時間" help="0 なら終了するまで処理中とみなす。">
          <NumberField
            label="静止とみなす時間"
            value={config.general.terminalIdleSeconds}
            min={0}
            max={86_400}
            unit="秒"
            onCommit={(terminalIdleSeconds) => {
              update({
                ...config,
                general: { ...config.general, terminalIdleSeconds },
              });
            }}
          />
        </Row>
      </Group>

      <Group heading="外観">
        <Row
          label="テーマ"
          help="light:<name>,dark:<name> で外観ごとに指定できる。"
        >
          <TextField
            label="カラーテーマ"
            value={config.appearance.theme}
            placeholder="light:DevHub Light,dark:DevHub Dark"
            validate={(next) => {
              const parsed = parseThemeSelection(next);
              return "problem" in parsed
                ? `テーマ名または light:<name>,dark:<name> を指定してください: ${parsed.problem}。`
                : undefined;
            }}
            onCommit={(theme) => {
              update({
                ...config,
                appearance: { ...config.appearance, theme: theme.trim() },
              });
            }}
          />
        </Row>
        {themes ? <ThemePreviewRow client={themes} /> : null}
        <Row label="モード">
          <Popup
            label="外観モード"
            value={config.appearance.mode}
            options={[
              ["auto", "自動"],
              ["light", "ライト"],
              ["dark", "ダーク"],
            ]}
            onChange={(mode) => {
              update({
                ...config,
                appearance: { ...config.appearance, mode },
              });
            }}
          />
        </Row>
        <Row label="タイトルバー" help="次回の起動時に反映。">
          <Popup
            label="タイトルバー"
            value={config.appearance.titleBar}
            options={[
              ["shown", "表示"],
              ["hidden", "非表示"],
            ]}
            onChange={(titleBar) => {
              update({
                ...config,
                appearance: { ...config.appearance, titleBar },
              });
            }}
          />
        </Row>
      </Group>

      <Group heading="エージェント">
        <Row
          label="エージェントの表示方法"
          help="GUI は Claude と Codex のみ。"
        >
          <Popup
            label="エージェントのデフォルトの表示方法"
            value={config.agents.defaultPresentation}
            options={[
              ["tui", PRESENTATION_NAMES.tui],
              ["gui", PRESENTATION_NAMES.gui],
            ]}
            onChange={(defaultPresentation) => {
              update({
                ...config,
                agents: { ...config.agents, defaultPresentation },
              });
            }}
          />
        </Row>
        {CLI_NAMES.map((cli) => (
          <CliStartRows
            key={cli}
            cli={cli}
            start={config.agents[cli]}
            onChange={(start) => {
              update({
                ...config,
                agents: { ...config.agents, [cli]: start },
              });
            }}
          />
        ))}
        <SwitchRow
          label="上限後に再開"
          help="上限がリセットされたら下のメッセージを送る。"
          checked={config.agents.resumeAfterLimit}
          onChange={(resumeAfterLimit) => {
            update({
              ...config,
              agents: { ...config.agents, resumeAfterLimit },
            });
          }}
        />
        <SwitchRow
          label="Auto-compact"
          help="待機中の Claude エージェントの Prompt cache が切れる前に /compact を送る。"
          checked={config.agents.autoCompactBeforeCacheExpiry}
          onChange={(autoCompactBeforeCacheExpiry) => {
            update({
              ...config,
              agents: { ...config.agents, autoCompactBeforeCacheExpiry },
            });
          }}
        />
        <Row label="最小 Context" help="これ未満の会話には送らない。">
          <NumberField
            label="最小 Context"
            value={config.agents.autoCompactMinTokens}
            min={0}
            max={Number.MAX_SAFE_INTEGER}
            unit="トークン"
            disabled={!config.agents.autoCompactBeforeCacheExpiry}
            onCommit={(autoCompactMinTokens) => {
              update({
                ...config,
                agents: { ...config.agents, autoCompactMinTokens },
              });
            }}
          />
        </Row>
        <Row label="前倒し時間" help="Prompt cache が切れる何秒前に送るか。">
          <NumberField
            label="前倒し時間"
            value={config.agents.autoCompactLeadSeconds}
            min={1}
            max={Number.MAX_SAFE_INTEGER}
            unit="秒"
            disabled={!config.agents.autoCompactBeforeCacheExpiry}
            onCommit={(autoCompactLeadSeconds) => {
              update({
                ...config,
                agents: { ...config.agents, autoCompactLeadSeconds },
              });
            }}
          />
        </Row>
        <Row
          label="待機中の CLI を停止するまでの時間"
          help="会話は残り、次のメッセージで再開する。0 なら停止しない。"
        >
          <NumberField
            label="待機中の CLI を停止するまでの時間"
            value={config.agents.sleepIdleAfterSeconds}
            min={0}
            max={Number.MAX_SAFE_INTEGER}
            unit="秒"
            onCommit={(sleepIdleAfterSeconds) => {
              update({
                ...config,
                agents: { ...config.agents, sleepIdleAfterSeconds },
              });
            }}
          />
        </Row>
        <Row
          label="グループの議論の枠"
          help="1 ラウンドでメンバー同士の指名が始められるターン数の初期値。グループの入力欄の横で変えられる。"
        >
          <NumberField
            label="グループの議論の枠"
            value={config.agents.groupBudget}
            min={0}
            max={Number.MAX_SAFE_INTEGER}
            unit="ターン"
            onCommit={(groupBudget) => {
              update({
                ...config,
                agents: { ...config.agents, groupBudget },
              });
            }}
          />
        </Row>
        <Row label="再開メッセージ">
          <TextField
            label="使用量の上限リセット後に送るメッセージ"
            value={config.agents.resumeAfterLimitMessage}
            validate={(next) =>
              resumeMessageProblem(next) ? RESUME_MESSAGE_RULE : undefined
            }
            onCommit={(resumeAfterLimitMessage) => {
              update({
                ...config,
                agents: { ...config.agents, resumeAfterLimitMessage },
              });
            }}
          />
        </Row>
      </Group>

      <Group heading="Claude の課金: サブスクリプション、次に API キー">
        <SwitchRow
          label="サブスクリプションが上限のとき API キーを使う"
          help={
            config.claude.api_key_secret === undefined &&
            config.claude.api_key_env === undefined
              ? "下でキーを指定しないと切り替わらない。"
              : "SSH ホスト上のエージェントは切り替えない。"
          }
          checked={config.claude.api_switch}
          onChange={(api_switch) => {
            update({ ...config, claude: { ...config.claude, api_switch } });
          }}
        />
        <Row
          label="5 時間の上限に達したとき"
          help="確認する: 止まったエージェントに「API で続ける」と「待つ」を出す。答えなければリセットを待つ。"
        >
          <Popup
            label="5 時間の上限に達したとき"
            value={config.claude.api_switch_five_hour}
            options={[
              ["ask", "確認する"],
              ["auto", "自動で切り替える"],
              ["never", "切り替えない: リセットを待つ"],
            ]}
            onChange={(api_switch_five_hour) => {
              update({
                ...config,
                claude: { ...config.claude, api_switch_five_hour },
              });
            }}
          />
        </Row>
        <Row label="週間の切り替え点" help="5 時間枠は使い切ったときだけ移す。">
          <TextField
            label="週間の切り替え点（パーセント）"
            value={String(config.claude.api_switch_weekly_percent)}
            validate={(next) => {
              const value = Number(next);
              return Number.isInteger(value) && value >= 1 && value <= 100
                ? undefined
                : "1 から 100 までの整数。";
            }}
            onCommit={(next) => {
              update({
                ...config,
                claude: {
                  ...config.claude,
                  api_switch_weekly_percent: Number(next),
                },
              });
            }}
          />
        </Row>
        <SwitchRow
          label="Extra usage より先に API クレジットを使う"
          help="オフ: Extra usage を使い切ってから API キーを使う。"
          checked={config.claude.api_before_extra_usage}
          onChange={(api_before_extra_usage) => {
            update({
              ...config,
              claude: { ...config.claude, api_before_extra_usage },
            });
          }}
        />
        {(
          [
            [
              "api_key_secret",
              "API キー: シークレット名",
              'キーではなく名前: printf %s "$KEY" | devhub --tell secrets set <name>',
            ],
            ["api_key_env", "API キー: 変数", "ANTHROPIC_API_KEY 自体は不可。"],
          ] as const
        ).map(([key, label, help]) => (
          <Row
            key={key}
            label={label}
            help={`${help}${apiKeyStatus(runtime.claudeApiKey, config.claude[key] !== undefined)}`}
          >
            <TextField
              label={label}
              value={config.claude[key] ?? ""}
              onCommit={(next) => {
                const value = next.trim();
                update({
                  ...config,
                  claude: {
                    ...config.claude,
                    [key]: value === "" ? undefined : value,
                  },
                });
              }}
            />
          </Row>
        ))}
        <Row
          label="月間の API 上限"
          help={
            config.claude.api_monthly_limit_usd > 0
              ? "米ドル。DevHub での使用分だけを数える。"
              : "米ドル。0 なら API で動かさない。"
          }
        >
          <TextField
            label="月間の API 上限"
            value={String(config.claude.api_monthly_limit_usd)}
            validate={(next) =>
              next.trim() === "" ||
              (Number.isFinite(Number(next)) && Number(next) >= 0)
                ? undefined
                : "0 以上の数（0: API を使わない）。"
            }
            onCommit={(next) => {
              update({
                ...config,
                claude: {
                  ...config.claude,
                  api_monthly_limit_usd: next.trim() === "" ? 0 : Number(next),
                },
              });
            }}
          />
        </Row>
      </Group>

      <Group heading="Scratch">
        <Row
          label="日ごとのフォルダ"
          help="YYYY、MM、DD（MMDD）が日付になる。[text] はそのまま。"
        >
          <TextField
            label="Scratch の日ごとのフォルダ"
            value={config.scratch.daily}
            placeholder="~/junk/YYYYMMDD"
            mono
            validate={(next) =>
              scratchDailyProblem(next) ? SCRATCH_DAILY_RULE : undefined
            }
            onCommit={(daily) => {
              update({ ...config, scratch: { daily } });
            }}
          />
        </Row>
      </Group>

      <Group heading="プロジェクト">
        <Row label="フォルダ" help="絶対パス、または ~/ で始まるパス。">
          <TextField
            label="プロジェクトのフォルダ"
            value={config.projects.directory ?? ""}
            placeholder="最初のフォルダソースから"
            mono
            validate={projectDirectoryProblem}
            onCommit={(next) => {
              update({
                ...config,
                projects: { directory: next === "" ? undefined : next },
              });
            }}
          />
        </Row>
      </Group>

      <Group heading="Orchestrator">
        <Row
          label="フォルダ"
          help="このフォルダのスキルと指示（CLAUDE.md など）で動く。空: ~/orchestrator。"
        >
          <TextField
            label="Orchestrator のフォルダ"
            value={
              config.orchestrator.root === DEFAULT_ORCHESTRATOR_ROOT
                ? ""
                : (config.orchestrator.root ?? "")
            }
            placeholder={DEFAULT_ORCHESTRATOR_ROOT}
            mono
            validate={(next) =>
              next !== "" && orchestratorRootProblem(next)
                ? ORCHESTRATOR_ROOT_RULE
                : undefined
            }
            onCommit={(next) => {
              update({
                ...config,
                orchestrator: {
                  ...config.orchestrator,
                  root: next === "" ? DEFAULT_ORCHESTRATOR_ROOT : next,
                },
              });
            }}
          />
        </Row>
        <Row label="モデル" help="空: エージェントの Claude のモデル。">
          <TextField
            label="Orchestrator のモデル"
            value={config.orchestrator.model ?? ""}
            placeholder={config.agents.claude.model}
            mono
            onCommit={(next) => {
              update({
                ...config,
                orchestrator: {
                  ...config.orchestrator,
                  model: next.trim() === "" ? undefined : next.trim(),
                },
              });
            }}
          />
        </Row>
        <Row label="Effort">
          <Popup
            label="Orchestrator の Effort"
            value={config.orchestrator.effort ?? ""}
            options={[
              ["", `エージェントと同じ（${config.agents.claude.effort}）`],
              ...CLAUDE_EFFORTS.map((one) => [one, one] as const),
            ]}
            onChange={(next) => {
              update({
                ...config,
                orchestrator: {
                  ...config.orchestrator,
                  effort: next === "" ? undefined : next,
                },
              });
            }}
          />
        </Row>
        {PURPOSES.map((purpose) => (
          <Row
            key={purpose}
            label={PURPOSE_LABELS[purpose]}
            help={PURPOSE_HELP[purpose]}
          >
            <TokenList
              label={`Orchestrator の ${purpose} プロファイル`}
              addLabel="プロファイルを追加"
              values={config.orchestrator.purposes[purpose] ?? []}
              placeholder="プロファイル ID"
              validate={(next) => {
                const named = config.agentProfiles.find(
                  (one) => one.id === next.trim(),
                );
                if (named === undefined)
                  return `${next.trim()} という名前のエージェントプロファイルはありません。`;
                return undefined;
              }}
              onChange={(next) => {
                const purposes = { ...config.orchestrator.purposes };
                const ids = next
                  .map((one) => one.trim())
                  .filter((one) => one !== "");
                if (ids.length === 0) delete purposes[purpose];
                else purposes[purpose] = ids;
                update({
                  ...config,
                  orchestrator: { ...config.orchestrator, purposes },
                });
              }}
            />
          </Row>
        ))}
        <Row
          label="イベントメッセージ"
          help="{EVENT} はイベントの行に、{EVENT_JSON} はその JSON に置き換わる。"
        >
          <TextField
            label="Orchestrator のイベントメッセージ"
            value={config.orchestrator.eventPrompt}
            placeholder={DEFAULT_EVENT_PROMPT}
            validate={(next) =>
              promptProblem(next) ? ORCHESTRATOR_PROMPT_RULE : undefined
            }
            onCommit={(eventPrompt) => {
              update({
                ...config,
                orchestrator: { ...config.orchestrator, eventPrompt },
              });
            }}
          />
        </Row>
        <Row label="メンバーの指針" help="リーダーの憲章に入る。">
          <TextArea
            label="Orchestrator のメンバーの指針"
            rows={5}
            value={config.orchestrator.workerGuide ?? ""}
            placeholder="実装は通常は Sonnet、重ければ Opus。レビュー系は Codex が得意。調査は…"
            onCommit={(next) => {
              update({
                ...config,
                orchestrator: {
                  ...config.orchestrator,
                  workerGuide: next.trim() === "" ? undefined : next,
                },
              });
            }}
          />
        </Row>
        <Row
          label="開始メッセージ"
          help="空: init イベントのイベントメッセージ。"
        >
          <TextField
            label="Orchestrator の開始メッセージ"
            value={config.orchestrator.initPrompt ?? ""}
            placeholder="init 用のイベントメッセージ"
            validate={(next) =>
              next !== "" && promptProblem(next)
                ? ORCHESTRATOR_PROMPT_RULE
                : undefined
            }
            onCommit={(next) => {
              update({
                ...config,
                orchestrator: {
                  ...config.orchestrator,
                  initPrompt: next === "" ? undefined : next,
                },
              });
            }}
          />
        </Row>
        <Row label="イベント" help="カンマ区切り。!type で除外。空: すべて。">
          <TextField
            label="Orchestrator のイベント"
            value={
              sameList(config.orchestrator.events, DEFAULT_ORCHESTRATOR_EVENTS)
                ? ""
                : config.orchestrator.events.join(", ")
            }
            placeholder={DEFAULT_ORCHESTRATOR_EVENTS.join(", ")}
            mono
            validate={(next) =>
              splitList(next).some(eventPatternProblem)
                ? ORCHESTRATOR_EVENTS_RULE
                : undefined
            }
            onCommit={(next) => {
              const events = splitList(next);
              update({
                ...config,
                orchestrator: {
                  ...config.orchestrator,
                  events:
                    events.length === 0
                      ? [...DEFAULT_ORCHESTRATOR_EVENTS]
                      : events,
                },
              });
            }}
          />
        </Row>
        <Row
          label="許可"
          help="カンマ区切り。取り返しのつかない操作（push、merge など）は許可しない。"
        >
          <TextField
            label="Orchestrator の許可"
            value={
              sameList(
                config.orchestrator.permissions,
                DEFAULT_ORCHESTRATOR_PERMISSIONS,
              )
                ? ""
                : config.orchestrator.permissions.join(", ")
            }
            placeholder={DEFAULT_ORCHESTRATOR_PERMISSIONS.join(", ")}
            mono
            validate={(next) =>
              splitList(next)
                .map(permissionProblem)
                .find((one) => one !== undefined)
            }
            onCommit={(next) => {
              const permissions = splitList(next);
              update({
                ...config,
                orchestrator: {
                  ...config.orchestrator,
                  permissions:
                    permissions.length === 0
                      ? [...DEFAULT_ORCHESTRATOR_PERMISSIONS]
                      : permissions,
                },
              });
            }}
          />
        </Row>
        <Row
          label="節約のしきい値"
          help="プランの枠がこれ以上になると Full から Saving に切り替わり、リセットで戻る。"
        >
          <TextField
            label="Orchestrator の節約のしきい値"
            value={
              config.orchestrator.savingThreshold === DEFAULT_SAVING_THRESHOLD
                ? ""
                : String(config.orchestrator.savingThreshold)
            }
            placeholder={String(DEFAULT_SAVING_THRESHOLD)}
            mono
            validate={(next) =>
              next !== "" && savingThresholdProblem(Number(next.trim()))
                ? ORCHESTRATOR_SAVING_THRESHOLD_RULE
                : undefined
            }
            onCommit={(next) => {
              update({
                ...config,
                orchestrator: {
                  ...config.orchestrator,
                  savingThreshold:
                    next.trim() === ""
                      ? DEFAULT_SAVING_THRESHOLD
                      : Number(next.trim()),
                },
              });
            }}
          />
        </Row>
        <Row
          label="実行中のタスク"
          help="Full での上限。Saving と Off では 2。"
        >
          <TextField
            label="Orchestrator の実行中のタスク"
            value={
              config.orchestrator.maxRunning === DEFAULT_MAX_RUNNING
                ? ""
                : String(config.orchestrator.maxRunning)
            }
            placeholder={String(DEFAULT_MAX_RUNNING)}
            mono
            validate={(next) =>
              next !== "" && maxRunningProblem(Number(next.trim()))
                ? ORCHESTRATOR_MAX_RUNNING_RULE
                : undefined
            }
            onCommit={(next) => {
              update({
                ...config,
                orchestrator: {
                  ...config.orchestrator,
                  maxRunning:
                    next.trim() === ""
                      ? DEFAULT_MAX_RUNNING
                      : Number(next.trim()),
                },
              });
            }}
          />
        </Row>
        <SwitchRow
          label="夜間の自動オフ"
          help="時間帯の毎正時に Off にする。自動で戻すことはない。"
          checked={config.orchestrator.autoOff.enabled}
          onChange={(enabled) => {
            update({
              ...config,
              orchestrator: {
                ...config.orchestrator,
                autoOff: { ...config.orchestrator.autoOff, enabled },
              },
            });
          }}
        />
        {config.orchestrator.autoOff.enabled ? (
          <Row label="夜間の時間帯" help="終了時刻は含まない。">
            {(["from", "until"] as const).map((end) => (
              <TextField
                key={end}
                label={`夜間の自動オフ ${end}`}
                value={config.orchestrator.autoOff[end]}
                placeholder={DEFAULT_AUTO_OFF[end]}
                mono
                validate={(next) => {
                  const autoOff = {
                    ...config.orchestrator.autoOff,
                    [end]:
                      next.trim() === "" ? DEFAULT_AUTO_OFF[end] : next.trim(),
                  };
                  return autoOffProblem(autoOff) === undefined
                    ? undefined
                    : ORCHESTRATOR_AUTO_OFF_RULE;
                }}
                onCommit={(next) => {
                  update({
                    ...config,
                    orchestrator: {
                      ...config.orchestrator,
                      autoOff: {
                        ...config.orchestrator.autoOff,
                        [end]:
                          next.trim() === ""
                            ? DEFAULT_AUTO_OFF[end]
                            : next.trim(),
                      },
                    },
                  });
                }}
              />
            ))}
          </Row>
        ) : null}
        <SwitchRow
          label="配信ごとにフォーク"
          help="オフ: すべての配信を Orchestrator 自身に送る。"
          checked={config.orchestrator.forkDeliveries}
          onChange={(forkDeliveries) => {
            update({
              ...config,
              orchestrator: { ...config.orchestrator, forkDeliveries },
            });
          }}
        />
        <Row
          label="GitHub Projects"
          help="OWNER/NUMBER をカンマ区切り。DevHub は読み込むだけ。"
        >
          <TextField
            label="Orchestrator の GitHub Projects"
            value={config.orchestrator.githubProjects.join(", ")}
            placeholder="my-org/7"
            mono
            validate={(next) =>
              splitList(next).some(projectRefProblem)
                ? ORCHESTRATOR_GITHUB_RULE
                : undefined
            }
            onCommit={(next) => {
              update({
                ...config,
                orchestrator: {
                  ...config.orchestrator,
                  githubProjects: splitList(next),
                },
              });
            }}
          />
        </Row>
        <Row label="GitHub の取得間隔">
          <TextField
            label="Orchestrator の GitHub の取得間隔"
            value={
              config.orchestrator.githubInterval === DEFAULT_GITHUB_INTERVAL
                ? ""
                : config.orchestrator.githubInterval
            }
            placeholder={DEFAULT_GITHUB_INTERVAL}
            mono
            validate={(next) =>
              next !== "" && intervalProblem(next, MIN_GITHUB_INTERVAL_MS)
                ? ORCHESTRATOR_GITHUB_RULE
                : undefined
            }
            onCommit={(next) => {
              update({
                ...config,
                orchestrator: {
                  ...config.orchestrator,
                  githubInterval: next === "" ? DEFAULT_GITHUB_INTERVAL : next,
                },
              });
            }}
          />
        </Row>
        <Row
          label="タイマー"
          help="name=interval をカンマ区切り（tick=5m, sweep=1h）。"
        >
          <TextField
            label="Orchestrator のタイマー"
            value={config.orchestrator.timers
              .map((timer) => `${timer.name}=${timer.interval}`)
              .join(", ")}
            placeholder="tick=5m"
            mono
            validate={(next) =>
              parseTimers(next) === undefined
                ? ORCHESTRATOR_TIMER_RULE
                : undefined
            }
            onCommit={(next) => {
              update({
                ...config,
                orchestrator: {
                  ...config.orchestrator,
                  timers: parseTimers(next) ?? [],
                },
              });
            }}
          />
        </Row>
      </Group>

      <Group heading="サイドバー">
        <Row label="密度">
          <Popup
            label="サイドバーの密度"
            value={config.appearance.sidebarDensity}
            options={[
              ["compact", "コンパクト"],
              ["comfortable", "ゆったり"],
            ]}
            onChange={(sidebarDensity) => {
              update({
                ...config,
                appearance: { ...config.appearance, sidebarDensity },
              });
            }}
          />
        </Row>
      </Group>

      <Group
        heading="エージェントペーン"
        note="このフォント・サイズ・行の高さは Editor にも使われる。フォントは DevHub 全体の等幅フォントにもなる。"
      >
        <Row label="フォント">
          <TextField
            label="エージェントペーンのフォントファミリー"
            value={config.appearance.terminalFontFamily}
            placeholder="ui-monospace"
            mono
            validate={(next) =>
              isValidFontFamily(next) ? undefined : FONT_FAMILY_RULE
            }
            onCommit={(terminalFontFamily) => {
              update({
                ...config,
                appearance: { ...config.appearance, terminalFontFamily },
              });
            }}
          />
        </Row>
        <Row label="サイズ">
          <NumberField
            label="エージェントペーンのフォントサイズ"
            value={config.appearance.terminalFontSize}
            min={9}
            max={24}
            unit="pt"
            onCommit={(terminalFontSize) => {
              update({
                ...config,
                appearance: { ...config.appearance, terminalFontSize },
              });
            }}
          />
        </Row>
        <Row label="行の高さ" help="フォント本来の行の高さに対する倍率。">
          <NumberField
            label="エージェントペーンの行の高さ"
            value={config.appearance.terminalLineHeight}
            min={1}
            max={2}
            unit="×"
            onCommit={(terminalLineHeight) => {
              update({
                ...config,
                appearance: { ...config.appearance, terminalLineHeight },
              });
            }}
          />
        </Row>
        <SwitchRow
          label="文字を太くする"
          checked={config.appearance.terminalFontThicken}
          onChange={(terminalFontThicken) => {
            update({
              ...config,
              appearance: { ...config.appearance, terminalFontThicken },
            });
          }}
        />
        <Row label="スクロール速度">
          <NumberField
            label="エージェントペーンのスクロール速度"
            value={config.appearance.terminalScrollSensitivity}
            min={0.1}
            max={20}
            unit="×"
            onCommit={(terminalScrollSensitivity) => {
              update({
                ...config,
                appearance: { ...config.appearance, terminalScrollSensitivity },
              });
            }}
          />
        </Row>
        <Row label="余白">
          <NumberField
            label="エージェントペーンの余白"
            value={config.appearance.terminalMargin}
            min={0}
            max={64}
            unit="px"
            onCommit={(terminalMargin) => {
              update({
                ...config,
                appearance: { ...config.appearance, terminalMargin },
              });
            }}
          />
        </Row>
      </Group>
    </Form>
  );
}

// -------------------------------------------------------------- workspaces

/** The first `source-n` nobody is using, so a new entry is never a duplicate. */
function freeId(prefix: string, taken: readonly string[]): string {
  for (let n = 1; ; n += 1) {
    const candidate = `${prefix}-${String(n)}`;
    if (!taken.includes(candidate)) return candidate;
  }
}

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

export function WorkspacesSection({
  config,
  update,
  onReset,
}: {
  /** Absent while there is nothing to reset against yet. */
  readonly onReset?: () => void;
  readonly config: SettingsConfig;
  readonly update: Update;
}) {
  const sources = config.workspaceSources;
  const [wanted, setWanted] = useState(0);
  const selected =
    sources.length === 0 ? undefined : Math.min(wanted, sources.length - 1);
  const source = selected === undefined ? undefined : sources[selected];

  const replace = (next: SettingsWorkspaceSourceWire) => {
    update({
      ...config,
      workspaceSources: sources.map((item, position) =>
        position === selected ? next : item,
      ),
    });
  };

  const otherIds = sources
    .filter((_, position) => position !== selected)
    .map((item) => item.id);

  return (
    <Collection
      label="ワークスペースのソース"
      entries={sources.map((item) => ({
        key: item.id,
        title: item.id,
        note: sourceNote(item),
        glyph: item.type === "command" ? <CommandGlyph /> : <FolderGlyph />,
      }))}
      selected={selected}
      onSelect={setWanted}
      addLabel="ソースを追加"
      onAdd={() => {
        setWanted(sources.length);
        update({
          ...config,
          workspaceSources: [
            ...sources,
            emptySourceOfKind(
              "filesystem",
              freeId(
                "source",
                sources.map((item) => item.id),
              ),
            ),
          ],
        });
      }}
      removeLabel="ソースを削除"
      onRemove={() => {
        update({
          ...config,
          workspaceSources: sources.filter(
            (_, position) => position !== selected,
          ),
        });
      }}
      reset={<ResetLink what="ワークスペースのソース" onReset={onReset} />}
      empty={{
        title: "ワークスペースのソースがありません",
        message: "ワークスペースピッカーが探す場所を追加する。",
      }}
    >
      {source ? (
        <>
          <Group heading="ソース">
            <Row label="識別子">
              <TextField
                label="ワークスペースのソースの識別子"
                value={source.id}
                mono
                validate={(next) =>
                  otherIds.includes(next)
                    ? "その識別子はほかのソースで使われています。"
                    : idProblem(next)
                }
                onCommit={(id) => {
                  replace({ ...source, id });
                }}
              />
            </Row>
            <Row label="種類">
              <Popup
                label="ワークスペースのソースの種類"
                value={source.type}
                options={[
                  ["filesystem", "フォルダ"],
                  ["date", "日付"],
                  ["command", "コマンド"],
                ]}
                onChange={(type) => {
                  replace(emptySourceOfKind(type, source.id));
                }}
              />
            </Row>
          </Group>

          {source.type === "filesystem" ? (
            <>
              <Group heading="探す場所">
                <Row label="フォルダ">
                  <TextField
                    label="ワークスペースのルートのパス"
                    value={source.path}
                    mono
                    placeholder="~/dev"
                    validate={workspacePathProblem}
                    onCommit={(path) => {
                      replace({ ...source, path });
                    }}
                  />
                </Row>
                <DepthRow
                  minDepth={source.minDepth}
                  maxDepth={source.maxDepth}
                  onChange={(minDepth, maxDepth) => {
                    replace({ ...source, minDepth, maxDepth });
                  }}
                />
                <Row label="一致条件">
                  <Popup<MatchChoice>
                    label="一致させる対象"
                    value={choiceOf(source.kinds)}
                    options={MATCH_CHOICES}
                    onChange={(choice) => {
                      replace({ ...source, kinds: kindsOf(choice) });
                    }}
                  />
                </Row>
                <SwitchRow
                  label="隠しフォルダ"
                  checked={source.includeHidden}
                  onChange={(includeHidden) => {
                    replace({ ...source, includeHidden });
                  }}
                />
              </Group>

              <Group heading="除外">
                <WideRow>
                  <TokenList
                    label="除外する名前"
                    addLabel="名前を追加"
                    values={source.excludeNames}
                    placeholder="node_modules"
                    validate={excludeNameProblem}
                    onChange={(excludeNames) => {
                      replace({ ...source, excludeNames });
                    }}
                  />
                </WideRow>
              </Group>
            </>
          ) : source.type === "date" ? (
            <Group
              heading="探す場所"
              note="YYYY、YY、MM、DD、MMDD、HH、mm、ss が日時になる。[ ] 内はそのまま。"
            >
              <Row label="フォルダ">
                <TextField
                  label="日付付きワークスペースのパス"
                  value={source.path}
                  mono
                  placeholder="~/workspace/daily/YYYY/MMDD"
                  validate={dateTemplateProblem}
                  onCommit={(path) => {
                    replace({ ...source, path });
                  }}
                />
              </Row>
              <SwitchRow
                label="存在する前から候補に出す"
                help="オン: まだないフォルダも候補に出し、選ぶと作る。"
                checked={source.createIfMissing}
                onChange={(createIfMissing) => {
                  replace({ ...source, createIfMissing });
                }}
              />
            </Group>
          ) : (
            <>
              <Group heading="コマンド" note="シェルを通さずに実行する。">
                <WideRow>
                  <TokenList
                    label="引数"
                    addLabel="引数を追加"
                    values={source.command}
                    placeholder="ghq"
                    validate={argumentProblem}
                    onChange={(command) => {
                      replace({ ...source, command });
                    }}
                  />
                </WideRow>
              </Group>
              <Group heading="制限">
                <Row label="タイムアウト">
                  <NumberField
                    label="コマンドのタイムアウト"
                    value={source.timeoutMs}
                    min={100}
                    max={30000}
                    unit="ミリ秒"
                    onCommit={(timeoutMs) => {
                      replace({ ...source, timeoutMs });
                    }}
                  />
                </Row>
              </Group>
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
function sourceNote(source: SettingsWorkspaceSourceWire): string {
  return source.type === "command" ? source.command.join(" ") : source.path;
}

/**
 * A source of a given kind, with nothing filled in but something valid in
 * every field.
 *
 * One function for both places a source appears from nothing — the Add button
 * and the kind popup — so a source added and a source switched to are the same
 * source. And every field starts at a value the loader takes: switching the
 * popup used to leave a command source with no command at all, which is a
 * config that cannot be saved, so the file kept the old source while the
 * window showed the new form.
 */
function emptySourceOfKind(
  type: SettingsWorkspaceSourceWire["type"],
  id: string,
): SettingsWorkspaceSourceWire {
  switch (type) {
    case "command":
      // One blank argument rather than none: a row visibly waiting to be typed
      // into, and the shortest thing the loader calls a command source.
      return { type: "command", id, command: [""], timeoutMs: 2000 };
    case "date":
      return {
        type: "date",
        id,
        path: "~/workspace/daily/YYYY/MMDD",
        createIfMissing: true,
      };
    case "filesystem":
      return {
        type: "filesystem",
        id,
        path: "~",
        minDepth: 1,
        maxDepth: 2,
        kinds: ["git_repository"],
        includeHidden: false,
        excludeNames: [],
      };
  }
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
  minDepth,
  maxDepth,
  onChange,
}: {
  readonly minDepth: number;
  readonly maxDepth: number | null;
  readonly onChange: (minDepth: number, maxDepth: number | null) => void;
}) {
  return (
    <Row label="深さ">
      <NumberField
        label="最小の深さ"
        value={minDepth}
        min={0}
        max={16}
        onCommit={(next) => {
          onChange(
            next,
            maxDepth !== null && maxDepth < next ? next : maxDepth,
          );
        }}
      />
      <span className="mac-caption">〜</span>
      <TextField
        label="最大の深さ"
        value={maxDepth === null ? "" : String(maxDepth)}
        narrow
        placeholder={String(minDepth)}
        validate={(next) => {
          if (next.trim().length === 0) return undefined;
          const parsed = Number(next.trim());
          return Number.isInteger(parsed) && parsed >= minDepth && parsed <= 16
            ? undefined
            : `最大の深さは空（最小と同じ）か、${String(minDepth)} から 16 までの整数。`;
        }}
        onCommit={(next) => {
          onChange(
            minDepth,
            next.trim().length === 0 ? null : Number(next.trim()),
          );
        }}
      />
    </Row>
  );
}

// ------------------------------------------------------------------ agents

export function AgentsSection({
  config,
  update,
  onReset,
}: {
  /** Absent while there is nothing to reset against yet. */
  readonly onReset?: () => void;
  readonly config: SettingsConfig;
  readonly update: Update;
}) {
  const profiles = config.agentProfiles;
  const [wanted, setWanted] = useState(0);
  const selected =
    profiles.length === 0 ? undefined : Math.min(wanted, profiles.length - 1);
  const profile = selected === undefined ? undefined : profiles[selected];

  const replace = (next: SettingsAgentProfileWire) => {
    update({
      ...config,
      agentProfiles: profiles.map((item, position) =>
        position === selected ? next : item,
      ),
    });
  };

  const otherIds = profiles
    .filter((_, position) => position !== selected)
    .map((item) => item.id);

  return (
    <Collection
      label="エージェントプロファイル"
      entries={profiles.map((item) => ({
        key: item.id,
        title: item.displayName,
        note: item.id,
        glyph: <AgentGlyph />,
      }))}
      selected={selected}
      onSelect={setWanted}
      addLabel="プロファイルを追加"
      onAdd={() => {
        setWanted(profiles.length);
        update({
          ...config,
          agentProfiles: [
            ...profiles,
            {
              id: freeId(
                "agent",
                profiles.map((item) => item.id),
              ),
              displayName: "新規エージェント",
              kind: "codex",
              command: "codex",
              args: [],
              env: {},
              secrets: {},
              presentation: "default",
              hidden: false,
              description: "",
              advisor: "",
              bare: false,
            },
          ],
        });
      }}
      removeLabel="プロファイルを削除"
      onRemove={() => {
        update({
          ...config,
          agentProfiles: profiles.filter(
            (_, position) => position !== selected,
          ),
        });
      }}
      reset={<ResetLink what="エージェントプロファイル" onReset={onReset} />}
      empty={{
        title: "エージェントプロファイルがありません",
        message: "起動するプログラムと引数を追加する。",
      }}
    >
      {profile ? (
        <>
          <Group heading="プロファイル">
            <Row label="名前">
              <TextField
                label="エージェントの表示名"
                value={profile.displayName}
                validate={displayNameProblem}
                onCommit={(displayName) => {
                  replace({ ...profile, displayName });
                }}
              />
            </Row>
            <Row label="識別子" help="config.toml での名前。">
              <TextField
                label="エージェントプロファイルの識別子"
                value={profile.id}
                mono
                validate={(next) =>
                  otherIds.includes(next)
                    ? "その識別子はほかのプロファイルで使われています。"
                    : idProblem(next)
                }
                onCommit={(id) => {
                  replace({ ...profile, id });
                }}
              />
            </Row>
            <Row label="コマンド" help="ターミナルと同じ PATH から探す。">
              <TextField
                label="エージェントのコマンド"
                value={profile.command}
                mono
                validate={(next) =>
                  next.trim().length === 0
                    ? "エージェントプロファイルには実行するコマンドが必要です。"
                    : undefined
                }
                onCommit={(command) => {
                  replace({ ...profile, command });
                }}
              />
            </Row>
            <Row
              label="ランタイム"
              help="DevHub が状態を読み取る方法を決める。"
            >
              <Popup
                label="エージェントのランタイム"
                value={profile.kind}
                options={[
                  ["codex", "Codex"],
                  ["claude", "Claude"],
                  ["cursor", "Cursor"],
                  ["opencode", "OpenCode"],
                  ["acp", "ACP エージェント（GUI のみ）"],
                  ["custom", "その他（状態なし）"],
                ]}
                onChange={(kind) => {
                  // A kind without the profile's presentation takes the first
                  // it has (a kind with no GUI the terminal, `acp` the GUI),
                  // on screen in the row below, rather than keeping a
                  // presentation the file would refuse.
                  replace({
                    ...profile,
                    kind,
                    presentation:
                      profile.presentation === "default" ||
                      presentationsFor(kind).includes(profile.presentation)
                        ? profile.presentation
                        : presentationsFor(kind)[0]!,
                  });
                }}
              />
            </Row>
            <Row
              label="表示方法"
              help="GUI は Claude・Codex・OpenCode・Cursor・ACP エージェントのみ。ACP エージェントは GUI のみ。"
            >
              <Popup
                label="エージェントの表示方法"
                value={profile.presentation}
                options={[
                  [
                    "default",
                    `デフォルト（${PRESENTATION_NAMES[defaultPresentationOf(profile.kind, config.agents.defaultPresentation)]}）`,
                  ] as const,
                  ...presentationsFor(profile.kind).map(
                    (presentation) =>
                      [presentation, PRESENTATION_NAMES[presentation]] as const,
                  ),
                ]}
                onChange={(presentation) => {
                  replace({ ...profile, presentation });
                }}
              />
            </Row>
            <SwitchRow
              label="非表示"
              help="Orchestrator は引き続き使える (用途とメンバーの選択)。"
              checked={profile.hidden}
              onChange={(hidden) => {
                replace({ ...profile, hidden });
              }}
            />
            <Row
              label="説明"
              help="得意・不得意。リーダーはメンバーを起動するたびに、これと残りの使用量からプロファイルを選ぶ。"
            >
              <TextField
                label="プロファイルの説明"
                value={profile.description}
                placeholder="得意な作業と不得意な作業"
                validate={(next) =>
                  next.length > 300 ? "300 文字以内。" : undefined
                }
                onCommit={(description) => {
                  replace({ ...profile, description });
                }}
              />
            </Row>
            {profile.kind === "claude" || profile.kind === "codex" ? (
              <SwitchRow
                label="素の起動"
                help="ツールなし・最小のシステムプロンプトで GUI セッションを起動する。設定・MCP・スキル・フック・DevHub の指示を読まない。文章だけの短い問い向け。"
                checked={profile.bare}
                onChange={(bare) => {
                  replace({ ...profile, bare });
                }}
              />
            ) : null}
            {profile.kind === "claude" ? (
              <Row label="Advisor" help="Advisor に使うモデル。空ならなし。">
                <TextField
                  label="プロファイルの Advisor"
                  value={profile.advisor}
                  placeholder="opus"
                  onCommit={(advisor) => {
                    replace({ ...profile, advisor });
                  }}
                />
              </Row>
            ) : null}
          </Group>

          <Group heading="引数">
            <WideRow>
              <TokenList
                label="引数"
                addLabel="引数を追加"
                values={profile.args}
                placeholder="--model"
                validate={argumentProblem}
                onChange={(args) => {
                  replace({ ...profile, args });
                }}
              />
            </WideRow>
          </Group>

          <Group heading="環境" note="このマシンにだけ保存する。">
            <WideRow>
              <EnvironmentList
                env={profile.env}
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

const PRESENTATION_NAMES = {
  tui: "ターミナル（TUI）",
  gui: "GUI",
} as const;

/** What `Default` comes to for a kind — `profilePresentation` in `model/config.ts`. */
function defaultPresentationOf(
  kind: SettingsAgentProfileWire["kind"],
  wanted: "tui" | "gui",
): "tui" | "gui" {
  const offered = presentationsFor(kind);
  return offered.includes(wanted) ? wanted : offered[0]!;
}

/**
 * A variable name nobody is using. Underscores, not dashes: an environment
 * name is not an identifier, and `VAR-1` would be refused on sight.
 */
function freeEnvName(taken: readonly string[]): string {
  for (let n = 1; ; n += 1) {
    const candidate = `VARIABLE_${String(n)}`;
    if (!taken.includes(candidate)) return candidate;
  }
}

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
  onChange,
}: {
  readonly env: Record<string, string>;
  readonly onChange: (next: Record<string, string>) => void;
}) {
  const entries = Object.entries(env);
  const commit = (next: (readonly [string, string])[]) => {
    onChange(Object.fromEntries(next));
  };

  return (
    <div className="sf-tokens" aria-label="環境">
      {entries.map(([key, value], index) => (
        <div className="sf-token sf-token-pair" key={index}>
          <TextField
            label={`環境変数 ${String(index + 1)} の名前`}
            value={key}
            mono
            validate={(next) =>
              entries.some(
                ([other], position) => position !== index && other === next,
              )
                ? "その変数はすでに上で設定されています。"
                : environmentNameProblem(next)
            }
            onCommit={(name) => {
              commit(
                entries.map((entry, position) =>
                  position === index ? ([name, value] as const) : entry,
                ),
              );
            }}
          />
          <TextField
            label={`${key} の値`}
            value={value}
            mono
            validate={argumentProblem}
            onCommit={(next) => {
              commit(
                entries.map((entry, position) =>
                  position === index ? ([key, next] as const) : entry,
                ),
              );
            }}
          />
          <button
            type="button"
            className="mac-icon-button"
            aria-label={`${key} を削除`}
            onClick={() => {
              commit(entries.filter((_, position) => position !== index));
            }}
          >
            <svg viewBox="0 0 16 16" aria-hidden="true" className="sf-glyph">
              <path d="M4 8h8" />
            </svg>
          </button>
        </div>
      ))}
      {entries.length === 0 ? (
        <p className="sf-note mac-caption">なし。</p>
      ) : null}
      <button
        type="button"
        className="mac-button sf-token-add"
        data-kind="quiet"
        onClick={() => {
          commit([...entries, [freeEnvName(Object.keys(env)), ""]]);
        }}
      >
        変数を追加
      </button>
    </div>
  );
}

// ---------------------------------------------------------------- terminal

/** `[terminal] mac_option_is_meta` as the Option key popup spells it. */
type OptionChoice = "false" | "left" | "true";

export function TerminalSection({
  config,
  update,
  socketDraft,
  onSocketDraft,
  onSocketChange,
  effectiveSocket,
  busy,
  onReset,
}: {
  /** Absent while there is nothing to reset against yet. */
  readonly onReset?: () => void;
  readonly config: SettingsConfig;
  readonly update: Update;
  readonly socketDraft: string;
  readonly onSocketDraft: (next: string) => void;
  readonly onSocketChange: () => void;
  readonly effectiveSocket: string;
  readonly busy: boolean;
}) {
  const args = config.runtimes.tmuxArgs;
  const setArgs = (option: "-u" | "-2", on: boolean) => {
    update({
      ...config,
      runtimes: {
        ...config.runtimes,
        tmuxArgs: on
          ? [...args.filter((item) => item !== option), option]
          : args.filter((item) => item !== option),
      },
    });
  };
  const asked = socketDraft.trim();
  const moved = asked.length > 0 && asked !== effectiveSocket;

  return (
    <Form reset={<ResetLink what="ターミナルの設定" onReset={onReset} />}>
      {/*
        The one setting in this window that is a decision rather than a value.
        Everything above applies where it is typed; DevHub's live sessions are
        on this socket, so moving to another one moves them — the field holds
        what is being asked for, and the button (with the ellipsis a Mac uses to
        say "this will ask first") is what actually moves them.
      */}
      <Group
        heading="tmux"
        note="ソケットを変えると、そこにある DevHub のセッションを閉じる。"
      >
        <Row
          label="ソケット"
          help={
            moved
              ? `未反映 — DevHub はまだ「${effectiveSocket}」を使っています。`
              : undefined
          }
        >
          <TextField
            label="tmux のソケット名"
            value={socketDraft}
            mono
            validate={socketProblem}
            onCommit={onSocketDraft}
            trailing={
              <button
                type="button"
                className="mac-button"
                disabled={busy || !moved || socketProblem(asked) !== undefined}
                onClick={onSocketChange}
              >
                変更…
              </button>
            }
          />
        </Row>
        <Row label="オプション">
          <div className="sf-checks">
            <label className="sf-check">
              <input
                type="checkbox"
                className="mac-checkbox"
                checked={args.includes("-u")}
                onChange={(event) => {
                  setArgs("-u", event.target.checked);
                }}
              />
              <span>
                UTF-8 を強制 <code className="mac-mono">-u</code>
              </span>
            </label>
            <label className="sf-check">
              <input
                type="checkbox"
                className="mac-checkbox"
                checked={args.includes("-2")}
                onChange={(event) => {
                  setArgs("-2", event.target.checked);
                }}
              />
              <span>
                256 色を強制 <code className="mac-mono">-2</code>
              </span>
            </label>
          </div>
        </Row>
      </Group>

      <Group heading="キー">
        <Row
          label="Option キー"
          help="Meta では Option で入力する文字（Option+¥ の \ など）を打てなくなる。"
        >
          <Popup
            label="Option キー"
            value={String(config.terminal.macOptionIsMeta) as OptionChoice}
            options={[
              ["false", "文字を入力"],
              ["left", "左 Option を Meta に"],
              ["true", "両方を Meta に"],
            ]}
            onChange={(choice) => {
              update({
                ...config,
                terminal: {
                  ...config.terminal,
                  macOptionIsMeta:
                    choice === "left" ? "left" : choice === "true",
                },
              });
            }}
          />
        </Row>
      </Group>

      <Group heading="クリップボード">
        <SwitchRow
          label="ホストからのペースト"
          help="オン: ホスト上のあなたのプログラムがこの Mac のクリップボードを読める。"
          checked={config.terminal.remoteClipboardRead}
          onChange={(remoteClipboardRead) => {
            update({
              ...config,
              terminal: { ...config.terminal, remoteClipboardRead },
            });
          }}
        />
      </Group>

      <Group heading="エージェント">
        <Row
          label="エージェントの操作"
          help={`各ワークスペースはこの値で始まり、ステータスバーでワークスペースごとに変えられる（DevHub を終了するまで）。${TERMINAL_ACCESS.map((one) => `${one.label}: ${one.hint}`).join(" ")}`}
        >
          <Popup
            label="エージェントの操作"
            value={config.terminal.agentAccess}
            options={TERMINAL_ACCESS.map(
              (one) => [one.access, one.label] as const,
            )}
            onChange={(agentAccess) => {
              update({
                ...config,
                terminal: { ...config.terminal, agentAccess },
              });
            }}
          />
        </Row>
      </Group>
    </Form>
  );
}

// ---------------------------------------------------------------- advanced

function ResolvedValue({
  value,
}: {
  readonly value: SettingsRuntimeWire["resolved"]["shell"];
}) {
  if (value.kind === "unavailable") {
    // "Not found" alone left a person with nothing to act on: it named neither
    // the program nor the search. The sentence is composed in one place for
    // every surface that reports a missing runtime.
    return (
      <span className="sf-resolved-missing">
        {runtimeUnavailableMessage(value)}
      </span>
    );
  }
  return <code className="mac-mono sf-resolved">{value.value}</code>;
}

export function AdvancedSection({
  config,
  update,
  runtime,
  diagnostics,
  onRecheck,
  onOpenLogs,
  onCopyDiagnostics,
  status,
  busy,
  onReset,
}: {
  /** Absent while there is nothing to reset against yet. */
  readonly onReset?: () => void;
  readonly config: SettingsConfig;
  readonly update: Update;
  readonly runtime: SettingsRuntimeWire;
  readonly diagnostics: SettingsSnapshot["diagnostics"];
  readonly onRecheck: () => void;
  readonly onOpenLogs: () => void;
  readonly onCopyDiagnostics: () => void;
  readonly status?: string;
  readonly busy: boolean;
}) {
  const fields = [
    ["shell", "シェル"],
    ["git", "Git"],
  ] as const;

  return (
    <Form reset={<ResetLink what="詳細設定" onReset={onReset} />}>
      <Group heading="プログラム" note="名前だけなら PATH から探す。">
        {fields.map(([field, label]) => (
          <Row
            key={field}
            label={label}
            help={<ResolvedValue value={runtime.resolved[field]} />}
          >
            <TextField
              label={`${label} コマンド`}
              value={config.runtimes[field]}
              mono
              validate={runtimeProblem}
              onCommit={(next) => {
                update({
                  ...config,
                  runtimes: { ...config.runtimes, [field]: next },
                });
              }}
            />
          </Row>
        ))}
        {/*
          Not a setting: DevHub runs its own tmux, inside the app, never one
          from the PATH (the same one an SSH host is given).
        */}
        <Row label="tmux" help="PATH 上の tmux は使わない。">
          <ResolvedValue value={runtime.resolved.tmux} />
        </Row>
      </Group>

      <Group heading="診断">
        <Row label="このセッション">
          <code className="mac-mono">{diagnostics.sessionId}</code>
        </Row>
        <Row label="前回の終了">
          <span>
            {diagnostics.previousExit === "clean"
              ? "正常"
              : diagnostics.previousExit === "unclean"
                ? "異常"
                : "不明"}
          </span>
        </Row>
        <Row>
          <div className="sf-actions">
            <button
              type="button"
              className="mac-button"
              onClick={onRecheck}
              disabled={busy}
            >
              再確認
            </button>
            <button
              type="button"
              className="mac-button"
              onClick={onOpenLogs}
              disabled={busy}
            >
              ログを Finder で表示
            </button>
            <button
              type="button"
              className="mac-button"
              onClick={onCopyDiagnostics}
              disabled={busy}
            >
              概要をコピー
            </button>
            {status ? (
              <span className="mac-caption" role="status" aria-live="polite">
                {status}
              </span>
            ) : null}
          </div>
        </Row>
      </Group>
    </Form>
  );
}

// ------------------------------------------------------------------ shared

/**
 * A screen that is a form: one centred column, scrolling on its own.
 *
 * `reset` is the screen's way back to DevHub's defaults, and it is a slot here
 * rather than a group at the end of every section for the reason `ResetLink`
 * gives: it is not one of the things the form sets, so it does not stand in
 * the column of them. It leads the column instead, at the trailing edge, on
 * the line the first group's heading starts.
 */
function Form({
  reset,
  children,
}: {
  readonly reset?: React.ReactNode;
  readonly children: React.ReactNode;
}) {
  return (
    <div className="sf-form">
      <div className="sf-column">
        {reset ? <div className="sf-screen-head">{reset}</div> : null}
        {children}
      </div>
    </div>
  );
}

/**
 * The id a new action gets, and the only place one is ever chosen.
 *
 * An id is DevHub's name for an action, not the person's: the display name is
 * the human-facing one, and this is what the file keys the table on. So it is
 * generated once and never changes — which is what this screen used to let
 * somebody do, and a changed key is a new table, so renaming an action left
 * the old one in the file and the next read found two.
 *
 * A UUID, prefixed because an identifier in this configuration starts with a
 * letter (`model/config.ts`, `validateId`) and a UUID may start with a digit.
 * The prefix carries no meaning and nothing reads it — an id somebody typed by
 * hand years ago is just as opaque, and stays exactly as they wrote it.
 */
function newActionId(): string {
  return `action-${crypto.randomUUID()}`;
}

function ActionGlyph() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true" focusable="false">
      <path d="M8.6 1.8 3.2 9.2h3.4l-1 5 5.4-7.4H7.6z" />
    </svg>
  );
}

/**
 * What DevHub says to an agent when it starts work on the person's behalf.
 *
 * A list of actions, one to a row, with the wording on the right. They are the
 * person's own — "work on it", "review it" — and they are a list rather than a
 * fixed pair because how somebody starts work is not something DevHub knows.
 *
 * What makes a list possible is that they all have one trigger: the Issue flow
 * asks which action to start with, so an action somebody adds here has
 * somewhere to be chosen from. That is the whole of why this screen has a plus
 * and the earlier version of it did not.
 */
export function ActionsSection({
  config,
  update,
  onReset,
}: {
  readonly config: SettingsConfig;
  readonly update: Update;
  readonly onReset?: () => void;
}) {
  /**
   * The actions in tree order: by trigger, then in each trigger's own order.
   *
   * The heading is drawn from the entries, so a trigger nobody has an action
   * for has no branch. That is not a gap: `+` adds beside what is selected and
   * the Trigger popup moves it, so putting the first push action somewhere is
   * two controls that already exist rather than a branch that has to be
   * selectable — and there is one inspector, which a selectable branch would
   * have nothing to put in.
   */
  const actions = ACTION_TRIGGERS.flatMap((trigger) =>
    config.agentActions.filter((action) => action.trigger === trigger),
  );
  const [wanted, setWanted] = useState(0);
  const selected =
    actions.length === 0 ? undefined : Math.min(wanted, actions.length - 1);
  const action = selected === undefined ? undefined : actions[selected];
  // Which branch `+` adds to: the trigger of whatever is selected. The tree has
  // no selectable branches, so the selected leaf is the only thing that can say
  // which branch is being worked in.
  const trigger: AgentActionTrigger = action?.trigger ?? "issue";

  const replace = (next: SettingsAgentActionWire) => {
    update({
      ...config,
      agentActions: actions.map((item, position) =>
        position === selected ? next : item,
      ),
    });
  };

  return (
    <Collection
      label="Agent Action"
      entries={actions.map((item) => ({
        key: `${item.trigger}:${item.id}`,
        title: item.enabled ? item.displayName : `${item.displayName}（オフ）`,
        // The first line of the wording, which tells two actions apart at a
        // glance far better than their names do.
        note: item.template.split("\n")[0],
        glyph: <ActionGlyph />,
        group: TRIGGER_NAMES[item.trigger],
      }))}
      selected={selected}
      onSelect={setWanted}
      addLabel="アクションを追加"
      onAdd={() => {
        const id = newActionId();
        // At the end of its own group, which is where a new button appears in
        // the row it will be drawn in — not at the end of a list whose order
        // spans four different triggers.
        const last = actions.map((item) => item.trigger).lastIndexOf(trigger);
        const at = last === -1 ? actions.length : last + 1;
        const next = [...actions];
        next.splice(at, 0, {
          trigger,
          id,
          displayName: "新規アクション",
          template: `{{${ACTION_VARIABLES[trigger][0] ?? "BRANCH"}}}\n`,
          confirmBeforeSend: true,
          button: isSmartButtonTrigger(trigger),
          enabled: true,
        });
        setWanted(at);
        update({ ...config, agentActions: next });
      }}
      removeLabel="アクションを削除"
      onRemove={() => {
        update({
          ...config,
          agentActions: actions.filter((_, position) => position !== selected),
        });
      }}
      reset={<ResetLink what="Agent Action" onReset={onReset} />}
      onMove={(direction) => {
        if (selected === undefined) return;
        const target = selected + direction;
        // Only within the group. An action dragged from "commit" into "push"
        // would be a different action, not the same one moved, and the tree
        // would have silently rewritten what fires it.
        if (actions[target]?.trigger !== trigger) return;
        const next = [...actions];
        const [moved] = next.splice(selected, 1);
        if (moved) next.splice(target, 0, moved);
        setWanted(target);
        update({ ...config, agentActions: next });
      }}
      empty={{
        title: "Agent Action がありません",
        message: "Issue の着手時や Smart Buttons で送る文面を追加する。",
      }}
    >
      {action ? (
        <>
          <Group heading="アクション">
            <Row label="名前">
              <TextField
                label="Agent Action の名前"
                value={action.displayName}
                placeholder="Issue に取り組む"
                validate={displayNameProblem}
                onCommit={(displayName) => {
                  replace({ ...action, displayName });
                }}
              />
            </Row>
            <Row label="トリガー">
              <Popup
                label="Agent Action のトリガー"
                value={action.trigger}
                options={ACTION_TRIGGERS.map(
                  (one) => [one, TRIGGER_NAMES[one]] as const,
                )}
                onChange={(next) => {
                  // An action moved onto a Smart Button trigger is drawn as
                  // one unless it already said otherwise there; moved onto the
                  // Issue flow, it has no button to draw.
                  replace({
                    ...action,
                    trigger: next,
                    button:
                      isSmartButtonTrigger(next) &&
                      (!isSmartButtonTrigger(action.trigger) || action.button),
                  });
                }}
              />
            </Row>
            {/* Per action, because whether a sentence is worth re-reading is a
                property of the sentence. Off means the wording goes straight to
                the agent the moment its prompt settles; on means it is put on
                screen first and nothing is sent until it is confirmed. */}
            <SwitchRow
              label="送信前に確認"
              checked={action.confirmBeforeSend}
              onChange={(confirmBeforeSend) => {
                replace({ ...action, confirmBeforeSend });
              }}
            />
            {/* Whether the pane offers it unasked. The Agent actions sheet
                lists it either way; this is only about the button. */}
            {isSmartButtonTrigger(action.trigger) ? (
              <SwitchRow
                label="Smart Buttons として表示"
                help="条件を満たす間、待機中のエージェントのペーンに出す。"
                checked={action.button}
                onChange={(button) => {
                  replace({ ...action, button });
                }}
              />
            ) : null}
            {/* How an action DevHub ships is taken away. Deleting it from the
                file no longer means anything — built-ins are merged in by id,
                which is what stops a configuration written today from losing an
                action DevHub adds next month — so "gone" is said out loud. */}
            <SwitchRow
              label="このアクションを提供"
              help="オフにしても文面は残る。"
              checked={action.enabled}
              onChange={(enabled) => {
                replace({ ...action, enabled });
              }}
            />
          </Group>

          <Group
            heading="メッセージ"
            // Which names are offered depends on what fires this action, and it
            // has to: an action fired from a workspace row knows the branch it
            // is standing on and has no Issue to name, so advertising
            // `{{ISSUE_URL}}` on it would be inviting somebody to type a hole
            // that is never filled. An action with no variables at all says so
            // rather than printing an empty sentence.
            note={`${
              ACTION_VARIABLES[action.trigger].length === 0
                ? "このメッセージに変数はない。"
                : `${listed(
                    ACTION_VARIABLES[action.trigger].map(
                      (name) => `{{${name}}}`,
                    ),
                  )} は送信時に置き換える。`
            } $name で始まる行はスキルとして送る。`}
          >
            <WideRow>
              <TextArea
                label="Agent Action のメッセージ"
                value={action.template}
                // The wording DevHub ships for *this* action, so an emptied
                // message shows what it would go back to rather than what the
                // Issue flow's would.
                placeholder={
                  BUILT_IN_ACTIONS.find((built) => built.id === action.id)
                    ?.template ?? DEFAULT_ACTION_TEMPLATE
                }
                onCommit={(template) => {
                  replace({ ...action, template });
                }}
              />
            </WideRow>
          </Group>
        </>
      ) : null}
    </Collection>
  );
}

/** "A", "A and B", "A, B and C". */
function listed(names: readonly string[]): string {
  return names.length <= 1
    ? names.join("")
    : `${names.slice(0, -1).join("、")}、${names.at(-1) ?? ""}`;
}

// ---------------------------------------------------------------- keyboard

/**
 * What each DevHub command is bound to now at main's layer, and what it
 * ships bound to: read from the registry and the very table main's layer
 * resolves (`model/keybindings.ts`), so this window cannot describe a
 * keyboard DevHub does not have.
 */
function keyboardRows(keybindings: SettingsKeybindingsWire) {
  const platform = hostKeyPlatform();
  const keymap = new MainKeymap(keybindings, platform);
  const defaults = defaultBindings(platform);
  return COMMANDS.map((command) => ({
    command,
    bindings: keymap.bindings.filter((b) => b.command === command.id),
    defaults: defaults.filter((b) => b.command === command.id),
  }));
}

const bindingId = (b: { keys: readonly Key[]; place: string }) =>
  `${b.place}\u0000${printKeys(b.keys)}`;

/** Whether this command is bound to exactly what DevHub ships it bound to. */
function isDefaultBinding(
  bindings: readonly Binding[],
  defaults: readonly Binding[],
): boolean {
  const now = bindings.map(bindingId).sort();
  const shipped = defaults.map(bindingId).sort();
  return (
    now.length === shipped.length &&
    now.every((one, index) => one === shipped[index])
  );
}

/** The person's entries with `place` taken out of entry `index` (gone when it had no other). */
function withoutPlace(
  specs: readonly KeybindingSpec[],
  index: number,
  place: string,
): KeybindingSpec[] {
  return specs.flatMap((spec, at) => {
    if (at !== index) return [spec];
    const left = spec.in.filter((p) => p !== place);
    return left.length === 0 ? [] : [{ ...spec, in: left }];
  });
}

/**
 * The person's entries with one command's keys replaced by new keys in
 * `global` (or by none).
 *
 * One intention, one edit: every binding that reached the command stops —
 * a default by an entry that removes it (`command = ""`), the person's own
 * by taking it out — and then the new keys are written.
 */
function rebind(
  keybindings: SettingsKeybindingsWire,
  bindings: readonly Binding[],
  command: CommandDefinition,
  next: readonly Key[] | undefined,
): SettingsKeybindingsWire {
  let specs = [...keybindings];
  // Back to front, so an index still names its entry.
  const own = bindings
    .filter((b) => b.source !== "default")
    .map((b) => ({ b, index: Number(/\[(\d+)\]/u.exec(b.source)?.[1]) }))
    .sort((x, y) => y.index - x.index);
  for (const { b, index } of own) specs = withoutPlace(specs, index, b.place);
  for (const b of bindings.filter((one) => one.source === "default"))
    specs.push({
      keys: printKeys(b.keys),
      in: [b.place],
      command: "",
      args: [],
    });
  if (next !== undefined)
    specs.push({
      keys: printKeys(next),
      in: ["global"],
      command: command.id,
      args: [],
    });
  return specs;
}

/**
 * The person's entries with everything about this command taken out: the
 * keys they gave it, and the entries that removed its defaults. What is
 * left is silence, and silence is the default.
 */
function resetBinding(
  keybindings: SettingsKeybindingsWire,
  command: CommandDefinition,
  defaults: readonly Binding[],
): SettingsKeybindingsWire {
  const shipped = new Set(defaults.map(bindingId));
  return keybindings.flatMap((spec) => {
    if (spec.command === command.id) return [];
    if (spec.command !== "") return [spec];
    const left = spec.in.filter((place) => {
      try {
        return !shipped.has(`${place}\u0000${printKeys(parseKeys(spec.keys))}`);
      } catch {
        return true;
      }
    });
    return left.length === 0 ? [] : [{ ...spec, in: left }];
  });
}

const NEEDS_NOTE: Readonly<Record<CommandNeeds, string>> = {
  nothing: "",
  workspace: "ワークスペースの選択が必要。",
  agent: "エージェントの選択が必要。",
};

/** A binding as the row says it: its keys, and where unless that is everywhere. */
function bindingText(b: Binding): string {
  const keys = displayKeys(describeKeys(b.keys));
  return b.place === "global" ? keys : `${keys} (${b.place})`;
}

/**
 * One row: the command, its keys, and the three things that can be done to it.
 *
 * Recording is keypresses, not typing: each key down is read by the same
 * reader main's layer and the Editor use (`model/vimKeys.ts`' `readKey`),
 * so what is recorded is what will match; Return ends the sequence and
 * Escape abandons it. A modifier on its own is no key.
 */
function KeyboardRow({
  command,
  bindings,
  defaults,
  takenBy,
  onRebind,
  onUnbind,
  onReset,
}: {
  readonly command: CommandDefinition;
  readonly bindings: readonly Binding[];
  readonly defaults: readonly Binding[];
  /** The command recorded keys would be taken from, if they are already used in `global`. */
  readonly takenBy: (keys: readonly Key[]) => CommandDefinition | undefined;
  readonly onRebind: (keys: readonly Key[]) => void;
  readonly onUnbind: () => void;
  readonly onReset: () => void;
}) {
  const [recorded, setRecorded] = useState<readonly Key[] | undefined>(
    undefined,
  );
  const [conflict, setConflict] = useState<string | undefined>(undefined);
  const atDefault = isDefaultBinding(bindings, defaults);
  const recording = recorded !== undefined;

  return (
    <Row label={command.label} help={NEEDS_NOTE[command.needs] || undefined}>
      <div className="keyboard-row">
        <button
          type="button"
          className={`mac-button keyboard-record${recording ? " is-recording" : ""}`}
          aria-label={`${command.label} のキーを変更`}
          title={bindings.map(bindingText).join("  ·  ") || undefined}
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
            if (event.key === "Enter" && !event.metaKey && !event.ctrlKey) {
              setRecorded(undefined);
              if (recorded.length === 0) return;
              const owner = takenBy(recorded);
              // Said before the save, not after it: taking keys from another
              // command is a real thing to want, and also the mistake this
              // control makes easiest.
              setConflict(
                owner && owner.id !== command.id
                  ? `${displayKeys(describeKeys(recorded))} は「${owner.label}」に割り当てられていました。これからはこちらに割り当てます。`
                  : undefined,
              );
              onRebind(recorded);
              return;
            }
            const read = readKey(event, false, { base: () => undefined });
            if (read.kind !== "key") return;
            setRecorded([...recorded, read.key]);
          }}
        >
          <span className="keyboard-keys">
            {recording
              ? recorded.length === 0
                ? "キーを押して Return…"
                : `${displayKeys(describeKeys(recorded))}… (Return で確定)`
              : bindings.length === 0
                ? "未割り当て"
                : bindings.map(bindingText).join("  ·  ")}
          </span>
        </button>
        <button
          type="button"
          className="mac-button"
          disabled={bindings.length === 0}
          onClick={onUnbind}
        >
          割り当て解除
        </button>
        <button
          type="button"
          className="mac-button"
          disabled={atDefault}
          title={`デフォルト: ${defaults.map(bindingText).join(", ")}`}
          onClick={onReset}
        >
          リセット
        </button>
        {conflict ? <p className="mac-field-note">{conflict}</p> : null}
      </div>
    </Row>
  );
}

/**
 * The Keyboard screen: DevHub's commands as main's layer binds them
 * (`docs/keybindings.md`). The rows are the registry — a command added to
 * DevHub appears here without anybody remembering to add it. Keys recorded
 * here are bound in `global`; the Editor's modes, the extensions' and the
 * person's own commands are bound in `settings.toml` (`[[keybindings]]`).
 *
 * What is saved is *overrides*, never the whole table: a file that stated
 * everything would delete whatever DevHub adds next.
 */
export function KeyboardSection({
  config,
  update,
  onReset,
}: {
  readonly onReset?: () => void;
  readonly config: SettingsConfig;
  readonly update: Update;
}) {
  const keybindings = config.keybindings;
  const rows = keyboardRows(keybindings);
  const owners = new Map(
    rows.flatMap(({ command, bindings }) =>
      bindings
        .filter((b) => b.place === "global")
        .map((b) => [printKeys(b.keys), command] as const),
    ),
  );
  const problems = checkKeybindings(keybindings, hostKeyPlatform());
  const set = (next: SettingsKeybindingsWire) => {
    update({ ...config, keybindings: next });
  };

  return (
    <Form
      reset={<ResetLink what="キーボードショートカット" onReset={onReset} />}
    >
      {problems.length > 0 ? (
        <Group heading="問題">
          <WideRow>
            <ul className="keyboard-problems">
              {problems.map((problem) => (
                <li key={`${problem.code}:${problem.path}:${problem.detail}`}>
                  {problem.path} — {problem.detail}
                </li>
              ))}
            </ul>
          </WideRow>
        </Group>
      ) : null}

      <Group
        heading="コマンド"
        note="ここで記録したキーはどこでも効く。エディタのモード、拡張機能や自分のコマンドの割り当ては settings.toml に書く。"
      >
        {rows.map(({ command, bindings, defaults }) => (
          <KeyboardRow
            key={command.id}
            command={command}
            bindings={bindings}
            defaults={defaults}
            takenBy={(keys) => owners.get(printKeys(keys))}
            onRebind={(keys) => {
              set(rebind(keybindings, bindings, command, keys));
            }}
            onUnbind={() => {
              set(rebind(keybindings, bindings, command, undefined));
            }}
            onReset={() => {
              set(resetBinding(keybindings, command, defaults));
            }}
          />
        ))}
      </Group>
    </Form>
  );
}

/** `a, b ,c` as `["a", "b", "c"]`. */
function splitList(text: string): string[] {
  return text
    .split(",")
    .map((one) => one.trim())
    .filter((one) => one.length > 0);
}

function sameList(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((one, index) => one === b[index]);
}

/** `tick=5m, sweep=1h` as timers; undefined when one does not read. */
function parseTimers(
  text: string,
): { readonly name: string; readonly interval: string }[] | undefined {
  const timers: { name: string; interval: string }[] = [];
  for (const part of splitList(text)) {
    const [name, interval, ...more] = part.split("=").map((one) => one.trim());
    if (
      name === undefined ||
      interval === undefined ||
      more.length > 0 ||
      !isTimerName(name) ||
      timers.some((one) => one.name === name) ||
      intervalProblem(interval, MIN_TIMER_INTERVAL_MS)
    )
      return undefined;
    timers.push({ name, interval });
  }
  return timers;
}

/** Whether the named API key is registered, for its row: yes or no, never the key. */
function apiKeyStatus(
  status: "registered" | "missing" | undefined,
  named: boolean,
): string {
  if (!named || status === undefined) return "";
  return status === "registered"
    ? " 登録済み: はい。"
    : " 登録済み: いいえ — キーを追加する（pbpaste | devhub --tell secrets set <name>）までサブスクリプションのまま。";
}

/**
 * `[agents.<cli>]`: the model and effort every new session of `cli` starts
 * on, unless the profile's own arguments name them (`model/cliDefaults.ts`).
 */
function CliStartRows({
  cli,
  start,
  onChange,
}: {
  readonly cli: CliName;
  readonly start: CliStart;
  readonly onChange: (start: CliStart) => void;
}) {
  const words = CLI_WORDS[cli];
  const problem = (next: CliStart, key: "model" | "effort") =>
    cliStartProblem(cli, next) === key
      ? `${words} は ${key} に ${JSON.stringify(next[key])} を受け付けません`
      : undefined;
  return (
    <>
      <Row label={`${words} のモデル`} help="プロファイルの引数が優先する。">
        <TextField
          label={`${words} のモデル`}
          value={start.model}
          mono
          validate={(next) =>
            problem({ ...start, model: next.trim() }, "model")
          }
          onCommit={(next) => {
            onChange({ ...start, model: next.trim() });
          }}
        />
      </Row>
      <Row label={`${words} の Effort`} help="プロファイルの引数が優先する。">
        {cli === "claude" ? (
          <Popup
            label={`${words} の Effort`}
            value={start.effort}
            options={CLAUDE_EFFORTS.map((one) => [one, one] as const)}
            onChange={(effort) => {
              onChange({ ...start, effort });
            }}
          />
        ) : (
          <TextField
            label={`${words} の Effort`}
            value={start.effort}
            mono
            narrow
            validate={(next) =>
              problem({ ...start, effort: next.trim() }, "effort")
            }
            onCommit={(next) => {
              onChange({ ...start, effort: next.trim() });
            }}
          />
        )}
      </Row>
    </>
  );
}

// ------------------------------------------------------------------ editor

/**
 * The Editor's language servers, as `settings.toml` has them. A server is
 * written in the file (its table is the whole of its settings, and a shell
 * command line does not become a form); what the window adds is what is
 * there.
 */
export function EditorSection({
  config,
  update,
  onReset,
}: {
  readonly config: SettingsConfig;
  readonly update: Update;
  readonly onReset?: () => void;
}) {
  const servers = Object.entries(config.editor.languageServers);
  const values = config.editor.settings;
  const set = (key: string, value: boolean | number | string) => {
    const declared = FILE_SETTINGS.find((one) => one.key === key);
    const next = { ...values };
    // The default is no value: the key leaves the file.
    if (value === declared?.default) delete next[key];
    else next[key] = value;
    update({ ...config, editor: { ...config.editor, settings: next } });
  };
  const languages = config.editor.languages;
  const [adding, setAdding] = useState(false);
  // A language's value equal to the global one is no value: the key
  // leaves its section, and the global one shows through.
  const setFor = (
    language: string,
    key: string,
    value: boolean | number | string,
  ) => {
    const declared = FILE_SETTINGS.find((one) => one.key === key);
    const own = { ...(languages[language] ?? {}) };
    if (value === (values[key] ?? declared?.default)) delete own[key];
    else own[key] = value;
    update({
      ...config,
      editor: {
        ...config.editor,
        languages: { ...languages, [language]: own },
      },
    });
  };
  return (
    <Form reset={<ResetLink what="エディタの設定" onReset={onReset} />}>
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
                update({
                  ...config,
                  editor: {
                    ...config.editor,
                    languages: { ...languages, [next.trim()]: {} },
                  },
                });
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
        note="settings.toml で設定する。次のホスト起動時に反映。"
      >
        {servers.length === 0 ? (
          <Row label="なし">
            <span className="mac-caption">
              言語サーバーが設定されていません。DevHub
              自身は言語サーバーを持っていません。
            </span>
          </Row>
        ) : (
          servers.map(([name, server]) => (
            <Row
              key={name}
              label={name}
              help={`言語: ${server.languages.join(", ")}。${
                server.rootMarkers.length === 0
                  ? ""
                  : ` ルート: 最も近い ${server.rootMarkers.join(", ")}${server.rootRequired ? "（必須）" : ""}。`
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
    </Form>
  );
}

/**
 * One Editor setting's control, from its declaration's schema: a switch for
 * a boolean, a popup for an enumeration, a field for a number or a string.
 * A list or an object is shown as its JSON and set in the file (or by
 * `:set --persist`), not by a form.
 */
function EditorSettingRow({
  setting,
  value,
  fallback,
  onChange,
}: {
  readonly setting: SettingDeclaration;
  readonly value: boolean | number | string | undefined;
  /** What shows without a value: the global one, for a language's row. */
  readonly fallback?: boolean | number | string;
  readonly onChange: (next: boolean | number | string) => void;
}) {
  const label = fileName(setting.key);
  const help = setting.description;
  const current = value ?? fallback ?? setting.default;
  const schema = setting.schema;
  if (schema.type === "boolean")
    return (
      <SwitchRow
        label={label}
        help={help}
        checked={current === true}
        onChange={onChange}
      />
    );
  if (schema.type === "enum")
    return (
      <Row label={label} help={help}>
        <Popup
          label={label}
          value={String(current)}
          options={schema.values.map(
            (one) => [one, one === "" ? "（なし）" : one] as const,
          )}
          onChange={onChange}
        />
      </Row>
    );
  if (schema.type === "number" || schema.type === "string")
    return (
      <Row label={label} help={help}>
        <TextField
          label={label}
          value={String(current)}
          mono
          narrow={schema.type === "number"}
          validate={(next) => {
            if (schema.type === "number" && next.trim() === "")
              return `${label}: ${describeSchema(schema)}`;
            const checked = checkValue(
              schema,
              schema.type === "number" ? Number(next.trim()) : next,
            );
            return "error" in checked
              ? `${label}: ${checked.error}`
              : undefined;
          }}
          onCommit={(next) => {
            onChange(schema.type === "number" ? Number(next.trim()) : next);
          }}
        />
      </Row>
    );
  // A literal, a list or an object: shown as the file has it.
  return (
    <Row
      label={label}
      help={`${help}${isStructured(schema) ? " settings.toml で設定する。" : ""}`}
    >
      <code className="sf-command">{shown(current)}</code>
    </Row>
  );
}

/**
 * Settings ▸ Extensions: each extension `settings.toml` declares, its state,
 * and the presses that install, allow, update and retry it. The file stays
 * the declaration; nothing is installed or allowed but here.
 */
export function ExtensionsSection({
  config,
  saved,
  update,
  onReset,
  extensions,
}: {
  readonly config: SettingsConfig;
  readonly saved: SettingsConfig["extensions"];
  readonly update: Update;
  readonly onReset?: () => void;
  readonly extensions?: ExtensionsSettingsApi;
}) {
  return (
    <Form reset={<ResetLink what="拡張機能の設定" onReset={onReset} />}>
      <ExtensionsGroup
        config={config}
        saved={saved}
        update={update}
        api={extensions}
      />
    </Form>
  );
}
