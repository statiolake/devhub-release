/**
 * Which DevHub a folder under a home that several share belongs to: two
 * profiles on this machine reach the same `~/.devhub`, here and on a host, and
 * neither may take the other's scripts, Agents or sockets for its own.
 *
 * A profile has two names there, one for each kind of folder, and they stay
 * two: something that outlives DevHub goes on using each (an Agent's host is
 * found again by the name of its folder; an Agent that runs has its ssh
 * socket's path in its environment), so to spell either anew is to cut that
 * off. Both are digests: a path is this machine's own business.
 */

import { sha256Hex } from "../../model/sha256.js";

/**
 * What DevHub writes on a machine is filed under: the control socket's path,
 * which is what a `devhub` there comes back to.
 */
export function remoteProfileTag(controlSocketPath: string): string {
	return sha256Hex(controlSocketPath, 12);
}

/**
 * What this machine's sockets are filed under where the data folder's own
 * path is too long for one (`~/.devhub/<use>/<tag>`): that folder, in eight
 * characters, since a socket's path has few to spare.
 */
export function socketProfileTag(userDataDirectory: string): string {
	return sha256Hex(userDataDirectory, 8);
}

/** Whether `tag` is one of them: no other word may name a folder that is swept. */
export function isProfileTag(tag: string): boolean {
	return /^[0-9a-f]+$/u.test(tag);
}
