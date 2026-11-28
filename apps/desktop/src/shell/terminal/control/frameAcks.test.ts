import { describe, expect, it } from "vitest";
import { FrameAcks } from "./frameAcks";

/** What a control client would send: frames while fewer than 4 are unacknowledged. */
function client(acks: FrameAcks, attached: () => boolean, frames: number) {
  let seq = 0;
  let acked = 0;
  for (let i = 0; i < frames; i++) {
    if (seq - acked >= 4) break;
    acks.received(++seq);
    const ack = acks.drawn(attached());
    if (ack !== undefined) acked = Math.max(acked, ack);
  }
  return { sent: seq, acked };
}

describe("FrameAcks", () => {
  it("acknowledges each frame drawn, once", () => {
    const acks = new FrameAcks();
    acks.received(1);
    acks.received(2);
    expect(acks.drawn(true)).toBe(2);
    expect(acks.drawn(true)).toBeUndefined();
  });

  it("acknowledges a new client's frames after an old one's, once reset", () => {
    const acks = new FrameAcks();
    expect(client(acks, () => true, 500).sent).toBe(500);
    // The session ended (its last window closed) and was made again: a new client,
    // numbering from 1. Without the reset its frames, all below 500, were
    // never acknowledged and it stopped at 4.
    acks.reset();
    expect(client(acks, () => true, 50)).toEqual({ sent: 50, acked: 50 });
  });

  it("without the reset a new client stalls at its frames in flight", () => {
    const acks = new FrameAcks();
    client(acks, () => true, 500);
    expect(client(acks, () => true, 50).sent).toBe(4);
  });

  it("keeps an ack owed while no client is attached, and gives it once one is", () => {
    const acks = new FrameAcks();
    acks.received(3);
    expect(acks.drawn(false)).toBeUndefined();
    expect(acks.drawn(true)).toBe(3);
  });
});
