import { describe, expect, it } from "vitest";
import { agentProfileId, workspaceId, sessionId } from "./ids.js";
import { DomainErrorCode } from "./domainError.js";
import { codeOf } from "./domainError.testKit.js";

const UUID_A = "550e8400-e29b-41d4-a716-446655440000";

describe("identities", () => {
  it("accepts only canonical lowercase UUIDs", () => {
    expect(workspaceId(UUID_A)).toBe(UUID_A);
    expect(codeOf(() => workspaceId("workspace-a"))).toBe(
      DomainErrorCode.InvalidId,
    );
    expect(codeOf(() => workspaceId(UUID_A.toUpperCase()))).toBe(
      DomainErrorCode.InvalidId,
    );
    expect(codeOf(() => workspaceId(UUID_A.replaceAll("-", "")))).toBe(
      DomainErrorCode.InvalidId,
    );
  });

  it("takes no session id that leads out of a folder or reads as an option", () => {
    expect(sessionId("ses_1.a-B")).toBe("ses_1.a-B");
    for (const wrong of ["", " ", "--last", "../x", "a/b", "..", "a\0b", 7])
      expect(codeOf(() => sessionId(wrong))).toBe(DomainErrorCode.InvalidId);
  });

  it("accepts only lowercase slugs for profile identities", () => {
    expect(agentProfileId("codex")).toBe("codex");
    expect(codeOf(() => agentProfileId("Codex"))).toBe(
      DomainErrorCode.InvalidId,
    );
  });
});
