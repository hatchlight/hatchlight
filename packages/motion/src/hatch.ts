/**
 * When the egg cracks and opens. Apart from the drawing, so a card that goes
 * from a picture being made to the finished one keeps the same egg.
 */

const clamp = (value: number) => Math.min(1, Math.max(0, value));

/** The shell leaving, and the same for a model that takes a moment. */
const OPEN_MS = 750;
const QUICK_OPEN_MS = 300;
/** A picture made this soon after the job is seen opens the shell quickly. */
const QUICK_MS = 2500;
/** Cracking a whole shell when there is already a picture to show. */
const CRACK_MS = 350;
/** Steps arrive one by one; the crack moves between them. */
const EASE_MS = 250;
const STEP_MAX_MS = 100;

export interface Hatch {
	/** How far the crack is, 0 to 1. It never heals. */
	crack: number;
	/** How dark the shell is, for a job waiting or stopped. */
	dim: number;
	/** Whether the model has said how far it is. */
	known: boolean;
	/** A job already under way when first seen: its crack is not replayed. */
	joined: boolean;
	startedAt: number | null;
	steppedAt: number | null;
	/** When there was a picture to show, and how far the crack was then. */
	seenAt: number | null;
	seenCrack: number;
	openMs: number;
}

export type HatchMoment =
	| { phase: "egg"; crack: number }
	| { phase: "open"; open: number }
	/** The shell is gone, `since` milliseconds ago. */
	| { phase: "picture"; since: number };

export function newHatch(joined = false): Hatch {
	return {
		crack: 0,
		dim: 0,
		known: false,
		joined,
		startedAt: null,
		steppedAt: null,
		seenAt: null,
		seenCrack: 0,
		openMs: OPEN_MS,
	};
}

/** Moves the crack and the light toward where the job is at `now`. */
export function stepHatch(
	hatch: Hatch,
	job: { fraction: number | undefined; dim: number },
	now: number,
): void {
	const first = hatch.steppedAt === null;
	// A frame that did not draw for a while picks up slowly, without a jump.
	const passed = first
		? 0
		: Math.min(STEP_MAX_MS, Math.max(0, now - (hatch.steppedAt as number)));
	hatch.steppedAt = now;
	const ease = 1 - Math.exp(-passed / EASE_MS);
	hatch.dim = first ? job.dim : hatch.dim + (job.dim - hatch.dim) * ease;
	// Time in line does not count as time making the picture.
	if (job.dim === 0 && hatch.startedAt === null) hatch.startedAt = now;
	if (job.fraction == null) return;
	const target = clamp(job.fraction);
	if (hatch.joined && !hatch.known) hatch.crack = target;
	else if (target > hatch.crack) hatch.crack += (target - hatch.crack) * ease;
	hatch.known = true;
}

/** There is a picture to show: the shell finishes cracking, then opens. */
export function openHatch(hatch: Hatch, now: number): void {
	if (hatch.seenAt !== null) return;
	hatch.seenAt = now;
	hatch.seenCrack = hatch.crack;
	hatch.dim = 0;
	// Nothing was drawn while it ran, as in a hidden tab: not known to be quick.
	const quick = hatch.startedAt !== null && now - hatch.startedAt < QUICK_MS;
	hatch.openMs = quick ? QUICK_OPEN_MS : OPEN_MS;
}

/** The picture was already on screen before: there is no shell to open. */
export function skipHatch(hatch: Hatch): void {
	hatch.seenAt = Number.NEGATIVE_INFINITY;
}

export function hatchAt(hatch: Hatch, now: number): HatchMoment {
	if (hatch.seenAt === null) return { phase: "egg", crack: hatch.crack };
	const passed = now - hatch.seenAt;
	const crackMs = CRACK_MS * (1 - hatch.seenCrack);
	if (passed < crackMs) {
		const crack = hatch.seenCrack + (1 - hatch.seenCrack) * (passed / crackMs);
		return { phase: "egg", crack: clamp(crack) };
	}
	const open = (passed - crackMs) / hatch.openMs;
	if (open < 1) return { phase: "open", open };
	return { phase: "picture", since: passed - crackMs - hatch.openMs };
}
