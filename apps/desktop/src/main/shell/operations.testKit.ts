import { fakeOf } from "../../model/fake.testKit.js";
import type { IntentOutcome } from "../../model/intents.js";

/** For a test whose subject reads nothing of how an intent ended. */
export const anOutcome = fakeOf<IntentOutcome>("IntentOutcome", {});
