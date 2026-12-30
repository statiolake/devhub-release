/**
 * The pictures of pages nothing is kept of (`keeps`, `browserContainer.ts`):
 * in a folder of this run only, under the system's temporary place, readable
 * by the person alone. Each belongs to its page's container and goes when it
 * does, at most a day after it was handed to an Agent, and all of them as
 * DevHub quits. A run that ended without that (a crash) is cleared up by the
 * next: DevHub runs once for a profile, so what is there as this one starts
 * is nobody's. Its folder has one name for a profile, so clearing up looks at
 * that name and never through the temporary place, which may hold very much.
 */

import { PRIVATE_FILE, PRIVATE_FOLDER } from "../../model/atomicFile.js";
import { sha256Hex } from "../../model/sha256.js";
import {
	existsSync,
	lstatSync,
	mkdirSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export class RunPictures {
	private readonly folder: string;
	private made = false;
	private readonly held = new Set<string>();

	/** `profile`: DevHub's own folder, which one DevHub has at a time. */
	constructor(profile: string, place = tmpdir()) {
		const key = sha256Hex(profile, 16);
		this.folder = join(place, `devhub-page-pictures-${key}`);
		const stat = lstatSync(this.folder, { throwIfNoEntry: false });
		// The place may be everyone's: only a folder of this person's.
		if (stat?.isDirectory() === true && stat.uid === process.getuid?.())
			rmSync(this.folder, { recursive: true, force: true });
	}

	/**
	 * Write one, and answer where it is. `containerGone`: aborts as its page's
	 * container ends.
	 */
	write(name: string, bytes: Buffer, containerGone: AbortSignal): string {
		// Made here or not at all: one that is there is somebody else's, or a
		// link to elsewhere, and nothing is written in it.
		// The system may clear its temporary place while DevHub runs.
		if (!this.made || !existsSync(this.folder))
			mkdirSync(this.folder, { mode: PRIVATE_FOLDER });
		this.made = true;
		const path = join(this.folder, name);
		writeFileSync(path, bytes, { mode: PRIVATE_FILE });
		this.held.add(path);
		containerGone.addEventListener("abort", () => this.removeHeld(path), {
			once: true,
		});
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
		setTimeout(() => this.removeHeld(path), ms).unref();
	}

	private removeHeld(path: string): void {
		if (this.has(path)) this.remove(path);
	}

	/** DevHub quits. */
	end(): void {
		this.held.clear();
		if (this.made) rmSync(this.folder, { recursive: true, force: true });
		this.made = false;
	}
}
