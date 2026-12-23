import { aWorkspaceId } from "../../model/ids.testKit.js";
import { describe, expect, it } from "vitest";
import { RegionGone, RegionInstances } from "./regionInstances.js";
import type { DocumentOutbox } from "./documentOutbox.js";
import { fakeOf } from "../../model/fake.testKit.js";

describe("a region a request names", () => {
	const contents = () => undefined;

	it("is its instance while main keeps it", () => {
		const regions = new RegionInstances(contents);
		regions.sync("pageHost", [aWorkspaceId("w1")]);
		const side = regions.of("pageHost", aWorkspaceId("w1"))!;
		expect(regions.get(side.id, "pageHost")).toBe(side);
	});

	it("is gone, not unknown, once main ended it: its Workspace closed, or the document started over", () => {
		const regions = new RegionInstances(contents);
		regions.sync("pageHost", [aWorkspaceId("w1"), aWorkspaceId("w2")]);
		regions.sync("editor", [aWorkspaceId("w1")]);
		const closed = regions.of("pageHost", aWorkspaceId("w2"))!.id;
		regions.sync("pageHost", [aWorkspaceId("w1")]);
		expect(() => regions.get(closed, "pageHost")).toThrow(RegionGone);
		const before = regions.of("pageHost", aWorkspaceId("w1"))!.id;
		const editor = regions.of("editor", aWorkspaceId("w1"))!.id;
		regions.restart();
		expect(() => regions.get(before, "pageHost")).toThrow(RegionGone);
		expect(() => regions.get(editor, "editor")).toThrow(RegionGone);
		// The same Workspaces, by new instances.
		expect(regions.of("pageHost", aWorkspaceId("w1"))!.id).not.toBe(before);
		expect(
			regions.get(regions.of("pageHost", aWorkspaceId("w1"))!.id, "pageHost")
				.workspaceId,
		).toBe("w1");
	});

	it("is a bug when main never made it, or made it of another kind", () => {
		const regions = new RegionInstances(contents);
		regions.sync("editor", [aWorkspaceId("w1")]);
		const editor = regions.of("editor", aWorkspaceId("w1"))!.id;
		for (const [id, kind] of [
			[17, "pageHost"],
			["17", "pageHost"],
			[editor, "pageHost"],
		] as const) {
			let thrown: unknown;
			try {
				regions.get(id, kind);
			} catch (error) {
				thrown = error;
			}
			expect(thrown).toBeInstanceOf(Error);
			expect(thrown).not.toBeInstanceOf(RegionGone);
			expect(String(thrown)).toMatch(/there is no pageHost region/u);
		}
	});

	it("is not sent to once ended: a push to a gone region is dropped", () => {
		const sent: unknown[] = [];
		const regions = new RegionInstances(() =>
			fakeOf<DocumentOutbox>("DocumentOutbox", {
				isDestroyed: () => false,
				send: (...args: unknown[]) => sent.push(args),
			}),
		);
		regions.sync("pageHost", [aWorkspaceId("w1")]);
		const side = regions.of("pageHost", aWorkspaceId("w1"))!;
		side.send("x", 1);
		regions.sync("pageHost", []);
		side.send("x", 2);
		expect(sent).toEqual([["x", side.id, 1]]);
	});
});
