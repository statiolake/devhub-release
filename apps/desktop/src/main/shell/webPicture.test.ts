import { EventEmitter } from "node:events";
import { describe, expect, it, vi } from "vitest";
import { fakeOf } from "../../model/fake.testKit.js";
import { askWeb, readWebPicture } from "./webPicture.js";

const PNG = Uint8Array.from([
	0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2,
]);
const SRC = "https://example.com/a.png";
const read = (answer: () => Response, address = SRC) =>
	readWebPicture(() => Promise.resolve(answer()), address);

describe("a web picture read for a copy", () => {
	it("is its bytes, and what they say it is", async () => {
		await expect(
			read(
				() => new Response(PNG, { headers: { "content-type": "text/plain" } }),
			),
		).resolves.toEqual({ mediaType: "image/png", bytes: PNG });
	});

	it("is asked for over https alone", async () => {
		const fetch = vi.fn();
		for (const address of ["http://example.com/a.png", "file:///a.png", "a"])
			await expect(readWebPicture(fetch, address)).rejects.toThrow(/https/u);
		expect(fetch).not.toHaveBeenCalled();
	});

	it("says whose it is, what came of it and what to do", async () => {
		await expect(read(() => new Response("", { status: 404 }))).rejects.toThrow(
			/example\.com.*HTTP 404.*ブラウザで開いて/u,
		);
		await expect(read(() => new Response("<html>"))).rejects.toThrow(
			/種類の画像ではありません.*ブラウザで開いて/u,
		);
		await expect(
			readWebPicture(() => Promise.reject(new Error("offline")), SRC),
		).rejects.toThrow(/example\.com.*offline.*もう一度/u);
	});

	it("is given up once it is too large", async () => {
		await expect(
			read(() => new Response(new Uint8Array(21 * 1024 * 1024))),
		).rejects.toThrow(/大きすぎ/u);
	});
});

/** Electron's `net`, whose servers lead from one address to the next and answer at the last with `parts`, then `last`. */
function leading(
	hops: readonly string[],
	parts: readonly Uint8Array[],
	last: "end" | "aborted" = "end",
) {
	const asked: string[] = [];
	const abort = vi.fn();
	const options = vi.fn();
	const request = (given: { url: string }) => {
		options(given);
		const one = new EventEmitter();
		const left = [...hops];
		const go = (url: string) => {
			asked.push(url);
			queueMicrotask(() => {
				const to = left.shift();
				if (to !== undefined) {
					next = to;
					one.emit("redirect", 302, "GET", to, {});
					return;
				}
				const response = Object.assign(new EventEmitter(), {
					statusCode: 200,
				});
				one.emit("response", response);
				for (const part of parts) response.emit("data", part);
				response.emit(last);
			});
		};
		let next = given.url;
		return Object.assign(one, {
			end: () => {
				go(given.url);
			},
			followRedirect: () => {
				go(next);
			},
			abort,
		});
	};
	const net = fakeOf<Parameters<typeof askWeb>[0]>("Electron.Net", { request });
	return {
		asked,
		abort,
		options,
		read: () => readWebPicture(askWeb(net), SRC),
	};
}

describe("where a web picture's server leads", () => {
	it("is followed over https, with no cookies", async () => {
		const to = "https://cdn.example.net/a.png";
		const web = leading([to], [PNG.slice(0, 4), PNG.slice(4)]);
		await expect(web.read()).resolves.toEqual({
			mediaType: "image/png",
			bytes: PNG,
		});
		expect(web.asked).toEqual([SRC, to]);
		expect(web.options).toHaveBeenCalledWith(
			expect.objectContaining({ credentials: "omit" }),
		);
	});

	it.each([
		"http://cdn.example.net/a.png",
		"https://localhost/a.png",
		"https://127.0.0.1/a.png",
		"https://2130706433/a.png",
		"https://10.1.2.3/a.png",
		"https://172.31.0.1/a.png",
		"https://192.168.1.1/a.png",
		"https://169.254.169.254/a.png",
		"https://100.100.1.1/a.png",
		"https://[::1]/a.png",
		"https://[::ffff:10.0.0.1]/a.png",
		"https://[fd00::1]/a.png",
		"https://[fe80::1]/a.png",
	])("is not asked at %s", async (to) => {
		const web = leading([to], [PNG]);
		await expect(web.read()).rejects.toThrow(/転送先.*ブラウザで開いて/u);
		expect(web.asked).toEqual([SRC]);
		expect(web.abort).toHaveBeenCalled();
	});

	it("is asked no more once the picture is too large", async () => {
		const web = leading([], [new Uint8Array(21 * 1024 * 1024)]);
		await expect(web.read()).rejects.toThrow(/大きすぎ/u);
		expect(web.abort).toHaveBeenCalled();
	});

	it("says whose it is and what to do when it is cut off part way", async () => {
		const web = leading([], [PNG.slice(0, 4)], "aborted");
		await expect(web.read()).rejects.toThrow(
			`${new URL(SRC).host} の画像を読み込めませんでした（途中で切れました）。もう一度試すか、`,
		);
	});
});
