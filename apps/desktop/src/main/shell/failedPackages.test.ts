import { aWorkspaceId } from "../../model/ids.testKit.js";
import { describe, expect, it } from "vitest";
import type { SettingsProblem } from "../../model/settingsProblems.js";
import { FailedPackages } from "./failedPackages.js";
import type { BoardNotice } from "./noticeBoard.js";

const failed = (server: string, why = "通信できません"): SettingsProblem => ({
	file: `[editor.language_servers.${server}]`,
	kind: "package",
	server,
	message: `言語サーバーのパッケージ ${server} を用意できませんでした: ${why}`,
});

function setup(installAgain: (packages: FailedPackages) => void) {
	const standing = new Map<string, BoardNotice>();
	const log: string[] = [];
	const packages: FailedPackages = new FailedPackages({
		notices: {
			standing: (_source, notices) => {
				standing.clear();
				for (const notice of notices) standing.set(notice.key, notice);
				log.push(...notices.map(({ summary }) => `up: ${summary}`));
				if (notices.length === 0) log.push("down");
			},
		},
		installAgain: () => {
			log.push("install");
			installAgain(packages);
			return Promise.resolve();
		},
	});
	const retry = async (): Promise<void> => {
		log.length = 0;
		await [...standing.values()][0]!.actions![0]!.run();
	};
	return { packages, standing, log, retry };
}

describe("a language server's package that could not be installed", () => {
	it("is one alert with its cause, however many Workspaces want it, and goes with the last", () => {
		const { packages, standing } = setup(() => undefined);
		packages.of(aWorkspaceId("w1"), [failed("rust-analyzer")]);
		packages.of(aWorkspaceId("w2"), [failed("rust-analyzer")]);
		expect([...standing.values()]).toMatchObject([
			{
				summary: "言語サーバー rust-analyzer が動いていません。",
				detail:
					"言語サーバーのパッケージ rust-analyzer を用意できませんでした: 通信できません。",
				actions: [{ label: "再試行" }],
			},
		]);
		packages.of(aWorkspaceId("w2"), [
			failed("rust-analyzer"),
			failed("gopls", "go なし。"),
		]);
		expect(standing.size).toBe(1);
		expect([...standing.values()][0]!.summary).toBe(
			"言語サーバー rust-analyzer、gopls が動いていません。",
		);
		packages.of(aWorkspaceId("w2"), []);
		expect(standing.size).toBe(1);
		packages.of(aWorkspaceId("w1"), []);
		expect(standing.size).toBe(0);
	});

	it("is installed again from its button: gone at the press, back only when it failed again", async () => {
		// The same failure is not said twice by whoever says it.
		const again = setup(() => undefined);
		again.packages.of(aWorkspaceId("w1"), [failed("gopls")]);
		await again.retry();
		expect(again.log).toEqual([
			"down",
			"install",
			"up: 言語サーバー gopls が動いていません。",
		]);

		const mended = setup((packages) => {
			packages.of(aWorkspaceId("w1"), []);
		});
		mended.packages.of(aWorkspaceId("w1"), [failed("gopls")]);
		await mended.retry();
		expect(mended.standing.size).toBe(0);
	});
});
