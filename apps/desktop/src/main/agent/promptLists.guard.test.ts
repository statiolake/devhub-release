/**
 * What the prompts list in words of their own (the skills, the charter, how
 * to raise again), each against what the code holds: a verb, a flag, a grant
 * or a state added there is to be said here too, and one gone is to go.
 */

import { describe, expect, it } from "vitest";
import { BROWSER_GRANTS, grantLabel } from "../../model/grants.js";
import { KIND_CARDS } from "../../model/escalationKinds.js";
import { GATE_KINDS } from "../../model/gateTerms.js";
import { TERM_DECLARATION } from "../../model/paneCommands.js";
import type { WorkflowState } from "../../model/configTables/workflows.js";
import { RAISE_NEW } from "../../model/ruleCards.js";
import type {
	MemberProfileProblem,
	StartName,
} from "../../model/startRules.js";
import type { TellFlag } from "../../model/tellArguments.js";
import { VERB_CARDS, type VerbCard } from "../../model/verbCards.js";
import type { BrowserCommand } from "../browser/verbs.js";
import { verbRefusal } from "../browser/filledPage.js";
import { charterFor } from "../orchestrator/orchestratorCharter.js";
import {
	browserSkillText,
	devhubSkillText,
	memberSkillText,
	terminalSkillText,
} from "./devhubSkill.js";

const DEVHUB = devhubSkillText("devhub");
const MEMBER = memberSkillText("devhub");
const TERMINAL = terminalSkillText("devhub");
const BROWSER = browserSkillText("devhub");
const CHARTER = charterFor("fork", "devhub");

const CARDS: readonly VerbCard[] = Object.values(VERB_CARDS);

const flagsOf = (card: VerbCard): readonly TellFlag[] =>
	"takes" in card ? (card.takes.flags ?? []) : [];

/** The one part of `text` that `pattern` captures. */
function part(text: string, pattern: RegExp): string {
	const found = pattern.exec(text)?.[1];
	if (found === undefined) throw new Error(`${String(pattern)} is not said`);
	return found;
}

describe("a list the prompts write by hand", () => {
	it("names every verb that takes --meta", () => {
		const said = part(DEVHUB, /`--meta` を付けられるのは (.+?) だけ/u);
		expect(
			[...said.matchAll(/`([^`]+)`/gu)].map((one) => one[1]).sort(),
		).toEqual(
			CARDS.filter((card) => flagsOf(card).some((one) => one.name === "meta"))
				.map((card) => card.spelled)
				.sort(),
		);
	});

	it("names every question `workspace close` takes an answer to", () => {
		const example = part(DEVHUB, /(devhub --tell workspace close W .+)/u);
		for (const { name } of flagsOf(VERB_CARDS["workspace-close"]))
			expect(example).toContain(`--${name}`);
	});

	it("says every reason a member cannot run on a profile", () => {
		const said: Record<MemberProfileProblem<unknown>["kind"], string> = {
			bare: "素のもの",
			no_gui: "GUI がないもの",
			limited: "上限に達したもの",
		};
		expect(DEVHUB).toContain(`(${Object.values(said).join("、")}は断られ`);
	});

	it("says every name the leader's side gives", () => {
		const said: Record<StartName, string> = {
			branch: "`--branch`",
			worktree: "`--worktree-name` (`--root` では不要)",
			agent: "`--name`",
		};
		expect(DEVHUB).toContain(`${Object.values(said).join("、")} が必須`);
	});

	it("says every verb that discards a task's work, which a member only asks for", () => {
		expect(
			CARDS.filter((card) => card.class === "discard").map(
				(card) => card.spelled,
			),
		).toEqual(["task drop", "task cleanup"]);
		expect(MEMBER).toContain("タスクを外す・後片付けは実行されず");
	});

	it("says every end `term wait` waits for", () => {
		const said = part(TERMINAL, /`term wait` は (.+?) のどれかを待ち/u);
		const wait = TERM_DECLARATION.signatures?.find(({ positionals }) =>
			JSON.stringify(positionals?.[0]).includes('"wait"'),
		);
		expect([...said.matchAll(/--([a-z]+)/gu)].map((one) => one[1])).toEqual(
			(wait?.flags ?? [])
				.map((one) => one.name)
				.filter((name) => name !== "timeout" && name !== "workspace"),
		);
	});

	it("says every grant of the browser", () => {
		const said = part(BROWSER, /チェックする: (.+?)。マスターの/u);
		expect([...said.matchAll(/「([^」]+)」/gu)].map((one) => one[1])).toEqual(
			BROWSER_GRANTS.map(grantLabel),
		);
	});

	it("says every verb refused on a page a secret was filled into", () => {
		const said = part(
			BROWSER,
			/そのページが変わるまで (.+?) と CDP の直接の命令は断られる/u,
		);
		const verbs = CARDS.flatMap(({ spelled }) =>
			spelled.startsWith("browser ")
				? [spelled.slice("browser ".length).replace(" ", "-")]
				: [],
		) as BrowserCommand["verb"][];
		expect(said.split("、")).toEqual([
			...verbs.filter((verb) => verbRefusal(verb) !== undefined),
			// Refused as a command an Agent names, not as a verb.
			"evaluate",
		]);
	});

	it("says every kind of condition a gate takes", () => {
		const said = part(CHARTER, /条件: (external:.+?)。\*\*/u);
		expect(
			[...said.matchAll(/(?:^| \/ )([a-z]+):/gu)].map((one) => one[1]).sort(),
		).toEqual([...GATE_KINDS].sort());
	});

	it("says what a task does in every kind of step", () => {
		const waits: Record<
			Exclude<NonNullable<WorkflowState["work"]>, "active">,
			string
		> = {
			waiting: 'work = "waiting" / ',
			deferred: '"deferred" なら待機でゲートを待ち、',
			paused: '"paused" なら待機',
		};
		expect(CHARTER).toContain(Object.values(waits).join(""));
	});

	it("says every flag to give again with `escalation new`", () => {
		// The ask itself, the pull request of an event, the reply to a
		// return, and the word that no picture is needed are said apart.
		const apart = ["task", "title", "body", "pr", "returned", "reply"].concat(
			"no-visual-appropriate",
		);
		const said = part(RAISE_NEW, /要るものは付け直します \((.+?)。/u);
		expect(
			[...said.matchAll(/--([a-z-]+)/gu)].map((one) => one[1]).sort(),
		).toEqual(
			flagsOf(VERB_CARDS["escalation-new"])
				.filter((one) => one.unsaid === undefined)
				.map((one) => one.name)
				.filter((name) => !apart.includes(name))
				.sort(),
		);
	});

	it("lists what DevHub raises by its rules, and nothing an agent alone raises", () => {
		for (const card of Object.values(KIND_CARDS))
			expect([card.kind, card.devhubs !== undefined]).toEqual([
				card.kind,
				card.raisedBy.includes("DevHub"),
			]);
	});
});
