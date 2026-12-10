import { describe, expect, test } from "bun:test";
import { createTranslator } from "@hatchlight/i18n";
import { duration, remaining } from "./format";
import en from "./locales/en.json";

const i18n = createTranslator("en", en);

describe("duration rounding", () => {
	test("carries a rounded-up second over to the next minute", () => {
		expect(duration(i18n, 59950)).toBe("1m 0s");
		expect(duration(i18n, 119600)).toBe("2m 0s");
	});

	test("keeps plain values in their current unit", () => {
		expect(duration(i18n, 4200)).toBe("4.2s");
		expect(duration(i18n, 60000)).toBe("1m 0s");
		expect(duration(i18n, 125000)).toBe("2m 5s");
		expect(duration(i18n, 0)).toBe("0.0s");
		expect(duration(i18n, -1000)).toBe("0.0s");
	});
});

describe("remaining rounding", () => {
	test("carries a rounded-up minute over to the next hour", () => {
		expect(remaining(i18n, 3570)).toBe("1 h 0 min left");
		expect(remaining(i18n, 7170)).toBe("2 h 0 min left");
	});

	test("keeps plain values in their current unit", () => {
		expect(remaining(i18n, 59)).toBe("less than a minute left");
		expect(remaining(i18n, 60)).toBe("1 min left");
		expect(remaining(i18n, 3600)).toBe("1 h 0 min left");
		expect(remaining(i18n, 3660)).toBe("1 h 1 min left");
	});
});
