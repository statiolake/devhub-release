/** When DevHub's own ssh may ask the person, and what a refusal leaves. */

import { describe, expect, it, vi } from "vitest";
import {
	PASSPHRASE,
	refusal,
	setup,
	tidyAfterEach,
	TYPED,
} from "./sshSecrets.testKit.js";
import type { AskpassCaller } from "./sshSecrets.js";
import { mkdtempSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { generateKeyPairSync } from "node:crypto";
import { opensshKeyText } from "./sshKeys.js";

tidyAfterEach();

describe("a question of DevHub's own ssh", () => {
	function own(host = "build"): AskpassCaller {
		return { kind: "devhub", host };
	}
	const PROMPT = "bob@build.example.com's password: ";

	it("is never put to the person when nobody waits on the opening", async () => {
		const fake = setup();
		// No opening at all: a command on a connection already open.
		expect(await refusal(fake.ssh.askpass(PROMPT, own()))).toContain(
			"マスターが待っている接続ではない",
		);
		// An opening DevHub runs for itself.
		const quiet = fake.ssh.opening("build", () => false);
		expect(await refusal(fake.ssh.askpass(PROMPT, own()))).toContain(
			"マスターが待っている接続ではない",
		);
		// The opening says so: trying it again would be refused again.
		expect(quiet.unasked()).toBe(true);
		quiet.end();
		expect(fake.questions).toEqual([]);
	});

	it("is put to the person who waits, and stands for as long as they take", async () => {
		const fake = setup({ answer: () => undefined });
		const opening = fake.ssh.opening("build", () => true);
		const asked = fake.ssh.askpass(PROMPT, own());
		await vi.waitFor(() => {
			expect(fake.questions).toHaveLength(1);
		});
		expect(opening.standing()).toBe(true);
		expect(fake.questions[0]!.who).toContain("DevHub の build への接続");
		fake.register.answer(fake.questions[0]!.id, { word: "1", text: TYPED });
		await expect(asked).resolves.toBe(TYPED);
		expect(opening.standing()).toBe(false);
		expect(opening.unasked()).toBe(false);
		opening.end();
	});

	it("is not asked again by itself once the person refused, until they say to ask again", async () => {
		const fake = setup({ answer: "deny" });
		const heard: (readonly string[])[] = [];
		fake.ssh.onDeclined(() => heard.push(fake.ssh.declined()));
		const opening = fake.ssh.opening("build", () => true);
		await refusal(fake.ssh.askpass(PROMPT, own()));
		expect(fake.ssh.declined()).toEqual(["build"]);
		expect(opening.unasked()).toBe(false);
		expect(await refusal(fake.ssh.askpass(PROMPT, own()))).toContain(
			"「もう一度尋ねる」",
		);
		expect(opening.unasked()).toBe(true);
		expect(fake.questions).toHaveLength(1);
		fake.ssh.askAgain("build");
		await refusal(fake.ssh.askpass(PROMPT, own()));
		expect(fake.questions).toHaveLength(2);
		expect(heard).toEqual([["build"], [], ["build"]]);
		opening.end();
	});

	it("runs the opening's ssh again once a key was opened for it", async () => {
		const home = mkdtempSync(join(tmpdir(), "devhub-ssh-home-"));
		const path = join(home, "id_ed25519");
		const { privateKey } = generateKeyPairSync("ed25519");
		writeFileSync(path, opensshKeyText(privateKey, "laptop", PASSPHRASE), {
			mode: 0o600,
		});
		const fake = setup({
			home,
			answer: (question) => ({
				word: question.card.input!.row,
				text: PASSPHRASE,
			}),
		});
		const opening = fake.ssh.opening("build", () => true);
		expect(opening.again()).toBe(false);
		await refusal(
			fake.ssh.askpass(`Enter passphrase for key '${path}': `, own()),
		);
		expect(opening.again()).toBe(true);
		expect(opening.again()).toBe(false);
		opening.end();
	});
});
