import { describe, expect, it } from "vitest";
import {
  errorWire,
  errorWireAt,
  failureLine,
  failureText,
  NamedFailure,
  reasonOf,
  withDetail,
} from "./failure.js";
import { programSaid, programWhy } from "./programSaid.js";
import { Refusal } from "./refusal.js";
import {
  REDACTED,
  fieldNamesSecret,
  namesSecret,
  scrubSecrets,
  shapedAsSecret,
} from "./secretShapes.js";

/** A run of `length` characters no scan of this file takes for a real token. */
const run = (length: number) => "a1".repeat(length).slice(0, length);

describe("a credential in running text", () => {
  it.each([
    ["a token of a vendor's", `key sk-ant-${run(9)} no`, `key ${REDACTED} no`],
    ["", `key sk-${run(20)} no`, `key ${REDACTED} no`],
    ["the shortest of GitHub's", `ghp_${run(16)}`, REDACTED],
    ["", `x_ghs_${run(16)}`, `x_${REDACTED}`],
    ["", `github_pat_${run(16)}`, REDACTED],
    ["", `glpat-${run(16)}`, REDACTED],
    ["", `xoxb-${run(10)}`, REDACTED],
    ["", `AKIA${run(16).toUpperCase()}`, REDACTED],
    ["", `eyJ${run(20)}.${run(20)}`, REDACTED],
    ["a scheme's", "sent Bearer abcdefgh", `sent Bearer ${REDACTED}`],
    ["", `with token ${run(16)}`, `with token ${REDACTED}`],
    ["a header's", "Authorization: Basic x y", `Authorization: ${REDACTED}`],
    ["a URL's", "http://me:pw@proxy:80/x", `http://${REDACTED}@proxy:80/x`],
    ["", `https://u:ghp_${run(20)}@h`, `https://${REDACTED}@h`],
    [
      "a named one",
      "--token=a GITHUB_TOKEN=b",
      `--token=${REDACTED} GITHUB_TOKEN=${REDACTED}`,
    ],
    ["", "token=abc&x=1", `token=${REDACTED}&x=1`],
    ["", 'password="hunter2 ...', `password="${REDACTED} ...`],
    ["", "password: hunter2", `password: ${REDACTED}`],
    ["", "secret='a b' c", `secret='${REDACTED}' c`],
  ])("%s is replaced: %s", (_what, text, kept) => {
    expect(scrubSecrets(text)).toBe(kept);
  });

  it("is replaced in JSON, which stays JSON", () => {
    expect(scrubSecrets('{"apiKey":"abc 1","x":1}')).toBe(
      `{"apiKey":"${REDACTED}","x":1}`,
    );
  });

  it.each([
    "nothing to hide",
    "unexpected token: }",
    "Basic authentication failed",
    "the task-list-of-the-whole-repository",
    "commit 0123456789012345678901234567890123456789",
  ])("is not seen in: %s", (text) => {
    expect(scrubSecrets(text)).toBe(text);
  });
});

describe("what follows a key's name", () => {
  const value = run(12);
  const token = `ghp_${run(20)}`;
  /** `inside` as a placeholder. */
  const placed = (inside: string) => `\${${inside}}`;

  it.each([
    ["DevHub's store", "devhub://local/anthropic-api-key"],
    ["1Password", "op://Work Vault/item with spaces/field"],
    ["one still to be mended", "op://Private"],
    ["the environment", placed("GITHUB_TOKEN")],
    ["an input", placed("input:github-token")],
    ["the environment, or nothing", placed("GITHUB_TOKEN:-")],
    ["either of two variables", placed(`GITHUB_TOKEN:-${placed("TOKEN")}`)],
  ])("a reference to %s is shown: %s", (_what, ref) => {
    for (const text of [
      `secret_env.API_KEY: ${ref}`,
      `--token=${ref}`,
      `{"apiKey":"${ref}","x":1}`,
      `password = '${ref}'`,
      `Authorization: ${ref}`,
      `Authorization: Bearer ${ref}`,
    ])
      expect(scrubSecrets(text), text).toBe(text);
  });

  it("a placeholder is shown in a URL, and a password is not", () => {
    for (const text of [
      `https://me:${placed("PW")}@h/x`,
      `https://${placed("env:TOKEN")}@h/x`,
    ])
      expect(scrubSecrets(text), text).toBe(text);
    expect(scrubSecrets(`https://me:${value}@h/x`)).toBe(
      `https://${REDACTED}@h/x`,
    );
  });

  it.each([
    ["a value", value],
    ["one that begins as a placeholder", `${placed("PW")}${value}`],
    ["a placeholder's default", placed(`PW:-${value}`)],
    ["one that begins with a dollar", `$${value}`],
    ["a token in a reference's place", `op://Private/${token}/field`],
  ])("%s is not: %s", (_what, held) => {
    for (const text of [
      `API_KEY: ${held}`,
      `--token=${held}`,
      `{"apiKey":"${held}"}`,
      `password = '${held}'`,
      `Authorization: ${held}`,
      `Authorization: Bearer ${held}`,
    ]) {
      const shown = scrubSecrets(text);
      expect(shown, text).toContain(REDACTED);
      expect(shown, text).not.toContain(value);
    }
  });

  it("a default is cut by its placeholder's own name, wherever it stands", () => {
    for (const name of ["API_KEY", "TOKEN", "SESSION"])
      expect(scrubSecrets(`run ${placed(`${name}:-${value}`)} x`)).toBe(
        `run ${placed(`${name}:-${REDACTED}`)} x`,
      );
    const plain = `run ${placed("REGION:-eu-west-1")} x`;
    expect(scrubSecrets(plain)).toBe(plain);
    expect(scrubSecrets(`cut short: \${TOKEN:-${value}`)).not.toContain(value);
  });

  it("a value beside a reference is not", () => {
    expect(scrubSecrets(`token: op://a/b/c, password: ${value}`)).toBe(
      `token: op://a/b/c, password: ${REDACTED}`,
    );
  });
});

describe("the two kinds of shape", () => {
  const value = run(24);
  const marker = (end: string) => `-----${end} OPENSSH PRIVATE KEY-----`;
  const key = `${marker("BEGIN")}\n${value}\n${value}\n${marker("END")}`;

  /** `text` as each path a failure of DevHub's own is read by gives it. */
  const own = (text: string): readonly string[] => {
    const named = new NamedFailure(
      withDetail(errorWireAt("workspace_unavailable"), text),
    );
    return [
      new Refusal(text).message,
      new Refusal(text).shown,
      failureText(new Refusal(text)),
      reasonOf(new Refusal(text)).shown,
      failureLine(errorWire(new Refusal(text))),
      failureText(named),
      named.message,
      failureLine(withDetail(errorWireAt("request_refused"), text)),
    ];
  };
  /** The same as another's words: thrown, and put into a sentence. */
  const others = (text: string): readonly string[] => [
    failureText(new Error(text)),
    failureText(text),
    programSaid(text),
    new Refusal(`x: ${programSaid(text)}`).message,
  ];

  it.each([
    ["a vendor's token", `ghp_${value}`],
    ["a private key", key],
    ["one with JSON's line breaks", key.replaceAll("\n", "\\n")],
    ["one cut short", key.slice(0, 80)],
    ["a URL's password", `https://me:${value}@h/x`],
    ["a Bearer header", `Authorization: Bearer ${value}`],
    ["a Basic one", `Authorization: Basic ${value}`],
    ["the header's value alone", `Bearer ${value}`],
  ])("%s is cut whoever says it", (_what, text) => {
    for (const read of [...own(`できません: ${text}`), ...others(text)]) {
      expect(read).toContain(REDACTED);
      expect(read).not.toContain(value.slice(0, 20));
    }
  });

  it.each([
    "OPENAI_API_KEY: 1Password はまだ読めません",
    "token: expired",
    "Basic settings are not saved",
  ])("a guess is cut from another's words only: %s", (text) => {
    for (const read of own(text)) expect(read).toContain(text);
    for (const read of others(text)) expect(read).toContain(REDACTED);
  });

  it("a private key is cut before one line of what holds it is picked", () => {
    expect(programWhy(`error: bad key\n${key}`)).toBe("error: bad key");
    expect(programWhy(key)).toBe(REDACTED);
  });

  it("a private key's first line alone is no key", () => {
    const text = `鍵は「${marker("BEGIN")}」で始まります`;
    for (const read of [...own(text), ...others(text)])
      expect(read).toContain(text);
  });
});

describe("a whole value", () => {
  it("is a credential by how it begins, however short, or as one long run", () => {
    for (const value of [
      "sk-x",
      "sk_x",
      "ghp_x",
      "ghu_x",
      "github_pat_x",
      "glpat-x",
      "xoxb-x",
      "AKIAX",
      "AIzaX",
      "eyJx",
      "Bearer x",
      run(32),
    ])
      expect(shapedAsSecret(value), value).toBe(true);
    for (const value of ["eu-west-1", "disk-1", "/usr/bin/node", run(31)])
      expect(shapedAsSecret(value), value).toBe(false);
  });
});

describe("what is named as a secret is", () => {
  it.each([
    ["GITHUB_TOKEN", true, true],
    ["passphrase", true, true],
    ["Proxy-Authorization", true, true],
    ["oauth", true, true],
    ["secretAccessKey", true, true],
    ["userCode", true, true],
    ["set-cookie", true, true],
    // a value given to it is one, a message's field mostly is not
    ["key", true, false],
    ["private", true, false],
    ["signature", true, false],
    ["session", true, false],
    ["semanticTokens", true, false],
    // begins alike: hidden where a value is given, to be safe
    ["GIT_AUTHOR_NAME", true, false],
    ["authority", true, false],
    ["keyboard", true, false],
    ["keywords", true, false],
    ["TOKENIZERS_PARALLELISM", true, false],
    ["AUTHOR_TOKEN", true, true],
  ])("%s", (name, given, field) => {
    expect(namesSecret(name)).toBe(given);
    expect(fieldNamesSecret(name)).toBe(field);
  });

  it.each([
    "author: alice",
    "authority: example.com",
    "keyboard: us",
    "tokenizer: bpe",
    "Error: authentication failed: no such user",
    "Basic authentication failed",
    "signature: fn(a: i32)",
    "Permission denied (publickey,password).",
  ])("%s is read whole", (text) => {
    expect(scrubSecrets(text)).toBe(text);
  });
});
