/** Which of the phone's sheets takes another's place. */

import { pendingId, type PendingId } from "../model/conversation";
import { anAgentId } from "../model/ids.testKit";
import { expect, it } from "vitest";
import type { ModalRequest, OpenModal } from "../ipc/modals";
import { PhoneModals } from "./phoneModals";

/** The sheets open after each of `requests` was asked for, in order. */
function openAfter(...requests: readonly ModalRequest[]): ModalRequest[] {
  const modals = new PhoneModals();
  let open: readonly OpenModal[] = [];
  modals.listen((now) => {
    open = now;
  });
  for (const request of requests) modals.open(request);
  return open.map((one) => one.request);
}

const review = (injectionId: PendingId): ModalRequest => ({
  kind: "injection-review",
  injectionId,
  agentId: anAgentId("a"),
  actionName: "a",
  text: injectionId,
});

it("keeps two messages to review, of one Agent too: neither answers the other", () => {
  expect(openAfter(review(pendingId("1")), review(pendingId("2")))).toEqual([
    review(pendingId("1")),
    review(pendingId("2")),
  ]);
});

it("puts a sheet in the place of the same one", () => {
  expect(openAfter(review(pendingId("1")), review(pendingId("1")))).toEqual([
    review(pendingId("1")),
  ]);
  expect(
    openAfter({ kind: "workspace-picker" }, { kind: "workspace-picker" }),
  ).toEqual([{ kind: "workspace-picker" }]);
});
