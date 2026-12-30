/**
 * The terminals whose last attach failed, waiting for their machine.
 *
 * A level, not an event: such a surface has no client and wants one, and the
 * failure it shows is about its machine as it was (not connected, a Tailscale
 * sign-in pending or not finished). When that machine connects, the surface is
 * told to attach again rather than left saying so until a person presses Retry.
 * Telling it takes it off, and its next failure puts it back.
 */

import { failureStack } from "../../model/failure.js";
import type { MachineId } from "../../model/machineId.js";
import { refusalSettled } from "./ports.js";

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

	/** Returns which failure this is, for `settled`. */
	failed(surfaceKey: string, machine: MachineId, page: Page): number {
		this.#serial += 1;
		this.#failed.set(surfaceKey, { machine, page, serial: this.#serial });
		return this.#serial;
	}

	attached(surfaceKey: string): void {
		this.#failed.delete(surfaceKey);
	}

	pageGone(page: Page): void {
		for (const [surfaceKey, surface] of this.#failed) {
			if (surface.page === page) this.#failed.delete(surfaceKey);
		}
	}

	/** The surfaces to tell now that `machine` connected. */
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
	 * The refusal `serial` is out of date (`PortFailure.settled`): the page to
	 * tell, if that refusal is still the surface's last failure.
	 */
	settled(surfaceKey: string, serial: number): Page | undefined {
		const surface = this.#failed.get(surfaceKey);
		if (surface === undefined || surface.serial !== serial) return undefined;
		this.#failed.delete(surfaceKey);
		return surface.page;
	}

	clear(): void {
		this.#failed.clear();
	}
}

interface Revivable<Page> {
	readonly gone: (page: Page) => boolean;
	readonly revive: (page: Page, surfaceKey: string) => void;
}

/**
 * Each is sent `revived` with its own surface key, on its own page: with no
 * key, on every page, it would be "Restart Terminals" for all of them.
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
 * Told to attach again once `settled` (an opening of its host in flight)
 * settles, whichever way: the runtime going from not connected to connected is
 * not the only way an opening ends, and one that ends otherwise would leave the
 * surface saying "attaches once it is there" for good.
 *
 * It does not loop. `settled` is the opening's own settling, not the gate's, so
 * the attach it causes finds that opening over: through, if it connected; and
 * if it did not, the attach runs its host's commands before the pty, which open
 * the host again and fail first while it is still not there, with nothing to
 * wait on. A refusal met while yet another opening runs waits for that one: one
 * revive per opening at most.
 */
export function reviveWhenSettled<Page>(
	failed: FailedAttaches<Page>,
	surfaceKey: string,
	/** What `FailedAttaches.failed` gave this refusal. */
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
