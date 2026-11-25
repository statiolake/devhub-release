/** The runtime contract (`runtime.contract.suite.ts`), on this machine. */

import { LocalRuntime } from "./local.js";
import { describeRuntimeContract } from "./runtime.contract.suite.js";

describeRuntimeContract("local", () => new LocalRuntime());
