import { anAgentId } from "./ids.testKit.js";
import { describe, expect, it } from "vitest";
import {
  containerLabel,
  containerWords,
  type BrowserContainer,
} from "./browserContainer.js";

describe("a browser tab's container, by name", () => {
  it("is a secret container by its number, an Agent's by what the Agent is called now", () => {
    const secret: BrowserContainer = { kind: "secret", number: 2 };
    expect(containerLabel(secret).short).toBe("プライベート 2");
    expect(containerWords(secret)).toBe("プライベートコンテナ 2");
    const agents: BrowserContainer = {
      kind: "secret",
      number: 3,
      of: { agentId: anAgentId("agent-1"), name: "admin" },
    };
    expect(containerLabel(agents, "Claude").short).toBe("Claude:admin");
    expect(containerLabel(agents, "Reviewer").short).toBe("Reviewer:admin");
    expect(containerWords(agents)).toBe("あなたのプライベートコンテナ admin");
  });

  it("is a folder's local files, never a secret container", () => {
    const local: BrowserContainer = {
      kind: "local",
      number: 1,
      folder: "/Users/user/work/alpha",
    };
    const label = containerLabel(local);
    expect(label.short).toBe("ローカル alpha");
    expect(label.full).toContain("/Users/user/work/alpha のローカルファイル");
    expect(label.full).not.toMatch(/Private|プライベート/u);
    expect(containerWords(local)).toContain(
      "/Users/user/work/alpha のローカルファイル",
    );
    expect(containerWords(local)).not.toMatch(/private|プライベート/u);
  });
});
