import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
	aNumberedAgentId,
	aNumberedPageId,
	aNumberedWorkspaceId,
} from "../../model/ids.testKit.js";
import {
	type OwnedPages,
	type Owner,
	PaneOwners,
	paneOwnersFile,
} from "./owners.js";
import { makeTempDir } from "../../model/temp.testKit.js";

const W1 = aNumberedWorkspaceId(1);
const W2 = aNumberedWorkspaceId(2);
const ONE = aNumberedPageId(1);
const OTHER = aNumberedPageId(2);
const A1 = aNumberedAgentId(1);
const AGENT: Owner = { kind: "agent", agentId: A1 };

function owners() {
	const value: OwnedPages = new Map();
	const written = vi.fn();
	return {
		value,
		written,
		owners: new PaneOwners({ value, changedAtOnce: written }),
	};
}

describe("PaneOwners", () => {
	it("knows no terminal held as the person's alone once its record did not read", () => {
		const { owners: record } = owners();
		record.unread(W1, [ONE]);
		expect(record.usedByOthers(ONE)).toBe(true);
		expect(record.usedByOthers(OTHER)).toBe(false);
	});

	it("writes each change at once", () => {
		const { owners: record, written } = owners();
		const changes = [
			() => record.setOwner(W1, ONE, AGENT),
			() => record.markUsed(W1, ONE),
			() => record.grant(W1, ONE, AGENT),
			() => record.forget(ONE),
			() => {
				record.setOwner(W1, OTHER, AGENT);
				record.keepOnly(W1, []);
			},
		];
		changes.forEach((change, at) => {
			change();
			expect(written.mock.calls.length, String(at)).toBeGreaterThan(at);
		});
		expect(written).toHaveBeenCalledTimes(changes.length + 1);
	});

	it("drops what one Workspace's tree let go of, and nothing of another's", () => {
		const { owners: record } = owners();
		record.setOwner(W1, ONE, AGENT);
		record.setOwner(W2, OTHER, AGENT);
		record.keepOnly(W1, []);
		expect(record.owner(ONE)).toBeUndefined();
		expect(record.owner(OTHER)).toEqual(AGENT);
	});
});

describe("the file", () => {
	it("refuses a pane's record whose mark of another's use is no such mark, instead of taking it for the person's", () => {
		const dir = makeTempDir("devhub-owners-");
		try {
			const path = join(dir, "pane-owners.json");
			writeFileSync(
				path,
				JSON.stringify({
					version: 3,
					panes: {
						[ONE]: { workspaceId: W1, usedByOthers: "yes" },
						[OTHER]: { workspaceId: W1, owner: `agent:${A1}` },
					},
				}),
			);
			const file = paneOwnersFile(path);
			expect(file.refused).toBeDefined();
			expect([...file.value]).toEqual([
				[OTHER, { workspaceId: W1, owner: AGENT }],
			]);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});
});
