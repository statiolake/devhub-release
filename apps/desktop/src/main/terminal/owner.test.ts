import { describe, expect, it } from "vitest";
import {
	existsSync,
	mkdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { makeTempDir } from "../../model/temp.testKit.js";
import {
	devhubOwner,
	isOwnerId,
	OWNER_FILE,
	OWNER_MACHINE_FILE,
	type OwnerMoved,
} from "./owner.js";

/** One launch on `directory`, on the machine `of`; the person says `moved`. */
async function launch(
	directory: string,
	of: string | undefined = "machine-a",
	moved?: OwnerMoved,
	elsewhere = true,
) {
	let asked = 0;
	const owner = await devhubOwner(directory, {
		machine: async () => of,
		elsewhere: () => elsewhere,
		ask: async () => {
			asked += 1;
			return moved;
		},
	});
	return { ...owner, asked };
}

describe("this DevHub's owner id", () => {
	it("is made once and kept: the next launch is the same DevHub", async () => {
		const dir = makeTempDir("owner-");
		const { id, ...first } = await launch(dir);
		expect(isOwnerId(id)).toBe(true);
		expect(first).toEqual({ before: false, asked: 0 });
		expect(await launch(dir)).toEqual({ id, before: true, asked: 0 });
		expect(readFileSync(join(dir, OWNER_MACHINE_FILE), "utf8")).not.toContain(
			"machine-a",
		);
	});

	it("differs between two user-data directories (two Macs, two profiles)", async () => {
		const one = await launch(makeTempDir("owner-"));
		const two = await launch(makeTempDir("owner-"));
		expect(one.id).not.toBe(two.id);
	});

	it("sets aside a file that is not an id, says so, and starts a new one", async () => {
		const dir = makeTempDir("owner-");
		writeFileSync(join(dir, OWNER_FILE), "not an id\n");
		const made = await launch(dir);
		expect(isOwnerId(made.id)).toBe(true);
		expect(made.unread).toMatch(/left running, as another DevHub's/);
		expect(readFileSync(join(dir, `${OWNER_FILE}.corrupt`), "utf8")).toBe(
			"not an id\n",
		);
	});

	it("is taken for this machine's where none was said yet", async () => {
		const dir = makeTempDir("owner-");
		const id = "a".repeat(32);
		writeFileSync(join(dir, OWNER_FILE), `${id}\n`);
		expect(await launch(dir)).toEqual({ id, before: true, asked: 0 });
		expect((await launch(dir, "machine-b")).asked).toBe(1);
	});

	it("is kept on the machine that took over, new on one beside it, and asked about once", async () => {
		for (const moved of ["took-over", "beside"] as const) {
			const dir = makeTempDir("owner-");
			const { id } = await launch(dir);
			const there = await launch(dir, "machine-b", moved);
			expect(there.asked).toBe(1);
			expect(there.doubted).toBeUndefined();
			expect(there.id === id).toBe(moved === "took-over");
			expect(await launch(dir, "machine-b")).toEqual({
				id: there.id,
				before: true,
				asked: 0,
			});
		}
	});

	it("is new on another machine, unasked, where DevHub was on no host by it", async () => {
		const dir = makeTempDir("owner-");
		const { id } = await launch(dir);
		const there = await launch(dir, "machine-b", undefined, false);
		expect(there).toMatchObject({ asked: 0, before: true });
		expect(there.id).not.toBe(id);
		expect(await launch(dir, "machine-b")).toMatchObject({
			id: there.id,
			asked: 0,
		});
	});

	it("is nobody's question where what says its machine does not read, or says it of another id", async () => {
		const other = makeTempDir("owner-");
		await launch(other, "machine-b");
		const ofAnother = readFileSync(join(other, OWNER_MACHINE_FILE), "utf8");
		for (const said of ["", "\0\0\0", "f".repeat(64), ofAnother]) {
			const dir = makeTempDir("owner-");
			const { id } = await launch(dir);
			writeFileSync(join(dir, OWNER_MACHINE_FILE), said);
			expect(await launch(dir)).toEqual({ id, before: true, asked: 0 });
			// It is said again, of this machine.
			expect((await launch(dir, "machine-b")).asked).toBe(1);
		}
		const folder = makeTempDir("owner-");
		const { id } = await launch(folder);
		rmSync(join(folder, OWNER_MACHINE_FILE));
		mkdirSync(join(folder, OWNER_MACHINE_FILE));
		expect(await launch(folder)).toEqual({ id, before: true, asked: 0 });
	});

	it("is doubted, and asked about again, until that is answered or the machine says which it is", async () => {
		const dir = makeTempDir("owner-");
		const { id } = await launch(dir);
		for (const of of ["machine-b", "machine-b"])
			expect(await launch(dir, of)).toMatchObject({
				id,
				asked: 1,
				doubted: expect.stringContaining("another machine") as string,
			});
		const unsaid = await devhubOwner(dir, {
			machine: async () => undefined,
			elsewhere: () => true,
			ask: async () => undefined,
		});
		expect(unsaid).toMatchObject({ id, doubted: expect.any(String) as string });
		expect(existsSync(join(dir, `${OWNER_FILE}.corrupt`))).toBe(false);
	});
});
