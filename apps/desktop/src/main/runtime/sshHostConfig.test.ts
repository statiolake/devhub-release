/** What `ssh -G` says of a host's keys and its hops. */

import { describe, expect, it } from "vitest";
import { hopArgv, hostKeysOf } from "./sshHostConfig.js";

describe("where DevHub's agent meets a host's keys", () => {
	it("is the alias and HostName, with the port off 22, the known_hosts files, and each ProxyJump hop", () => {
		expect(
			hostKeysOf(
				[
					"user alice",
					"hostname build.example.com",
					"port 2222",
					"userknownhostsfile /home/user/.ssh/known_hosts /home/user/.ssh/known_hosts2",
					"globalknownhostsfile /etc/ssh/ssh_known_hosts",
					"proxyjump alice@bastion:2200,[10.0.0.1],gate",
					"",
				].join("\n"),
				"build",
			),
		).toEqual({
			names: [
				"build",
				"build.example.com",
				"[build]:2222",
				"[build.example.com]:2222",
			],
			files: [
				"/home/user/.ssh/known_hosts",
				"/home/user/.ssh/known_hosts2",
				"/etc/ssh/ssh_known_hosts",
			],
			hops: [
				{ host: "bastion", port: "2200" },
				{ host: "10.0.0.1", port: undefined },
				{ host: "gate", port: undefined },
			],
		});
	});

	it("is the HostKeyAlias alone when there is one", () => {
		expect(
			hostKeysOf(
				"hostname build.example.com\nport 22\nhostkeyalias build-key\nproxyjump none\n",
				"build",
			).names,
		).toEqual(["build-key"]);
	});

	it("asks -G of a hop at the port the hop names, else its own", () => {
		expect(hopArgv({ host: "bastion", port: "2200" })).toEqual([
			"-p",
			"2200",
			"-G",
			"bastion",
		]);
		expect(hopArgv({ host: "gate", port: undefined })).toEqual(["-G", "gate"]);
	});
});
