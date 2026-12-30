/**
 * The terminal surfaces' IPC: attach, detach and restart. What a surface key
 * means is the model's to say (`SurfaceResolver`). What the page and its view
 * in the pty host say to each other passes over the page's own port to it, not
 * through here.
 */

import { documentsHeld } from "../pageDocument.js";
import type { MachineId } from "../../model/machineId.js";
import { randomBytes } from "node:crypto";
import { failureStack, isCancellation } from "../../model/failure.js";
import { answerCalls, pageIpc } from "../pageIpc.js";
import { saidAsQuit } from "../shell/lifecycle.js";
import { webContents, type WebContents } from "electron";
import {
	TERMINAL_CALLS,
	TerminalFailure,
	type TerminalResult,
} from "../../ipc/terminal.js";
import {
	AttachmentManager,
	type AttachmentManagerOptions,
} from "./attachments.js";
import type { PtyHostClient } from "../ptyHost/client.js";
import type { TerminalTarget } from "./ports.js";
import {
	TerminalSurfaces,
	type TerminalSurfacesOptions,
	terminalFailureFromPort,
} from "./surfaces.js";
import { noteMainActivity } from "../diagnostics/eventLoopLag.js";
import { onRuntimeConnected } from "../runtime/connectivity.js";
import { onTailscaleSignInChanged } from "../runtime/tailscaleCheck.js";
import {
	FailedAttaches,
	reviveOnConnect,
	attachFailed,
} from "./failedAttaches.js";

/**
 * `undefined`: the key names no terminal DevHub has now: a Workspace that was
 * removed, or a stale key from a page that has not caught up.
 */
export type SurfaceResolver = (
	surfaceKey: string,
) => TerminalTarget | undefined;

export interface TerminalServiceOptions
	extends Pick<TerminalSurfacesOptions, "runtimeFor" | "made"> {
	readonly resolveSurface: SurfaceResolver;
	readonly onEndedByItself?: AttachmentManagerOptions["onEndedByItself"];
	readonly ptyHost: PtyHostClient;
}

export interface TerminalService {
	dispose(): void;
	/** "Restart Terminals" (`docs/terminal-mode.md`, "Where the view runs"). */
	restart(): void;
	readonly attachmentCount: number;
	readonly surfaces: TerminalSurfaces;
}

function ok<T>(value: T): TerminalResult<T> {
	return { ok: true, value };
}

/**
 * A refusal the contract has a code for becomes a value; anything else is a
 * defect in this process and is left to the root handler.
 */
export function terminalRefused<T>(failure: unknown): TerminalResult<T> {
	if (failure instanceof TerminalFailure) {
		// The wire has the code and summary only, so why is said here. One that was
		// cancelled is no fault.
		if (failure.cause !== undefined && !isCancellation(failure.cause)) {
			const why = failureStack(failure.cause);
			// A request in flight as the shutdown lets go of the runtimes ends on
			// that, and there is no page left to answer.
			if (!saidAsQuit(`a terminal request ended on: ${failure.code}: ${why}`))
				console.error(`[devhub] terminal ${failure.code}:`, why);
		}
		return { ok: false, error: failure.toWire() };
	}
	throw failure;
}

export function registerTerminalService(
	options: TerminalServiceOptions,
): TerminalService {
	const ptyHost = options.ptyHost;
	const attachments = new AttachmentManager({
		onEndedByItself: options.onEndedByItself,
		randomBytes: (count) => new Uint8Array(randomBytes(count)),
		hosted: ptyHost,
	});
	const stopHearing = ptyHost.onEnded((id, reason) =>
		attachments.hostedEnded(id, reason),
	);
	const surfaces = new TerminalSurfaces({
		runtimeFor: options.runtimeFor,
		attachments,
		...(options.made === undefined ? {} : { made: options.made }),
	});

	/**
	 * The page a request came from, and only the page: with the surface key it is
	 * what the attachment ledger owns by. The channel id is not part of it: a
	 * surface that remounts gets a new one and is still the same surface of the
	 * same page.
	 */
	const viewLabel = (page: WebContents) => String(page.id);

	const failed = new FailedAttaches<WebContents>();
	const pages = {
		gone: (page: WebContents) => page.isDestroyed(),
		revive: (page: WebContents, surfaceKey: string) => {
			noteMainActivity(`terminal reattach ${surfaceKey}`);
			page.send(TERMINAL_CALLS.onRevived.channel, surfaceKey);
		},
	};
	const revive = reviveOnConnect(failed, pages);
	const stopHearingConnections = onRuntimeConnected(revive);
	// A sign-in that moved changed why its machine's terminals failed: the
	// latch they said ("sign in again from the notice") may be gone, or
	// back. Asked again, each says what is true now — or attaches.
	const stopHearingSignIns = onTailscaleSignInChanged(revive);

	const targetFor = (surfaceKey: string): TerminalTarget => {
		const target = options.resolveSurface(surfaceKey);
		if (target === undefined) throw new TerminalFailure("surface_unavailable");
		return target;
	};

	const watch = documentsHeld((sender) => () => {
		// Every surface the page held is released by its label: no list of mounted
		// surfaces is kept here, to fall out of step with the ledger. The next
		// document of the same web contents attaches afresh, on a new port.
		failed.pageGone(sender);
		surfaces.detachView(viewLabel(sender));
		ptyHost.pageGone(sender);
	});

	const restart = () => {
		noteMainActivity("terminal restart");
		ptyHost.restart();
		for (const page of webContents.getAllWebContents()) {
			if (!page.isDestroyed()) page.send(TERMINAL_CALLS.onRevived.channel);
		}
	};

	answerCalls(pageIpc(), TERMINAL_CALLS, {
		attach: async (page, channelId, request) => {
			let failedOn: MachineId | undefined;
			const { surfaceKey } = request;
			try {
				const target = targetFor(surfaceKey);
				failedOn = target.machine;
				noteMainActivity(`terminal attach ${surfaceKey}`);
				const label = viewLabel(page);
				watch(page);
				const receipt = await surfaces.attach({
					target,
					surfaceKey,
					viewLabel: label,
					size: {
						cols: request.cols,
						rows: request.rows,
						pixelWidth: request.pixelWidth,
						pixelHeight: request.pixelHeight,
					},
					route: { page, channelId },
				});
				failed.attached(surfaceKey);
				const hosted = attachments.hostedGeneration(receipt.attachmentId);
				return {
					result: ok(receipt),
					...(hosted === undefined ? {} : { hosted }),
				};
			} catch (failure: unknown) {
				if (failedOn !== undefined) {
					attachFailed(failed, surfaceKey, failedOn, page, failure, pages);
				}
				return { result: terminalRefused(terminalFailureFromPort(failure)) };
			}
		},
		detach: (page, _channelId, request) => {
			try {
				surfaces.detach({ ...request, viewLabel: viewLabel(page) });
				return ok(undefined);
			} catch (failure: unknown) {
				return terminalRefused(failure);
			}
		},
		restart: () => {
			restart();
		},
	});

	return {
		surfaces,
		restart,
		get attachmentCount() {
			return surfaces.attachmentCount;
		},
		dispose() {
			stopHearingConnections();
			stopHearingSignIns();
			failed.clear();
			surfaces.detachAll();
			stopHearing();
			for (const { kind, channel } of Object.values(TERMINAL_CALLS))
				if (kind === "call") pageIpc().removeHandler(channel);
		},
	};
}
