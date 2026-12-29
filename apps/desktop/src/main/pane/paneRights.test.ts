import { kindPage } from "../../model/pageKinds.js";
import { nextMoment } from "../../model/waiting.testKit.js";
import type { PageId } from "../../model/pageId.js";
import type { AgentId } from "../../model/ids.js";
import { workspaceRoot } from "../../model/location.js";
import type { NamedWorkspace } from "../../model/workspaceNames.js";
import { aPageId, anAgentId, aWorkspaceId } from "../../model/ids.testKit.js";
import { describe, expect, it } from "vitest";
import type { PaneCaller } from "./paneCall.js";
import type { PaneService } from "./paneService.js";
import { agentClosing } from "./paneRights.js";
import {
	agent,
	outside,
	pane,
	person,
	setup,
	unproven,
	W,
} from "./paneService.testKit.js";
import { THIS_MACHINE } from "../../model/machineId.js";
import { settingsPath } from "../../model/menuPath.js";

const ownPane = async (service: PaneService) =>
	(
		(await service.runWords("pane", ["split", "down"], agent)).data as {
			pane: string;
		}
	).pane;

describe("an Agent in the person's pane", () => {
	it("types text that is only text without asking", async () => {
		const { panes, service, questions } = setup();
		await service.runWords("term", ["type", "left", "make", "test"], agent);
		expect(panes.acts).toEqual(['type %1 "make test"']);
		expect(questions).toEqual([]);
	});

	it("types and presses a - given after --, and says how when nothing is piped in", async () => {
		const { panes, service } = setup();
		await service.runWords("term", ["type", "left", "--", "-"], agent);
		await service.runWords("term", ["keys", "left", "--", "-"], agent);
		await service.runWords("term", ["type", "left", "-"], {
			...agent,
			stdin: "piped\n",
		});
		expect(panes.acts).toEqual(['type %1 "-"', "keys %1 -", 'type %1 "piped"']);
		await expect(
			service.runWords("term", ["type", "left", "-"], agent),
		).rejects.toThrow(/term type <ペーン> -- -/u);
	});

	it("presses keys that only edit or move without asking", async () => {
		const { panes, service, questions } = setup();
		await service.runWords(
			"term",
			["keys", "left", "<BS>", "<Left>", "x", "<Esc>"],
			agent,
		);
		expect(panes.acts).toEqual(["keys %1 <BS> <Left> x <Esc>"]);
		expect(questions).toEqual([]);
	});

	it("asks before Return, and does it when the person allows it once", async () => {
		const { panes, service, questions } = setup(() => Promise.resolve(0));
		await service.runWords("term", ["keys", "left", "<CR>"], agent);
		expect(questions).toHaveLength(1);
		expect(questions[0]!.question).toContain("<CR>");
		// Nothing for another reader: the CLI's way in is `pane asks`.
		expect(`${questions[0]!.title}\n${questions[0]!.question}`).not.toMatch(
			/devhub|q1|rperson01/u,
		);
		expect((await service.runWords("pane", ["asks"], person)).message).toBe(
			"待っている質問はありません。",
		);
		// The window heads the question with its first line, one line that
		// gives way at its end: what is asked leads it, before where.
		const [heading] = questions[0]!.question.split("\n");
		expect(heading).toContain("<CR>");
		expect(heading).not.toContain("のペーン");
		expect(panes.acts).toEqual(["keys %1 <CR>"]);
		// Once is once: the next Return asks again.
		await service.runWords("term", ["keys", "left", "<CR>"], agent);
		expect(questions).toHaveLength(2);
	});

	it("names the pane by what its tab calls it, in Japanese, and never by its id", async () => {
		const { service, questions } = setup(() => Promise.resolve(0));
		await service.runWords("term", ["keys", "left", "<CR>"], agent);
		const lines = questions[0]!.question.split("\n");
		expect(lines.join("\n")).toContain("「zsh · w」");
		expect(lines.join("\n")).toContain("あなたのもの");
		expect(`${questions[0]!.title}${lines.join("\n")}`).not.toMatch(
			/rperson01|the person/u,
		);
		// What goes in a new pane is asked of the pane by the same name.
		const asked = setup(() => Promise.resolve(0));
		await asked.service.runWords("pane", ["split", "down", "--choose"], person);
		const [heading] = asked.questions[0]!.question.split("\n");
		expect(heading).toContain("「zsh · w」の下");
		expect(heading).not.toContain("rperson01");
	});

	it("names the Agent as the Sidebar does, not by its id", async () => {
		const { service, questions } = setup(() => Promise.resolve(0));
		await service.runWords("term", ["keys", "left", "<CR>"], agent);
		expect(questions[0]!.title).toContain("エージェント fix-login");
		expect(questions[0]!.question).toContain("エージェント fix-login");
		expect(`${questions[0]!.title}${questions[0]!.question}`).not.toContain(
			"a1",
		);
	});

	it("keeps an Agent DevHub does not have guarded, and says so once", async () => {
		const { service, questions, anomalies } = setup(() => Promise.resolve(2));
		const stray: PaneCaller = {
			...agent,
			actor: { kind: "agent", agentId: anAgentId("a-gone") },
		};
		await expect(
			service.runWords("term", ["keys", "left", "<CR>"], stray),
		).rejects.toThrow(/マスターは許しませんでした/);
		expect(questions[0]!.title).toContain(
			"DevHub が知らないエージェント (a-gone)",
		);
		await service.runWords("pane", ["list"], stray);
		expect(anomalies).toHaveLength(1);
		expect(anomalies[0]).toMatch(
			/DevHub にないエージェント a-gone.*エージェントとして扱う/,
		);
		// A known Agent is nothing to say.
		await service.runWords("pane", ["list"], agent);
		expect(anomalies).toHaveLength(1);
	});

	it("refuses Return when the person denies it, and nothing is pressed", async () => {
		const { panes, service } = setup(() => Promise.resolve(2));
		await expect(
			service.runWords("term", ["keys", "left", "<CR>"], agent),
		).rejects.toThrow(/マスターは許しませんでした/);
		expect(panes.acts).toEqual([]);
	});

	it("refuses when nobody answers in time, and takes the question down", async () => {
		const { panes, service, clock, closed, register } = setup();
		const pressed = service.runWords("term", ["keys", "left", "<C-c>"], agent);
		await nextMoment();
		clock.timeOut();
		// Nobody said no: the Agent is told so, never that it was refused.
		await expect(pressed).rejects.toThrow(
			/^90 秒のあいだ誰も質問に答えなかった.*マスターが断ったのではありません/u,
		);
		expect(panes.acts).toEqual([]);
		expect(closed()).toBe(1);
		expect(register.standing()).toEqual([]);
	});

	it("refuses when the question is closed without an answer", async () => {
		const { service } = setup(() => Promise.resolve(-1));
		await expect(
			service.runWords("term", ["type", "left", "-"], {
				...agent,
				stdin: "rm -rf build\n",
			}),
		).resolves.toBeDefined();
		// Typed text loses the pipe's newline: no Return, nothing asked.
		await expect(
			service.runWords("term", ["paste", "left", "-"], {
				...agent,
				stdin: "a\nb",
			}),
		).rejects.toThrow(/マスターは許しませんでした/);
	});

	it("is answered from the CLI by the person, and the window's question goes", async () => {
		const { panes, service, questions, closed } = setup();
		const pressed = service.runWords("term", ["keys", "left", "<CR>"], agent);
		await nextMoment();
		expect(questions).toHaveLength(1);
		const asks = await service.runWords("pane", ["asks"], person);
		expect(asks.data).toMatchObject({
			asks: [{ id: "q1", who: "エージェント fix-login", pane: "rperson01" }],
		});
		// Not by the Agent itself, nor by a program DevHub did not start.
		await expect(
			service.runWords("pane", ["answer", "q1", "once"], agent),
		).rejects.toThrow(/マスターだけです/);
		await expect(
			service.runWords("pane", ["answer", "q1", "once"], outside),
		).rejects.toThrow(/^マスターへの質問に答えるのは、マスターが/u);
		await service.runWords("pane", ["answer", "q1", "pane"], person);
		await pressed;
		expect(panes.acts).toEqual(["keys %1 <CR>"]);
		expect(closed()).toBe(1);
		// "This pane": the Agent may act there from now on, without asking.
		await service.runWords("term", ["signal", "left", "INT"], agent);
		expect(questions).toHaveLength(1);
		expect(panes.acts).toContain("signal %1 INT");
	});

	it("is sent though a program was in front for a moment as the answer came, as a prompt's is", async () => {
		const { panes, service } = setup(() => {
			const before = panes.panes!;
			panes.panes = before.map((one) => ({
				...one,
				program: { ...one.program!, command: "git", running: "git" },
			}));
			setTimeout(() => {
				panes.panes = before;
			}, 100);
			return Promise.resolve(0);
		});
		await service.runWords("term", ["keys", "left", "<CR>"], agent);
		expect(panes.panes![0]!.program!.command).toBe("zsh");
	});

	it("is for the program the question named: with another in front by the answer, nothing is sent", async () => {
		for (const words of [
			["keys", "left", "<CR>"],
			["signal", "left", "INT"],
		]) {
			const { panes, service } = setup(() => {
				panes.panes = panes.panes!.map((one) => ({
					...one,
					program: { ...one.program!, command: "psql", running: "psql" },
				}));
				return Promise.resolve(0);
			});
			await expect(service.runWords("term", words, agent)).rejects.toThrow(
				/zsh から psql に変わったため、何もしていません/u,
			);
			expect(panes.acts).toEqual([]);
		}
	});

	it("is not answered from the CLI when the question says so (a secret's fill)", async () => {
		const { service, questions, register } = setup();
		register.put({
			act: undefined,
			who: "エージェント fix-login",
			workspaceId: aWorkspaceId("w1"),
			about: "ブラウザ",
			what: "fill a login",
			title: "ログイン情報の入力",
			question: "入力しますか",
			rows: [
				{ word: "1", label: "入力する", english: "Fill" },
				{ word: "deny", label: "入力しない", english: "Don't Fill" },
			],
			cliRefusal: "ウインドウのボタンで答えてください。",
		});
		await nextMoment();
		expect(questions).toHaveLength(1);
		const asks = await service.runWords("pane", ["asks"], person);
		expect(asks.message).toContain("ウインドウのボタンで答えてください。");
		expect(asks.message).not.toContain("pane answer q1");
		await expect(
			service.runWords("pane", ["answer", "q1", "1"], person),
		).rejects.toThrow("ウインドウのボタンで答えてください。");
		expect(register.standing()).toHaveLength(1);
	});

	it("puts every question up as it is asked: whose turn it is on screen is the window's queue to say", async () => {
		let answerFirst!: (row: number) => void;
		const answers = [
			new Promise<number>((resolve) => {
				answerFirst = resolve;
			}),
			Promise.resolve(2),
		];
		const { service, questions } = setup(() => answers.shift()!);
		const first = service.runWords("term", ["keys", "left", "<CR>"], agent);
		const second = service.runWords("term", ["keys", "right", "<CR>"], {
			...agent,
			actor: { kind: "agent", agentId: anAgentId("a2") },
		});
		const refused =
			expect(second).rejects.toThrow(/マスターは許しませんでした/);
		await nextMoment();
		// The second is up beside the first, and its answer is its own.
		expect(questions).toHaveLength(2);
		await refused;
		answerFirst(0);
		await first;
	});

	it("reads the tree for a request that arranges panes, and the pages for one that reads or writes a page", async () => {
		const { service, panes } = setup();
		// A key that moves the keyboard, zooms, or turns a tab is answered
		// without a round trip to the pages' backends.
		for (const words of [
			["go", "right"],
			["focus", "next"],
			["zoom", "focused"],
			["tab", "next"],
			["equalize"],
		])
			await service.runWords("pane", words, person);
		expect(panes.acts).toHaveLength(5);
		expect(panes.listed).toBe(0);
		// What runs in a pane is read before it is typed into.
		await service.runWords("term", ["type", "focused", "ls"], person);
		expect(panes.listed).toBe(1);
	});

	it("starts a new terminal in the folder its pane of origin is in when it is made, not where the tree last knew it", async () => {
		const { service, panes } = setup();
		// The shell has changed folder since the last reading.
		panes.read = panes.panes!.map((one) =>
			one.active
				? { ...one, program: { ...one.program!, cwd: "/w/now" } }
				: one,
		);
		await service.runWords("pane", ["split", "right", "--same"], person);
		await service.runWords("pane", ["split", "down"], person);
		await service.runWords("pane", ["tab", "new", "--same"], person);
		// `--cwd` is what was asked for, whatever is read.
		await service.runWords("pane", ["split", "up", "--cwd", "/tmp"], person);
		expect(panes.acts.map((act) => /"cwd":"([^"]*)"/u.exec(act)?.[1])).toEqual([
			"/w/now",
			"/w/now",
			"/w/now",
			"/tmp",
		]);
	});

	it("asks before a signal, a close, a move, a resize and a zoom", async () => {
		const { service, questions, panes } = setup(() => Promise.resolve(2));
		for (const words of [
			["signal", "left", "INT"],
			["close", "left"],
			["move", "left", "new-tab"],
			["swap", "left", "--with", "right"],
			["rotate", "left"],
			["resize", "left", "--width", "+4"],
			["zoom", "left"],
			["equalize"],
			["fix", "toggle", "left"],
		]) {
			const name = words[0] === "signal" ? "term" : "pane";
			await expect(
				service.runWords(name, words, agent),
				words.join(" "),
			).rejects.toThrow(/マスターは許しませんでした/);
		}
		expect(questions).toHaveLength(9);
		expect(panes.acts).toEqual([]);
	});

	it("ends an Agent by one rule, from its pane and by `agent stop`: its own at once, another's when the person says so", async () => {
		const WORKSPACE: NamedWorkspace = {
			id: W,
			name: "alpha",
			root: workspaceRoot("/w"),
			machine: THIS_MACHINE,
			scratch: false,
		};
		const shows = (page: AgentId) => ({
			...pane(aPageId("ragent001"), "%9", {
				left: 0,
				top: 0,
				width: 80,
				height: 40,
			}),
			...kindPage("agent", page),
		});
		const asked = async (page: AgentId, answer: number, placed = true) => {
			const { service, questions, panes } = setup(() =>
				Promise.resolve(answer),
			);
			panes.panes = placed ? [shows(page)] : [];
			const said = await service
				.permitOverAgents(
					agent,
					[{ workspace: WORKSPACE, agentId: page }],
					agentClosing,
					"ends",
				)
				.then(() => "goes", String);
			return { said, questions, service, panes };
		};
		// `a2` is `a1`'s (the kit's `agentIsOf`).
		const own = await asked(anAgentId("a2"), 2);
		expect(own.said).toBe("goes");
		await own.service.runWords("pane", ["close", "ragent001"], agent);
		expect(own.panes.acts).toEqual(["close %9"]);
		expect(own.questions).toEqual([]);

		const refused = await asked(anAgentId("a3"), 2);
		expect(refused.said).toMatch(/マスターは許しませんでした.*「a3」を閉じる/u);
		await expect(
			refused.service.runWords("pane", ["close", "ragent001"], agent),
		).rejects.toThrow(/マスターは許しませんでした/u);
		expect(refused.questions).toHaveLength(2);
		expect(refused.questions[0]!.question).toBe(refused.questions[1]!.question);

		expect((await asked(anAgentId("a3"), 0)).said).toBe("goes");
		// Shown nowhere: asked all the same, with no pane to let.
		const unplaced = await asked(anAgentId("a3"), 0, false);
		expect(unplaced.said).toBe("goes");
		expect(unplaced.questions[0]!.rows).toHaveLength(2);
		// The person's own word is the decision.
		const { service, questions } = setup();
		await service.permitOverAgents(
			person,
			[{ workspace: WORKSPACE, agentId: anAgentId("a3") }],
			agentClosing,
			"ends",
		);
		expect(questions).toEqual([]);
	});

	it("asks once about several Agents, naming only those not the caller's; a pane let to it lets it end, never take over", async () => {
		const { service, questions, panes } = setup(() => Promise.resolve(0));
		const WORKSPACE: NamedWorkspace = {
			id: W,
			name: "alpha",
			root: workspaceRoot("/w"),
			machine: THIS_MACHINE,
			scratch: false,
		};
		panes.panes = [
			{
				...pane(aPageId("ragent001"), "%9", {
					left: 0,
					top: 0,
					width: 80,
					height: 40,
				}),
				...kindPage("agent", anAgentId("a3")),
			},
		];
		const over = (ids: readonly AgentId[], how: "ends" | "over") =>
			service.permitOverAgents(
				agent,
				ids.map((agentId) => ({ workspace: WORKSPACE, agentId })),
				(names) => `W を閉じる (${names})`,
				how,
			);
		await over([anAgentId("a1"), anAgentId("a2")], "over");
		expect(questions).toEqual([]);
		await over([anAgentId("a2"), anAgentId("a3"), anAgentId("a4")], "ends");
		expect(questions).toHaveLength(1);
		expect(`${questions[0]!.title}${questions[0]!.question}`).toContain(
			"W を閉じる (「a3」「a4」)",
		);
		await service.runWords(
			"pane",
			["share", "ragent001", "--with", "a1"],
			person,
		);
		await over([anAgentId("a3")], "ends");
		expect(questions).toHaveLength(1);
		await over([anAgentId("a3")], "over");
		expect(questions).toHaveLength(2);
	});

	it("names a Workspace by a folder that resolves to its root", async () => {
		const { service } = setup();
		const listed = await service.runWords(
			"pane",
			["list", "--workspace", "/linked/w"],
			outside,
		);
		expect(listed.data).toEqual(
			(await service.runWords("pane", ["list", "--workspace", "/w"], outside))
				.data,
		);
		await expect(
			service.runWords("pane", ["list", "--workspace", "/nowhere"], outside),
		).rejects.toThrow(/\/nowhere を開いているワークスペースはありません/);
	});

	it("guards a program DevHub did not start the same way", async () => {
		const { service, questions } = setup(() => Promise.resolve(2));
		await expect(
			service.runWords(
				"term",
				["keys", "left", "<CR>", "--workspace", "alpha"],
				outside,
			),
		).rejects.toThrow(/マスターは許しませんでした/);
		expect(questions[0]!.title).toContain("claude-desktop");
	});
});

describe("an Agent's own panes", () => {
	it("are its to arrange and close, and the person's still the person's", async () => {
		const { service, panes, questions, saved } = setup(() =>
			Promise.resolve(2),
		);
		const made = await service.runWords("pane", ["split", "down"], agent);
		const id = (made.data as { pane: PageId }).pane;
		expect(saved().get(id)).toEqual({
			workspaceId: W,
			owner: { kind: "agent", agentId: "a1" },
		});
		await service.runWords("term", ["keys", id, "<BS>", "x"], agent);
		await service.runWords("term", ["type", id, "make", "test"], agent);
		await service.runWords("term", ["signal", id, "INT"], agent);
		await service.runWords("pane", ["resize", id, "--width", "+4"], agent);
		await service.runWords("pane", ["close", id], agent);
		expect(questions).toEqual([]);
		expect(panes.acts.at(-1)).toMatch(/^close %/);
		// Another Agent asks there as in the person's.
		const other = await service.runWords("pane", ["tab", "new"], agent);
		await expect(
			service.runWords(
				"term",
				["keys", (other.data as { pane: string }).pane, "<CR>"],
				{
					...agent,
					actor: { kind: "agent", agentId: anAgentId("a2") },
				},
			),
		).rejects.toThrow(/マスターは許しませんでした/);
	});

	it("stay its own under an Editor window, and are its own when they show again; one the tree no longer holds is no one's", async () => {
		const { service, panes, questions, saved } = setup(() =>
			Promise.resolve(2),
		);
		const made = await service.runWords("pane", ["split", "down"], agent);
		const id = (made.data as { pane: PageId }).pane;
		const all = panes.panes!;
		// An Editor window over it: no pane shows the terminal, and the tree
		// holds it under the window's.
		panes.panes = all.filter((one) => one.id !== id);
		panes.under = [id];
		await service.runWords("pane", ["list"], agent);
		expect(saved().get(id)).toEqual({
			workspaceId: W,
			owner: { kind: "agent", agentId: "a1" },
		});
		// The window ended: the terminal shows again, under its own id.
		panes.panes = all;
		panes.under = [];
		await service.runWords("pane", ["resize", id, "--width", "+4"], agent);
		expect(questions).toEqual([]);
		// Gone from the tree, shown or covered: its record goes.
		panes.panes = all.filter((one) => one.id !== id);
		await service.runWords("pane", ["list"], agent);
		expect(saved().get(id)).toBeUndefined();
	});

	it("are listed as the caller's, and the person's as theirs", async () => {
		const { service } = setup();
		await service.runWords("pane", ["split", "down"], agent);
		const listed = await service.runWords("pane", ["list"], agent);
		const rows = (
			listed.data as {
				panes: { where: string; owner: string; yours: boolean }[];
			}
		).panes;
		expect(rows.map((row) => [row.where, row.owner, row.yours])).toEqual([
			["top-left", "person", false],
			["top-right", "person", false],
			["bottom", "agent:a1", true],
		]);
		expect(listed.message).not.toMatch(/tmux|%[0-9]/u);
	});

	it("can be the person's to share: pane share, the person's alone", async () => {
		const { service, questions } = setup();
		await expect(
			service.runWords("pane", ["share", "left", "--with", "a1"], agent),
		).rejects.toThrow(/マスターだけです/);
		await expect(
			service.runWords("pane", ["share", "left", "--with", "zz"], person),
		).rejects.toThrow(/エージェント zz はいません/);
		await service.runWords("pane", ["share", "left", "--with", "a1"], person);
		await service.runWords("term", ["keys", "left", "<CR>"], agent);
		expect(questions).toEqual([]);
	});
});

describe("running something in a terminal needs the person's word, an Agent's own pane included", () => {
	it("term run asks before the tab is made, and makes nothing on no", async () => {
		const { service, panes, questions } = setup(() => Promise.resolve(2));
		await expect(
			service.runWords("term", ["run", "--", "rm", "-rf", "build"], agent),
		).rejects.toThrow(/マスターは許しませんでした.*rm -rf build/u);
		expect(panes.acts).toEqual([]);
		expect(questions).toHaveLength(1);
		const [heading, where] = questions[0]!.question.split("\n");
		expect(heading).toBe(
			"エージェント fix-login: コマンドを実行する: rm -rf build",
		);
		expect(where).toBe("alpha の新しいタブ (/w/sub)");
		expect(questions[0]!.rows.map((row) => row.label)).toEqual([
			"今回だけ許可",
			"この相手にはこのペーンをいつも許可",
			"拒否",
		]);
	});

	it("term run --detach is asked for too; nobody answering runs nothing", async () => {
		const { service, panes, clock } = setup();
		const ran = service.runWords(
			"term",
			["run", "--detach", "--", "npm", "run", "dev"],
			agent,
		);
		await nextMoment();
		clock.timeOut();
		await expect(ran).rejects.toThrow(/誰も質問に答えなかった/u);
		expect(panes.acts).toEqual([]);
	});

	it("term run goes on once allowed, and the answer is the person's alone (pane answer)", async () => {
		const { service, panes } = setup();
		const ran = service.runWords(
			"term",
			["run", "--detach", "--", "make", "check"],
			agent,
		);
		await nextMoment();
		await expect(
			service.runWords("pane", ["answer", "q1", "once"], agent),
		).rejects.toThrow(/マスターだけです/u);
		await service.runWords("pane", ["answer", "q1", "once"], person);
		await ran;
		expect(panes.acts).toEqual([
			'tab {"command":["make","check"],"cwd":"/w/sub","keep":true}',
		]);
	});

	it("a split or a new tab with a command asks as term run does; one with only a shell does not", async () => {
		const { service, panes, questions } = setup(() => Promise.resolve(2));
		for (const words of [
			["split", "right", "--", "npm", "test"],
			["tab", "new", "--", "npm", "test"],
		])
			await expect(
				service.runWords("pane", words, agent),
				words.join(" "),
			).rejects.toThrow(/マスターは許しませんでした/u);
		expect(questions).toHaveLength(2);
		expect(panes.acts).toEqual([]);
		await service.runWords("pane", ["split", "right"], agent);
		await service.runWords("pane", ["tab", "new"], agent);
		expect(questions).toHaveLength(2);
		expect(panes.acts).toHaveLength(2);
	});

	it("the person's own command is not asked about", async () => {
		const { service, panes, questions } = setup();
		await service.runWords(
			"pane",
			["split", "right", "--", "npm", "test"],
			person,
		);
		expect(questions).toEqual([]);
		expect(panes.acts).toHaveLength(1);
	});

	it("Return, a control key or a pasted newline in its own pane asks; nothing is sent on no", async () => {
		const { service, panes, questions } = setup(() => Promise.resolve(2));
		const id = await ownPane(service);
		const before = panes.acts.length;
		await expect(
			service.runWords("term", ["keys", id, "<CR>"], agent),
		).rejects.toThrow(/マスターは許しませんでした/u);
		await expect(
			service.runWords("term", ["keys", id, "<C-c>"], agent),
		).rejects.toThrow(/マスターは許しませんでした/u);
		await expect(
			service.runWords("term", ["paste", id, "-"], {
				...agent,
				stdin: "rm -rf build\n",
			}),
		).rejects.toThrow(/マスターは許しませんでした/u);
		expect(questions).toHaveLength(3);
		expect(questions[0]!.question.split("\n")[1]).toContain(
			"エージェント fix-loginのもの",
		);
		expect(panes.acts).toHaveLength(before);
	});

	it('"this pane" lets the Agent run things in the pane it allowed, and only there', async () => {
		const { service, panes, questions, saved } = setup(() =>
			Promise.resolve(1),
		);
		const made = await service.runWords(
			"pane",
			["split", "down", "--", "npm", "test"],
			agent,
		);
		const id = (made.data as { pane: PageId }).pane;
		expect(questions).toHaveLength(1);
		expect(saved().get(id)).toEqual({
			workspaceId: W,
			owner: { kind: "agent", agentId: "a1" },
			usedByOthers: true,
			granted: [{ kind: "agent", agentId: "a1" }],
		});
		await service.runWords("term", ["keys", id, "<CR>"], agent);
		expect(questions).toHaveLength(1);
		expect(panes.acts.at(-1)).toMatch(/^keys %[0-9]+ <CR>$/u);
		// Another of its panes is asked about again.
		const other = await ownPane(service);
		await service.runWords("term", ["keys", other, "<CR>"], agent);
		expect(questions).toHaveLength(2);
	});

	it("a pane the person shared lets the Agent press Return there without asking", async () => {
		const { service, panes, questions } = setup(() => Promise.resolve(2));
		await service.runWords("pane", ["share", "left", "--with", "a1"], person);
		await service.runWords("term", ["keys", "left", "<CR>"], agent);
		expect(questions).toEqual([]);
		expect(panes.acts).toEqual(["keys %1 <CR>"]);
	});
});

describe("what gives a permission or answers for the person (PANE_GIVES)", () => {
	it("is refused to a caller not known to be the person, saying why, where to do it and what anyone may do", async () => {
		const { service, access, questions } = setup();
		const pressed = service.runWords("term", ["keys", "left", "<CR>"], agent);
		await nextMoment();
		expect(questions).toHaveLength(1);
		for (const [words, says] of [
			[["answer", "q1", "once"], /DevHub のウインドウに出ている質問で行って/u],
			[["answer", "q1", "pane"], /断る答えは、どこからでもできます/u],
			[
				["access", "rperson01", "--read", "off", "--run", "on"],
				/ステータスバー右のターミナルの項目で行って.*許可を外す/u,
			],
			// Back to the settings may give one that was taken.
			[
				["access", "rperson01", "--settings"],
				/ステータスバー右のターミナルの項目で行って/u,
			],
			[["share", "rperson01", "--with", "a1"], /コマンドライン/u],
		] as const)
			for (const caller of [unproven, { ...outside, workspaceId: W }]) {
				const said = service.runWords("pane", words, caller);
				await expect(said, words.join(" ")).rejects.toThrow(says);
				await expect(said).rejects.toThrow(/何も変えていません/u);
			}
		await expect(
			service.runWords("pane", ["answer", "q1", "once"], unproven),
		).rejects.toThrow(/この devhub は外で動いています/u);
		// Nothing of a line that turns one off and another on.
		expect(access.grants(aPageId("rperson01"))).toEqual(["read", "type"]);
		await service.runWords("pane", ["answer", "q1", "deny"], person);
		await expect(pressed).rejects.toThrow(/マスターは許しませんでした/u);
	});

	it("takes a refusal, and a permission turned off, from any caller but an Agent", async () => {
		const { service, access } = setup();
		for (const caller of [unproven, outside]) {
			const pressed = service.runWords("term", ["keys", "left", "<CR>"], agent);
			await nextMoment();
			const [ask] = (
				(await service.runWords("pane", ["asks"], caller)).data as {
					asks: { id: string }[];
				}
			).asks;
			await expect(
				service.runWords("pane", ["answer", ask!.id, "deny"], agent),
			).rejects.toThrow(/マスターだけです/u);
			await service.runWords("pane", ["answer", ask!.id, "deny"], caller);
			await expect(pressed).rejects.toThrow(/マスターは許しませんでした/u);
		}
		await service.runWords(
			"pane",
			["access", "rperson01", "--type", "off"],
			unproven,
		);
		expect(access.grants(aPageId("rperson01"))).toEqual(["read"]);
		await expect(
			service.runWords("pane", ["access", "rperson01", "--read", "off"], agent),
		).rejects.toThrow(/変えられるのはマスターだけです/u);
	});

	it("is taken from the person's hand in the window", async () => {
		const { service, access } = setup();
		await service.runWords("pane", ["access", "rperson01", "--run", "on"], {
			actor: { kind: "person" },
			workspaceId: W,
			own: true,
		});
		expect(access.grants(aPageId("rperson01"))).toEqual([
			"read",
			"type",
			"run",
		]);
	});
});

describe("a terminal that only the person has used", () => {
	it("is no longer one once anybody else sends it input, whoever they say they are", async () => {
		for (const [words, caller] of [
			[["type", "rperson01", "ls"], agent],
			[["keys", "rperson01", "<CR>"], unproven],
			[["paste", "rperson01", "ls"], agent],
		] as const) {
			const { service } = setup();
			await service.runWords("term", words, person);
			await service.runWords("term", ["capture", "rperson01"], caller);
			expect(service.rights.usedByOthers(aPageId("rperson01"))).toBe(false);
			await service.runWords("term", words, caller);
			expect(service.rights.usedByOthers(aPageId("rperson01"))).toBe(true);
			expect(service.rights.usedByOthers(aPageId("rperson02"))).toBe(false);
		}
	});

	it("is none that anybody else opens with a command, and is so recorded before it starts; a shell runs what the person types", async () => {
		for (const [name, words] of [
			["pane", ["split", "right", "--", "make"]],
			["pane", ["tab", "new", "--", "make"]],
			["term", ["run", "--detach", "--", "make"]],
			["pane", ["split", "right"]],
		] as const)
			for (const [caller, used] of [
				[unproven, words.some((word) => word === "make")],
				[person, false],
			] as const) {
				const { service, panes } = setup();
				const atStart: boolean[] = [];
				panes.atStart = (id) => {
					atStart.push(service.rights.usedByOthers(aPageId(id)));
				};
				await service.runWords(name, words, caller);
				expect(atStart, words.join(" ")).toEqual([used]);
			}
	});

	it("an Agent's is its own by then too", async () => {
		const { service, panes } = setup();
		const atStart: (string | undefined)[] = [];
		panes.atStart = (id) => {
			atStart.push(service.rights.openedBy(aPageId(id)));
		};
		await service.runWords("pane", ["split", "down"], agent);
		expect(atStart).toEqual(["a1"]);
	});
});

describe("a terminal's grants decide what anyone but the person does with it", () => {
	it("read and type, the default, is a gate: text goes, running asks", async () => {
		const { service, panes, questions } = setup(() => Promise.resolve(2));
		const id = await ownPane(service);
		await service.runWords("term", ["type", id, "npm", "test"], agent);
		expect(questions).toEqual([]);
		await expect(
			service.runWords("term", ["keys", id, "<CR>"], agent),
		).rejects.toThrow(/マスターは許しませんでした/u);
		expect(questions).toHaveLength(1);
		expect(panes.acts.at(-1)).toMatch(/^type /u);
	});

	it("without 文字を打つ every write is refused at once, text and harmless keys included, and nobody is asked", async () => {
		const { service, panes, questions, setDefaults } = setup(() =>
			Promise.resolve(0),
		);
		const id = await ownPane(service);
		const before = panes.acts.length;
		setDefaults([]);
		for (const words of [
			["type", id, "ls"],
			["keys", id, "<Left>"],
			["keys", id, "<CR>"],
		])
			await expect(
				service.runWords("term", words, agent),
				words.join(" "),
			).rejects.toThrow(
				new RegExp(
					`ターミナル ${id} \\(.+\\) は、エージェントに「文字を打つ」を許可されていません`,
					"u",
				),
			);
		// A terminal that is not made yet is judged by what it would start with.
		await expect(
			service.runWords("term", ["run", "--detach", "--", "make"], agent),
		).rejects.toThrow(
			/新しいターミナルは、エージェントに「文字を打つ」を許可されずに始まります/u,
		);
		await expect(
			service.runWords("pane", ["split", "down", "--", "make"], agent),
		).rejects.toThrow(settingsPath("General", "エージェントの許可の既定"));
		expect(questions).toEqual([]);
		expect(panes.acts).toHaveLength(before);
	});

	it("a terminal without 文字を打つ beats a pane the person left to the Agent, and 確かめずに実行する alone lets nothing through", async () => {
		const { service, access } = setup(() => Promise.resolve(1));
		const made = await service.runWords(
			"pane",
			["split", "down", "--", "npm", "test"],
			agent,
		);
		const id = (made.data as { pane: PageId }).pane;
		access.set(id, "type", false);
		access.set(id, "run", true);
		await expect(
			service.runWords("term", ["keys", id, "<CR>"], agent),
		).rejects.toThrow(/「文字を打つ」を許可されていません/u);
	});

	it("without 画面を読む a look at the person's panes is refused, but not at its own or one left to it", async () => {
		const { service, panes, questions, setDefaults } = setup();
		panes.screen = "TOKEN=x";
		const id = await ownPane(service);
		await service.runWords(
			"pane",
			["share", "rperson02", "--with", "a1"],
			person,
		);
		setDefaults(["type", "run"]);
		for (const words of [
			["capture", "rperson01"],
			["wait", "rperson01", "--text", "TOKEN"],
			["wait", "rperson01", "--exit"],
		])
			await expect(
				service.runWords("term", words, agent),
				words.join(" "),
			).rejects.toThrow(
				/ターミナル rperson01 \(.+\) は、エージェントに「画面を読む」を許可されていません/u,
			);
		for (const where of [id, "rperson02"])
			expect(
				(await service.runWords("term", ["capture", where], agent)).data,
			).toMatchObject({ text: "TOKEN=x" });
		expect(
			(await service.runWords("term", ["capture", "rperson01"], person)).data,
		).toMatchObject({ text: "TOKEN=x" });
		expect(questions).toEqual([]);
	});

	it("the grants are each terminal's own: what the person unchecks in one stays in the others", async () => {
		const { service, panes } = setup();
		panes.screen = "TOKEN=x";
		const set = await service.runWords(
			"pane",
			["access", "rperson01", "--read", "off", "--type", "off"],
			person,
		);
		expect(set.data).toEqual({
			pane: "rperson01",
			agentAccess: [],
			agentAccessSetHere: ["read", "type"],
		});
		await expect(
			service.runWords("term", ["capture", "rperson01"], agent),
		).rejects.toThrow(/「画面を読む」を許可されていません/u);
		await expect(
			service.runWords("term", ["type", "rperson01", "ls"], agent),
		).rejects.toThrow(/「文字を打つ」を許可されていません/u);
		expect(
			(await service.runWords("term", ["capture", "rperson02"], agent)).data,
		).toMatchObject({ text: "TOKEN=x" });
		await service.runWords("term", ["type", "rperson02", "ls"], agent);
		expect(panes.acts.at(-1)).toMatch(/^type /u);
	});

	it("pane access says a terminal's grants to anyone, and only the person sets them", async () => {
		const { service, access } = setup();
		const said = await service.runWords("pane", ["access", "rperson01"], agent);
		expect(said.data).toEqual({
			pane: "rperson01",
			agentAccess: ["read", "type"],
			agentAccessSetHere: [],
		});
		expect(said.message).toContain("画面を読む・文字を打つ");
		expect(said.message).toContain("どれも設定のとおり");
		await expect(
			service.runWords("pane", ["access", "rperson01", "--run", "on"], agent),
		).rejects.toThrow(
			/ターミナルの許可を変えられるのはマスターだけです.*「確かめずに実行する」/u,
		);
		expect(access.grants(aPageId("rperson01"))).toEqual(["read", "type"]);
		await service.runWords(
			"pane",
			["access", "rperson01", "--run", "on"],
			person,
		);
		expect(access.grants(aPageId("rperson01"))).toEqual([
			"read",
			"type",
			"run",
		]);
	});

	it("a terminal is put back to the settings by the person alone, as a grant is given", async () => {
		const { service, access } = setup();
		access.set(aPageId("rperson01"), "read", false);
		access.set(aPageId("rperson01"), "run", true);
		const back = ["access", "rperson01", "--settings"];
		await expect(service.runWords("pane", back, agent)).rejects.toThrow(
			/ターミナルの許可を変えられるのはマスターだけです/u,
		);
		expect(access.grants(aPageId("rperson01"))).toEqual(["type", "run"]);
		const said = await service.runWords("pane", back, person);
		expect(said.message).toContain("どれも設定のとおり");
		expect(access.held(aPageId("rperson01"))).toEqual({
			on: ["read", "type"],
			here: [],
		});
	});

	it("an allow answered after 文字を打つ was taken away runs nothing", async () => {
		const { service, panes, access } = setup();
		const id = aPageId(await ownPane(service));
		const before = panes.acts.length;
		const pressed = service.runWords("term", ["keys", id, "<CR>"], agent);
		await nextMoment();
		access.set(id, "type", false);
		await service.runWords("pane", ["answer", "q1", "once"], person);
		await expect(pressed).rejects.toThrow(
			/「文字を打つ」を許可されていません/u,
		);
		expect(panes.acts).toHaveLength(before);
	});

	it("with 確かめずに実行する running asks nothing, a new terminal's command included", async () => {
		const { service, panes, questions, setDefaults } = setup();
		setDefaults(["read", "type", "run"]);
		const id = await ownPane(service);
		await service.runWords("term", ["keys", id, "<CR>"], agent);
		await service.runWords(
			"term",
			["run", "--detach", "--", "make", "check"],
			agent,
		);
		expect(questions).toEqual([]);
		expect(panes.acts.some((act) => act.startsWith("keys "))).toBe(true);
	});

	it("the person is never held to them", async () => {
		const { service, questions, setDefaults } = setup();
		setDefaults([]);
		const id = (
			(await service.runWords("pane", ["split", "down"], person)).data as {
				pane: string;
			}
		).pane;
		await service.runWords("term", ["keys", id, "<CR>"], person);
		expect(questions).toEqual([]);
	});

	it("pane list says each terminal's grants and the default, for the Agent to read before it tries", async () => {
		const { service, access } = setup();
		access.set(aPageId("rperson01"), "type", false);
		const listed = await service.runWords("pane", ["list"], agent);
		expect(listed.message.split("\n")[0]).toContain(
			"設定 (新しいターミナルと、マスターがそのターミナルで変えていない許可): 画面を読む・文字を打つ",
		);
		expect(listed.message).toMatch(/rperson01 .*許可: 読む$/mu);
		expect(listed.message).toMatch(/rperson02 .*許可: 読む・入力$/mu);
		const data = listed.data as {
			defaultAgentAccess: string[];
			panes: { id: string; agentAccess: string[] | null }[];
		};
		expect(data.defaultAgentAccess).toEqual(["read", "type"]);
		expect(
			data.panes.find((pane) => pane.id === "rperson01")?.agentAccess,
		).toEqual(["read"]);
	});
});
