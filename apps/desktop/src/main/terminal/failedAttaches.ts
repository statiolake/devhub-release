/**
 * The terminals whose last attach failed, waiting for their machine.
 *
 * A level, not an event: such a surface has no client and wants one, and the
 * failure it shows is about its machine as it was — not connected, a
 * Tailscale sign-in pending or not finished. When that machine connects, the
 * failure is out of date, so the surface is told to attach again rather than
 * left saying so until a person presses Retry. An attach that succeeds, or a
 * page that goes, takes a surface off; telling it takes it off too, and its
 * next failure puts it back.
 */

import { failureStack } from "../../model/failure.js";
import type { MachineId } from "../../model/machineId.js";
import { refusalSettled } from "./ports.js";

/** A surface whose attach is worth trying again, and its page. */
interface DueSurface<Page> {
	readonly surfaceKey: string;
	readonly page: Page;
}

export class FailedAttaches<Page> {
	readonly #failed = new Map<
		string,
		{
			readonly machine: MachineId;
			readonly page: Page;
			readonly serial: number;
		}
	>();
	#serial = 0;

	/**
	 * `surfaceKey`'s attach, from `page`, failed on `machine`. Returns which
	 * failure this is, for `settled`.
	 */
	failed(surfaceKey: string, machine: MachineId, page: Page): number {
		this.#serial += 1;
		this.#failed.set(surfaceKey, { machine, page, serial: this.#serial });
		return this.#serial;
	}

	/** `surfaceKey` has a client. */
	attached(surfaceKey: string): void {
		this.#failed.delete(surfaceKey);
	}

	/** A page went, and its surfaces with it. */
	pageGone(page: Page): void {
		for (const [surfaceKey, surface] of this.#failed) {
			if (surface.page === page) this.#failed.delete(surfaceKey);
		}
	}

	/** `machine` connected: the surfaces to tell, each with its page. */
	connected(machine: MachineId): readonly DueSurface<Page>[] {
		const due: DueSurface<Page>[] = [];
		for (const [surfaceKey, surface] of this.#failed) {
			if (surface.machine !== machine) continue;
			this.#failed.delete(surfaceKey);
			due.push({ surfaceKey, page: surface.page });
		}
		return due;
	}

	/**
	 * `surfaceKey`'s refusal `serial` is out of date (`PortFailure.settled`):
	 * its page, to tell, if that refusal is still the surface's last
	 * failure. Once: telling takes it off.
	 */
	settled(surfaceKey: string, serial: number): Page | undefined {
		const surface = this.#failed.get(surfaceKey);
		// A later failure, for whatever reason, is not this refusal's.
		if (surface === undefined || surface.serial !== serial) return undefined;
		this.#failed.delete(surfaceKey);
		return surface.page;
	}

	clear(): void {
		this.#failed.clear();
	}
}

/** Whether a page is gone, and how its surface is attached again. */
interface Revivable<Page> {
	readonly gone: (page: Page) => boolean;
	readonly revive: (page: Page, surfaceKey: string) => void;
}

/**
 * What a machine connecting does to the terminals waiting on it: each is
 * sent `revived` with its own surface key, on its own page — not every
 * page, and not with no key, which is "Restart Terminals" for all of them.
 */
export function reviveOnConnect<Page>(
	failed: FailedAttaches<Page>,
	page: Revivable<Page>,
): (machine: MachineId) => void {
	return (machine) => {
		for (const { surfaceKey, page: each } of failed.connected(machine)) {
			if (page.gone(each)) continue;
			page.revive(each, surfaceKey);
		}
	};
}

/**
 * A surface refused until `settled` (an opening of its host in flight) is
 * told to attach again once it settles, whichever way: the runtime going
 * from not connected to connected is not the only way an opening ends, and
 * one that ends otherwise would leave the surface saying "attaches once it
 * is there" for good.
 *
 * It does not loop. `settled` is the opening's own settling, not the
 * gate's, so the attach it causes finds that opening over: through, if it
 * connected; and if it did not, the attach runs its host's commands before
 * the pty, which open the host again and fail first while it is still not
 * there, with nothing to wait on. A refusal met while yet another opening
 * runs waits for that one: one revive per opening at most.
 */
export function reviveWhenSettled<Page>(
	failed: FailedAttaches<Page>,
	surfaceKey: string,
	/** The failure `FailedAttaches.failed` recorded for this refusal. */
	serial: number,
	settled: Promise<void>,
	page: Revivable<Page>,
): void {
	void settled
		.then(() => {
			const each = failed.settled(surfaceKey, serial);
			if (each === undefined || page.gone(each)) return;
			page.revive(each, surfaceKey);
		})
		.catch((error: unknown) => {
			console.error(
				`[devhub] asking terminal ${surfaceKey} to attach again failed`,
				failureStack(error),
			);
		});
}

/**
 * An attach of `surfaceKey`, from `page`, failed on `machine`: written down,
 * and — when what refused it holds only until an opening settles, however
 * deep in its causes that is said — told to attach again then.
 */
export function attachFailed<Page>(
	failed: FailedAttaches<Page>,
	surfaceKey: string,
	machine: MachineId,
	sender: Page,
	failure: unknown,
	page: Revivable<Page>,
): void {
	const serial = failed.failed(surfaceKey, machine, sender);
	const settled = refusalSettled(failure);
	if (settled === undefined) return;
	reviveWhenSettled(failed, surfaceKey, serial, settled, page);
}
