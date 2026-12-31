import { CANCELLED, rowPicked } from "../../ipc/quickPick.js";
import { nextMoment } from "../../model/waiting.testKit.js";
import {
	anAgentId,
	aPageId,
	aPaneId,
	aWorkspaceId,
} from "../../model/ids.testKit.js";
import type { PaneId } from "../../model/ids.js";
import { describe, expect, it, vi } from "vitest";
import { errorWire } from "../../model/failure.js";
import type { PaneCaller } from "./paneCall.js";
import {
	own,
	agent,
	LEFT,
	outside,
	pane,
	person,
	RIGHT,
	setup,
	THIRD,
	W,
} from "./paneService.testKit.js";
import type { EndLoss, Pane } from "./ports.js";
import { machineOfHost, THIS_MACHINE } from "../../model/machineId.js";

describe("the person", () => {
	it("does anything without being asked", async () => {
		const { service, questions, panes } = setup();
		await service.runWords("term", ["keys", "left", "<CR>"], person);
		await service.runWords("pane", ["close", "right"], person);
		expect(questions).toEqual([]);
		expect(panes.acts).toEqual(["keys %1 <CR>", "close %2"]);
	});

	it("names panes from the focused one: next, prev, first, last and back", async () => {
		const { service, panes } = setup();
		panes.panes = panes.panes!.map((one) =>
			one.id === RIGHT ? { ...one, previous: true as const } : one,
		);
		for (const which of ["next", "prev", "first", "last", "back"])
			await service.runWords("pane", ["focus", which], person);
		expect(panes.acts).toEqual([
			"focus %2",
			"focus %2",
			"focus %1",
			"focus %2",
			"focus %2",
		]);
		panes.panes = panes.panes.map(({ previous: _p, ...one }) => one);
		await expect(
			service.runWords("pane", ["focus", "back"], person),
		).rejects.toThrow(/このタブでほかにキーボードを持ったペーンがありません/);
	});

	it("switches a browser view to the tab of the number as written", async () => {
		const { service, panes } = setup();
		const browser = (id: string, number: number) => ({
			page: { id: aPageId(id), content: { kind: "browser" } } as const,
			number,
		});
		const other = pane(
			THIRD,
			"%3",
			{ left: 0, top: 0, width: 160, height: 40 },
			{ tabPlace: 1, tabActive: false, ...browser("tab2", 2) },
		);
		panes.panes = [
			...panes.panes!.map(
				(one): Pane =>
					one.id === RIGHT ? { ...one, ...browser("tab1", 1) } : one,
			),
			other,
		];
		await service.runWords("pane", ["switch", "right", "2"], person);
		expect(panes.acts).toEqual(["switch %2 tab2"]);
		await expect(
			service.runWords("pane", ["switch", "right", "two"], person),
		).rejects.toThrow(/このワークスペースにブラウザ two はありません/);
	});

	it("swaps two panes and rotates a split; a swap with no partner says to name one", async () => {
		const { service, panes } = setup();
		await service.runWords("pane", ["swap", "left", "--with", "right"], person);
		await service.runWords("pane", ["rotate", "--reverse"], person);
		expect(panes.acts).toEqual(["swap %1 %2", "rotate %1 back"]);
		panes.panes = panes.panes!.slice(0, 1);
		await expect(
			service.runWords("pane", ["swap", "focused"], person),
		).rejects.toThrow(/入れ替える相手を --with で指定してください/);
	});

	it("is told what was asked for, not that a change was made: that is on screen", async () => {
		const { service } = setup();
		const said = async (name: "pane" | "term", words: string[]) =>
			(await service.runWords(name, words, person)).output;
		// A change: the person sees it; only a caller who cannot is told.
		expect(await said("pane", ["tab", "next"])).toBe(false);
		expect(await said("pane", ["focus", "right"])).toBe(false);
		expect(await said("pane", ["show", "terminal"])).toBe(false);
		expect(await said("pane", ["resize", "left", "--width", "50%"])).toBe(
			false,
		);
		expect(await said("term", ["keys", "left", "<CR>"])).toBe(false);
		// What was asked for is the answer.
		expect(await said("pane", ["list"])).toBe(true);
		expect(await said("pane", ["asks"])).toBe(true);
		expect(await said("pane", ["--help"])).toBe(true);
		expect(await said("term", ["capture", "left"])).toBe(true);
	});

	it("acts on the Workspace in view when the line names none", async () => {
		const { service, shown } = setup();
		await service.runWords("pane", ["show", "terminal", "--focus"], {
			actor: { kind: "person" },
		});
		expect(shown).toEqual([`${W} terminal true`]);
	});
});

describe("what is refused, saying why", () => {
	it("lists no panes in an empty Workspace, an answer and not a failure", async () => {
		const { service, panes } = setup();
		panes.panes = undefined;
		const answer = await service.runWords("pane", ["list"], agent);
		expect(answer.message).toMatch(
			/ペーンなし \(pane tab new でターミナルを始められます\)/u,
		);
		expect((answer.data as { panes: unknown[] }).panes).toEqual([]);
	});

	it("refuses to act on a pane in a Workspace with none, naming what starts one", async () => {
		const { service, panes } = setup();
		panes.panes = undefined;
		await expect(
			service.runWords("pane", ["split", "right"], agent),
		).rejects.toThrow(
			/には何も並んでいません。'pane tab new' でターミナルを始めてください/,
		);
	});

	it("focus --choose asks which pane, every tab's, and gives it the keyboard; answered from the CLI too", async () => {
		const { service, panes, questions } = setup(() =>
			Promise.resolve(rowPicked(1)),
		);
		await service.runWords("pane", ["focus", "--choose"], person);
		expect(questions[0]!.rows).toHaveLength(2);
		expect(questions[0]!.rows[0]!.label).toMatch(/^タブ 1: /);
		// The label is the pane's own name: no second line says it again.
		expect(questions[0]!.rows[0]!.english).toBeUndefined();
		expect(questions[0]!.rows[0]!.glyph).toBe("terminal");
		expect(panes.acts).toEqual(["focus %2"]);
		const closed = setup(() => Promise.resolve(CANCELLED));
		await expect(
			closed.service.runWords("pane", ["focus", "--choose"], person),
		).resolves.toMatchObject({ declined: true, output: false });
		expect(closed.panes.acts).toEqual([]);
	});

	it("focus --choose tells panes of one name apart, by their place where nothing else does", async () => {
		const { service, panes, questions } = setup(() =>
			Promise.resolve(rowPicked(0)),
		);
		const at = (id: PaneId, left: number, top: number) =>
			pane(id, `%${id}`, { left, top, width: 80, height: 20 });
		panes.panes = [
			at(aPaneId("r1"), 0, 0),
			at(aPaneId("r2"), 80, 0),
			at(aPaneId("r3"), 0, 20),
			at(aPaneId("r4"), 80, 20),
		];
		await service.runWords("pane", ["focus", "--choose"], person);
		expect(questions[0]!.rows.map((row) => row.detail)).toEqual([
			"左上",
			"右上",
			"左下",
			"右下",
		]);
	});

	it("remembers what the person's own hand closed, where its tab was, and nothing an Agent closed", async () => {
		const closedBy = async (caller: PaneCaller) => {
			const { service, panes, remembered } = setup();
			panes.closedAs = { terminal: { kind: "terminal", cwd: "/w" } };
			await service.runWords("pane", ["close", LEFT, "--force"], caller);
			return remembered;
		};
		expect(await closedBy(person)).toEqual([]);
		// Another pane stays in its tab: it comes back after that one.
		expect(await closedBy(own)).toMatchObject([
			{ page: { kind: "terminal", cwd: "/w" }, tab: 1 },
		]);
	});

	it("move --choose asks which tab the pane goes to, the other tabs and a new one", async () => {
		const { service, panes, questions } = setup(() =>
			Promise.resolve(rowPicked(0)),
		);
		panes.panes = [
			...panes.panes!,
			pane(
				THIRD,
				"%3",
				{ left: 0, top: 0, width: 160, height: 40 },
				{ tabPlace: 1 },
			),
		];
		await service.runWords("pane", ["move", "focused", "--choose"], person);
		expect(questions[0]!.rows).toEqual([
			{ label: expect.stringMatching(/^タブ 2: /), glyph: "terminal" },
			{ label: "新しいタブ", english: "New Tab" },
		]);
		expect(panes.acts).toEqual(['move %1 {"kind":"tab","tabId":"tab-1"}']);
		// The last row: a tab of its own.
		const alone = setup(() => Promise.resolve(rowPicked(0)));
		await alone.service.runWords(
			"pane",
			["move", "focused", "--choose"],
			person,
		);
		expect(alone.questions[0]!.rows).toEqual([
			{ label: "新しいタブ", english: "New Tab" },
		]);
		expect(alone.panes.acts).toEqual(['move %1 {"kind":"new-tab"}']);
	});

	it("tab move takes a position or next and prev", async () => {
		const { service, panes } = setup();
		await service.runWords("pane", ["tab", "move", "next"], person);
		await service.runWords("pane", ["tab", "move", "prev"], person);
		await service.runWords("pane", ["tab", "move", "2"], person);
		expect(panes.acts).toEqual([
			'move-tab {"kind":"next"}',
			'move-tab {"kind":"prev"}',
			'move-tab {"kind":"place","at":1}',
		]);
		await expect(
			service.runWords("pane", ["tab", "move", "sideways"], person),
		).rejects.toThrow();
	});

	// Every line that puts a question of the person's own to them; a new one
	// belongs here.
	it.each([
		[["split", "right", "--choose"]],
		[["split", "down", "--choose"]],
		[["tab", "new", "--choose"]],
		[["focus", "--choose"]],
		[["move", "focused", "--choose"]],
	])(
		"%j dismissed does nothing, and is declined, not failed",
		async (words) => {
			const { service, panes, questions } = setup(() =>
				Promise.resolve(CANCELLED),
			);
			const answer = await service.runWords("pane", words, person);
			expect(questions).toHaveLength(1);
			expect(answer).toMatchObject({ declined: true, output: false });
			expect(panes.acts).toEqual([]);
		},
	);

	it("a question nobody could answer is still a failure", async () => {
		const { service, clock } = setup();
		const asked = service.runWords("pane", ["focus", "--choose"], person);
		const failed = expect(asked).rejects.toThrow(
			/90 秒のあいだ誰も質問に答えなかったので、何もしていません/u,
		);
		await nextMoment();
		clock.timeOut();
		await failed;
	});

	it("names the tab on screen", async () => {
		const { service, panes } = setup();
		await service.runWords("pane", ["tab", "rename", "build", "logs"], person);
		expect(panes.acts).toEqual(["rename-tab build logs"]);
	});

	it("self, from an Agent's own pane, which is not the terminal's", async () => {
		const { service } = setup();
		await expect(
			service.runWords("term", ["capture", "self"], {
				...agent,
				selfTty: "/dev/pts/ragent077",
			}),
		).rejects.toThrow(
			/エージェント自身のペーンはこのワークスペースのペーンではありません/,
		);
		const read = await service.runWords("term", ["capture", "self"], {
			...person,
			selfTty: `/dev/pts/${RIGHT}`,
		});
		expect(read.data).toMatchObject({ pane: RIGHT });
	});

	it("a host's terminal is the person's on that host, and a program's anywhere else", async () => {
		const { service, panes, questions } = setup(() =>
			Promise.resolve(rowPicked(2)),
		);
		const there: PaneCaller = {
			actor: { kind: "person" },
			workspaceId: aWorkspaceId("w2"),
			machine: machineOfHost("box"),
			proof: { kind: "none", reason: "ほかのマシンです" },
		};
		await service.runWords("pane", ["split", "right", "--", "make"], there);
		expect(questions).toHaveLength(0);
		const made = panes.acts.length;
		await expect(
			service.runWords(
				"pane",
				["split", "right", "--workspace", "alpha", "--", "make"],
				there,
			),
		).rejects.toThrow(/許しませんでした/u);
		expect(questions).toHaveLength(1);
		expect(questions[0]!.title).toContain("box のプログラム");
		expect(panes.acts.length).toBe(made);
	});

	it("self is the pane whose terminal the asking devhub has, on the Workspace's machine only", async () => {
		const { service } = setup();
		for (const caller of [person, agent])
			await expect(
				service.runWords("term", ["capture", "self"], {
					...caller,
					machine: machineOfHost("elsewhere"),
					selfTty: `/dev/pts/${RIGHT}`,
				}),
			).rejects.toThrow(/^self: /u);
		await expect(
			service.runWords("term", ["capture", "self"], person),
		).rejects.toThrow(
			/この devhub はこのワークスペースのペーンで動いていません。/,
		);
	});

	it("a pane two panes fit, listing them", async () => {
		const { service, panes } = setup();
		panes.panes = [
			pane(aPaneId("ra0000001"), "%1", {
				left: 0,
				top: 0,
				width: 50,
				height: 40,
			}),
			pane(aPaneId("ra0000002"), "%2", {
				left: 51,
				top: 0,
				width: 50,
				height: 40,
			}),
			pane(aPaneId("ra0000003"), "%3", {
				left: 102,
				top: 0,
				width: 50,
				height: 40,
			}),
			pane(aPaneId("ra0000004"), "%4", {
				left: 0,
				top: 41,
				width: 152,
				height: 10,
			}),
		];
		await expect(
			service.runWords("term", ["capture", "right"], person),
		).rejects.toThrow(
			/そこの right にペーンはありません: .*ra0000003 top-right/,
		);
	});

	it("an outside caller with no --workspace", async () => {
		const { service } = setup();
		await expect(service.runWords("pane", ["list"], outside)).rejects.toThrow(
			/--workspace <id\|パス\|名前\|scratch> .*エージェントの中で動いていない/u,
		);
	});

	it("an Agent whose Workspace DevHub does not know, with no --workspace: none is taken for it", async () => {
		const { service } = setup();
		const unknown: PaneCaller = {
			actor: { kind: "agent", agentId: anAgentId("a-gone") },
			machine: THIS_MACHINE,
		};
		await expect(service.runWords("pane", ["list"], unknown)).rejects.toThrow(
			/--workspace <id\|パス\|名前\|scratch> .*どのワークスペースのものか分からない/u,
		);
		await expect(
			service.runWords("pane", ["list", "--workspace", "alpha"], unknown),
		).resolves.toBeDefined();
	});
});

/** A terminal's loss, as its kind says it (`terminalPages.ts`). */
function running(program: string): EndLoss {
	return { said: `${program} is running in it`, shown: `実行中の ${program}` };
}

describe("a close its kind refuses", () => {
	it("on another's behalf (the CLI, an Agent): an error naming each reason and the force form, nothing closed; --force closes", async () => {
		const { service, panes } = setup();
		panes.refusals.set(RIGHT, running("vim"));
		await expect(
			service.runWords("pane", ["close", RIGHT], person),
		).rejects.toThrow(
			`${RIGHT} (%2): vim is running in it. --force closes it anyway`,
		);
		expect(panes.acts).toEqual([]);
		await service.runWords("pane", ["close", RIGHT, "--force"], person);
		expect(panes.acts).toEqual(["close %2 --force"]);
	});

	it("closes a set from one pane: its tab, the other tabs; all or none, naming every refuser", async () => {
		const { service, panes } = setup();
		panes.panes = [
			...panes.panes!,
			pane(
				THIRD,
				"%3",
				{ left: 0, top: 0, width: 160, height: 40 },
				{ tabPlace: 1, tabActive: false, active: true },
			),
		];
		panes.refusals.set(RIGHT, running("vim"));
		panes.refusals.set(THIRD, running("make"));
		await expect(
			service.runWords("pane", ["close", LEFT, "--scope", "tab"], person),
		).rejects.toThrow(`nothing was closed: ${RIGHT}`);
		expect(panes.acts).toEqual([]);
		await service.runWords(
			"pane",
			["close", LEFT, "--scope", "tab", "--force"],
			person,
		);
		expect(panes.acts).toEqual(["close %1 --force", "close %2 --force"]);
		// `others` is no scope: a bulk close is the person's own command.
		await expect(
			service.runWords("pane", ["close", LEFT, "--scope", "others"], person),
		).rejects.toThrow(/others/u);
	});

	it("by the person's own hand in the window (a key, the `:` line, a press on a close button): the one question, saying what is lost, never a failure", async () => {
		const { service, panes, questions } = setup(() =>
			Promise.resolve(rowPicked(0)),
		);
		panes.refusals.set(RIGHT, running("vim"));
		await service.runWords("pane", ["close", RIGHT], own);
		expect(questions[0]!.question).toBe("「zsh · w」を閉じますか？");
		expect(questions[0]!.facts?.more).toEqual([
			{ label: "止まるもの", values: ["「%2」: 実行中の vim"] },
		]);
		expect(questions[0]!.rows).toEqual([
			{ label: "閉じる", english: "Close", destroys: true },
			{ label: "キャンセル", english: "Cancel", refuses: true },
		]);
		expect(panes.acts).toEqual(["close %2 --force"]);
		// Kept (its row, or the sheet dismissed): nothing closed, and that
		// is the person's answer, not a failure.
		for (const answer of [rowPicked(1), CANCELLED]) {
			const again = setup(() => Promise.resolve(answer));
			again.panes.refusals.set(LEFT, running("make"));
			await expect(
				again.service.runWords("pane", ["close", LEFT], own),
			).resolves.toMatchObject({ declined: true, output: false });
			expect(again.panes.acts).toEqual([]);
		}
	});

	it("asked twice asks once, and a pane that ends while it is asked about takes the question with it: no failure of either", async () => {
		const { service, panes, questions, register } = setup();
		panes.refusals.set(RIGHT, running("vim"));
		const close = () => service.runWords("pane", ["close", RIGHT], own);
		const first = close();
		await vi.waitFor(() => expect(questions).toHaveLength(1));
		await expect(close()).resolves.toMatchObject({ declined: true });
		expect(questions).toHaveLength(1);
		register.panesLeft(W, [RIGHT], []);
		await expect(first).resolves.toMatchObject({ declined: true });
		expect(panes.acts).toEqual([]);
	});

	it("says of the Agents among several that they stop, and what comes back of them, in the words of one Agent's close", async () => {
		const { service, panes, questions } = setup(() =>
			Promise.resolve(rowPicked(0)),
		);
		panes.refusals.set(LEFT, {
			said: "its loop goes on",
			shown: "繰り返し「CI を見る」",
			agent: { loop: "CI を見る", profile: { kind: "claude" } },
		});
		panes.refusals.set(RIGHT, running("vim"));
		await service.runWords("pane", ["close", LEFT, "--scope", "tab"], own);
		expect(questions[0]!.question).toBe(
			[
				"2 個のペーンを閉じますか？",
				"会話は残り、「最近閉じた項目」から開き直せます。開き直すと、繰り返しは一時停止していて、「再開」を押すと続きます。",
			].join("\n"),
		);
		expect(questions[0]!.facts?.more).toEqual([
			{
				label: "止まるもの",
				values: ["「%1」: 繰り返し「CI を見る」", "「%2」: 実行中の vim"],
			},
		]);
	});

	it("closes nothing over what came up while the question stood", async () => {
		const { service, panes } = setup(() => {
			panes.refusals.set(LEFT, running("make"));
			return Promise.resolve(rowPicked(0));
		});
		panes.refusals.set(RIGHT, running("vim"));
		await expect(
			service.runWords("pane", ["close", LEFT, "--scope", "tab"], own),
		).rejects.toThrow(/make/u);
		expect(panes.acts).toEqual([]);
	});

	it("offers the person to save first where that keeps everything: saved, then closed unforced; one not saved closes nothing", async () => {
		const unsaved = (save: () => Promise<void>) => ({
			said: "unsaved",
			shown: "保存していない変更",
			unsaved: { save },
		});
		const { service, panes, questions } = setup(() =>
			Promise.resolve(rowPicked(0)),
		);
		panes.refusals.set(
			RIGHT,
			unsaved(() => {
				panes.refusals.clear();
				return Promise.resolve();
			}),
		);
		await service.runWords("pane", ["close", RIGHT], own);
		expect(questions[0]!.rows.map((row) => row.label)).toEqual([
			"保存して閉じる",
			"保存せずに閉じる",
			"キャンセル",
		]);
		expect(panes.acts).toEqual(["close %2"]);
		const failed = setup(() => Promise.resolve(rowPicked(0)));
		failed.panes.refusals.set(
			RIGHT,
			unsaved(() => Promise.reject(new Error("read-only"))),
		);
		await expect(
			failed.service.runWords("pane", ["close", RIGHT], own),
		).rejects.toThrow("read-only");
		expect(failed.panes.acts).toEqual([]);
	});

	it("offers to save beside something at work, where Return only cancels: saved, then all of what was told closes", async () => {
		const { service, panes, questions } = setup(() =>
			Promise.resolve(rowPicked(0)),
		);
		panes.refusals.set(LEFT, running("make"));
		panes.refusals.set(RIGHT, {
			said: "unsaved",
			shown: "保存していない変更",
			unsaved: {
				save: () => {
					panes.refusals.delete(RIGHT);
					return Promise.resolve();
				},
			},
		});
		await service.runWords("pane", ["close", LEFT, "--scope", "tab"], own);
		expect(questions[0]!.facts?.more).toEqual([
			{ label: "失われるもの", values: ["「%2」: 保存していない変更"] },
			{ label: "止まるもの", values: ["「%1」: 実行中の make"] },
		]);
		expect(questions[0]!.rows[0]).toEqual({
			label: "保存して閉じる",
			english: "Save and Close",
			alternative: true,
		});
		expect(panes.acts).toEqual(["close %1 --force", "close %2 --force"]);
	});

	it("by the person's own hand, of a page with a question of its own (an Agent's row's), asks that one and no second", async () => {
		const { service, panes, questions } = setup(() =>
			Promise.resolve(rowPicked(0)),
		);
		panes.refusals.set(RIGHT, running("vim"));
		panes.asksEnd = ["terminal"];
		await expect(
			service.runWords("pane", ["close", RIGHT], own),
		).resolves.toMatchObject({ declined: true });
		expect(panes.askedEnd).toHaveLength(1);
		expect(questions).toEqual([]);
		expect(panes.acts).toEqual([]);
	});

	it("a refusal that reaches the window is the person's sentence: no id, no CLI form", async () => {
		const { service, panes } = setup();
		panes.refusals.set(RIGHT, running("vim"));
		const refused: unknown = await service
			.runWords("pane", ["close", RIGHT], person)
			.then(
				() => undefined,
				(failure: unknown) => failure,
			);
		const wire = errorWire(refused);
		expect(wire.code).toBe("request_refused");
		expect(wire.detail).toBe(
			"閉じませんでした。\n止まるもの:\n「%2」: 実行中の vim",
		);
	});
});

describe("pane close --top", () => {
	it("asks the layout to end only what the pane shows; a plain close closes the pane", async () => {
		const { panes, service } = setup();
		await service.runWords("pane", ["close", RIGHT, "--top"], person);
		await service.runWords("pane", ["close", LEFT], person);
		expect(panes.tops).toEqual([true, false]);
	});
});

describe("pane broadcast", () => {
	it("turns the tab on screen's on and off for the person, and says which it is now", async () => {
		const { service, panes, questions } = setup();
		const on = await service.runWords("pane", ["broadcast", "toggle"], person);
		expect(on.message).toMatch(
			/^画面のタブ のブロードキャストをオンにしました/u,
		);
		const off = await service.runWords(
			"pane",
			["broadcast", "off", "--tab", "1"],
			person,
		);
		expect(off.message).toBe("タブ 1 のブロードキャストをオフにしました。");
		expect(panes.acts).toEqual(["broadcast 0 toggle", "broadcast 0 off"]);
		expect(questions).toEqual([]);
	});

	it("asks the person before an Agent turns it on over their terminals", async () => {
		const { service, panes, questions } = setup(() =>
			Promise.resolve(rowPicked(2)),
		);
		await expect(
			service.runWords("pane", ["broadcast", "on"], agent),
		).rejects.toThrow(/マスターは許しませんでした/u);
		expect(questions).toHaveLength(1);
		expect(panes.acts).toEqual([]);
	});

	it("is not turned on for the tab the person went to while they were asked about another", async () => {
		const { service, panes } = setup((_question) => {
			panes.panes = [
				...panes.panes!.map((one) => ({ ...one, tabActive: false })),
				pane(
					THIRD,
					"%3",
					{ left: 0, top: 0, width: 80, height: 40 },
					{ tabPlace: 1, active: true },
				),
			];
			return Promise.resolve(rowPicked(0));
		});
		await service.runWords("pane", ["broadcast", "on"], agent);
		// It is the one they were asked about that it is turned on for.
		expect(panes.acts).toEqual(["broadcast 0 on"]);
	});

	it("is not turned on for a tab with a pane fewer than was asked about", async () => {
		const { service, panes } = setup(() => {
			panes.panes = panes.panes!.slice(0, 1);
			return Promise.resolve(rowPicked(0));
		});
		await expect(
			service.runWords("pane", ["broadcast", "on"], agent),
		).rejects.toThrow(/返事を待っている間に変わったため、何もしていません/u);
		expect(panes.acts).toEqual([]);
	});

	it("is listed: each receiving pane, and its tab's line", async () => {
		const { service, panes } = setup();
		panes.panes = panes.panes!.map((one) => ({ ...one, broadcast: true }));
		const listed = await service.runWords("pane", ["list"], person);
		expect(
			(listed.data as { panes: { broadcast: boolean }[] }).panes.map(
				(row) => row.broadcast,
			),
		).toEqual([true, true]);
		expect(listed.message).toContain("t1 (表示中) (ブロードキャスト: ");
	});
});
