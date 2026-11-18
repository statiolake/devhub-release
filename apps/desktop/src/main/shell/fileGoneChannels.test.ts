import { describe, expect, it, vi } from "vitest";
import { NeovimStartFailure } from "../editor/managedNeovim.js";
import { checkLinkedFile, openOnceMore } from "./fileGone.js";

/** A machine whose channel is dead until `alive` says otherwise. */
function machine(state: { alive: boolean; files: readonly string[] }) {
	const ask = <T>(answer: () => T): Promise<T> =>
		state.alive
			? Promise.resolve(answer())
			: Promise.reject(
					new Error(
						"Control socket connect(/tmp/devhub-ssh/host): No such file or directory",
					),
				);
	return {
		stat: (path: string) =>
			ask(() =>
				state.files.includes(path)
					? ("file" as const)
					: state.files.some((file) =>
								file.startsWith(`${path === "/" ? "" : path}/`),
						  )
						? ("directory" as const)
						: ("absent" as const),
			),
		realpath: (path: string) => ask(() => path),
	};
}

describe("a linked file's check, over a channel that went stale", () => {
	it("says the channel did not answer — never 'not found' — and finds the file once it is back", async () => {
		const state = { alive: false, files: ["/work/app/src/a.ts"] };
		const host = machine(state);
		const failed = await checkLinkedFile(
			host,
			"/work/app/src/a.ts",
			"the connection to build-box",
		).catch((error: unknown) => error);
		expect(failed).toMatchObject({
			wire: {
				code: "workspace_unavailable",
				summary:
					"Could not check /work/app/src/a.ts: the connection to build-box did not answer",
			},
		});
		// Even its errno-like words (an ssh socket's "No such file") are not the file's.
		expect(JSON.stringify(failed)).not.toContain("file_not_found");
		state.alive = true;
		await expect(
			checkLinkedFile(
				host,
				"/work/app/src/a.ts",
				"the connection to build-box",
			),
		).resolves.toMatchObject({ exists: true, path: "/work/app/src/a.ts" });
		// And one truly not there is "not there", as before.
		await expect(
			checkLinkedFile(host, "/work/app/src/gone.ts", "x"),
		).resolves.toMatchObject({ exists: false });
	});
});

describe("an open in the editor, over a stale connection", () => {
	it("tries once more, and the second open — the editor reached again — succeeds", async () => {
		const open = vi
			.fn<() => Promise<string>>()
			.mockRejectedValueOnce(new Error("the connection to Neovim closed"))
			.mockResolvedValueOnce("opened");
		const log = vi.fn();
		await expect(
			openOnceMore(
				open,
				"/work/app/src/a.ts",
				"DevHub's Neovim for /work/app",
				log,
			),
		).resolves.toBe("opened");
		expect(open).toHaveBeenCalledTimes(2);
		expect(log).toHaveBeenCalledWith(
			expect.stringContaining("trying once more"),
		);
	});

	it("says the editor's failure as the editor's — the file is there — when the second fails too", async () => {
		const open = vi
			.fn<() => Promise<void>>()
			.mockRejectedValue(
				new Error("the connection to Neovim is closed (nvim_exec_lua)"),
			);
		const failed = await openOnceMore(
			open,
			"/work/app/src/a.ts",
			"DevHub's Neovim for /work/app",
			() => undefined,
		).catch((error: unknown) => error);
		expect(failed).toMatchObject({
			wire: {
				code: "editor_unavailable",
				summary:
					"/work/app/src/a.ts is there, but DevHub's Neovim for /work/app could not open it",
			},
		});
	});

	it("lets a Neovim that could not start say so itself, without a second try", async () => {
		const start = new NeovimStartFailure(
			"its config failed",
			"設定",
			undefined,
			undefined,
		);
		const open = vi.fn<() => Promise<void>>().mockRejectedValue(start);
		await expect(openOnceMore(open, "/a", "x", () => undefined)).rejects.toBe(
			start,
		);
		expect(open).toHaveBeenCalledTimes(1);
	});
});
