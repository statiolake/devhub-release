import { describe, expect, it } from "vitest";
import { changedFacts, identityFacts } from "./trustWords";

describe("what a server is, on the question of trust", () => {
  it("is where it connects, and all else its file says of it", () => {
    expect(
      identityFacts({
        transport: "http",
        url: "https://example.com/mcp",
        headers: [],
        files: [{ kind: "unresolved", path: "/w/headers.sh", reason: "none" }],
        also: [
          { name: "headersHelper", value: "./headers.sh" },
          { name: "other", value: { hidden: true, hash: "ab" } },
        ],
      }),
    ).toEqual([
      ["接続先", "https://example.com/mcp"],
      ["スクリプト", "/w/headers.sh、ハッシュ未計算: none"],
      ["設定の headersHelper", "./headers.sh"],
      ["設定の other", "‹hidden›"],
    ]);
  });
});

describe("a server that was trusted as something else", () => {
  const hidden = (hash: string) => ({ hidden: true, hash }) as const;

  it("says which facts changed, each as it was and as it is, and leaves the rest", () => {
    expect(
      changedFacts(
        {
          transport: "stdio",
          command: "node",
          args: ["./a.js"],
          cwd: "/srv/app",
          env: [{ name: "MODE", value: "read" }],
        },
        {
          transport: "stdio",
          command: "node",
          args: ["./b.js"],
          cwd: "/srv/app",
          env: [],
        },
      ),
    ).toEqual([
      {
        label: "変更あり",
        values: ["前に信頼したときと違うところ: 実行、環境"],
      },
      { label: "実行", values: ["前: node ./a.js", "今: node ./b.js"] },
      { label: "フォルダ", values: ["/srv/app"] },
      { label: "環境", values: ["前: MODE=read", "今: なし"] },
    ]);
  });

  it("says that a hidden value changed, and never the value or its hash", () => {
    const facts = changedFacts(
      {
        transport: "stdio",
        command: "serve",
        args: ["--key", hidden("old-arg")],
        env: [
          { name: "API_KEY", value: hidden("old-env") },
          { name: "OTHER_KEY", value: hidden("same") },
        ],
      },
      {
        transport: "stdio",
        command: "serve",
        args: ["--key", hidden("new-arg")],
        env: [
          { name: "API_KEY", value: hidden("new-env") },
          { name: "OTHER_KEY", value: hidden("same") },
        ],
      },
    );
    expect(facts).toEqual([
      {
        label: "変更あり",
        values: ["前に信頼したときと違うところ: 実行、環境"],
      },
      {
        label: "実行",
        values: ["serve --key ‹hidden›", "引数の値（非表示）が変わった"],
      },
      {
        label: "環境",
        values: [
          "API_KEY=‹hidden› OTHER_KEY=‹hidden›",
          "API_KEY の値（非表示）が変わった",
        ],
      },
    ]);
    expect(JSON.stringify(facts)).not.toMatch(/old-|new-|same/u);
  });

  it("says a header whose value changed", () => {
    const server = (hash: string) =>
      ({
        transport: "http",
        url: "https://mcp.example.com",
        headers: [{ name: "Authorization", value: hidden(hash) }],
      }) as const;
    expect(changedFacts(server("a"), server("b")).at(-1)).toEqual({
      label: "ヘッダー",
      values: [
        "Authorization（値は非表示）",
        "Authorization の値（非表示）が変わった",
      ],
    });
  });
});
