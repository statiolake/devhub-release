import { anAgentId, anExtension } from "../../../../model/ids.testKit.js";
import { describe, expect, it } from "vitest";
import { tellFromWords } from "../request.js";
import { setup } from "../service.testKit.js";
import { THIS_MACHINE } from "../../../../model/machineId.js";

describe("devhub --tell extensions", () => {
	const rows = [
		{
			repository: "o/app",
			state: "installed" as const,
			version: "v1.0.0",
			enabled: true,
			problems: [],
			available: "v1.1.0",
		},
	];

	function withExtensions() {
		const h = setup();
		const forgotten: string[] = [];
		const refreshed: string[] = [];
		Object.assign(h.ports, {
			extensions: {
				status: (refresh: string) => {
					refreshed.push(refresh);
					return Promise.resolve(rows);
				},
				forget: (repository: string) => {
					forgotten.push(repository);
					return repository === "o/app";
				},
			},
		});
		return { ...h, forgotten, refreshed };
	}

	it("lists, asks for updates afresh and forgets, parsing its words", async () => {
		const { service, forgotten, refreshed } = withExtensions();
		const run = async (words: string[]) => {
			const parsed = tellFromWords(words, "/", "/h", undefined);
			if (parsed.kind !== "tell") throw new Error(parsed.kind);
			return service.run(parsed.command, undefined);
		};
		const listed = await run(["extensions", "list"]);
		expect(listed.message).toBe(
			"o/app  v1.0.0  installed  enabled  v1.1.0 available",
		);
		await run(["extensions", "update"]);
		expect(refreshed).toEqual(["daily", "now"]);
		expect((await run(["extensions", "forget", "o/app"])).message).toMatch(
			/を忘れました/u,
		);
		expect((await run(["extensions", "forget", "o/none"])).message).toMatch(
			/ロックに .* はありません/u,
		);
		expect(forgotten).toEqual(["o/app", "o/none"]);
		expect(
			tellFromWords(["extensions", "forget", "nope"], "/", "/h", undefined)
				.kind,
		).toBe("invalid");
		expect(
			tellFromWords(["extensions", "remove"], "/", "/h", undefined).kind,
		).toBe("invalid");
	});

	it("keeps forget the person's", async () => {
		const { service } = withExtensions();
		await expect(
			service.run(
				{ verb: "extensions-forget", repository: anExtension("o/app") },
				{
					machine: THIS_MACHINE,
					agentId: anAgentId("aaaa1111-0000-4000-8000-000000000000"),
					workspaceId: undefined,
				},
			),
		).rejects.toThrow(/を実行できるのはマスターだけです/u);
	});
});
