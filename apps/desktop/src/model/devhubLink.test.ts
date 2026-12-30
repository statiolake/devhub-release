import { aLinkableWorkspace, aLinkPlaces } from "./devhubLink.testKit.js";
import { onThisMac, sshHost, workspaceRoot } from "./location.js";
import {
  anAgentId,
  aSessionId,
  aTaskId,
  aTaskNumber,
  aWorkspaceId,
  anEscalationNumber,
} from "./ids.testKit.js";
import { describe, expect, it } from "vitest";
import {
  formatDevhubLink,
  isDevhubLink,
  linkToTarget,
  markdownDevhubLink,
  owningWorkspace,
  parseDevhubLink,
  parseExternalDevhubUrl,
  linkTargetName,
  resolveDevhubLink,
  type DevhubLink,
  type LinkPlaces,
} from "./devhubLink.js";

const AGENT = anAgentId("3f2a9c1e-7b4d-4e2a-9c1e-7b4d4e2a9c1e");

function parsed(text: string): DevhubLink {
  const result = parseDevhubLink(text);
  if (result.kind === "refused") throw new Error(result.refusal);
  return result.value;
}

function problem(text: string): string {
  const result = parseDevhubLink(text);
  if (result.kind === "ok") throw new Error(`${text} parsed`);
  return result.refusal;
}

describe("parsing a devhub: link", () => {
  it("reads every kind", () => {
    expect(parsed(`devhub:agent/${AGENT}`)).toEqual({
      kind: "agent",
      agent: AGENT,
    });
    expect(parsed("devhub:agent/3F2A9C1E")).toEqual({
      kind: "agent",
      agent: "3f2a9c1e",
    });
    expect(parsed("devhub:workspace/login-fix")).toEqual({
      kind: "workspace",
      workspace: "login-fix",
    });
    expect(parsed("devhub:escalation/12")).toEqual({
      kind: "escalation",
      number: 12,
    });
    expect(parsed("devhub:escalation/%2312")).toEqual({
      kind: "escalation",
      number: 12,
    });
    expect(parsed("devhub:orchestrator")).toEqual({ kind: "orchestrator" });
    expect(parsed("devhub:session/0b6c-77aa.x_y")).toEqual({
      kind: "session",
      session: "0b6c-77aa.x_y",
    });
    expect(isDevhubLink("DevHub:orchestrator")).toBe(true);
    expect(isDevhubLink("https://devhub.example")).toBe(false);
  });

  it("reads a file's path, percent-decoded, and its line and column", () => {
    expect(parsed("devhub:file/Users/me/app/src/a%20b.ts")).toEqual({
      kind: "file",
      path: "/Users/me/app/src/a b.ts",
    });
    expect(parsed("devhub:file/Users/me/app.ts:12")).toEqual({
      kind: "file",
      path: "/Users/me/app.ts",
      line: 12,
    });
    expect(parsed("devhub:file/Users/me/app.ts:12:3")).toEqual({
      kind: "file",
      path: "/Users/me/app.ts",
      line: 12,
      column: 3,
    });
    // An encoded colon is the path's own; only a trailing :N is a position.
    expect(parsed("devhub:file/tmp/a%3A12.txt")).toEqual({
      kind: "file",
      path: "/tmp/a:12.txt",
    });
    expect(parsed("devhub:file/tmp/%E6%97%A5%E6%9C%AC.md:2")).toEqual({
      kind: "file",
      path: "/tmp/日本.md",
      line: 2,
    });
  });

  it("refuses what is not a link, saying why", () => {
    expect(problem("https://x.test")).toMatch(
      /は devhub: リンクではありません/u,
    );
    expect(problem("devhub://agent/abcd")).toMatch(/\/\/ は付けません/u);
    expect(problem("devhub:robot/abcd")).toMatch(
      /という種類の devhub: リンクはありません/u,
    );
    expect(problem("devhub:agent/")).toMatch(/の後に指すものを付けてください/u);
    expect(problem("devhub:agent/abc")).toMatch(/4 文字以上/u);
    expect(problem("devhub:agent/a%2Fbcd")).toMatch(/エージェントの id/u);
    expect(problem("devhub:escalation/0")).toMatch(/エスカレーションの id/u);
    expect(problem("devhub:escalation/x")).toMatch(/エスカレーションの id/u);
    expect(problem("devhub:orchestrator/1")).toMatch(/の後には何も付けません/u);
    expect(problem("devhub:file//etc/passwd")).toMatch(/先頭の \/ を除いて/u);
    expect(problem("devhub:file/a/../etc")).toMatch(/\.\. の区切り/u);
    expect(problem("devhub:file/a%2F..%2Fb")).toMatch(/使えない文字/u);
    expect(problem("devhub:file/a.ts:0")).toMatch(/は 1 から数えます/u);
    expect(problem("devhub:file/a%ZZ.ts")).toMatch(
      /パーセントエンコードが正しくありません/u,
    );
    expect(problem("devhub:file/a b.ts")).toMatch(
      /パーセントエンコードしてください/u,
    );
    expect(problem("devhub:file/a.ts?x=1")).toMatch(/クエリ/u);
    expect(problem("devhub:workspace/%0A")).toMatch(
      /ワークスペースの id か名前/u,
    );
  });

  it("writes each canonically, and reads it back", () => {
    const links: DevhubLink[] = [
      { kind: "agent", agent: AGENT },
      { kind: "workspace", workspace: "my app" },
      { kind: "file", path: "/Users/me/a b/c:d.ts", line: 4, column: 2 },
      { kind: "file", path: "/tmp/#x?.md" },
      { kind: "escalation", number: anEscalationNumber(7) },
      { kind: "orchestrator" },
      { kind: "session", session: aSessionId("abc-123") },
    ];
    expect(links.map(formatDevhubLink)).toEqual([
      `devhub:agent/${AGENT}`,
      "devhub:workspace/my%20app",
      "devhub:file/Users/me/a%20b/c%3Ad.ts:4:2",
      "devhub:file/tmp/%23x%3F.md",
      "devhub:escalation/7",
      "devhub:orchestrator",
      "devhub:session/abc-123",
    ]);
    for (const link of links)
      expect(parsed(formatDevhubLink(link))).toEqual(link);
  });
});

const PLACES: LinkPlaces = {
  workspaces: [
    {
      id: aWorkspaceId("w1"),
      label: "app",
      root: workspaceRoot("/Users/me/app"),
      location: { kind: "local" },
      agents: [{ id: AGENT, name: "API fix", drawn: { status: "working" } }],
    },
    {
      id: aWorkspaceId("w2"),
      label: "app-login",
      root: workspaceRoot("/Users/me/app/worktrees/login"),
      location: { kind: "local" },
      agents: [
        {
          id: anAgentId("3f2a0000-0000"),
          name: "Login",
          drawn: { status: "idle" },
        },
      ],
    },
    aLinkableWorkspace({
      id: aWorkspaceId("w3"),
      label: "app",
      root: workspaceRoot("/srv/app"),
      location: { kind: "ssh", host: sshHost("box") },
    }),
  ],
  tasks: [{ id: aTaskId(3), number: aTaskNumber(3), title: "列追加の作業" }],
  escalations: [
    {
      number: anEscalationNumber(12),
      taskId: aTaskId(3),
      title: "列追加",
      state: "open",
    },
  ],
  orchestrator: true,
};

describe("resolving a link against what is open", () => {
  it("finds an agent by id or unique prefix, with its workspace", () => {
    const found = resolveDevhubLink(parsed(`devhub:agent/${AGENT}`), PLACES);
    expect(found).toMatchObject({
      kind: "ok",
      value: { kind: "agent", agent: { name: "API fix" } },
    });
    expect(
      resolveDevhubLink(parsed("devhub:agent/3f2a9c"), PLACES).kind === "ok",
    ).toBe(true);
    // Two agents start so, in two workspaces: it names neither.
    expect(resolveDevhubLink(parsed("devhub:agent/3f2a"), PLACES)).toEqual({
      kind: "refused",
      refusal: "このエージェントは開いていません。",
    });
  });

  it("finds a workspace by id or unique name", () => {
    expect(
      resolveDevhubLink(parsed("devhub:workspace/w2"), PLACES),
    ).toMatchObject({ kind: "ok", value: { workspace: { id: "w2" } } });
    expect(
      resolveDevhubLink(parsed("devhub:workspace/app-login"), PLACES),
    ).toMatchObject({ kind: "ok", value: { workspace: { id: "w2" } } });
    // Two are called app.
    expect(
      resolveDevhubLink(parsed("devhub:workspace/app"), PLACES).kind === "ok",
    ).toBe(false);
  });

  it("puts a file in the workspace whose root is its nearest ancestor", () => {
    expect(
      owningWorkspace(
        "/Users/me/app/worktrees/login/a.ts",
        PLACES.workspaces,
        onThisMac,
      )?.id,
    ).toBe("w2");
    expect(
      owningWorkspace("/Users/me/app/a.ts", PLACES.workspaces, onThisMac)?.id,
    ).toBe("w1");
    expect(
      owningWorkspace("/Users/me/apple", PLACES.workspaces, onThisMac),
    ).toBe(undefined);
    expect(resolveDevhubLink(parsed("devhub:file/etc/hosts"), PLACES)).toEqual({
      kind: "refused",
      refusal: "このファイルを含むワークスペースが開いていません。",
    });
  });

  it("finds an escalation, and the Orchestrator row", () => {
    expect(
      resolveDevhubLink(parsed("devhub:escalation/12"), PLACES),
    ).toMatchObject({
      kind: "ok",
      value: { escalation: { title: "列追加" } },
    });
    expect(
      resolveDevhubLink(parsed("devhub:escalation/13"), PLACES).kind === "ok",
    ).toBe(false);
    expect(
      resolveDevhubLink(parsed("devhub:orchestrator"), PLACES).kind === "ok",
    ).toBe(true);
  });
});

describe("a link from outside DevHub", () => {
  it("reads devhub://, a trailing slash and the canonical form as one link", () => {
    for (const url of [
      `devhub:agent/${AGENT}`,
      `devhub://agent/${AGENT}`,
      `devhub:///agent/${AGENT}/`,
      ` DEVHUB://agent/${AGENT} `,
    ]) {
      const read = parseExternalDevhubUrl(url);
      expect(read).toEqual({
        kind: "ok",
        value: { kind: "agent", agent: AGENT },
      });
      if (read.kind === "ok")
        expect(formatDevhubLink(read.value)).toBe(`devhub:agent/${AGENT}`);
    }
    expect(parseExternalDevhubUrl("devhub://orchestrator/")).toEqual({
      kind: "ok",
      value: { kind: "orchestrator" },
    });
    expect(parseExternalDevhubUrl("devhub://file/Users/me/a.ts:3")).toEqual({
      kind: "ok",
      value: { kind: "file", path: "/Users/me/a.ts", line: 3 },
    });
  });

  it("still refuses // inside DevHub, and what is no link from outside", () => {
    expect(parseDevhubLink(`devhub://agent/${AGENT}`).kind === "ok").toBe(
      false,
    );
    expect(parseExternalDevhubUrl("devhub://nothing/1").kind === "ok").toBe(
      false,
    );
    expect(parseExternalDevhubUrl("https://example.com").kind === "ok").toBe(
      false,
    );
    expect(parseExternalDevhubUrl("devhub://agent/ab").kind === "ok").toBe(
      false,
    );
  });
});

describe("a copied link", () => {
  it("is Markdown with the place's name, its brackets escaped", () => {
    const link: DevhubLink = { kind: "agent", agent: AGENT };
    expect(markdownDevhubLink("API fix", link)).toBe(
      `[API fix](devhub:agent/${AGENT})`,
    );
    expect(markdownDevhubLink("a [b]\\n  c", link)).toBe(
      `[a \\[b\\]\\\\n c](devhub:agent/${AGENT})`,
    );
    expect(markdownDevhubLink("  ", link)).toBe(
      `[devhub:agent/${AGENT}](devhub:agent/${AGENT})`,
    );
  });

  it("names what was found by its id, whatever found it", () => {
    const places: LinkPlaces = aLinkPlaces({
      workspaces: [
        {
          id: aWorkspaceId("w1"),
          label: "login-fix",
          root: workspaceRoot("/Users/me/app"),
          location: { kind: "local" },
          agents: [{ id: AGENT, name: "API fix", drawn: { status: "idle" } }],
        },
      ],
      tasks: [{ id: aTaskId(3), number: aTaskNumber(3), title: "列追加" }],
      orchestrator: true,
    });
    const found = resolveDevhubLink({ kind: "agent", agent: "3f2a" }, places);
    if (found.kind === "refused") throw new Error("not found");
    expect(linkToTarget(found.value)).toEqual({ kind: "agent", agent: AGENT });
    expect(linkTargetName(found.value)).toBe("API fix");
    const workspace = resolveDevhubLink(
      { kind: "workspace", workspace: "login-fix" },
      places,
    );
    if (workspace.kind === "refused") throw new Error("not found");
    expect(formatDevhubLink(linkToTarget(workspace.value))).toBe(
      "devhub:workspace/w1",
    );
    const task = resolveDevhubLink(
      { kind: "task", number: aTaskNumber(3) },
      places,
    );
    if (task.kind === "refused") throw new Error("not found");
    expect(linkTargetName(task.value)).toBe("%3 列追加");
  });
});
