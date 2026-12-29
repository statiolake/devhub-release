import { workspaceId, type WorkspaceId } from "../../model/ids.js";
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

const W = workspaceId("550e8400-e29b-41d4-a716-446655440000");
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
			appendFileSync(log, `{"n":7,"at":1,"kind":"${round}"}\n`);
			const { groups, refused } = groupsOnDisk(folder, open, NO_DRAFTS).load();
			expect(groups.has(W)).toBe(false);
			expect(refused).toHaveLength(1);
			expect(refused[0]?.detail).toContain(
				`${join(folder, "groups", name)} に移し`,
			);
			expect(readFileSync(join(folder, "groups", name), "utf8")).toBe(
				`{"n":7,"at":1,"kind":"${round}"}\n`,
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
		const none = () => new Set<WorkspaceId>();
		const without = groupsOnDisk(folder, none, NO_DRAFTS, keptIds(none, false));
		expect(without.load().groups.size).toBe(0);
		without.save(
			workspaceId("0b9f2c1e-5d3a-4c77-9e21-7f0a6b8c4d12"),
			emptyGroup(3),
		);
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

	it("goes on with the groups that read, and keeps the log of one that does not", () => {
		const folder = makeTempDir("devhub-groups-");
		const store = groupsOnDisk(folder, open, NO_DRAFTS);
		store.load();
		store.save(W, emptyGroup(3));
		store.append(W, [{ n: 1, at: 1, kind: "note", text: "one" }]);
		const path = join(folder, "groups.json");
		const file = JSON.parse(readFileSync(path, "utf8")) as {
			groups: Record<string, unknown>;
		};
		const bad = "0b9f2c1e-5d3a-4c77-9e21-7f0a6b8c4d12";
		file.groups[bad] = { members: 3 };
		writeFileSync(path, JSON.stringify(file));
		writeFileSync(join(folder, "groups", `${bad}.jsonl`), "said\n");
		const { groups, refused } = groupsOnDisk(folder, open, NO_DRAFTS).load();
		expect(groups.get(W)?.log).toHaveLength(1);
		expect(refused).toHaveLength(1);
		expect(refused[0]?.detail).toContain(`ワークスペースのグループ（${bad}）`);
		expect(
			readFileSync(join(folder, "groups", `${bad}.jsonl.corrupt`), "utf8"),
		).toBe("said\n");
		expect(groupsOnDisk(folder, open, NO_DRAFTS).load().refused).toEqual([]);
	});

	it("puts a note where a line of a log does not read, and says it once", () => {
		const folder = makeTempDir("devhub-groups-");
		const store = groupsOnDisk(folder, open, NO_DRAFTS);
		store.load();
		store.save(W, emptyGroup(3));
		store.append(W, [{ n: 1, at: 1, kind: "note", text: "one" }]);
		const log = join(folder, "groups", `${W}.jsonl`);
		appendFileSync(log, "{ half\n");
		store.append(W, [{ n: 3, at: 3, kind: "note", text: "three" }]);
		const { groups, refused } = groupsOnDisk(folder, open, NO_DRAFTS).load();
		expect(groups.get(W)?.log.map(({ n }) => n)).toEqual([1, 2, 3]);
		expect(groups.get(W)?.log[1]).toMatchObject({ kind: "note", at: 1 });
		expect(refused[0]?.detail).toContain("2 番目の発言");
		expect(readFileSync(`${log}.corrupt`, "utf8")).toContain("{ half");
		expect(groupsOnDisk(folder, open, NO_DRAFTS).load().refused).toEqual([]);
	});

	it("removes the log of a group that is gone, and no file it did not name", () => {
		const folder = makeTempDir("devhub-groups-");
		mkdirSync(join(folder, "groups"));
		const gone = "0b9f2c1e-5d3a-4c77-9e21-7f0a6b8c4d12.jsonl";
		const others = ["notes.jsonl", "%.jsonl", "a b.jsonl", "notes.txt"];
		// A groups.json that reads, of no group.
		const before = groupsOnDisk(folder, open, NO_DRAFTS);
		before.load();
		before.save(W, emptyGroup(3));
		before.save(W, undefined);
		for (const name of [gone, ...others])
			writeFileSync(join(folder, "groups", name), "x\n");
		expect(groupsOnDisk(folder, open, NO_DRAFTS).load().refused).toEqual([]);
		expect(readdirSync(join(folder, "groups")).sort()).toEqual(others.sort());
	});

	it("sets aside every log where the file that names them is not there, and says so", () => {
		const folder = makeTempDir("devhub-groups-");
		mkdirSync(join(folder, "groups"));
		const log = "0b9f2c1e-5d3a-4c77-9e21-7f0a6b8c4d12.jsonl";
		writeFileSync(join(folder, "groups", log), "x\n");
		const { refused } = groupsOnDisk(folder, open, NO_DRAFTS).load();
		expect(refused).toHaveLength(1);
		expect(refused[0]?.summary).toContain("groups.json");
		expect(readdirSync(join(folder, "groups"))).toEqual([`${log}.corrupt`]);
	});
});
