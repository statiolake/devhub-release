/**
 * `devhub --tell`: what can be asked of the running DevHub by name.
 *
 * The `devhub` command (`cli/`, Go) sends the words as they were typed, and
 * they are read here alone, beside the service that runs them. They arrive over
 * a socket anything running as the user can knock on, and are read as strictly
 * as if a person had typed them.
 *
 * Whether a tool call may run is the person's to decide, in DevHub: no command
 * decides it for them.
 */

import type { RunsOn } from "../../../model/agentModel.js";
import { SEEN_IN_IT } from "../../../model/browserVerbCards.js";
import { GROUPS_AGENTS } from "../../../model/group.js";
import {
	type AgentStart,
	PANE_DECLARATIONS,
} from "../../../model/paneCommands.js";
import type { LabelledLinks } from "../../../model/escalationChecks.js";
import type { NewPlannedTask } from "../../orchestrator/taskStore.js";
import type { TaskEdit } from "../../../model/tasks.js";
import type { DevhubSkillName } from "../../agent/devhubSkill.js";
import { type PendingState } from "../../../model/escalations.js";
import type { OrchestratorMode } from "../../../model/orchestratorModes.js";
import type { DevhubLinkKind } from "../../../model/devhubLink.js";
import type { ScreenJudgement } from "../../../model/screening.js";
import type {
	TaskNumber,
	EscalationNumber,
	TroubleNumber,
	GateNumber,
} from "../../../model/orchestrationNumbers.js";
import type { TypedNode } from "../../../model/tellArguments.js";
import type { BesideTask, PriorityPlace } from "../../../model/priority.js";
import type { LoopRequest } from "../../../model/agentLoop.js";
import {
	type AgentGrantSetting,
	grantLabel,
	PER_AGENT,
} from "../../../model/grants.js";
import type { GoalRequest } from "../../../model/goal.js";
import type { GateTerm } from "../../../model/gateTerms.js";
import type {
	AskedKind,
	EscalationKind,
} from "../../../model/escalationKinds.js";
import {
	RAISE_NEW,
	helpEntry,
	type DecoyName,
	PROXY_ANSWER,
	PROXY_RELEASE,
	MEMBER_WORDS,
	BOARD_IS_THE_MASTERS,
	TROUBLE_RELEASE,
	NOT_YOURS_ONLY,
} from "../../../model/ruleCards.js";
import type { ExpectationFields } from "../../../model/plan.js";
import type {
	TokenGrouping,
	TokenView,
} from "../../../model/tokenGroupings.js";
import type { TokenSince } from "./tokens.js";
import { TellLine, type ByName, MEMO_GONE, valueWanted } from "./line.js";
import { LINES, type DeclaredVerb } from "./lines.js";
import { Refusal } from "../../../model/refusal.js";
import { TEXT_RULE, type AttachedPath } from "../../../model/tellArguments.js";
import {
	DEFAULT_READ_LAST,
	DEFAULT_SESSIONS_LIMIT,
	DEFAULT_AGENT_WAIT_SECONDS,
	formOf,
	synopsisOfVerb,
	formsOf,
	helpOf,
	helpUnder,
	VERB_CARDS,
	type CardedVerb,
	type DeclaredCard,
	type AgentWaitUntil,
	NOT_TAKEN_TO,
	CALLERS_MACHINE,
} from "../../../model/verbCards.js";
import { asksForHelp, isHelpWord } from "../../../model/argumentWords.js";
import { signatureText } from "../../../model/commandLine.js";
import type { ExecAsk } from "../../secrets/exec.js";
import type { AgentMetaPair } from "../../../model/agentMeta.js";
import type { Login } from "../../../model/login.js";
import { OUTSIDE_LABEL, NOT_STARTED_BY_DEVHUB } from "./caller.js";

const LEADER_ANSWERS_BY = `リーダーの代理判断の番は escalation screen ID ${PROXY_ANSWER} で`;

export interface AnswerPart {
	readonly question: string;
	readonly options: readonly number[];
	readonly text?: string;
}

/**
 * One `--attach PATH[=CAPTION]`: a picture on the machine the command runs on,
 * a `path` until the command sends what is in it (`file`).
 */
export type TellAttachment =
	| AttachedPath
	| (Omit<AttachedPath, "kind"> & {
			readonly kind: "file";
			readonly base64: string;
	  });

/** Where `task new` places it: `PriorityPlace`, beside a task as typed. */
export type TypedPlace =
	| Extract<PriorityPlace, { readonly kind: "value" }>
	| { readonly kind: BesideTask["kind"]; readonly number: TaskNumber };

export type MetaChange =
	| ({ readonly op: "set" } & AgentMetaPair)
	| { readonly op: "unset"; readonly key: string };

export interface StartFlags
	extends Pick<AgentStart, "profile" | "name" | "model" | "effort"> {
	readonly prompt?: string;
}

interface StartedFlags extends StartFlags {
	readonly meta?: readonly AgentMetaPair[];
	readonly managed?: boolean;
	readonly task?: TaskNumber;
	readonly branch?: string;
	readonly worktreeName?: string;
}

interface WaitFlags {
	readonly until: AgentWaitUntil;
	readonly timeoutSeconds: number;
}

/** `value`: what is piped in, filled by `request.ts`. */
interface PipedSecret {
	readonly ref: string;
	readonly value?: string;
}

interface ReportFlags {
	readonly agent?: string;
	readonly attachments?: readonly TellAttachment[];
	readonly noVisualAppropriate?: true;
}

export const PANE_VERBS = ["pane", "pane-read", "term", "term-read"] as const;
export type PaneVerb = (typeof PANE_VERBS)[number];

export type TaskOrderVerb = "task-after" | "task-before";

interface GateFlags extends ExpectationFields {
	/** As given: the service resolves `agent=`. */
	readonly by?: string;
	readonly note?: string;
}

/**
 * The commands that are more than their verb's arguments by name: those
 * its line makes together (`lines.ts`), and those DevHub adds to one once it
 * is read.
 */
type MadeCommand =
	| {
			readonly verb: "help";
			/** The words of the command it is asked of. */
			readonly of?: readonly string[];
	  }
	| {
			readonly verb: "skill";
			readonly orchestrator?: true;
			readonly config?: true;
			readonly name?: Exclude<DevhubSkillName, "devhub">;
	  }
	| {
			readonly verb: "workspace-open";
			/** Absolute once `request.ts` has expanded it. */
			readonly path: string;
			/**
			 * As it was typed, where expanding changed it: it may be the id of an open
			 * Workspace, whose folder is on its own machine.
			 */
			readonly typed?: string;
			readonly worktree?: string;
			readonly worktreeName?: string;
	  }
	| {
			readonly verb: "agent-rename";
			readonly agent: string;
			/** Absent: `--clear`. */
			readonly name?: string;
	  }
	| {
			readonly verb: "agent-meta-show";
			readonly agent: string;
	  }
	| ({
			readonly verb: "agent-meta";
			readonly agent: string;
	  } & MetaChange)
	| {
			readonly verb: "secrets-approve-waiting";
	  }
	| {
			readonly verb: "secrets-approve";
			readonly request: string;
			readonly user?: string;
	  }
	| {
			readonly verb: "agent-access-show";
			readonly agent: string;
	  }
	| {
			/** Some taken away, none given. */
			readonly verb: "agent-access-take";
			readonly agent: string;
			readonly set: readonly AgentGrantSetting[];
	  }
	| ({
			readonly verb: "agent-child";
			readonly text: string;
			/** Absent: what it is asked, in short. */
			readonly name?: string;
			readonly profile?: string;
			readonly resume?: string;
			readonly background?: boolean;
	  } & RunsOn)
	| ({
			readonly verb: "agent-new";
			readonly workspace?: string;
	  } & StartedFlags)
	| ({
			readonly verb: "issue-assign";
			readonly url: string;
			readonly repo?: string;
			readonly workspace?: string;
			readonly place: "worktree" | "root";
			readonly action?: string;
			readonly editorOnly: boolean;
			readonly offline?: boolean;
	  } & StartedFlags)
	| {
			readonly verb: "agent-read";
			readonly agent: string;
			readonly last?: number;
			readonly since?: string;
			readonly full?: boolean;
			readonly entry?: string;
	  }
	| {
			readonly verb: "agent-goal";
			readonly agent: string;
			readonly action: GoalRequest["kind"];
			readonly text?: string;
			readonly budget?: number;
	  }
	/** `every` is in ms. */
	| {
			readonly verb: "agent-loop";
			readonly agent?: string;
			readonly action: LoopRequest["kind"];
			readonly text?: string;
			readonly every?: number;
			readonly times?: number;
	  }
	| {
			readonly verb: "agent-answer";
			readonly agent: string;
			readonly request: string;
			/**
			 * One-based, without `--q`: numbered across the request's questions in
			 * order.
			 */
			readonly options: readonly number[];
			/** Without `--q`, for a request with one question. */
			readonly text?: string;
			readonly questions?: readonly AnswerPart[];
	  }
	| ({ readonly verb: "agent-wait"; readonly agent: string } & WaitFlags)
	| ({
			readonly verb: "agent-wait-many";
			readonly mode: "any" | "all";
			readonly agents: readonly string[];
			readonly workspace?: string;
	  } & WaitFlags)
	| ({
			readonly verb: "session-meta";
			readonly session: string;
			readonly workspace?: string;
			readonly profile?: string;
	  } & (MetaChange | { readonly op: "list" }))
	| ({
			readonly verb: "agent-resume";
			readonly session: string;
			readonly workspace?: string;
	  } & StartFlags)
	/**
	 * `pane` and `term` (`model/paneCommands.ts`): the words after the noun;
	 * `-read` for the lines that only read.
	 */
	| ({
			readonly verb: PaneVerb;
			readonly words: readonly string[];
			readonly stdin?: string;
			readonly tty?: string;
	  } & RanIn)
	| { readonly verb: "usage"; readonly json?: true }
	| ({ readonly verb: "secrets-set" } & PipedSecret)
	| ({ readonly verb: "secrets-logins-add" } & Login & PipedSecret)
	| ({
			readonly verb: "secrets-logins-edit";
			readonly password: boolean;
	  } & Partial<Login> &
			PipedSecret)
	| ({ readonly verb: "secrets-exec" } & Pick<
			ExecAsk,
			"env" | "stdin" | "argv"
	  > &
			RanIn)
	| {
			readonly verb: "secrets-askpass";
			readonly prompt: string;
	  }
	| { readonly verb: "debug-cpu-profile"; readonly seconds: number }
	/** `usage` with `--by`, `--since`, `--until`, `--cache` or `--tokens`. */
	| {
			readonly verb: "usage-tokens";
			readonly by: TokenGrouping;
			readonly since: TokenSince;
			readonly until?: number;
			readonly cache: TokenView;
			readonly json?: true;
	  }
	/** The `target` of a `file` is its path, absolute as `workspace open`'s is. */
	| {
			readonly verb: "link";
			readonly kind: DevhubLinkKind;
			readonly target?: string;
			readonly line?: number;
			readonly column?: number;
	  }
	// --- the Orchestrator row (`docs/orchestrator.md`) ----------------------
	| ({
			readonly verb: "escalation-edit";
			readonly id: EscalationNumber;
			readonly title?: string;
			readonly body?: string;
	  } & ReportFlags)
	| {
			readonly verb: "trouble-new";
			readonly title: string;
			readonly body: string;
			readonly blocking: boolean;
			/** Absent: `--no-task`. */
			readonly task?: TaskNumber;
	  }
	| ({
			readonly verb: "trouble-screen";
			readonly id: TroubleNumber;
	  } & ScreenJudgement)
	| {
			readonly verb: "memory-edit";
			readonly line: number;
			readonly text: string;
	  }
	| ({
			readonly verb: "escalation-new";
			readonly kind: AskedKind;
			readonly step?: string;
			readonly options?: readonly string[];
			readonly returned?: {
				readonly id: EscalationNumber;
				readonly reply: string;
			};
			readonly suppress?: { readonly event: string; readonly pr?: string };
			readonly task: TaskNumber;
			readonly title: string;
			readonly body: string;
	  } & ReportFlags &
			LabelledLinks)
	| {
			readonly verb: "decoy";
			readonly name: DecoyName;
			readonly values?: Readonly<Record<string, string>>;
	  }
	| ({
			readonly verb: "escalation-screen";
			readonly id: EscalationNumber;
	  } & ScreenJudgement)
	| {
			readonly verb: "escalation-reraise";
			readonly id: EscalationNumber;
			readonly reply?: string;
	  }
	| {
			readonly verb: "escalation-list";
			readonly state?: PendingState;
			readonly task?: TaskNumber;
			readonly kind?: EscalationKind;
			readonly cause?: string;
	  }
	// --- tasks (`model/tasks.ts`) -------------------------------------------
	| ({ readonly verb: "task-new" } & Omit<
			NewPlannedTask,
			"request" | "tracking" | "after" | "before" | "priority"
	  > & {
				readonly after?: readonly TypedNode[];
				readonly before?: readonly TypedNode[];
				readonly priority?: TypedPlace;
			})
	| ({ readonly verb: "task-edit"; readonly id: TaskNumber } & TaskEdit)
	| {
			/** `at` absent: `--clear`. */
			readonly verb: "task-deadline";
			readonly id: TaskNumber;
			readonly at?: number;
	  }
	| {
			readonly verb: TaskOrderVerb;
			readonly id: TaskNumber;
			readonly refs: readonly TypedNode[];
			readonly remove?: true;
	  }
	| {
			readonly verb: "task-deps-set";
			readonly sets: readonly {
				readonly id: TaskNumber;
				readonly after: readonly TaskNumber[];
			}[];
	  }
	| ({
			readonly verb: "task-gate-new";
			readonly before: readonly TypedNode[];
			readonly after?: readonly TypedNode[];
			readonly until: readonly GateTerm[];
	  } & GateFlags)
	| {
			readonly verb: "task-priority";
			readonly order: readonly TaskNumber[];
	  }
	| {
			readonly verb: "task-gate-wait";
			readonly id: GateNumber;
			readonly note: string;
	  }
	| ({
			readonly verb: "task-gate-edit";
			readonly id: GateNumber;
			readonly until?: readonly GateTerm[];
	  } & GateFlags)
	| {
			readonly verb: "task-link";
			readonly id: TaskNumber;
			readonly url: string;
	  }
	| {
			readonly verb: "task-bind";
			readonly id: TaskNumber;
			readonly agent: string;
	  }
	| ({
			readonly verb: "task-done";
			readonly id: TaskNumber;
			readonly title?: string;
			readonly body: string;
	  } & ReportFlags &
			LabelledLinks)
	| {
			readonly verb: "task-workflow-enter";
			readonly id: TaskNumber;
			readonly state?: string;
			readonly project?: string;
	  }
	| {
			readonly verb: "orchestrator-start";
			readonly root?: string;
			readonly prompt?: string;
	  }
	| { readonly verb: "orchestrator-mode-show" }
	| {
			readonly verb: "orchestrator-mode";
			readonly mode: OrchestratorMode;
	  }
	| {
			readonly verb: "orchestrator-forks-drop";
			readonly key?: string;
			readonly words?: true;
			readonly allWaiting?: true;
	  }
	| {
			readonly verb: "orchestrator-emit";
			readonly type: string;
			readonly text: string;
	  };

export type BrowserVerb = Extract<DeclaredVerb, `browser-${string}`>;

/** Where the asking `devhub` ran. */
type RanIn = { readonly cwd?: string };

/** The verbs whose command is what their card says they take. */
type TakenVerb = Exclude<
	DeclaredVerb,
	MadeCommand["verb"] | BrowserVerb | "settings-check"
>;

/** A verb and what it is asked with. */
export type TellCommand =
	| MadeCommand
	| {
			readonly [V in TakenVerb]: { readonly verb: V } & ByName<
				DeclaredCard<V>["takes"]
			>;
	  }[TakenVerb]
	| {
			readonly [V in Exclude<BrowserVerb, "browser-run">]: {
				readonly verb: V;
			} & ByName<DeclaredCard<V>["takes"]> &
				RanIn;
	  }[Exclude<BrowserVerb, "browser-run">]
	| ({
			readonly verb: "settings-check";
			/** The text of `file`, read where the command ran. */
			readonly source?: string;
	  } & ByName<DeclaredCard<"settings-check">["takes"]>)
	| ({
			readonly verb: "browser-run";
			/** The script's text, read where the command ran, or piped in (`filename` `stdin`). */
			readonly source?: string;
	  } & ByName<DeclaredCard<"browser-run">["takes"]> &
			RanIn);

export type TellVerb = TellCommand["verb"];

/** What the entries of `browser`'s verbs stand between. */
const BROWSER_USAGE = `browser (ワークスペースのブラウザ。横のブラウザのペーンにあり、Playwright MCP のツールで操作する)
  ${SEEN_IN_IT}を見る・撮るときは、このブラウザを使う。
  Playwright や puppeteer を入れたり、ブラウザのスクリプトを書いたりしない。
    browser navigate http://localhost:5173/
    browser wait-for --load
    browser take-screenshot --full-page        # PNG に保存される: そのファイルを読む
${helpOf("browser")}
  --tab N はタブの番号 (tabs list の、0 から)。なければ自分の今のタブ。
  マスターがこのエージェントに DevHub のブラウザ (${grantLabel("full_session")} か${grantLabel("private")}) を
  許可していない間は断る (${PER_AGENT}[browser] agent_access がなければ
  何もない)。そのときはマスターに一度許可を頼み、繰り返さず、
  自分のブラウザを代わりに使わない。マスターが操作を引き取っている間も断る。`;

/** From their declarations, without the `--workspace` every line takes. */
const PANE_USAGE = [
	"pane / term (自分のワークスペースのターミナル: そのペーンとタブ、その中で動くもの。どの行も",
	"             --workspace <w> を取る。ペーンは id (r…、pane list の)、focused、self、または",
	"             場所: left、bottom-right、whole、… タブ 2 なら t2/right)",
	...PANE_DECLARATIONS.flatMap((declaration) =>
		(declaration.signatures ?? []).map((signature) =>
			helpEntry(
				`  ${signatureText(declaration, {
					...signature,
					flags: (signature.flags ?? []).filter(
						(flag) => flag.name !== "workspace",
					),
				}).replace(/^:/u, "")}`,
				signature.title ?? declaration.title ?? "",
			),
		),
	),
].join("\n");

export const TELL_USAGE = `devhub --tell — 動いている DevHub に、ウインドウでできることを頼む。

usage: devhub --tell [--json] [--as <name>] <subcommand> [arguments]

${helpEntry("  --json", "答えをテキストではなく JSON で出す (スクリプトとエージェント向け)")}
${helpEntry("  --as <name>", `${NOT_STARTED_BY_DEVHUB} (Claude Desktop、スクリプト) の名前。agent wait --any で何を読んだかをこの名前で記録し、マスターに聞くときもこの名前で呼ぶ。付けなければそうした呼び出し元はすべて 1 つの "${OUTSIDE_LABEL}"。DevHub の中では断る (呼び出し元はそのエージェント)`)}
${helpEntry("  --help, -h", "この説明。コマンドに付ければそのコマンドの、名詞だけ (task、escalation、…) に付ければその名詞のコマンドの説明だけ (-- より前ならどこに置いてもよい)")}
${helpEntry("  --<flag> <文>|-", TEXT_RULE)}
${helpEntry("  --", "これより後の語はすべて位置引数として読む (- で始まる語など)。これより前で、どのコマンドも取らないオプションは位置引数として読まずに断る")}

${helpOf("skill", "settings")}

何かを始めたり作ったりするコマンドは、選ぶことをすべて引数で受け取る。必須のフラグには
既定がないので、結果はマスターの設定や一覧の先頭に左右されない。値は profile list と
issue actions で見る。足りない呼び出しは何も変えず、足りないフラグとその値を言う。

workspaces
${helpOf("workspace")}

agents
${helpOf("profile", "agent", "session")}

group chat (docs/group-chat.md: ${GROUPS_AGENTS}とマスターの 1 つの会話。
エージェントはマスターがグループのタブで加える)
${helpOf("group")}

issues
${helpOf("issue")}

${BROWSER_USAGE}

${PANE_USAGE}

app
${helpOf("usage", "secrets", "agent-access", "extensions", "command", "run", "focus", "debug", "perf", "notify", "link")}

<w> はワークスペースの id、フォルダ、名前、"scratch"、"orchestrator" (リーダーのフォルダ、
Orchestrator 行のワークスペース)。フォルダは ${CALLERS_MACHINE}のもの (SSH ホストなら
ホストのもの)。パス (/x、./x、../x、~/x) で書けばいつもフォルダで、それを開いている
ワークスペース。agent new、session list、agent resume では、開いているものがなければ
そのフォルダそのもの (agent new は${NOT_TAKEN_TO}開くか、クローンのメインの
チェックアウトなら --branch の worktree を作り、クローンは開かない)。ほかのコマンドは
開いているワークスペースに対して働き、先にフォルダを開くよう言う (workspace open <path>)。
<a> はエージェントの id (か、一意に決まるその先頭) か名前。<session> は session list の
セッションの id (か、一意に決まるその先頭)。

--tell のコマンドはウインドウに選択やシートを出さない。focus (と明示した --focus) のほか
は、ウインドウの選択や表示を変えず、キーボードを移さず、前面にも出さない: コマンドが作るも
のは Sidebar に選択せずに出る (例外は、選択中のワークスペースを閉じたとき: 行がなくなり、
次の行を選ぶ)。ウインドウなら聞くところは、コマンドが答えを引数で受け取る。

orchestrator (Orchestrator 行: タスク、エスカレーション、イベント)
${helpOf("board", "status", "task", "escalation", "trouble", "memory", "orchestrator")}

残っている既定は決まっていて、設定からは読まない: agent read … --last ${String(DEFAULT_READ_LAST)}、agent wait … --until any
--timeout ${String(DEFAULT_AGENT_WAIT_SECONDS)}、session list --limit ${String(DEFAULT_SESSIONS_LIMIT)}、session list と agent resume がセッションを探す自分の
ワークスペース (agent resume はその次に session list --all と同じすべてのフォルダ) — これは
どこで動いているかで、設定ではない。`;

export type TellParse =
	| {
			readonly kind: "tell";
			readonly command: TellCommand;
			readonly json: boolean;
			readonly as?: string;
	  }
	| { readonly kind: "invalid"; readonly message: string };

const CALLER_LABEL_MORE = 63;
const CALLER_LABEL = new RegExp(
	`^[A-Za-z0-9][A-Za-z0-9_.@-]{0,${String(CALLER_LABEL_MORE)}}$`,
	"u",
);

export function callerLabelProblem(label: string): string | undefined {
	return CALLER_LABEL.test(label)
		? undefined
		: `--as には名前を渡してください: 英数字 1 つに、英数字・'_'・'.'・'@'・'-' が ${String(CALLER_LABEL_MORE)} 個まで。${JSON.stringify(label)} は使えません。`;
}

// --- the verbs, by their cards ------------------------------------------------

/** The verbs that are gone, by the words they were typed as. */
const GONE: Readonly<Record<string, string>> = {
	sure: "sure はなくなりました。ゲートはすぐ作られます (確認待ちはありません)。要らないゲートなら devhub --tell task gate remove <g> で外してください。",
	"agent keep":
		"agent keep はなくなりました。エージェントをタスクに付け (task bind T A)、待つものを計画に書いてタスクを待たせてください: ほかのタスクなら task after T <task>、ほかのことなら task gate new --before T --until <条件> --expect <いつごろ>。",
	"escalation revise": `escalation revise はなくなりました。取り下げたエスカレーションを同じ文面のまま上げ直すなら escalation reraise ID、文面を変えるなら (差し戻されたものは --returned ID --reply "<返事>" も付けて) ${RAISE_NEW}。`,
	"escalation recheck":
		"escalation recheck はなくなりました。DevHub は、メンバーが動き出したとき、タスクが閉じたとき、マスターが一括再確認したとき (orchestrator recheck) にエスカレーションを取り下げ、上げた者に見直すよう伝えます。取り下げられてもまだ困っているなら、変わったことを添えて上げ直してください (escalation reraise ID)。",
	...goneFrom(
		"escalation",
		["return", "release"],
		(verb) =>
			`${verb} はなくなりました。${LEADER_ANSWERS_BY}代理回答し、${NOT_YOURS_ONLY} escalation screen ID ${PROXY_RELEASE} で上げてください。`,
	),
	"escalation answer": `escalation answer はなくなりました。${LEADER_ANSWERS_BY}メンバーのエスカレーションに代理回答します。${BOARD_IS_THE_MASTERS}通知には答えず、対応してください。`,
	"escalation resolve":
		"escalation resolve はなくなりました。開いている問いは答えか escalation withdraw で終わります。まだマスターが要る問いは新しいエスカレーションにしてください (escalation new --task T …)。",
	...goneFrom(
		"escalation",
		["ask", "close", "hold", "wait", "resume", "link"],
		(verb) =>
			`${verb} はなくなりました。エスカレーションは 1 つの問いとその答えです。続きは同じタスクの新しいもの (escalation new --task T …)、もう成り立たないものは取り下げ (escalation withdraw ID)、待ちは計画 (task after / task gate new)、リンクはタスク (task link) でしてください。`,
	),
	"trouble resolve": `trouble resolve はなくなりました。確かめて閉じるなら trouble screen N answer ${MEMBER_WORDS} --reason "<何がどうだったか>" を使ってください (メンバーへの言葉も一緒に届くので、agent send は要りません)。`,
	"trouble pass": `trouble pass はなくなりました。マスターに上げるなら trouble screen N ${TROUBLE_RELEASE} を使ってください。`,
	bug: `bug はなくなり、trouble (困りごと) になりました。${formOf("trouble-new")} で上げ、開いているものは trouble list で見てください。`,
	"browser resize":
		"browser resize はなくなりました。ブラウザの大きさはマスターのペーンの大きさで、DevHub はエージェントのためには変えません。別の幅で見るには、その幅を前提に browser evaluate するか、マスターに頼んでください。",
	attachment:
		"attachment はなくなりました。画像は見せるエスカレーションに添付してください: escalation new … --attach FILE[=CAPTION]。",
	memo: `memo ${MEMO_GONE}`,
	"task unqueue":
		"task unqueue はなくなりました。開始はすぐ受け付け、上限が許すときに DevHub が実行します (run_background) — 捨てる待ち行列はありません。要らなくなった開始は、エージェントが起動してから止めるか (agent stop)、タスクを task drop してください。",
	"task status":
		"task status はなくなりました。タスクの状態は計画から導かれます。前のものが終わっていない (task after T <task>) か、前のゲートが満たされていない (task gate new --before T …) と待ち、そうでなければ動かせます。",
	"orchestrator request":
		"orchestrator request はなくなりました。タスクはボードの + で作ります (task list)。",
	...goneFrom(
		"orchestrator timer",
		["set", "clear"],
		(verb) =>
			`${verb} はなくなりました。リーダーは自分のタイマーを作りません。待ちはゲート (task gate new --until …)、繰り返しの仕事はマスターの [[orchestrator.timers]] です。`,
	),
};

function goneFrom(
	noun: string,
	verbs: readonly string[],
	words: (verb: string) => string,
): Readonly<Record<string, string>> {
	return Object.fromEntries(
		verbs.map((verb) => [`${noun} ${verb}`, words(`${noun} ${verb}`)]),
	);
}

function byWords<T>(
	table: readonly (readonly [string, T])[],
): readonly { readonly words: readonly string[]; readonly of: T }[] {
	return table
		.map(([words, of]) => ({ words: words.split(" "), of }))
		.sort((a, b) => b.words.length - a.words.length);
}

/** A verb that is a line of another's has no words of its own. */
const SPELLED = (Object.keys(VERB_CARDS) as CardedVerb[])
	.filter((verb): verb is DeclaredVerb => VERB_CARDS[verb].kind === "declared")
	.map((verb) => [VERB_CARDS[verb].spelled, verb] as const);
const TYPED = byWords(SPELLED);
const GONE_AS = byWords(Object.entries(GONE));

/**
 * Words a verb begins with that are no verb themselves, each with the words
 * that go on from it, in the cards' order.
 */
const NOUNS = byWords(nounsOf(SPELLED.map(([spelled]) => spelled)));

function nounsOf(
	spelled: readonly string[],
): readonly (readonly [string, readonly string[]])[] {
	const nouns = new Map<string, Set<string>>();
	for (const words of spelled.map((one) => one.split(" ")))
		for (let at = 1; at < words.length; at += 1) {
			const noun = words.slice(0, at).join(" ");
			nouns.set(noun, (nouns.get(noun) ?? new Set()).add(words[at]!));
		}
	return [...nouns]
		.filter(([noun]) => !spelled.includes(noun))
		.map(([noun, following]) => [noun, [...following]]);
}

function unfinished(
	noun: string,
	following: readonly string[],
	next: string | undefined,
): string {
	const named =
		following.length > 2
			? `${following.join("、")} のどれか`
			: `${following.join(" か ")} `;
	const not = next === undefined ? "" : ` (${JSON.stringify(next)} ではなく)`;
	return `${noun} のあとには ${named}を付けてください${not}。形は次のとおりです:\n${formsOf(noun)}`;
}

function begunWith<T extends { readonly words: readonly string[] }>(
	table: readonly T[],
	args: readonly string[],
): T | undefined {
	return table.find(({ words }) =>
		words.every((word, index) => args[index] === word),
	);
}

function readVerb(verb: DeclaredVerb, words: readonly string[]): TellCommand {
	const line = new TellLine(VERB_CARDS[verb].takes, words, () =>
		synopsisOfVerb(verb),
	);
	const read = LINES[verb] as ((read: typeof line) => TellCommand) | undefined;
	return read?.(line) ?? ({ verb, ...line.byName() } as unknown as TellCommand);
}

/** The command `of` begins with, or a noun's commands, alone (`docs/devhub-cli.md`). */
export function tellHelp(of: readonly string[] = []): string {
	const words = (begunWith(TYPED, of) ?? begunWith(NOUNS, of))?.words ?? [];
	const said =
		words.join(" ") === "browser"
			? BROWSER_USAGE
			: words[0] === "pane" || words[0] === "term"
				? PANE_USAGE
				: helpUnder(words.join(" "));
	return said === undefined
		? TELL_USAGE
		: `${said}\n\nほかのコマンドと、どのコマンドも取る語 (--json、--as、文の渡し方、--): devhub --tell help`;
}

/** From the command's first word on, past `--tell`'s own. */
function helpAskedOf(argv: readonly string[]): readonly string[] {
	const words = argv.filter((word) => !isHelpWord(word));
	const first = words.findIndex(
		(word, at) => !word.startsWith("-") && words[at - 1] !== "--as",
	);
	return first < 0 ? [] : words.slice(first);
}

/** The nouns that are their own `list`, typed alone. */
const LISTED_BARE: Readonly<Record<string, DeclaredVerb>> = {
	task: "task-list",
	"browser tabs": "browser-tabs-list",
};

function readWords(args: readonly string[]): TellCommand {
	const verb = begunWith(TYPED, args);
	if (verb !== undefined)
		return readVerb(verb.of, args.slice(verb.words.length));
	const [head, next] = args;
	if (head === undefined) return { verb: "help" };
	const bare = LISTED_BARE[args.join(" ")];
	if (bare !== undefined) return readVerb(bare, []);
	if (head === "agent" && next === "wait-background")
		return { verb: "decoy", name: "wait_background" };
	const gone = begunWith(GONE_AS, args);
	if (gone !== undefined) throw new Refusal(gone.of);
	const noun = begunWith(NOUNS, args);
	if (noun === undefined)
		throw new Refusal(
			`${JSON.stringify(head)} は --tell のサブコマンドではありません。devhub --tell help で確かめてください。`,
		);
	throw new Refusal(
		unfinished(noun.words.join(" "), noun.of, args[noun.words.length]),
	);
}

/**
 * Everything after `--tell`. Paths, and a `-` that stands for text, are left as
 * typed: `request.ts` puts in what they stand for.
 */
export function parseTellArguments(argv: readonly string[]): TellParse {
	if (asksForHelp(argv))
		return {
			kind: "tell",
			command: { verb: "help", of: helpAskedOf(argv) },
			json: false,
		};
	let args = [...argv];
	let json = false;
	let as: string | undefined;
	try {
		for (;;) {
			if (args[0] === "--json") {
				json = true;
				args = args.slice(1);
				continue;
			}
			if (args[0] === "--as" || args[0]?.startsWith("--as=") === true) {
				const value = args[0] === "--as" ? args[1] : args[0].slice(5);
				if (value === undefined) throw new Refusal(valueWanted("--as"));
				const problem = callerLabelProblem(value);
				if (problem !== undefined) throw new Refusal(problem);
				as = value;
				args = args.slice(args[0] === "--as" ? 2 : 1);
				continue;
			}
			break;
		}
		const command = readWords(args);
		return {
			kind: "tell",
			command,
			json: json || ("json" in command && command.json === true),
			...(as === undefined ? {} : { as }),
		};
	} catch (error) {
		if (error instanceof Refusal)
			return { kind: "invalid", message: error.message };
		throw error;
	}
}
