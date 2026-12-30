import { describe, expect, it } from "vitest";
import { type SessionBinding, signedFor } from "./binding.js";
import { WireWriter } from "./sshWire.js";

const binding: SessionBinding = {
	hostKey: Buffer.from("the host's key"),
	sessionId: Buffer.from("the session"),
	forwarding: false,
};
const BLOB = Buffer.from("the key that signs");

/** A login's fields, each as ssh sends it unless `wrong` says otherwise. */
function login(
	wrong: {
		type?: number;
		service?: string;
		method?: string;
		signed?: boolean;
		after?: Buffer;
	} = {},
): Buffer {
	return Buffer.concat([
		new WireWriter()
			.string(binding.sessionId)
			.byte(wrong.type ?? 50)
			.string("alice")
			.string(wrong.service ?? "ssh-connection")
			.string(wrong.method ?? "publickey")
			.boolean(wrong.signed ?? true)
			.string("ssh-ed25519")
			.string(BLOB)
			.bytes(),
		wrong.after ?? Buffer.alloc(0),
	]);
}

describe("what a signature is for", () => {
	it("is the bound host's login", () => {
		expect(signedFor(binding, BLOB, login())).toEqual({
			kind: "login",
			hostKey: binding.hostKey,
		});
	});

	it.each([
		["another request of ssh's", { type: 80 }],
		["a login to another service", { service: "ssh-userauth" }],
		["a login by another method", { method: "hostbased" }],
		["a question whether the key would do", { signed: false }],
		["a login with more after it", { after: Buffer.from("more") }],
	])("is not told of %s", (_what, wrong) => {
		expect(signedFor(binding, BLOB, login(wrong))).toEqual({
			kind: "unknown",
			why: "not-its-login",
		});
	});
});
