/**
 * Which of Node.js's Linux builds a host is given (`Runtime.nodeProgram`),
 * chosen on that host from what its C library says it is
 * (`docs/bundled-binaries.md`, "Node on a host").
 *
 * The app carries every build `product.json` pins (`fetch-binaries.mjs`),
 * keyed in `out/host-tools/manifest.json` by Node's own name for it:
 *
 * - `linux-x64-glibc-217`, unofficial-builds.nodejs.org's, for every x64
 *   glibc host from 2.17 (CentOS 7, Ubuntu 18.04) up: it ran on every one
 *   tested, has libstdc++ linked in, and is about 58 MB smaller than
 *   nodejs.org's `linux-x64`, which is not carried.
 * - `linux-arm64`, nodejs.org's: glibc 2.28 and later, and the host's
 *   libstdc++. There is no glibc-217 build for arm64.
 * - `linux-<arch>-musl`, unofficial-builds.nodejs.org's, with the C++
 *   runtime it links (Alpine's `libstdc++`, `libgcc_s`) carried in its
 *   `lib/` (`fetch-binaries.mjs` puts it there), found through
 *   `LD_LIBRARY_PATH`: a bare Alpine has neither. It needs musl 1.2.3
 *   (Alpine 3.16): older musl has no `pthread_getname_np`.
 */

import { numbersAtLeast } from "../../model/versions.js";
import type { Reason } from "../../model/refusal.js";

/** What a host's C library is, as `HOST_LIBC_PROBE` reads it. */
export type HostLibc =
	| { readonly kind: "glibc"; readonly version: readonly [number, number] }
	| {
			readonly kind: "musl";
			/** From `ldd --version`; absent when the host has no `ldd`. */
			readonly version: readonly [number, number, number] | undefined;
	  }
	| { readonly kind: "unknown"; readonly said: string };

/**
 * The POSIX shell that asks a host which C library it has. `getconf` first:
 * a glibc system with the `musl` package installed also has a musl loader.
 * Then `ldd --version`, which glibc's and musl's both answer (musl's on
 * stderr), then the musl loader itself.
 */
export const HOST_LIBC_PROBE = [
	"getconf GNU_LIBC_VERSION 2>/dev/null && exit 0",
	"ldd --version 2>&1 | head -n 2",
	'for loader in /lib/ld-musl-*.so.1; do [ -e "$loader" ] && echo "musl loader $loader"; done',
	"exit 0",
].join("\n");

/** What `HOST_LIBC_PROBE` printed, read. */
export function hostLibc(report: string): HostLibc {
	const said = report.trim();
	const getconf = /^glibc (\d+)\.(\d+)/mu.exec(said);
	if (getconf !== null) {
		return { kind: "glibc", version: [Number(getconf[1]), Number(getconf[2])] };
	}
	if (/musl/iu.test(said)) {
		const version = /^Version (\d+)\.(\d+)\.(\d+)/mu.exec(said);
		return {
			kind: "musl",
			version:
				version === null
					? undefined
					: [Number(version[1]), Number(version[2]), Number(version[3])],
		};
	}
	const ldd = /^ldd .*(?:GLIBC|GNU libc).* (\d+)\.(\d+)\s*$/mu.exec(said);
	if (ldd !== null) {
		return { kind: "glibc", version: [Number(ldd[1]), Number(ldd[2])] };
	}
	return { kind: "unknown", said };
}

/** The build a host is given, or why it can be given none. */
export type NodeBuild =
	| {
			readonly kind: "build";
			/** The manifest's key: `linux-x64`, `linux-x64-musl`... */
			readonly platform: string;
			/**
			 * Added to the version for the install directory:
			 * `~/.devhub-server/node/<version><suffix>`, so a home shared
			 * between hosts of different C libraries keeps one of each.
			 */
			readonly suffix: string;
			/** Where in the install the libraries it needs are, for `LD_LIBRARY_PATH`. */
			readonly libraryDirectory: string | undefined;
	  }
	| { readonly kind: "unavailable"; readonly reason: Reason };

const GLIBC_OFFICIAL: readonly [number, number] = [2, 28];
const GLIBC_OLDEST: readonly [number, number] = [2, 17];
const MUSL_OLDEST: readonly [number, number, number] = [1, 2, 3];
/** The first Alpine with `MUSL_OLDEST`. */
const ALPINE_OLDEST = "3.16";

/** What the name of the x64 build for an old glibc ends with. */
const OLD_GLIBC_SUFFIX = "-glibc-217";

/** The build every glibc host of `architecture` is given: the manifest's key. */
export function glibcBuild(architecture: string): string {
	return `linux-${architecture}${architecture === "x64" ? OLD_GLIBC_SUFFIX : ""}`;
}

/**
 * The build for a host of `architecture` (`x64`, `arm64`, as
 * `architectureName` spells it) whose C library is `libc`. An architecture
 * DevHub carries nothing for is still named (`linux-riscv64`): the delivery
 * says which it has.
 */
export function nodeBuildFor(architecture: string, libc: HostLibc): NodeBuild {
	const base = `linux-${architecture}`;
	switch (libc.kind) {
		case "glibc": {
			const [major, minor] = libc.version;
			const said = `glibc ${String(major)}.${String(minor)}`;
			const tooOld = (on: string, needed: readonly number[]) =>
				`${on}${said} では Node.js が動きません（glibc ${needed.join(".")} 以降が必要です）。`;
			if (!numbersAtLeast(libc.version, GLIBC_OLDEST)) {
				return {
					kind: "unavailable",
					reason: {
						message: `Node needs glibc ${GLIBC_OLDEST.join(".")} or later, and this host has ${said}`,
						shown: tooOld("", GLIBC_OLDEST),
					},
				};
			}
			if (architecture === "x64") {
				return {
					kind: "build",
					platform: glibcBuild(architecture),
					suffix: OLD_GLIBC_SUFFIX,
					libraryDirectory: undefined,
				};
			}
			if (!numbersAtLeast(libc.version, GLIBC_OFFICIAL)) {
				return {
					kind: "unavailable",
					reason: {
						message:
							`Node.js publishes no ${base} build for a glibc older than ${GLIBC_OFFICIAL.join(".")} ` +
							`(only linux-x64 has one, for glibc ${GLIBC_OLDEST.join(".")}), and this host has ${said}`,
						shown: tooOld(`${base} の `, GLIBC_OFFICIAL),
					},
				};
			}
			return {
				kind: "build",
				platform: glibcBuild(architecture),
				suffix: "",
				libraryDirectory: undefined,
			};
		}
		case "musl": {
			if (
				libc.version !== undefined &&
				!numbersAtLeast(libc.version, MUSL_OLDEST)
			) {
				return {
					kind: "unavailable",
					reason: {
						message:
							`Node's musl build needs musl ${MUSL_OLDEST.join(".")} or later (Alpine ${ALPINE_OLDEST}), and ` +
							`this host has musl ${libc.version.join(".")}`,
						shown: `musl ${libc.version.join(".")} では Node.js が動きません（musl ${MUSL_OLDEST.join(".")} 以降、Alpine なら ${ALPINE_OLDEST} 以降が必要です）。`,
					},
				};
			}
			return {
				kind: "build",
				platform: `${base}-musl`,
				suffix: "-musl",
				libraryDirectory: "lib",
			};
		}
		case "unknown":
			return {
				kind: "unavailable",
				reason: {
					message:
						"DevHub cannot tell which C library this host has, so not which " +
						"Node runs there (getconf GNU_LIBC_VERSION and ldd --version said " +
						`${libc.said.length === 0 ? "nothing" : JSON.stringify(libc.said)})`,
					shown:
						"C ライブラリの種類がわからないため、動く Node.js を選べません（getconf GNU_LIBC_VERSION と ldd --version が答えません）。",
				},
			};
	}
}
