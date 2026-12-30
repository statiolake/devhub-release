import { ok } from "../../model/result.js";
import { aWorkspaceId } from "../../model/ids.testKit.js";
import { loneFolder, anUntrustedFolder } from "../../model/trust.testKit.js";
import { describe, expect, it, vi } from "vitest";
import type { UntrustedFolder } from "../../model/trust.js";
import { askFolderTrust } from "./workspaceSettingsWiring.js";

const waits = (folder: string, own: boolean): UntrustedFolder =>
	anUntrustedFolder({
		workspace: aWorkspaceId("w1"),
		folder,
		own,
		files: [],
		servers: ["gopls"],
		trust: ok({ unit: loneFolder(folder), realFolder: folder }),
	});

describe("the question a press on 未信頼 asks", () => {
	it("is of the folder that waits, and of no other a page names", async () => {
		const askFolder = vi.fn(() => Promise.resolve());
		const ask = (folder: string | null) =>
			askFolderTrust(
				{
					untrusted: () => [
						waits("/home/user/app", true),
						waits("/home/user/lib", false),
					],
				},
				{ askFolder },
				aWorkspaceId("w1"),
				folder,
			);
		await ask(null);
		await ask("/home/user/lib");
		await ask("/home/user/elsewhere");
		expect(askFolder.mock.calls.map((call: unknown[]) => call[1])).toEqual([
			"/home/user/app",
			"/home/user/lib",
		]);
	});
});
