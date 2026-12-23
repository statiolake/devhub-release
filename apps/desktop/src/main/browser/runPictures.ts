/**
 * The pictures of pages nothing is kept of (`keeps`, `browserContainer.ts`):
 * in a folder of this run only, under the system's temporary place, readable
 * by the person alone. Each belongs to its page's container and goes when it
 * does, at most a day after it was handed to an Agent, and all of them as
 * DevHub quits. A run that ended without that (a crash) is cleared up by the
 * next: DevHub runs once for a profile, so what is there as this one starts
 * is nobody's.
 */

import { createHash } from "node:crypto";
import {
	lstatSync,
	mkdtempSync,
	readdirSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { BrowserContainer } from "../../model/browserContainer.js";

export class RunPictures {
	private readonly prefix: string;
	private folder: string | undefined;
	private readonly held = new Map<string, BrowserContainer>();

	/** `profile`: DevHub's own folder, which one DevHub has at a time. */
	constructor(
		profile: string,
		private readonly place = tmpdir(),
	) {
		const key = createHash("sha256").update(profile).digest("hex").slice(0, 16);
		this.prefix = `devhub-page-pictures-${key}-`;
		for (const name of readdirSync(place)) {
			if (!name.startsWith(this.prefix)) continue;
			const path = join(place, name);
			const stat = lstatSync(path, { throwIfNoEntry: false });
			// The place may be everyone's: only a folder of this person's.
			if (stat?.isDirectory() === true && stat.uid === process.getuid?.())
				rmSync(path, { recursive: true, force: true });
		}
	}

	/** Write one of a page of `container`, and answer where it is. */
	write(name: string, bytes: Buffer, container: BrowserContainer): string {
		// `mkdtemp` makes it for the person alone (0700).
		this.folder ??= mkdtempSync(join(this.place, this.prefix));
		const path = join(this.folder, name);
		writeFileSync(path, bytes, { mode: 0o600 });
		this.held.set(path, container);
		return path;
	}

	has(path: string): boolean {
		return this.held.has(path);
	}

	remove(path: string): void {
		this.held.delete(path);
		rmSync(path, { force: true });
	}

	/** `path` was handed to an Agent: it goes in `ms` at the latest. */
	goesIn(path: string, ms: number): void {
		setTimeout(() => {
			if (this.has(path)) this.remove(path);
		}, ms).unref();
	}

	/** The container ended: its pictures go. */
	containerEnded(container: BrowserContainer): void {
		for (const [path, own] of [...this.held])
			if (own === container) this.remove(path);
	}

	/** DevHub quits. */
	end(): void {
		this.held.clear();
		if (this.folder !== undefined)
			rmSync(this.folder, { recursive: true, force: true });
		this.folder = undefined;
	}
}
