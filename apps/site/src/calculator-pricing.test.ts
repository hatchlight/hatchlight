import { expect, test } from "bun:test";
import {
	compare,
	difference,
	hatchlightMonthly,
	PRESETS,
	subscriptionQuotes,
} from "./calculator-pricing";

function monthlyOf(
	quotes: ReturnType<typeof subscriptionQuotes>,
	id: string,
): number {
	const quote = quotes.find((item) => item.id === id);
	if (!quote) throw new Error(`missing ${id}`);
	return quote.monthly;
}

function planOf(
	quotes: ReturnType<typeof subscriptionQuotes>,
	id: string,
): string {
	const quote = quotes.find((item) => item.id === id);
	if (!quote) throw new Error(`missing ${id}`);
	return quote.plan;
}

test("the light, medium and heavy presets match the verified monthly table", () => {
	const light = subscriptionQuotes(PRESETS.light, "monthly");
	expect(planOf(light, "artlist")).toBe("AI Starter");
	expect(monthlyOf(light, "artlist")).toBe(19.99);
	expect(planOf(light, "higgsfield")).toBe("Starter");
	expect(monthlyOf(light, "higgsfield")).toBe(19);
	expect(planOf(light, "magnific")).toBe("Premium");
	expect(monthlyOf(light, "magnific")).toBe(20);
	expect(planOf(light, "krea")).toBe("Pro");
	expect(monthlyOf(light, "krea")).toBe(35);
	expect(planOf(light, "midjourney")).toBe("Basic");
	expect(monthlyOf(light, "midjourney")).toBe(10);
	expect(hatchlightMonthly("falBudget", PRESETS.light)).toBeCloseTo(3.8);
	expect(hatchlightMonthly("falQuality", PRESETS.light)).toBeCloseTo(7.5);
	expect(hatchlightMonthly("imagineArt", PRESETS.light)).toBeCloseTo(2.25);
	expect(hatchlightMonthly("hybrid", PRESETS.light)).toBeCloseTo(3.5);
	expect(hatchlightMonthly("local", PRESETS.light)).toBe(0);

	const medium = subscriptionQuotes(PRESETS.medium, "monthly");
	expect(planOf(medium, "artlist")).toBe("AI Starter");
	expect(monthlyOf(medium, "artlist")).toBe(19.99);
	expect(planOf(medium, "higgsfield")).toBe("Plus");
	expect(monthlyOf(medium, "higgsfield")).toBe(59);
	expect(planOf(medium, "magnific")).toBe("Plus");
	expect(monthlyOf(medium, "magnific")).toBe(45);
	expect(planOf(medium, "krea")).toBe("Max");
	expect(monthlyOf(medium, "krea")).toBe(70);
	expect(planOf(medium, "midjourney")).toBe("Basic");
	expect(monthlyOf(medium, "midjourney")).toBe(10);
	expect(hatchlightMonthly("falBudget", PRESETS.medium)).toBeCloseTo(11.4);
	expect(hatchlightMonthly("falQuality", PRESETS.medium)).toBeCloseTo(22.5);
	expect(hatchlightMonthly("imagineArt", PRESETS.medium)).toBeCloseTo(6.75);
	expect(hatchlightMonthly("hybrid", PRESETS.medium)).toBeCloseTo(10.5);

	const heavy = subscriptionQuotes(PRESETS.heavy, "monthly");
	expect(planOf(heavy, "artlist")).toBe("AI Core");
	expect(monthlyOf(heavy, "artlist")).toBe(39.99);
	expect(planOf(heavy, "higgsfield")).toBe("Ultra 3K");
	expect(monthlyOf(heavy, "higgsfield")).toBe(129);
	expect(planOf(heavy, "magnific")).toBe("Pro");
	expect(monthlyOf(heavy, "magnific")).toBe(110);
	expect(planOf(heavy, "krea")).toBe("Max 3");
	expect(monthlyOf(heavy, "krea")).toBe(135);
	expect(planOf(heavy, "midjourney")).toBe("Standard");
	expect(monthlyOf(heavy, "midjourney")).toBe(30);
	expect(hatchlightMonthly("falBudget", PRESETS.heavy)).toBeCloseTo(24);
	expect(hatchlightMonthly("falQuality", PRESETS.heavy)).toBeCloseTo(55);
	expect(hatchlightMonthly("imagineArt", PRESETS.heavy)).toBeCloseTo(19.5);
	expect(hatchlightMonthly("hybrid", PRESETS.heavy)).toBeCloseTo(21);
});

test("annual billing uses the verified yearly rates", () => {
	const light = subscriptionQuotes(PRESETS.light, "annual");
	expect(monthlyOf(light, "artlist")).toBe(11.99);
	expect(monthlyOf(light, "higgsfield")).toBe(19);
	expect(monthlyOf(light, "magnific")).toBe(14.5);
	expect(monthlyOf(light, "krea")).toBe(21);
	expect(monthlyOf(light, "midjourney")).toBe(8);

	const heavy = subscriptionQuotes(PRESETS.heavy, "annual");
	expect(monthlyOf(heavy, "artlist")).toBe(23.99);
	expect(monthlyOf(heavy, "higgsfield")).toBe(45);
	expect(monthlyOf(heavy, "midjourney")).toBe(24);
});

test("a subscription can be cheaper than a higher-tier Hatchlight setup", () => {
	const medium = compare(PRESETS.medium, "monthly", "falBudget");
	const midjourney = medium.subscriptions.find((q) => q.id === "midjourney");
	expect(midjourney).toBeDefined();
	if (!midjourney) throw new Error("missing Midjourney");
	expect(difference(midjourney, medium.hatchlight)).toBeLessThan(0);

	const heavyQuality = compare(PRESETS.heavy, "monthly", "falQuality");
	const artlist = heavyQuality.subscriptions.find((q) => q.id === "artlist");
	expect(artlist).toBeDefined();
	if (!artlist) throw new Error("missing Artlist");
	expect(difference(artlist, heavyQuality.hatchlight)).toBeLessThan(0);

	const heavyAnnual = compare(PRESETS.heavy, "annual", "falBudget");
	const artlistAnnual = heavyAnnual.subscriptions.find(
		(q) => q.id === "artlist",
	);
	expect(artlistAnnual).toBeDefined();
	if (!artlistAnnual) throw new Error("missing Artlist");
	expect(difference(artlistAnnual, heavyAnnual.hatchlight)).toBeLessThan(0);
});

test("volume that exceeds a plan steps up to the next published tier", () => {
	const overStarter = subscriptionQuotes(
		{ images: 100, videos: 20 },
		"monthly",
	);
	// 100×2 + 20×5 = 300 Higgsfield credits, above Starter's 270.
	expect(planOf(overStarter, "higgsfield")).toBe("Plus");
});
