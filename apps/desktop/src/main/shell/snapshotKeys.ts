/**
 * What a start says of the keys earlier DevHubs kept in Agents' snapshots
 * (`startState`), and the store's names for them kept no longer than they
 * are named (`snapshotSecretsToSweep`). Never a key's value: only names,
 * places and reasons.
 */

import type { RuntimeId } from "../runtime/runtime.js";
import type { SecretStore } from "../secrets/secretStore.js";
import {
	MIGRATED_NAMESPACE,
	secretRef,
	type DevhubRef,
} from "../../model/secretRef.js";
import {
	heldKeyNotice,
	movedKeysNotice,
	snapshotSecretsToSweep,
	unreadKeyNotice,
	type PersistedAppState,
	type SnapshotKeyReport,
} from "../../model/persistence.js";

/** Where a start's words go: the notices, the standing ones, the log. */
export interface SnapshotKeySink {
	/** The one notice a start's migration has (`state_migrated`). */
	migrated(text: string): void;
	/** A standing notice by its source; `undefined` takes it down. */
	condition(source: string, text: string | undefined): void;
	log(level: "info" | "error", text: string): void;
}

/** The standing notice's source for a held Agent (`heldSnapshot`). */
export function heldSource(agentId: string): string {
	return `snapshot-key-held:${agentId}`;
}

/** The standing notice's source for a key nothing reads (`unreadKeyNotice`). */
export function unreadSource(name: string): string {
	return `snapshot-key-unread:${name}`;
}

/**
 * Say what `startState` did: what it moved, in the start's one migration
 * notice with the file's own `migrationNotes`, and each Agent it held as a
 * standing notice of its own; each in the log as well.
 */
export function announceSnapshotKeys(
	sink: SnapshotKeySink,
	report: SnapshotKeyReport,
	migrationNotes: readonly string[],
	how: {
		readonly label: string;
		readonly session: (agentId: string) => string;
		readonly where: (machine: RuntimeId) => string;
	},
): void {
	const moved = movedKeysNotice(report.moved, how.label);
	if (moved !== undefined) sink.log("info", moved);
	const migrated = [...migrationNotes, ...(moved === undefined ? [] : [moved])];
	if (migrated.length > 0) sink.migrated(migrated.join(" "));
	for (const agent of report.held) {
		const text = heldKeyNotice(agent, {
			session: how.session(agent.agentId),
			where: how.where(agent.machine),
		});
		sink.log("error", text);
		sink.condition(heldSource(agent.agentId), text);
	}
}

/**
 * Remove the store's snapshot names nothing names any more, and stand a
 * notice up for each kept that nothing reads (`snapshotSecretsToSweep`),
 * taking down the ones of `shown` that are gone. Returns what stands now.
 */
export async function sweepSnapshotSecrets(
	store: Pick<SecretStore, "list" | "delete">,
	state: PersistedAppState,
	referenced: Iterable<string>,
	sink: SnapshotKeySink,
	shown: ReadonlySet<string>,
): Promise<ReadonlySet<string>> {
	const { remove, unread } = snapshotSecretsToSweep(
		(await store.list(MIGRATED_NAMESPACE)).map((ref) => ref.uri),
		state,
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
