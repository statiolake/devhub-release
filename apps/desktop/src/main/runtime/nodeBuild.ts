/**
 * Which of Node.js's Linux builds a host is given: `docs/bundled-binaries.md`,
 * "Node on a host", with why, and why the C library is asked for in this order.
 */

import { numbersAtLeast } from "../../model/versions.js";
import type { Reason } from "../../model/refusal.js";

export type HostLibc =
	| { readonly kind: "glibc"; readonly version: readonly [number, number] }
	| {
			readonly kind: "musl";
			/** Absent when the host has no `ldd`. */
			readonly version: readonly [number, number, number] | undefined;
	  }
	| { readonly kind: "unknown"; readonly said: string };

export const HOST_LIBC_PROBE = [
	"getconf GNU_LIBC_VERSION 2>/dev/null && exit 0",
	"ldd --version 2>&1 | head -n 2",
	'for loader in /lib/ld-musl-*.so.1; do [ -e "$loader" ] && echo "musl loader $loader"; done',
	"exit 0",
].join("\n");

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

export type NodeBuild =
	| {
			readonly kind: "build";
			/** The manifest's key: `linux-x64`, `linux-x64-musl`... */
			readonly platform: string;
			/**
			 * Added to the version for the install directory
			 * (`docs/bundled-binaries.md`).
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

/** The manifest's key. */
export function glibcBuild(architecture: string): string {
	return `linux-${architecture}${architecture === "x64" ? OLD_GLIBC_SUFFIX : ""}`;
}

/**
 * `architecture` is as `architectureName` spells it. One DevHub carries nothing
 * for is still named (`linux-riscv64`): the delivery says which it has.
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
