/**
 * What DevHub says to an Agent on the person's behalf.
 *
 * Starting an Agent on an Issue is DevHub typing the first message: "read this
 * Issue and implement it", with the URL. That sentence is a *setting*, because
 * it is the person's own instructions to their own agent — how they want work
 * started, which skill to invoke, what to call the branch — and no wording
 * DevHub ships is right for everybody.
 *
 * **Actions are built in; their wording is configured.** DevHub decides that
 * there is such a thing as "assigning an Issue" and when it happens; the config
 * decides what gets said. That is the whole shape of the extension point, and
 * it is the shape because the alternative does not work: an action a person
 * invented would have nothing to fire it. Adding a Smart Button is adding a
 * trigger, its rule in `smartButtonTriggers` and its entry in
 * `BUILT_IN_ACTIONS` — the config schema does not move, and a person's
 * existing wording is untouched.
 *
 * Two things happen to a template before it is sent, and both are here so that
 * they cannot be done differently in two places: the variables are filled in,
 * and the skill notation is translated for whichever agent is being spoken to.
 */

import { gitHubItemUrl, isItemOpen } from "./github.js";
import type { AgentStatus } from "./agentStatus.js";
import type { WorkspaceRepositoryWire } from "../ipc/repositoryStatus.js";
import type { AgentProfileKind } from "./agentProfile.js";
import type { Config } from "./config.js";
import type { ConfiguredAgentAction } from "./configTables/agentActions.js";
import { errorWireAt, NamedFailure, withDetail } from "./failure.js";

/**
 * What makes DevHub say an action.
 *
 * There used to be one trigger — the Issue flow — and so there was one list of
 * actions and one set of variables, and neither had to say which was which.
 * Now there is assigning an Issue, and the Smart Buttons: the things an Agent
 * pane offers to say next while work is under way, each drawn only while its
 * own condition about the Workspace's repository holds (`smartButtonTriggers`).
 * A trigger is the thing that fires, the wording is the thing a person owns,
 * and the pair is the whole extension point.
 *
 * `issue` is also what an action DevHub has never heard of is treated as.
 * A person who works two ways — implement it, review it — writes a second
 * action and picks between them where the Issue flow asks; the Smart Buttons
 * have no picker, because a button *is* the choice.
 */
export type AgentActionTrigger =
  | "issue"
  | "commit"
  | "push"
  | "pull_request"
  | "draft_pull_request"
  | "unresolved_review_comments"
  | "ci_failing"
  | "always";

/**
 * Every trigger there is, in the order a person meets them.
 *
 * The list the config file's `[agent_actions.<trigger>]` keys are checked
 * against, the order the Settings tree draws its groups in, and the order the
 * Smart Buttons stand in — the order the work goes in, so the row never
 * reshuffles as conditions come and go. One list, so a trigger cannot be
 * spellable in the file and invisible in the window.
 */
export const ACTION_TRIGGERS: readonly AgentActionTrigger[] = [
  "issue",
  "commit",
  "push",
  "pull_request",
  "draft_pull_request",
  "unresolved_review_comments",
  "ci_failing",
  "always",
];

/** The actions the person has on, as they are arranged; `trigger`'s alone when given. */
export function enabledActions(
  config: Pick<Config, "agent_actions">,
  trigger?: AgentActionTrigger,
): readonly ConfiguredAgentAction[] {
  return config.agent_actions.filter(
    (action) =>
      action.enabled && (trigger === undefined || action.trigger === trigger),
  );
}

/** Whether a trigger is a Smart Button's: every one but the Issue flow. */
export function isSmartButtonTrigger(trigger: AgentActionTrigger): boolean {
  return trigger !== "issue";
}

/**
 * What each trigger is, in one line, for the group headings in Settings.
 */
export const TRIGGER_NAMES: Readonly<Record<AgentActionTrigger, string>> = {
  issue: "Issue をアサインしたとき",
  commit: "未コミットの変更",
  push: "プッシュするコミット",
  pull_request: "プルリクエストのないブランチ",
  draft_pull_request: "ドラフトのプルリクエスト",
  unresolved_review_comments: "未解決のレビューコメント",
  ci_failing: "失敗している CI",
  always: "いつも",
};

/**
 * What the Smart Buttons read about a Workspace's repository.
 *
 * The Sidebar's projection (`WorkspaceRepositoryWire`), on the same two clocks:
 * nothing is asked of git or GitHub for a button. So a button appears within a
 * poll of the change that justifies it, and goes again on its own when the
 * next poll says the condition no longer holds.
 */
export type SmartButtonRepository = Pick<
  WorkspaceRepositoryWire,
  | "branch"
  | "defaultBranch"
  | "dirty"
  | "ahead"
  | "pullRequest"
  | "pullRequestUnknown"
>;

/**
 * Which Smart Button triggers hold for an Agent, in `ACTION_TRIGGERS` order.
 *
 * Nothing unless the Agent is at its prompt: idle, or `background` — its
 * turn is over and it takes the next message as it would idle, while
 * something it started (a dev server, a watcher) keeps running, which may be
 * for the rest of the session. A button is a sentence for the Agent's next
 * turn; while it is working, waiting on a question, or unreadable, there is
 * no next turn to offer one for — and a message pressed then would queue
 * behind the work and land on a repository that has moved on. Hidden rather
 * than disabled: a row of dead buttons over a working Agent is noise about a
 * moment that has not come.
 *
 * Only the buttons: an automatic action still fires on `idle` alone
 * (`model/automaticActions.ts`), which asks this with "idle" itself.
 *
 * Then one rule per trigger:
 *
 *   - `commit`: there is something uncommitted.
 *   - `push`: there are commits the branch's upstream does not have.
 *   - `pull_request`: a branch that is not the trunk, with no pull request out
 *     from it. It does not wait for the branch to be pushed — the wording asks
 *     the Agent to push first if it has to. Not knowing which branch is the
 *     trunk means not offering it, the rule "DevHub cannot tell" gets
 *     everywhere else, and so is GitHub not having said yet what is out from
 *     the branch. A merged or closed pull request still counts as one:
 *     the button is for the branch that never had one, and a merged branch
 *     offering a second would be suggesting the work be done again.
 *   - `draft_pull_request`: the branch's pull request is a draft.
 *   - `unresolved_review_comments`: its pull request is open or a draft and
 *     has review conversations nobody resolved — or ones past the page the
 *     count was read from, which may be.
 *   - `ci_failing`: its pull request is open or a draft and CI says failing.
 *   - `always`: no condition. Held whenever the Agent is idle, repository
 *     read or not, so it is the one trigger that survives `repository` being
 *     undefined. It is never automatic (`AUTOMATIC_TRIGGERS`): an
 *     always-true condition would fire on every idle.
 */
export function smartButtonTriggers(
  status: AgentStatus,
  repository: SmartButtonRepository | undefined,
): readonly AgentActionTrigger[] {
  if (status !== "idle" && status !== "background") return [];
  if (repository === undefined) return ["always"];
  const pullRequest = repository.pullRequest;
  const live =
    pullRequest?.pull !== undefined && isItemOpen(pullRequest.state)
      ? pullRequest.pull
      : undefined;
  const holds: Readonly<Record<AgentActionTrigger, boolean>> = {
    issue: false,
    commit: repository.dirty === true,
    push: repository.ahead !== undefined && repository.ahead > 0,
    pull_request:
      pullRequest === undefined &&
      repository.pullRequestUnknown !== true &&
      repository.branch !== undefined &&
      repository.defaultBranch !== undefined &&
      repository.branch !== repository.defaultBranch,
    draft_pull_request: pullRequest?.state === "draft",
    unresolved_review_comments:
      live !== undefined &&
      (live.conversations.unresolved > 0 || live.conversations.uncounted > 0),
    ci_failing: live?.checks?.state === "failing",
    always: true,
  };
  return ACTION_TRIGGERS.filter((trigger) => holds[trigger]);
}

/**
 * The values a Smart Button's wording is filled from, out of the same
 * projection its condition was read from — so the message names the branch
 * and the pull request the person was looking at when they pressed it.
 *
 * Only what is known. A name with no value stays as written in the sentence
 * (`fillVariables`), which is a hole somebody can see.
 *
 * `UNRESOLVED` is a lower bound when some threads went uncounted, and says so
 * (`"100+"`): the count is of the first page only, and a bare number would be
 * merely what fitted.
 */
export function smartButtonValues(
  repository: SmartButtonRepository | undefined,
): ActionValues {
  const values: { -readonly [Name in keyof ActionValues]: string } = {};
  if (repository?.branch !== undefined) values["BRANCH"] = repository.branch;
  const pullRequest = repository?.pullRequest;
  if (pullRequest !== undefined) {
    values["PR_URL"] = gitHubItemUrl(pullRequest);
    values["PR_NO"] = String(pullRequest.number);
    const { pull } = pullRequest;
    if (pull !== undefined) {
      const { unresolved, uncounted } = pull.conversations;
      values["UNRESOLVED"] =
        uncounted > 0 ? `${String(unresolved)}+` : String(unresolved);
    }
    if (pull?.checks !== undefined)
      values["FAILING"] = String(pull.checks.failing);
  }
  return values;
}

/**
 * The action DevHub ships for the Issue flow, and the id it ships it under.
 */
export const DEFAULT_ACTION_ID = "issue_assignment";

/**
 * The Issue assignment prompt.
 *
 * It asks for the branch by name because the branch is the whole of the link
 * between a workspace and its Issue (see `issueFromBranch`): DevHub makes
 * `feature/128-wip` so that work can start immediately, and the Agent is asked
 * to rename it to something that says what it is. Nothing enforces that — it is
 * a sentence to a program that reads sentences — which is exactly why it has to
 * be editable.
 */
const ISSUE_ASSIGNMENT_TEMPLATE = `この Issue を読み、実装をしてください。
{{ISSUE_URL}}
ブランチ名は feature/{{ISSUE_NO}}-<short-name> としてデフォルトブランチから切ってください。
feature/{{ISSUE_NO}}-wip となっている場合は、適切な名前に変えてください。
`;

export const DEFAULT_ACTION_NAME = "Issue に取り組む";

export const DEFAULT_ACTION_TEMPLATE = ISSUE_ASSIGNMENT_TEMPLATE;

/** What a template can name, without the braces: each is filled for some trigger. */
type ActionVariable =
  | "ISSUE_URL"
  | "ISSUE_NO"
  | "BRANCH"
  | "PR_URL"
  | "PR_NO"
  | "UNRESOLVED"
  | "FAILING";

/** The values there are for them. One not known is not in it. */
export type ActionValues = Partial<Readonly<Record<ActionVariable, string>>>;

/**
 * What each trigger fills, and nothing else is filled for it
 * (`renderAgentAction`): Settings lists these, and names the others a message
 * has.
 *
 * The Issue flow knows a URL and a number. A Smart Button knows the branch of
 * its Workspace, and the pull request out from it: where the trigger does not
 * say there is one, it may have no value, and the message is then looked at
 * before it goes (`unfilledIn`). `pull_request` is the trigger of a branch
 * that has none.
 */
export const ACTION_VARIABLES: Readonly<
  Record<AgentActionTrigger, readonly ActionVariable[]>
> = {
  issue: ["ISSUE_URL", "ISSUE_NO"],
  commit: ["BRANCH", "PR_URL", "PR_NO"],
  push: ["BRANCH", "PR_URL", "PR_NO"],
  pull_request: ["BRANCH"],
  draft_pull_request: ["PR_URL", "PR_NO", "BRANCH"],
  unresolved_review_comments: ["PR_URL", "PR_NO", "UNRESOLVED", "BRANCH"],
  ci_failing: ["PR_URL", "PR_NO", "BRANCH", "FAILING"],
  always: ["BRANCH", "PR_URL", "PR_NO"],
};

/** Every one of them, once, as a set to look a name up in. */
const KNOWN_VARIABLES: ReadonlySet<string> = new Set(
  Object.values(ACTION_VARIABLES).flat(),
);

/**
 * The variables of DevHub's still in `text`, each once: in a message as it is
 * to be sent, those with no value; in a template, those `trigger` does not
 * fill. Any other `{{…}}` is the person's own text.
 */
export function unfilledIn(
  text: string,
  trigger?: AgentActionTrigger,
): readonly string[] {
  const filled: readonly string[] =
    trigger === undefined ? [] : ACTION_VARIABLES[trigger];
  const names = [...text.matchAll(VARIABLE)].map(([, name]) => name);
  return [...new Set(names)].filter(
    (name) => KNOWN_VARIABLES.has(name) && !filled.includes(name),
  );
}

/** `names` as a template writes them, for a sentence. */
export function variablesSaid(names: readonly string[]): string {
  return names.map((name) => `{{${name}}}`).join("、");
}

/**
 * The wording DevHub ships for the Smart Buttons.
 *
 * Short, and in the language the Issue default is written in, because they say
 * one thing each and the person reading them is an agent already standing in
 * the repository. Everything about *when* to offer them is decided by the
 * Workspace's own state, so none of these has to describe a condition — the
 * button was only drawn because the condition held.
 */
const COMMIT_TEMPLATE = `ここまでの変更をコミットしてください。
関連する変更ごとに、意味のある単位に分けてください。
`;

const PUSH_TEMPLATE = `コミット済みの変更を {{BRANCH}} にプッシュしてください。
`;

const PULL_REQUEST_TEMPLATE = `{{BRANCH}} からプルリクエストを作成してください。
まだプッシュしていない場合は、先にプッシュしてください。
タイトルと説明は、このブランチでの変更内容から書いてください。
`;

const DRAFT_PULL_REQUEST_TEMPLATE = `ドラフトのプルリクエスト #{{PR_NO}} を仕上げてください。
{{PR_URL}}
{{BRANCH}} に残っている作業を終わらせてプッシュし、レビューできる状態になったら Ready for review にしてください。
`;

const UNRESOLVED_REVIEW_COMMENTS_TEMPLATE = `プルリクエスト #{{PR_NO}} のレビューコメントに対応してください。
{{PR_URL}}
未解決のコメントが {{UNRESOLVED}} 件あります。対応した変更は {{BRANCH}} にコミットしてプッシュしてください。
`;

const OK_TEMPLATE = `OK`;

const CI_FAILING_TEMPLATE = `プルリクエスト #{{PR_NO}} の CI が失敗しています。原因を調べて直してください。
{{PR_URL}}
失敗しているチェックは {{FAILING}} 件です。修正は {{BRANCH}} にコミットしてプッシュしてください。
`;

/**
 * Every action DevHub ships, with what fires it and whether it is shown first.
 *
 * The list the config's defaults are built from and the list a trigger is
 * looked up in, so a built-in action cannot exist in one and not the other.
 * An id that is not here is an Issue action somebody wrote, which is the
 * extension point working as intended.
 *
 * **Why `confirmBeforeSend` differs between them.** A Smart Button is the
 * whole sentence: "Commit the changes" is what the button says and what it
 * sends, and a review sheet in front of it asks a person to approve the text
 * on the button they just pressed. That is not a safeguard, it is a second click — and it is the click that teaches
 * people to press Enter through sheets without reading them. Anybody who wants
 * to say something more particular types it, which is the same keystroke the
 * sheet would have cost.
 *
 * The Issue action keeps its sheet, because its text is not on the button. It
 * is a filled-in template about a specific Issue — a number, a title, a branch
 * — assembled from something DevHub read, and seeing what is about to be sent
 * is the only place a wrong Issue can be caught before an Agent starts working
 * on it.
 */
export const BUILT_IN_ACTIONS: readonly {
  readonly id: string;
  readonly displayName: string;
  readonly template: string;
  readonly trigger: AgentActionTrigger;
  readonly confirmBeforeSend: boolean;
}[] = [
  {
    id: DEFAULT_ACTION_ID,
    displayName: "Issue に取り組む",
    template: ISSUE_ASSIGNMENT_TEMPLATE,
    trigger: "issue",
    confirmBeforeSend: true,
  },
  {
    id: "commit_changes",
    displayName: "変更をコミット",
    template: COMMIT_TEMPLATE,
    trigger: "commit",
    confirmBeforeSend: false,
  },
  {
    id: "push_commits",
    displayName: "コミットをプッシュ",
    template: PUSH_TEMPLATE,
    trigger: "push",
    confirmBeforeSend: false,
  },
  {
    id: "open_pull_request",
    displayName: "プルリクエストを作成",
    template: PULL_REQUEST_TEMPLATE,
    trigger: "pull_request",
    confirmBeforeSend: false,
  },
  {
    id: "ready_draft_pull_request",
    displayName: "ドラフト PR をレビュー可能にする",
    template: DRAFT_PULL_REQUEST_TEMPLATE,
    trigger: "draft_pull_request",
    confirmBeforeSend: false,
  },
  {
    id: "address_review_comments",
    displayName: "レビューコメントに対応",
    template: UNRESOLVED_REVIEW_COMMENTS_TEMPLATE,
    trigger: "unresolved_review_comments",
    confirmBeforeSend: false,
  },
  {
    id: "fix_ci",
    displayName: "CI を直す",
    template: CI_FAILING_TEMPLATE,
    trigger: "ci_failing",
    confirmBeforeSend: false,
  },
  {
    id: "send_ok",
    displayName: "OK",
    template: OK_TEMPLATE,
    trigger: "always",
    confirmBeforeSend: false,
  },
];

/** `{{NAME}}` in a template. */
const VARIABLE = /\{\{([A-Z0-9_]+)\}\}/gu;

/**
 * `{{NAME}}`, replaced.
 *
 * A name with no value is left as it was written rather than becoming an empty
 * string: a template that says `{{ISSUE_NO}}` and gets nothing is a template
 * DevHub misread, and a prompt with a hole where the number should be is easier
 * to see than one that quietly lost it.
 */
export function fillVariables(
  template: string,
  values: Readonly<Record<string, string>>,
): string {
  return template.replace(VARIABLE, (whole, name: string) =>
    Object.prototype.hasOwnProperty.call(values, name) ? values[name] : whole,
  );
}

/**
 * How each agent is asked to run a skill.
 *
 * A template is written once and may be sent to any of them, so the notation in
 * it is DevHub's — a line beginning `$name` means "run the skill called name" —
 * and this is where it becomes the notation that agent actually reads. Claude
 * Code spells it `/name`; Codex spells it `$name`, which is where the notation
 * came from; every other agent gets the line exactly as it was written,
 * because guessing a syntax for a program nobody has confirmed is how a prompt
 * turns into a command that means something else.
 *
 * `custom` names a program DevHub knows nothing about. Speaking a CLI's
 * protocol is not knowing how it spells a skill either, and nothing here has
 * seen how the rest spell one, so the safe answer for them is the literal one
 * too.
 *
 * Only at the start of a line. `$HOME` in the middle of a sentence is a
 * variable somebody is talking about, and a price is not a skill.
 */
export function applySkillNotation(
  text: string,
  kind: AgentProfileKind,
): string {
  if (kind !== "claude") return text;
  return text.replace(/^\$(?=[A-Za-z][A-Za-z0-9_-]*)/gmu, "/");
}

/**
 * The whole of what is sent: the wording, filled in with what its trigger
 * fills (`ACTION_VARIABLES`), in the agent's dialect.
 *
 * A wording that comes to nothing — a template somebody left empty in
 * `settings.toml` — is refused here, naming the action, because there is
 * nothing to send and the person pressed a button expecting something to be.
 */
export function renderAgentAction(
  action: Pick<
    ConfiguredAgentAction,
    "id" | "display_name" | "template" | "trigger"
  >,
  values: ActionValues,
  kind: AgentProfileKind,
): string {
  const filled = Object.fromEntries(
    ACTION_VARIABLES[action.trigger].flatMap((name) => {
      const value = values[name];
      return value === undefined ? [] : [[name, value]];
    }),
  );
  const text = applySkillNotation(fillVariables(action.template, filled), kind);
  if (text.trim().length === 0) {
    throw new AgentActionEmpty(
      `Agent Action「${action.display_name}」（${action.id}）には文面がありません: settings.toml のテンプレートが空になるため、送る内容がありません。`,
    );
  }
  return text;
}

/** An agent action whose wording comes to nothing (`renderAgentAction`). */
export class AgentActionEmpty extends NamedFailure {
  constructor(reason: string) {
    super(withDetail(errorWireAt("agent_action_empty"), reason));
    this.name = "AgentActionEmpty";
  }
}
