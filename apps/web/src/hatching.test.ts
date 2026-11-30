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
