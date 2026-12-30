/**
 * The orchestrator's Workspaces whose work is done, put away
 * (`docs/orchestrator.md`, "The orchestrator's work in the Sidebar").
 */

import { firstOf } from "../../model/cutText.js";
import { sameMap } from "../../model/sameMap.js";
import { countedWords, limitLength } from "../../model/amounts.js";
import type { WorkspaceId } from "../../model/ids.js";
import { ArmedTimers } from "../shell/armedTimers.js";
import { WORKSPACE_CLOSE_DELAY_MS } from "../shell/unheldWorkspaces.js";
import {
	onPersonsSide,
	tidyReason,
	type DoneWorkspace,
} from "../../model/doneWorkspace.js";
import { reasonOf } from "../../model/failure.js";
import type { Clock } from "../../model/clock.js";
import { UNCOMMITTED, UNPUSHED } from "../../model/workAtRisk.js";
import type { Reason } from "../../model/refusal.js";
import type { BoardWire } from "./boardWire.js";

export interface AutoClosed {
	/** Why it did not close; undefined: it closed. */
	readonly problem?: Reason;
	/** The uncommitted and untracked paths, gone with the worktree. */
	readonly discarded?: readonly string[];
	readonly kept?: string;
}

export interface AutoClosePorts {
	readonly done: () => readonly DoneWorkspace[];
	/** Its worktree removed with whatever is in it, or its folder kept. */
	readonly close: (workspace: DoneWorkspace) => Promise<AutoClosed>;
	/** A mixed one with no managed agent left: off the orchestrator's side. */
	readonly release: (workspace: DoneWorkspace) => void;
	readonly reasons: BoardWire["setTidy"];
	/** For `orchestrator events`. */
	readonly note: (line: string, event: Record<string, unknown>) => void;
	readonly after: Clock["after"];
}

/** What went, and what stays on the branch. */
export function autoCloseLogLine(
	workspace: DoneWorkspace,
	closed: AutoClosed,
	delayMs = WORKSPACE_CLOSE_DELAY_MS,
): string {
	if (closed.problem !== undefined)
		return `[workspace.auto_close_failed] ${workspace.label}: 完了したが閉じられなかった: ${closed.problem.message}`;
	const parts = [
		`[workspace.auto_closed] ${workspace.label}: 完了して ${limitLength(delayMs)}、閉じた`,
	];
	const gone = closed.discarded ?? [];
	if (gone.length > 0)
		parts.push(
			`${countedWords(UNCOMMITTED, gone.length)}を破棄 (${firstOf(gone)})`,
		);
	if (closed.kept !== undefined) parts.push(`フォルダ ${closed.kept} は残した`);
	const tree = workspace.worktree;
	if (tree?.ahead)
		parts.push(
			`ブランチ ${tree.branch ?? "?"} に ${countedWords(UNPUSHED, tree.ahead)} (ブランチは残る)`,
		);
	return parts.join("; ");
}

export class AutoCloser {
	readonly #armed: ArmedTimers<WorkspaceId>;
	readonly #released = new Set<WorkspaceId>();
	/** Tried and refused: not tried again while it stays done. */
	readonly #failed = new Map<WorkspaceId, string>();
	#reasons: ReadonlyMap<WorkspaceId, string> = new Map();

	constructor(
		private readonly ports: AutoClosePorts,
		private readonly delayMs = WORKSPACE_CLOSE_DELAY_MS,
	) {
		this.#armed = new ArmedTimers(
			(run) => this.ports.after(this.delayMs, run),
			(id) => void this.#closeIfStill(id),
		);
	}

	/** Each closable one armed, the rest said why. */
	observe(): void {
		const done = this.ports.done();
		const ids = new Set<WorkspaceId>(done.map((one) => one.id));
		for (const id of [...this.#failed.keys()])
			if (!ids.has(id)) this.#failed.delete(id);
		for (const id of [...this.#released])
			if (!ids.has(id)) this.#released.delete(id);
		const closable = new Set<WorkspaceId>();
		const reasons = new Map<WorkspaceId, string>();
		for (const workspace of done) {
			if (onPersonsSide(workspace) && workspace.managedAgents === 0) {
				if (!this.#released.has(workspace.id)) {
					this.#released.add(workspace.id);
					this.ports.release(workspace);
				}
				continue;
			}
			const failed = this.#failed.get(workspace.id);
			const reason =
				tidyReason(workspace) ??
				(failed === undefined ? undefined : `閉じられなかった: ${failed}`);
			if (reason !== undefined) reasons.set(workspace.id, reason);
			else closable.add(workspace.id);
		}
		this.#armed.keep(closable);
		if (!sameMap(reasons, this.#reasons)) {
			this.#reasons = reasons;
			this.ports.reasons(reasons);
		}
	}

	/** 要整理. */
	reasons(): ReadonlyMap<WorkspaceId, string> {
		return this.#reasons;
	}

	/** At the end of the delay: still done and closable, closed. */
	async #closeIfStill(id: WorkspaceId): Promise<void> {
		const workspace = this.ports.done().find((one) => one.id === id);
		if (workspace === undefined || tidyReason(workspace) !== undefined) {
			this.observe();
			return;
		}
		const closed: AutoClosed = await this.ports.close(workspace).catch(
			(error: unknown): AutoClosed => ({
				problem: reasonOf(error),
			}),
		);
		if (closed.problem !== undefined)
			this.#failed.set(id, closed.problem.shown);
		this.ports.note(autoCloseLogLine(workspace, closed, this.delayMs), {
			type:
				closed.problem === undefined
					? "workspace.auto_closed"
					: "workspace.auto_close_failed",
			workspace: workspace.id,
			label: workspace.label,
			...(closed.discarded === undefined
				? {}
				: { discarded: closed.discarded }),
			...(closed.kept === undefined ? {} : { kept: closed.kept }),
		});
		this.observe();
	}
}
