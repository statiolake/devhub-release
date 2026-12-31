import { anAgentId } from "../../model/ids.testKit.js";
import { describe, expect, it } from "vitest";
import type { CheckedTrust, TrustItem } from "../../model/trust.js";
import type { TrustRequest } from "../trust/folderTrust.js";
import { Questions } from "../questions/questions.js";
import { CancellationToken } from "../terminal/ports.js";
import { Modals } from "./modals.js";
import { askTrust, TrustSheet, trustAwaited } from "./trustSheet.js";
import { THIS_MACHINE } from "../../model/machineId.js";
import { loneFolder } from "../../model/trust.testKit.js";

function folder(path: string): TrustItem {
	return {
		kind: "unit",
		key: `folder\0local\0${path}`,
		unit: loneFolder(path),
		folder: path,
		realFolder: path,
		ancestors: ["/srv"],
	};
}

function server(name: string, required: boolean): TrustItem {
	return {
		kind: "mcp-server",
		key: `server\0local\0${name}`,
		machine: THIS_MACHINE,
		identityKey: name,
		folder: "/a",
		server: {
			name,
			file: "/a/.mcp.json",
			identity: { transport: "http", url: "https://x", headers: [] },
		},
		required,
	};
}

const asks = (
	name: string,
	items: readonly TrustItem[],
	gone?: CancellationToken,
): TrustRequest => ({
	asker: { kind: "agent", agentId: anAgentId(`id-${name}`), name },
	items,
	...(gone === undefined ? {} : { gone }),
});

const NO = { trusted: false };
const YES = { trusted: true };

function world() {
	const modals = new Modals({
		modalsChanged: () => undefined,
		keysStay: () => true,
		inFront: () => false,
		comeForward: () => undefined,
	});
	const questions = new Questions({ window: () => modals });
	let changes = 0;
	const sheet = new TrustSheet({
		questions,
		window: () => modals,
		changed: () => {
			changes += 1;
		},
	});
	const up = () =>
		modals
			.openModals()
			.flatMap(({ id, request }) =>
				request.kind === "trust-review" ? [{ id, review: request.review }] : [],
			)[0];
	return {
		modals,
		questions,
		sheet,
		up,
		changes: () => changes,
		ask: (request: TrustRequest) => askTrust(questions, request),
		/** The sheet as it was drawn: as it is now, unless given. */
		answer: (checked: readonly CheckedTrust[], drawn = up()!.review) => {
			sheet.answer(
				drawn.sheetId,
				drawn.entries.map(({ item }) => item.key),
				checked,
			);
		},
	};
}

describe("the question of trust", () => {
	it("asks on one sheet for everything that arrives while it is up, sharing a row asked twice", async () => {
		const { ask, up, answer, modals } = world();
		const first = ask(asks("Reviewer", [folder("/a"), folder("/b")]));
		const sheet = up()?.id;
		const second = ask(asks("Writer", [folder("/b"), folder("/c")]));
		expect(modals.openModals()).toHaveLength(1);
		expect(up()?.id).toBe(sheet);
		const entries = up()?.review.entries;
		expect(entries?.map((entry) => entry.item.folder)).toEqual([
			"/a",
			"/b",
			"/c",
		]);
		expect(entries?.[1]?.requesters).toEqual([
			{ kind: "agent", agentId: "id-Reviewer", name: "Reviewer" },
			{ kind: "agent", agentId: "id-Writer", name: "Writer" },
		]);
		answer([
			{ key: "folder\0local\0/b" },
			{ key: "folder\0local\0/c", parent: "/srv" },
		]);
		expect(await first).toEqual({ kind: "answered", answers: [NO, YES] });
		expect(await second).toEqual({
			kind: "answered",
			answers: [YES, { trusted: true, parent: "/srv" }],
		});
		expect(up()).toBeUndefined();
	});

	it("asks for a folder's settings as for an Agent's start, with no Agent waiting on it", async () => {
		const { ask, up, answer, questions } = world();
		const reply = ask({
			asker: { name: "the Editor", kind: "editor" },
			items: [folder("/a")],
		});
		expect(up()?.review.entries[0]?.requesters).toEqual([
			{ name: "the Editor", kind: "editor" },
		]);
		expect(questions.standing()[0]).toMatchObject({
			cliRefusal: expect.stringContaining("pane answer") as string,
			trust: { items: [{ folder: "/a" }] },
		});
		expect(trustAwaited(questions, anAgentId("the Editor"))).toBeUndefined();
		answer([{ key: "folder\0local\0/a" }]);
		expect(await reply).toEqual({ kind: "answered", answers: [YES] });
	});

	it("says on a shared row what each who waits would do there", () => {
		const { ask, up } = world();
		const building = (value: string) => ({
			purpose: "builds",
			reach: { says: "uses", facts: [{ label: "given", values: [value] }] },
		});
		void ask(asks("Reviewer", [folder("/a")]));
		const build = { ...folder("/a"), because: [building("privileged")] };
		const other = { ...folder("/a"), because: [building("a mount")] };
		const asker = { name: "a build", kind: "build" } as const;
		void ask({ asker, items: [build] });
		// The same thing done.
		void ask({ asker, items: [structuredClone(build)] });
		void ask({ asker, items: [other] });
		expect(up()?.review.entries).toEqual([
			{
				item: { ...build, because: [...build.because, ...other.because] },
				requesters: [
					{ kind: "agent", agentId: "id-Reviewer", name: "Reviewer" },
					asker,
				],
			},
		]);
	});

	it("stands in the register for each Agent that waits, which only the sheet answers", async () => {
		const { ask, answer, questions, changes } = world();
		const first = ask(asks("Reviewer", [folder("/a"), server("docs", false)]));
		const second = ask(asks("Writer", [folder("/a")]));
		expect(questions.standing()).toMatchObject([
			{
				who: { kind: "named", name: "Reviewer" },
				about: { kind: "agent", agentId: "id-Reviewer" },
				what: "フォルダ /a、MCP サーバー docs を信頼するか",
				cliRefusal: expect.stringContaining("質問「信頼を確認」") as string,
			},
			{
				who: { kind: "named", name: "Writer" },
				about: { kind: "agent", agentId: "id-Writer" },
			},
		]);
		expect(trustAwaited(questions, anAgentId("id-Writer"))).toBeDefined();
		expect(trustAwaited(questions, anAgentId("id-Another"))).toBeUndefined();
		expect(changes()).toBe(2);
		answer([]);
		await Promise.all([first, second]);
		expect(trustAwaited(questions, anAgentId("id-Writer"))).toBeUndefined();
		expect(questions.standing()).toEqual([]);
		expect(changes()).toBe(3);
	});

	it("is a no to every Agent when the person cancels, and a new sheet asks the next", async () => {
		const { ask, up, answer } = world();
		const waiting = [
			ask(asks("Reviewer", [folder("/a")])),
			ask(asks("Writer", [folder("/a")])),
		];
		const cancelled = up()!;
		answer([]);
		const no = { kind: "answered", answers: [NO] };
		expect(await Promise.all(waiting)).toEqual([no, no]);
		void ask(asks("Reviewer", [folder("/a")]));
		expect(up()?.id).not.toBe(cancelled.id);
		// The person's press on the first sheet, again.
		expect(() => {
			answer([], cancelled.review);
		}).toThrow(/not the one up/);
		expect(up()).toBeDefined();
	});

	it.each([
		["Trust selected", [{ key: "folder\0local\0/a" }], YES],
		["Cancel", [], NO],
	] as const)(
		"keeps asking what joined after the sheet the person answered was drawn (%s)",
		async (_press, checked, first) => {
			const { ask, up, answer, questions } = world();
			const seen = ask(asks("Reviewer", [folder("/a")]));
			const drawn = up()!;
			void ask(asks("Writer", [folder("/b")]));
			const partly = ask(asks("Tester", [folder("/a"), folder("/c")]));
			answer(checked, drawn.review);
			expect(await seen).toEqual({ kind: "answered", answers: [first] });
			expect(await partly).toEqual({
				kind: "answered",
				answers: [first, undefined],
			});
			expect(trustAwaited(questions, anAgentId("id-Writer"))).toBeDefined();
			expect(up()?.id).not.toBe(drawn.id);
			expect(up()?.review.entries.map(({ item }) => item.folder)).toEqual([
				"/b",
			]);
		},
	);

	it("is answered by nobody when the sheet is taken down under the person", async () => {
		const { ask, up, modals } = world();
		const waiting = [
			ask(asks("Reviewer", [folder("/a")])),
			ask(asks("Writer", [folder("/b")])),
		];
		modals.withdraw(up()!.id);
		const nobody = { kind: "unanswered", why: "withdrawn" };
		expect(await Promise.all(waiting)).toEqual([nobody, nobody]);
	});

	it("trusts nothing by its word alone, whoever gives it", async () => {
		const { ask, questions } = world();
		const waiting = ask(asks("Reviewer", [folder("/a")]));
		questions.answer(questions.standing()[0]!.id, { word: "trust" });
		expect(await waiting).toEqual({ kind: "answered", answers: [NO] });
	});

	it("refuses an answer to a sheet not up, or naming a row it does not have", () => {
		const { ask, sheet, up, answer } = world();
		void ask(asks("x", [folder("/a")]));
		expect(() => {
			sheet.answer("another", [], []);
		}).toThrow(/not the one up/);
		expect(() => {
			answer([{ key: "folder\0local\0/z" }]);
		}).toThrow(/no row/);
		expect(() => {
			answer([{ key: "folder\0local\0/a", parent: "/etc" }]);
		}).toThrow(/not a folder the row/);
		expect(up()).toBeDefined();
	});

	it("trusts no row that joined after the sheet the person answered was drawn", () => {
		const { ask, sheet, up } = world();
		void ask(asks("Reviewer", [folder("/a")]));
		const { sheetId, entries } = up()!.review;
		void ask(asks("Writer", [folder("/b")]));
		expect(() => {
			sheet.answer(
				sheetId,
				entries.map(({ item }) => item.key),
				[{ key: "folder\0local\0/b" }],
			);
		}).toThrow(/no row/);
		expect(up()).toBeDefined();
	});

	it("marks a shared server required when any Agent waiting on it cannot start without it", () => {
		const { ask, up } = world();
		void ask(asks("Claude", [server("docs", false)]));
		void ask(asks("Cursor", [server("docs", true)]));
		const entry = up()?.review.entries[0];
		expect(entry?.requesters.map(({ name }) => name)).toEqual([
			"Claude",
			"Cursor",
		]);
		expect(entry?.item).toMatchObject({ required: true });
	});

	it("takes down what only an Agent that was closed asked, and the sheet with its last row", async () => {
		const { ask, up } = world();
		const closed = new CancellationToken();
		const other = new CancellationToken();
		const gone = ask(asks("Reviewer", [folder("/a"), folder("/b")], closed));
		const stays = ask(asks("Writer", [folder("/b")], other));
		closed.cancel();
		expect(await gone).toEqual({ kind: "unanswered", why: "gone" });
		const entries = up()?.review.entries;
		expect(entries?.map((entry) => entry.item.folder)).toEqual(["/b"]);
		expect(entries?.[0]?.requesters.map(({ name }) => name)).toEqual([
			"Writer",
		]);
		other.cancel();
		expect(await stays).toEqual({ kind: "unanswered", why: "gone" });
		expect(up()).toBeUndefined();
	});
});
