import { refused } from "../../model/result.js";
import { aWorkspaceId } from "../../model/ids.testKit.js";
import { anUntrustedFolder } from "../../model/trust.testKit.js";
import { describe, expect, it, vi } from "vitest";
import type { UntrustedFolder } from "../../model/trust.js";
import { quietNotices } from "./notices.testKit.js";
import { UntrustedFolders } from "./untrustedFolders.js";

const untrusted = (...files: string[]): UntrustedFolder =>
	anUntrustedFolder({
		workspace: aWorkspaceId("w1"),
		folder: "/home/user/api",
		own: true,
		files,
		trust: refused("git が見つかりません"),
	});

function setup() {
	const notices = quietNotices();
	const open = new Map([["w1", "/home/user/api"]]);
	const inView = new Set<string>();
	const ask = vi.fn(() => Promise.resolve());
	const folders = new UntrustedFolders({
		notices,
		placeOf: (id) => open.get(id),
		editorInView: (id) => inView.has(id),
		ask,
	});
	return {
		folders,
		notices,
		open,
		inView,
		ask,
		toasts: () => notices.board.toasts(),
	};
}

describe("a folder whose own settings files are not read", () => {
	it("is said once an Editor of it is in view, with both answers", () => {
		const { folders, inView, toasts, notices, ask } = setup();
		folders.changed(aWorkspaceId("w1"), untrusted(".vscode/settings.json"));
		expect(notices.board.history()).toEqual([]);
		inView.add("w1");
		folders.viewMoved();
		expect(toasts()).toHaveLength(1);
		const [toast] = toasts();
		const answers = toast!.actions!.slice(-2).map((one) => one.label);
		expect(answers).toEqual(["今はしない", "信頼を確認…"]);
		const press = (label: string) =>
			notices.board.act(
				toast!.id,
				toast!.actions!.findIndex((one) => one.label === label),
			);
		press("信頼を確認…");
		expect(ask).toHaveBeenCalledExactlyOnceWith("w1");
		press("今はしない");
		expect(toasts()).toEqual([]);
		folders.viewMoved();
		expect(toasts()).toEqual([]);
	});

	it("is no news when the folder is opened again, and is when other files are not read", () => {
		const { folders, inView, open, toasts } = setup();
		inView.add("w1");
		folders.changed(aWorkspaceId("w1"), untrusted(".vscode/settings.json"));
		open.clear();
		folders.changed(aWorkspaceId("w1"), undefined);
		expect(toasts()).toEqual([]);
		open.set("w1", "/home/user/api");
		folders.changed(aWorkspaceId("w1"), untrusted(".vscode/settings.json"));
		expect(toasts()).toEqual([]);
		folders.changed(
			aWorkspaceId("w1"),
			untrusted(".vscode/settings.json", ".devhub/editor-settings.toml"),
		);
		expect(toasts()).toHaveLength(1);
	});

	it("says one more server that waits in the note it has, telling nobody again", () => {
		const { folders, inView, toasts, notices } = setup();
		inView.add("w1");
		const waiting = (...servers: string[]) => ({
			...untrusted(".vscode/settings.json"),
			servers,
		});
		folders.changed(aWorkspaceId("w1"), waiting("gopls"));
		const [toast] = toasts();
		expect(toast?.summary).toBe(
			"api では、言語サーバー gopls を起動していません。フォルダの .vscode/settings.json を読んでいません。",
		);
		notices.board.act(
			toast!.id,
			toast!.actions!.findIndex((one) => one.label === "今はしない"),
		);
		folders.changed(aWorkspaceId("w1"), waiting("gopls", "taplo"));
		expect(toasts()).toEqual([]);
		expect(notices.board.history().map((one) => one.summary)).toEqual([
			"api では、言語サーバー gopls、taplo を起動していません。フォルダの .vscode/settings.json を読んでいません。",
		]);
	});

	it("is not said of a folder with no settings of its own, whose servers alone wait", () => {
		const { folders, inView, toasts } = setup();
		inView.add("w1");
		folders.changed(aWorkspaceId("w1"), { ...untrusted(), servers: ["gopls"] });
		expect(toasts()).toEqual([]);
	});

	it("is said again once it was trusted and is not any more", () => {
		const { folders, inView, toasts } = setup();
		inView.add("w1");
		folders.changed(aWorkspaceId("w1"), untrusted(".vscode/settings.json"));
		folders.changed(aWorkspaceId("w1"), undefined);
		expect(toasts()).toEqual([]);
		folders.changed(aWorkspaceId("w1"), untrusted(".vscode/settings.json"));
		expect(toasts()).toHaveLength(1);
	});
});
