/** What a language server's stdout may be: a message DevHub can hold, or its end. */

import { PassThrough } from "node:stream";
import { describe, expect, it } from "vitest";
import { HEADER_BYTES, LspConnection, MESSAGE_BYTES } from "./connection.js";

function connected() {
  const input = new PassThrough();
  const ended: string[] = [];
  const heard: unknown[] = [];
  const connection = new LspConnection({
    input,
    output: new PassThrough(),
    anomaly: () => undefined,
    unhandled: () => undefined,
    notLsp: (why) => ended.push(why),
  });
  connection.onNotification("told", (params) => heard.push(params));
  return { input, ended, heard };
}

const message = (params: unknown): Buffer => {
  const body = Buffer.from(
    JSON.stringify({ jsonrpc: "2.0", method: "told", params }),
  );
  return Buffer.concat([
    Buffer.from(`Content-Length: ${String(body.length)}\r\n\r\n`),
    body,
  ]);
};

describe("a server's messages", () => {
  it("are taken however they are split", async () => {
    const { input, ended, heard } = connected();
    const all = Buffer.concat([
      message({ n: 1 }),
      message({ n: "あ\r\n\r\n" }),
    ]);
    for (const byte of all) input.write(Buffer.from([byte]));
    input.write(Buffer.concat([message({ n: 3 }), message({ n: 4 })]));
    await expect.poll(() => heard).toHaveLength(4);
    expect(heard[1]).toEqual({ n: "あ\r\n\r\n" });
    expect(ended).toEqual([]);
  });

  it("end it once one says it is larger than DevHub takes, before it has come", async () => {
    const { input, ended } = connected();
    input.write(message({ n: 1 }));
    input.write(`Content-Length: ${String(MESSAGE_BYTES + 1)}\r\n\r\n`);
    await expect.poll(() => ended).toHaveLength(1);
    expect(ended[0]).toContain("more than the");
  });

  it("end it when a header has no end", async () => {
    const { input, ended } = connected();
    input.write("x".repeat(HEADER_BYTES));
    await expect.poll(() => ended).toHaveLength(1);
    expect(ended[0]).toContain("a header longer than");
  });

  it("end it when a header names no length", async () => {
    const { input, ended } = connected();
    input.write("X: 1\r\n\r\n");
    await expect.poll(() => ended).toHaveLength(1);
    expect(ended[0]).toContain("must provide a Content-Length");
  });
});
