import type { Workspace } from "../../model/workspace.js";
import { aWorkspaceId } from "../../model/ids.testKit.js";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { EDITOR_CALLS } from "../../ipc/editor.js";
import { machineFile } from "../../model/workspaceFile.js";
import { LocalRuntime } from "../runtime/local.js";
import type { BoardNotice } from "../shell/noticeBoard.js";
import { RegionInstance } from "../shell/regionInstances.js";
import { EditorHost, type EditorHostPorts } from "./editorHost.js";
import { fakeOf } from "../../model/fake.testKit.js";
import { EDITOR_FILE_CALLS } from "../../ipc/editorFiles.js";
import { THIS_MACHINE, machineOfHost } from "../../model/machineId.js";

vi.mock("../electron.js", () => ({ electron: {} }));

/** An Editor of the window's document, and what main sends it. */
function editorPage(id: number) {
	const sent: [string, unknown][] = [];
	const page = new RegionInstance(id, "editor", aWorkspaceId("w1"), () => ({
		isDestroyed: () => false,
		postMessage: () => undefined,
		state: () => undefined,
		send: (channel: string, _to: unknown, value: unknown) => {
			sent.push([channel, value]);
		},
	}));
	return { page, sent };
}

function host(...pages: RegionInstance[]) {
	const reported: BoardNotice[] = [];
	const touched: string[] = [];
	const resolved: string[] = [];
	let unsavedTold = 0;
	const machine = new LocalRuntime();
	const root = mkdtempSync(join(tmpdir(), "devhub-editor-root-"));
	const ports = fakeOf<EditorHostPorts>("EditorHostPorts", {
		runtime: () => machine,
		toolchain: () => Promise.resolve(machine),
		userData: mkdtempSync(join(tmpdir(), "devhub-editor-host-")),
		workspace: () =>
			fakeOf<Workspace>("Workspace", {
				root,
				machine: "local",
				container: undefined,
			}),
		git: {
			follow: () => () => undefined,
			touched: (workspaceId: string) => {
				touched.push(workspaceId);
			},
			arrived: () => undefined,
			base: () => Promise.reject(new Error("not asked here")),
		},
		instance: (id: unknown) => {
			const page = pages.find((one) => one.id === id);
			if (page === undefined) throw new Error(`no Editor ${String(id)}`);
			return page;
		},
		report: (notice: BoardNotice) => {
			reported.push(notice);
			return reported.length;
		},
		resolve: (key: string) => {
			resolved.push(key);
		},
		unsavedChanged: () => {
			unsavedTold += 1;
		},
	});
	const listeners = new Map<
		string,
		(event: unknown, ...args: unknown[]) => void
	>();
	const handlers = new Map<
		string,
		(event: unknown, ...args: unknown[]) => unknown
	>();
	const editors = new EditorHost(ports);
	editors.install(
		fakeOf("PageIpc", {
			handle: (channel: string, handler: never) => {
				handlers.set(channel, handler);
			},
			on: (channel: string, listener: never) => {
				listeners.set(channel, listener);
			},
		}),
		() => undefined,
	);
	// The window's document says it, naming the Editor it is about.
	const say = (page: RegionInstance, channel: string, value: unknown) => {
		const listener = listeners.get(channel);
		if (listener === undefined) throw new Error(`no listener on ${channel}`);
		listener({ sender: {} }, page.id, value);
	};
	const ask = (page: RegionInstance, channel: string, ...args: unknown[]) => {
		const handler = handlers.get(channel);
		if (handler === undefined) throw new Error(`no handler on ${channel}`);
		return handler({ sender: {} }, page.id, ...args);
	};
	return {
		editors,
		reported,
		resolved,
		touched,
		unsavedTold: () => unsavedTold,
		say,
		ask,
	};
}

describe("the Editor page's shell in main", () => {
	it("takes the names `%` stands for as the page sends them (`expandShellPercent`)", async () => {
		const { page } = editorPage(1);
		const { ask } = host(page);
		expect(
			await ask(page, EDITOR_CALLS.runShell.channel, 1, [
				{
					command: `printf '[%s]' "\${devhub_path_1}" "\${devhub_path_2}"`,
					paths: ["$(exit 3) a.ts", "/w/b.ts"],
				},
			]),
		).toEqual({
			results: [{ output: "[$(exit 3) a.ts][/w/b.ts]", code: 0, signal: null }],
		});
	});
});

describe("a command that waits for a file", () => {
	it("is told on the machine it runs on, whatever Workspace has the file", async () => {
		const { page } = editorPage(1);
		const { editors, say } = host(page);
		const directory = join(
			mkdtempSync(join(tmpdir(), "devhub-editor-wait-")),
			"devhub-wait-abc",
		);
		mkdirSync(directory);
		const marker = join(directory, "marker");
		writeFileSync(marker, "");
		const open = { path: "/w/a.md", wait: true };
		const other = join(directory, "other");
		writeFileSync(other, "");
		// `ssh:-` is no host there can be: its wait cannot be ended, which keeps
		// no other from its end, and nothing here is removed for it.
		const said = vi.spyOn(console, "error").mockReturnValue(undefined);
		editors.open("w1", open, { marker: other, machine: machineOfHost("-") });
		editors.open("w1", open, { marker, machine: THIS_MACHINE });
		say(page, EDITOR_CALLS.tellEditorClosed.channel, "/w/a.md");
		await vi.waitFor(() => {
			expect(existsSync(marker)).toBe(false);
		});
		expect(existsSync(other)).toBe(true);
		expect(said).toHaveBeenCalledTimes(1);
		said.mockRestore();
	});
});

describe("what a Workspace's Editor holds unsaved", () => {
	const backup = (path?: string) => ({
		number: path === undefined ? 2 : 1,
		kind: path === undefined ? "untitled" : "file",
		...(path === undefined ? {} : { file: machineFile(path) }),
		chunks: ["typed"],
		base: null,
		bom: false,
		encoding: "utf-8",
		cursor: { lineNumber: 1, column: 1 },
	});

	it("is what its page says, each change told", () => {
		const { page } = editorPage(1);
		const { editors, say, unsavedTold } = host(page);
		say(page, EDITOR_CALLS.backupEditorBuffer.channel, backup("/w/a.md"));
		say(page, EDITOR_CALLS.tellEditorModified.channel, ["b.md"]);
		expect(editors.unsaved("w1")).toEqual(["b.md"]);
		say(page, EDITOR_CALLS.tellEditorModified.channel, []);
		expect(editors.unsaved("w1")).toEqual([]);
		expect(unsavedTold()).toBe(2);
	});

	it("is what hot exit keeps while no page has said it, and goes with a close", () => {
		const { page } = editorPage(1);
		const { editors, say } = host(page);
		say(page, EDITOR_CALLS.backupEditorBuffer.channel, backup("/w/a.md"));
		say(page, EDITOR_CALLS.backupEditorBuffer.channel, backup());
		expect(editors.unsaved("w1")).toEqual(["/w/a.md", "[無名]"]);
		editors.workspaceClosed("w1");
		expect(editors.unsaved("w1")).toEqual([]);
	});
});

describe("a file an Editor saves", () => {
	it("is told to who listens, once it is written", async () => {
		const { page } = editorPage(1);
		const { editors, ask, touched } = host(page);
		const heard: string[][] = [];
		editors.onFileChanged((...said) => heard.push(said));
		const path = join(mkdtempSync(join(tmpdir(), "devhub-saved-")), "a.toml");
		const write = (hash: string | null, text: string) =>
			ask(page, EDITOR_FILE_CALLS.writeEditorFile.channel, {
				file: { on: "machine", path },
				text,
				encoding: "utf-8",
				bom: false,
				hash,
				force: false,
			});
		expect(await write(null, "a = 1\n")).toMatchObject({ kind: "written" });
		expect(heard).toEqual([[page.workspaceId, path]]);
		// What git says of the checkout may be another now.
		expect(touched).toEqual([page.workspaceId]);
		// Refused: the file is there, and is not what was read.
		expect(await write("0".repeat(64), "a = 2\n")).toEqual({ kind: "changed" });
		expect(heard).toHaveLength(1);
	});
});

describe("the Editor page's notices in main", () => {
	it("an event has no key; its buttons run back in the page that said it", () => {
		const { page, sent } = editorPage(8);
		const { reported, say } = host(page);
		say(page, EDITOR_CALLS.reportEditorNotice.channel, {
			summary: "b.txt はありません",
		});
		expect(reported[0]).toEqual({ summary: "b.txt はありません" });
		say(page, EDITOR_CALLS.reportEditorNotice.channel, {
			summary: "c.txt は既にあります",
			actions: [{ label: "上書き" }],
			handle: "event:1",
		});
		reported[1]?.actions?.[0]?.run();
		expect(sent).toEqual([
			[
				EDITOR_CALLS.onEditorNoticeAction.channel,
				{ handle: "event:1", index: 0 },
			],
		]);
	});

	it("a fact is the document's: one notice for every page, held while any page says it", () => {
		const { page: one } = editorPage(3);
		const { page: two } = editorPage(4);
		const { reported, resolved, say } = host(one, two);
		const problems = {
			key: "keybindings",
			summary: "Editor のキーバインドのうち 1 件を使えません",
		};
		say(one, EDITOR_CALLS.reportEditorNotice.channel, problems);
		say(two, EDITOR_CALLS.reportEditorNotice.channel, problems);
		expect(reported.map((notice) => notice.key)).toEqual([
			"editor:keybindings",
			"editor:keybindings",
		]);
		// One page lets go: the other still says it.
		say(one, EDITOR_CALLS.resolveEditorNotice.channel, "keybindings");
		say(one, EDITOR_CALLS.resolveEditorNotice.channel, "keybindings");
		expect(resolved).toEqual([]);
		expect(reported.at(-1)?.key).toBe("editor:keybindings");
		// The last that says it goes: it no longer holds.
		two.end();
		expect(resolved).toEqual(["editor:keybindings"]);
	});
});
