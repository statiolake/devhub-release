import { readFileSync } from "node:fs";
import { LibGhosttyVt } from "./libghosttyVt.js";

export const VENDORED = new URL(
	"../../../../vendor/libghostty-vt/",
	import.meta.url,
);

export const vendoredEngine = (): Promise<LibGhosttyVt> =>
	LibGhosttyVt.load(readFileSync(new URL("ghostty-vt.wasm", VENDORED)));
