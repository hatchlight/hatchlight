/**
 * Verified AI image and video prices from official pages, checked
 * 24 December 2026, in USD before tax. Derived figures are marked.
 * Nothing here is estimated beyond those published rates.
 */

export const VERIFIED_ON = new Date("2026-12-24T00:00:00Z");

export type Billing = "monthly" | "annual";

export type HatchlightSetup =
	| "falBudget"
	| "falQuality"
	| "imagineArt"
	| "hybrid"
	| "local";

export interface Volume {
	images: number;
	videos: number;
}

export interface CreditPlan {
	id: string;
	name: string;
	monthly: number;
	/** Equivalent monthly price when billed annually. */
	annualMonthly: number;
	/** Monthly quota in the platform's own credits or units. */
	quota: number;
}

export interface MidjourneyPlan {
	id: string;
	name: string;
	monthly: number;
	annualMonthly: number;
	images: number | null;
	videos: number | null;
	/** Pro lists unlimited Relax video in SD. */
	unlimitedRelaxVideo?: boolean;
}

export interface Quote {
	id: string;
	name: string;
	plan: string;
	monthly: number;
	annual: number;
	covers: boolean;
	kind: "subscription" | "hatchlight";
}

export const PRESETS = {
	light: { images: 100, videos: 10 },
	medium: { images: 300, videos: 30 },
	heavy: { images: 1000, videos: 60 },
} as const;

export const HATCHLIGHT_RATES: Record<
	HatchlightSetup,
	{ image: number; video: number }
> = {
	// fal A: FLUX.1 schnell $0.003/image + Kling 2.5 Turbo Pro $0.35 per 5s.
	falBudget: { image: 0.003, video: 0.35 },
	// fal B: FLUX.1 dev $0.025/image + Wan 3.0 720p $0.50 per 5s.
	falQuality: { image: 0.025, video: 0.5 },
	// ImagineArt: Z-Image Turbo $0.015/image + MiniMax H3 Turbo $0.075 per 5s.
	imagineArt: { image: 0.015, video: 0.075 },
	// Local images $0 + Kling 2.5 Turbo Pro $0.35 per 5s.
	hybrid: { image: 0, video: 0.35 },
	local: { image: 0, video: 0 },
};

/** Artlist: 10 credits/image (derived) and ~160 credits per video (derived). */
export const ARTLIST_IMAGE_CREDITS = 10;
export const ARTLIST_VIDEO_CREDITS = 160;
export const ARTLIST_PLANS: CreditPlan[] = [
	{
		id: "starter",
		name: "AI Starter",
		monthly: 19.99,
		annualMonthly: 11.99,
		quota: 16_500,
	},
	{
		id: "core",
		name: "AI Core",
		monthly: 39.99,
		annualMonthly: 23.99,
		quota: 40_000,
	},
	{
		id: "pro",
		name: "AI Pro",
		monthly: 99.99,
		annualMonthly: 59.99,
		quota: 120_000,
	},
];

/** Higgsfield scenarios use Nano Banana 2.1 at 2 credits and Kling 2.6 at ~5. */
export const HIGGSFIELD_IMAGE_CREDITS = 2;
export const HIGGSFIELD_VIDEO_CREDITS = 5;
export const HIGGSFIELD_PLANS: CreditPlan[] = [
	{
		id: "starter",
		name: "Starter",
		monthly: 19,
		annualMonthly: 19,
		quota: 270,
	},
	{ id: "plus", name: "Plus", monthly: 59, annualMonthly: 30, quota: 1_200 },
	{
		id: "ultra3k",
		name: "Ultra 3K",
		monthly: 129,
		annualMonthly: 45,
		quota: 3_000,
	},
	{
		id: "ultra6k",
		name: "Ultra 6K",
		monthly: 250,
		annualMonthly: 80,
		quota: 6_000,
	},
	{
		id: "ultra9k",
		name: "Ultra 9K",
		monthly: 375,
		annualMonthly: 119,
		quota: 9_000,
	},
];

/**
 * Magnific: Nano Banana 3 2K at 65 credits/image, Kling 3.0 720p at 350/5s.
 * Monthly quotas are the published yearly credits divided by 12 (derived).
 */
export const MAGNIFIC_IMAGE_CREDITS = 65;
export const MAGNIFIC_VIDEO_CREDITS = 350;
export const MAGNIFIC_PLANS: CreditPlan[] = [
	{
		id: "premium",
		name: "Premium",
		monthly: 20,
		annualMonthly: 14.5,
		quota: 20_000,
	},
	{
		id: "plus",
		name: "Plus",
		monthly: 45,
		annualMonthly: 33.75,
		quota: 50_000,
	},
	{
		id: "pro",
		name: "Pro",
		monthly: 110,
		annualMonthly: 82.5,
		quota: 125_000,
	},
];

/** Krea: ~25 units/image (derived), Seedance 2.5 720p 5s ~856 units. */
export const KREA_IMAGE_UNITS = 25;
export const KREA_VIDEO_UNITS = 856;
export const KREA_PLANS: CreditPlan[] = [
	{ id: "basic", name: "Basic", monthly: 9, annualMonthly: 5.25, quota: 5_000 },
	{ id: "pro", name: "Pro", monthly: 35, annualMonthly: 21, quota: 20_000 },
	{ id: "max", name: "Max", monthly: 70, annualMonthly: 28, quota: 40_000 },
	{
		id: "max2",
		name: "Max 2",
		monthly: 105,
		annualMonthly: 42,
		quota: 60_000,
	},
	{
		id: "max3",
		name: "Max 3",
		monthly: 135,
		annualMonthly: 54,
		quota: 80_000,
	},
	{
		id: "max4",
		name: "Max 4",
		monthly: 165,
		annualMonthly: 66,
		quota: 100_000,
	},
];

export const MIDJOURNEY_PLANS: MidjourneyPlan[] = [
	{
		id: "basic",
		name: "Basic",
		monthly: 10,
		annualMonthly: 8,
		images: 800,
		videos: 100,
	},
	{
		id: "standard",
		name: "Standard",
		monthly: 30,
		annualMonthly: 24,
		images: 3_600,
		videos: 450,
	},
	{
		id: "pro",
		name: "Pro",
		monthly: 60,
		annualMonthly: 48,
		images: 7_200,
		videos: null,
		unlimitedRelaxVideo: true,
	},
	{
		id: "mega",
		name: "Mega",
		monthly: 120,
		annualMonthly: 96,
		images: null,
		videos: null,
	},
];

export function clampVolume(images: number, videos: number): Volume {
	return {
		images: Math.max(0, Math.floor(Number.isFinite(images) ? images : 0)),
		videos: Math.max(0, Math.floor(Number.isFinite(videos) ? videos : 0)),
	};
}

export function hatchlightMonthly(
	setup: HatchlightSetup,
	volume: Volume,
): number {
	const rate = HATCHLIGHT_RATES[setup];
	return volume.images * rate.image + volume.videos * rate.video;
}

export function creditsNeeded(
	volume: Volume,
	imageCost: number,
	videoCost: number,
): number {
	return volume.images * imageCost + volume.videos * videoCost;
}

function billedMonthly(
	plan: { monthly: number; annualMonthly: number },
	billing: Billing,
): number {
	return billing === "annual" ? plan.annualMonthly : plan.monthly;
}

function creditQuote(
	id: string,
	name: string,
	plans: CreditPlan[],
	needed: number,
	billing: Billing,
): Quote {
	if (needed <= 0) {
		return {
			id,
			name,
			plan: plans[0]?.name ?? "",
			monthly: 0,
			annual: 0,
			covers: true,
			kind: "subscription",
		};
	}
	const covering = plans.find((plan) => plan.quota >= needed);
	const plan = covering ?? plans[plans.length - 1];
	if (!plan) {
		throw new Error(`No plans for ${name}`);
	}
	const monthly = billedMonthly(plan, billing);
	return {
		id,
		name,
		plan: plan.name,
		monthly,
		annual: monthly * 12,
		covers: covering != null,
		kind: "subscription",
	};
}

function midjourneyCovers(plan: MidjourneyPlan, volume: Volume): boolean {
	if (plan.images != null && volume.images > plan.images) return false;
	if (plan.unlimitedRelaxVideo)
		return plan.images == null || volume.images <= plan.images;
	if (plan.videos != null && volume.videos > plan.videos) return false;
	return plan.images != null;
}

function midjourneyQuote(volume: Volume, billing: Billing): Quote {
	if (volume.images <= 0 && volume.videos <= 0) {
		return {
			id: "midjourney",
			name: "Midjourney",
			plan: MIDJOURNEY_PLANS[0]?.name ?? "Basic",
			monthly: 0,
			annual: 0,
			covers: true,
			kind: "subscription",
		};
	}
	const covering = MIDJOURNEY_PLANS.find((plan) =>
		midjourneyCovers(plan, volume),
	);
	const plan = covering ?? MIDJOURNEY_PLANS[MIDJOURNEY_PLANS.length - 1];
	if (!plan) throw new Error("No Midjourney plans");
	const monthly = billedMonthly(plan, billing);
	return {
		id: "midjourney",
		name: "Midjourney",
		plan: plan.name,
		monthly,
		annual: monthly * 12,
		covers: covering != null,
		kind: "subscription",
	};
}

export function subscriptionQuotes(volume: Volume, billing: Billing): Quote[] {
	return [
		creditQuote(
			"artlist",
			"Artlist AI",
			ARTLIST_PLANS,
			creditsNeeded(volume, ARTLIST_IMAGE_CREDITS, ARTLIST_VIDEO_CREDITS),
			billing,
		),
		creditQuote(
			"higgsfield",
			"Higgsfield",
			HIGGSFIELD_PLANS,
			creditsNeeded(volume, HIGGSFIELD_IMAGE_CREDITS, HIGGSFIELD_VIDEO_CREDITS),
			billing,
		),
		creditQuote(
			"magnific",
			"Magnific",
			MAGNIFIC_PLANS,
			creditsNeeded(volume, MAGNIFIC_IMAGE_CREDITS, MAGNIFIC_VIDEO_CREDITS),
			billing,
		),
		creditQuote(
			"krea",
			"Krea",
			KREA_PLANS,
			creditsNeeded(volume, KREA_IMAGE_UNITS, KREA_VIDEO_UNITS),
			billing,
		),
		midjourneyQuote(volume, billing),
	];
}

export function hatchlightQuote(setup: HatchlightSetup, volume: Volume): Quote {
	const monthly = hatchlightMonthly(setup, volume);
	return {
		id: "hatchlight",
		name: "Hatchlight",
		plan: setup,
		monthly,
		annual: monthly * 12,
		covers: true,
		kind: "hatchlight",
	};
}

export function compare(
	volume: Volume,
	billing: Billing,
	setup: HatchlightSetup,
): { hatchlight: Quote; subscriptions: Quote[] } {
	return {
		hatchlight: hatchlightQuote(setup, volume),
		subscriptions: subscriptionQuotes(volume, billing),
	};
}

/** Positive when Hatchlight costs less than the subscription. */
export function difference(subscription: Quote, hatchlight: Quote): number {
	return subscription.monthly - hatchlight.monthly;
}
