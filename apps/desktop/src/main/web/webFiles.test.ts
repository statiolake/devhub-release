/**
 * What a phone's open of the page transfers: its files compressed, and
 * nothing twice — with what is the person's never kept.
 */

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { request, type IncomingHttpHeaders } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildOf } from "./pageBuild.js";
import { PAGE_BUILD, PAGE_SECRET } from "../../ipc/webWire.js";
import type { WebConversations } from "./webConversations.js";
import { startWebServer, type WebServer } from "./webServer.js";
import { WebSessions, webSessionsPath } from "./webSessions.js";

const SCRIPT = `export const words = ${JSON.stringify("the same words again ".repeat(200))};\n`;
const PAGE = `<!doctype html>
<html lang="ja">
  <head>
    <script type="module" crossorigin src="./assets/web-Ab3_-x9Z.js"></script>
  </head>
  <body><div id="root"></div></body>
</html>
`;

let dir: string;
let server: WebServer;
let sessions: WebSessions;

beforeEach(async () => {
	dir = mkdtempSync(join(tmpdir(), "devhub-web-files-"));
	const shellRoot = join(dir, "shell");
	mkdirSync(join(shellRoot, "assets"), { recursive: true });
	writeFileSync(join(shellRoot, "web.html"), PAGE);
	writeFileSync(join(shellRoot, "assets", "web-Ab3_-x9Z.js"), SCRIPT);
	writeFileSync(join(shellRoot, "assets", "plain.js"), SCRIPT);
	writeFileSync(join(shellRoot, "assets", "dot-Ab3_-x9Z.png"), "a".repeat(999));
	sessions = new WebSessions(webSessionsPath(dir));
	server = await startWebServer({
		addresses: () => ["127.0.0.1"],
		port: 0,
		sessions,
		shellRoot,
		build: buildOf(PAGE),
		palette: () => undefined,
		handler: () => () => undefined,
		conversations: {} as WebConversations,
		stateNow: () => undefined,
		onPhoneState: () => () => undefined,
		onPhoneFailure: () => () => undefined,
	});
});

afterEach(async () => {
	await server.close();
	rmSync(dir, { recursive: true, force: true });
});

/** The answer as it is on the wire: `fetch` would undo the compression. */
function get(
	path: string,
	headers: Record<string, string> = {},
): Promise<{ status: number; headers: IncomingHttpHeaders; body: Buffer }> {
	return new Promise((resolve, reject) => {
		request(
			{ host: "127.0.0.1", port: server.listening().port, path, headers },
			(response) => {
				const chunks: Buffer[] = [];
				response.on("data", (chunk: Buffer) => chunks.push(chunk));
				response.on("end", () => {
					resolve({
						status: response.statusCode ?? 0,
						headers: response.headers,
						body: Buffer.concat(chunks),
					});
				});
			},
		)
			.on("error", reject)
			.end();
	});
}

const GZIP = { "accept-encoding": "gzip, deflate" };

describe("the page's files on a phone's network", () => {
	it("sends them compressed to a browser that takes it, and as they are to one that does not", async () => {
		for (const path of ["/", "/assets/web-Ab3_-x9Z.js"]) {
			const plain = await get(path);
			expect(plain.headers["content-encoding"]).toBeUndefined();
			for (const refused of ["identity", "gzip;q=0", "br"])
				expect(
					(await get(path, { "accept-encoding": refused })).headers[
						"content-encoding"
					],
				).toBeUndefined();
			const zipped = await get(path, GZIP);
			expect(zipped.headers["content-encoding"]).toBe("gzip");
			expect(zipped.headers.vary).toBe("accept-encoding");
			expect(zipped.headers["content-length"]).toBe(String(zipped.body.length));
			expect(gunzipSync(zipped.body)).toEqual(plain.body);
		}
		const picture = await get("/assets/dot-Ab3_-x9Z.png", GZIP);
		expect(picture.headers["content-encoding"]).toBeUndefined();
	});

	it("lets a file named by its content be kept for good, and asks about the page each time", async () => {
		const file = await get("/assets/web-Ab3_-x9Z.js", GZIP);
		expect(file.headers["cache-control"]).toBe(
			"private, max-age=31536000, immutable",
		);
		for (const path of ["/", "/agents/a1", "/assets/plain.js"])
			expect((await get(path, GZIP)).headers["cache-control"], path).toBe(
				"private, no-cache",
			);
	});

	it("answers the next open with nothing but its headers, the same ones", async () => {
		for (const path of ["/", "/assets/plain.js"])
			for (const encoding of [{}, GZIP]) {
				const first = await get(path, encoding);
				const again = await get(path, {
					...encoding,
					"if-none-match": `W/${String(first.headers.etag)}`,
				});
				expect(again.status).toBe(304);
				expect(again.body).toHaveLength(0);
				for (const name of [
					"etag",
					"vary",
					"cache-control",
					"content-security-policy",
					"x-content-type-options",
					"x-frame-options",
					"referrer-policy",
				])
					expect(again.headers[name], name).toBe(first.headers[name]);
			}
	});

	it("does not take one encoding, or an older build, for what the browser asks for", async () => {
		const plain = await get("/");
		expect(
			(await get("/", { ...GZIP, "if-none-match": plain.headers.etag ?? "" }))
				.status,
		).toBe(200);
		const before = await get("/", GZIP);
		writeFileSync(
			join(dir, "shell", "web.html"),
			PAGE.replace("Ab3_-x9Z", "Cd4_-y0A"),
		);
		const after = await get("/", {
			...GZIP,
			"if-none-match": before.headers.etag ?? "",
		});
		expect(after.status).toBe(200);
		expect(gunzipSync(after.body).toString()).toContain("Cd4_-y0A");
	});

	it("keeps nothing of the API's, signed in or not, and sends what the session is as it is", async () => {
		const { code } = sessions.mintCode();
		const signedIn = sessions.redeem(code);
		const both = {
			cookie: `devhub_web=${signedIn!.secrets.cookie}`,
			[PAGE_SECRET]: signedIn!.secrets.page,
		};
		for (const [headers, status] of [
			[GZIP, 401],
			[{ ...GZIP, ...both }, 200],
		] as const) {
			const answer = await get(
				`/api/session?${PAGE_BUILD}=${buildOf(PAGE)}`,
				headers,
			);
			expect(answer.status).toBe(status);
			expect(answer.headers["cache-control"]).toBe("no-store");
			expect(answer.headers["content-encoding"]).toBeUndefined();
			expect(answer.headers.etag).toBeUndefined();
		}
	});
});
