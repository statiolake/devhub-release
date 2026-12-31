/**
 * The settings tree each extension host is given: read for it, what was
 * last read kept for a read that fails, and that failure said while it
 * holds (`settingsUnread`).
 */

import type { WorkspaceId } from "../../model/ids.js";
import { UI_HOST_LABEL, type HostLog } from "../../ipc/extensionHost.js";
import { settingsProblemText } from "../../model/settingsProblems.js";
import type { SettingsTree } from "../../model/workspaceSettings.js";
import { failureReason } from "../failureReason.js";
import { keep, warner } from "./hostLog.js";
import type {
	WorkspaceSettingsRead,
	WorkspaceSettings,
} from "./workspaceSettings.js";

export interface HostSettingsPorts {
	/**
	 * A Workspace's settings tree, with what of it could not be read, which goes
	 * into each host's log; `{}` when not given.
	 */
	readonly workspaceSettings?: WorkspaceSettings["state"];
	/**
	 * The settings tree of what has no Workspace, for the UI host's servers; `{}`
	 * when not given.
	 */
	personSettings?(): Promise<WorkspaceSettingsRead>;
	/**
	 * The settings of a Workspace (or, `undefined`, of the UI host) could not
	 * be read, said while it holds: `unread`, or `undefined` once a read
	 * succeeds again. One standing notice per Workspace, never folded into
	 * another's.
	 */
	settingsUnread(
		workspaceId: WorkspaceId | undefined,
		unread: UnreadSettings | undefined,
	): void;
	log(line: string): void;
}

export interface UnreadSettings {
	/** What happened and why, as the log has it. */
	readonly line: string;
	/** What was last read stands in for them; otherwise the servers start with none. */
	readonly standsOnLast: boolean;
}

interface SettingsHosts {
	read(workspaceId: WorkspaceId | undefined, settings: SettingsTree): void;
	isOpen(workspaceId: WorkspaceId): boolean;
}

export const serversRunOn = (standsOnLast: boolean): string =>
	standsOnLast ? "前回の設定で" : "設定なしで";

export class HostSettings {
	readonly #ports: HostSettingsPorts;
	readonly #hosts: SettingsHosts;
	/** What `treeFor` last read, by Workspace (`""`: the UI host's). */
	readonly #lastTrees = new Map<string, SettingsTree>();
	/** Whose settings `settingsUnread` says now could not be read, by the same key. */
	readonly #unread = new Set<string>();

	constructor(ports: HostSettingsPorts, hosts: SettingsHosts) {
		this.#ports = ports;
		this.#hosts = hosts;
	}

	forget(workspaceId: WorkspaceId): void {
		this.#lastTrees.delete(workspaceId);
		if (this.#unread.delete(workspaceId))
			this.#ports.settingsUnread(workspaceId, undefined);
	}

	/**
	 * The settings tree of `workspace` (`undefined`: the UI host's, the
	 * person's), what of it could not be taken in the log of the host it is for
	 * (main's log has it already). A read says what it could not take rather than
	 * failing, so one that fails is its Workspace gone, or a fault: that is said
	 * in both logs and to the person, and the servers still start, on what a read
	 * last gave (`{}` if nothing did).
	 */
	async treeFor(
		host: { readonly log: HostLog[] },
		workspaceId: WorkspaceId | undefined,
	): Promise<SettingsTree> {
		const ports = this.#ports;
		const read =
			workspaceId === undefined
				? ports.personSettings && (() => ports.personSettings!())
				: ports.workspaceSettings &&
					(() => ports.workspaceSettings!(workspaceId));
		if (read === undefined) return {};
		const lastKey = workspaceId ?? "";
		try {
			const { settings, problems } = await read();
			for (const problem of problems)
				keep(host.log, {
					level: "warn",
					text: `the settings: ${settingsProblemText(problem)}`,
				});
			this.#lastTrees.set(lastKey, settings);
			if (this.#unread.delete(lastKey))
				this.#ports.settingsUnread(workspaceId, undefined);
			this.#hosts.read(workspaceId, settings);
			return settings;
		} catch (failure: unknown) {
			const last = this.#lastTrees.get(lastKey);
			const line = `${workspaceId ?? UI_HOST_LABEL} の設定を読めなかったため、言語サーバーは${serversRunOn(last !== undefined)}起動します: ${failureReason(failure, "the settings of the extensions' host were not read")}`;
			warner(host.log, this.#ports.log)(line);
			// A Workspace closed meanwhile has nobody to tell.
			if (workspaceId === undefined || this.#hosts.isOpen(workspaceId)) {
				this.#unread.add(lastKey);
				this.#ports.settingsUnread(workspaceId, {
					line,
					standsOnLast: last !== undefined,
				});
			}
			return last ?? {};
		}
	}
}
