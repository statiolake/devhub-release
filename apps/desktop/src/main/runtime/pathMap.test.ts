import { describe, expect, it } from "vitest";
import { mountsFromInspect, type ContainerMount } from "./dockerJson.js";
import { IDENTITY_PATH_MAP, pathMapFromMounts } from "./pathMap.js";

const bind = (source: string, destination: string): ContainerMount => ({
	type: "bind",
	source,
	destination,
});
const volume = (destination: string): ContainerMount => ({
	type: "volume",
	source: "/var/lib/docker/volumes/x/_data",
	destination,
});

describe("PathMap", () => {
	it("is the identity without a container, refusing a relative path", () => {
		expect(IDENTITY_PATH_MAP.mounts).toBeUndefined();
		expect(IDENTITY_PATH_MAP.toToolchain("/a/b/")).toBe("/a/b");
		expect(IDENTITY_PATH_MAP.toMachine("/a/./c/../b")).toBe("/a/b");
		expect(IDENTITY_PATH_MAP.toToolchain("a/b")).toBeUndefined();
	});

	const nested = pathMapFromMounts([
		bind("/home/me/app", "/workspaces/app"),
		bind("/home/me/cache", "/workspaces/app/.cache"),
		volume("/workspaces/app/node_modules"),
		bind("/home/me/.gitconfig", "/root/.gitconfig"),
		bind("/home/me/data/", "/data/"),
	]);

	it.each([
		// [machine, toolchain]: both ways
		["/home/me/app", "/workspaces/app"],
		["/home/me/app/src/main.rs", "/workspaces/app/src/main.rs"],
		["/home/me/cache/x", "/workspaces/app/.cache/x"],
		["/home/me/.gitconfig", "/root/.gitconfig"],
		["/home/me/data/a", "/data/a"],
	])("maps %s and %s both ways", (machine, toolchain) => {
		expect(nested.toToolchain(machine)).toBe(toolchain);
		expect(nested.toMachine(toolchain)).toBe(machine);
	});

	it.each([
		// a sibling that shares a prefix but not a component
		["/home/me/application/x", "toToolchain"],
		["/workspaces/apple", "toMachine"],
		// outside every mount
		["/etc/hosts", "toMachine"],
		["/usr/lib/rustlib/src/lib.rs", "toMachine"],
		["/tmp/elsewhere", "toToolchain"],
		// inside a volume: not on the machine
		["/workspaces/app/node_modules/x/index.js", "toMachine"],
		// on the machine, but hidden in the container by the volume
		["/home/me/app/node_modules/x/index.js", "toToolchain"],
		// the outer bind's own copy of a place a deeper bind covers
		["/home/me/app/.cache/x", "toToolchain"],
		// relative
		["workspaces/app", "toMachine"],
	] as const)("maps %s nowhere (%s)", (path, direction) => {
		expect(nested[direction](path)).toBeUndefined();
	});

	it("maps through a root mount on either side", () => {
		const rootIn = pathMapFromMounts([bind("/", "/host")]);
		expect(rootIn.toToolchain("/etc/x")).toBe("/host/etc/x");
		expect(rootIn.toToolchain("/")).toBe("/host");
		expect(rootIn.toMachine("/host/etc/x")).toBe("/etc/x");
		expect(rootIn.toMachine("/hostile")).toBeUndefined();
		const rootOut = pathMapFromMounts([bind("/srv/root", "/")]);
		expect(rootOut.toMachine("/etc/x")).toBe("/srv/root/etc/x");
		expect(rootOut.toToolchain("/srv/root/etc/x")).toBe("/etc/x");
	});

	it("takes one machine folder bound twice in through the first, out from both", () => {
		const twice = pathMapFromMounts([
			bind("/home/me/app", "/a"),
			bind("/home/me/app", "/b"),
		]);
		expect(twice.toToolchain("/home/me/app/x")).toBe("/a/x");
		expect(twice.toMachine("/a/x")).toBe("/home/me/app/x");
		expect(twice.toMachine("/b/x")).toBe("/home/me/app/x");
	});

	it("refuses a mount between paths that are not absolute", () => {
		expect(() => pathMapFromMounts([bind("app", "/w")])).toThrow(
			/not between absolute paths/,
		);
		expect(() => pathMapFromMounts([volume("w")])).toThrow(
			/not between absolute paths/,
		);
	});
});

describe("mountsFromInspect", () => {
	it("reads docker inspect's Mounts", () => {
		const mounts = mountsFromInspect(
			JSON.parse(`[
				{"Type":"bind","Source":"/home/me/app","Destination":"/workspaces/app","Mode":"","RW":true,"Propagation":"rprivate"},
				{"Type":"volume","Name":"nm","Source":"/var/lib/docker/volumes/nm/_data","Destination":"/workspaces/app/node_modules","Driver":"local","Mode":"z","RW":true},
				{"Type":"tmpfs","Destination":"/run/x"}
			]`),
		);
		expect(mounts).toEqual([
			bind("/home/me/app", "/workspaces/app"),
			{
				type: "volume",
				source: "/var/lib/docker/volumes/nm/_data",
				destination: "/workspaces/app/node_modules",
			},
			{ type: "tmpfs", source: "", destination: "/run/x" },
		]);
		const map = pathMapFromMounts(mounts);
		expect(map.toMachine("/run/x/y")).toBeUndefined();
	});

	it("reads null as no mounts and refuses what it does not understand", () => {
		expect(mountsFromInspect(null)).toEqual([]);
		expect(() => mountsFromInspect({})).toThrow(/not a list/);
		expect(() => mountsFromInspect([1])).toThrow(/not an object/);
		expect(() => mountsFromInspect([{ Type: "bind" }])).toThrow(
			/no Type, Source or Destination/,
		);
	});
});
