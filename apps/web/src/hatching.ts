import { type Hatch, newHatch, openHatch, skipHatch } from "@hatchlight/motion";

/**
 * The egg of each job. Kept outside the cards, so leaving a session and
 * coming back finds the same egg; which ones opened also outlives a reload.
 */
export interface Egg {
	jobId: string;
	/** Trying a job again starts over with another egg. */
	attempt: number;
	hatch: Hatch;
	/** The last picture the model showed, which the finished one follows. */
	picture: HTMLImageElement | null;
	ended: boolean;
}

type Marks = Pick<Storage, "getItem" | "setItem">;
const OPENED_KEY = "hatchlight.hatched";
/** Enough for the jobs that may be running when the page is reloaded. */
const OPENED_MAX = 100;

/** Ended jobs whose last picture is kept, for a card that stopped on it. */
const PICTURES_MAX = 20;

const eggs = new Map<string, Egg>();
/** Jobs already over when first seen: one pending again is a new attempt. */
const over = new Set<string>();

/** A long session does not keep the last picture of every job in memory. */
function forgetPictures(): void {
	const ended = [...eggs.values()].filter((egg) => egg.ended && egg.picture);
	for (const egg of ended.slice(0, -PICTURES_MAX)) egg.picture = null;
}

function tabStorage(): Marks | null {
	try {
		return sessionStorage;
	} catch {
		return null;
	}
}

function openedIds(marks: Marks | null): string[] {
	try {
		const ids: unknown = JSON.parse(marks?.getItem(OPENED_KEY) ?? "[]");
		return Array.isArray(ids) ? ids : [];
	} catch {
		return [];
	}
}

function mark(marks: Marks | null, jobId: string, opened: boolean): void {
	const ids = openedIds(marks).filter((id) => id !== jobId);
	if (opened) ids.push(jobId);
	try {
		marks?.setItem(OPENED_KEY, JSON.stringify(ids.slice(-OPENED_MAX)));
	} catch {
		// Without it, at worst an egg opens again after a reload.
	}
}

const isPending = (status: string) =>
	status === "queued" || status === "running";

/** The job's egg; none for a job that was already over when first seen. */
export function eggOf(
	job: { id: string; status: string },
	marks: Marks | null = tabStorage(),
): Egg | null {
	const pending = isPending(job.status);
	let egg = eggs.get(job.id) ?? null;
	if (pending && (!egg || egg.ended)) {
		// One waiting has shown nothing yet, whatever was seen before.
		const again = egg !== null || over.has(job.id) || job.status === "queued";
		// Already running when first seen: how far it is comes at once.
		const hatch = newHatch(!again && job.status === "running");
		if (again) mark(marks, job.id, false);
		else if (openedIds(marks).includes(job.id)) skipHatch(hatch);
		egg = {
			jobId: job.id,
			attempt: (egg?.attempt ?? 0) + 1,
			hatch,
			picture: null,
			ended: false,
		};
		// Set again at the end, so the oldest come first.
		eggs.delete(job.id);
		eggs.set(job.id, egg);
		over.delete(job.id);
		forgetPictures();
	}
	if (egg) egg.ended = !pending;
	else over.add(job.id);
	return egg;
}

/** There is a picture to show: the egg opens, once. */
export function openEgg(
	egg: Egg,
	now: number,
	marks: Marks | null = tabStorage(),
): void {
	if (egg.hatch.seenAt !== null) return;
	openHatch(egg.hatch, now);
	mark(marks, egg.jobId, true);
}

/**
 * Whether a job that ended this way leaves its egg, or the picture it had
 * reached, dark in its place.
 */
export function leavesEgg(
	egg: Egg | null,
	job: { status: string; assets: unknown[] },
): boolean {
	return (
		egg !== null &&
		(job.status === "failed" || job.status === "canceled") &&
		job.assets.length === 0 &&
		(egg.hatch.seenAt === null || egg.picture !== null)
	);
}
