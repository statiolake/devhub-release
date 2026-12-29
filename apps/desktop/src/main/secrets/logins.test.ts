import { aLoginEntry } from "./logins.testKit.js";
import { drawnLine } from "../../model/notice.js";
import {
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { Refusal } from "../../model/refusal.js";
import {
	type DevhubRef,
	devhubRef,
	SECRETS_PAGE,
} from "../../model/secretRef.js";
import { SecretValue } from "./secretValue.js";
import {
	keepTypedLogin,
	LoginBook,
	matchLogins,
	matchOrigin,
	parseLoginOrigin,
	removeLogin,
} from "./logins.js";

describe("an origin", () => {
	it("is a scheme, a host and a port, nothing else", () => {
		expect(parseLoginOrigin("https://console.example.test/login?x=1")).toEqual({
			origin: "https://console.example.test",
		});
		expect(parseLoginOrigin("http://localhost:3000")).toEqual({
			origin: "http://localhost:3000",
		});
		for (const bad of [
			"console.example.test",
			"ftp://example.test",
			"https://alice:pw@example.test",
		])
			expect(parseLoginOrigin(bad), bad).toHaveProperty("problem");
	});
});

describe("an SSH login's origin", () => {
	it("is ssh:// and a host, lower-cased, with nothing else", () => {
		expect(parseLoginOrigin("ssh://Build.Example.com")).toEqual({
			origin: "ssh://build.example.com",
		});
		for (const bad of [
			"ssh://alice@build.example.com",
			"ssh://build.example.com:2222",
			"ssh://build.example.com/path",
			"ssh://",
		])
			expect(parseLoginOrigin(bad), bad).toHaveProperty("problem");
	});

	it("matches the exact host only, never the domain", () => {
		expect(
			matchOrigin("ssh://build.example.com", "ssh://build.example.com"),
		).toBe("exact");
		expect(
			matchOrigin("ssh://build.example.com", "ssh://other.example.com"),
		).toBeUndefined();
		expect(
			matchOrigin("https://build.example.com", "ssh://build.example.com"),
		).toBeUndefined();
	});
});

describe("whether a login is the page's", () => {
	it("matches the exact origin, and the same registrable domain", () => {
		expect(
			matchOrigin(
				"https://console.example.com",
				"https://console.example.com/a",
			),
		).toBe("exact");
		expect(
			matchOrigin("https://console.example.com", "https://login.example.com/"),
		).toBe("domain");
		expect(
			matchOrigin("https://example.com", "https://example.org/"),
		).toBeUndefined();
	});

	it("keeps sites under a shared suffix apart", () => {
		expect(
			matchOrigin("https://alice.github.io", "https://bob.github.io/"),
		).toBeUndefined();
		expect(
			matchOrigin("https://a.example.co.uk", "https://b.example.co.uk/"),
		).toBe("domain");
	});

	it("never offers an https login to an http page of the site", () => {
		expect(
			matchOrigin("https://console.example.com", "http://console.example.com/"),
		).toBe("insecure");
		expect(
			matchOrigin("https://console.example.com", "http://www.example.com/"),
		).toBe("insecure");
	});

	it("takes the same host on another port as another site", () => {
		expect(
			matchOrigin("http://localhost:3000", "http://localhost:3000/login"),
		).toBe("exact");
		expect(
			matchOrigin("http://localhost:3000", "http://localhost:4000/login"),
		).toBeUndefined();
	});

	it("matches no page that is not http(s)", () => {
		expect(
			matchOrigin("https://example.com", "file:///home/user/a.html"),
		).toBeUndefined();
		expect(matchOrigin("https://example.com", "not a url")).toBeUndefined();
	});

	it("lists exact origins first, and those refused for http apart", () => {
		const items = [
			{ name: "domain", origins: ["https://www.example.com"] },
			{ name: "exact", origins: ["https://login.example.com"] },
			{ name: "other", origins: ["https://example.org"] },
		];
		const found = matchLogins(items, "https://login.example.com/x");
		expect(found.matches.map((one) => [one.item.name, one.exact])).toEqual([
			["exact", true],
			["domain", false],
		]);
		expect(matchLogins(items, "http://login.example.com/").insecure).toEqual(
			items.slice(0, 2),
		);
	});
});

describe("DevHub's own login entries", () => {
	const directories: string[] = [];
	afterEach(() => {
		for (const directory of directories.splice(0))
			rmSync(directory, { recursive: true, force: true });
	});
	const book = (): LoginBook => {
		const directory = mkdtempSync(join(tmpdir(), "devhub-logins-"));
		directories.push(directory);
		return new LoginBook(join(directory, "logins.json"));
	};

	it("adds, edits and removes records that hold no password", () => {
		const logins = book();
		expect(logins.list()).toEqual([]);
		logins.add({
			ref: "devhub://web/example-admin",
			origins: ["https://console.example.com/login"],
			user: "alice@example.com",
			hints: ["管理者", " "],
		});
		expect(logins.list()).toEqual([
			{
				ref: devhubRef("web", "example-admin"),
				origins: ["https://console.example.com"],
				user: "alice@example.com",
				hints: ["管理者"],
			},
		]);
		expect(statSync(logins.path).mode & 0o777).toBe(0o600);
		// The file has the reference as it is written.
		expect(JSON.parse(readFileSync(logins.path, "utf8"))).toMatchObject({
			version: 1,
			logins: [{ ref: "devhub://web/example-admin" }],
		});
		expect(() =>
			logins.add(
				aLoginEntry({
					ref: "devhub://web/example-admin",
					origins: ["https://example.com"],
					user: "bob",
				}),
			),
		).toThrow(/もうあります/u);
		expect(
			logins.edit("devhub://web/example-admin", { user: "bob@example.com" }),
		).toMatchObject({ user: "bob@example.com", hints: ["管理者"] });
		expect(() => logins.edit("devhub://web/none", { user: "x" })).toThrow(
			/ありません/u,
		);
		expect(logins.remove("devhub://web/example-admin")).toBe(true);
		expect(logins.remove("devhub://web/example-admin")).toBe(false);
		expect(logins.list()).toEqual([]);
	});

	it("leaves a file it cannot read as it is, and refuses every use and change of it until it reads", () => {
		const directory = mkdtempSync(join(tmpdir(), "devhub-logins-"));
		directories.push(directory);
		const path = join(directory, "logins.json");
		const told: string[] = [];
		let first: string | undefined;
		const logins = new LoginBook(path, (said) => told.push(drawnLine(said)));
		const record = {
			ref: "devhub://web/example-admin",
			origins: ["https://console.example.com"],
			user: "alice@example.com",
			hints: [],
		};
		logins.add(record);
		const whole = readFileSync(path, "utf8");
		for (const damaged of [
			whole.slice(0, -10),
			JSON.stringify({ version: 2, logins: [] }),
			JSON.stringify({ version: 1, logins: [{ ref: record.ref }] }),
			// One whose reference is none is not passed over: the next write
			// would be without it.
			JSON.stringify({
				version: 1,
				logins: [record, { ...record, ref: "web/another" }],
			}),
		]) {
			writeFileSync(path, damaged);
			for (const asked of [
				() => logins.list(),
				() => logins.find(record.ref),
				() => logins.add({ ...record, ref: "devhub://web/another" }),
				() => logins.edit(record.ref, { user: "bob" }),
				() => logins.remove(record.ref),
			])
				expect(asked).toThrow(Refusal);
			const { records, unread } = logins.look();
			expect(records).toEqual([]);
			expect(unread).toContain(path);
			expect(unread).toContain(SECRETS_PAGE);
			// Told once for as long as it does not read, however often it was
			// asked and whatever is wrong with it.
			first ??= unread;
			expect(told).toEqual([first]);
			expect(readFileSync(path, "utf8")).toBe(damaged);
			expect(readdirSync(directory)).toEqual(["logins.json"]);
		}
		// Repaired by hand, it is used from then on; damaged again, told again.
		writeFileSync(path, whole);
		expect(logins.list()).toEqual([
			{ ...record, ref: devhubRef("web", "example-admin") },
		]);
		writeFileSync(path, "{");
		logins.look();
		expect(told).toHaveLength(2);
	});

	it("keeps the record of one whose password the store does not take away", async () => {
		const logins = book();
		const record = {
			ref: "devhub://web/a",
			origins: ["https://example.com"],
			user: "alice",
			hints: [],
		};
		logins.add(record);
		await expect(
			removeLogin(
				logins,
				{ delete: () => Promise.reject(new Refusal("locked")) },
				devhubRef("web", "a"),
			),
		).rejects.toThrow("locked");
		expect(logins.list()).toEqual([{ ...record, ref: devhubRef("web", "a") }]);
	});

	it("keeps one entry of two written at once: the first's record and its password", async () => {
		const logins = book();
		const kept = new Map<string, string>();
		const store = {
			set: async (ref: DevhubRef, value: string) => {
				await Promise.resolve();
				if (value === "refused-password") throw new Refusal("locked");
				kept.set(ref.uri, value);
			},
		};
		const typed = (password: string) =>
			keepTypedLogin(
				logins,
				store,
				"web",
				"https://example.com",
				"alice",
				new SecretValue(password),
			);
		const [first, second] = await Promise.allSettled([
			typed("refused-password"),
			typed("second-password"),
		]);
		expect(first.status).toBe("rejected");
		expect(second.status).toBe("fulfilled");
		// What the first took back is its own record, not the second's.
		expect(logins.list().map((one) => one.ref.uri)).toEqual([...kept.keys()]);
		expect([...kept.values()]).toEqual(["second-password"]);
	});

	it("refuses a record with no origin, no user id or a reference that is not DevHub's", () => {
		const logins = book();
		for (const record of [
			{ ref: "devhub://web/a", origins: [], user: "alice", hints: [] },
			{
				ref: "devhub://web/a",
				origins: ["https://example.com"],
				user: " ",
				hints: [],
			},
			{
				ref: "op://Private/a/password",
				origins: ["https://example.com"],
				user: "alice",
				hints: [],
			},
		])
			expect(() => logins.add(record), JSON.stringify(record)).toThrow();
		expect(logins.list()).toEqual([]);
	});
});
