/**
 * What follows a change of which folders are trusted (`FolderTrust`): each
 * host's servers judged again (`ExtensionHosts.trustChanged`), then the
 * Workspaces' settings read again (`WorkspaceSettings.trustChanged`), whose
 * restart then finds a command now refused already `unavailable`. The
 * settings are read again whatever the hosts did, and changes are told in
 * turn: one that comes while another is told waits for it, so the last
 * change is the last told.
 */

import { failureText } from "../../model/failure.js";
import { oneAtATime } from "../../model/inTurn.js";

export interface TrustFollowers {
	readonly hosts: { trustChanged(): Promise<void> };
	readonly settings: { trustChanged(): Promise<void> };
	/** What failed, for main's log. */
	failed(line: string): void;
}

export function trustChain(followers: TrustFollowers): () => Promise<void> {
	const inTurn = oneAtATime();
	return () =>
		inTurn(async () => {
			try {
				await followers.hosts.trustChanged();
			} catch (failure: unknown) {
				followers.failed(
					`the extension hosts' servers were not judged again after the trust changed (each asks again at its spawn): ${failureText(failure)}`,
				);
			} finally {
				try {
					await followers.settings.trustChanged();
				} catch (failure: unknown) {
					followers.failed(
						`the Workspaces' settings were not read again after the trust changed: ${failureText(failure)}`,
					);
				}
			}
		});
}
