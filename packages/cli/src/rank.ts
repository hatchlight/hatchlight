import { rmSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { plainlyEnglish } from "@hatchlight/core";
import { blindLetter, blindOrder } from "@hatchlight/core/blind";
import { promptKinds } from "@hatchlight/core/ranking";
import {
	type JobView,
	type ModelSpec,
	PROMPT_KINDS,
	type PromptKind,
	type Ranking,
	type TurnView,
} from "@hatchlight/core/types";
import { ServerError } from "@hatchlight/mcp";
import { picturePixels } from "@hatchlight/server";
import {
	canBePreferred,
	done,
	estimate,
	isLocal,
	money,
	preferredModel,
	SpendGuard,
	usableModels,
} from "@hatchlight/tools";
import type { Api } from "./api";
import {
	COMMON_HELP,
	type Command,
	type Context,
	EXIT,
	type Io,
	integer,
	json,
	pause,
	typed,
	UsageError,
	type Values,
} from "./command";
import { seconds, showRanking } from "./media";
import { PREFER_COMMANDS } from "./prefer";

/**
 * Blind duels: two models make the same prompt, and a person says which
 * picture is better before knowing which model made it. Nothing that tells
 * the models apart is shown until then.
 */

/** Kinds of prompt with duels. Editing needs a picture to start from. */
type DuelKind = Exclude<PromptKind, "editing">;
const KINDS = PROMPT_KINDS.filter((k): k is DuelKind => k !== "editing");

/** What models are compared on, each of the one kind it is under. */
export const DUEL_PROMPTS: Record<DuelKind, string[]> = {
	portrait: [
		"A portrait of an old fisherman with a grey beard, in soft window light",
		"A headshot of a young woman with freckles and red hair, with a calm smile",
		"A close-up of the face of a dancer with gold paint on her cheeks",
		"A portrait of a man in a blue coat who looks away from the light",
		"A selfie of two friends who laugh in the rain",
	],
	landscape: [
		"A mountain valley at dawn, with fog over the river and the pines",
		"A desert at sunset, with long shadows on the dunes and a lone tree",
		"A quiet lake with the stars of the night in the water",
		"A forest in autumn, with a path of red leaves and the sun in the trees",
		"A beach with black sand and the waves of a storm",
	],
	text: [
		'A neon sign that says "OPEN LATE" in the window of a diner',
		'A poster for a jazz night with the words "BLUE HOUR" in large letters',
		'A wooden sign with the words "MIND THE STEP" on the door of an old house',
		'A chalkboard with the words "SOUP OF THE DAY" and the price under it',
		'A logo for a bakery with the words "WARM BREAD" in a circle',
	],
	product: [
		"A bottle of perfume on a block of marble, with soft shadows of the leaves",
		"A packshot of a jar of honey on a pale background, with the light behind it",
		"A product shot of a watch with a leather strap, on the dark stone",
		"The packaging of a box of chocolates, with the ribbon on the side",
		"A bottle of olive oil with the light of the window in the glass",
	],
	illustration: [
		"A watercolor of a fox who sleeps in the snow",
		"A cartoon of a robot who waters the plants on a balcony",
		"A pixel art castle with the moon over the towers",
		"An anime girl on a bicycle who rides with the wind in her hair",
		"A drawing in ink of a whale that carries a town on its back",
	],
	photo: [
		"A photo of a cat on the roof of an old car, in the rain",
		"A photograph of a busy kitchen, with the steam of the pots and the cooks",
		"A 35mm photo of a street market at night, with the lamps on",
		"A realistic scene of a child who feeds the pigeons in the square",
		"A photo of a bowl of ramen on the table, with the steam in the light",
	],
};

type Pair = [ModelSpec, ModelSpec];

/** A model that gave nothing this many times in a run is left out of it. */
const MAX_FAILURES = 2;

/** Rounds that fail do not count, up to this many tries for each asked for. */
const TRIES = 2;

/** How long stopping what is being made may take. */
const STOP_MS = 10_000;

/** Pictures of more pixels are not decoded: some are made to fill memory. */
const MAX_PIXELS = 100_000_000;
/** The longest side pictures are shown at: what is read of them at once. */
const MAX_SIDE = 4096;

/** The same items in an order of chance. */
function shuffled<T>(items: readonly T[], random: () => number): T[] {
	const order = [...items];
	for (let i = order.length - 1; i > 0; i--) {
		const j = Math.floor(random() * (i + 1));
		[order[i], order[j]] = [order[j] as T, order[i] as T];
	}
	return order;
}

/** The ones used least, in an order of chance. */
const leastUsed = <T>(
	items: readonly T[],
	uses: (item: T) => number,
	random: () => number,
) => shuffled(items, random).sort((a, b) => uses(a) - uses(b))[0] as T;

const pairKey = (a: string, b: string) => JSON.stringify([a, b].sort());

/** Which group of models that have met, directly or not, each is in. */
function groups(pairs: Iterable<readonly [string, string]>) {
	const parents = new Map<string, string>();
	const of = (id: string): string => {
		const parent = parents.get(id);
		return parent == null ? id : of(parent);
	};
	for (const [a, b] of pairs) {
		const [x, y] = [of(a), of(b)];
		if (x !== y) parents.set(x, y);
	}
	return of;
}

/**
 * Chooses what each round compares, from the comparisons before this run
 * and what came of those in it.
 */
export class Duels {
	private random: () => number;
	private failures = new Map<string, number>();
	private rounds = new Map<string, number>();
	private counts: Map<string, number>;
	/** How often each two were compared, in this run and before. */
	private met: Map<string, { models: [string, string]; comparisons: number }>;
	private prompts = new Map<string, number>();
	private kinds = new Map<DuelKind, number>();

	constructor(
		private models: ModelSpec[],
		past: {
			models: Pick<Ranking["models"][number], "modelId" | "comparisons">[];
			pairs?: Ranking["pairs"];
		},
		private options: {
			kind?: DuelKind;
			/** Compared on in every round, instead of the built-in ones. */
			prompt?: string;
			random?: () => number;
		} = {},
	) {
		this.random = options.random ?? Math.random;
		this.counts = new Map(past.models.map((m) => [m.modelId, m.comparisons]));
		this.met = new Map(
			(past.pairs ?? []).map((p) => [pairKey(...p.models), { ...p }]),
		);
	}

	/** How many models still take part. */
	left = () => this.models.length;

	/**
	 * The next round, of a pair that `allowed` allows; null when there is none.
	 * Models that failed come after all that did not. Then the pair least seen
	 * in this run comes first, whatever came of it; then
	 * one that connects models never compared, even through others; then the
	 * one whose models have the fewest comparisons, the two that met least,
	 * and chance.
	 */
	next(
		allowed: (pair: Pair) => boolean = () => true,
	): { pair: Pair; prompt: string } | null {
		const group = groups([...this.met.values()].map((p) => p.models));
		const pairs = allPairs(this.models)
			.filter(allowed)
			.map((pair) => {
				const [a, b] = pair.map((m) => m.id) as [string, string];
				const key = pairKey(a, b);
				return {
					pair,
					key,
					order: [
						(this.failures.get(a) ?? 0) + (this.failures.get(b) ?? 0),
						this.rounds.get(key) ?? 0,
						group(a) === group(b) ? 1 : 0,
						(this.counts.get(a) ?? 0) + (this.counts.get(b) ?? 0),
						this.met.get(key)?.comparisons ?? 0,
					],
				};
			});
		const next = shuffled(pairs, this.random).sort(
			(x, y) =>
				x.order.map((n, i) => n - (y.order[i] as number)).find((n) => n) ?? 0,
		)[0];
		if (!next) return null;
		this.rounds.set(next.key, (this.rounds.get(next.key) ?? 0) + 1);
		return { pair: next.pair, prompt: this.prompt() };
	}

	/** Apart from the pair: no two models meet on one kind of prompt alone. */
	private prompt(): string {
		if (this.options.prompt != null) return this.options.prompt;
		const kind =
			this.options.kind ??
			leastUsed(KINDS, (k) => this.kinds.get(k) ?? 0, this.random);
		this.kinds.set(kind, (this.kinds.get(kind) ?? 0) + 1);
		const prompt = leastUsed(
			DUEL_PROMPTS[kind],
			(p) => this.prompts.get(p) ?? 0,
			this.random,
		);
		this.prompts.set(prompt, (this.prompts.get(prompt) ?? 0) + 1);
		return prompt;
	}

	/** A round was voted on. */
	voted(pair: Pair): void {
		const [a, b] = pair.map((m) => m.id) as [string, string];
		for (const id of [a, b]) {
			this.counts.set(id, (this.counts.get(id) ?? 0) + 1);
		}
		const key = pairKey(a, b);
		const met = this.met.get(key)?.comparisons ?? 0;
		this.met.set(key, { models: [a, b], comparisons: met + 1 });
	}

	/** A model gave nothing to compare; says whether it is left out now. */
	failed(id: string): boolean {
		const failures = (this.failures.get(id) ?? 0) + 1;
		this.failures.set(id, failures);
		if (failures < MAX_FAILURES) return false;
		this.models = this.models.filter((m) => m.id !== id);
		return true;
	}
}

/** Whether a model can make a picture from words alone, to compare. */
export const canDuel = (model: ModelSpec) =>
	model.media === "image" &&
	model.operations.includes("generate") &&
	model.capabilities.upscale == null &&
	!model.capabilities.needsReference;

const priced = (model: ModelSpec) => estimate(model, 1, undefined) != null;

/** What a round of these two may cost. */
const roundCost = (pair: Pair) =>
	pair.reduce((sum, m) => sum + (estimate(m, 1, undefined) ?? 0), 0);

const allPairs = (models: ModelSpec[]) =>
	models.flatMap((a, i) => models.slice(i + 1).map((b): Pair => [a, b]));

/** An amount never said lower than it is. */
const atLeast = (usd: number) =>
	money(Math.max(1, Math.ceil(usd * 100 - 1e-6)) / 100);

const cents = (usd: number) =>
	usd < 0.01 ? "less than $0.01" : `about ${money(usd)}`;

export const yes = (answer: string | null) =>
	/^y(es)?$/i.test(answer?.trim() ?? "");

/** The limit on spending; null when paid models may not be used. */
function spendLimit(values: Values): number | null {
	const paid = values["allow-paid"] === true;
	const given = values["max-spend"] as string | undefined;
	if (given == null) {
		if (!paid) return null;
		throw new UsageError("--allow-paid needs --max-spend <usd>.");
	}
	if (!paid) throw new UsageError("--max-spend needs --allow-paid.");
	const limit = given.trim() === "" ? Number.NaN : Number(given);
	if (!Number.isFinite(limit) || limit <= 0) {
		throw new UsageError(
			"--max-spend takes an amount in dollars, such as 0.5.",
		);
	}
	return limit;
}

/** The models to compare: those named, or every one that can be. */
async function contenders(
	api: Api,
	values: Values,
	allowPaid: boolean,
): Promise<ModelSpec[]> {
	const all = await usableModels(api, true);
	const names = ((values.model as string[] | undefined) ?? [])
		.flatMap((item) => item.split(","))
		.map((item) => item.trim())
		.filter(Boolean);
	if (values.model != null) {
		const named = names.map((name) => {
			const model =
				all.find((m) => m.id === name) ??
				all.find((m) => m.id === `local/${name}`);
			if (!model) {
				throw new UsageError(
					`Cannot use ${name}: not installed or without an API key. See \`hatchlight models\`.`,
				);
			}
			if (!canDuel(model)) {
				throw new UsageError(
					`${model.id} cannot be compared here: only models that make pictures from words can.`,
				);
			}
			if (!isLocal(model) && !allowPaid) {
				throw new UsageError(
					`${model.id} costs money; pass --allow-paid with --max-spend to use it.`,
				);
			}
			if (!priced(model)) {
				throw new UsageError(
					`${model.id} does not say what it costs, so it cannot be kept within --max-spend.`,
				);
			}
			return model;
		});
		const models = [...new Set(named)];
		if (models.length < 2) {
			throw new UsageError("Name two models or more with --model.");
		}
		return models;
	}
	const models = all.filter(
		(m) => canDuel(m) && (allowPaid || isLocal(m)) && priced(m),
	);
	if (models.length < 2) {
		throw new UsageError(
			"It takes two models that make pictures to compare. See `hatchlight catalog`, then `hatchlight install <id>`.",
		);
	}
	return models;
}

/** The turn as it stands. */
export async function turnNow(
	api: Api,
	sessionId: string,
	turnId: string,
): Promise<TurnView> {
	const { turns } = await api.session(sessionId);
	const turn = turns.find((t) => t.id === turnId);
	if (!turn) throw new Error("The comparison was deleted while it was made.");
	return turn;
}

/**
 * Stops a turn's jobs and waits until they have, for as long as that may
 * take: a server started for this command must not stop under them. A job
 * can miss being stopped as it starts, so it is asked again until it has.
 * Says whether all have.
 */
export async function stopJobs(
	sessionId: string,
	turn: TurnView,
	{ api, pollMs = 500, stopMs = STOP_MS }: Context,
): Promise<boolean> {
	let { jobs } = turn;
	const until = Date.now() + stopMs;
	for (let failures = 0; failures < 3 && Date.now() < until; ) {
		try {
			const running = jobs.filter((job) => !done([job]));
			await Promise.all(running.map((job) => api.cancelJob(job.id)));
			jobs = (await turnNow(api, sessionId, turn.id)).jobs;
			if (done(jobs)) return true;
			failures = 0;
		} catch {
			failures++;
		}
		await Bun.sleep(pollMs);
	}
	return false;
}

/** What a run has to undo, whenever and however it ends. */
interface Undo {
	/** Where the pictures are shown from. */
	dir?: string;
	/** Jobs may be running that were not seen to end. */
	running?: boolean;
	sessionId?: string;
}

/**
 * Does the work of a run, and undoes what it left. Once interrupted it has
 * so long to end, whatever it waits for: a server that does not answer, or
 * jobs that nothing stops.
 */
async function ending(
	{ io, stopMs = STOP_MS, again = "" }: Context,
	work: (undo: Undo) => Promise<number>,
): Promise<number> {
	const undo: Undo = {};
	// Ending at once, as a second Ctrl+C does, goes past the `finally`.
	const drop = () => {
		if (undo.dir) rmSync(undo.dir, { recursive: true, force: true });
	};
	process.on("exit", drop);
	let timer: ReturnType<typeof setTimeout> | undefined;
	let start = () => {};
	const late = new Promise<number>((resolve) => {
		start = () => {
			timer = setTimeout(() => resolve(EXIT.interrupted), stopMs);
		};
		if (io.signal.aborted) start();
		else io.signal.addEventListener("abort", start, { once: true });
	});
	try {
		return await Promise.race([work(undo), late]);
	} finally {
		clearTimeout(timer);
		io.signal.removeEventListener("abort", start);
		io.status(null);
		await removeDir(undo, io);
		process.off("exit", drop);
		if (undo.running) {
			io.err(
				`Could not confirm that what was being made was stopped. ${undo.sessionId ? `See: hatchlight status ${typed(undo.sessionId)}${again}` : "Look in the app."}`,
			);
		}
	}
}

/** Removes the folder pictures are shown from. */
async function removeDir(undo: Undo, io: Io): Promise<void> {
	const { dir } = undo;
	if (!dir) return;
	await rm(dir, { recursive: true, force: true, maxRetries: 3 }).then(
		() => {
			undo.dir = undefined;
		},
		() => io.err(`Could not remove ${dir}: delete it yourself.`),
	);
}

/** Why a job gave nothing to compare. */
const failure = (job: JobView) =>
	job.status === "succeeded"
		? "made nothing"
		: job.error
			? `${job.status}: ${job.error}`
			: job.status;

/** A picture as a PNG of this size, scaled down and cut to its middle. */
async function fitted(
	png: Uint8Array,
	size: { width: number; height: number },
	width: number,
	height: number,
): Promise<Uint8Array> {
	const scale = Math.max(width / size.width, height / size.height);
	const wide = Math.max(width, Math.round(size.width * scale));
	const high = Math.max(height, Math.round(size.height * scale));
	const scaled =
		wide === size.width && high === size.height
			? png
			: await new Bun.Image(png).resize(wide, high).png().bytes();
	const { rgba } = await picturePixels(scaled);
	// A BMP of the middle, on white: a picture one can see through would
	// tell its model from one that makes none.
	const stride = Math.ceil((width * 3) / 4) * 4;
	const bmp = new Uint8Array(54 + stride * height);
	const header = new DataView(bmp.buffer);
	bmp.set([0x42, 0x4d]);
	header.setUint32(2, bmp.byteLength, true);
	header.setUint32(10, 54, true);
	header.setUint32(14, 40, true);
	header.setInt32(18, width, true);
	header.setInt32(22, height, true);
	header.setUint16(26, 1, true);
	header.setUint16(28, 24, true);
	const left = (wide - width) >> 1;
	const top = (high - height) >> 1;
	for (let y = 0; y < height; y++) {
		for (let x = 0; x < width; x++) {
			const from = ((y + top) * wide + x + left) * 4;
			// Rows go from the bottom up, and colors from blue to red.
			const to = 54 + (height - 1 - y) * stride + x * 3;
			const alpha = rgba[from + 3] as number;
			for (let c = 0; c < 3; c++) {
				bmp[to + 2 - c] = Math.round(
					((rgba[from + c] as number) * alpha + 255 * (255 - alpha)) / 255,
				);
			}
		}
	}
	return new Bun.Image(bmp).png().bytes();
}

/** A picture that cannot be shown, and by which job when that is known. */
class NotShown extends Error {
	constructor(readonly job?: JobView) {
		super();
	}
}

/**
 * Writes the pictures as A and B, in one format and size and without what
 * their makers wrote in them: any of it would tell the models apart.
 */
async function savePictures(
	api: Api,
	jobs: JobView[],
	dir: string,
): Promise<string[]> {
	// All read before any is written, so nothing about a file says which
	// came first.
	const pictures = await Promise.all(
		jobs.map(async (job) => {
			const asset = await api
				.asset(job.assets[0]?.id as string)
				.catch(() => null);
			if (!asset) throw new NotShown();
			try {
				// Told by its header, before anything is decoded.
				const given = await new Bun.Image(asset.data).metadata();
				if (given.width * given.height > MAX_PIXELS) throw new NotShown(job);
				const png = await new Bun.Image(asset.data)
					.resize(MAX_SIDE, MAX_SIDE, {
						fit: "inside",
						withoutEnlargement: true,
					})
					.png()
					.bytes();
				return { job, png, size: await new Bun.Image(png).metadata() };
			} catch {
				throw new NotShown(job);
			}
		}),
	);
	const width = Math.min(...pictures.map((p) => p.size.width));
	const height = Math.min(...pictures.map((p) => p.size.height));
	const shown = await Promise.all(
		pictures.map(({ job, png, size }) =>
			fitted(png, size, width, height).catch(() => {
				throw new NotShown(job);
			}),
		),
	);
	await mkdir(dir);
	const paths: string[] = [];
	for (const [i, data] of shown.entries()) {
		const path = join(dir, `${blindLetter(i)}.png`);
		await writeFile(path, data, { mode: 0o600 });
		paths.push(path);
	}
	return paths;
}

/** A question answered by what is typed from now on. */
async function ask(io: Io, question: string): Promise<string | null> {
	await io.discardTyped();
	return io.signal.aborted ? null : io.readLine(question);
}

type Vote = "a" | "b" | "s" | "q";

/** What the person says of a round; null when they pressed Ctrl+C. */
async function askVote({ io }: Context): Promise<Vote | null> {
	for (;;) {
		const answer = await ask(
			io,
			"Which is better? [a/b, s to skip, q to quit] ",
		);
		if (io.signal.aborted) return null;
		if (answer == null) return "q";
		const vote = answer.trim().toLowerCase();
		if (vote === "a" || vote === "b" || vote === "s" || vote === "q") {
			return vote;
		}
		io.err("Answer a, b, s or q.");
	}
}

interface Play {
	duels: Duels;
	rounds: number;
	spend: SpendGuard;
	/** Where the pictures are shown from. */
	dir: string;
	undo: Undo;
}

interface Result {
	sessionId: string | null;
	votes: number;
	/** Rounds that could be voted on. */
	shown: number;
	interrupted: boolean;
}

/** Plays the rounds, until they end, the person quits or the limit comes. */
async function play(game: Play, context: Context): Promise<Result> {
	const { api, io, pollMs = 500 } = context;
	const { duels, rounds, spend, dir, undo } = game;
	/** Whether a round fits what is left to spend. */
	const fits = (pair: Pair) => {
		const { ok } = spend.hold("asking", pair, 1, undefined);
		spend.release("asking");
		return ok;
	};
	const result: Result = {
		sessionId: null,
		votes: 0,
		shown: 0,
		interrupted: false,
	};
	const interrupted = () => ({ ...result, interrupted: true });
	for (let tries = 0; result.shown < rounds; tries++) {
		if (io.signal.aborted) return interrupted();
		if (tries === rounds * TRIES) {
			io.err("Stopped: too many rounds failed.");
			break;
		}
		const next = duels.next(fits);
		if (!next) {
			// Nothing about models and costs, which are not for saying yet.
			io.err(
				duels.left() < 2
					? "Fewer than two models are left to compare."
					: "Stopped: another round could pass --max-spend.",
			);
			break;
		}
		const { pair, prompt } = next;
		const held = `try ${tries}`;
		spend.hold(held, pair, 1, undefined);
		io.err(`[${result.shown + 1}/${rounds}] ${prompt}`);
		// The same shape for both, where both can: a shape tells them apart.
		const square = pair.every((m) =>
			m.capabilities.aspectRatios.includes("1:1"),
		);
		// Made or not, until the server answers.
		undo.running = true;
		const { session, turn } = await api
			.createTurn({
				prompt,
				modelIds: pair.map((m) => m.id),
				...(square && { aspectRatio: "1:1" }),
				...(result.sessionId
					? { sessionId: result.sessionId }
					: { sessionTitle: "Model ranking" }),
			})
			.catch((error) => {
				// Refused: nothing was made.
				if (error instanceof ServerError) undo.running = false;
				throw error;
			});
		result.sessionId = session.id;
		undo.sessionId = session.id;
		spend.rename(held, turn.id);

		let now = turn;
		// At once, whatever is waited for: the program may have little time.
		// Whether they stopped is seen to below.
		const cancel = () => {
			for (const job of now.jobs) {
				if (!done([job])) void api.cancelJob(job.id).catch(() => {});
			}
		};
		io.signal.addEventListener("abort", cancel, { once: true });
		try {
			io.status("Making two pictures…");
			while (!done(now.jobs) && !io.signal.aborted) {
				await pause(pollMs, io.signal);
				now = await turnNow(api, session.id, turn.id);
			}
		} finally {
			io.signal.removeEventListener("abort", cancel);
			io.status(null);
			if (!done(now.jobs) && io.signal.aborted) {
				io.err("Stopping… (Ctrl+C again to leave now)");
			}
			undo.running =
				!done(now.jobs) && !(await stopJobs(session.id, now, context));
		}
		if (io.signal.aborted) return interrupted();
		// A paid job that failed or was stopped may have been charged all the
		// same: it counts as expected.
		spend.settle({
			...now,
			jobs: now.jobs.map((job) => {
				const model = pair.find((m) => m.id === job.modelId);
				const usd = model ? estimate(model, 1, undefined) : null;
				return { ...job, costUsd: job.costUsd ?? usd };
			}),
		});

		const nameOf = (job: JobView) =>
			pair.find((m) => m.id === job.modelId)?.name ?? job.modelId;
		const countFailure = (job: JobView) => {
			if (!duels.failed(job.modelId)) return;
			io.err(
				`${nameOf(job)} failed twice: it is left out of the rest of this run.`,
			);
		};
		const failed = now.jobs.filter(
			(j) => j.status !== "succeeded" || j.assets.length === 0,
		);
		if (failed.length > 0) {
			for (const job of failed) {
				io.err(`${nameOf(job)} ${failure(job)}`);
				// Stopped from elsewhere, it did not fail.
				if (job.status !== "canceled") countFailure(job);
			}
			io.err("No vote this round: there are not two pictures to compare.");
			continue;
		}
		const jobs = blindOrder(now.jobs, turn.id);
		let paths: string[];
		try {
			paths = await savePictures(api, jobs, join(dir, String(tries + 1)));
		} catch (error) {
			if (!(error instanceof NotShown)) throw error;
			if (error.job) {
				io.err(`${nameOf(error.job)} made a picture that cannot be read`);
				countFailure(error.job);
			} else {
				io.err("A picture could not be fetched.");
			}
			io.err("No vote this round: there are not two pictures to compare.");
			continue;
		}
		for (const [j, path] of paths.entries()) {
			// Always said: nothing opens them everywhere, such as under WSL.
			io.err(`${blindLetter(j)}  ${path}`);
			io.open(path);
		}
		result.shown++;
		if (io.signal.aborted) return interrupted();
		const vote = await askVote(context);
		if (vote == null) return interrupted();
		if (vote === "q") break;
		if (vote === "s") continue;
		const best = jobs[vote === "a" ? 0 : 1] as JobView;
		await api.pick(turn.id, best.assets[0]?.id as string);
		result.votes++;
		duels.voted(pair);
		for (const [j, job] of jobs.entries()) {
			const model = pair.find((m) => m.id === job.modelId);
			const cost =
				model && isLocal(model)
					? "free"
					: job.costUsd == null
						? "cost unknown"
						: cents(job.costUsd);
			io.err(
				`${blindLetter(j)} was ${[nameOf(job), seconds(job), cost].filter(Boolean).join(", ")}${job === best ? "  (your pick)" : ""}`,
			);
		}
	}
	return result;
}

/** Offers to prefer the model the picks say is the best, if one clearly is. */
async function offerPreference(
	ranking: Ranking,
	kind: DuelKind | undefined,
	context: Context,
): Promise<void> {
	const { api, io } = context;
	const [models, settings] = await Promise.all([api.models(), api.settings()]);
	const best = await preferredModel(
		{ ranking: async () => ranking },
		// Paid ones too: a local model that came after one is not the best.
		models,
		"",
		0,
	);
	const what = kind ?? "any";
	if (
		!best ||
		!canBePreferred(best) ||
		settings.preferredModels?.[what] === best.id
	) {
		return;
	}
	const answer = await ask(
		io,
		`Use ${best.name} for ${what === "any" ? "any prompt" : `${what} prompts`} when no model is named? [y/N] `,
	);
	if (!yes(answer) || io.signal.aborted) return;
	await PREFER_COMMANDS.prefer?.run({ kind: what }, [best.id], context);
}

/**
 * Asks before anything is spent. Says the most the rounds may come to,
 * whichever models meet in them, which tells no model from another, and
 * returns it: no more may be spent. Null when the answer is no; without
 * paid models nothing is asked, and the limit stays.
 */
async function confirmSpending(
	models: ModelSpec[],
	rounds: number,
	limit: number | null,
	{ io }: Context,
): Promise<{ agreed: number | null } | null> {
	if (limit == null || models.every(isLocal)) return { agreed: limit };
	const costs = allPairs(models)
		.map(roundCost)
		.filter((usd) => usd <= limit);
	if (costs.length === 0) {
		throw new UsageError("--max-spend is too low for one round.");
	}
	const agreed = Math.min(limit, rounds * TRIES * Math.max(...costs) + 1e-9);
	const answer = await ask(
		io,
		`Spend up to ${agreed === limit ? `$${limit}` : atLeast(agreed)} in all, trying failed rounds again included (limit $${limit})? [y/N] `,
	);
	return yes(answer) ? { agreed } : null;
}

/**
 * Asks before a service puts the prompt into English on the person's key;
 * the built-in ones need none.
 */
async function confirmTranslation(
	given: string | undefined,
	models: ModelSpec[],
	{ api, io }: Context,
): Promise<boolean> {
	if (
		given != null &&
		!plainlyEnglish(given) &&
		models.some((m) => m.capabilities.englishPrompts)
	) {
		const { translateWith } = await api.settings();
		if (translateWith !== "local" && translateWith !== "off") {
			const answer = await ask(
				io,
				`The prompt may be translated with ${translateWith}, on your key, for a fraction of a cent each round, besides any limit. Go on? [y/N] `,
			);
			if (!yes(answer)) return false;
		}
	}
	return true;
}

export const RANK_COMMANDS: Record<string, Command> = {
	rank: {
		summary: "Compare models blind, and learn which you prefer",
		usage: `Usage: hatchlight rank [options]

Two models make the same prompt, and you say which picture is better: a, b,
s to skip or q to quit. Only then are their names, times and costs shown.
Your votes count in \`hatchlight ranking\`, and the pictures stay in
Hatchlight. Needs a terminal, and two models that make pictures. Ctrl+C
stops what is being made and ends.

  --kind <k>        Only prompts of a kind: ${KINDS.join(", ")}
  --rounds <n>      How many pairs to compare (default 5); a round that
                    fails does not count, and another is tried
  -m, --model <ids> Only these models, comma-separated or repeated
  --prompt <text>   Compare on this prompt instead of the built-in ones
  --allow-paid      Also use paid cloud models that say their price, on your
                    own API keys. Needs --max-spend, and asks first
  --max-spend <usd> The most to spend: no round that could pass it starts

With --json, only the final ranking goes to standard output.

${COMMON_HELP}`,
		options: {
			kind: { type: "string" },
			rounds: { type: "string" },
			model: { type: "string", short: "m", multiple: true },
			prompt: { type: "string" },
			"allow-paid": { type: "boolean", default: false },
			"max-spend": { type: "string" },
		},
		interruptible: "once",
		stopsOnSignals: true,
		// Making, picking and reading the ranking; the offer to prefer a model
		// changes settings, which takes a browser there, and is left out.
		remote: true,
		async run(values, positionals, context) {
			const { api, io } = context;
			if (!io.interactive) {
				throw new UsageError("rank asks you to choose: run it in a terminal.");
			}
			if (positionals.length > 0) {
				throw new UsageError("Give a prompt with --prompt.");
			}
			if (values.kind === "editing") {
				throw new UsageError(
					"rank cannot compare editing yet: it needs a picture to start from. Compare editing in the app.",
				);
			}
			const kind = KINDS.find((k) => k === values.kind);
			if (values.kind != null && !kind) {
				throw new UsageError(`--kind takes one of ${KINDS.join(", ")}.`);
			}
			const rounds = integer(values, "rounds", 1, 100) ?? 5;
			const limit = spendLimit(values);
			const given = (values.prompt as string | undefined)?.trim();
			if (given === "") throw new UsageError("--prompt is empty.");
			if (given && kind && !promptKinds(given).includes(kind)) {
				throw new UsageError(
					`Nothing in this prompt says it is of the kind ${kind}, so votes on it would not count there. Reword it, or leave out --kind.`,
				);
			}
			return ending(context, async (undo) => {
				const models = await contenders(api, values, limit != null);
				const query = { media: "image" as const, ...(kind && { kind }) };
				const before = await api.ranking(query);
				const duels = new Duels(models, before, {
					kind,
					prompt: given,
					random: context.random,
				});
				const spending = await confirmSpending(models, rounds, limit, context);
				if (!spending || !(await confirmTranslation(given, models, context))) {
					if (io.signal.aborted) return EXIT.interrupted;
					io.err("Nothing was made.");
					return EXIT.ok;
				}
				if (io.signal.aborted) return EXIT.interrupted;
				const { agreed } = spending;

				// Only this person can open it.
				const dir = await mkdtemp(join(tmpdir(), "hatchlight-rank-"));
				undo.dir = dir;
				const result = await play(
					{ duels, rounds, spend: new SpendGuard(agreed), dir, undo },
					context,
				);
				await removeDir(undo, io);
				if (result.sessionId) {
					io.err(
						`The pictures are in the session "Model ranking" (${result.sessionId}).`,
					);
				}
				if (result.interrupted || io.signal.aborted) {
					io.err("Stopped. The votes you gave are kept.");
					return EXIT.interrupted;
				}

				const ranking = await api.ranking(query);
				if (io.signal.aborted) return EXIT.interrupted;
				if (values.json) json(io, ranking);
				else if (ranking.models.length > 0) showRanking(ranking, io);
				else io.err("No votes yet.");
				if (result.votes > 0 && !values.json && !context.accounts) {
					await offerPreference(ranking, kind, context);
					if (io.signal.aborted) return EXIT.interrupted;
				}
				return result.sessionId && result.shown === 0 ? EXIT.failed : EXIT.ok;
			});
		},
	},
};
