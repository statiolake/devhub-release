/**
 * The one place a language-server package's bytes come from the network
 * (`docs/bundled-binaries.md`, "The third exception"), but for what npm, pip
 * and a place's `go` fetch themselves. Main gives Electron's `net.fetch`, the
 * tests a fake.
 */

import { failureText } from "../../model/failure.js";
import { Refusal } from "../../model/refusal.js";
import { sha256Hex } from "../../model/sha256.js";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { GITHUB_API } from "../shell/githubHttp.js";

export type PackageFetcher = (
	url: string,
	init?: { readonly headers: Readonly<Record<string, string>> },
) => Promise<Response>;

export const MASON_REGISTRY = {
	repository: "mason-org/mason-registry",
	asset: "registry.json.zip",
	checksums: "checksums.txt",
} as const;

/** A file on the network, and the digest its publisher states. */
export interface PublishedFile {
	readonly url: string;
	readonly sha256: string;
}

export interface PythonPin {
	readonly version: string;
	/** By mason target name (`linux_x64_gnu`, `darwin_arm64`). */
	readonly builds: Readonly<Record<string, PublishedFile>>;
}

const PYTHON_RELEASE = "20261201";
const PYTHON_VERSION = "3.13.18";

function pythonBuild(triple: string, sha256: string): PublishedFile {
	return {
		url: githubAssetUrl(
			"astral-sh/python-build-standalone",
			PYTHON_RELEASE,
			encodeURIComponent(
				`cpython-${PYTHON_VERSION}+${PYTHON_RELEASE}-${triple}-install_only_stripped.tar.gz`,
			),
		),
		sha256,
	};
}

export const PYTHON: PythonPin = {
	version: PYTHON_VERSION,
	builds: {
		linux_x64_gnu: pythonBuild(
			"x86_64-unknown-linux-gnu",
			"6b9a3ca15bd1a14613d89ad374d7bd2e020e7a5ac7df2ad0159fd10d8605a182",
		),
		linux_x64_musl: pythonBuild(
			"x86_64-unknown-linux-musl",
			"d9d9f92ac19ca1264122f22c887d019f7eef2d3a941c22a38bae286ca82ca058",
		),
		linux_arm64_gnu: pythonBuild(
			"aarch64-unknown-linux-gnu",
			"13df21530cd9a7b6eb08dc9ee3d8a20ddfc68bf4ab8b06c209d026d59a893291",
		),
		linux_arm64_musl: pythonBuild(
			"aarch64-unknown-linux-musl",
			"3f6c90a3c5e7d6ab229602cb5647bc928a97df9a3604e1b53507b8d3be396059",
		),
		darwin_x64: pythonBuild(
			"x86_64-apple-darwin",
			"da5273ffab2c8ea9dcade58c3f9fbf9df8cc43c7838b7d1e65b0a00b8c2e4e06",
		),
		darwin_arm64: pythonBuild(
			"aarch64-apple-darwin",
			"268742d897c489ab565f7d6d00079ddf27cf5960abae4901dfb9abe51a774474",
		),
	},
};

export const PYPI_INDEX = "https://pypi.org/simple";

export function latestReleaseUrl(repository: string): string {
	return `${GITHUB_API}/repos/${repository}/releases/latest`;
}

/** mason's `github.download_url_template`. */
export function githubAssetUrl(
	repository: string,
	tag: string,
	file: string,
): string {
	return `https://github.com/${repository}/releases/download/${encodeURIComponent(tag)}/${file}`;
}

function notWhatWasPublished(url: string, message: string): Refusal {
	return new Refusal(
		message,
		`${url} の中身が、公開されているものと一致しないため、使いませんでした。ダウンロードが途中で切れた可能性があります。もう一度試してください。`,
	);
}

export async function download(
	fetcher: PackageFetcher,
	url: string,
	headers?: Readonly<Record<string, string>>,
): Promise<Uint8Array> {
	let response: Response;
	let bytes: ArrayBuffer | undefined;
	try {
		response = await (headers === undefined
			? fetcher(url)
			: fetcher(url, { headers }));
		// Within the same guard: a download cut short is no answer either.
		if (response.ok) bytes = await response.arrayBuffer();
	} catch (failure: unknown) {
		throw new Refusal(
			`DevHub could not download ${url}: ${failureText(failure)}`,
			`${url} をダウンロードできませんでした。ネットワークのつながりを確かめてから、もう一度試してください。`,
		);
	}
	if (bytes === undefined) {
		throw new Refusal(
			`DevHub could not download ${url}: HTTP ${String(response.status)}`,
			`${url} をダウンロードできませんでした（HTTP ${String(response.status)}）。プロキシや VPN を確かめ、時間をおいてもう一度試してください。`,
		);
	}
	return new Uint8Array(bytes);
}

/** `mismatch` words the refusal for the log, of what the bytes hash to. */
export async function downloadPublished(
	fetcher: PackageFetcher,
	{ url, sha256 }: PublishedFile,
	mismatch: (actual: string) => string,
): Promise<Uint8Array> {
	const bytes = await download(fetcher, url);
	const actual = sha256Hex(bytes);
	if (actual !== sha256) throw notWhatWasPublished(url, mismatch(actual));
	return bytes;
}

/** None when it is missing or damaged. */
export async function keptDownload(
	path: string,
	sha256: string,
): Promise<Uint8Array | undefined> {
	if (!existsSync(path)) return undefined;
	const bytes = new Uint8Array(await readFile(path));
	return sha256Hex(bytes) === sha256 ? bytes : undefined;
}
