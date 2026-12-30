import { ok, refused } from "./result.js";
import { describe, expect, it } from "vitest";
import {
  devhubRef,
  parseDevhubRef,
  parseSecretRef,
  secretRef,
  secretRefProblem,
  secretSourceProblem,
  sourceOf,
} from "./secretRef.js";

describe("a secret reference", () => {
  it("reads DevHub's own store's, by namespace and name", () => {
    expect(parseSecretRef("devhub://work/anthropic-api-key")).toEqual(
      ok({
        kind: "devhub",
        namespace: "work",
        name: "anthropic-api-key",
        uri: "devhub://work/anthropic-api-key",
      }),
    );
  });

  it("hands a 1Password one over as written, its parts only checked to be there", () => {
    for (const uri of [
      "op://Private/Anthropic/credential",
      "op://Private/Anthropic Key/API/credential",
      "op://Work Vault/item with spaces/field",
    ])
      expect(parseSecretRef(uri)).toEqual(
        ok({
          kind: "op",
          vault: uri.slice("op://".length).split("/")[0],
          uri,
        }),
      );
  });

  it("does not say again what is no reference: it may be the key itself", () => {
    expect(JSON.stringify(parseSecretRef("sk-canary"))).not.toContain("canary");
  });

  it.each([
    ["anthropic-api-key", "シークレットの参照ではありません"],
    ["", "シークレットの参照ではありません"],
    ["DEVHUB://work/k", "シークレットの参照ではありません"],
    ["devhub://work/a/b", "<名前空間>/<名前> の 2 つだけ"],
    ["devhub://Work/k", "名前空間と名前は英小文字"],
    ["devhub://work/K", "名前空間と名前は英小文字"],
    ["devhub://work/../k", "<名前空間>/<名前> の 2 つだけ"],
    ["devhub://work/..", "名前空間と名前は英小文字"],
    ["devhub://work/k?x=1", "名前空間と名前は英小文字"],
    ["devhub://work/k#f", "名前空間と名前は英小文字"],
    [`devhub://work/${"k".repeat(65)}`, "名前空間と名前は英小文字"],
    ["op://a/b/c/d/e", "<保管庫>/<項目>/<フィールド>"],
    ["op://Private/Item/fi\neld", "制御文字は書けません"],
  ])("refuses %j, saying why and both forms", (text, why) => {
    const parsed = parseSecretRef(text);
    if (parsed.kind === "ok") throw new Error(`${text} parsed`);
    const problem = parsed.refusal;
    expect(problem).toContain(why);
    expect(problem).toContain("devhub://<名前空間>/<名前>");
    expect(problem).toContain("op://<保管庫>/<項目>/<フィールド>");
  });

  it.each([
    ["devhub://local", "名前", "devhub://local/<名前>"],
    ["devhub://local/", "名前", "devhub://local/<名前>"],
    ["devhub:///k", "名前空間", "devhub://<名前空間>/k"],
    ["devhub://", "名前空間と名前", "devhub://<名前空間>/<名前>"],
    ["op://work", "項目とフィールド", "op://work/<項目>/<フィールド>"],
    ["op://work/Item", "フィールド", "op://work/Item/<フィールド>"],
    ["op://work//field", "項目", "op://work/<項目>/field"],
    [
      "op://work/Item//field",
      "セクション",
      "op://work/Item/<セクション>/field",
    ],
  ])("says what %j lacks, and it written whole", (text, lacks, whole) => {
    expect(secretRefProblem(text)).toBe(
      `${JSON.stringify(text)} には${lacks}がありません。${whole} の形で書いてください。`,
    );
  });

  it("is built from parts only through the parser", () => {
    expect(devhubRef("local", "github-token").uri).toBe(
      "devhub://local/github-token",
    );
    expect(() => devhubRef("local", "A B")).toThrow("名前空間と名前は英小文字");
    expect(() => secretRef("nope")).toThrow("シークレットの参照ではありません");
  });

  it("is DevHub's own where only that is allowed", () => {
    expect(parseDevhubRef("devhub://local/k")).toMatchObject(
      ok({ kind: "devhub" }),
    );
    expect(parseDevhubRef("op://Private/A/k")).toEqual(
      refused(expect.stringContaining("1Password の参照です")),
    );
  });

  it("has a source, as remember_until_quit lists them", () => {
    expect(sourceOf(secretRef("devhub://work/k"))).toBe("devhub://work");
    expect(sourceOf(secretRef("op://Private/A/k"))).toBe("op://Private");
    expect(secretSourceProblem("devhub://work")).toBeUndefined();
    expect(secretSourceProblem("op://Private")).toBeUndefined();
    expect(secretSourceProblem("devhub://work/k")).toContain(
      "ソースではありません",
    );
    expect(secretSourceProblem("op://Private/A")).toContain(
      "ソースではありません",
    );
    expect(secretSourceProblem("work")).toBeDefined();
    // One of no scheme may be the key itself.
    for (const problem of [secretSourceProblem, secretRefProblem])
      for (const text of ["value-of-a-key", "vault://value-of-a-key"])
        expect(problem(text)).not.toContain("value-of-a-key");
  });
});
