import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { APP_ROOT, cliBinaryPath, nativeHelperPath } from "./appRoot.js";
import { answersVersion, versionAnswer } from "./toolVersion.js";

describe("APP_ROOT", () => {
	it("is apps/desktop in a checkout", () => {
		const here = dirname(fileURLToPath(import.meta.url));
		expect(resolve(APP_ROOT)).toBe(resolve(here, "..", "..", ".."));
		expect(resolve(APP_ROOT).endsWith(join("apps", "desktop"))).toBe(true);
	});

	it("is where every native helper is looked for", () => {
		expect(nativeHelperPath("footprint")).toBe(
			join(APP_ROOT, "out", "native", "devhub-footprint"),
		);
	});

	it("is where the build leaves the devhub binary, by platform", () => {
		expect(cliBinaryPath("darwin-arm64")).toBe(
			join(APP_ROOT, "out", "cli", "darwin-arm64", "devhub"),
		);
		expect(cliBinaryPath()).toBe(
			cliBinaryPath(`${process.platform}-${process.arch}`),
		);
	});
});

describe("the version a bundled tool answers with", () => {
	it("is read off its first line, and nothing that only begins like it", () => {
		const { flag, says } = versionAnswer("openssh", "10.6p2");
		expect([flag, says]).toEqual(["-V", "OpenSSH_10.6p2"]);
		expect(answersVersion("OpenSSH_10.6p2, LibreSSL 4.4.1\n", says)).toBe(true);
		expect(answersVersion("OpenSSH_10.6p21, LibreSSL 4.4.1", says)).toBe(false);
		expect(answersVersion("OpenSSH_9.9p1, LibreSSL 3.3.6", says)).toBe(false);
		expect(answersVersion("tmux 3.7c+devhub.1", "tmux 3.7c")).toBe(false);
		expect(answersVersion("", says)).toBe(false);
	});
});
