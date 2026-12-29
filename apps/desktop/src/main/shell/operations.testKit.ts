import { fakeOf } from "../../model/fake.testKit.js";
import type { IntentOutcome } from "../../model/intents.js";

/** How an intent ended, for a test whose subject reads nothing of it. */
export const anOutcome = fakeOf<IntentOutcome>("IntentOutcome", {});
