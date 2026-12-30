import { LIVE_DIRECTORY } from "./machineHome.js";
import { Buffer } from "node:buffer";
import { socketProfileTag } from "./profileTag.js";
import { join } from "node:path";
import { type Reason, Refusal } from "../../model/refusal.js";

/**
 * The kernel's `sun_path` (108 on Linux, 104 on macOS) less the NUL that ends
 * it. OpenSSH takes a path up to the same length.
 */
export const socketPathMost = (platform: NodeJS.Platform): number =>
	platform === "linux" ? 107 : 103;

export function socketFits(
	directory: string,
	name: string,
	platform: NodeJS.Platform = process.platform,
): boolean {
	return (
		Buffer.byteLength(join(directory, name), "utf8") <= socketPathMost(platform)
	);
}

export interface SocketPlace {
	readonly directory: string;
	/**
	 * Neither directory is short enough: no socket is to be bound or named in
	 * `directory`.
	 */
	readonly refusal: Refusal | undefined;
}

/**
 * `longest`: the longest name one of the sockets has, whole, since no margin is
 * kept. `use`: for the refusal.
 */
interface SocketAsk {
	readonly userDataDirectory: string;
	readonly home: string;
	readonly longest: string;
	readonly use: Reason;
}

/**
 * `<userData>/<folder>`, or `~/.devhub/<folder>/<profile>` where a path in that
 * would be too long. Too long in both, the place comes with the refusal: a
 * socket is never bound there, because Node cuts a path that is too long and
 * listens at another name without a word.
 */
export function chooseSocketDirectory(
	asked: SocketAsk & {
		readonly folder: string;
		readonly platform?: NodeJS.Platform;
	},
): SocketPlace {
	const preferred = join(asked.userDataDirectory, asked.folder);
	const fallback = join(
		asked.home,
		LIVE_DIRECTORY.sockets(
			asked.folder,
			socketProfileTag(asked.userDataDirectory),
		),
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
	asked: SocketAsk,
	preferred: string,
	fallback: string,
	most: number,
): Refusal {
	const bytes = (directory: string) =>
		Buffer.byteLength(join(directory, asked.longest), "utf8");
	const data = bytes(preferred);
	const home = bytes(fallback);
	const limit = String(most);
	const over = (folder: string, bytes: number): string =>
		`${folder} に置くと ${String(bytes)} バイト（${String(bytes - most)} バイト超過）`;
	return new Refusal(
		`no ${asked.use.message} socket fits: a socket's path in ${preferred} would be ${String(data)} bytes, ` +
			`and in ${fallback} ${String(home)} bytes, both longer than ${limit} bytes. ` +
			`Retrying changes nothing: the person starts DevHub again with a home folder (HOME, now ${asked.home}) ` +
			`at least ${String(home - most)} bytes shorter, or with --user-data-dir=<a folder whose path is at least ` +
			`${String(data - most)} bytes shorter than ${asked.userDataDirectory}>, which is a new, empty data folder`,
		`${asked.use.shown}ソケットを置ける場所がありません。ソケットのパスは ${limit} バイトまでですが、` +
			`${over(preferred, data)}、` +
			`${over(fallback, home)}になります。` +
			`ホームフォルダ（HOME、いまは ${asked.home}）のパスを ${String(home - most)} バイト以上短くして DevHub を起動し直してください。` +
			`ホームフォルダを変えられなければ、データフォルダ（いまは ${asked.userDataDirectory}）より ${String(data - most)} バイト以上短いパスのフォルダを ` +
			`--user-data-dir=<フォルダ> で指定して起動してください（新しいデータフォルダなので、いまのワークスペースやエージェントは引き継がれません）。`,
	);
}
