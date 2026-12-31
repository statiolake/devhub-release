import { lineTyped, rowPicked } from "../../ipc/quickPick.js";
import { laidWith } from "../../model/layout.testKit.js";
import { nextMoment } from "../../model/waiting.testKit.js";
import { sessionId } from "../../model/ids.js";
import type { NamedWorkspace } from "../../model/workspaceNames.js";
import {
	anAgentProfileId,
	anExtension,
	aPageId,
} from "../../model/ids.testKit.js";
import { describe, expect, it } from "vitest";
import { LockedRefusal, single, split } from "../../model/layoutTree.js";
import type { WorkspacePages } from "../../model/workspacePages.js";
import { Refusal } from "../../model/refusal.js";
import { helpText } from "../../model/commandLine.js";
import { PANE_DECLARATION } from "../../model/paneCommands.js";
import { readApart, terminalFolder } from "./newPanes.js";
import type { AskRow } from "./paneQuestions.js";
import {
	ALPHA,
	own,
	agent,
	LEFT,
	pageIn,
	person,
	PROFILES,
	RIGHT,
	setup,
	W,
} from "./paneService.testKit.js";
import type { Variant } from "./ports.js";
import { machineOfHost } from "../../model/machineId.js";

/** An earlier session of Claude, gone on with in a new Agent. */
const GO_ON = {
	kind: "agent",
	agent: { profile: "claude", resume: sessionId("s-1") },
} as const;

describe("what a new pane shows", () => {
	it("a kind that makes nothing new on demand, pointing at --choose", async () => {
		const { service, panes } = setup();
		const help = helpText(PANE_DECLARATION);
		for (const kind of ["page", "group", "board"]) {
			// The help says so before it is tried.
			expect(help).toContain(`${kind}（断る: --choose`);
			await expect(
				service.runWords("pane", ["split", "right", "--kind", kind], person),
			).rejects.toThrow(/は頼んで作るものではありません。--choose なら/);
		}
		expect(panes.acts).toEqual([]);
		// One that does is made.
		panes.makes = ["terminal", "agent"];
		await service.runWords(
			"pane",
			["split", "right", "--kind", "agent"],
			person,
		);
		expect(panes.acts).toEqual(["split %1 right new agent {}"]);
	});

	it("a new pane is a terminal, in the folder of the pane it is made from", async () => {
		const { service, panes } = setup();
		panes.panes = panes.panes!.map((one) =>
			one.id === LEFT
				? { ...one, program: { ...one.program!, cwd: "/w/api" } }
				: one,
		);
		await service.runWords("pane", ["split", "right"], person);
		await service.runWords("pane", ["tab", "new"], person);
		// The asking command's own folder wins; --cwd over both.
		await service.runWords("pane", ["split", "down"], {
			...person,
			cwd: "/w/docs",
		});
		await service.runWords("pane", ["split", "up", "--cwd", "/tmp"], person);
		expect(panes.acts.map((act) => /"cwd":"([^"]*)"/u.exec(act)?.[1])).toEqual([
			"/w/api",
			"/w/api",
			"/w/docs",
			"/tmp",
		]);
	});

	it("--choose asks what goes there, in the picker: a new one of each kind that makes one, then the Workspace's things a pane may show again", async () => {
		const { service, panes, questions } = setup(() =>
			Promise.resolve(rowPicked(2)),
		);
		panes.makes = ["terminal", "agent"];
		panes.things = [
			{
				page: { id: aPageId("tab7"), content: { kind: "browser" } },
				label: "docs",
			},
			{
				page: { id: aPageId("group"), content: { kind: "group" } },
				label: "グループ",
			},
		];
		await service.runWords("pane", ["split", "left", "--choose"], person);
		expect(questions[0]).toMatchObject({
			rows: [
				{ label: "新しいターミナル", english: "New Terminal" },
				{ label: "新しいエージェント", english: "New Agent" },
				{ label: "ブラウザ: docs", english: "Browser: docs" },
				// The one page of its kind says its kind once.
				{ label: "グループ" },
			],
		});
		expect(panes.acts).toEqual(["split %1 left browser:tab7"]);
	});

	it("--choose offers the Workspace's files, and one taken opens in an Editor", async () => {
		const { service, panes, questions } = setup(() =>
			Promise.resolve(lineTyped("src/core.ts")),
		);
		panes.makes = ["terminal", "editor"];
		await service.runWords("pane", ["tab", "new", "--choose"], person);
		expect(questions[0]?.files).toEqual({ workspaceId: W });
		expect(panes.acts).toEqual(["tab new editor /w/src/core.ts"]);
	});

	it("only what is worked out from the pane it is made from waits for that pane to be read: a chosen page and a kind made anywhere do not", async () => {
		const { service, panes } = setup(() => Promise.resolve(rowPicked(1)));
		panes.makes = ["terminal", "editor"];
		await service.runWords("pane", ["split", "left", "--choose"], person);
		await service.runWords("pane", ["tab", "new", "--choose"], person);
		await service.runWords(
			"pane",
			["split", "left", "--kind", "editor"],
			person,
		);
		expect(panes.acts).toEqual([
			"split %1 left new editor",
			"tab new editor",
			"split %1 left new editor",
		]);
		expect(panes.readFirst).toBe(0);
		await service.runWords("pane", ["split", "right"], person);
		expect(panes.readFirst).toBe(1);
	});

	it("--choose offers what can be gone on with after the new rows: an Agent's earlier session, resumed in the new pane", async () => {
		const { service, panes, questions } = setup(() =>
			Promise.resolve(rowPicked(1)),
		);
		panes.makes = ["terminal"];
		const session = {
			place: { kind: "local" as const, path: "/w/api" },
			profileId: anAgentProfileId("claude"),
			cli: "Claude",
			sessionId: sessionId("s-1"),
		};
		panes.before = [
			{
				word: "resume:claude:s-1",
				label: "Fix it",
				english: "Resume Agent: Fix it",
				detail: "エージェントを再開 · Claude · main",
				session,
				start: GO_ON,
			},
		];
		await service.runWords("pane", ["tab", "new", "--choose"], person);
		expect(questions[0]?.rows).toEqual([
			{ label: "新しいターミナル", english: "New Terminal", glyph: "terminal" },
			{
				label: "Fix it",
				glyph: "agent",
				english: "Resume Agent: Fix it",
				detail: "エージェントを再開 · Claude · main",
				session,
			},
		]);
		expect(panes.acts).toEqual([
			expect.stringContaining('new agent {"profile":"claude","resume":"s-1"}'),
		]);
	});

	it("--choose of a session an open Agent is on goes to that Agent: no pane is made", async () => {
		const { service, panes } = setup(() => Promise.resolve(rowPicked(0)));
		panes.makes = [];
		let open = true;
		panes.before = [
			{
				word: "resume:claude:s-1",
				goes: () => open,
				start: GO_ON,
			},
		];
		const answer = await service.runWords(
			"pane",
			["tab", "new", "--choose"],
			person,
		);
		expect(answer).toMatchObject({ data: { pane: null }, output: false });
		expect(panes.acts).toEqual([]);

		// It closed while the list was up: it is resumed.
		open = false;
		await service.runWords("pane", ["tab", "new", "--choose"], person);
		expect(panes.acts).toHaveLength(1);
	});

	it("--choose is put up before the earlier sessions are read: their rows arrive under the ones at hand", async () => {
		const { service, panes, questions } = setup();
		panes.makes = ["terminal"];
		let read!: (before: readonly Variant[]) => void;
		panes.before = new Promise<readonly Variant[]>((resolve) => {
			read = resolve;
		});
		const opening = service.runWords(
			"pane",
			["tab", "new", "--choose"],
			person,
		);
		await nextMoment();
		expect(questions[0]?.rows).toEqual([
			{ label: "新しいターミナル", english: "New Terminal", glyph: "terminal" },
		]);
		// The sessions' column is declared with the question, before they come.
		expect(questions[0]?.sessionPreview).toBe(true);
		read([
			{
				word: "resume:claude:s-1",
				label: "Fix it",
				english: "Resume Agent: Fix it",
				start: GO_ON,
			},
		]);
		await nextMoment();
		expect(questions[0]?.rows.map((one) => one.label)).toEqual([
			"新しいターミナル",
			"Fix it",
		]);
		// And its word answers it, as a row that was there from the start.
		await service.runWords(
			"pane",
			["answer", "q1", "new:agent:resume:claude:s-1"],
			person,
		);
		await opening;
		expect(panes.acts).toEqual([
			expect.stringContaining('new agent {"profile":"claude","resume":"s-1"}'),
		]);
	});

	it("--choose says that the earlier sessions could not be read, in a row that cannot be chosen", async () => {
		const { service, panes, questions } = setup(() =>
			Promise.resolve(rowPicked(0)),
		);
		panes.makes = ["terminal"];
		panes.before = new Refusal("the machine did not answer");
		await service.runWords("pane", ["tab", "new", "--choose"], person);
		expect(questions[0]?.rows).toEqual([
			{ label: "新しいターミナル", english: "New Terminal", glyph: "terminal" },
			{
				label: "以前のセッション",
				english: "Earlier Sessions",
				unavailable: "読み込めませんでした: the machine did not answer",
			},
		]);
	});

	it("--choose is answered from the CLI with one of its words, and nothing else", async () => {
		const { service, panes, closed } = setup();
		const opening = service.runWords(
			"pane",
			["tab", "new", "--choose"],
			person,
		);
		await nextMoment();
		const asks = await service.runWords("pane", ["asks"], person);
		expect(asks.message).toContain("pane answer q1 new:terminal");
		await expect(
			service.runWords("pane", ["answer", "q1", "once"], person),
		).rejects.toThrow(
			/once は q1 の答えではありません。答えは new:terminal です/,
		);
		await service.runWords("pane", ["answer", "q1", "new:terminal"], person);
		await opening;
		expect(panes.acts).toEqual([expect.stringMatching(/^tab /)]);
		expect(closed()).toBe(1);
	});

	it("a new Agent is a row per profile in the one picker, made at once when chosen; no second question", async () => {
		const { service, panes, questions } = setup(() =>
			Promise.resolve(rowPicked(2)),
		);
		panes.makes = ["terminal", "agent"];
		panes.several = { agent: PROFILES };
		await service.runWords("pane", ["split", "left", "--choose"], person);
		expect(questions.map((one) => one.rows)).toEqual([
			[
				{
					label: "新しいターミナル",
					english: "New Terminal",
					glyph: "terminal",
				},
				{
					label: "新しいエージェント: Claude",
					english: "New Agent: Claude",
					glyph: "agent",
				},
				{
					label: "新しいエージェント: Codex",
					english: "New Agent: Codex",
					glyph: "agent",
				},
			],
		]);
		expect(panes.acts).toEqual(['split %1 left new agent {"profile":"codex"}']);
		// --kind agent asks nothing: what it starts from is on the line
		// (--profile), as the row carries it.
		await service.runWords(
			"pane",
			["split", "right", "--kind", "agent"],
			person,
		);
		expect(questions).toHaveLength(1);
		expect(panes.acts[1]).toBe("split %1 right new agent {}");
	});

	it("a new Agent's start given on the line, as agent new's flags, asks nothing", async () => {
		const { service, panes, questions } = setup();
		panes.makes = ["terminal", "agent"];
		panes.several = { agent: PROFILES };
		await service.runWords(
			"pane",
			["tab", "new", "--kind", "agent", "--profile", "claude", "--name", "fix"],
			person,
		);
		expect(questions).toEqual([]);
		expect(panes.acts).toEqual([
			'tab new agent {"profile":"claude","name":"fix"}',
		]);
	});

	it("a new Agent carries what DevHub records of its starter, and one that may start none makes no pane", async () => {
		const { service, panes } = setup();
		panes.makes = ["terminal", "agent"];
		panes.several = { agent: PROFILES };
		const words = ["tab", "new", "--kind", "agent", "--profile", "claude"];
		await service.runWords("pane", words, {
			...person,
			startRecord: () => ({ parent: "a1" }),
		});
		expect(panes.acts).toEqual([
			'tab new agent {"profile":"claude","meta":{"parent":"a1"}}',
		]);
		await expect(
			service.runWords("pane", words, {
				...person,
				startRecord: () => {
					throw new Refusal("none from here");
				},
			}),
		).rejects.toThrow("none from here");
		expect(panes.acts).toHaveLength(1);
	});

	it("--same opens another like the focused pane, as its kind says: a terminal in the same folder, a shared page shown again", async () => {
		const { service, panes, questions } = setup();
		await service.runWords("pane", ["split", "right", "--same"], person);
		await service.runWords("pane", ["tab", "new", "--same"], person);
		// A kind with nothing of its own to make shows the same page.
		panes.panes = panes.panes!.map((one) =>
			one.id === LEFT
				? (() => {
						const { program: _none, ...rest } = one;
						return {
							...rest,
							page: {
								id: aPageId("review"),
								content: {
									kind: "extension" as const,
									extension: anExtension("me/review"),
								},
							},
							label: "Review",
						};
					})()
				: one,
		);
		await service.runWords("pane", ["split", "down", "--same"], person);
		expect(questions).toEqual([]);
		expect(panes.acts).toEqual([
			'split %1 right {"command":[],"keep":false,"cwd":"/w"}',
			'tab {"command":[],"keep":false,"cwd":"/w"}',
			"split %1 down extension:review",
		]);
	});

	it("a new terminal starts in the context of the pane it is opened from: its folder, its container, an Editor window's file's", async () => {
		const { service, panes } = setup();
		// From a terminal on the machine: its folder.
		await service.runWords("pane", ["split", "down"], person);
		// From a window on a container file: the container, at the file's folder.
		panes.contexts = { terminal: { container: true, cwd: "/workspace/src" } };
		await service.runWords("pane", ["split", "down"], person);
		await service.runWords("pane", ["tab", "new"], person);
		// --cwd names a folder of the machine's: the machine's shell there.
		await service.runWords("pane", ["split", "down", "--cwd", "/tmp"], person);
		// A pane with no place of its own: the Workspace's default.
		panes.contexts = { terminal: {} };
		await service.runWords("pane", ["split", "down"], person);
		expect(panes.acts).toEqual([
			'split %1 down {"command":[],"keep":false,"cwd":"/w"}',
			'split %1 down {"command":[],"keep":false,"cwd":"/workspace/src","container":true}',
			'tab {"command":[],"keep":false,"cwd":"/workspace/src","container":true}',
			'split %1 down {"command":[],"keep":false,"cwd":"/tmp"}',
			'split %1 down {"command":[],"keep":false}',
		]);
	});

	it("--same, --choose and --kind are one choice: two of them are refused", async () => {
		const { service, panes } = setup();
		await expect(
			service.runWords(
				"pane",
				["split", "right", "--same", "--choose"],
				person,
			),
		).rejects.toThrow(/--same/);
		await expect(
			service.runWords(
				"pane",
				["tab", "new", "--same", "--kind", "terminal"],
				person,
			),
		).rejects.toThrow(/--same/);
		expect(panes.acts).toEqual([]);
	});

	it("tab new with no terminal (none yet, or its panes lost) starts the first", async () => {
		const { service, panes } = setup();
		panes.panes = undefined;
		await service.runWords("pane", ["tab", "new"], person);
		expect(panes.acts).toEqual([expect.stringMatching(/^tab /)]);
	});
});

describe("the rows of what goes in a new pane", () => {
	const row = (label: string, detail?: string): AskRow => ({
		word: label,
		label,
		english: label,
		...(detail === undefined ? {} : { detail }),
	});

	it("never read alike: a page of the same title has its address, and what nothing tells apart is numbered", () => {
		const rows = readApart([
			row("ブラウザ: docs", "https://a.example.com"),
			row("ブラウザ: docs", "https://b.example.com"),
			row("ブラウザ: 新しいタブ"),
			row("ブラウザ: 新しいタブ"),
			row("ブラウザ: 新しいタブ"),
		]);
		expect(rows.map((one) => one.label)).toEqual([
			"ブラウザ: docs",
			"ブラウザ: docs",
			"ブラウザ: 新しいタブ",
			"ブラウザ: 新しいタブ（2）",
			"ブラウザ: 新しいタブ（3）",
		]);
		expect(readApart([row("ブラウザ: 新しいタブ")], rows)[0]?.label).toBe(
			"ブラウザ: 新しいタブ（4）",
		);
	});
});

describe("where a new terminal starts", () => {
	it("is --cwd, read against the asking command's folder when relative", () => {
		expect(terminalFolder("/srv", agent, ALPHA)).toBe("/srv");
		expect(terminalFolder("../x", agent, ALPHA)).toBe("/w/x");
		expect(terminalFolder(undefined, agent, ALPHA)).toBe("/w/sub");
	});
	it("is not a folder of another machine", () => {
		const beta: NamedWorkspace = { ...ALPHA, machine: machineOfHost("box") };
		expect(terminalFolder(undefined, agent, beta)).toBeUndefined();
		expect(() => terminalFolder("x", agent, beta)).toThrow(
			/絶対パスで渡してください/u,
		);
	});
	it("is what split, tab new and run are given", async () => {
		const { service, panes } = setup();
		await service.runWords("pane", ["split", "right", "--cwd", "lib"], agent);
		expect(panes.acts[0]).toContain('"cwd":"/w/sub/lib"');
	});
});

describe("a pane the person asks for in a locked tab", () => {
	// The person's panes, as a locked tab's two.
	const locked = (): WorkspacePages => {
		const two = split(
			single({ id: LEFT, pageId: pageIn(LEFT) }),
			LEFT,
			"right",
			{ id: RIGHT, pageId: pageIn(RIGHT) },
			{ focus: false },
		);
		return laidWith({
			...two,
			tabs: [{ ...two.tabs[0]!, locked: true }],
		});
	};
	it("with their own hand is refused as a locked tab's refusal, before anything is asked or made", async () => {
		const { service, panes, questions } = setup();
		panes.tree = locked();
		for (const words of [
			["split", "right"],
			["split", "down", "--choose"],
		]) {
			const refused = service.runWords("pane", words, own);
			await expect(refused).rejects.toBeInstanceOf(LockedRefusal);
			await expect(refused).rejects.toThrow(/^このタブは固定され.+。$/u);
		}
		expect(questions).toEqual([]);
		expect(panes.acts).toEqual([]);
	});

	it("on another's behalf goes to the layout, which makes it in an ordinary tab", async () => {
		const { service, panes } = setup();
		panes.tree = locked();
		await service.runWords("pane", ["split", "right"], person);
		expect(panes.acts).toHaveLength(1);
		expect(panes.acts[0]).toMatch(/^split %1 right /u);
	});

	it("their own new tab is made as anywhere", async () => {
		const { service, panes } = setup();
		panes.tree = locked();
		await service.runWords("pane", ["tab", "new"], own);
		expect(panes.acts).toHaveLength(1);
		expect(panes.acts[0]).toMatch(/^tab /u);
	});
});
