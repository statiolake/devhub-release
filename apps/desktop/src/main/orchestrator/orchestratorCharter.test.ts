import { NO_OWN_BROWSER } from "../../model/grants.js";
import {
	anAgentId,
	aTaskNumber,
	anEscalationNumber,
	aGateNumber,
} from "../../model/ids.testKit.js";
import type { VerbCard } from "../../model/verbCards.js";
import { readFileSync, rmSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { GATEABLE } from "../../model/gateTerms.js";
import { SCREENER_CRITERIA } from "../../model/ruleCards.js";
import {
	QUESTION_TAG,
	TROUBLE_SCREENING_TAG,
} from "../../model/orchestratorEvents.js";
import {
	INJECTED_TEXTS,
	type InjectedText,
} from "../../model/injectedTexts.js";
import { KIND_CARDS } from "../../model/escalationKinds.js";
import { ORCHESTRATOR } from "../../model/configTables/orchestrator.js";
import { DEFAULT_ACTION_ID } from "../../model/agentActions.js";
import { ROW_RULES } from "../../model/row.js";
import { EVENT_TYPES } from "./events.js";
import { devhubCommandIs } from "../agent/devhubCommand.js";
import {
	CHARTER_ROLES,
	charterFor,
	DEFAULT_WORKER_GUIDE,
} from "./orchestratorCharter.js";
import { forkMessage, gateCheckMessage } from "./forkDelivery.js";
import { TELL_USAGE } from "../cli/tell/command.js";
import { answerAbout, reviewGatesWords } from "./eventWords.js";
import {
	orchestratorLaunchSkill,
	orchestratorSkillPaths,
	withOrchestratorSkill,
} from "./orchestratorSkill.js";
import { makeTempDir } from "../../model/temp.testKit.js";
import { devhubLinksIn, parseDevhubLink } from "../../model/devhubLink.js";
import { typedEscalation, typedTask } from "../../model/tellArguments.js";

/** The launcher a skill under the user data `/u` names. */
const CLI = orchestratorSkillPaths("/u").cli;
const ORCHESTRATOR_CHARTER = charterFor("fork", CLI);

/** Words that tell a session to fork or hand work to a subagent. */
const DELEGATION = [
	/サブエージェント/u,
	/subagent/iu,
	/Agent ツール/u,
	/fork する/u,
	/fork の(とき|中|要約)/u,
	/fork サブ/u,
	/fork に渡/u,
	/fork_deliveries/u,
];

const delegation = (text: string) =>
	DELEGATION.filter((pattern) => pattern.test(text)).map(String);

describe("deadlines in what the leader is told", () => {
	const texts = [
		...CHARTER_ROLES.map((role) => charterFor(role, CLI)),
		TELL_USAGE,
	];

	it("never demands that every task be placed or carry a deadline", () => {
		for (const text of texts) {
			expect(text).not.toMatch(/未配置|unplaced/iu);
			expect(text).not.toMatch(/期限も最遅完了もないタスクは作れない/u);
			expect(text).not.toMatch(/既定の期限/u);
			expect(text).not.toMatch(/Every task is placed/u);
		}
	});

	it("says a deadline is optional, set only when one is explicitly given, never a provisional one", () => {
		expect(ORCHESTRATOR_CHARTER).toContain("期限は任意。既定は期限なし。");
		expect(ORCHESTRATOR_CHARTER).toContain(
			"締め切りをはっきり示したときだけ付ける",
		);
		expect(ORCHESTRATOR_CHARTER).toContain(
			"仮の期限・目安の期限は決して付けない",
		);
		expect(TELL_USAGE.replace(/\s+/gu, "")).toContain(
			"--deadline:本当の、はっきりした期限",
		);
	});
});

describe("the charter's start line", () => {
	it("passes every flag issue assign requires, --action included", () => {
		const line = /issue assign <[^>]*> --task T [^(]*/u.exec(
			ORCHESTRATOR_CHARTER,
		)?.[0];
		expect(line).toContain("--action issue_assignment");
		expect(ORCHESTRATOR_CHARTER).toMatch(
			/issue assign には --action <id> も要る/u,
		);
	});
});

describe("the charter, by role", () => {
	it("has two roles: the leader (router and forks, the proxy turn included) and the gate checker", () => {
		expect(CHARTER_ROLES).toEqual(["fork", "gate"]);
		const leader = charterFor("fork", CLI);
		// Screening is a leader turn: no screener's charter.
		expect(leader).toContain(
			"**リーダーはメンバーのトランスクリプトを読めない**",
		);
		expect(leader).toContain("escalation screen N <判定>");
		// The decoy is listed with the right verdicts, and named as wrong.
		expect(leader).toContain("release --incomplete: (誤り。");
		const text = charterFor("fork", CLI);
		expect(text).toContain("## 4. リーダーと fork");
		expect(text).toContain("## ゲートの確認 ([gate.check])");
		expect(text).toContain("## 13. モード");
		expect(text).not.toContain("scratch");
		expect(text).not.toContain("## 4. レビュー係");
		expect(ORCHESTRATOR_CHARTER).toBe(text);
	});

	it("tells forks to read the master's decisions in the leader's memory in their conversation (no decision log), and has no reviewer", () => {
		const text = charterFor("fork", CLI);
		expect(text).toContain("**記憶**");
		expect(text).not.toMatch(/decisions (search|show|add|ng|revert)|決定ログ/u);
		expect(text).toContain(
			"マスターの判断は、会話にある「■ リーダーの記憶」で引く",
		);
		expect(text).not.toContain("レビュー係");
		// The fork inherits the charter: its note repeats none of it.
		const message = forkMessage({ texts: ["x"], events: [] }, anAgentId("o"));
		expect(message).not.toContain("基準: …");
		expect(message).not.toContain("憲章");
		expect(message).toContain("(fork。メインリーダーは o)");
	});

	it("tells the fork role about forking", () => {
		expect(delegation(charterFor("fork", CLI)).length).toBeGreaterThan(0);
	});

	it("tells the leader no fork reports to the main leader, and only the master's answers reach it", () => {
		const text = charterFor("fork", CLI);
		expect(text).toContain(
			"**fork の結果はメインリーダーに届かない** (報告はない)",
		);
		expect(text).toContain(
			"メインリーダーの Context に DevHub が自分から入れるのは、マスターがエスカレーションに答えたときのその答え (1 度だけ届く) と「■ リーダーの記憶」だけ",
		);
		expect(text).toContain("ほかのリーダーの結果は届かないので、今の状態は");
		// No line asks the main leader to act, and no batch of summaries.
		expect(text).not.toContain("リーダーへ:");
		expect(text).not.toContain("ほかのリーダーの処理結果です");
	});

	it("encourages a handler to act on other tasks and escalations, its subject a focus, not a limit", () => {
		const has = (role: Parameters<typeof charterFor>[0], words: string) =>
			charterFor(role, CLI).includes(words);
		for (const role of ["fork"] as const) {
			expect(has(role, "件はすべて平等")).toBe(true);
			expect(
				has(
					role,
					"ほかのタスクやエスカレーションも片付ける・進めるなら、それにも手を打つ",
				),
			).toBe(true);
			expect(has(role, "escalation screen N answer")).toBe(true);
			expect(has(role, "マスターの代わりに答えない")).toBe(false);
			expect(has(role, "はっきり決める")).toBe(false);
			expect(has(role, "件をまたいだ手")).toBe(false);
		}
	});

	it("states the escalation policy: proxy judgement, act first, only the irreversible and completion go to the person, answers applied across, corrections learned", () => {
		for (const role of ["fork"] as const) {
			const text = charterFor(role, CLI);
			for (const words of [
				"マスターの代わりに判断する (あなたの役目)",
				"タスクをまたいだ一貫した判断",
				"中継だけは無価値",
				"取り消せることはすべて自分で決めて先に実行する",
				"**エスカレーションはメンバーが上げる**",
				"**あなたに回ったメンバーのエスカレーションは代理回答する**",
				"あなたが答えるのは代理判断の escalation screen N answer … だけ",
				"違うのは、マスターにしか決められないこと (4) と完了の確認だけ",
				"**通知はひとつの梯子を上る**",
				"同じ段に 2 度は届かない",
				"「再試行」(失敗したことをもう一度する: 通知なら事実を読み直して最初の受け手から、止まったメンバーなら CLI を同じセッションで起動し直し、止まったところから続けさせる",
				"**DevHub の通知は事実と次の一手を述べる**",
				"マスターが作業を再開して一括で再確認したとき",
				"承認を求めた PR がマージ済みかクローズ済みになったとき",
				"**決める前に「■ リーダーの記憶」に沿う**",
				"memory forget N で消せる",
				"同じ理由で決まるほかの開いているエスカレーション",
			])
				expect({ role, words, found: text.includes(words) }).toEqual({
					role,
					words,
					found: true,
				});
		}
		for (const role of ["fork"] as const) {
			const text = charterFor(role, CLI);
			expect(text).not.toContain("迷ったら後者");
			expect(text).not.toContain("推測せずエスカレーションを起票する");
			expect(text).not.toContain("--reversible|--irreversible");
			expect(text).not.toContain("DevHub が起票したものはマスターに残す");
		}
		expect(charterFor("fork", CLI)).toContain("担当がいない作業は");
	});

	it("names no event, notice, kind or setting that DevHub does not have", () => {
		const known = new Set<string>([
			...EVENT_TYPES,
			...Object.keys(ROW_RULES),
			...Object.values<InjectedText>(INJECTED_TEXTS).flatMap(({ inside }) =>
				inside?.kind === "leader_notice" ? [inside.notice] : [],
			),
			QUESTION_TAG,
			TROUBLE_SCREENING_TAG,
			...Object.keys(KIND_CARDS),
			...Object.keys(ORCHESTRATOR.keys).flatMap((key) => [
				key,
				`orchestrator.${key}`,
			]),
			DEFAULT_ACTION_ID,
			// A workflow state's key, an own session's purpose, Claude's Agent
			// tool's argument and a file of the person's.
			"exit_approval",
			"gate_checker",
			"subagent_type",
			"decisions.md",
		]);
		const named = CHARTER_ROLES.flatMap((role) =>
			[
				...charterFor(role, CLI).matchAll(
					/(?<![\w/.-])[a-z]+(?:[._][a-z]+)+(?![\w/])/gu,
				),
			].map((one) => one[0]),
		);
		expect(named).toContain(QUESTION_TAG);
		expect(named.filter((name) => !known.has(name))).toEqual([]);
	});

	it("asks of every gate whether it is still right, in the gates and in the plan review", () => {
		for (const role of ["fork"] as const) {
			const text = charterFor(role, CLI);
			expect(text).toContain("ゲートがまだ適切かは、計画の見直し (12) で問う");
			for (const words of [
				`ゲートを付けられるのは、${GATEABLE}だけ`,
				"ゲートはすぐ作られ、そのあとに見直しを求められる",
			])
				expect(text).toContain(words);
		}
		expect(ORCHESTRATOR_CHARTER).toContain(
			"**開いているゲートは、満たされたかではなく、まだ適切かを問う**",
		);
	});

	it("has every leader turn raise a stumble on DevHub, even one wrong operation, as a new task in that turn", () => {
		// The router and every fork read the one `fork` charter.
		const text = charterFor("fork", CLI);
		expect(text).toContain(
			"**リーダーが DevHub の動作でつまずいたり、DevHub の操作を一度でも誤ったりしたら",
		);
		expect(text).toContain(
			"回避して終わりにせず、その番で「DevHub への要望: …」として上げる**",
		);
		// A trouble, separate by default: a task of its own naming T.
		expect(text).toContain(
			'devhub --tell trouble new --title "DevHub への要望: <どこでどうつまずいたか>" --task T --body -',
		);
		expect(text).toContain("上げなければ次の fork も同じところでつまずく");
	});

	it("has the leader answer for the master as a rule, a member's plan included, and release only what it must not answer", () => {
		const text = charterFor("fork", CLI);
		// Delegated judgment is the default: the leader decides what it can,
		// and releases only what the screener's criterion 3 says is the
		// master's alone (the screener's criteria, said once).
		expect(text).toContain(
			"**代理判断が既定: あなたが決められることはあなたが決め、マスターに上げるのは上げなければならないものだけ**",
		);
		// What reaches the leader is a proxy judgement: the screener already
		// sent back what cannot be judged from itself.
		expect(text).toContain(
			"過去のマスターの判断 (「■ リーダーの記憶」) に従って代理回答する。回答してはいけない部類ならば、理由をつけて release する",
		);
		expect(text).toContain(
			"情報が足りないと感じても、差し戻さず (それはスクリーナーの役目)",
		);
		expect(text).toContain(
			`マスターにしか決められないのは、${SCREENER_CRITERIA.toMaster.ja.slice("マスターにしか決められない: ".length)}`,
		);
		expect(text).not.toContain("審査");
		expect(text).not.toContain("send-back");
		expect(text).toContain(
			"メンバーが困ったこと (行き詰まった、動かない、断られた、通知や断りが不適当で何もできない) はエスカレーションではなく、メンバーに devhub --tell trouble new … で上げさせる",
		);
		// DevHub's rule-based kinds stay as they are.
		expect(text).toContain("DevHub が規則で上げるもの (5) はあなたに回らない");
		expect(text).toContain("**方針の確認はあなたが答える**");
		expect(text).not.toContain("plan_first");
		expect(text).toContain("**マスターに release しない**");
	});

	it("keeps the key rules in every handler's and the reviewer's", () => {
		for (const role of ["fork"] as const) {
			const text = charterFor(role, CLI);
			for (const rule of [
				"**長い処理をしない・待たない**",
				"実作業は担当の メンバー に任せるのが既定",
				'devhub --tell trouble new --title "<題>" --body -',
				"「■ リーダーの記憶」で引く",
				"1 タスク 1 エスカレーション",
				"回答なしに決して先へ進めない",
				"escalation reraise N",
				"task gate wait G --note",
			])
				expect({ role, rule, found: text.includes(rule) }).toEqual({
					role,
					rule,
					found: true,
				});
		}
		for (const role of ["fork"] as const) {
			const text = charterFor(role, CLI);
			for (const rule of [
				"取り消せない・壊す・外に届く判断",
				"DevHub が上げるもの (マスターのボード)",
				"リーダーに担当がいないこと (start_member) を伝える",
				"担当に止まっていること (no_progress) を",
			])
				expect({ role, rule, found: text.includes(rule) }).toEqual({
					role,
					rule,
					found: true,
				});
		}
	});

	it("says the master's answer in the form it comes in", () => {
		const said = answerAbout(
			{ number: aTaskNumber(1), title: "" },
			anEscalationNumber(2),
			"<題>",
		)
			.replace("%1", "%T")
			.replace("!2", "!M");
		expect(charterFor("fork", CLI)).toContain(`次の行に「${said}」が付く`);
	});

	it("gives the leader its own route to the person, and says an answer's supplement comes with its option", () => {
		const text = charterFor("fork", CLI);
		for (const words of [
			"**あなた自身がマスターに上げる**",
			"devhub --tell escalation new --task T --agent <タスクのエージェント。いれば必須> [--step S] --title",
			"本文にメンバーの報告",
			"なぜマスターのものかを書く",
			"あなたの番が終わり、そのタスクのメンバーが止まっていれば",
			"選択肢「すすめてよい」 補足「…」",
		])
			expect({ words, found: text.includes(words) }).toEqual({
				words,
				found: true,
			});
	});

	it("names the devhub launcher by its full path in every role's head, as /devhub does: bare devhub is not on a fork's PATH", () => {
		for (const role of CHARTER_ROLES) {
			const text = charterFor(role, CLI);
			const head = text.split("\n\n").slice(0, 2).join("\n\n");
			expect(head).toContain(devhubCommandIs(CLI));
			expect(head).toContain(`"${CLI}"`);
		}
	});

	it("appends the role's charter to the system prompt, from its file", () => {
		const userData = makeTempDir("dh-charter-");
		try {
			const made = withOrchestratorSkill(
				{ kind: "claude" as const, args: [] },
				orchestratorLaunchSkill(
					{ ...orchestratorSkillPaths("/u"), role: "fork" as const },
					userData,
				),
			);
			expect(made.args.at(-2)).toBe("--append-system-prompt-file");
			expect(readFileSync(made.args.at(-1)!, "utf8")).toBe(
				charterFor("fork", CLI),
			);
		} finally {
			rmSync(userData, { recursive: true, force: true });
		}
	});

	it("guides the team setup cheapest first, completion and the lanes, in role names", () => {
		const text = charterFor("fork", CLI);
		for (const words of [
			"**ささいな仕事は メンバー 1 人で終える**",
			"**レビューは見合うときだけ、担当に子エージェントで受けさせる**",
			"**調査・設計・実装に分けるのは、大きいか不確かな仕事だけ**",
			"メンバー は終わったことを返答で言い、リーダーはそれを見る",
			"メンバーが証拠 (実行結果・テストや CI の結果・スクリーンショット) つきで escalation new … --step <工程> を上げ",
			'Issue のワークフロー工程が待ち (work = "waiting") の間は作業しない',
			"カードを合うレーンに動かす",
		])
			expect({ words, found: text.includes(words) }).toEqual({
				words,
				found: true,
			});
		expect(text).not.toMatch(/review (done|verdict|require|skip)/u);
		expect(text).not.toContain("タスクリーダー");
	});

	it("has the leader name each member's profile at every start, from profile list, never by an order", () => {
		const text = charterFor("fork", CLI);
		expect(text).toContain(
			"**メンバーのプロファイルは起動のたびにあなたが選ぶ**",
		);
		expect(text).toContain("必ず --profile <id> を付ける");
		expect(text).toContain("devhub --tell profile list");
		expect(text).toContain("member:");
		expect(DEFAULT_WORKER_GUIDE).toContain("member: yes");
		// A page is looked at in DevHub's browser, by everyone.
		expect(text).toContain(
			"DevHub のブラウザ (devhub --tell browser navigate <URL> / wait-for --load / take-screenshot、/devhub-browser) で",
		);
		expect(text).toContain(NO_OWN_BROWSER);
		expect(text).not.toContain("--purpose");
		for (const gone of ["solver", "review_light", "review_deep", "chore"])
			expect(text).not.toContain(gone);
	});

	it("puts the person's worker guide in the leader's charter, else the default", () => {
		expect(charterFor("fork", CLI)).toContain(DEFAULT_WORKER_GUIDE);
		const guide =
			"実装は通常は Sonnet、重ければ Opus。レビュー系は Codex が得意。";
		const text = charterFor("fork", CLI, guide);
		expect(text).toContain(guide);
		expect(text).not.toContain(DEFAULT_WORKER_GUIDE);
		const userData = makeTempDir("dh-charter-");
		try {
			const made = withOrchestratorSkill(
				{ kind: "claude" as const, args: [] },
				orchestratorLaunchSkill(
					{ ...orchestratorSkillPaths("/u"), workerGuide: guide },
					userData,
				),
			);
			expect(readFileSync(made.args.at(-1)!, "utf8")).toContain(guide);
		} finally {
			rmSync(userData, { recursive: true, force: true });
		}
	});

	it("gives the gate checker a minimal brief: met or not, no appropriateness", () => {
		const gate = charterFor("gate", CLI);
		expect(gate.length).toBeLessThan(charterFor("fork", CLI).length / 5);
		const message = gateCheckMessage({
			texts: ["[gate.check] gate=5"],
			events: [],
		});
		expect(gate).toContain("task gate pass");
		expect(gate).toContain("task gate wait");
		// The note asks only whether each is met, repeating nothing of the charter.
		expect(message).toContain("満たされたかだけ答えてください");
		expect(message).not.toContain("task gate pass");
		for (const text of [gate, message]) {
			expect(text).not.toContain("まだ待つのが正しいか");
			expect(text).not.toContain("まだ適切か");
		}
		expect(gate).toContain("ゲートが適切かは判断しない");
	});

	it("asks in the plan review whether each gate is still right", () => {
		expect(charterFor("fork", CLI)).toContain(
			"**開いているゲートは、満たされたかではなく、まだ適切かを問う**",
		);
		// The line has the facts; the question is the charter's alone.
		expect(
			reviewGatesWords([
				{ number: aGateNumber(5), age: "2日", words: "Bob の承認" },
			]),
		).toBe(" / ゲート: gate=5 (2日前から; Bob の承認)");
	});
});

describe("what people and agents read names no category of 警報 / alarm", () => {
	it("the charter of every role, the skills, the injected texts and the notices' titles", async () => {
		const { INJECTED_TEXTS } = await import("../../model/injectedTexts.js");
		const { ROW_RULES } = await import("../../model/row.js");
		const { DEVHUB_SKILLS } = await import("../agent/devhubSkill.js");
		const { orchestratorSkillText } = await import("./orchestratorSkill.js");
		const texts: [string, string][] = [
			["charter fork", charterFor("fork", CLI)],
			["charter gate", charterFor("gate", CLI)],
			["orchestrator skill", orchestratorSkillText("devhub")],
			...Object.entries(DEVHUB_SKILLS).map(
				([name, one]) =>
					[`skill ${name}`, one.text("devhub")] as [string, string],
			),
			...Object.entries(INJECTED_TEXTS).map(
				([name, one]) => [`injected ${name}`, one.text] as [string, string],
			),
			...Object.entries(ROW_RULES).map(
				([name, one]) => [`notice ${name}`, one.title] as [string, string],
			),
		];
		for (const [where, text] of texts)
			expect({ where, found: text.match(/警報|alarm/giu) }).toEqual({
				where,
				found: null,
			});
	});
});

describe("what agents read names only flags the CLI takes", () => {
	/** Every text an agent reads that names commands, by where it is. */
	const readTexts = async (): Promise<[string, string][]> => {
		const { INJECTED_TEXTS } = await import("../../model/injectedTexts.js");
		const { DEVHUB_SKILLS } = await import("../agent/devhubSkill.js");
		const { orchestratorSkillText } = await import("./orchestratorSkill.js");
		return [
			...CHARTER_ROLES.map(
				(role) =>
					[`charter ${role}`, charterFor(role, CLI)] as [string, string],
			),
			["worker guide", DEFAULT_WORKER_GUIDE],
			["help", TELL_USAGE],
			["orchestrator skill", orchestratorSkillText("devhub")],
			...Object.entries(DEVHUB_SKILLS).map(
				([name, one]) =>
					[`skill ${name}`, one.text("devhub")] as [string, string],
			),
			...Object.entries(INJECTED_TEXTS).map(
				([name, one]) => [`injected ${name}`, one.text] as [string, string],
			),
		];
	};

	it("the charter of every role, the worker guide, the skills, the injected texts and the help name no retired flag", async () => {
		const { RETIRED_FLAGS } = await import("../cli/tell/line.js");
		const texts = await readTexts();
		const retired = Object.keys(RETIRED_FLAGS);
		expect(retired).toContain("--purpose");
		for (const [where, text] of texts)
			expect({
				where,
				found: retired.filter((flag) =>
					new RegExp(`(?<![\\w-])${flag}(?![\\w-])`, "u").test(text),
				),
			}).toEqual({ where, found: [] });
		// 「閉じて開き直す」 hands the next start to the leader's choice.
		expect(charterFor("fork", CLI)).not.toContain("同じ用途");
	});

	it("gives every command only flags it takes, and names no command there is not", async () => {
		const { VERB_CARDS } = await import("../../model/verbCards.js");
		// The flags of a spelling (`agent wait --any`) are the command's as well.
		const flags = new Map(
			(Object.values(VERB_CARDS) as VerbCard[]).map((card) => [
				card.spelled,
				[
					...[...card.spelled.matchAll(/ --([a-z-]+)/gu)].map((one) => one[1]!),
					...("takes" in card ? (card.takes.flags ?? []) : []).map(
						(one) => one.name,
					),
				],
			]),
		);
		const wrong: string[] = [];
		for (const [where, text] of await readTexts()) {
			if (where === "help") continue;
			// A command and its words, up to the next Japanese word or mark.
			for (const [, asked, words] of text.matchAll(
				/(?<![\w./"-])(devhub --tell (?:--json )?)?([a-z][a-z-]+(?: (?![/|<]|\p{Lo})[^\s。、`)」(（）|]+| <[^>\n]*>)+)/gu,
			)) {
				// `pane` and `term` read their words by a grammar of their own.
				if (/^(?:(?:pane|term) |[a-z]+ <)/u.test(words!)) continue;
				const named = [...flags.keys()].filter((one) =>
					`${words!} `.startsWith(`${one} `),
				);
				if (named.length === 0) {
					// Without `devhub --tell` it may be any words.
					if (
						asked !== undefined &&
						![...flags.keys()].some((one) => one.startsWith(`${words!} `))
					)
						wrong.push(`${where}: no command: ${words!}`);
					continue;
				}
				const takes = ["json", "help"].concat(
					named.flatMap((one) => flags.get(one)!),
				);
				for (const [, flag] of words!.matchAll(/ \[?--([a-z-]+)/gu))
					if (!takes.includes(flag!))
						wrong.push(`${where}: ${named.join(" / ")} takes no --${flag!}`);
			}
		}
		expect(wrong).toEqual([]);
	});
});

describe("the notation of numbers the charter tells", () => {
	it("gives links that read as what it says they are", () => {
		const links = devhubLinksIn(
			/^.*\*\*番号の書き方\*\*.*$/mu.exec(ORCHESTRATOR_CHARTER)?.[0] ?? "",
		);
		expect(links).toEqual(["devhub:task/12", "devhub:escalation/34"]);
		for (const link of links)
			expect(parseDevhubLink(link).kind === "ok").toBe(true);
	});

	it("gives the CLI numbers it takes, marked or not", () => {
		for (const typed of ["12", "%12"])
			expect(typedTask(typed)).toBe(aTaskNumber(12));
		for (const typed of ["34", "!34"])
			expect(typedEscalation(typed)).toBe(anEscalationNumber(34));
	});
});
