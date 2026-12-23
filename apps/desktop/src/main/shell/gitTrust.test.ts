import { describe, expect, it, vi } from "vitest";
import { fakeOf } from "../../model/fake.testKit.js";
import type { FolderTrust } from "../trust/folderTrust.js";
import type { Runtime } from "../runtime/runtime.js";
import type { BoardNotice } from "./noticeBoard.js";
import { GitTrusts } from "./gitTrust.js";
import { THIS_MACHINE } from "../../model/machineId.js";

const machine = fakeOf<Runtime>("Runtime", { id: "local", names: {} });

function setup() {
	let trusted = false;
	let fails = false;
	let now = 0;
	const asked: string[] = [];
	const put: string[] = [];
	const shown = new Map<string, BoardNotice>();
	const listeners: (() => void)[] = [];
	const trust: Pick<FolderTrust, "trustOf" | "askFolder" | "onChanged"> = {
		trustOf: (_runtime, id, path) => {
			asked.push(path);
			return fails
				? Promise.reject(new Error("no git"))
				: Promise.resolve({
						unit: {
							kind: "folder",
							machine: id,
							path,
							reason: "not-a-repository",
						},
						realFolder: path,
						trusted,
					});
		},
		askFolder: (_of, folder) => {
			put.push(folder);
			return Promise.resolve();
		},
		onChanged: (listener) => {
			listeners.push(listener);
			return () => undefined;
		},
	};
	const trusts = new GitTrusts({
		trust,
		notices: {
			report: (notice) => {
				shown.set(notice.key!, notice);
				return shown.size;
			},
			resolve: (key) => {
				shown.delete(key);
			},
		},
		now: () => now,
	});
	const git = trusts.on(machine);
	return {
		git,
		trusts,
		change: () => {
			for (const listener of listeners) listener();
		},
		asked,
		put,
		shown,
		later: (ms: number) => {
			now += ms;
		},
		fail: (to: boolean) => {
			fails = to;
		},
		grant: () => {
			trusted = true;
			for (const listener of listeners) listener();
		},
	};
}

describe("what DevHub's git knows of trust", () => {
	it("asks once for the many gits of a minute, and again as trust changes", async () => {
		const { git, asked, grant } = setup();
		expect(await git.trusted("/w")).toBe(false);
		expect(await git.trusted("/w")).toBe(false);
		expect(asked).toEqual(["/w"]);
		grant();
		expect(await git.trusted("/w")).toBe(true);
	});

	it("asks again in time: another repository may be there", async () => {
		const { git, asked, later } = setup();
		await git.trusted("/w");
		later(10 * 60_000);
		await git.trusted("/w");
		expect(asked).toHaveLength(2);
	});

	it("what cannot be told is not trusted, and is asked again", async () => {
		const { git, asked, fail } = setup();
		fail(true);
		expect(await git.trusted("/w")).toBe(false);
		fail(false);
		await git.trusted("/w");
		expect(asked).toHaveLength(2);
	});

	it("says once what was not used, asks where the person wants it, and is gone when trusted", async () => {
		const { git, shown, put, grant } = setup();
		git.held("/w", ["filter.f.clean"]);
		git.held("/w", ["filter.f.clean", "hooks/post-checkout"]);
		git.held("/w", ["filter.f.clean"]);
		expect(shown.size).toBe(1);
		const [notice] = [...shown.values()];
		expect(notice!.detail).toContain("filter.f.clean、hooks/post-checkout");
		await notice!.actions!.at(-1)!.run();
		expect(put).toEqual(["/w"]);
		grant();
		await vi.waitFor(() => {
			expect(shown.size).toBe(0);
		});
	});

	it("lists each folder with what was not used, for as long as nobody trusts it", async () => {
		const { git, trusts, change, grant } = setup();
		const changed = vi.fn();
		trusts.onChanged(changed);
		git.held("/w", ["filter.f.clean"]);
		git.held("/w", ["hooks/post-checkout"]);
		const listed = [
			{
				machine: THIS_MACHINE,
				folder: "/w",
				programs: ["filter.f.clean", "hooks/post-checkout"],
			},
		];
		expect(trusts.list()).toEqual(listed);
		expect(changed).toHaveBeenCalledTimes(2);
		// Another folder is trusted: this one stands.
		change();
		await git.trusted("/w");
		expect(trusts.list()).toEqual(listed);
		grant();
		await vi.waitFor(() => {
			expect(trusts.list()).toEqual([]);
		});
		expect(changed).toHaveBeenCalledTimes(3);
	});

	it("says why it cannot ask where whether it is trusted cannot be told", async () => {
		const { git, trusts, put, fail } = setup();
		git.held("/w", ["filter.f.clean"]);
		fail(true);
		await expect(trusts.ask(THIS_MACHINE, "/w")).rejects.toThrow(
			"/w を信頼しているかどうかを判断できない",
		);
		expect(put).toEqual([]);
	});
});
