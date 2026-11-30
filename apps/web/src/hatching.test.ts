import { expect, test } from "bun:test";
import { hatchAt } from "@hatchlight/motion";
import { eggOf, leavesEgg, openEgg } from "./hatching";

function memory() {
	const kept = new Map<string, string>();
	return {
		getItem: (key: string) => kept.get(key) ?? null,
		setItem: (key: string, value: string) => void kept.set(key, value),
	};
}

test("a job over when first seen has no egg", () => {
	expect(eggOf({ id: "old", status: "succeeded" }, memory())).toBeNull();
	expect(eggOf({ id: "old", status: "failed" }, memory())).toBeNull();
});

test("a card coming back finds the same egg, still open", () => {
	const marks = memory();
	const egg = eggOf({ id: "a", status: "running" }, marks);
	if (!egg) throw new Error("no egg");
	openEgg(egg, 1000, marks);
	expect(eggOf({ id: "a", status: "running" }, marks)).toBe(egg);
	openEgg(egg, 9000, marks);
	expect(egg.hatch.seenAt).toBe(1000);
});

test("after a reload an egg that opened does not open again", () => {
	const marks = memory();
	marks.setItem("hatchlight.hatched", JSON.stringify(["reloaded"]));
	const egg = eggOf({ id: "reloaded", status: "running" }, marks);
	if (!egg) throw new Error("no egg");
	openEgg(egg, 1000, marks);
	expect(hatchAt(egg.hatch, 1000).phase).toBe("picture");
});

test("trying again starts over with a whole egg", () => {
	const marks = memory();
	const egg = eggOf({ id: "b", status: "running" }, marks);
	if (!egg) throw new Error("no egg");
	openEgg(egg, 1000, marks);
	eggOf({ id: "b", status: "failed" }, marks);
	const next = eggOf({ id: "b", status: "queued" }, marks);
	expect(next?.attempt).toBe(2);
	expect(next?.hatch.seenAt).toBeNull();
	expect(marks.getItem("hatchlight.hatched")).toBe("[]");
});

for (const status of ["queued", "running"]) {
	test(`trying again after a reload has an egg, seen first ${status}`, () => {
		const marks = memory();
		const id = `reload-${status}`;
		marks.setItem("hatchlight.hatched", JSON.stringify([id]));
		expect(eggOf({ id, status: "failed" }, marks)).toBeNull();
		expect(eggOf({ id, status }, marks)?.hatch.seenAt).toBeNull();
		expect(marks.getItem("hatchlight.hatched")).toBe("[]");
	});
}

test("only the latest ended jobs keep their last picture", () => {
	const marks = memory();
	const made = Array.from({ length: 30 }, (_, i) => {
		const egg = eggOf({ id: `many-${i}`, status: "running" }, marks);
		if (!egg) throw new Error("no egg");
		egg.picture = {} as HTMLImageElement;
		eggOf({ id: `many-${i}`, status: "failed" }, marks);
		return egg;
	});
	eggOf({ id: "many-next", status: "running" }, marks);
	expect(made[0]?.picture).toBeNull();
	expect(made.filter((egg) => egg.picture)).toHaveLength(20);
});

test("storage that refuses does not stop the egg", () => {
	const refuses = {
		getItem: () => {
			throw new Error("blocked");
		},
		setItem: () => {
			throw new Error("blocked");
		},
	};
	const egg = eggOf({ id: "c", status: "running" }, refuses);
	if (!egg) throw new Error("no egg");
	openEgg(egg, 5, refuses);
	expect(egg.hatch.seenAt).toBe(5);
});

test("a stopped job leaves its egg, unless it made something", () => {
	const egg = eggOf({ id: "d", status: "running" }, memory());
	if (!egg) throw new Error("no egg");
	expect(leavesEgg(egg, { status: "running", assets: [] })).toBe(false);
	expect(leavesEgg(egg, { status: "failed", assets: [] })).toBe(true);
	expect(leavesEgg(egg, { status: "canceled", assets: [] })).toBe(true);
	expect(leavesEgg(egg, { status: "failed", assets: [{}] })).toBe(false);
	openEgg(egg, 0, memory());
	expect(leavesEgg(egg, { status: "failed", assets: [] })).toBe(false);
	egg.picture = {} as HTMLImageElement;
	expect(leavesEgg(egg, { status: "failed", assets: [] })).toBe(true);
});
