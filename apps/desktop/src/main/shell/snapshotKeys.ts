/**
 * What a start says of the keys earlier DevHubs kept in Agents' snapshots
 * (`model/snapshotKeys.ts`). Never a key's value: only names, places and
 * reasons.
 */

import type { AgentId } from "../../model/ids.js";
import type { NoticeLevel } from "../../model/notice.js";
import type { SecretStore } from "../secrets/secretStore.js";
import {
	DEFAULT_NAMESPACE,
	secretRef,
	type DevhubRef,
} from "../../model/secretRef.js";
import {
	heldKeyNotice,
	movedKeysNotice,
	snapshotSecretsToSweep,
	unreadKeyNotice,
	type SnapshotKeyReport,
	type SnapshotKeysKept,
} from "../../model/snapshotKeys.js";

export interface SnapshotKeySink {
	/** One a start: the page draws one notice per code (`state_migrated`). */
	migrated(text: string): void;
	condition(source: string, text: string | undefined): void;
	log(level: NoticeLevel, text: string): void;
}

export function heldSource(agentId: AgentId): string {
	return `snapshot-key-held:${agentId}`;
}

export function unreadSource(name: string): string {
	return `snapshot-key-unread:${name}`;
}

/**
 * Say what `startState` did: what it moved, with the file's own
 * `migrationNotes`; each Agent it held on its own.
 */
export function announceSnapshotKeys(
	sink: SnapshotKeySink,
	report: SnapshotKeyReport,
	migrationNotes: readonly string[],
	how: {
		readonly label: string;
		readonly session: (agentId: AgentId) => string;
	},
): void {
	const moved = movedKeysNotice(report.moved, how.label);
	if (moved !== undefined) sink.log("info", moved);
	const migrated = [...migrationNotes, ...(moved === undefined ? [] : [moved])];
	if (migrated.length > 0) sink.migrated(migrated.join(" "));
	for (const agent of report.held) {
		const text = heldKeyNotice(agent, how.session(agent.agentId));
		sink.log("error", text);
		sink.condition(heldSource(agent.agentId), text);
	}
}

/**
 * Remove what is no longer wanted, and stand a notice up for each kept that
 * nothing reads. `shown` is what stood before; what stands now is returned.
 */
export async function sweepSnapshotSecrets(
	store: Pick<SecretStore, "list" | "delete">,
	kept: SnapshotKeysKept,
	referenced: Iterable<string>,
	sink: SnapshotKeySink,
	shown: ReadonlySet<string>,
): Promise<ReadonlySet<string>> {
	const { remove, unread } = snapshotSecretsToSweep(
		(await store.list(DEFAULT_NAMESPACE)).map((ref) => ref.uri),
		kept,
		referenced,
	);
	const removed: string[] = [];
	for (const name of remove)
		if (await store.delete(secretRef(name) as DevhubRef)) removed.push(name);
	if (removed.length > 0)
		sink.log(
			"info",
			`Removed from DevHub's secret store the keys no Agent names any more: ${removed.join(", ")}.`,
		);
	const now = new Set(unread);
	for (const name of now)
		sink.condition(unreadSource(name), unreadKeyNotice(name));
	for (const name of shown)
		if (!now.has(name)) sink.condition(unreadSource(name), undefined);
	return now;
}
