import { anAgentId } from "../../model/ids.testKit.js";
import type { AgentId } from "../../model/ids.js";
import type { NoticeLevel } from "../../model/notice.js";
import { describe, expect, it } from "vitest";
import { secretRef, type DevhubRef } from "../../model/secretRef.js";
import {
	announceSnapshotKeys,
	heldSource,
	sweepSnapshotSecrets,
	unreadSource,
	type SnapshotKeySink,
} from "./snapshotKeys.js";
import { THIS_MACHINE, machineOfHost } from "../../model/machineId.js";

const ONE = anAgentId("550e8400-e29b-41d4-a716-4466554400a0");
const TWO = anAgentId("550e8400-e29b-41d4-a716-4466554400a1");
const THREE = anAgentId("550e8400-e29b-41d4-a716-4466554400a2");

/** A sink as the controller's is: notices, standing ones, log. */
class Sink implements SnapshotKeySink {
	readonly migrations: string[] = [];
	readonly conditions = new Map<string, string>();
	readonly logs: [string, string][] = [];
	migrated(text: string): void {
		this.migrations.push(text);
	}
	condition(source: string, text: string | undefined): void {
		if (text === undefined) this.conditions.delete(source);
		else this.conditions.set(source, text);
	}
	log(level: NoticeLevel, text: string): void {
		this.logs.push([level, text]);
	}
}

const NO_KEYS = { named: [], held: [] };

describe("what a start says of the keys it found in snapshots", () => {
	it("says two moved Agents and the file's own notes in one notice, and a held one standing on its own", () => {
		const sink = new Sink();
		const moved = (agentId: AgentId, name: string) => ({
			agentId,
			name,
			machine: THIS_MACHINE,
			given: ["env OPENAI_API_KEY"],
			names: [`devhub://local/agent-${agentId}.openai_api_key`],
			unread: [],
		});
		announceSnapshotKeys(
			sink,
			{
				moved: [moved(ONE, "Codex"), moved(TWO, "Codex 2")],
				held: [
					{
						agentId: THREE,
						name: "Codex 3",
						machine: machineOfHost("build.example.com"),
						given: ["env OPENAI_API_KEY"],
						reason: "the Keychain refused to keep it",
					},
				],
			},
			["The file was written by an older DevHub."],
			{
				label: "Keychain",
				session: (id) => `devhub-pty:${id}`,
			},
		);
		// One notice: every notice of one code is one notice on the page.
		expect(sink.migrations).toHaveLength(1);
		const [text] = sink.migrations;
		expect(text).toContain("The file was written by an older DevHub.");
		expect(text).toContain(
			"エージェント Codex はキーを平文で渡されて起動していた",
		);
		expect(text).toContain(
			"エージェント Codex 2 はキーを平文で渡されて起動していた",
		);
		expect(text).not.toContain("Codex 3");
		expect([...sink.conditions.keys()]).toEqual([heldSource(THREE)]);
		expect(sink.conditions.get(heldSource(THREE))).toContain(
			`build.example.com の devhub-pty:${THREE}`,
		);
		expect(sink.conditions.get(heldSource(THREE))).toContain(
			"the Keychain refused to keep it",
		);
		expect(sink.logs.map(([level]) => level)).toEqual(["info", "error"]);
	});

	it("says nothing when there is nothing to say", () => {
		const sink = new Sink();
		announceSnapshotKeys(sink, { moved: [], held: [] }, [], {
			label: "file",
			session: (id) => id,
		});
		expect(sink.migrations).toEqual([]);
		expect(sink.conditions.size).toBe(0);
	});
});

describe("the store's snapshot names, swept", () => {
	it("removes the ones nothing names, and stands one notice per argument's key nothing reads until it goes", async () => {
		const L = "devhub://local/";
		const names = new Set([
			`${L}agent-${ONE}.openai_api_key`,
			`${L}agent-${TWO}.arg-token`,
			`${L}anthropic-api-key`,
		]);
		const store = {
			list: async () =>
				[...names].sort().map((uri) => secretRef(uri) as DevhubRef),
			delete: async (ref: DevhubRef) => names.delete(ref.uri),
		};
		const sink = new Sink();
		const shown = await sweepSnapshotSecrets(
			store,
			NO_KEYS,
			[],
			sink,
			new Set(),
		);
		expect([...names].sort()).toEqual([
			`${L}agent-${TWO}.arg-token`,
			`${L}anthropic-api-key`,
		]);
		expect([...shown]).toEqual([`${L}agent-${TWO}.arg-token`]);
		expect([...sink.conditions.keys()]).toEqual([
			unreadSource(`${L}agent-${TWO}.arg-token`),
		]);
		expect(sink.logs[0]![1]).toContain(`${L}agent-${ONE}.openai_api_key`);

		// The person deletes it: its notice goes.
		names.delete(`${L}agent-${TWO}.arg-token`);
		await sweepSnapshotSecrets(store, NO_KEYS, [], sink, shown);
		expect(sink.conditions.size).toBe(0);
	});
});
