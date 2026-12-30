import { aPaneId } from "./ids.testKit.js";
import { describe, expect, it } from "vitest";
import {
  AGENT_GRANTS,
  BROWSER_GRANTS,
  PHONE_BROWSER_GRANTS,
  browserReach,
  askAgentsRefusal,
  mayAskAside,
  browserRefusal,
  EACH_FILL,
  EACH_HANDED,
  EACH_SSH,
  fillLoginsRefusal,
  grantCommand,
  grantsLine,
  grantsOf,
  grantsSummary,
  grantsWord,
  isAgentGrant,
  isBrowserGrant,
  narrowed,
  programReach,
  SSH_GRANT_OFF_COMMENT,
  defaultGrants,
  secretsForProgramsRefusal,
  sshRefusal,
  usesBrowser,
  withGrant,
} from "./grants.js";
import { newTerminalRefusal, terminalGrantRefusal } from "./terminalAccess.js";
import { isCommandId } from "./commands.js";

describe("an Agent's browser grants", () => {
  it("are kept in one order, without repeats", () => {
    expect(grantsOf(["send_files", "private", "private"])).toEqual([
      "private",
      "send_files",
    ]);
    expect(withGrant(["private"], "full_session", true)).toEqual([
      "full_session",
      "private",
    ]);
    expect(withGrant(["full_session", "private"], "private", false)).toEqual([
      "full_session",
    ]);
    expect(withGrant([], "private", false)).toEqual([]);
  });

  it("use the browser with either container grant, never with the file grants alone", () => {
    expect(usesBrowser([])).toBe(false);
    expect(usesBrowser(["send_files"])).toBe(false);
    expect(usesBrowser(["receive_files", "send_files"])).toBe(false);
    expect(usesBrowser(["private"])).toBe(true);
    expect(usesBrowser(["full_session"])).toBe(true);
  });

  it("narrow when a container grant goes, not when one comes or files change", () => {
    expect(narrowed(["full_session", "private"], ["private"])).toBe(true);
    expect(narrowed(["private"], [])).toBe(true);
    expect(narrowed(["private"], ["full_session", "private"])).toBe(false);
    expect(narrowed(["private", "send_files"], ["private"])).toBe(false);
    expect(narrowed(["private", "receive_files"], ["private"])).toBe(false);
  });

  it("read only the words that name a grant", () => {
    for (const grant of BROWSER_GRANTS)
      expect(isBrowserGrant(grant)).toBe(true);
    for (const word of ["full", "secret", "off", "", 1, undefined])
      expect(isBrowserGrant(word)).toBe(false);
  });

  it("are said as オフ or the short words, and as なし or the labels", () => {
    expect(grantsWord([])).toBe("オフ");
    expect(grantsLine([])).toBe("なし");
    expect(grantsLine(["full_session", "private"])).toBe(
      "Full Session・プライベート",
    );
  });

  it("are summed up for the status bar as short with all of them on as with one", () => {
    expect(grantsSummary([])).toEqual({ text: "許可なし" });
    expect(grantsSummary(["private"])).toEqual({ text: "許可", count: 1 });
    expect(grantsSummary(AGENT_GRANTS)).toEqual({
      text: "許可",
      count: AGENT_GRANTS.length,
    });
    expect(grantsSummary(["read", "type"])).toEqual({ text: "許可", count: 2 });
    // The listing an Agent reads.
    expect(grantsWord(AGENT_GRANTS)).toBe(
      "Full・プライベート・送信・受信・ログイン・シークレット・SSH・横の質問",
    );
  });

  it("are each toggled by a command of its own", () => {
    for (const grant of AGENT_GRANTS)
      expect(isCommandId(grantCommand(grant))).toBe(true);
    expect(grantCommand("private")).toBe("browser_access_private");
    expect(grantCommand("secrets_for_programs")).toBe(
      "agent_access_secrets_for_programs",
    );
  });

  it("are set from a phone only for the containers, as before", () => {
    expect(PHONE_BROWSER_GRANTS).toEqual(["full_session", "private"]);
  });
});

describe("the refusal an Agent without a grant is given", () => {
  const toggle = (grant: string) => `toggle ${grant}`;

  it("names this Agent and the grant, and asks it to ask the master, not retry or use a browser of its own", () => {
    const text = browserRefusal("alice", "full_session", toggle);
    expect(text).toContain("このエージェント（alice）");
    expect(text).toContain("「Full Session」");
    expect(text).toContain("繰り返さず");
    expect(text).toMatch(/Playwright/u);
    expect(text).toContain("マスターに一度こう頼み");
    expect(text).toContain("toggle full_session");
  });

  it("offers either container grant when it has neither", () => {
    const text = browserRefusal("alice", undefined, toggle);
    expect(text).toContain("「プライベート」か「Full Session」");
    expect(text).toContain("toggle private");
  });
});

describe("every refusal for want of a grant", () => {
  const toggle = (grant: string) => `toggle ${grant}`;

  it.each([
    ["the browser", browserRefusal("alice", "private", toggle)],
    ["logins", fillLoginsRefusal("alice", toggle)],
    ["secrets", secretsForProgramsRefusal("alice", "A=devhub://a/b", toggle)],
    ["ssh", sshRefusal("alice", "鍵での署名", toggle)],
    ["another Agent", askAgentsRefusal("alice", "bob", toggle)],
    ["a terminal", terminalGrantRefusal(aPaneId("r7"), "zsh", "type")],
    ["a new terminal", newTerminalRefusal()],
  ])(
    "%s: whose word it is, once and no way round, the words to pass on, and what to do without",
    (_name, text) => {
      expect(text).toMatch(
        /決めるのはマスターだけです。繰り返さず、.*マスターに一度こう頼み、許可されてから続けてください: 「.+」頼めないとき（.+）は、.+を報告に書いてください。/u,
      );
      expect(text).not.toMatch(/。。|undefined/u);
    },
  );

  it("sets the Agent's name and what it is let do apart where either is in Latin letters", () => {
    expect(sshRefusal("alice", "鍵での署名", toggle)).toContain("alice に SSH");
    expect(browserRefusal("alice", undefined, toggle)).toContain(
      "alice に DevHub",
    );
    expect(fillLoginsRefusal("alice", toggle)).toContain("alice にログイン");
  });
});

describe("the grant to ask for logins to be filled", () => {
  it("is last in the popup, off by default, and never set from a phone", () => {
    expect(BROWSER_GRANTS.at(-1)).toBe("fill_logins");
    expect(grantsOf([])).not.toContain("fill_logins");
    expect(PHONE_BROWSER_GRANTS).not.toContain("fill_logins");
    expect(usesBrowser(["fill_logins"])).toBe(false);
  });

  it("is refused with what is off, the words to pass on, and every way to turn it on", () => {
    const text = fillLoginsRefusal("alice", (grant) => `toggle ${grant}`);
    expect(text).toContain("このエージェント（alice）");
    expect(text).toContain("「ログイン情報を入力する」の許可がない");
    expect(text).toContain("ステータスバー右の許可の項目");
    expect(text).toContain("toggle fill_logins");
    // The words passed on are the person's: the UI, never a CLI form.
    expect(text).not.toMatch(/devhub (?:--)?[a-z]{2,}/u);
    expect(text).toContain("繰り返さず");
    expect(text).toContain("ほかのブラウザで代わりにログインしようとせず");
  });
});

describe("the grant to pass secrets to programs", () => {
  it("is the Agent's, beside the browser's: one list, not a browser grant, off by default, never set from a phone", () => {
    expect(AGENT_GRANTS.at(-3)).toBe("secrets_for_programs");
    expect(BROWSER_GRANTS as readonly string[]).not.toContain(
      "secrets_for_programs",
    );
    expect(isAgentGrant("secrets_for_programs")).toBe(true);
    expect(isBrowserGrant("secrets_for_programs")).toBe(false);
    expect(PHONE_BROWSER_GRANTS as readonly string[]).not.toContain(
      "secrets_for_programs",
    );
    expect(usesBrowser(["secrets_for_programs"])).toBe(false);
    expect(narrowed(["private", "secrets_for_programs"], ["private"])).toBe(
      false,
    );
    expect(grantsOf(["secrets_for_programs", "private"])).toEqual([
      "private",
      "secrets_for_programs",
    ]);
    expect(grantsWord(["private", "secrets_for_programs"])).toBe(
      "プライベート・シークレット",
    );
  });

  it("is said apart from what the browser reaches", () => {
    expect(browserReach(["private", "secrets_for_programs"])).not.toContain(
      "secrets exec",
    );
    expect(programReach(["private"])).toBe("なし");
    expect(programReach(["secrets_for_programs"])).toContain("secrets exec");
  });

  it("is refused with what was not handed over, the words to pass on, and every way to turn it on", () => {
    const text = secretsForProgramsRefusal(
      "alice",
      "GITHUB_TOKEN=devhub://local/github-token",
      (grant) => `toggle ${grant}`,
    );
    expect(text).toContain("このエージェント（alice）");
    expect(text).toContain("「コマンドにシークレットを渡す」の許可がない");
    expect(text).toContain(
      "GITHUB_TOKEN=devhub://local/github-token を渡しませんでした",
    );
    expect(text).toContain("ステータスバー右の許可の項目");
    expect(text).toContain("toggle secrets_for_programs");
    expect(text).not.toMatch(/devhub (?:--)?[a-z]{2,}/u);
    expect(text).toContain(`許可されても、${EACH_HANDED}。`);
    expect(text).toContain("繰り返さず");
    expect(text).toContain("値を別の方法で手に入れようとせず");
  });
});

describe("whose word a use is, once it is granted", () => {
  it("is the person's each time, and what is remembered is only of the sources they wrote, until DevHub quits", () => {
    // What decides it: `Credentials.approve`, `Credentials.approveProgram`.
    for (const each of [EACH_FILL, EACH_HANDED])
      expect(each).toMatch(
        /^(?:入力の|渡す)たびにマスターが承認する。例外は(?:渡す参照がすべて、)?マスターが設定の \[secrets\] remember_until_quit に書いた出どころのもの(?:のとき)?だけで、同じエージェントが.*長くても DevHub を終えるまで覚える$/u,
      );
  });
});

describe("the grant to use ssh", () => {
  it("leaves each use the person's, but a signature they allowed until DevHub quits at the question", () => {
    // What decides it: `Credentials.approveSsh`.
    expect(EACH_SSH).toMatch(
      /^使うたびにマスターが承認するか入力する。例外は鍵での署名で、マスターがその質問で.*選んだときだけ、同じエージェントが同じ鍵で同じホストに.*長くても DevHub を終えるまで覚える$/u,
    );
  });

  it("is the Agent's, a grant of its own: not the browser's, not the programs', off by default, never set from a phone", () => {
    expect(AGENT_GRANTS.at(-2)).toBe("ssh");
    expect(isAgentGrant("ssh")).toBe(true);
    expect(isBrowserGrant("ssh")).toBe(false);
    expect(PHONE_BROWSER_GRANTS as readonly string[]).not.toContain("ssh");
    expect(usesBrowser(["ssh"])).toBe(false);
    expect(defaultGrants([], [], [], [])).toEqual([]);
    expect(defaultGrants(["private"], [], ["ssh"], [])).toEqual([
      "private",
      "ssh",
    ]);
    expect(isCommandId(grantCommand("ssh"))).toBe(true);
  });

  it("is refused with what was asked, the words to pass on, every way to turn it on, and no other road", () => {
    const text = sshRefusal(
      "alice",
      "ssh://build.example.com のユーザー deploy のパスワードの求め",
      (grant) => `toggle ${grant}`,
    );
    expect(text).toContain("このエージェント（alice）");
    expect(text).toContain("「SSH を使う」の許可がない");
    expect(text).toContain("ssh には何も渡していません");
    expect(text).toContain("ステータスバー右の許可の項目");
    expect(text).toContain("toggle ssh");
    expect(text).toContain("繰り返さず");
    expect(text).not.toMatch(/devhub (?:--)?[a-z]{2,}/u);
  });

  it("is said where ssh prints it, in characters ssh does not escape", () => {
    // ssh prints a key's comment when the agent refuses its signature, and
    // escapes what is not printable ASCII outside a UTF-8 locale: the
    // sentence must read without the label.
    const ascii = SSH_GRANT_OFF_COMMENT.replace("SSH を使う", "");
    expect(ascii).toMatch(/^[\x20-\x7e]+$/u);
    expect(SSH_GRANT_OFF_COMMENT).toContain("Do not retry");
  });
});

describe("the grant to ask another Agent on the side", () => {
  it("is the Agent's last, off by default, said beside the programs' and never set from a phone", () => {
    expect(AGENT_GRANTS.at(-1)).toBe("ask_agents");
    expect(defaultGrants([], [], [], ["ask_agents"])).toEqual(["ask_agents"]);
    expect(PHONE_BROWSER_GRANTS as readonly string[]).not.toContain(
      "ask_agents",
    );
    expect(isCommandId(grantCommand("ask_agents"))).toBe(true);
    expect(programReach(["ask_agents"])).toContain("agent ask");
    expect(browserReach(["private", "ask_agents"])).not.toContain("agent ask");
  });

  it("is needed by whoever is neither the person nor the leader of the one asked", () => {
    expect(mayAskAside("person", false, [])).toBe(true);
    expect(mayAskAside("leader", true, [])).toBe(true);
    expect(mayAskAside("leader", false, [])).toBe(false);
    expect(mayAskAside("agent", true, ["private"])).toBe(false);
    expect(mayAskAside("agent", false, ["ask_agents"])).toBe(true);
  });

  it("is refused with who was not asked, the words to pass on, and what needs no grant", () => {
    const text = askAgentsRefusal("alice", "bob", (grant) => `toggle ${grant}`);
    expect(text).toContain("このエージェント（alice）");
    expect(text).toContain("bob には何も聞いていません");
    expect(text).toContain("リーダーが自分のメンバーに聞くときだけ");
    expect(text).toContain("toggle ask_agents");
    expect(text).toContain("agent read");
  });
});
