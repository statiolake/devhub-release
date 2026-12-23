import { describe, expect, it } from "vitest";
import { machineOfHost, THIS_MACHINE } from "../../model/machineId.js";
import { ownFolders } from "./ownFolders.js";

const HOME = "/home/user";
const LINKS: Readonly<Record<string, string>> = {
	"/home/user/.config/devhub": "/home/user/dotfiles/devhub",
};

/** A machine that has `there`; `asked` is what it was asked of. */
function machine(there: readonly string[]) {
	const asked: string[] = [];
	return {
		asked,
		stat: (path: string) => {
			asked.push(path);
			return Promise.resolve(
				there.includes(path) ? ("directory" as const) : ("absent" as const),
			);
		},
		realpath: (path: string) => Promise.resolve(LINKS[path] ?? path),
	};
}

const HERE = [
	"/home/user/.config/devhub",
	"/data/DevHub",
	"/data/DevHub/editor/devhub",
];

describe("ownFolders", () => {
	it("names those that are there, by where they really are, the outermost alone", async () => {
		const here = machine([...HERE, "/home/user/.devhub"]);
		const at = { machine: THIS_MACHINE, home: HOME };
		const find = ownFolders(HERE);
		expect(await find(here, { ...at, folder: HOME })).toEqual([
			"/home/user/.devhub",
			"/home/user/dotfiles/devhub",
		]);
		expect(await find(here, { ...at, folder: "/data" })).toEqual([
			"/data/DevHub",
		]);
		expect(await find(here, { ...at, folder: "/home/user/dotfiles" })).toEqual([
			"/home/user/dotfiles/devhub",
		]);
		expect(await find(here, { ...at, folder: "/home/user/work" })).toEqual([]);
	});

	it("asks another machine of its home's alone, and only where they can be in the folder", async () => {
		const there = machine(["/home/user/.devhub", ...HERE]);
		const at = { machine: machineOfHost("box"), home: HOME };
		const find = ownFolders(HERE);
		expect(await find(there, { ...at, folder: "/home/user/work" })).toEqual([]);
		expect(there.asked).toEqual([]);
		expect(await find(there, { ...at, folder: HOME })).toEqual([
			"/home/user/.devhub",
		]);
	});
});
