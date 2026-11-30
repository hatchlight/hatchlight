import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { existsSync } from "node:fs";
import { readdir, readFile, stat } from "node:fs/promises";
import { dirname } from "node:path";
import { deflateSync } from "node:zlib";
import { type ModelSpec, plainlyEnglish, type Ranking } from "@hatchlight/core";
import { blindOrder } from "@hatchlight/core/blind";
import { promptKinds } from "@hatchlight/core/ranking";
import { ServerError } from "@hatchlight/mcp";
import { picturePixels } from "@hatchlight/server";
import { COMMANDS, EXIT, UsageError } from "./commands";
import { DUEL_PROMPTS, Duels } from "./rank";
import { cleanups, type TerminalOptions, terminal } from "./testing";

afterEach(async () => {
	for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

type Terminal = Awaited<ReturnType<typeof terminal>>;

const PAID = ["--allow-paid", "--max-spend", "1"];

/** The models as the command sees them, changed. */
function see(t: Terminal, change: (model: ModelSpec) => Partial<ModelSpec>) {
	const models = t.api.models;
	t.api.models = async () =>
		(await models()).map((m) => ({ ...m, ...change(m) }));
}

/** A person whose fake models are free ones on this computer. */
async function free(typed: string[], options: TerminalOptions = {}) {
	const t = await terminal({ typed, ...options });
	see(t, () => ({ providerId: "local", pricing: undefined }));
	return t;
}

/** The turns made: none when no session was. */
async function turns(t: Terminal) {
	const found = await t.sessions();
	const all = await Promise.all(found.map((s) => t.api.session(s.id)));
	return all.flatMap((s) => s.turns);
}

/** Everything the person, or a script, was shown. */
const seen = (t: Terminal) =>
	[...t.out, ...t.err, ...t.statuses, ...t.prompts, ...t.opened].join("\n");

const shownPaths = (t: Terminal) =>
	t.err.flatMap((line) => line.match(/^[AB] {2}(.+)$/)?.[1] ?? []);

/** A picture that goes from black at the left to red at the right. */
function striped(width: number, height: number): Uint8Array {
	// And from black at the top to blue at the bottom; a BMP starts there.
	const row = Math.ceil((width * 3) / 4) * 4;
	const bytes = new Uint8Array(54 + row * height);
	const view = new DataView(bytes.buffer);
	bytes.set([0x42, 0x4d]);
	view.setUint32(2, bytes.length, true);
	view.setUint32(10, 54, true);
	view.setUint32(14, 40, true);
	view.setInt32(18, width, true);
	view.setInt32(22, height, true);
	view.setUint16(26, 1, true);
	view.setUint16(28, 24, true);
	for (let y = 0; y < height; y++) {
		for (let x = 0; x < width; x++) {
			const at = 54 + y * row + x * 3;
			bytes[at + 2] = Math.round((255 * x) / (width - 1));
			bytes[at] = Math.round(255 - (255 * y) / (height - 1));
		}
	}
	return bytes;
}

/** Waits for something to become true. */
async function until(check: () => boolean) {
	for (let i = 0; i < 400; i++) {
		if (check()) return;
		await Bun.sleep(5);
	}
	throw new Error("it never did");
}

const model = (id: string) => ({ id }) as ModelSpec;
const letters = (n: number) => [..."abcdef"].slice(0, n).map(model);
const name = ([a, b]: readonly ModelSpec[]) => [a?.id, b?.id].sort().join("");
type Past = { models: { modelId: string; comparisons: number }[] } & Pick<
	Ranking,
	"pairs"
>;
const none: Past = { models: [], pairs: [] };

/** Chance that comes out the same every time. */
function seeded(seed: number) {
	let state = seed;
	return () => {
		state = (state * 1664525 + 1013904223) >>> 0;
		return state / 2 ** 32;
	};
}

/** What each vote adds to the ranking, as the server counts it. */
function vote(past: Past, pair: readonly ModelSpec[]): Past {
	const ids = pair.map((m) => m.id);
	const count = (id: string) =>
		past.models.find((m) => m.modelId === id)?.comparisons ?? 0;
	const met = past.pairs?.find((p) => ids.every((id) => p.models.includes(id)));
	return {
		models: [
			...past.models.filter((m) => !ids.includes(m.modelId)),
			...ids.map((modelId) => ({ modelId, comparisons: count(modelId) + 1 })),
		],
		pairs: [
			...(past.pairs ?? []).filter((p) => p !== met),
			{
				models: ids as [string, string],
				comparisons: (met?.comparisons ?? 0) + 1,
			},
		],
	};
}

/** Runs one after another, each vote kept for the next. */
function runs(n: number, rounds: number, times: number, seed: number) {
	const random = seeded(seed);
	let past = none;
	const met: { pair: string; prompt: string }[] = [];
	for (let run = 0; run < times; run++) {
		const duels = new Duels(letters(n), past, { random });
		for (let round = 0; round < rounds; round++) {
			const next = duels.next();
			if (!next) break;
			duels.voted(next.pair);
			past = vote(past, next.pair);
			met.push({ pair: name(next.pair), prompt: next.prompt });
		}
	}
	return met;
}

/** How many models can be reached from the first by the pairs that met. */
function reached(pairs: string[]) {
	const found = new Set([pairs[0]?.[0] as string]);
	for (let i = 0; i < 6; i++) {
		for (const [a, b] of pairs as unknown as string[][]) {
			if (found.has(a as string)) found.add(b as string);
			if (found.has(b as string)) found.add(a as string);
		}
	}
	return found.size;
}

describe("which models meet", () => {
	test("the ones with the fewest comparisons first", () => {
		const past: Past = {
			models: [
				{ modelId: "a", comparisons: 9 },
				{ modelId: "b", comparisons: 2 },
				{ modelId: "c", comparisons: 1 },
			],
			pairs: [],
		};
		// Whatever chance says.
		for (let seed = 0; seed < 20; seed++) {
			const duels = new Duels(letters(3), past, { random: seeded(seed) });
			expect(name(duels.next()?.pair ?? [])).toBe("bc");
			expect(name(duels.next()?.pair ?? [])).toBe("ac");
		}
	});

	test("no pair again while another has not met, voted on or not", () => {
		const past = { ...none, models: [{ modelId: "c", comparisons: 1000 }] };
		for (let seed = 0; seed < 20; seed++) {
			const duels = new Duels(letters(3), past, { random: seeded(seed) });
			const met = Array.from({ length: 6 }, () =>
				name(duels.next()?.pair ?? []),
			);
			expect(new Set(met.slice(0, 3)).size).toBe(3);
			expect(new Set(met.slice(3)).size).toBe(3);
		}
	});

	test("a prompt comes again only once the others were used", () => {
		for (const kind of [undefined, "text"] as const) {
			const duels = new Duels(letters(2), none, { random: seeded(1), kind });
			const all = kind ? 5 : 30;
			const used = Array.from({ length: all }, () => duels.next()?.prompt);
			expect(new Set(used).size).toBe(all);
			if (!kind) {
				const kinds = used.slice(0, 6).map((p) => promptKinds(p ?? "")[0]);
				expect(new Set(kinds).size).toBe(6);
			}
		}
	});

	test("over many runs every pair meets, and all are connected", () => {
		for (const n of [3, 4, 5, 6]) {
			for (let seed = 1; seed <= 20; seed++) {
				const met = runs(n, 2, 50, seed).map((m) => m.pair);
				expect([n, seed, new Set(met).size]).toEqual([
					n,
					seed,
					(n * (n - 1)) / 2,
				]);
				// As soon as there are enough to connect them.
				expect(reached(met.slice(0, n + 1))).toBe(n);
			}
		}
	});

	test("a group apart is connected before either is compared more", () => {
		const past: Past = {
			models: [
				{ modelId: "a", comparisons: 100 },
				{ modelId: "b", comparisons: 100 },
				{ modelId: "c", comparisons: 2 },
				{ modelId: "d", comparisons: 2 },
			],
			pairs: [
				{ models: ["a", "b"], comparisons: 100 },
				{ models: ["c", "d"], comparisons: 2 },
			],
		};
		for (let seed = 0; seed < 20; seed++) {
			const duels = new Duels(letters(4), past, { random: seeded(seed) });
			const first = name(duels.next()?.pair ?? []);
			expect(["ac", "ad", "bc", "bd"]).toContain(first);
		}
	});

	/** Models with these comparisons, and the pairs they were in. */
	const past = (counts: Record<string, number>, pairs: string): Past => ({
		models: Object.entries(counts).map(([modelId, comparisons]) => ({
			modelId,
			comparisons,
		})),
		pairs: pairs.split(" ").map((pair) => ({
			models: [...pair] as [string, string],
			comparisons: 1,
		})),
	});

	test("of as many comparisons, the two that met least", () => {
		const before = past({ a: 4, b: 4, c: 4, d: 4 }, "ab ac ad bd cd");
		for (let seed = 0; seed < 20; seed++) {
			const duels = new Duels(letters(4), before, { random: seeded(seed) });
			expect(name(duels.next()?.pair ?? [])).toBe("bc");
		}
	});

	test("models connected through others are connected", () => {
		const before = past({ a: 1, b: 9, c: 1 }, "ab ac");
		for (let seed = 0; seed < 20; seed++) {
			const duels = new Duels(letters(3), before, { random: seeded(seed) });
			expect(name(duels.next()?.pair ?? [])).toBe("ac");
		}
	});

	test("a vote counts for the rounds after it", () => {
		const all = past({ a: 5, b: 5, c: 5, d: 5 }, "ab ac ad bc bd cd");
		for (let seed = 0; seed < 20; seed++) {
			const duels = new Duels(letters(4), all, { random: seeded(seed) });
			const first = duels.next()?.pair as [ModelSpec, ModelSpec];
			duels.voted(first);
			const second = duels.next()?.pair ?? [];
			expect(new Set(name(first) + name(second)).size).toBe(4);
		}
		// It connects them: no other pair is needed for that.
		const apart = past({ a: 0, b: 0, c: 1, d: 1 }, "ac cd");
		for (let seed = 0; seed < 20; seed++) {
			const duels = new Duels(letters(4), apart, { random: seeded(seed) });
			duels.voted([model("a"), model("b")]);
			duels.voted([model("a"), model("b")]);
			expect(name(duels.next()?.pair ?? [])).toBe("cd");
		}
	});

	test("the command tells it of each vote", async () => {
		const ids = ["fake/a", "fake/b", "fake/c", "fake/d"];
		for (let seed = 1; seed <= 5; seed++) {
			const t = await free(["a", "a"], {
				fakes: ["a", "b", "c", "d"],
				random: seeded(seed * 7919),
			});
			const ranking = t.api.ranking;
			t.api.ranking = async (query) => ({
				...(await ranking(query)),
				models: ids.map((modelId) => ({ modelId, comparisons: 5 })) as never,
				pairs: ids.flatMap((a, i) =>
					ids.slice(i + 1).map((b) => ({
						models: [a, b] as [string, string],
						comparisons: 1,
					})),
				),
			});
			// Only its choices matter here, not the ranking made up.
			await t.run("rank", ["--rounds", "2", "--json"]);
			const used = t.provider.submitted.map((s) => s.model);
			expect(new Set(used).size).toBe(4);
		}
	});

	test("among equals chance decides", () => {
		const first = new Set(
			Array.from({ length: 40 }, (_, seed) =>
				name(
					new Duels(letters(4), none, { random: seeded(seed * 7919) }).next()
						?.pair ?? [],
				),
			),
		);
		expect(first.size).toBeGreaterThan(3);
	});

	test("without the pairs of before, chance alone still spreads them", () => {
		// As an older server answers.
		const random = seeded(3);
		let past = none;
		const met: string[] = [];
		for (let run = 0; run < 50; run++) {
			const duels = new Duels(
				letters(4),
				{ ...past, pairs: undefined },
				{ random },
			);
			for (let round = 0; round < 2; round++) {
				const pair = duels.next()?.pair ?? [];
				duels.voted(pair as never);
				past = vote(past, pair);
				met.push(name(pair));
			}
		}
		expect(new Set(met).size).toBe(6);
		expect(reached(met)).toBe(4);
	});

	test("each pair meets several kinds of prompt", () => {
		for (const n of [2, 4]) {
			const kinds = new Map<string, Set<string>>();
			for (const { pair, prompt } of runs(n, 2, 60, 5)) {
				const of = kinds.get(pair) ?? new Set();
				kinds.set(pair, of.add(promptKinds(prompt)[0] as string));
			}
			for (const of of kinds.values()) {
				expect(of.size).toBeGreaterThanOrEqual(4);
			}
		}
		// Two models in runs of one round: each run starts elsewhere.
		const first = runs(2, 1, 40, 9).map((m) => promptKinds(m.prompt)[0]);
		expect(new Set(first).size).toBeGreaterThanOrEqual(5);
	});

	test("a broken model does not starve short runs", async () => {
		// Four that work, one that never does, and what people do with them.
		const t = await free([], {
			fakes: ["a", "b", "c", "d", "broken"],
			random: seeded(11),
			onPrompt: () => {
				t.typed.push("a");
			},
		});
		const submit = t.provider.submit.bind(t.provider);
		t.provider.submit = async (request, ctx) => {
			if (request.model.id === "fake/broken") throw new Error("broken");
			return submit(request, ctx);
		};
		for (let run = 0; run < 12; run++) {
			await t.run("rank", ["--rounds", "2", "--json"]);
		}
		const { comparisons, models } = await t.api.ranking();
		expect(comparisons).toBe(24);
		expect(models).toHaveLength(4);
	}, 20_000);

	test("a model that failed comes after all that did not", () => {
		for (let seed = 0; seed < 20; seed++) {
			const duels = new Duels(letters(3), none, { random: seeded(seed) });
			duels.failed("a");
			for (let i = 0; i < 4; i++) {
				expect(name(duels.next()?.pair ?? [])).toBe("bc");
			}
		}
		// Nothing else to compare with: it is tried again.
		const two = new Duels(letters(2), none, { random: seeded(1) });
		two.failed("a");
		expect(name(two.next()?.pair ?? [])).toBe("ab");
	});

	test("ids with spaces are not taken for others", () => {
		const odd = ["x", "x y", "y z", "z"].map(model);
		const pairs = [{ models: ["x", "y z"], comparisons: 3 }] as never;
		// "x" met "y z", which says nothing of "x y" and "z".
		const duels = new Duels(odd, { models: [], pairs }, { random: seeded(2) });
		const met: string[] = [];
		for (let i = 0; i < 6; i++) met.push(name(duels.next()?.pair ?? []));
		expect(odd).toHaveLength(4);
		expect(
			(duels as unknown as { rounds: Map<string, number> }).rounds.size,
		).toBe(6);
	});

	test("a model that failed twice is left out, and only then", () => {
		const duels = new Duels(letters(3), none, { random: seeded(1) });
		expect(duels.failed("a")).toBe(false);
		expect(duels.failed("a")).toBe(true);
		for (let i = 0; i < 5; i++) {
			expect(name(duels.next()?.pair ?? [])).toBe("bc");
		}
		expect(duels.left()).toBe(2);
		duels.failed("b");
		duels.failed("b");
		expect(duels.next()).toBeNull();
	});

	test("only pairs that are allowed", () => {
		const duels = new Duels(letters(3), none, { random: seeded(1) });
		expect(name(duels.next((p) => name(p) === "ac")?.pair ?? [])).toBe("ac");
		expect(duels.next(() => false)).toBeNull();
		expect(new Duels([model("a")], none, {}).next()).toBeNull();
	});
});

test("each prompt is of the kind it is under, and needs no translator", () => {
	for (const [kind, prompts] of Object.entries(DUEL_PROMPTS)) {
		for (const prompt of prompts) {
			expect([prompt, promptKinds(prompt)]).toEqual([prompt, [kind as never]]);
			expect([prompt, plainlyEnglish(prompt)]).toEqual([prompt, true]);
		}
	}
});

describe("a round", () => {
	test("says names, times and costs only after the vote", async () => {
		const before: string[] = [];
		const t = await terminal({
			typed: ["y", "what?", "B"],
			onPrompt: () => {
				before.push(seen(t));
			},
		});
		// Slow enough for a status line.
		t.provider.delayMs = 30;
		expect(await t.run("rank", ["--rounds", "1", ...PAID])).toBe(EXIT.ok);
		expect(before).toHaveLength(3);
		const last = before.at(-1) as string;
		expect(t.statuses.length).toBeGreaterThan(0);
		expect(last).not.toMatch(/alpha|beta|fake/i);
		expect(last).not.toMatch(/\d s\b|\$0\.01|free/);
		expect(t.err).toContain("Answer a, b, s or q.");
		const after = t.err.join("\n");
		expect(after).toMatch(/A was Fake (alpha|beta), \d+\.\d s, about \$0\.01/);
		expect(after).toMatch(/B was .*\(your pick\)/);
	});

	for (const [i, letter] of ["a", "b"].entries()) {
		test(`${letter} votes for the picture shown as it`, async () => {
			const t = await free([letter]);
			await t.run("rank", ["--rounds", "1"]);
			const [turn] = await turns(t);
			const voted = blindOrder(turn?.jobs ?? [], turn?.id ?? "")[i];
			expect(turn?.pickedAssetId).toBe(voted?.assets[0]?.id as string);
			const { models } = await t.api.ranking();
			expect(models[0]).toMatchObject({ modelId: voted?.modelId, wins: 1 });
			expect(t.out[0]).toContain("1/1");
		});
	}

	test("each letter's file is that model's picture", async () => {
		const files: Buffer[] = [];
		const t = await free(["a"], {
			onPrompt: async () => {
				for (const path of shownPaths(t)) files.push(await readFile(path));
			},
		});
		await t.run("rank", ["--rounds", "1"]);
		const [turn] = await turns(t);
		const jobs = blindOrder(turn?.jobs ?? [], turn?.id ?? "");
		for (const [i, job] of jobs.entries()) {
			const { data } = await t.api.asset(job.assets[0]?.id as string);
			const png = await new Bun.Image(data).png().bytes();
			expect(files[i]?.equals(png)).toBe(true);
		}
	});

	test("shows files that tell nothing, private, opened, and removed after", async () => {
		const t = await free(["a"], {
			onPrompt: async (prompt) => {
				if (!prompt.startsWith("Which")) return;
				const paths = shownPaths(t);
				expect(paths.map((p) => p.slice(-6))).toEqual(["/A.png", "/B.png"]);
				expect(t.opened).toEqual(paths);
				const dir = dirname(dirname(paths[0] as string));
				expect((await stat(dir)).mode & 0o777).toBe(0o700);
				expect(await readdir(dir)).toEqual(["1"]);
				for (const path of paths) {
					// The fake makes BMPs: both are put in one format.
					const data = await readFile(path);
					expect((await new Bun.Image(data).metadata()).format).toBe("png");
				}
			},
		});
		await t.run("rank", ["--rounds", "1"]);
		const [path] = shownPaths(t);
		expect(existsSync(dirname(dirname(path as string)))).toBe(false);
		const [session] = await t.sessions();
		expect(session?.title).toBe("Model ranking");
		expect(await t.api.gallery({})).toHaveLength(2);
	});

	test("what a picture's maker wrote in it is not shown", async () => {
		let files = "";
		const t = await free(["s"], {
			onPrompt: async () => {
				for (const path of shownPaths(t)) {
					files += (await readFile(path)).toString("latin1");
				}
			},
		});
		const asset = t.api.asset.bind(t.api);
		t.api.asset = async (id) => {
			const { data } = await asset(id);
			const png = Buffer.from(await new Bun.Image(data).png().bytes());
			const text = Buffer.from("tEXtparameters\0Model: secret", "latin1");
			const chunk = Buffer.alloc(text.length + 8);
			chunk.writeUInt32BE(text.length - 4);
			text.copy(chunk, 4);
			chunk.writeUInt32BE(Bun.hash.crc32(text), text.length + 4);
			return {
				data: Buffer.concat([png.subarray(0, 33), chunk, png.subarray(33)]),
				mime: "image/png",
			};
		};
		await t.run("rank", ["--rounds", "1"]);
		expect(files).toContain("PNG");
		expect(files).not.toContain("secret");
	});

	test("skipping gives no vote, tells no name, and goes on", async () => {
		const t = await free(["s", "q"]);
		expect(await t.run("rank", ["--rounds", "3"])).toBe(EXIT.ok);
		expect(await turns(t)).toHaveLength(2);
		expect((await t.api.ranking()).comparisons).toBe(0);
		expect(seen(t)).not.toMatch(/alpha|beta/);
		expect(t.err).toContain("No votes yet.");
	});

	for (const [how, typed] of [
		["q", ["a", "q"]],
		["Ctrl+D", ["a"]],
	] as [string, string[]][]) {
		test(`${how} ends, and keeps the votes given`, async () => {
			const t = await free(typed);
			expect(await t.run("rank", ["--rounds", "4"])).toBe(EXIT.ok);
			expect(await turns(t)).toHaveLength(2);
			expect((await t.api.ranking()).comparisons).toBe(1);
			expect(t.out[0]).toContain("1/1");
			expect(existsSync(shownPaths(t)[0] as string)).toBe(false);
		});
	}

	test("one model failing gives no vote, and only it is named", async () => {
		const t = await free(["a"]);
		t.provider.failures = [{ type: "failed", error: "out of memory" }];
		expect(await t.run("rank", ["--rounds", "2"])).toBe(EXIT.ok);
		const [first] = (await turns(t)).toSorted(
			(a, b) => a.createdAt - b.createdAt,
		);
		const failed = first?.jobs.find((j) => j.status === "failed");
		const other = failed?.modelId === "fake/alpha" ? "beta" : "alpha";
		const said = t.err.slice(
			0,
			t.err.findIndex((line) => line.startsWith("No vote")),
		);
		expect(said.join("\n")).toContain("out of memory");
		expect(said.join("\n")).not.toContain(`Fake ${other}`);
		expect(first?.pickedAssetId ?? null).toBeNull();
		expect((await t.api.ranking()).comparisons).toBe(1);
		// Asked only about rounds that could be compared; the one that failed
		// is not counted among them.
		expect(t.prompts).toHaveLength(2);
		expect(t.err.filter((l) => l.startsWith("[1/2]"))).toHaveLength(2);
	});

	test("when every round fails, so does the command", async () => {
		const t = await free([]);
		t.provider.failWith = "no";
		expect(await t.run("rank", ["--rounds", "5"])).toBe(EXIT.failed);
		expect(t.prompts).toEqual([]);
		// Both are left out after two rounds: nothing is left to compare.
		expect(await turns(t)).toHaveLength(2);
		expect(t.err).toContain("Fewer than two models are left to compare.");
	});

	test("a model that keeps failing is left out, and said to be", async () => {
		const t = await free(Array(8).fill("a"), { fakes: ["a", "b", "broken"] });
		const submit = t.provider.submit.bind(t.provider);
		t.provider.submit = async (request, ctx) => {
			if (request.model.id === "fake/broken") throw new Error("broken");
			return submit(request, ctx);
		};
		await t.run("rank", ["--rounds", "8"]);
		const made = await turns(t);
		const tried = made.filter((x) =>
			x.jobs.some((j) => j.modelId === "fake/broken"),
		);
		// Once, and then not while models that work are left.
		expect(tried).toHaveLength(1);
		expect(made).toHaveLength(9);
		expect((await t.api.ranking()).comparisons).toBe(8);
	});

	test("with the only others it is tried again, and then left out", async () => {
		const t = await free(Array(3).fill("a"), { fakes: ["a", "broken"] });
		t.provider.submit = async (request) => {
			if (request.model.id === "fake/broken") throw new Error("broken");
			return { model: request.model.id, prompt: "", count: 1 };
		};
		await t.run("rank", ["--rounds", "3"]);
		expect(await turns(t)).toHaveLength(2);
		expect(t.err).toContain(
			"Fake broken failed twice: it is left out of the rest of this run.",
		);
		expect(t.err).toContain("Fewer than two models are left to compare.");
	});

	test("rounds that fail end, after as many again", async () => {
		const t = await free([], { fakes: ["a", "b", "c", "d", "e", "f"] });
		t.provider.failWith = "no";
		expect(await t.run("rank", ["--rounds", "2"])).toBe(EXIT.failed);
		expect(await turns(t)).toHaveLength(4);
		expect(t.err).toContain("Stopped: too many rounds failed.");
	});

	test("a model stopped from the app did not fail", async () => {
		const t = await free(["a"], {});
		let stopped = 0;
		const createTurn = t.api.createTurn;
		t.provider.delayMs = 20;
		t.api.createTurn = async (input) => {
			const made = await createTurn(input);
			if (stopped++ < 3) {
				for (const job of made.turn.jobs) {
					await until(() => t.provider.submitted.length === stopped * 2);
					await t.api.cancelJob(job.id);
				}
			}
			return made;
		};
		await t.run("rank", ["--rounds", "2"]);
		expect(await turns(t)).toHaveLength(4);
		expect((await t.api.ranking()).comparisons).toBe(1);
	});

	test("what was typed before the pictures were there is no vote", async () => {
		const t = await free(["b"]);
		const asset = t.api.asset.bind(t.api);
		t.api.asset = async (id) => {
			t.typeAhead("a");
			return asset(id);
		};
		await t.run("rank", ["--rounds", "1"]);
		const [turn] = await turns(t);
		const voted = blindOrder(turn?.jobs ?? [], turn?.id ?? "")[1];
		expect(turn?.pickedAssetId).toBe(voted?.assets[0]?.id as string);
	});

	test("nor is it a yes to spending, or to a preference", async () => {
		const t = await terminal({ typed: ["n"] });
		const ranking = t.api.ranking;
		t.api.ranking = async (query) => {
			t.typeAhead("y");
			return ranking(query);
		};
		await t.run("rank", PAID);
		expect(await turns(t)).toEqual([]);
	});

	for (const [a, b, size] of [
		[
			[200, 100],
			[100, 100],
			[100, 100],
		],
		[
			[128, 128],
			[64, 64],
			[64, 64],
		],
		[
			[64, 96],
			[96, 64],
			[64, 64],
		],
		[
			[64, 64],
			[64, 64],
			[64, 64],
		],
	] as [number, number][][]) {
		test(`${a} and ${b} are both shown at ${size}`, async () => {
			const shown: { at: number[]; red: number[]; blue: number[] }[] = [];
			const t = await free(["s"], {
				onPrompt: async () => {
					for (const path of shownPaths(t)) {
						const data = await readFile(path);
						const { width, height } = await new Bun.Image(data).metadata();
						const { rgba } = await picturePixels(data);
						const color = (x: number, y: number, c: number) =>
							rgba[(y * width + x) * 4 + c] as number;
						const [right, bottom] = [width - 1, height - 1];
						shown.push({
							at: [width, height],
							red: [0, right >> 1, right].map((x) => color(x, 0, 0)),
							blue: [0, bottom >> 1, bottom].map((y) => color(0, y, 2)),
						});
					}
				},
			});
			let served = 0;
			t.api.asset = async () => ({
				data: striped(...((served++ ? b : a) as [number, number])),
				mime: "image/bmp",
			});
			await t.run("rank", ["--rounds", "1"]);
			expect(shown.map((s) => s.at)).toEqual([size, size] as never);
			for (const [k, from] of [a, b].entries()) {
				const [w, h] = from as [number, number];
				const [wide, high] = size as [number, number];
				// Scaled to cover the size, then its middle: what is cut off
				// is the same on both sides.
				const scale = Math.max(wide / w, high / h);
				const cut = (full: number, part: number) => {
					const side = (255 * (1 - part / (full * scale))) / 2;
					return [side, 127.5, 255 - side];
				};
				const near = (got: number[], want: number[]) =>
					got.every((value, n) => Math.abs(value - (want[n] as number)) < 8);
				const shownAs = shown[k];
				expect(near(shownAs?.red ?? [], cut(w, wide))).toBe(true);
				expect(near(shownAs?.blue ?? [], cut(h, high))).toBe(true);
			}
		});
	}

	test("large pictures are shown, scaled down", async () => {
		const sizes: number[][] = [];
		const t = await free(["s"], {
			onPrompt: async () => {
				for (const path of shownPaths(t)) {
					const { width, height } = await new Bun.Image(
						await readFile(path),
					).metadata();
					sizes.push([width, height]);
				}
			},
		});
		const data = striped(5000, 100);
		t.api.asset = async () => ({ data, mime: "image/bmp" });
		await t.run("rank", ["--rounds", "1"]);
		expect(sizes).toEqual([
			[4096, 82],
			[4096, 82],
		]);
	});

	test("one too large to decode is not decoded", async () => {
		const t = await free([]);
		// A header alone, of more pixels than are ever decoded.
		const data = striped(8, 8);
		new DataView(data.buffer).setInt32(18, 15_000, true);
		new DataView(data.buffer).setInt32(22, 10_000, true);
		t.api.asset = async () => ({ data, mime: "image/bmp" });
		const png = spyOn(Bun.Image.prototype, "png");
		try {
			expect(await t.run("rank", ["--rounds", "1"])).toBe(EXIT.failed);
			expect(png).not.toHaveBeenCalled();
		} finally {
			png.mockRestore();
		}
		expect(t.err.join()).toContain("made a picture that cannot be read");
	});

	test("a picture one can see through is shown on white", async () => {
		// Clear red, 8 by 8.
		const chunk = (type: string, data: Uint8Array) => {
			const body = Buffer.concat([Buffer.from(type), data]);
			const ends = Buffer.alloc(8);
			ends.writeUInt32BE(data.length);
			ends.writeUInt32BE(Bun.hash.crc32(body), 4);
			return Buffer.concat([ends.subarray(0, 4), body, ends.subarray(4)]);
		};
		const row = [0, ...Array(8).fill([255, 0, 0, 0]).flat()];
		const clear = Buffer.concat([
			Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
			chunk("IHDR", Buffer.from([0, 0, 0, 8, 0, 0, 0, 8, 8, 6, 0, 0, 0])),
			chunk("IDAT", deflateSync(Buffer.from(Array(8).fill(row).flat()))),
			chunk("IEND", Buffer.alloc(0)),
		]);
		const colors = new Set<number>();
		const t = await free(["s"], {
			onPrompt: async () => {
				for (const path of shownPaths(t)) {
					const { rgba } = await picturePixels(await readFile(path));
					for (const value of rgba) colors.add(value);
				}
			},
		});
		t.api.asset = async () => ({ data: clear, mime: "image/png" });
		await t.run("rank", ["--rounds", "1"]);
		expect([...colors]).toEqual([255]);
	});

	for (const what of ["unreadable", "not downloaded"] as const) {
		test(`a picture ${what} makes a round without a vote`, async () => {
			const t = await free(["a"]);
			const asset = t.api.asset.bind(t.api);
			let calls = 0;
			t.api.asset = async (id) => {
				if (++calls > 1) return asset(id);
				if (what === "not downloaded") throw new Error("no such picture");
				return { data: new Uint8Array([1, 2, 3]), mime: "image/png" };
			};
			expect(await t.run("rank", ["--rounds", "2"])).toBe(EXIT.ok);
			const before = t.err.slice(
				0,
				t.err.findIndex((l) => l.startsWith("No vote")) + 1,
			);
			expect(before.join("\n")).toContain("No vote this round");
			const named = before.join("\n").match(/Fake (alpha|beta)/g) ?? [];
			expect(named).toHaveLength(what === "unreadable" ? 1 : 0);
			expect(t.prompts).toHaveLength(2);
			expect((await t.api.ranking()).comparisons).toBe(1);
			const [path] = shownPaths(t);
			expect(existsSync(dirname(dirname(path as string)))).toBe(false);
		});
	}

	test("rounds are one session; kind and prompt choose what is made", async () => {
		const t = await free(["a", "b"]);
		await t.run("rank", ["--rounds", "2", "--kind", "portrait"]);
		const made = await turns(t);
		expect(new Set(made.map((x) => x.sessionId)).size).toBe(1);
		expect(new Set(made.map((x) => x.prompt)).size).toBe(2);
		for (const { prompt } of made) {
			expect(DUEL_PROMPTS.portrait).toContain(prompt);
		}
		expect(made[0]?.jobs[0]?.params.aspectRatio).toBe("1:1");
		const u = await free(["a"]);
		await u.run("rank", ["--rounds", "1", "--prompt", "a fox in the snow"]);
		expect((await turns(u))[0]?.prompt).toBe("a fox in the snow");
	});

	test("--json prints only the final ranking", async () => {
		const t = await free(["a"]);
		expect(await t.run("rank", ["--rounds", "1", "--json"])).toBe(EXIT.ok);
		expect(t.json()).toEqual(await t.api.ranking({ media: "image" }));
		expect(t.prompts).toHaveLength(1);
	});
});

describe("what is refused, before anything is made", () => {
	for (const [args, said] of [
		[["--kind", "editing"], "cannot compare editing yet"],
		[["--kind", "cats"], "--kind takes one of"],
		[["--rounds", "0"], "--rounds takes"],
		[["--allow-paid"], "needs --max-spend"],
		[["--max-spend", "1"], "needs --allow-paid"],
		[["--allow-paid", "--max-spend", ""], "an amount in dollars"],
		[["--allow-paid", "--max-spend", "0"], "an amount in dollars"],
		[["--allow-paid", "--max-spend=-1"], "an amount in dollars"],
		[["--allow-paid", "--max-spend", "Infinity"], "an amount in dollars"],
		[["--allow-paid", "--max-spend", "0.001"], "too low for one round"],
		[[], "hatchlight catalog"],
		[["-m", "fake/alpha,fake/beta"], "pass --allow-paid"],
		[["-m", "fake/alpha", ...PAID], "two models or more"],
		[["-m", "fake/alpha,fake/alpha", ...PAID], "two models or more"],
		[["-m", "fake/alpha,nope", ...PAID], "Cannot use nope"],
		[["--prompt", " "], "--prompt is empty"],
		[["--kind", "text", "--prompt", "a fox"], "of the kind text"],
		[["a fox"], "--prompt"],
	] as [string[], string][]) {
		test(args.join(" ") || "one model or none", async () => {
			const t = await terminal({ typed: ["y", "a", "a", "a", "a", "a"] });
			const refused = t.run("rank", args);
			await expect(refused).rejects.toBeInstanceOf(UsageError);
			await expect(refused).rejects.toThrow(said);
			expect(await turns(t)).toEqual([]);
			expect(t.prompts).toEqual([]);
		});
	}

	test("without a terminal", async () => {
		const t = await terminal();
		const refused = t.run("rank", PAID);
		await expect(refused).rejects.toBeInstanceOf(UsageError);
		await expect(refused).rejects.toThrow("in a terminal");
		expect(await turns(t)).toEqual([]);
	});

	test("models that cannot make a picture from words", async () => {
		const t = await free(["a"], { fakes: ["a", "b", "video", "upscaler"] });
		see(t, (m) =>
			m.name === "Fake video"
				? { media: "video" }
				: m.name === "Fake upscaler"
					? { capabilities: { ...m.capabilities, upscale: 4 } }
					: {},
		);
		await expect(
			t.run("rank", ["-m", "fake/a", "-m", "fake/upscaler"]),
		).rejects.toThrow("only models that make pictures from words");
		await t.run("rank", ["--rounds", "1"]);
		expect((await turns(t))[0]?.jobs.map((j) => j.modelId).sort()).toEqual([
			"fake/a",
			"fake/b",
		]);
	});
});

describe("spending", () => {
	test("is confirmed first, with the estimate, and no makes nothing", async () => {
		for (const typed of [["n"], [""], []]) {
			const t = await terminal({ typed });
			expect(await t.run("rank", ["--rounds", "3", ...PAID])).toBe(EXIT.ok);
			expect(t.prompts).toEqual([
				"Spend up to $0.12 in all, trying failed rounds again included (limit $1)? [y/N] ",
			]);
			expect(t.err).toEqual(["Nothing was made."]);
			expect(await turns(t)).toEqual([]);
		}
	});

	test("a round that could pass the limit is not started", async () => {
		const t = await terminal({ typed: ["y", "a", "b", "a", "b"] });
		const args = ["--rounds", "4", "--allow-paid", "--max-spend", "0.05"];
		expect(await t.run("rank", args)).toBe(EXIT.ok);
		expect(t.prompts[0]).toContain("up to $0.05 in all");
		expect(await turns(t)).toHaveLength(2);
		expect(t.err).toContain("Stopped: another round could pass --max-spend.");
	});

	test("what was really spent counts, not only what was expected", async () => {
		const t = await terminal({ typed: ["y", "a", "b", "a"] });
		const session = t.api.session;
		t.api.session = async (id) => {
			const detail = await session(id);
			for (const turn of detail.turns) {
				for (const job of turn.jobs) if (job.costUsd) job.costUsd = 0.06;
			}
			return detail;
		};
		const args = ["--rounds", "3", "--allow-paid", "--max-spend", "0.8"];
		await t.run("rank", args);
		expect(t.prompts[0]).toContain("up to $0.12 in all");
		expect(await turns(t)).toHaveLength(1);
	});

	test("a paid job that failed or was stopped counts as expected", async () => {
		for (const status of ["failed", "canceled"]) {
			const t = await terminal({ typed: ["y"], fakes: ["a", "b"] });
			const session = t.api.session;
			t.api.session = async (id) => {
				const detail = await session(id);
				for (const turn of detail.turns) {
					for (const job of turn.jobs) {
						Object.assign(job, { status, assets: [], costUsd: null });
					}
				}
				return detail;
			};
			const args = ["--rounds", "5", "--allow-paid", "--max-spend", "0.02"];
			await t.run("rank", args);
			expect([status, (await turns(t)).length]).toEqual([status, 1]);
			expect(t.err).toContain("Stopped: another round could pass --max-spend.");
		}
	});

	test("the sum agreed to bounds whatever is compared in the end", async () => {
		for (let seed = 1; seed <= 6; seed++) {
			const typed = ["y", ...Array(6).fill("s")];
			const random = seeded(seed * 7919);
			const t = await terminal({ typed, random, fakes: ["a", "b", "c", "d"] });
			const price = { a: 0.01, b: 0.02, c: 0.1, d: 0.11 } as never;
			see(t, (m) => ({ pricing: { usdPerOutput: price[m.name.slice(5)] } }));
			t.provider.failures = [
				{ type: "failed", error: "x" },
				{ type: "failed", error: "x" },
			];
			await t.run("rank", [
				"--rounds",
				"3",
				"--allow-paid",
				"--max-spend",
				"9",
			]);
			const upTo = Number(t.prompts[0]?.match(/up to \$([\d.]+)/)?.[1]);
			const spent = t.provider.submitted.reduce(
				(sum, s) => sum + (price[s.model.slice(5)] as number),
				0,
			);
			expect(upTo).toBe(1.26);
			expect(spent).toBeLessThanOrEqual(upTo);
		}
	});

	test("more than was agreed to is not spent, though the limit is higher", async () => {
		const t = await terminal({ typed: ["y", "s", "s", "s"] });
		const session = t.api.session;
		t.api.session = async (id) => {
			const detail = await session(id);
			for (const turn of detail.turns) {
				// Dearer than the list says: half of what was agreed is gone.
				for (const job of turn.jobs) if (job.costUsd) job.costUsd = 0.03;
			}
			return detail;
		};
		await t.run("rank", ["--rounds", "3", "--allow-paid", "--max-spend", "9"]);
		expect(t.prompts[0]).toContain("up to $0.12");
		expect(await turns(t)).toHaveLength(2);
	});

	test("a sum is never said lower than it is", async () => {
		const t = await terminal({ typed: ["n"] });
		see(t, () => ({ pricing: { usdPerOutput: 0.007 } }));
		await t.run("rank", ["--rounds", "1", ...PAID]);
		expect(t.prompts[0]).toContain("Spend up to $0.03 in all");
	});

	test("pairs over the limit take no part, and cheaper ones go on", async () => {
		const t = await terminal({
			typed: ["y", "s", "s"],
			fakes: ["a", "b", "dear"],
		});
		see(t, (m) =>
			m.name === "Fake dear" ? { pricing: { usdPerOutput: 5 } } : {},
		);
		await t.run("rank", ["--rounds", "2", ...PAID]);
		expect(await turns(t)).toHaveLength(2);
		expect(t.provider.submitted.map((s) => s.model)).not.toContain("fake/dear");
		expect(t.prompts[0]).toContain("up to $0.08");
	});

	test("paid models take no part without --allow-paid", async () => {
		const t = await terminal({ typed: ["a"], fakes: ["a", "b", "paid"] });
		see(t, (m) =>
			m.name === "Fake paid" ? {} : { providerId: "local", pricing: {} },
		);
		await t.run("rank", ["--rounds", "1"]);
		expect(t.provider.submitted.map((s) => s.model).sort()).toEqual([
			"fake/a",
			"fake/b",
		]);
	});

	test("a model of unknown price takes no part, even when named", async () => {
		const typed = ["y", "a", "b", "a"];
		const t = await terminal({ typed, fakes: ["a", "b", "secret"] });
		see(t, (m) => (m.name === "Fake secret" ? { pricing: undefined } : {}));
		await t.run("rank", ["--rounds", "3", ...PAID]);
		expect(await turns(t)).toHaveLength(3);
		const used = t.provider.submitted.map((s) => s.model);
		expect(used).not.toContain("fake/secret");
		await expect(
			t.run("rank", ["-m", "fake/a,fake/secret", ...PAID]),
		).rejects.toThrow("does not say what it costs");
	});

	test("free models are not asked about", async () => {
		const t = await free(["a"]);
		await t.run("rank", ["--rounds", "1", ...PAID]);
		expect(t.prompts[0]).toStartWith("Which is better?");
	});

	test("a translation on the person's key is confirmed too", async () => {
		const t = await free(["n"]);
		await t.api.setSettings({ translateWith: "openai" });
		const args = ["--rounds", "1", "--prompt", "uma raposa na neve"];
		expect(await t.run("rank", args)).toBe(EXIT.ok);
		expect(t.prompts[0]).toContain("translated with openai");
		expect(await turns(t)).toEqual([]);
	});
});

describe("Ctrl+C", () => {
	for (const startedServer of [false, true]) {
		test(`stops the jobs, then ends (${startedServer ? "own" : "running"} server)`, async () => {
			const t = await free([], { startedServer });
			t.provider.gate = new Promise(() => {});
			const exits = process.listenerCount("exit");
			const running = t.run("rank", ["--rounds", "3"]);
			await until(() => t.provider.submitted.length === 2);
			t.interrupt();
			expect(await running).toBe(EXIT.interrupted);
			const made = await turns(t);
			expect(made).toHaveLength(1);
			expect(made[0]?.jobs.map((j) => j.status)).toEqual([
				"canceled",
				"canceled",
			]);
			expect(t.prompts).toEqual([]);
			expect(t.out).toEqual([]);
			expect(seen(t)).not.toMatch(/alpha|beta/);
			expect(process.listenerCount("exit")).toBe(exits);
		});
	}

	for (const what of ["createTurn", "session", "cancelJob", "asset"] as const) {
		test(`${what} never answering does not keep it from ending`, async () => {
			const t = await free([], { stopMs: 100 });
			if (what !== "asset") t.provider.gate = new Promise(() => {});
			let hung = false;
			const real = t.api[what].bind(t.api) as (id: string) => unknown;
			t.api[what] = (async (arg: string) => {
				if (what === "createTurn") await real(arg);
				hung = true;
				return new Promise(() => {});
			}) as never;
			const running = t.run("rank", ["--rounds", "1"]);
			await until(() =>
				what === "cancelJob" ? t.provider.submitted.length === 2 : hung,
			);
			const at = Date.now();
			t.interrupt();
			expect(await running).toBe(EXIT.interrupted);
			expect(Date.now() - at).toBeLessThan(2000);
			const said = t.err.filter((l) => l.startsWith("Could not confirm"));
			// With its pictures made, nothing is left to stop.
			expect(said).toHaveLength(what === "asset" ? 0 : 1);
			const exits = process.listeners("exit");
			expect(exits.some((l) => l.name === "drop")).toBe(false);
			t.api[what] = real as never;
			for (const { jobs } of await turns(t)) {
				for (const job of jobs) await t.runtime.engine.cancel(job.id);
			}
		});
	}

	test("what cannot be stopped is said, and the folder removed", async () => {
		const t = await free([], { stopMs: 100 });
		t.provider.gate = new Promise(() => {});
		const { engine } = t.runtime;
		const cancel = engine.cancel.bind(engine);
		engine.cancel = async () => {};
		const running = t.run("rank", ["--rounds", "1"]);
		await until(() => t.provider.submitted.length === 2);
		t.interrupt();
		expect(await running).toBe(EXIT.interrupted);
		const [session] = await t.sessions();
		expect(t.err).toContain(
			`Could not confirm that what was being made was stopped. See: hatchlight status ${session?.id}`,
		);
		for (const { jobs } of await turns(t)) {
			for (const job of jobs) await cancel(job.id);
		}
	});

	test("asks to stop every job at once, whatever it waits for", async () => {
		const t = await free([], { stopMs: 100 });
		t.provider.gate = new Promise(() => {});
		const session = t.api.session;
		let hung = false;
		t.api.session = async () => {
			hung = true;
			return new Promise(() => {});
		};
		const cancel = t.api.cancelJob;
		const asked: string[] = [];
		t.api.cancelJob = async (id) => {
			asked.push(id);
			// The first answer never comes, and the second job is not left.
			if (asked.length === 1) await new Promise(() => {});
		};
		const running = t.run("rank", ["--rounds", "1"]);
		await until(() => hung && t.provider.submitted.length === 2);
		t.interrupt();
		expect(new Set(asked).size).toBe(2);
		expect(await running).toBe(EXIT.interrupted);
		t.api.session = session;
		for (const id of new Set(asked)) await cancel(id);
	});

	test("asks to stop what was asked for as Ctrl+C came", async () => {
		const t = await free([], { stopMs: 100 });
		t.provider.gate = new Promise(() => {});
		const { createTurn, session, cancelJob } = t.api;
		t.api.createTurn = async (input) => {
			const made = await createTurn(input);
			t.interrupt();
			return made;
		};
		t.api.session = () => new Promise(() => {});
		const asked: string[] = [];
		t.api.cancelJob = async (id) => {
			asked.push(id);
			await cancelJob(id);
		};
		expect(await t.run("rank", ["--rounds", "1"])).toBe(EXIT.interrupted);
		expect(new Set(asked).size).toBe(2);
		t.api.session = session;
		await until(() => t.runtime.engine.unfinished() === 0);
	});

	test("a job that missed being stopped is stopped again", async () => {
		const t = await free([]);
		t.provider.gate = new Promise(() => {});
		const cancel = t.api.cancelJob;
		let missed = 0;
		t.api.cancelJob = async (id) => {
			if (++missed > 2) await cancel(id);
		};
		const running = t.run("rank", ["--rounds", "1"]);
		await until(() => t.provider.submitted.length === 2);
		t.interrupt();
		expect(await running).toBe(EXIT.interrupted);
		expect(t.runtime.engine.unfinished()).toBe(0);
	});

	test("at the vote, ends without one, and the pictures stay", async () => {
		const t = await free(["a"], { onPrompt: () => t.interrupt() });
		expect(await t.run("rank", ["--rounds", "3"])).toBe(EXIT.interrupted);
		expect((await t.api.ranking()).comparisons).toBe(0);
		expect(await t.api.gallery({})).toHaveLength(2);
		expect(existsSync(dirname(dirname(shownPaths(t)[0] as string)))).toBe(
			false,
		);
		expect(t.out).toEqual([]);
	});

	test("as the last vote is kept, ends without the ranking", async () => {
		const t = await free(["a"]);
		const pick = t.api.pick;
		t.api.pick = async (...given) => {
			await pick(...given);
			t.interrupt();
		};
		expect(await t.run("rank", ["--rounds", "1"])).toBe(EXIT.interrupted);
		expect(t.out).toEqual([]);
		expect((await t.api.ranking()).comparisons).toBe(1);
	});

	test("when asked to spend, makes nothing", async () => {
		const t = await terminal({ typed: ["y"], onPrompt: () => t.interrupt() });
		expect(await t.run("rank", PAID)).toBe(EXIT.interrupted);
		expect(await turns(t)).toEqual([]);
	});

	test("ending the program at once still removes the pictures", async () => {
		const t = await free(["a"], {
			onPrompt: () => {
				const [path] = shownPaths(t);
				expect(existsSync(path as string)).toBe(true);
				// What a second Ctrl+C runs before the program is gone.
				(process.listeners("exit").at(-1) as () => void)();
				expect(existsSync(dirname(dirname(path as string)))).toBe(false);
			},
		});
		await t.run("rank", ["--rounds", "1"]);
	});

	test("is taken once, so the command can stop the jobs", () => {
		expect(COMMANDS.rank?.interruptible).toBe("once");
	});
});

describe("an error", () => {
	test("while waiting stops the jobs", async () => {
		const t = await free([]);
		t.provider.gate = new Promise(() => {});
		const session = t.api.session;
		let failed = false;
		t.api.session = async (id) => {
			if (failed) return session(id);
			await until(() => t.provider.submitted.length === 2);
			failed = true;
			throw new Error("lost touch");
		};
		await expect(t.run("rank", ["--rounds", "1"])).rejects.toThrow(
			"lost touch",
		);
		expect((await turns(t))[0]?.jobs.map((j) => j.status)).toEqual([
			"canceled",
			"canceled",
		]);
	});

	test("while waiting ends in time when nothing can be stopped", async () => {
		const t = await free([], { stopMs: 100 });
		t.provider.gate = new Promise(() => {});
		const { engine } = t.runtime;
		const cancel = engine.cancel.bind(engine);
		engine.cancel = async () => {};
		const session = t.api.session;
		let failed = false;
		t.api.session = async (id) => {
			if (failed) return session(id);
			failed = true;
			throw new Error("lost touch");
		};
		await expect(t.run("rank", ["--rounds", "1"])).rejects.toThrow(
			"lost touch",
		);
		expect(t.err.join()).toContain("Could not confirm");
		for (const { jobs } of await turns(t)) {
			for (const job of jobs) await cancel(job.id);
		}
	});

	test("refusing a round leaves nothing to stop", async () => {
		const t = await free([]);
		t.api.createTurn = async () => {
			throw new ServerError("no", 400, null);
		};
		await expect(t.run("rank", ["--rounds", "1"])).rejects.toThrow("no");
		expect(t.err.join()).not.toContain("Could not confirm");
	});

	test("losing the answer to a round leaves what may be running", async () => {
		const t = await free([]);
		t.api.createTurn = async () => {
			throw new TypeError("fetch failed");
		};
		await expect(t.run("rank", ["--rounds", "1"])).rejects.toThrow("fetch");
		expect(t.err.join()).toContain("Look in the app.");
	});

	test("once all is made, nothing more is asked of the jobs", async () => {
		const t = await free(["a"]);
		const session = t.api.session;
		let made = false;
		t.api.session = async (id) => {
			if (made) throw new Error("not needed");
			const detail = await session(id);
			made = detail.turns.every((turn) =>
				turn.jobs.every((j) => j.status === "succeeded"),
			);
			return detail;
		};
		expect(await t.run("rank", ["--rounds", "1"])).toBe(EXIT.ok);
		expect(t.err.join()).not.toContain("Could not confirm");
	});

	test("in the vote removes the pictures, and tells no name", async () => {
		const t = await free(["a"]);
		t.api.pick = async () => {
			throw new Error("not kept");
		};
		await expect(t.run("rank", ["--rounds", "1"])).rejects.toThrow("not kept");
		expect(existsSync(dirname(dirname(shownPaths(t)[0] as string)))).toBe(
			false,
		);
		expect(seen(t)).not.toMatch(/alpha|beta/);
	});
});

test("an id a server made up is not put in a command to paste", async () => {
	const t = await free([], { accounts: true });
	t.api.createTurn = (async () => ({
		session: { id: "ses_1; touch x" },
		turn: { id: "trn_1", jobs: [{ id: "job_1", status: "running" }] },
	})) as never;
	t.api.session = async () => {
		throw new Error("gone");
	};
	await t.run("rank", ["--rounds", "1"]).catch(() => {});
	expect(t.err.join("\n")).toContain("See: hatchlight status <id>");
});

describe("the preference offered at the end", () => {
	/** A round, after which the ranking says this. */
	async function ranked(
		typed: string[],
		rows: object[],
		args: string[] = [],
		accounts = false,
	) {
		const t = await terminal({ typed, accounts });
		await t.runtime.models.install("tiny");
		await t.runtime.models.idle();
		const ranking = t.api.ranking;
		t.api.ranking = async (query) => {
			// No answer to what is asked after it.
			t.typeAhead("y");
			return { ...(await ranking(query)), models: rows as never };
		};
		const all = ["--rounds", "1", "-m", "fake/alpha,fake/beta", ...PAID];
		expect(await t.run("rank", [...all, ...args])).toBe(EXIT.ok);
		return t;
	}
	const row = (modelId: string, more = {}) => ({
		modelId,
		name: modelId,
		comparisons: 6,
		wins: 4,
		winRate: 0.6,
		few: false,
		msPerOutput: null,
		usdPerOutput: 0,
		...more,
	});
	const preferred = async (t: Terminal) =>
		(await t.api.settings()).preferredModels;

	test("sets the clear winner for the kind, when it is local", async () => {
		const t = await ranked(["y", "a", "y"], [row("local/tiny")]);
		expect(t.prompts[2]).toContain("Use Tiny for any prompt");
		expect(await preferred(t)).toEqual({ any: "local/tiny" });
		const u = await ranked(
			["y", "a", "y"],
			[row("local/tiny")],
			["--kind", "photo"],
		);
		expect(u.prompts[2]).toContain("for photo prompts");
		expect(await preferred(u)).toEqual({ photo: "local/tiny" });
	});

	test("sets nothing when declined", async () => {
		const t = await ranked(["y", "a", ""], [row("local/tiny")]);
		expect(t.prompts).toHaveLength(3);
		expect(await preferred(t)).toEqual({});
	});

	for (const [why, rows] of [
		["few comparisons", [row("local/tiny", { few: true })]],
		["under half won", [row("local/tiny", { winRate: 0.4 })]],
		["the winner is paid", [row("fake/alpha"), row("local/tiny")]],
	] as [string, object[]][]) {
		test(`is not offered: ${why}`, async () => {
			const t = await ranked(["y", "a", "y"], rows);
			expect(t.prompts).toHaveLength(2);
			expect(await preferred(t)).toEqual({});
		});
	}

	test("is not offered on a server with accounts, where no token may set it", async () => {
		const t = await ranked(["y", "a", "y"], [row("local/tiny")], [], true);
		expect(t.prompts).toHaveLength(2);
		expect(await preferred(t)).toEqual({});
	});

	test("is not offered without a vote, or with --json", async () => {
		const t = await ranked(["y", "s", "y"], [row("local/tiny")]);
		expect(t.prompts).toHaveLength(2);
		const u = await ranked(["y", "a", "y"], [row("local/tiny")], ["--json"]);
		expect(u.prompts).toHaveLength(2);
	});
});

test("the ranking says picks can be made here too", async () => {
	const t = await terminal();
	await t.run("ranking");
	expect(t.err.join()).toContain("hatchlight rank");
	expect(COMMANDS.ranking?.usage).toContain("hatchlight rank");
});

test("without a title a session is called by its prompt", async () => {
	const t = await terminal();
	const input = { prompt: "a fox", modelIds: ["fake/alpha"] };
	const { session } = await t.api.createTurn(input);
	expect(session.title).toBe("a fox");
	await expect(
		t.api.createTurn({ ...input, sessionTitle: 3 as never }),
	).rejects.toThrow("sessionTitle must be a string");
});
