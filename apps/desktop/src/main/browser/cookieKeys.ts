/**
 * The keys Chrome and Edge encrypt cookies and saved passwords with, from where each keeps it
 * (`docs/browser.md`, "Importing cookies and passwords from Chrome or
 * Edge"):
 *
 * - **macOS**: the Keychain's `<name> Safe Storage` password (account
 *   `<name>`), read with `/usr/bin/security`. macOS asks the person
 *   whether DevHub may read it; a refusal is said as one.
 * - **Linux**: `v10` is the fixed `peanuts` (Chromium's basic store).
 *   `v11` is the keyring's `<name> Safe Storage`: the Secret Service
 *   (GNOME Keyring, KeePassXC …) through `secret-tool`, else KWallet
 *   through `kwallet-query`, in the wallet KWallet names for network
 *   passwords. What neither gave is said, by which tool and why.
 *
 * A password comes back on the tool's standard output and nowhere else:
 * never in an argument, a file or a log.
 */

import { execFile } from "node:child_process";
import { childEnvironment } from "../shell/loginEnvironment.js";
import { type ChromiumBrowser, type ImportPlatform } from "./chromiumStore.js";
import {
	chromiumKey,
	type CookieKeys,
	LINUX_ITERATIONS,
	MAC_ITERATIONS,
} from "./cookieCrypto.js";

/** A tool's answer: its exit, and what it wrote. */
export interface ToolResult {
	/** The tool is not installed. */
	readonly missing: boolean;
	/** Exit status; null when it was stopped (the timeout). */
	readonly code: number | null;
	readonly stdout: Buffer;
}

export type RunTool = (
	file: string,
	args: readonly string[],
) => Promise<ToolResult>;

/**
 * Long enough for the person to answer the Keychain's or the keyring's
 * own question about DevHub; a tool still silent after it is said to be.
 */
const TOOL_TIMEOUT_MS = 120_000;

export const runTool: RunTool = (file, args) =>
	new Promise((resolve) => {
		execFile(
			file,
			[...args],
			{
				env: childEnvironment(),
				timeout: TOOL_TIMEOUT_MS,
				encoding: "buffer",
				maxBuffer: 1 << 20,
			},
			(error, stdout) => {
				const code =
					error === null
						? 0
						: typeof (error as { code?: unknown }).code === "number"
							? (error as { code: number }).code
							: null;
				resolve({
					missing: (error as NodeJS.ErrnoException | null)?.code === "ENOENT",
					code,
					stdout,
				});
			},
		);
	});

/** The keys, and what the person is told about a key that could not be had. */
export interface ObtainedKeys {
	readonly keys: CookieKeys;
	/** Why `v11` has only the empty password's key (Linux), in the person's words. */
	readonly keyringProblem?: string;
}

/** A key the import cannot go on without: said, in the person's words. */
export class KeyUnavailable extends Error {}

export async function cookieKeys(
	browser: ChromiumBrowser,
	platform: ImportPlatform,
	run: RunTool = runTool,
): Promise<ObtainedKeys> {
	if (platform === "darwin") {
		const service = `${browser.macKeyName} Safe Storage`;
		const answer = await run("/usr/bin/security", [
			"find-generic-password",
			"-w",
			"-a",
			browser.macKeyName,
			"-s",
			service,
		]);
		if (answer.code !== 0 || answer.stdout.length === 0) {
			throw new KeyUnavailable(
				answer.code === 44
					? `キーチェーンに「${service}」がありません。${browser.label} を一度起動してから、もう一度実行してください。`
					: answer.code === null
						? `キーチェーンの「${service}」を読む許可の確認が時間内に終わりませんでした。もう一度実行してください。`
						: `キーチェーンの「${service}」を読めませんでした（許可されなかったか、キーチェーンがロックされています）。もう一度実行し、確認で「許可」を選んでください。`,
			);
		}
		return {
			keys: {
				v10: [chromiumKey(withoutNewline(answer.stdout), MAC_ITERATIONS)],
				v11: [],
			},
		};
	}
	const empty = chromiumKey("", LINUX_ITERATIONS);
	const v10 = [chromiumKey("peanuts", LINUX_ITERATIONS), empty];
	const found = await linuxKeyringPassword(browser, run);
	if (found.password === undefined) {
		return { keys: { v10, v11: [empty] }, keyringProblem: found.problem };
	}
	return {
		keys: { v10, v11: [chromiumKey(found.password, LINUX_ITERATIONS), empty] },
	};
}

/** The keyring's password, or why there is none. */
async function linuxKeyringPassword(
	browser: ChromiumBrowser,
	run: RunTool,
): Promise<
	| { readonly password: Buffer; readonly problem?: undefined }
	| { readonly password?: undefined; readonly problem: string }
> {
	const label = `${browser.linuxKeyName} Safe Storage`;
	const said: string[] = [];
	let secretTool = "secret-tool がインストールされていません";
	for (const schema of [
		"chrome_libsecret_os_crypt_password_v2",
		"chrome_libsecret_os_crypt_password_v1",
	]) {
		const answer = await run("secret-tool", [
			"search",
			"--all",
			"--unlock",
			"xdg:schema",
			schema,
		]);
		if (answer.missing) break;
		secretTool = `Secret Service に「${label}」がありません`;
		const password = secretOfLabel(answer.stdout, label);
		if (password !== undefined) return { password };
	}
	said.push(secretTool);
	let kwallet = "kwallet-query がインストールされていません";
	const wallet = await networkWallet(run);
	const answer = await run("kwallet-query", [
		"--read-password",
		label,
		"--folder",
		`${browser.linuxKeyName} Keys`,
		wallet,
	]);
	if (!answer.missing) {
		const text = withoutNewline(answer.stdout);
		if (
			answer.code === 0 &&
			text.length > 0 &&
			!text.toString("utf8").toLowerCase().startsWith("failed to read")
		) {
			return { password: text };
		}
		kwallet = `KWallet（${wallet}）に「${label}」がありません`;
	}
	said.push(kwallet);
	return { problem: `${said.join("。")}。` };
}

/** KWallet's wallet for network passwords; `kdewallet` when it does not say. */
async function networkWallet(run: RunTool): Promise<string> {
	for (const daemon of ["kwalletd6", "kwalletd5"]) {
		const answer = await run("dbus-send", [
			"--session",
			"--print-reply=literal",
			`--dest=org.kde.${daemon}`,
			`/modules/${daemon}`,
			"org.kde.KWallet.networkWallet",
		]);
		const name = answer.stdout.toString("utf8").trim();
		if (answer.code === 0 && name !== "") return name;
	}
	return "kdewallet";
}

/**
 * The secret of the item labelled `label` in `secret-tool search`'s
 * output: blocks of `key = value` lines, each item's under its path.
 */
export function secretOfLabel(
	output: Buffer,
	label: string,
): Buffer | undefined {
	let inItem = false;
	let secret: Buffer | undefined;
	let labelled = false;
	const lines = output.toString("utf8").split("\n");
	for (const line of [...lines, "["]) {
		if (line.startsWith("[")) {
			if (inItem && labelled && secret !== undefined) return secret;
			inItem = true;
			labelled = false;
			secret = undefined;
			continue;
		}
		const at = line.indexOf(" = ");
		if (at < 0) continue;
		const key = line.slice(0, at);
		const value = line.slice(at + 3);
		if (key === "label") labelled = value === label;
		else if (key === "secret") secret = Buffer.from(value, "utf8");
	}
	return undefined;
}

function withoutNewline(bytes: Buffer): Buffer {
	let end = bytes.length;
	while (end > 0 && (bytes[end - 1] === 0x0a || bytes[end - 1] === 0x0d))
		end -= 1;
	return bytes.subarray(0, end);
}
