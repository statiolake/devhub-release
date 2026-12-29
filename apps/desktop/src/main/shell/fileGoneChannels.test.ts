import { describe, expect, it } from "vitest";
import { checkLinkedFile } from "./fileGone.js";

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
		linkAt: () => ask(() => undefined),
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
					"/work/app/src/a.ts を確認できませんでした: the connection to build-box が応答しませんでした",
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
		).resolves.toMatchObject({ kind: "file", path: "/work/app/src/a.ts" });
		// And one truly not there is "not there", as before.
		await expect(
			checkLinkedFile(host, "/work/app/src/gone.ts", "x"),
		).resolves.toMatchObject({ kind: "absent" });
	});
});
