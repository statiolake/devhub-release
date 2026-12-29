import { describe, expect, it } from "vitest";
import {
	type MachineId,
	machineOfHost,
	THIS_MACHINE,
} from "../../model/machineId.js";
import { ownFolders } from "./ownFolders.js";

const HOME = "/home/user";
const LINKS: Readonly<Record<string, string>> = {
	"/home/user/.config/devhub": "/home/user/dotfiles/devhub",
	"/home/linked/.devhub": "/home/linked/dotfiles/live",
};

/** A machine that has `there`; `asked` is what it was asked of. */
function machine(there: readonly string[], id: MachineId = THIS_MACHINE) {
	const asked: string[] = [];
	return {
		id,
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
		const at = { home: HOME };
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

	it("asks another machine of its home's alone, one there that is a link into the folder with them", async () => {
		const there = machine(
			["/home/user/.devhub", ...HERE],
			machineOfHost("box"),
		);
		const at = { home: HOME };
		const find = ownFolders(HERE);
		expect(await find(there, { ...at, folder: "/home/user/work" })).toEqual([]);
		expect(there.asked.filter((path) => HERE.includes(path))).toEqual([]);
		expect(await find(there, { ...at, folder: HOME })).toEqual([
			"/home/user/.devhub",
		]);
		expect(
			await find(machine(["/home/linked/.devhub"], machineOfHost("box")), {
				home: "/home/linked",
				folder: "/home/linked/dotfiles",
			}),
		).toEqual(["/home/linked/dotfiles/live"]);
	});

	it("asks what is there and where it is at once, and takes no failure of a place that is not there", async () => {
		const asked: string[] = [];
		let answer: () => void = () => undefined;
		const answered = new Promise<void>((resolve) => (answer = resolve));
		const found = ownFolders([])(
			{
				id: machineOfHost("box"),
				stat: async (path) => {
					asked.push(`stat ${path}`);
					await answered;
					return path.endsWith("/.devhub") ? "directory" : "absent";
				},
				realpath: async (path) => {
					asked.push(`realpath ${path}`);
					await answered;
					if (!path.endsWith("/.devhub")) throw new Error("not there");
					return path;
				},
			},
			{ home: HOME, folder: HOME },
		);
		expect(asked).toHaveLength(4);
		answer();
		expect(await found).toEqual(["/home/user/.devhub"]);
	});
});
