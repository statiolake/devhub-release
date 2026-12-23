/** The line of a script that starts `devhub`, read by a shell. */

import { THIS_MACHINE, machineOfHost } from "../../model/machineId.js";
import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { devhubLine } from "./devhubLine.js";

/** The variables of DevHub's and the words `line` hands a program. */
function handed(line: string, args: readonly string[]): string[] {
	return execFileSync("/bin/sh", ["-c", line, "sh", ...args], {
		env: { PATH: "/usr/bin:/bin", DEVHUB_ORIGIN: "inherited" },
		encoding: "utf8",
	})
		.split("\n")
		.filter((said) => said !== "");
}

const SAYS = '-c \'env | grep ^DEVHUB_ | sort; printf "%s\\n" "$@"\' says "$@"';

describe("the line that starts devhub", () => {
	it("sets what it is told, whatever is in it, and leaves the rest as inherited", () => {
		expect(
			handed(
				devhubLine(
					{ controlSocket: "/a 'b' $c/x.sock", machine: machineOfHost("box") },
					"/bin/sh",
					SAYS,
				),
				["one two", "$three"],
			),
		).toEqual([
			"DEVHUB_CONTROL_SOCKET=/a 'b' $c/x.sock",
			"DEVHUB_MACHINE=ssh:box",
			"DEVHUB_ORIGIN=inherited",
			"one two",
			"$three",
		]);
	});

	it("says no pane's origin over an inherited one, and how DevHub is started as words", () => {
		expect(
			handed(
				devhubLine(
					{
						controlSocket: "/s",
						machine: THIS_MACHINE,
						origin: "",
						profile: "dev",
						launchCommand: ["/usr/bin/open", "-a", "/It's/DevHub.app"],
					},
					"/bin/sh",
					SAYS,
				),
				[],
			),
		).toEqual([
			"DEVHUB_CONTROL_SOCKET=/s",
			'DEVHUB_LAUNCH_COMMAND=["/usr/bin/open","-a","/It\'s/DevHub.app"]',
			"DEVHUB_MACHINE=local",
			"DEVHUB_ORIGIN=",
			"DEVHUB_PROFILE=dev",
		]);
	});
});
