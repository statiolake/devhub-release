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
	 * A Workspace's settings tree (`SETTINGS_LAYERS`), read when each of its hosts starts (a machine
	 * host runs the `machine` parts' servers), with what of it could not be
	 * read, which goes into each host's log; `{}` when not given.
	 */
	readonly workspaceSettings?: WorkspaceSettings["state"];
	/**
	 * The settings tree of what has no Workspace (`SETTINGS_LAYERS` up to the
	 * person's), read when the UI host starts, for its servers, which serve
	 * every Workspace; `{}` when not given.
	 */
	personSettings?(): Promise<WorkspaceSettingsRead>;
	/**
	 * The settings of a Workspace (or, `undefined`, of the UI host) could not
	 * be read, said while it holds: `unread`, or `undefined` once a read
	 * succeeds again. One standing notice per Workspace, never folded into
	 * another's.
	 */
	settingsUnread(
		workspace: WorkspaceId | undefined,
		unread: UnreadSettings | undefined,
	): void;
	/** A line for main's log. */
	log(line: string): void;
}

/** Settings that could not be read. */
export interface UnreadSettings {
	/** What happened and why, as the log has it. */
	readonly line: string;
	/** What was last read stands in for them; otherwise the servers start with none. */
	readonly standsOnLast: boolean;
}

/** What the settings need of the hosts they are for. */
interface SettingsHosts {
	/** A tree was read: the broker hears it. */
	read(workspace: WorkspaceId | undefined, settings: SettingsTree): void;
	isOpen(workspace: WorkspaceId): boolean;
}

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

	/** The Workspace closed: what was said of its settings goes with it. */
	forget(workspace: WorkspaceId): void {
		this.#lastTrees.delete(workspace);
		if (this.#unread.delete(workspace))
			this.#ports.settingsUnread(workspace, undefined);
	}

	/**
	 * The settings tree of `workspace` (`undefined`: the UI host's, the
	 * person's), what of it could not be taken in the log of the host it is
	 * for (main's log has it already). A read that
	 * fails (a read says what it could not take rather than failing, so
	 * this is its Workspace gone, or a fault) is said in both logs and to
	 * the person (`failed`), and what a read last gave for `workspace`
	 * stands (`{}` if nothing did), so the servers still start.
	 */
	async treeFor(
		host: { readonly log: HostLog[] },
		workspace: WorkspaceId | undefined,
	): Promise<SettingsTree> {
		const ports = this.#ports;
		const read =
			workspace === undefined
				? ports.personSettings && (() => ports.personSettings!())
				: ports.workspaceSettings &&
					(() => ports.workspaceSettings!(workspace));
		if (read === undefined) return {};
		const lastKey = workspace ?? "";
		try {
			const { settings, problems } = await read();
			for (const problem of problems)
				keep(host.log, {
					level: "warn",
					text: `the settings: ${settingsProblemText(problem)}`,
				});
			this.#lastTrees.set(lastKey, settings);
			if (this.#unread.delete(lastKey))
				this.#ports.settingsUnread(workspace, undefined);
			this.#hosts.read(workspace, settings);
			return settings;
		} catch (failure: unknown) {
			const last = this.#lastTrees.get(lastKey);
			const line = `${workspace ?? UI_HOST_LABEL} の設定を読めなかったため、言語サーバーは${last === undefined ? "設定なしで" : "前回の設定で"}起動します: ${failureReason(failure, "the settings of the extensions' host were not read")}`;
			warner(host.log, this.#ports.log)(line);
			// A Workspace closed meanwhile has nobody to tell.
			if (workspace === undefined || this.#hosts.isOpen(workspace)) {
				this.#unread.add(lastKey);
				this.#ports.settingsUnread(workspace, {
					line,
					standsOnLast: last !== undefined,
				});
			}
			return last ?? {};
		}
	}
}
