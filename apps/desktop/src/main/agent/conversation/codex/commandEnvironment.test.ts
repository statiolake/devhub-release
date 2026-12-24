import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { withCommandEnvironment } from "./commandEnvironment.js";

/** The arguments a Codex started with `env` gets, one a line. */
function started(env: Record<string, string>): string[] {
	const { file, args } = withCommandEnvironment({
		file: "/usr/bin/printf",
		args: ["%s\\n", "app-server"],
		env: {},
	});
	// The program's own first argument is its format, so it is put first.
	const shown = args.map((arg) =>
		arg.replace('exec "$cli" "$@"', "printf '%s\\n' \"$@\""),
	);
	return execFileSync(file, shown, {
		env: { PATH: process.env["PATH"], ...env },
		encoding: "utf8",
	})
		.trimEnd()
		.split("\n");
}

describe("what a Codex's commands are told", () => {
	it("is each variable of DevHub's, quoted as TOML, after the arguments a wrapping command may have", () => {
		const said = started({
			DEVHUB_ORIGIN: 'a "b" \\c',
			DEVHUB_CONTEXT: "role=worker task=3",
			OTHER: "x",
		});
		expect(said).toContain(
			'shell_environment_policy.set.DEVHUB_ORIGIN="a \\"b\\" \\\\c"',
		);
		expect(said).toContain(
			'shell_environment_policy.set.DEVHUB_CONTEXT="role=worker task=3"',
		);
		expect(said.join("\n")).not.toContain("OTHER");
		expect(said.slice(0, 2)).toEqual(["%s\\n", "app-server"]);
	});

	it("has the ssh variables only where DevHub answers for ssh", () => {
		const own = { SSH_AUTH_SOCK: "/run/agent" };
		expect(started(own).join("\n")).not.toContain("SSH_AUTH_SOCK");
		expect(
			started({ ...own, SSH_ASKPASS: "/d/ask", SSH_ASKPASS_REQUIRE: "force" }),
		).toContain('shell_environment_policy.set.SSH_AUTH_SOCK="/run/agent"');
	});
});
