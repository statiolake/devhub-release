import { describe, it } from "vitest";
import { bufferContract } from "./bufferContract.suite";
import { StringBuffer } from "./stringBuffer";

describe("StringBuffer keeps the TextBuffer contract", () => {
  for (const contract of bufferContract(
    (text, init) => new StringBuffer(text, init),
  )) {
    it(contract.name, contract.run);
  }
});
