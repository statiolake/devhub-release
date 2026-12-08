/**
 * `[extensions."o/r"] page`: an `always` page's tab is in every
 * Workspace's right area; an `on_demand` one's only once `show_page:`
 * opened it there, closable, until `close_page:` closes it. Its methods are
 * called on an object holding only what they read: the whole controller
 * needs Electron.
 */

import { describe, expect, it } from "vitest";
import type { SidePageWire } from "../../ipc/contract.js";

const { AppController } = await import("./appController.js");

function extension(repository: string, title: string) {
	return {
		repository,
		manifest: { title, page: { title, placement: "side" } },
	};
}

function controller(presence: Record<string, "always" | "on_demand">) {
	const published: string[] = [];
	const shown: [string, string][] = [];
	const sides: [string, string][] = [];
	const extensions = [
		extension("me/always", "Always"),
		extension("me/lazy", "Lazy"),
	];
	let front: { workspaceId: string; tab: string } | undefined;
	const app = Object.assign(Object.create(AppController.prototype), {
		sidePageExtensionsValue: extensions,
		pageExtensionsValue: extensions,
		settings: {
			config: {
				extensions: Object.fromEntries(
					Object.entries(presence).map(([repository, page]) => [
						repository,
						{ version: "v1", enabled: true, secrets: {}, hosts: {}, page },
					]),
				),
			},
		},
		openedPages: new Map<string, Set<string>>(),
		browsers: { publish: (id: string) => published.push(id) },
		coordinator: {
			model: {
				visibleSide: () => front,
				sideFocus: true,
			},
		},
		showWorkspacePage: (workspaceId: string, tab: string) => {
			shown.push([workspaceId, tab]);
			front = { workspaceId, tab };
			return Promise.resolve();
		},
		showSideArea: (workspaceId: string, tab: string) => {
			sides.push([workspaceId, tab]);
			front = { workspaceId, tab };
		},
	}) as {
		sidePages(workspaceId: string): readonly SidePageWire[];
		pageShown(workspaceId: string, repository: string): Promise<void>;
		closePage(workspaceId: string, repository: string): void;
	};
	return { app, published, shown, sides };
}

const tabs = (pages: readonly SidePageWire[]) =>
	pages.map((page) => [page.repository, page.closable]);

describe("a page's presence", () => {
	it("is always there by default, with no close", () => {
		const { app } = controller({});
		expect(tabs(app.sidePages("w1"))).toEqual([
			["me/always", false],
			["me/lazy", false],
		]);
	});

	it("on_demand: no tab until its command opens it in that Workspace, then a closable one until closed", async () => {
		const { app, published, shown, sides } = controller({
			"me/lazy": "on_demand",
		});
		expect(tabs(app.sidePages("w1"))).toEqual([["me/always", false]]);
		await app.pageShown("w1", "me/lazy");
		expect(shown).toEqual([["w1", "page:me/lazy"]]);
		expect(published).toEqual(["w1"]);
		expect(tabs(app.sidePages("w1"))).toEqual([
			["me/always", false],
			["me/lazy", true],
		]);
		// Another Workspace's area has not opened it.
		expect(tabs(app.sidePages("w2"))).toEqual([["me/always", false]]);
		app.closePage("w1", "me/lazy");
		expect(tabs(app.sidePages("w1"))).toEqual([["me/always", false]]);
		// It was in front: the area goes to its terminal.
		expect(sides).toEqual([["w1", "terminal"]]);
		expect(published).toEqual(["w1", "w1"]);
	});

	it("refuses to close an always page, or one not open, saying why", () => {
		const { app } = controller({ "me/lazy": "on_demand" });
		expect(() => app.closePage("w1", "me/always")).toThrow(
			'Always is always in the right area (page = "always"); set [extensions."me/always"] page = "on_demand" to close it',
		);
		expect(() => app.closePage("w1", "me/lazy")).toThrow(
			"Lazy is not open in this Workspace",
		);
		expect(() => app.closePage("w1", "me/none")).toThrow(
			/me\/none has no right-area page to close/u,
		);
	});
});
