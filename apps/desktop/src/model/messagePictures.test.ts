import { describe, expect, it } from "vitest";
import {
  MESSAGE_PICTURES_BYTES,
  picturesNotFitting,
} from "./messagePictures.js";

describe("the pictures of one message to an Agent", () => {
  it("go in order: one too many is left out, and a smaller one after it still goes", () => {
    const most = MESSAGE_PICTURES_BYTES;
    expect([...picturesNotFitting([most])]).toEqual([]);
    expect([...picturesNotFitting([most + 1])]).toEqual([0]);
    expect([...picturesNotFitting([most - 5, 6, 5, 1])]).toEqual([1, 3]);
  });
});
