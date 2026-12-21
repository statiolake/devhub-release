import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { LoginBook, matchLogins, matchOrigin, parseOrigin } from "./logins.js";

describe("an origin", () => {
	it("is a scheme, a host and a port, nothing else", () => {
		expect(parseOrigin("https://console.example.test/login?x=1")).toEqual({
			origin: "https://console.example.test",
		});
		expect(parseOrigin("http://localhost:3000")).toEqual({
			origin: "http://localhost:3000",
		});
		for (const bad of [
			"console.example.test",
			"ftp://example.test",
			"https://alice:pw@example.test",
		])
			expect(parseOrigin(bad), bad).toHaveProperty("problem");
	});
});

describe("an SSH login's origin", () => {
	it("is ssh:// and a host, lower-cased, with nothing else", () => {
		expect(parseOrigin("ssh://Build.Example.com")).toEqual({
			origin: "ssh://build.example.com",
		});
		for (const bad of [
			"ssh://alice@build.example.com",
			"ssh://build.example.com:2222",
			"ssh://build.example.com/path",
			"ssh://",
		])
			expect(parseOrigin(bad), bad).toHaveProperty("problem");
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
				ref: "devhub://web/example-admin",
				origins: ["https://console.example.com"],
				user: "alice@example.com",
				hints: ["管理者"],
			},
		]);
		expect(statSync(logins.path).mode & 0o777).toBe(0o600);
		expect(readFileSync(logins.path, "utf8")).toContain('"version": 1');
		expect(() =>
			logins.add({
				ref: "devhub://web/example-admin",
				origins: ["https://example.com"],
				user: "bob",
				hints: [],
			}),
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
