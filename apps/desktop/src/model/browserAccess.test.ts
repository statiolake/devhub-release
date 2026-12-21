import { describe, expect, it } from "vitest";
import {
  AGENT_GRANTS,
  BROWSER_GRANTS,
  PHONE_BROWSER_GRANTS,
  browserReach,
  browserRefusal,
  fillLoginsRefusal,
  grantCommand,
  grantsLine,
  grantsOf,
  grantsWord,
  isAgentGrant,
  isBrowserGrant,
  narrowed,
  programReach,
  secretsForProgramsRefusal,
  usesBrowser,
  withGrant,
} from "./browserAccess.js";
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
      "フルセッション・プライベート",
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
    expect(text).toContain("このエージェント (alice)");
    expect(text).toContain("「フルセッション」");
    expect(text).toContain("繰り返さず");
    expect(text).toMatch(/Playwright/u);
    expect(text).toContain("マスターに一度こう頼み");
    expect(text).toContain("toggle full_session");
  });

  it("offers either container grant when it has neither", () => {
    const text = browserRefusal("alice", undefined, toggle);
    expect(text).toContain("「プライベート」か「フルセッション」");
    expect(text).toContain("toggle private");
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
    expect(text).toContain("このエージェント (alice)");
    expect(text).toContain("「ログイン情報を入力する」の許可がない");
    expect(text).toContain("ステータスバーにあるブラウザの項目");
    expect(text).toContain("toggle fill_logins");
    // The words passed on are the person's: the UI, never a CLI form.
    expect(text).not.toMatch(/devhub (?:--)?[a-z]{2,}/u);
    expect(text).toContain("何度も試さないでください");
    expect(text).toContain(
      "ほかのブラウザで代わりにログインしようとしないでください",
    );
  });
});

describe("the grant to pass secrets to programs", () => {
  it("is the Agent's, beside the browser's: one list, not a browser grant, off by default, never set from a phone", () => {
    expect(AGENT_GRANTS.at(-1)).toBe("secrets_for_programs");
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
    expect(text).toContain("このエージェント (alice)");
    expect(text).toContain(
      "「コマンドと SSH にシークレットを渡す」の許可がない",
    );
    expect(text).toContain(
      "GITHUB_TOKEN=devhub://local/github-token を渡しませんでした",
    );
    expect(text).toContain("ステータスバーにある許可の項目");
    expect(text).toContain("toggle secrets_for_programs");
    // The words passed on are the person's: the UI, never a CLI form.
    expect(text).not.toMatch(/devhub (?:--)?[a-z]{2,}/u);
    expect(text).toContain("渡すたびにマスターの承認が要ります");
    expect(text).toContain("何度も試さないでください");
    expect(text).toContain("値を別の方法で手に入れようとしないでください");
  });
});
