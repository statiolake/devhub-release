import {
	appendFileSync,
	mkdirSync,
	readFileSync,
	readdirSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { emptyGroup } from "../../model/group.js";
import { makeTempDir } from "../../model/temp.testKit.js";
import { keptIds } from "../agent/conversation/agentRecords.js";
import type { DraftFor } from "../../model/draft.js";
import { groupsOnDisk } from "./groupStore.js";

const W = "w-1";
const open = () => new Set([W]);

/** Nothing is being written to any group. */
const NO_DRAFTS = { set: () => true };

describe("the groups' files", () => {
	it("come back after a restart, the log with them, and are the person's alone", () => {
		const folder = makeTempDir("devhub-groups-");
		const store = groupsOnDisk(folder, open, NO_DRAFTS);
		store.load();
		store.save(W, emptyGroup(3));
		store.append(W, [{ n: 1, at: 1, kind: "note", text: "one" }]);
		store.append(W, [{ n: 2, at: 2, kind: "note", text: "two" }]);
		const again = groupsOnDisk(folder, open, NO_DRAFTS).load();
		expect(again.refused).toEqual([]);
		expect(again.groups.get(W)?.log.map((entry) => entry.n)).toEqual([1, 2]);
		for (const path of ["groups.json", join("groups", `${W}.jsonl`)])
			expect(statSync(join(folder, path)).mode & 0o777).toBe(0o600);
	});

	it("end what was being written to a group with it, and only then", () => {
		const folder = makeTempDir("devhub-groups-");
		const ended: DraftFor[] = [];
		const store = groupsOnDisk(folder, open, {
			set: (of, words) => {
				expect(words).toBe("");
				ended.push(of);
				return true;
			},
		});
		store.load();
		store.save(W, emptyGroup(3));
		expect(ended).toEqual([]);
		store.save(W, undefined);
		expect(ended).toEqual([{ kind: "group", workspaceId: W }]);
	});

	it("puts a group back as it was, its log whole", () => {
		const folder = makeTempDir("devhub-groups-");
		const store = groupsOnDisk(folder, open, NO_DRAFTS);
		store.load();
		const one = { n: 1, at: 1, kind: "note", text: "one" } as const;
		const two = { n: 2, at: 2, kind: "note", text: "two" } as const;
		store.save(W, { ...emptyGroup(3), log: [one] });
		store.append(W, [one]);
		store.append(W, [two]);
		store.putBack(W, { ...emptyGroup(2), log: [one] });
		const again = groupsOnDisk(folder, open, NO_DRAFTS).load().groups.get(W);
		expect(again).toMatchObject({ budget: 2, log: [one] });
		expect(statSync(join(folder, "groups", `${W}.jsonl`)).mode & 0o777).toBe(
			0o600,
		);
	});

	it("sets a log that does not read aside, beside one set aside before", () => {
		const folder = makeTempDir("devhub-groups-");
		const log = join(folder, "groups", `${W}.jsonl`);
		for (const [round, name] of [
			["first", `${W}.jsonl.corrupt`],
			["second", `${W}.jsonl.corrupt.1`],
		] as const) {
			const store = groupsOnDisk(folder, open, NO_DRAFTS);
			store.load();
			store.save(W, emptyGroup(3));
			mkdirSync(join(folder, "groups"), { recursive: true });
			appendFileSync(log, `{ ${round}\n`);
			const { groups, refused } = groupsOnDisk(folder, open, NO_DRAFTS).load();
			expect(groups.has(W)).toBe(false);
			expect(refused).toHaveLength(1);
			expect(refused[0]?.detail).toContain(
				`${join(folder, "groups", name)} に移し`,
			);
			expect(readFileSync(join(folder, "groups", name), "utf8")).toBe(
				`{ ${round}\n`,
			);
		}
		expect(readdirSync(join(folder, "groups"))).toHaveLength(2);
	});

	it("keeps the group of a Workspace not known to be gone in the files, and out of this run", () => {
		const folder = makeTempDir("devhub-groups-");
		const store = groupsOnDisk(folder, open, NO_DRAFTS);
		store.load();
		store.save(W, emptyGroup(3));
		store.append(W, [{ n: 1, at: 1, kind: "note", text: "one" }]);
		const none = () => new Set<string>();
		const without = groupsOnDisk(folder, none, NO_DRAFTS, keptIds(none, false));
		expect(without.load().groups.size).toBe(0);
		without.save("w-2", emptyGroup(3));
		const again = groupsOnDisk(folder, open, NO_DRAFTS).load();
		expect(again.groups.get(W)?.log).toHaveLength(1);
		// Known to be gone, it goes with its log.
		groupsOnDisk(folder, none, NO_DRAFTS).load();
		expect(readdirSync(join(folder, "groups"))).toEqual([]);
	});

	it("sets groups.json aside when it does not read, and each log with it", () => {
		const folder = makeTempDir("devhub-groups-");
		writeFileSync(join(folder, "groups.json"), "[]");
		mkdirSync(join(folder, "groups"));
		writeFileSync(join(folder, "groups", `${W}.jsonl`), "said\n");
		const { groups, refused } = groupsOnDisk(folder, open, NO_DRAFTS).load();
		expect(groups.size).toBe(0);
		expect(refused[0]?.detail).toContain("groups.json.corrupt に移し");
		expect(
			readFileSync(join(folder, "groups", `${W}.jsonl.corrupt`), "utf8"),
		).toBe("said\n");
	});
});
