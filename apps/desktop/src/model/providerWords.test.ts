/** A refusal read from its words. */

import { describe, it, expect } from "vitest";
import { NOTICE_WORDS } from "./noticeWords.js";
import {
  failureSaid,
  inWords,
  signInHow,
  signInSaid,
} from "./providerWords.js";
import { signInStop } from "./conversationReadings.js";

describe("a provider saying the agent is not signed in", () => {
  it("is read from each CLI's own words for it", () => {
    for (const words of [
      "Invalid API key · Please run /login",
      "OAuth token has expired. Please obtain a new token or refresh your existing token.",
      'API Error: 401 {"type":"error","error":{"type":"authentication_error","message":"invalid x-api-key"}}',
      "OAuth token revoked · Please run /login",
      "Your access token could not be refreshed because your refresh token has expired. Please log out and sign in again.",
      "Your access token could not be refreshed because your refresh token was already used. Please log out and sign in again.",
      "Authentication required",
      "Unauthorized",
      "You are not logged in.",
    ])
      expect(signInSaid(words), words).toBe(true);
  });

  it("is not read from other failures, nor from words merely about authors or authorization flows", () => {
    for (const words of [
      undefined,
      "You've hit your usage limit. … try again at 5:18 AM.",
      "API Error: 529 Overloaded",
      "stream disconnected before completion",
      "The author of this file is unknown",
      "Rate limit reached for requests",
    ])
      expect(signInSaid(words), String(words)).toBe(false);
  });

  it("stands while the conversation is stopped for it, and only then", () => {
    expect(
      signInStop({
        state: {
          phase: "broken",
          failure: { code: "not_signed_in", detail: "sign in" },
        },
      }),
    ).toEqual({ detail: "sign in" });
    expect(
      signInStop({
        state: {
          phase: "broken",
          failure: { code: "refused", detail: "no" },
        },
      }),
    ).toBeUndefined();
    expect(
      signInStop({ state: { phase: "ready", turn: "none" } }),
    ).toBeUndefined();
  });
});

describe("a failure in words", () => {
  it("is the text itself when it is words", () => {
    for (const text of ["stream disconnected", "expected } but got {", "{x}"])
      expect(failureSaid(text)).toEqual({ words: text });
  });

  it("is the message of the reply a CLI printed, and what it said before it", () => {
    for (const [raw, words] of [
      [
        'API Error: 529 {"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}',
        "API Error: 529 Overloaded",
      ],
      ['{"error":{"message":"No such model"},"status":400}', "No such model"],
      ['{"message":"Bad request"}', "Bad request"],
      ['{"error":"quota exceeded"}', "quota exceeded"],
      // A reply whose message is a reply.
      [
        '{"error":{"message":"{\\"error\\":{\\"message\\":\\"Too long\\"}}"}}',
        "Too long",
      ],
      ['API Error: 500 {"type":"error"}', "API Error: 500"],
    ] as const)
      expect(failureSaid(raw), raw).toEqual({ words, raw });
    expect(failureSaid('{"status":500}')).toEqual({
      words: undefined,
      raw: '{"status":500}',
    });
  });

  it("is what a sentence and a notice quote", () => {
    const raw =
      'API Error: 401 {"error":{"message":"invalid x-api-key"},"request_id":"r"}';
    expect(inWords(raw)).toBe("API Error: 401 invalid x-api-key");
    expect(inWords('{"status":500}')).toBe('{"status":500}');
    expect(NOTICE_WORDS.apiRefused(raw).quoted).toBe(
      "API Error: 401 invalid x-api-key",
    );
  });
});

describe("how to sign a CLI in", () => {
  it("is one sentence, with each vendor's command and what else is its own", () => {
    expect(signInHow("codex")).toBe(
      "このエージェントのマシンのターミナルで `codex login` を実行してサインインし、もう一度試してください。",
    );
    expect(signInHow("cursor")).toBe(
      "このエージェントのマシンのターミナルで `cursor-agent login` を実行してサインインし (または CURSOR_API_KEY を設定し)、もう一度試してください。",
    );
    // A program of the person's own has whatever sign-in it has.
    expect(signInHow("acp")).toBe(
      "このエージェントのマシンのターミナルで、そのエージェントの説明書どおりにサインインし、もう一度試してください。",
    );
  });
});
