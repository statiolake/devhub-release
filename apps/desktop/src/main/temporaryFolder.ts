/** Work that needs files of its own on disk for as long as it lasts. */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** Do `work` in a new folder, `devhub-<name>-…` in the system's temporary one: deleted, whole, as the work ends. */
export async function inTemporaryFolder<T>(
	name: string,
	work: (directory: string) => Promise<T>,
): Promise<T> {
	const directory = await mkdtemp(join(tmpdir(), `devhub-${name}-`));
	try {
		return await work(directory);
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
}
