import { join, normalize } from "node:path";
import { isWithin } from "../model/pathWithin.js";

/**
 * Where `pathname`, an address's path still encoded, is in `folder`; undefined
 * for one outside it. Decoded before it is judged, so an encoded `/` or `..`
 * counts. Throws for one that decodes to nothing.
 *
 * The text alone: a folder a link may lead out of is asked again by its real
 * path.
 */
export function servedPath(
	folder: string,
	pathname: string,
): string | undefined {
	const base = join(folder, ".");
	const path = normalize(join(base, decodeURIComponent(pathname)));
	return isWithin(path, base) ? path : undefined;
}
