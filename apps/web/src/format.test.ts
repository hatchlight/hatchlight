import { describe, expect, test } from "bun:test";
import { createTranslator } from "@hatchlight/i18n";
import { duration, remaining } from "./format";
import en from "./locales/en.json";

const t = createTranslator("en", en);

describe("duration", () => {
	test("carries seconds that round up to a whole minute", () => {
		expect(duration(t, 59950)).toBe("1m 0s");
		expect(duration(t, 119600)).toBe("2m 0s");
	});

	test("keeps the usual text for other values", () => {
		expect(duration(t, 4200)).toBe("4.2s");
		expect(duration(t, 60000)).toBe("1m 0s");
		expect(duration(t, 125000)).toBe("2m 5s");
	});
});

describe("remaining", () => {
	test("carries minutes that round up to a whole hour", () => {
		expect(remaining(t, 3570)).toBe("1 h 0 min left");
		expect(remaining(t, 7170)).toBe("2 h 0 min left");
	});

	test("keeps the usual text for other values", () => {
		expect(remaining(t, 59)).toBe("less than a minute left");
		expect(remaining(t, 60)).toBe("1 min left");
		expect(remaining(t, 3600)).toBe("1 h 0 min left");
	});
});
