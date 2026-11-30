import { describe, expect, test } from "bun:test";
import { hatchAt, newHatch, openHatch, skipHatch, stepHatch } from "./hatch";

const running = (fraction?: number) => ({ fraction, dim: 0 });

describe("hatch", () => {
	test("the crack moves toward the job's progress and never heals", () => {
		const hatch = newHatch();
		stepHatch(hatch, running(), 0);
		stepHatch(hatch, running(0.5), 100);
		expect(hatch.crack).toBeGreaterThan(0);
		expect(hatch.crack).toBeLessThan(0.5);
		for (let now = 200; now < 5000; now += 40) {
			stepHatch(hatch, running(0.5), now);
		}
		expect(hatch.crack).toBeCloseTo(0.5);
		stepHatch(hatch, running(0.1), 9000);
		expect(hatch.crack).toBeCloseTo(0.5);
	});

	test("a model that says nothing does not crack it", () => {
		const hatch = newHatch();
		stepHatch(hatch, running(), 0);
		stepHatch(hatch, running(), 60_000);
		expect(hatch.known).toBe(false);
		expect(hatchAt(hatch, 60_000)).toEqual({ phase: "egg", crack: 0 });
	});

	test("a whole shell cracks quickly, then opens, then is gone", () => {
		const hatch = newHatch();
		stepHatch(hatch, running(), 0);
		openHatch(hatch, 10_000);
		expect(hatchAt(hatch, 10_175)).toEqual({ phase: "egg", crack: 0.5 });
		expect(hatchAt(hatch, 10_350 + 375)).toEqual({ phase: "open", open: 0.5 });
		expect(hatchAt(hatch, 10_350 + 750 + 20)).toEqual({
			phase: "picture",
			since: 20,
		});
	});

	test("a fully cracked shell opens at once", () => {
		const hatch = newHatch(true);
		stepHatch(hatch, running(1), 0);
		openHatch(hatch, 10);
		expect(hatchAt(hatch, 10)).toEqual({ phase: "open", open: 0 });
	});

	test("a fast model opens it faster, and time in line does not count", () => {
		const hatch = newHatch();
		stepHatch(hatch, { fraction: undefined, dim: 0.55 }, 0);
		stepHatch(hatch, running(), 60_000);
		openHatch(hatch, 61_000);
		expect(hatch.openMs).toBe(300);
	});

	test("a job never seen running is not taken for a quick one", () => {
		const hatch = newHatch();
		stepHatch(hatch, { fraction: undefined, dim: 0.55 }, 0);
		openHatch(hatch, 60_000);
		expect(hatch.openMs).toBe(750);
	});

	test("a light not drawn for a while does not jump", () => {
		const hatch = newHatch();
		stepHatch(hatch, { fraction: undefined, dim: 0.55 }, 0);
		stepHatch(hatch, running(), 10_000);
		expect(hatch.dim).toBeGreaterThan(0.3);
	});

	test("a job under way shows its crack without replaying it", () => {
		const hatch = newHatch(true);
		stepHatch(hatch, running(), 0);
		stepHatch(hatch, running(0.6), 10);
		expect(hatch.crack).toBe(0.6);
	});

	test("opening twice does not start over, and a skipped shell is gone", () => {
		const hatch = newHatch();
		openHatch(hatch, 100);
		openHatch(hatch, 900);
		expect(hatch.seenAt).toBe(100);
		const gone = newHatch();
		skipHatch(gone);
		openHatch(gone, 5);
		expect(hatchAt(gone, 5).phase).toBe("picture");
	});
});
