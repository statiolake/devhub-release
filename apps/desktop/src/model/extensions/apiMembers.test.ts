import { describe, expect, it } from "vitest";
import { API_MEMBERS, BROKER_MESSAGES } from "./apiMembers.js";
import { CAPABILITIES, HOST_SENSITIVE } from "./capabilities.js";

describe("the API as messages", () => {
  it("gates every capability by some member, and host-sensitive ones are capabilities", () => {
    const gated = new Set(
      Object.values(API_MEMBERS).map((member) => member.capability),
    );
    for (const capability of CAPABILITIES)
      expect(gated.has(capability), capability).toBe(true);
    for (const capability of HOST_SENSITIVE)
      expect(CAPABILITIES).toContain(capability);
  });

  it("answers every broker message to a member that registers or subscribes", () => {
    for (const [name, message] of Object.entries(BROKER_MESSAGES)) {
      if (message.for === null) continue;
      const member = API_MEMBERS[message.for];
      expect(["register", "subscribe", "local", "call"], name).toContain(
        member.kind,
      );
    }
    const answered = new Set<string | null>(
      Object.values(BROKER_MESSAGES).map((message) => message.for),
    );
    for (const [name, member] of Object.entries(API_MEMBERS)) {
      if (member.kind === "subscribe" || member.kind === "register") {
        expect(answered.has(name), name).toBe(true);
      }
    }
  });
});
