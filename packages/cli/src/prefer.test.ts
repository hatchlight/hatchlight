import { afterEach, describe, expect, test } from "bun:test";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { LocalModelSpec, ModelSpec } from "@hatchlight/core";
import { picture, safetensors } from "@hatchlight/core/testing";
import { EXIT, UsageError } from "./commands";
import { cleanups, TINY, terminal } from "./testing";

afterEach(async () => {
	for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

/** Each model's weights are its own: shared files stay when one is deleted. */
const weights = (id: string) => new TextEncoder().encode(`weights of ${id}`);
const like = (id: string, more: Partial<LocalModelSpec> = {}) => ({
	...TINY,
	id,
	name: `The ${id}`,
	variants: TINY.variants.map((v) => ({
		...v,
		files: v.files.map((f) => ({
			...f,
			name: `${id}.safetensors`,
			url: `https://models.example/${id}.safetensors`,
			size: weights(id).byteLength,
			sha256: new Bun.CryptoHasher("sha256").update(weights(id)).digest("hex"),
		})),
	})),
	...more,
});
const fetch = async (url: string) => {
	const id = url.match(/([^/]+)\.safetensors$/)?.[1];
	return id ? new Response(weights(id)) : null;
};

/** A terminal with these models installed, and one more in the catalog. */
async function installed(ids: string[], piped?: string) {
	const t = await terminal({
		piped,
		fetch,
		localModels: [
			...ids.map((id) =>
				like(
					id,
					id === "upscaler"
						? { defaults: { ...TINY.defaults, upscale: 4 } }
						: {},
				),
			),
			like("other"),
		],
	});
	for (const id of ids) await t.run("install", [id]);
	return t;
}

/** Deletes a model, and waits until it is no longer offered. */
async function uninstall(t: Awaited<ReturnType<typeof installed>>, id: string) {
	await t.run("uninstall", [id]);
	for (let i = 0; i < 200; i++) {
		if (!(await t.api.models()).some((m) => m.id === `local/${id}`)) return;
		await Bun.sleep(5);
	}
	throw new Error(`${id} is still offered`);
}

describe("prefer", () => {
	test("lists, sets and clears, for any prompt or a kind", async () => {
		const t = await installed(["a", "b"]);
		expect(await t.run("prefer")).toBe(EXIT.ok);
		expect(t.out).toEqual([]);
		expect(t.err.join()).toContain("No model is preferred");

		expect(await t.run("prefer", ["a"])).toBe(EXIT.ok);
		expect(t.err).toEqual(["Preferred for any: local/a"]);
		await t.run("prefer", ["local/b", "--kind", "portrait"]);
		expect(t.err).toEqual(["Preferred for portrait: local/b"]);
		await t.run("prefer", ["b", "--kind", "text", "--json"]);
		const all = { any: "local/a", portrait: "local/b", text: "local/b" };
		expect(t.json()).toEqual(all);
		await t.run("prefer", ["--json"]);
		expect(t.json()).toEqual(all);
		await uninstall(t, "b");
		await t.run("prefer");
		expect(t.out).toEqual([
			"portrait  local/b  not installed: not used",
			"text      local/b  not installed: not used",
			"any       local/a  The a",
		]);

		await t.run("prefer", ["--clear", "--kind", "portrait"]);
		expect(t.err).toEqual(["No model is preferred for portrait now."]);
		await t.run("prefer", ["--clear", "--kind", "any", "--json"]);
		expect(t.json()).toEqual({ text: "local/b" });
		await t.run("prefer", ["--clear"]);
		expect(t.err).toEqual(["No model is preferred now."]);
		await t.run("prefer", ["--json"]);
		expect(t.json()).toEqual({});
	});

	test("refuses what cannot be preferred, and arguments that do not fit", async () => {
		const t = await installed(["a", "upscaler"]);
		for (const [args, said] of [
			[["fake/alpha"], "never spends"],
			[["upscaler"], "only models that make pictures"],
			[["other"], "hatchlight install other"],
			[["nope"], "No model nope"],
			[["a", "--kind", "cats"], "--kind takes one of"],
			[["--kind", "text"], "Give a model or --clear"],
			[["a", "--clear"], "not both"],
			[["a", "upscaler"], "Give one model"],
			[["a", "--kind", "__proto__"], "--kind takes one of"],
		] as [string[], string][]) {
			const refused = t.run("prefer", args);
			await expect(refused).rejects.toBeInstanceOf(UsageError);
			await expect(refused).rejects.toThrow(said);
		}
		expect((await t.api.settings()).preferredModels).toEqual({});
	});
});

test("a server from before preferences is not said to keep one", async () => {
	const t = await installed(["a"]);
	// It answers with the choices it knows, as if all went well.
	t.api.setSettings = async () => ({ blindPicks: false }) as never;
	for (const args of [
		["a"],
		["a", "--json"],
		["a", "--kind", "text"],
		["--clear"],
		["--clear", "--json"],
		["--clear", "--kind", "text"],
	]) {
		await expect(t.run("prefer", args)).rejects.toThrow("Update Hatchlight");
		expect([...t.out, ...t.err]).toEqual([]);
	}
});

test("a character is made with a model that can use it, not refused", async () => {
	const t = await terminal({
		fetch,
		localModels: [
			like("best", {
				profile: {
					family: "best",
					name: "Best",
					author: "Example",
					quality: 3,
					speed: 3,
					text: false,
					bestFor: [],
				},
				defaults: { ...TINY.defaults, references: { as: "init", max: 1 } },
			}),
			like("follows", {
				defaults: { ...TINY.defaults, references: { as: "ref", max: 2 } },
			}),
		],
	});
	for (const id of ["best", "follows"]) await t.run("install", [id]);
	await writeFile(join(t.dir, "rex.png"), picture(32, 32));
	await t.run("library", ["add", "character", "Rex", "-r", "rex.png"]);
	const made = async () => {
		await t.run("generate", ["Rex asleep", "--character", "Rex", "--json"]);
		return t.json().jobs[0].modelId;
	};
	expect(await made()).toBe("local/follows");
	await t.run("prefer", ["best"]);
	expect(await made()).toBe("local/follows");
	const ranking = t.api.ranking;
	await t.run("prefer", ["--clear"]);
	t.api.ranking = async (query) => ({
		...(await ranking(query)),
		models: [{ modelId: "local/best", few: false, winRate: 1 } as never],
	});
	expect(await made()).toBe("local/follows");
	await uninstall(t, "follows");
	// Nothing left can: the server says so, clearly.
	await expect(made()).rejects.toMatchObject({ code: "characterNotUsable" });
});

/** Installs models without the command, which looks once a second. */
async function install(
	t: Awaited<ReturnType<typeof terminal>>,
	...ids: string[]
) {
	for (const id of ids) await t.runtime.models.install(id);
	await t.runtime.models.idle();
	for (let i = 0; i < 200; i++) {
		const offered = (await t.api.models()).map((m) => m.id);
		if (ids.every((id) => offered.includes(`local/${id}`))) return;
		await Bun.sleep(5);
	}
	throw new Error("not offered");
}

test("a character's LoRA decides the model that can draw it", async () => {
	const profile = (quality: 1 | 3) => ({
		family: `q${quality}`,
		name: "Q",
		author: "Example",
		quality,
		speed: 1 as const,
		text: false,
		bestFor: [],
	});
	const t = await terminal({
		fetch,
		piped: "Rex asleep\nRex awake\n",
		localModels: [
			like("best", { profile: profile(3), loraBase: "flux" }),
			like("sdxl", { profile: profile(1), loraBase: "sdxl" }),
			like("sdxl2", { profile: profile(1), loraBase: "sdxl" }),
			like("follows", {
				profile: profile(1),
				defaults: { ...TINY.defaults, references: { as: "ref", max: 2 } },
			}),
		],
	});
	await install(t, "best", "sdxl", "sdxl2");
	await writeFile(
		join(t.dir, "rexy.safetensors"),
		safetensors(["lora_unet_input_blocks_4_1_proj_in.alpha"], {}),
	);
	await t.run("loras", ["add", "rexy.safetensors"]);
	await writeFile(join(t.dir, "rex.png"), picture(32, 32));
	const add = (...args: string[]) =>
		t.run("library", ["add", "character", ...args, "--lora", "rexy"]);
	await add("Rex", "-r", "rex.png");
	await add("Bare");
	const made = async (...args: string[]) => {
		await t.run("generate", ["asleep", "--json", ...args]);
		return t.json().jobs[0].modelId;
	};
	for (const name of ["Rex", "Bare"]) {
		expect(await made("--character", name)).toBe("local/sdxl");
	}
	await t.run("prefer", ["sdxl2"]);
	expect(await made("--character", "Rex")).toBe("local/sdxl2");
	// It can use the character: the one that follows pictures does not win.
	await install(t, "follows");
	expect(await made("--character", "Rex")).toBe("local/sdxl2");
	await t.run("prefer", ["best"]);
	expect(await made("--character", "Rex")).toBe("local/follows");
	expect(await made("--character", "Bare")).toBe("local/sdxl");

	// The LoRAs are read once for a batch, and a failure is for all of it.
	const { loras } = t.api;
	let reads = 0;
	t.api.loras = () => {
		reads++;
		return loras();
	};
	const batch = ["--batch", "-", "--json", "--character", "Bare"];
	await t.run("generate", batch);
	expect(reads).toBe(1);
	t.api.loras = async () => {
		if (reads++ === 1) throw new Error("not now");
		return loras();
	};
	// None known to fit, the server refuses what was preferred.
	await expect(t.run("generate", batch)).rejects.toMatchObject({
		code: "characterNotUsable",
	});
	expect(reads).toBe(2);
});

describe("generate without a model", () => {
	/** What each job was made with; their engine is fake, so they fail. */
	const madeWith = (t: Awaited<ReturnType<typeof installed>>) =>
		t.out.map(
			(line) =>
				(JSON.parse(line) as { jobs: { modelId: string }[] }).jobs[0]?.modelId,
		);

	test("uses the preferred one for the prompt, unless one is named", async () => {
		const t = await installed(["a", "b"]);
		const made = async (...args: string[]) => {
			await t.run("generate", [...args, "--json"]);
			return t.json().jobs[0].modelId;
		};
		expect(await made("a fox")).toBe("local/a");
		await t.run("prefer", ["b", "--kind", "portrait"]);
		expect(await made("a portrait")).toBe("local/b");
		expect(await made("a fox")).toBe("local/a");
		expect(await made("a portrait", "-m", "local/a")).toBe("local/a");
		await t.api.addToLibrary({
			kind: "style",
			name: "Ink",
			prompt: "ink",
			modelId: "local/a",
		});
		expect(await made("a portrait", "--style", "Ink")).toBe("local/a");
		// Deleted, it is passed over.
		await uninstall(t, "b");
		expect(await made("a portrait")).toBe("local/a");
	});

	test("the ranking decides after preferences", async () => {
		const t = await installed(["a", "b"]);
		const ranking = t.api.ranking;
		t.api.ranking = async (query) => ({
			...(await ranking(query)),
			models: [
				{
					modelId: "local/b",
					name: "b",
					media: "image",
					comparisons: 9,
					wins: 9,
					winRate: 1,
					score: 0.7,
					few: false,
					msPerOutput: null,
					usdPerOutput: 0,
					exampleAssetId: null,
				},
			],
		});
		const made = async () => {
			await t.run("generate", ["a fox", "--json"]);
			return t.json().jobs[0].modelId;
		};
		expect(await made()).toBe("local/b");
		await t.run("prefer", ["a"]);
		expect(await made()).toBe("local/a");
		// Neither being read stops a generation.
		const broken = async () => {
			throw new Error("not now");
		};
		t.api.settings = broken;
		t.api.ranking = broken;
		expect(await made()).toBe("local/a");
	});

	test("each prompt of a batch gets its own", async () => {
		const t = await installed(
			["a", "b", "c"],
			"a portrait\na fox\na beach at sunset\n",
		);
		await t.run("prefer", ["b", "--kind", "portrait"]);
		await t.run("prefer", ["c", "--kind", "landscape"]);
		await t.run("generate", ["--batch", "-", "--json"]);
		expect(madeWith(t)).toEqual(["local/b", "local/a", "local/c"]);
	});

	test("a batch decides every prompt from the same data, read once", async () => {
		const t = await installed(["a", "b"], "a fox\na cat\na portrait\na dog\n");
		const favourite = { modelId: "local/b", few: false, winRate: 1 } as never;
		const { ranking, settings } = t.api;
		const asked: string[] = [];
		// The favourite is known to the first read only.
		t.api.ranking = async (query) => {
			asked.push(query?.kind ?? "all");
			return {
				...(await ranking(query)),
				models:
					!query?.kind && asked.filter((q) => q === "all").length === 1
						? [favourite]
						: [],
			};
		};
		let reads = 0;
		t.api.settings = () => {
			reads++;
			return settings();
		};
		await t.run("generate", ["--batch", "-", "--json"]);
		expect(madeWith(t)).toEqual(Array(4).fill("local/b"));
		expect(asked).toEqual(["all", "portrait"]);
		expect(reads).toBe(1);
		// Only within a command: the next reads again.
		await t.run("generate", ["--batch", "-", "--json"]);
		expect(reads).toBe(2);
		expect(madeWith(t)).toEqual(Array(4).fill("local/a"));
	});

	test("a read that fails is passed over the same way for all of a batch", async () => {
		const t = await installed(["a", "b"], "a fox\na cat\n");
		await t.run("prefer", ["b"]);
		const { settings, ranking } = t.api;
		let failed = false;
		t.api.settings = async () => {
			if (failed) return settings();
			failed = true;
			throw new Error("not now");
		};
		await t.run("generate", ["--batch", "-", "--json"]);
		expect(madeWith(t)).toEqual(["local/a", "local/a"]);

		await t.run("prefer", ["--clear"]);
		let calls = 0;
		t.api.ranking = async (query) => {
			if (++calls === 1) throw new Error("not now");
			return {
				...(await ranking(query)),
				models: [{ modelId: "local/b", few: false, winRate: 1 } as never],
			};
		};
		await t.run("generate", ["--batch", "-", "--json"]);
		expect(madeWith(t)).toEqual(["local/a", "local/a"]);
		expect(calls).toBe(1);
	});

	test("nothing of a batch is made until every prompt has a model", async () => {
		const t = await installed(["a"], "a portrait\na fox\n");
		const order: string[] = [];
		const { settings, createTurn } = t.api;
		t.api.settings = () => {
			order.push("choose");
			return settings();
		};
		t.api.createTurn = (input) => {
			order.push("make");
			return createTurn(input);
		};
		await t.run("generate", ["--batch", "-", "--json"]);
		expect(order).toEqual(["choose", "make", "make"]);

		order.length = 0;
		t.api.models = async (): Promise<ModelSpec[]> => [];
		await expect(t.run("generate", ["--batch", "-", "--json"])).rejects.toThrow(
			"No local model is installed",
		);
		expect(order).not.toContain("make");
	});
});
