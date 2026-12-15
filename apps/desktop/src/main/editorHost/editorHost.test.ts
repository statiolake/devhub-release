import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { CHANNELS } from "../../ipc/contract.js";
import type { Notice } from "../shell/noticeBoard.js";
import {
	EditorHost,
	editorNotice,
	type EditorHostPorts,
} from "./editorHost.js";

/**
 * An Editor region of the window's document (`RegionInstance`), as far as
 * its notices go: what main sends it, and its going.
 */
class FakePage {
	readonly sent: [string, unknown][] = [];
	readonly workspaceId = "w1";
	destroyed = false;
	readonly #gone: (() => void)[] = [];
	constructor(readonly id: number) {}
	isDestroyed(): boolean {
		return this.destroyed;
	}
	send(channel: string, value: unknown): void {
		this.sent.push([channel, value]);
	}
	once(event: string, listener: () => void): void {
		if (event === "destroyed") this.#gone.push(listener);
	}
	destroy(): void {
		this.destroyed = true;
		for (const listener of this.#gone.splice(0)) listener();
	}
}

function host(...pages: FakePage[]) {
	const reported: Notice[] = [];
	const resolved: string[] = [];
	const ports = {
		userData: mkdtempSync(join(tmpdir(), "devhub-editor-host-")),
		workspace: () => ({
			root: "/work",
			machine: "local",
			runtime: { cadence: { repositoryPollMs: 1000 } },
		}),
		instance: (id: unknown) => {
			const page = pages.find((one) => one.id === id);
			if (page === undefined) throw new Error(`no Editor ${String(id)}`);
			return page;
		},
		report: (notice: Notice) => {
			reported.push(notice);
			return reported.length;
		},
		resolve: (key: string) => {
			resolved.push(key);
		},
	} as unknown as EditorHostPorts;
	const listeners = new Map<
		string,
		(event: unknown, ...args: unknown[]) => void
	>();
	new EditorHost(ports).install(
		() => undefined,
		(channel, listener) => {
			listeners.set(
				channel,
				listener as (event: unknown, ...args: unknown[]) => void,
			);
		},
	);
	// The window's document says it, naming the Editor it is about.
	const say = (page: FakePage, channel: string, value: unknown) => {
		const listener = listeners.get(channel);
		if (listener === undefined) throw new Error(`no listener on ${channel}`);
		listener({ sender: {} }, page.id, value);
	};
	return { reported, resolved, say };
}

describe("the Editor page's notices in main", () => {
	it("raises a page's fact under a key of its own, runs a button back in the page, resolves it", () => {
		const page = new FakePage(7);
		const { reported, resolved, say } = host(page);
		say(page, CHANNELS.editorNotice, {
			key: "conflict:1",
			summary: "a.txt がディスク上で変更されました",
			actions: ["再読み込み", "上書き保存"],
			handle: "conflict:1",
		});
		expect(reported).toHaveLength(1);
		expect(reported[0]?.key).toBe("editor:7:conflict:1");
		expect(reported[0]?.actions?.map((one) => one.label)).toEqual([
			"再読み込み",
			"上書き保存",
		]);
		reported[0]?.actions?.[1]?.run();
		expect(page.sent).toEqual([
			[CHANNELS.editorNoticeAction, { handle: "conflict:1", index: 1 }],
		]);
		say(page, CHANNELS.resolveEditorNotice, "conflict:1");
		say(page, CHANNELS.resolveEditorNotice, "conflict:1");
		expect(resolved).toEqual(["editor:7:conflict:1"]);
	});

	it("an event has no key; a page that goes takes its facts with it", () => {
		const page = new FakePage(8);
		const { reported, resolved, say } = host(page);
		say(page, CHANNELS.editorNotice, { summary: "b.txt はありません" });
		expect(reported[0]).toEqual({ summary: "b.txt はありません" });
		say(page, CHANNELS.editorNotice, {
			key: "gone:2",
			summary: "c.txt はディスク上から削除されました",
		});
		page.destroy();
		expect(resolved).toEqual(["editor:8:gone:2"]);
	});

	it("a shared fact is one notice for every page, held while any page says it", () => {
		const one = new FakePage(3);
		const two = new FakePage(4);
		const { reported, resolved, say } = host(one, two);
		const problems = {
			key: "keybindings",
			shared: true,
			summary: "Editor のキーバインドのうち 1 件を使えません",
		};
		say(one, CHANNELS.editorNotice, problems);
		say(two, CHANNELS.editorNotice, problems);
		expect(reported.map((notice) => notice.key)).toEqual([
			"editor:keybindings",
			"editor:keybindings",
		]);
		// One page lets go: the other still says it.
		say(one, CHANNELS.resolveEditorNotice, "keybindings");
		expect(resolved).toEqual([]);
		expect(reported.at(-1)?.key).toBe("editor:keybindings");
		// The last that says it goes: it no longer holds.
		two.destroy();
		expect(resolved).toEqual(["editor:keybindings"]);
		// A page's own fact of the same name stays the page's.
		say(one, CHANNELS.editorNotice, { key: "keybindings", summary: "x" });
		expect(reported.at(-1)?.key).toBe("editor:3:keybindings");
		expect(() => editorNotice({ summary: "x", shared: true })).toThrow();
	});

	it("refuses what is not a notice, and buttons with no handle", () => {
		expect(() => editorNotice({})).toThrow();
		expect(() => editorNotice({ summary: "x", actions: ["a"] })).toThrow();
		expect(editorNotice({ summary: "x", detail: "y" })).toEqual({
			summary: "x",
			detail: "y",
		});
		// An info notice (an answer asked for) keeps its level; no other is one.
		expect(editorNotice({ summary: "全 3 行", level: "info" })).toEqual({
			summary: "全 3 行",
			level: "info",
		});
		expect(() => editorNotice({ summary: "x", level: "loud" })).toThrow();
	});
});
