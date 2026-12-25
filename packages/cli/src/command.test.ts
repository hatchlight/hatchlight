import { describe, expect, test } from "bun:test";
import { bytes } from "./command";

describe("bytes", () => {
	test("carries a size that rounds to 1000 to the next unit", () => {
		expect(bytes(999_499)).toBe("999 KB");
		expect(bytes(999_500)).toBe("1.0 MB");
		expect(bytes(999_999)).toBe("1.0 MB");
		expect(bytes(999_499_999)).toBe("999 MB");
		expect(bytes(999_500_000)).toBe("1.0 GB");
	});

	test("keeps the usual text for other sizes", () => {
		expect(bytes(512)).toBe("512 B");
		expect(bytes(1_500)).toBe("1.5 KB");
		expect(bytes(6_938_081_905)).toBe("6.9 GB");
	});
});
