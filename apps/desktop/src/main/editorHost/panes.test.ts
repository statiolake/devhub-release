import { aWorkspaceId } from "../../model/ids.testKit.js";
import { describe, expect, it } from "vitest";
import type { EditorPaneAskWire } from "../../ipc/editor.js";
import { EditorPanes } from "./panes.js";

function panes() {
	const sent: [string, EditorPaneAskWire][] = [];
	const made = new EditorPanes((workspaceId, ask) => {
		sent.push([workspaceId, ask]);
	});
	return { made, sent };
}

describe("the tree's asks about an Editor page's windows", () => {
	it("holds an ask until the page takes it, then sends each at once", async () => {
		const { made, sent } = panes();
		const first = made.ask(aWorkspaceId("w1"), { kind: "open", buffer: 2 });
		expect(sent).toEqual([]);
		expect(made.asking(aWorkspaceId("w1"))).toBe(true);
		expect(made.asking(aWorkspaceId("w2"))).toBe(false);
		const held = made.take(aWorkspaceId("w1"));
		expect(held).toEqual([{ id: 1, kind: "open", buffer: 2 }]);
		const second = made.ask(aWorkspaceId("w1"), {
			kind: "close",
			windows: ["3"],
			force: false,
		});
		expect(sent).toEqual([
			["w1", { id: 2, kind: "close", windows: ["3"], force: false }],
		]);
		made.answer(aWorkspaceId("w1"), 1, { window: "4" });
		made.answer(aWorkspaceId("w1"), 2, { done: true });
		expect(await first).toEqual({ window: "4" });
		expect(await second).toEqual({ done: true });
		expect(made.asking(aWorkspaceId("w1"))).toBe(false);
	});

	it("asks a page made again what the one discarded did not answer", () => {
		const { made } = panes();
		made.take(aWorkspaceId("w1"));
		void made.ask(aWorkspaceId("w1"), { kind: "open" });
		made.pageRetired(aWorkspaceId("w1"));
		expect(made.take(aWorkspaceId("w1"))).toEqual([{ id: 1, kind: "open" }]);
	});

	it("fails what a page that went for good held, and forgets its windows", async () => {
		const { made } = panes();
		made.report(aWorkspaceId("w1"), [{ id: "1", label: "a", buffer: 1 }]);
		const asked = made.ask(aWorkspaceId("w1"), { kind: "open" });
		made.pageGone(aWorkspaceId("w1"));
		await expect(asked).rejects.toThrow(/went before it answered/u);
		expect(made.windows(aWorkspaceId("w1"))).toBeUndefined();
	});

	it("keeps what a discarded page last said of its windows", () => {
		const { made } = panes();
		made.report(aWorkspaceId("w1"), [{ id: "1", label: "a", buffer: 1 }]);
		made.pageRetired(aWorkspaceId("w1"));
		expect(made.windows(aWorkspaceId("w1"))).toEqual([
			{ id: "1", label: "a", buffer: 1 },
		]);
	});

	it("says an answer to no ask is the page's fault", () => {
		const { made } = panes();
		expect(() => made.answer(aWorkspaceId("w1"), 7, { done: true })).toThrow(
			/which it was not asked/u,
		);
	});
});
