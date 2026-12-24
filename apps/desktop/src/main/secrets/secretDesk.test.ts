/**
 * What the シークレット page lists, keeps and removes, and the one way to it
 * from a secret found missing: one notice per reference, the page opened at
 * its field, and what the person had asked for going on once it is saved.
 * Nothing it says has a value.
 */

import { handedOut } from "./handedOut.js";
import { SecretValue } from "./secretValue.js";
import { generateKeyPairSync } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	secretRef,
	DEFAULT_API_KEY,
	PASSPHRASE_NAMESPACE,
	parseDevhubRef,
	REGISTER_SECRET,
	type DevhubRef,
} from "../../model/secretRef.js";
import type { BoardNotice } from "../shell/noticeBoard.js";
import { addLogin, LoginBook } from "./logins.js";
import { SecretDesk, type NamedSecret } from "./secretDesk.js";
import { PassphraseBook } from "./ssh/passphrases.js";
import { opensshKeyText } from "./ssh/sshKeys.js";

/** Test values: no secret. */
const VALUE = "value-for-tests-only";
const KEY = "devhub://work/openai-api-key";
const PROFILE: NamedSecret = {
	ref: secretRef(KEY),
	use: { kind: "profile", name: "Codex", variable: "OPENAI_API_KEY" },
};

let state = "";
beforeEach(() => {
	state = mkdtempSync(join(tmpdir(), "devhub-secret-desk-"));
});
afterEach(() => {
	rmSync(state, { recursive: true, force: true });
});

function setup(
	options: {
		uses?: readonly NamedSecret[];
		sources?: readonly string[];
		claudeKeys?: string[];
		/** Why the settings file cannot be written. */
		unwritable?: string;
	} = {},
) {
	const values = new Map<string, string>();
	const store = {
		label: "file" as const,
		list: () =>
			Promise.resolve(
				[...values.keys()].map((uri) => parseDevhubRef(uri) as DevhubRef),
			),
		has: (ref: DevhubRef) => Promise.resolve(values.has(ref.uri)),
		set: (ref: DevhubRef, value: string) => {
			values.set(ref.uri, value);
			return Promise.resolve();
		},
		delete: (ref: DevhubRef) => Promise.resolve(values.delete(ref.uri)),
	};
	const logins = new LoginBook(join(state, "logins.json"));
	const passphrases = new PassphraseBook(
		join(state, "ssh-passphrases.json"),
		store,
	);
	const used = new Map<string, number>();
	const notices = new Map<string, BoardNotice>();
	const again: string[] = [];
	const page = { open: false, opened: 0, urls: [] as string[] };
	const claudeKeys = options.claudeKeys ?? [];
	let changes = 0;
	const desk = new SecretDesk({
		store,
		logins,
		passphrases,
		used: {
			last: (ref) => used.get(ref),
			forget: (ref) => {
				used.delete(ref);
			},
			refused: undefined,
		},
		uses: () => [
			...claudeKeys.map((ref, index) => ({
				ref: secretRef(ref),
				use: { kind: "claude-key", index } as const,
			})),
			...(options.uses ?? []),
		],
		sources: () => options.sources ?? ["devhub://web"],
		loginNamespace: () => "web",
		claudeKeys: () => claudeKeys,
		setClaudeKeys: (refs) => {
			claudeKeys.splice(0, claudeKeys.length, ...refs);
			return Promise.resolve();
		},
		checkSettingsWritable: () => {
			if (options.unwritable !== undefined) throw new Error(options.unwritable);
		},
		home: state,
		notices: {
			report: (notice) => notices.set(notice.key ?? "", notice),
			again: (key) => again.push(key),
			resolve: (key) => {
				notices.delete(key);
			},
		},
		page: {
			isOpen: () => page.open,
			open: () => {
				page.open = true;
				page.opened += 1;
			},
			close: () => {
				page.open = false;
				desk.dismiss();
			},
			openUrl: (url) => {
				page.urls.push(url);
				return Promise.resolve();
			},
		},
		changed: () => {
			changes += 1;
		},
	});
	return {
		desk,
		values,
		store,
		logins,
		passphrases,
		used,
		notices,
		again,
		page,
		claudeKeys,
		changes: () => changes,
		row: async (ref: string) =>
			(await desk.list()).rows.find((one) => one.ref === ref),
		press: (ref: string) => {
			const notice = notices.get(`secret-missing:${ref}`);
			void notice?.actions?.[0]?.run({} as never);
		},
	};
}

/** A key file, with `passphrase` when given one. */
function keyFile(passphrase?: string): string {
	const path = join(state, "id_ed25519");
	const { privateKey } = generateKeyPairSync("ed25519");
	writeFileSync(path, opensshKeyText(privateKey, "laptop", passphrase), {
		mode: 0o600,
	});
	return path;
}

describe("a secret that is not registered", () => {
	it("is one notice per reference, with what it is for, what stands still, and the button", () => {
		const { desk, notices } = setup({ uses: [PROFILE] });
		desk.missing(KEY);
		desk.missing(KEY);
		expect(notices.size).toBe(1);
		const [notice] = notices.values();
		expect(notice!.summary).toBe(
			"シークレットが登録されていません: OPENAI_API_KEY（プロファイル「Codex」）",
		);
		expect(notice!.detail).toContain("エージェントを始められません");
		expect(notice!.actions?.map((one) => one.label)).toEqual([REGISTER_SECRET]);
		expect(JSON.stringify(notice)).not.toContain("devhub --tell");
	});

	it("opens the page at its field, and goes on with what was asked once it is saved there", async () => {
		const { desk, page, press, notices, values } = setup({ uses: [PROFILE] });
		const went: string[] = [];
		desk.then(KEY, () => went.push("on"));
		press(KEY);
		expect(page.open).toBe(true);
		expect((await desk.list()).asked).toMatchObject({ ref: KEY });
		expect(went).toEqual([]);
		await desk.save({ kind: "row", ref: KEY, value: VALUE });
		expect(values.get(KEY)).toBe(VALUE);
		expect(went).toEqual(["on"]);
		expect(notices.size).toBe(0);
		// Opened for this alone: away again.
		expect(page.open).toBe(false);
		expect((await desk.list()).asked).toBeUndefined();
	});

	it("leaves a window the person had open where it is", async () => {
		const { desk, page } = setup({ uses: [PROFILE] });
		page.open = true;
		desk.register(KEY);
		await desk.save({ kind: "row", ref: KEY, value: VALUE });
		expect(page.open).toBe(true);
	});

	it("goes on with nothing when the notice was put away, or the page left", async () => {
		const away = setup({ uses: [PROFILE] });
		const went: string[] = [];
		away.desk.then(KEY, () => went.push("on"));
		away.notices.get(`secret-missing:${KEY}`)?.putAway?.();
		away.desk.register(KEY);
		await away.desk.save({ kind: "row", ref: KEY, value: VALUE });

		const left = setup({ uses: [PROFILE] });
		left.desk.then(KEY, () => went.push("on"));
		left.press(KEY);
		left.desk.dismiss();
		await left.desk.save({ kind: "row", ref: KEY, value: VALUE });
		expect(went).toEqual([]);
	});

	it("goes on with nothing when it was registered another way, and its notice goes", async () => {
		const { desk, values, notices } = setup({ uses: [PROFILE] });
		const went: string[] = [];
		desk.then(KEY, () => went.push("on"));
		values.set(KEY, VALUE);
		await desk.storeChanged();
		expect(notices.size).toBe(0);
		expect(went).toEqual([]);
	});

	it("says no more of one that may be there and cannot be read, and keeps the notice of one that is not", async () => {
		const other = "devhub://work/another-key";
		const { desk, store, values, notices } = setup({ uses: [PROFILE] });
		desk.missing(KEY);
		desk.missing(other);
		values.set("devhub://work/a-third", VALUE);
		const has = store.has;
		store.has = (ref) =>
			ref.uri === KEY ? Promise.reject(new Error("locked")) : has(ref);
		await desk.storeChanged();
		expect([...notices.keys()]).toEqual([`secret-missing:${other}`]);
	});

	it("is not said for a remembered passphrase, which ssh's own question asks for", () => {
		const { desk, notices } = setup();
		desk.missing(`devhub://${PASSPHRASE_NAMESPACE}/${"0".repeat(64)}`);
		expect(notices.size).toBe(0);
	});
});

describe("while a record of what is kept cannot be read", () => {
	const WEB = "devhub://web/console";
	const damaged = async () => {
		const made = setup({ uses: [PROFILE] });
		const { desk, store, logins } = made;
		await addLogin(
			logins,
			store,
			{
				ref: WEB,
				origins: ["https://console.example.com"],
				user: "alice",
				hints: [],
			},
			new SecretValue(VALUE),
		);
		await desk.save({
			kind: "passphrase",
			file: keyFile(VALUE),
			value: VALUE,
		});
		const files = ["logins.json", "ssh-passphrases.json"].map((name) =>
			join(state, name),
		);
		for (const file of files) writeFileSync(file, "{ half");
		return { ...made, files };
	};

	it("still lists the rest, saying which could not be, and takes nothing it holds for something to remove", async () => {
		const { desk, files, passphrases } = await damaged();
		const list = await desk.list();
		for (const file of files) expect(list.problem).toContain(file);
		expect(list.rows.map((one) => one.ref)).toEqual(
			expect.arrayContaining([KEY, WEB]),
		);
		const passphrase = list.rows.find((one) => one.kind === "passphrase");
		expect(passphrase?.removable).toBe(false);
		expect(passphrase?.fixed).not.toContain("削除");
		expect(passphrases.look().unread).toBeDefined();
		// It may be a login's password: it is not said to be used by nothing.
		const login = list.rows.find((one) => one.ref === WEB);
		expect(login?.removable).toBe(false);
		expect(login?.unused).not.toContain("削除");
	});

	it("registers what it does not concern, says what is missing, and removes and overwrites nothing", async () => {
		const { desk, values, notices, files } = await damaged();
		const before = values.size;
		desk.missing(KEY);
		expect(notices.has(`secret-missing:${KEY}`)).toBe(true);
		await desk.save({ kind: "row", ref: KEY, value: VALUE });
		expect(values.get(KEY)).toBe(VALUE);
		// Neither what is a login's nor what may be one is removed.
		for (const ref of [WEB, KEY])
			await expect(desk.remove(ref)).rejects.toThrow("logins.json");
		await expect(
			desk.save({ kind: "row", ref: KEY, value: "ab" }),
		).rejects.toThrow("伏せ字にできません");
		await expect(
			desk.save({
				kind: "login",
				site: "https://other.example.com",
				user: "bob",
				hints: [],
				value: VALUE,
			}),
		).rejects.toThrow("logins.json");
		expect(values.size).toBe(before + 1);
		for (const file of files) expect(readFileSync(file, "utf8")).toBe("{ half");
	});
});

describe("what the page lists", () => {
	it("says of each what it is for, where, whether it is there and when it was used, and no value", async () => {
		const { desk, values, used, store, logins } = setup({
			uses: [
				PROFILE,
				{ ref: secretRef("op://Work/GitHub/token"), use: PROFILE.use },
			],
			sources: ["devhub://web", "op://Private"],
			claudeKeys: [DEFAULT_API_KEY],
		});
		values.set(KEY, VALUE);
		values.set("devhub://local/left-over", VALUE);
		used.set(KEY, 1_000);
		await addLogin(
			logins,
			store,
			{
				ref: "devhub://web/console",
				origins: ["https://console.example.com"],
				user: "alice",
				hints: ["管理者"],
			},
			new SecretValue(VALUE),
		);
		const { rows } = await desk.list();
		const row = (ref: string) => rows.find((one) => one.ref === ref);
		expect(row(KEY)).toMatchObject({
			kind: "key",
			title: "OPENAI_API_KEY",
			note: "プロファイル「Codex」",
			uses: ["プロファイル「Codex」の OPENAI_API_KEY"],
			stored: true,
			lastUsed: 1_000,
			removable: true,
		});
		expect(row(DEFAULT_API_KEY)).toMatchObject({
			title: "Claude の API キー",
			stored: false,
			removable: false,
		});
		expect(row(DEFAULT_API_KEY)?.makeAt?.url).toMatch(/^https:/u);
		// Named by nothing: nothing stops without it.
		expect(row("devhub://local/left-over")).toMatchObject({
			title: "left-over",
			note: "使われていない",
			uses: [],
			unused: expect.stringContaining("使われない") as unknown,
			without: [],
		});
		expect(row("devhub://web/console")).toMatchObject({
			kind: "login",
			title: "console.example.com",
			note: "alice",
			login: { user: "alice", hints: ["管理者"] },
		});
		for (const ref of ["op://Work/GitHub/token", "op://Private"])
			expect(row(ref)).toMatchObject({
				kind: "onepassword",
				removable: false,
			});
		expect(row("op://Private")?.fixed).toContain("1Password");
		expect(JSON.stringify(rows)).not.toContain(VALUE);
	});

	it("offers Claude's API key before any is named, and names it in the settings once registered", async () => {
		const { desk, row, claudeKeys } = setup();
		expect(await row(DEFAULT_API_KEY)).toMatchObject({ stored: false });
		await desk.save({ kind: "row", ref: DEFAULT_API_KEY, value: VALUE });
		expect(claudeKeys).toEqual([DEFAULT_API_KEY]);
	});

	it("keeps no Claude API key that the settings then could not name", async () => {
		const { desk, values } = setup({ unwritable: "読めない設定ファイル" });
		await expect(
			desk.save({ kind: "row", ref: DEFAULT_API_KEY, value: VALUE }),
		).rejects.toThrow("読めない設定ファイル");
		expect(values.size).toBe(0);
	});

	it("says a login no source of the settings is looked in for", async () => {
		const { row, logins, store } = setup({ sources: [] });
		await addLogin(
			logins,
			store,
			{
				ref: "devhub://web/console",
				origins: ["https://console.example.com"],
				user: "alice",
				hints: [],
			},
			new SecretValue(VALUE),
		);
		const found = await row("devhub://web/console");
		expect(found?.unused).toContain("今は使われない");
		expect(found?.unused).toContain("devhub://web");
		expect(found?.without).toEqual([]);
	});
});

describe("what the person adds", () => {
	it("is masked wherever main says it from then on", async () => {
		const typed = "typed-on-the-page-once";
		expect(handedOut.masked(typed)).toBe(typed);
		await setup().desk.save({
			kind: "key",
			ref: "devhub://work/typed",
			value: typed,
		});
		expect(handedOut.masked(typed)).not.toContain(typed);
	});

	it("is a login for a site, found where the settings look, with its memo", async () => {
		const { desk, logins, values } = setup();
		await desk.save({
			kind: "login",
			site: "https://console.example.com/login",
			user: " alice ",
			hints: ["管理者"],
			value: VALUE,
		});
		const [login] = logins.list();
		expect(login).toMatchObject({
			origins: ["https://console.example.com"],
			user: "alice",
			hints: ["管理者"],
		});
		expect(login!.ref.uri).toMatch(/^devhub:\/\/web\//u);
		expect(values.get(login!.ref.uri)).toBe(VALUE);
	});

	it("is refused, with nothing kept, where something is already or what it names is none", async () => {
		const { desk, values } = setup();
		values.set(KEY, "the-first");
		for (const request of [
			{ kind: "key", ref: KEY, value: VALUE },
			{ kind: "key", ref: "openai", value: VALUE },
			{ kind: "key", ref: `devhub://${PASSPHRASE_NAMESPACE}/a`, value: VALUE },
			{ kind: "key", ref: "devhub://work/empty", value: "  " },
			{ kind: "login", site: "console", user: "a", hints: [], value: VALUE },
			{
				kind: "login",
				site: "https://console.example.com",
				user: "",
				hints: [],
				value: VALUE,
			},
			{ kind: "passphrase", file: "id_ed25519", value: VALUE },
			{ kind: "passphrase", file: "~/not-there", value: VALUE },
		] as const) {
			const failure = await desk.save(request).then(
				() => undefined,
				(error: unknown) => error as Error,
			);
			expect(failure, JSON.stringify(request)).toBeInstanceOf(Error);
			expect(failure!.message).not.toContain(VALUE);
		}
		expect([...values]).toEqual([[KEY, "the-first"]]);
	});

	it("is no value too short to be masked, but for a login's password", async () => {
		const at = setup({ uses: [PROFILE] });
		await expect(
			at.desk.save({ kind: "row", ref: KEY, value: "abc\n" }),
		).rejects.toThrow("伏せ字にできません");
		expect(at.values.size).toBe(0);
		await at.desk.save({
			kind: "login",
			site: "https://console.example.com",
			user: "alice",
			hints: [],
			value: "abc",
		});
		const ref = at.logins.list()[0]!.ref.uri;
		await at.desk.save({ kind: "row", ref, value: "abd" });
		expect(at.values.get(ref)).toBe("abd");
	});

	it("is a key file's passphrase only when it opens the key", async () => {
		const { desk, passphrases } = setup();
		keyFile(VALUE);
		await expect(
			desk.save({ kind: "passphrase", file: "~/id_ed25519", value: "wrong" }),
		).rejects.toThrow("開けませんでした");
		expect(passphrases.list()).toEqual([]);
		await desk.save({
			kind: "passphrase",
			file: "~/id_ed25519",
			value: VALUE,
		});
		const { rows } = await desk.list();
		const row = rows.find((one) => one.kind === "passphrase");
		expect(row).toMatchObject({
			title: "~/id_ed25519",
			stored: true,
			removable: true,
		});
		expect(row?.keyFiles).toEqual([
			{
				file: "~/id_ed25519",
				fingerprint: expect.stringMatching(/^SHA256:/u) as unknown,
			},
		]);
		expect(JSON.stringify(rows)).not.toContain(VALUE);
	});

	it("is not asked for a key that has no passphrase", async () => {
		const { desk } = setup();
		await expect(
			desk.save({ kind: "passphrase", file: keyFile(), value: VALUE }),
		).rejects.toThrow("パスフレーズがかかっていません");
	});
});

describe("removing", () => {
	it("takes the value, a login's record and the time it was used, and says so to the rest", async () => {
		const { desk, values, used, logins, store, changes } = setup();
		await addLogin(
			logins,
			store,
			{
				ref: "devhub://web/console",
				origins: ["https://console.example.com"],
				user: "alice",
				hints: [],
			},
			new SecretValue(VALUE),
		);
		used.set("devhub://web/console", 1_000);
		await desk.remove("devhub://web/console");
		expect(values.size).toBe(0);
		expect(logins.list()).toEqual([]);
		expect(used.size).toBe(0);
		expect(changes()).toBe(1);
	});

	it("takes a passphrase and which file it opens", async () => {
		const { desk, passphrases, values } = setup();
		await desk.save({
			kind: "passphrase",
			file: keyFile(VALUE),
			value: VALUE,
		});
		await desk.remove(passphrases.list()[0]!.ref.uri);
		expect(passphrases.list()).toEqual([]);
		expect(values.size).toBe(0);
	});

	it("is refused for what is gone already, and for 1Password's", async () => {
		const { desk } = setup();
		await expect(desk.remove(KEY)).rejects.toThrow("もうありませんでした");
		await expect(desk.remove("op://Work/GitHub/token")).rejects.toThrow(
			"1Password",
		);
	});
});
