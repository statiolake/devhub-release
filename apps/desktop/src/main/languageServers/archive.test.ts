import { describe, expect, it } from "vitest";
import { tarHeader } from "../tar.js";
import { readTar } from "./archive.js";

const linked = (path: string, target: string) =>
	readTar(
		Buffer.concat([tarHeader(path, "2", 0, 0o777, target), Buffer.alloc(1024)]),
	);

describe("a link in a package's archive", () => {
	it("is kept when it stays in the package", () => {
		expect(linked("bin/server", "../lib/server.js")).toEqual([
			{ kind: "symlink", path: "bin/server", target: "../lib/server.js" },
		]);
	});

	it("is refused when it leads out of the package, or is absolute", () => {
		expect(() => linked("bin/server", "../../outside")).toThrow(
			'the link "bin/server" points out of the package (../../outside)',
		);
		expect(() => linked("bin/server", "/etc/passwd")).toThrow(
			'the link "bin/server" points at the absolute path /etc/passwd',
		);
	});
});
