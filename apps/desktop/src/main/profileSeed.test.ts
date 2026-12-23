import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DEFAULT_PROFILE, profileLocations } from "../model/profile.js";
import { makeScratchDir, removeScratchDir } from "../model/scratch.testKit.js";
import { seedProfileSettings } from "./profileSeed.js";

describe("a new profile's first settings", () => {
	let home: string;

	const production = () => profileLocations(DEFAULT_PROFILE, home, {});
	const dev = () => profileLocations("dev", home, {});

	function writeProduction(contents: string): string {
		const directory = production().configDirectory;
		mkdirSync(directory, { recursive: true });
		const file = join(directory, "settings.toml");
		writeFileSync(file, contents);
		return file;
	}

	beforeEach(() => {
		home = makeScratchDir("profile-seed");
	});

	afterEach(() => {
		removeScratchDir(home);
	});

	it("copies the production settings on a first launch", () => {
		writeProduction('[runtimes]\nshell = "/bin/zsh"\n');
		const outcome = seedProfileSettings(dev(), production());
		expect(outcome.kind).toBe("copied");
		expect(
			readFileSync(join(dev().configDirectory, "settings.toml"), "utf8"),
		).toBe('[runtimes]\nshell = "/bin/zsh"\n');
	});

	it("seeds a profile that has only a settings file at a retired name, and says that one is not read", () => {
		writeProduction('[runtimes]\nshell = "/bin/zsh"\n');
		mkdirSync(dev().configDirectory, { recursive: true });
		const old = join(dev().configDirectory, "config.toml");
		writeFileSync(old, '[runtimes]\nshell = "/bin/bash"\n');
		const outcome = seedProfileSettings(dev(), production());
		expect(outcome).toMatchObject({ kind: "copied", notRead: [old] });
		expect(
			readFileSync(join(dev().configDirectory, "settings.toml"), "utf8"),
		).toBe('[runtimes]\nshell = "/bin/zsh"\n');
	});

	it("copies editor-settings.toml with them when there is one", () => {
		writeProduction("[editor]\n");
		writeFileSync(
			join(production().configDirectory, "editor-settings.toml"),
			'"gopls.staticcheck" = true\n',
		);
		seedProfileSettings(dev(), production());
		expect(
			readFileSync(join(dev().configDirectory, "editor-settings.toml"), "utf8"),
		).toBe('"gopls.staticcheck" = true\n');
	});

	/** A copy, so that the two profiles can drift — which is the point of one. */
	it("copies rather than links, so a later edit reaches one profile only", () => {
		const source = writeProduction("first\n");
		seedProfileSettings(dev(), production());
		writeFileSync(source, "second\n");
		expect(
			readFileSync(join(dev().configDirectory, "settings.toml"), "utf8"),
		).toBe("first\n");
	});

	it("leaves settings the profile already has alone", () => {
		writeProduction("production\n");
		mkdirSync(dev().configDirectory, { recursive: true });
		writeFileSync(join(dev().configDirectory, "settings.toml"), "mine\n");
		expect(seedProfileSettings(dev(), production()).kind).toBe(
			"already-configured",
		);
		expect(
			readFileSync(join(dev().configDirectory, "settings.toml"), "utf8"),
		).toBe("mine\n");
	});

	it("does nothing when there is no production configuration to copy", () => {
		expect(seedProfileSettings(dev(), production()).kind).toBe(
			"nothing-to-copy",
		);
	});

	it("never touches the default profile's own directory", () => {
		writeProduction("production\n");
		expect(seedProfileSettings(production(), production()).kind).toBe(
			"default-profile",
		);
	});
});
