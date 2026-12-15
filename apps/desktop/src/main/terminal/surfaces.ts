/**
 * Terminal surfaces: one view of one PTY (`ptyHost/ptyView.ts`), drawn in a
 * page: an Agent's terminal, or a pane of a Workspace's layout (a terminal
 * page). Attaching checks the PTY is there and is the target's, then
 * starts the view in the pty host on the machine's one stream.
 *
 * Detaching ends the view and nothing else. The PTY, its program and its
 * history stay on the machine's PTY server, which is what makes a terminal
 * survive a window close, a Workspace switch, and a restart.
 */

import { describeFailure } from "../../model/describeFailure.js";
import { startupTrace } from "../diagnostics/startupTrace.js";
import {
	TerminalFailure,
	type TerminalAttachReceipt,
	type TerminalSize,
} from "../../ipc/terminal.js";
import {
	AttachmentManager,
	type HostedRoute,
	type RequestIdentity,
} from "./attachments.js";
import {
	CancellationToken,
	PortFailure,
	type TerminalTarget,
} from "./ports.js";
import type { TmuxTerminalRuntime } from "./tmux.js";
import { PTY_SESSION } from "../pty/tmux/names.js";
import { machineStreamKey } from "./machineWatch.js";
import type { PtyViewSpec } from "../ptyHost/protocol.js";
import type { RuntimeId } from "../runtime/runtime.js";

/**
 * A runtime failure as the view sees it.
 *
 * The wire has one error vocabulary; this is the single place a provider-level
 * reason is translated into it, so the same condition always reaches the page
 * as the same code.
 */
export function terminalFailureFromPort(failure: unknown): TerminalFailure {
	if (failure instanceof TerminalFailure) return failure;
	if (!(failure instanceof PortFailure)) {
		// The cause's own words are the program's: on the log, and carried
		// as the cause, never in the sentence.
		console.error(
			`[devhub] terminal request failed: ${describeFailure(failure)}`,
		);
		return new TerminalFailure("internal", {
			cause: failure,
			summary: "ターミナルを操作できませんでした。",
		});
	}
	// The port's detail, where it has one, is the sentence: it names the
	// executable and the search, which is what the code alone cannot say.
	const options = { cause: failure, summary: failure.detail };
	switch (failure.code) {
		// A socket tmux cannot use is the runtime not being reachable, and the
		// detail — which socket, and why — is the summary.
		case "unavailable":
		case "socket_path_too_long":
		case "socket_unusable":
			return new TerminalFailure("runtime_unavailable", options);
		// Not "unavailable". A command that ran out of its budget says nothing
		// about whether the runtime is there — it is usually there and busy —
		// and a reader told the runtime is unavailable goes looking for a tmux
		// that is running fine. The same is true of a version DevHub cannot
		// work with: that runtime is present and answering.
		case "timed_out":
			return new TerminalFailure("runtime_timed_out", options);
		case "incompatible":
			return new TerminalFailure("runtime_incompatible", options);
		// The workspace's own folder, not the runtime. Closing a workspace
		// whose worktree has just been removed used to report the runtime as
		// unavailable, which is the wrong thing to go and check.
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

export interface AttachSurfaceRequest {
	readonly target: TerminalTarget;
	readonly surfaceKey: string;
	/** The page the surface is mounted in; with the key, it names the owner. */
	readonly viewLabel: string;
	readonly size: TerminalSize;
	/** The page as the pty host reaches it: the client talks to it there. */
	readonly route: HostedRoute;
}

export interface TerminalSurfacesOptions {
	/**
	 * The tmux adapter for one machine.
	 *
	 * A function and not a value, because a target names the machine its
	 * session is on and there is one adapter per machine: a surface holding one
	 * adapter would answer a Workspace on another computer with this Mac's tmux
	 * server, which is not a slower answer but a session that is not the one
	 * asked for.
	 */
	readonly runtimeFor: (machine: RuntimeId) => Promise<TmuxTerminalRuntime>;
	readonly attachments: AttachmentManager;
	/**
	 * Settled once the target's PTY has been made, where its pane was laid
	 * out before it (`TreeLayout.made`): a view attaches after that, so a
	 * pane drawn at once is not read as a terminal that is not there. What
	 * the person types meanwhile is held by the surface and sent then.
	 * True for a PTY made that way which nothing has drawn yet: it is
	 * running and the target's Workspace's, and is not looked up again.
	 */
	readonly made?: (target: TerminalTarget) => Promise<boolean>;
}

export class TerminalSurfaces {
	private readonly runtimeFor: (
		machine: RuntimeId,
	) => Promise<TmuxTerminalRuntime>;
	private readonly attachments: AttachmentManager;
	private readonly made: (target: TerminalTarget) => Promise<boolean>;

	constructor(options: TerminalSurfacesOptions) {
		this.runtimeFor = options.runtimeFor;
		this.attachments = options.attachments;
		this.made = options.made ?? (() => Promise.resolve(false));
	}

	get attachmentCount(): number {
		return this.attachments.count;
	}

	/** Attach one view to the target's PTY, checked to be the target's. */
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
			const receipt = await this.attachments.attach(permit, {
				surfaceKey: request.surfaceKey,
				viewLabel: request.viewLabel,
				target: request.target,
				plan: (launch) => runtime.ptyPlan(launch),
				route: request.route,
				file: runtime.tmuxPath(),
				args: runtime.attachArgv(`=${PTY_SESSION}`),
				cwd: runtime.contextHome,
				environment: runtime.tmuxEnv(),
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

	/**
	 * Whether `target`'s PTY is running now. A view that ended on its own
	 * (`onEndedByItself`) asks this to tell a program that ended from a
	 * page that let go.
	 */
	async sessionExists(
		target: TerminalTarget,
		cancel = new CancellationToken(),
	): Promise<boolean> {
		const runtime = await this.runtimeFor(target.machine);
		const id = ptyIdOf(target);
		try {
			const listing = await runtime.ptyList([], cancel);
			return listing.windows.some(
				(window) => window.id === id && window.exited === undefined,
			);
		} catch (failure: unknown) {
			throw terminalFailureFromPort(failure);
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

/** The PTY a view target names: an Agent's, or a pane's. */
function ptyIdOf(target: TerminalTarget): string {
	if (target.kind === "agent") return target.agentId;
	if (target.kind === "page") return target.pageId;
	throw new TerminalFailure("invalid_surface");
}

/**
 * A view of the target's PTY, read from the machine's server (which moves an
 * Agent's session from before the PTY session in first), shown from the
 * machine's one stream. Refused when the PTY is not running, or is not the
 * target's Workspace's.
 */
async function ptyViewOf(
	runtime: TmuxTerminalRuntime,
	target: TerminalTarget,
	cancel: CancellationToken,
	here: boolean,
): Promise<{ readonly pool: string; readonly pty: PtyViewSpec }> {
	const id = ptyIdOf(target);
	// One the layout made a moment ago for this very pane is running and
	// this Workspace's: it said so (`made`), and the server is not asked.
	if (!here) {
		const listing = await runtime.ptyList([], cancel);
		const window = listing.windows.find((one) => one.id === id);
		if (
			window === undefined ||
			(window.exited !== undefined && target.kind === "agent") ||
			!("workspaceId" in target) ||
			window.workspaceId !== target.workspaceId
		)
			throw new TerminalFailure("session_unavailable");
	}
	return {
		pool: poolKey(target, `${PTY_SESSION}:${id}`),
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
