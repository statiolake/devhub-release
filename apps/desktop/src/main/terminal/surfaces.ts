/**
 * The views pages draw, each of one PTY (`ptyHost/ptyView.ts`): attached, once
 * the PTY is checked to be there and the target's, on the machine's one stream.
 * Detaching ends the view and nothing else.
 */

import { agentOfPty } from "../pty/ptyServer.js";
import { isOneOf } from "../../model/oneOf.js";
import { type PtyId } from "../../model/ids.js";
import { failureText } from "../../model/failure.js";
import type { MachineId } from "../../model/machineId.js";
import { startupTrace } from "../diagnostics/startupTrace.js";
import {
	TerminalFailure,
	type TerminalAttachReceipt,
} from "../../ipc/terminal.js";
import {
	AttachmentManager,
	type AttachSurfaceRequest,
	type RequestIdentity,
} from "./attachments.js";
import {
	CancellationToken,
	PortFailure,
	type TerminalTarget,
	NOT_REACHABLE,
} from "./ports.js";
import type { TmuxTerminalRuntime } from "./tmux.js";
import { ptyName } from "../pty/tmux/names.js";
import { machineStreamKey } from "./machineWatch.js";
import type { ViewOpenSpec } from "../ptyHost/protocol.js";
import type { PaneTerminals } from "../shell/paneTerminals.js";
import { hasEnded } from "../pty/ptyServer.js";

/**
 * A runtime failure as the view sees it: the one place its reason becomes the
 * wire's, so the same condition always reaches the page as the same code.
 */
export function terminalFailureFromPort(failure: unknown): TerminalFailure {
	if (failure instanceof TerminalFailure) return failure;
	if (!(failure instanceof PortFailure)) {
		// The cause's own words are the program's: on the log, never in the
		// sentence.
		console.error(`[devhub] terminal request failed: ${failureText(failure)}`);
		return new TerminalFailure("internal", {
			cause: failure,
			summary: "ターミナルを操作できませんでした。",
		});
	}
	// It names the executable and the search, which the code alone cannot say.
	const options = { cause: failure, summary: failure.reason?.shown };
	if (isOneOf(NOT_REACHABLE, failure.code))
		return new TerminalFailure("runtime_unavailable", options);
	switch (failure.code) {
		// Not "unavailable": a runtime that ran out of time is usually there and
		// busy, and one of a version DevHub cannot work with is there and
		// answering. A reader told it is unavailable goes looking for a tmux that
		// is running fine.
		case "timed_out":
			return new TerminalFailure("runtime_timed_out", options);
		case "incompatible":
			return new TerminalFailure("runtime_incompatible", options);
		// The Workspace's own folder, not the runtime: a worktree that has been
		// removed, say.
		case "root_missing":
			return new TerminalFailure("workspace_root_missing", options);
		case "root_inaccessible":
			return new TerminalFailure("workspace_root_inaccessible", options);
		case "conflict":
			return new TerminalFailure("session_unavailable", options);
		case "cancelled":
			return new TerminalFailure("stale_target", options);
		default:
			return new TerminalFailure("internal", options);
	}
}

export interface TerminalSurfacesOptions {
	readonly runtimeFor: (machine: MachineId) => Promise<TmuxTerminalRuntime>;
	readonly attachments: AttachmentManager;
	/**
	 * Settled once the target's PTY has been made, where its pane was laid out
	 * before it (`PageKindPort.paneIsPage`), so that the pane is not read as a
	 * terminal that is not there. True for one made that way which nothing has
	 * drawn yet: it is running and the target's, and is not looked up again.
	 */
	readonly made?: PaneTerminals["made"];
}

export class TerminalSurfaces {
	private readonly runtimeFor: TerminalSurfacesOptions["runtimeFor"];
	private readonly attachments: AttachmentManager;
	private readonly made: PaneTerminals["made"];

	constructor(options: TerminalSurfacesOptions) {
		this.runtimeFor = options.runtimeFor;
		this.attachments = options.attachments;
		this.made = options.made ?? (() => Promise.resolve(false));
	}

	get attachmentCount(): number {
		return this.attachments.count;
	}

	async attach(
		request: AttachSurfaceRequest,
		cancel = new CancellationToken(),
	): Promise<TerminalAttachReceipt> {
		startupTrace(`terminal:attach ${request.surfaceKey}`);
		const permit = this.attachments.beginAttach(
			request.target,
			request.surfaceKey,
			request.viewLabel,
			cancel,
		);
		try {
			const operation = permit.cancel;
			const here = await this.made(request.target);
			operation.check();
			const runtime = await this.runtimeFor(request.target.machine);
			const view = await ptyViewOf(runtime, request.target, operation, here);
			operation.check();
			const client = runtime.streamClient();
			const receipt = await this.attachments.attach(permit, {
				surfaceKey: request.surfaceKey,
				viewLabel: request.viewLabel,
				target: request.target,
				plan: (launch) => runtime.ptyPlan(launch),
				route: request.route,
				client,
				size: request.size,
				pool: view.pool,
				pty: view.pty,
			});
			startupTrace(`terminal:client-started ${request.surfaceKey}`);
			return receipt;
		} catch (failure: unknown) {
			const refused = terminalFailureFromPort(failure);
			startupTrace(`terminal:refused ${request.surfaceKey} ${refused.code}`);
			throw refused;
		} finally {
			permit.release();
		}
	}

	detach(identity: RequestIdentity): void {
		this.attachments.detach(identity);
	}

	detachView(viewLabel: string): void {
		this.attachments.detachView(viewLabel);
	}

	detachAll(): void {
		this.attachments.detachAll();
	}
}

/**
 * Refused when the PTY is not running, or is not the target's Workspace's. One
 * that is `here` was made for this very pane a moment ago
 * (`TerminalSurfacesOptions.made`).
 */
async function ptyViewOf(
	runtime: TmuxTerminalRuntime,
	target: TerminalTarget,
	cancel: CancellationToken,
	here: boolean,
): Promise<Pick<ViewOpenSpec, "pool" | "pty">> {
	let id: PtyId;
	if (here && target.kind === "page") id = target.page.content.ptyId;
	else {
		const window = (await runtime.ptyList(cancel)).find((one) =>
			target.kind === "agent"
				? agentOfPty(one) === target.agentId
				: one.id === target.page.content.ptyId,
		);
		if (
			window === undefined ||
			(hasEnded(window) && target.kind === "agent") ||
			window.workspaceId !== target.workspaceId
		)
			throw new TerminalFailure("session_unavailable");
		id = window.id;
	}
	return {
		pool: poolKey(target, ptyName(id)),
		pty: { id, stream: machineStreamKey(target.machine) },
	};
}

/**
 * One view's place in the pty host's pool: the machine and the PTY, so a
 * PTY made again under the same id is the same place.
 */
export function poolKey(target: TerminalTarget, name: string): string {
	return `${target.machine}\u0000${name}`;
}
