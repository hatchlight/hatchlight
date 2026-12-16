import { describe, expect, test } from "bun:test";
import { createTranslator } from "@hatchlight/i18n";
import { duration, remaining, usd } from "./format";
import en from "./locales/en.json";

const t = createTranslator("en", en);

describe("duration", () => {
	test("formats sub-minute durations to one decimal place", () => {
		expect(duration(t, 0)).toBe("0.0s");
		expect(duration(t, -500)).toBe("0.0s");
		expect(duration(t, 4200)).toBe("4.2s");
	});

	test("formats minute-long durations as minutes and seconds", () => {
		expect(duration(t, 60_000)).toBe("1m 0s");
		expect(duration(t, 125_000)).toBe("2m 5s");
	});

	test("carries seconds that round up to a whole minute", () => {
		expect(duration(t, 59_950)).toBe("1m 0s");
		expect(duration(t, 119_600)).toBe("2m 0s");
	});
});

describe("usd", () => {
	test("uses three decimal places for small amounts", () => {
		expect(usd(t, 0.004)).toBe("$0.004");
	});

	test("uses two decimal places for amounts of ten cents and above", () => {
		expect(usd(t, 0.1)).toBe("$0.10");
		expect(usd(t, 1.5)).toBe("$1.50");
	});
});

describe("remaining", () => {
	test("uses the under-a-minute message below one minute", () => {
		expect(remaining(t, 0)).toBe("less than a minute left");
		expect(remaining(t, 59)).toBe("less than a minute left");
	});

	test("rounds durations under an hour to minutes", () => {
		expect(remaining(t, 60)).toBe("1 min left");
		expect(remaining(t, 120)).toBe("2 min left");
	});

	test("formats durations of an hour or more as hours and minutes", () => {
		expect(remaining(t, 3600)).toBe("1 h 0 min left");
		expect(remaining(t, 5400)).toBe("1 h 30 min left");
	});

	test("carries minutes that round up to a whole hour", () => {
		expect(remaining(t, 3570)).toBe("1 h 0 min left");
		expect(remaining(t, 7170)).toBe("2 h 0 min left");
	});
});
