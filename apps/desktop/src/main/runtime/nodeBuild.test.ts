/**
 * Which Node build a host is given (`nodeBuild.ts`), from what real hosts'
 * C libraries printed for `HOST_LIBC_PROBE` (captured from each distribution's
 * image; `docs/bundled-binaries.md`, "Node on a host").
 */

import { describe, expect, it } from "vitest";
import { hostLibc, nodeBuildFor } from "./nodeBuild.js";

/** What each host printed. Alpine's `getconf` fails; its `ldd` is musl's. */
const SAID = {
	centos7: "glibc 2.17\n",
	ubuntu1804: "glibc 2.27\n",
	debian10: "glibc 2.28\n",
	debian12: "glibc 2.36\n",
	alpine312:
		"musl libc (x86_64)\nVersion 1.1.24\nmusl loader /lib/ld-musl-x86_64.so.1\n",
	alpine316:
		"musl libc (x86_64)\nVersion 1.2.3\nmusl loader /lib/ld-musl-x86_64.so.1\n",
	alpine322:
		"musl libc (x86_64)\nVersion 1.2.5\nmusl loader /lib/ld-musl-x86_64.so.1\n",
	// No getconf (a minimal image): glibc's ldd says it.
	lddOnly:
		"sh: 1: getconf: not found\nldd (Ubuntu GLIBC 2.27-3ubuntu1.6) 2.27\nCopyright (C) 2018 Free Software Foundation, Inc.\n",
	// A musl with no ldd: the loader alone.
	loaderOnly: "sh: ldd: not found\nmusl loader /lib/ld-musl-aarch64.so.1\n",
	nothing: "sh: ldd: not found\n",
};

describe("what a host's C library says", () => {
	it("reads glibc from getconf, musl from ldd or its loader", () => {
		expect(hostLibc(SAID.centos7)).toEqual({ kind: "glibc", version: [2, 17] });
		expect(hostLibc(SAID.debian12)).toEqual({
			kind: "glibc",
			version: [2, 36],
		});
		expect(hostLibc(SAID.alpine322)).toEqual({
			kind: "musl",
			version: [1, 2, 5],
		});
		expect(hostLibc(SAID.lddOnly)).toEqual({ kind: "glibc", version: [2, 27] });
		expect(hostLibc(SAID.loaderOnly)).toEqual({
			kind: "musl",
			version: undefined,
		});
		expect(hostLibc(SAID.nothing)).toEqual({
			kind: "unknown",
			said: "sh: ldd: not found",
		});
	});
});

describe("the Node build a host is given", () => {
	const build = (architecture: string, said: string) =>
		nodeBuildFor(architecture, hostLibc(said));

	it("is the glibc-217 build on every x64 glibc host from 2.17, in one directory", () => {
		for (const said of [
			SAID.centos7,
			SAID.ubuntu1804,
			SAID.lddOnly,
			SAID.debian10,
			SAID.debian12,
		]) {
			expect(build("x64", said)).toEqual({
				kind: "build",
				platform: "linux-x64-glibc-217",
				suffix: "-glibc-217",
				libraryDirectory: undefined,
			});
		}
	});

	it("is nodejs.org's from glibc 2.28 on arm64, and none for an older glibc", () => {
		for (const said of [SAID.debian10, SAID.debian12]) {
			expect(build("arm64", said)).toEqual({
				kind: "build",
				platform: "linux-arm64",
				suffix: "",
				libraryDirectory: undefined,
			});
		}
		const arm = build("arm64", SAID.ubuntu1804);
		expect(arm.kind === "unavailable" && arm.reason.message).toMatch(
			/no linux-arm64 build for a glibc older than 2\.28.*glibc 2\.27/u,
		);
	});

	it("is none below glibc 2.17", () => {
		const old = build("x64", "glibc 2.12\n");
		expect(old.kind === "unavailable" && old.reason.message).toMatch(
			/glibc 2\.17 or later.*2\.12/u,
		);
	});

	it("is the musl build, with its lib/, from musl 1.2.3 on either architecture", () => {
		for (const said of [SAID.alpine316, SAID.alpine322, SAID.loaderOnly]) {
			for (const architecture of ["x64", "arm64"]) {
				expect(build(architecture, said)).toEqual({
					kind: "build",
					platform: `linux-${architecture}-musl`,
					suffix: "-musl",
					libraryDirectory: "lib",
				});
			}
		}
		const old = build("x64", SAID.alpine312);
		expect(old.kind === "unavailable" && old.reason.message).toMatch(
			/musl 1\.2\.3 or later \(Alpine 3\.16\).*musl 1\.1\.24/u,
		);
	});

	it("is none when the host does not say", () => {
		const said = build("x64", SAID.nothing);
		expect(said.kind === "unavailable" && said.reason.message).toMatch(
			/cannot tell.*ldd: not found/u,
		);
	});

	it("never calls the host this machine: the delivery names it", () => {
		for (const [architecture, said] of [
			["x64", "glibc 2.12\n"],
			["arm64", SAID.ubuntu1804],
			["x64", SAID.alpine312],
			["x64", SAID.nothing],
		] as const) {
			const none = build(architecture, said);
			expect(none.kind === "unavailable" && none.reason.shown).toMatch(
				/^(?!.*このマシン).*Node\.js/u,
			);
		}
	});

	it("names an architecture DevHub carries nothing for, for the delivery to refuse", () => {
		expect(build("riscv64", SAID.debian12)).toMatchObject({
			platform: "linux-riscv64",
		});
	});
});
