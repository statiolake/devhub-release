/**
 * Which directory a profile's sockets go in: DevHub's data folder, or a short
 * one under the home folder when a socket's path there would be too long.
 */

import { LIVE_DIRECTORY } from "./machineHome.js";
import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { type Reason, Refusal } from "../../model/refusal.js";

/**
 * The longest path a Unix socket can have on `platform`, in bytes: the
 * kernel's `sun_path` (108 on Linux, 104 on macOS) less the NUL that ends it.
 * OpenSSH takes a path up to the same length. No margin is kept: a caller
 * names the longest name its sockets have, whole.
 */
export const socketPathMost = (platform: NodeJS.Platform): number =>
	platform === "linux" ? 107 : 103;

/** Whether `name` in `directory` is a path a socket can have. */
export function socketFits(
	directory: string,
	name: string,
	platform: NodeJS.Platform = process.platform,
): boolean {
	return (
		Buffer.byteLength(join(directory, name), "utf8") <= socketPathMost(platform)
	);
}

/** Where a profile's sockets go, and why none can be made there, if none can. */
export interface SocketPlace {
	readonly directory: string;
	/** Neither directory is short enough: no socket is to be bound or named in `directory`. */
	readonly refusal: Refusal | undefined;
}

/**
 * `<userData>/<folder>`, because every other resource DevHub keys on the
 * profile; or, when `longest`, the longest name put in it, makes a path of more
 * than a socket can have (`socketPathMost`), `~/.devhub/<folder>/<profile>`,
 * short on any machine with an ordinary home folder. Too long in both, the
 * place comes with the refusal: a socket is never bound there, because Node
 * cuts a path that is too long and listens at another name without a word.
 */
export function chooseSocketDirectory(asked: {
	readonly userDataDirectory: string;
	readonly home: string;
	readonly folder: string;
	readonly longest: string;
	readonly platform?: NodeJS.Platform;
	/** What the sockets are for, to each reader: `ssh control`, `ssh の接続に使う`. */
	readonly use: Reason;
}): SocketPlace {
	const preferred = join(asked.userDataDirectory, asked.folder);
	const fallback = join(
		asked.home,
		LIVE_DIRECTORY.sockets(asked.folder, profileTag(asked.userDataDirectory)),
	);
	const platform = asked.platform ?? process.platform;
	const fits = (directory: string) =>
		socketFits(directory, asked.longest, platform);
	const directory = fits(preferred) ? preferred : fallback;
	return {
		directory,
		refusal: fits(directory)
			? undefined
			: tooLong(asked, preferred, fallback, socketPathMost(platform)),
	};
}

function tooLong(
	asked: {
		readonly longest: string;
		readonly use: Reason;
		readonly home: string;
		readonly userDataDirectory: string;
	},
	preferred: string,
	fallback: string,
	most: number,
): Refusal {
	const bytes = (directory: string) =>
		Buffer.byteLength(join(directory, asked.longest), "utf8");
	const data = bytes(preferred);
	const home = bytes(fallback);
	const limit = String(most);
	return new Refusal(
		`no ${asked.use.message} socket fits: a socket's path in ${preferred} would be ${String(data)} bytes, ` +
			`and in ${fallback} ${String(home)} bytes, both longer than ${limit} bytes. ` +
			`Retrying changes nothing: the person starts DevHub again with a home folder (HOME, now ${asked.home}) ` +
			`at least ${String(home - most)} bytes shorter, or with --user-data-dir=<a folder whose path is at least ` +
			`${String(data - most)} bytes shorter than ${asked.userDataDirectory}>, which is a new, empty data folder`,
		`${asked.use.shown}ソケットを置ける場所がありません。ソケットのパスは ${limit} バイトまでですが、` +
			`${preferred} に置くと ${String(data)} バイト（${String(data - most)} バイト超過）、` +
			`${fallback} に置くと ${String(home)} バイト（${String(home - most)} バイト超過）になります。` +
			`ホームフォルダ（HOME、いまは ${asked.home}）のパスを ${String(home - most)} バイト以上短くして DevHub を起動し直してください。` +
			`ホームフォルダを変えられなければ、データフォルダ（いまは ${asked.userDataDirectory}）より ${String(data - most)} バイト以上短いパスのフォルダを ` +
			`--user-data-dir=<フォルダ> で指定して起動してください（新しいデータフォルダなので、いまのワークスペースやエージェントは引き継がれません）。`,
	);
}

/**
 * Which DevHub a directory under the shared `~/.devhub` belongs to.
 *
 * A socket's name says nothing about DevHub: `%C` hashes the *connection*
 * (local host, remote host, port, user), so two profiles reaching the same host
 * expand to the same name, and a second DevHub would adopt the first one's
 * master. Eight hex characters of the user data directory, because this
 * directory is for when the full path was too long.
 */
function profileTag(userDataDirectory: string): string {
	return createHash("sha256")
		.update(userDataDirectory)
		.digest("hex")
		.slice(0, 8);
}
