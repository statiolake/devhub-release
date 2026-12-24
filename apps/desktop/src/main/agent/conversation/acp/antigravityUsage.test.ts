/**
 * Reading `agy usage --json` into the readout's windows, strictly, and which
 * Antigravity versions have the command.
 */

import { describe, expect, it } from "vitest";
import { decodeAntigravityUsage, hasUsageCommand } from "./antigravityUsage.js";

function output(groups: readonly object[]): string {
	return JSON.stringify({
		command: { name: "usage", data: { description: "Model quota", groups } },
	});
}

describe("decoding agy usage --json", () => {
	it("reads each bucket as a window named by its length and its group, used = 1 − remaining", () => {
		expect(
			decodeAntigravityUsage(
				output([
					{
						name: "Gemini Models",
						buckets: [
							{
								id: "gemini-weekly",
								window: "weekly",
								remaining_fraction: 0.69,
								reset_time: "2026-12-16T12:16:58Z",
							},
							{
								id: "gemini-5h",
								window: "5h",
								remaining_fraction: 0.97,
								reset_time: "2026-12-16T01:24:32Z",
							},
						],
					},
					{
						name: "Claude and GPT models",
						buckets: [
							{ id: "3p-weekly", window: "weekly", remaining_fraction: 1 },
						],
					},
				]),
			),
		).toEqual([
			{
				window: "7-day Gemini Models",
				of: "Gemini Models",
				durationMinutes: 10_080,
				usedPercent: expect.closeTo(31, 6) as number,
				resetsAt: Date.parse("2026-12-16T12:16:58Z"),
			},
			{
				window: "5-hour Gemini Models",
				of: "Gemini Models",
				durationMinutes: 300,
				usedPercent: expect.closeTo(3, 6) as number,
				resetsAt: Date.parse("2026-12-16T01:24:32Z"),
			},
			{
				window: "7-day Claude and GPT models",
				of: "Claude and GPT models",
				durationMinutes: 10_080,
				usedPercent: 0,
				resetsAt: undefined,
			},
		]);
	});

	it("shows a bucket with no fraction (count-based, or none known) with no percentage, never 0 or 100", () => {
		expect(
			decodeAntigravityUsage(
				output([
					{
						name: "Gemini Models",
						buckets: [
							{
								window: "weekly",
								remaining_amount: 12,
								reset_time: "2026-12-16T12:16:58Z",
							},
						],
					},
				]),
			)[0]!.usedPercent,
		).toBeUndefined();
	});

	it("reads the epoch as no reset, a group with no buckets as no window, and an unknown window by its own name", () => {
		expect(
			decodeAntigravityUsage(
				output([
					{ name: "Shared pool", description: "Informational" },
					{
						name: "Gemini Models",
						buckets: [
							{
								window: "daily",
								remaining_fraction: 0.5,
								reset_time: "1970-01-01T00:00:00Z",
							},
						],
					},
				]),
			),
		).toEqual([
			{
				window: "daily Gemini Models",
				of: "Gemini Models",
				durationMinutes: undefined,
				usedPercent: 50,
				resetsAt: undefined,
			},
		]);
	});

	it("refuses any other shape, saying where", () => {
		expect(() => decodeAntigravityUsage("Signed out")).toThrow(/not JSON/u);
		expect(() => decodeAntigravityUsage("{}")).toThrow(/command is not/u);
		expect(() =>
			decodeAntigravityUsage(
				JSON.stringify({ command: { name: "models", data: { groups: [] } } }),
			),
		).toThrow(/command\.name/u);
		expect(() =>
			decodeAntigravityUsage(
				output([
					{
						name: "Gemini Models",
						buckets: [{ window: "5h", remaining_fraction: 34 }],
					},
				]),
			),
		).toThrow(/remaining_fraction/u);
		expect(() =>
			decodeAntigravityUsage(
				output([
					{
						name: "Gemini Models",
						buckets: [{ window: "5h", reset_time: "soon" }],
					},
				]),
			),
		).toThrow(/reset_time/u);
		expect(() =>
			decodeAntigravityUsage(
				output([
					{
						name: "Gemini Models",
						buckets: [{ window: "5h" }, { window: "5h" }],
					},
				]),
			),
		).toThrow(/second “5-hour Gemini Models”/u);
	});
});

describe("which Antigravity is read", () => {
	it("is 1.6.1 and later; a version that does not read as numbers is not assumed to", () => {
		expect(hasUsageCommand("1.6.1")).toBe(true);
		expect(hasUsageCommand("1.6.10")).toBe(true);
		expect(hasUsageCommand("1.7.0")).toBe(true);
		expect(hasUsageCommand("2.0.0")).toBe(true);
		expect(hasUsageCommand("1.6.0")).toBe(false);
		expect(hasUsageCommand("1.5.32")).toBe(false);
		expect(hasUsageCommand("1.5.21")).toBe(false);
		expect(hasUsageCommand("1.4.99")).toBe(false);
		expect(hasUsageCommand("0.9.0")).toBe(false);
		expect(hasUsageCommand("dev")).toBe(false);
		expect(hasUsageCommand(undefined)).toBe(false);
	});
});
