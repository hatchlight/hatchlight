import { afterEach, expect, test } from "bun:test";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { crc32, deflateSync } from "node:zlib";
import {
	FakeProvider,
	type ModelSpec,
	nearestRatio,
	ValidationError,
} from "@hatchlight/core";
import { picture, safetensors } from "@hatchlight/core/testing";
import { samplerOf } from "./image-api";
import { createApp, createRuntime } from "./index";
import { maskPixels } from "./masks";

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
	for (const cleanup of cleanups.splice(0)) await cleanup();
});

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const isPng = (base64: string) => {
	const bytes = Buffer.from(base64, "base64");
	return PNG_SIGNATURE.every((byte, i) => bytes[i] === byte);
};

/**
 * A fake whose first model is like a local SDXL model: it takes SDXL
 * LoRAs and a negative prompt, and its sampling can be set. The second is
 * like FLUX schnell: distilled, with no negative prompt.
 */
class LoraProvider extends FakeProvider {
	override listModels(): ModelSpec[] {
		return super.listModels().map((m, i) => ({
			...m,
			capabilities: {
				...m.capabilities,
				...(i === 0
					? {
							loraBase: "sdxl" as const,
							negativePrompt: true,
							sampling: {
								steps: 30,
								maxSteps: 60,
								cfgScale: 7,
								maxCfgScale: 14,
								samplers: true,
							},
						}
					: {
							sampling: {
								steps: 4,
								maxSteps: 8,
								cfgScale: 1,
								maxCfgScale: 1,
								samplers: false,
							},
						}),
			},
		}));
	}
}

/** An RGBA PNG whose left half is transparent: OpenAI's mask for "redraw this". */
function halfTransparent(width: number, height: number): Uint8Array {
	const chunk = (type: string, data: Uint8Array) => {
		const out = new Uint8Array(12 + data.byteLength);
		const view = new DataView(out.buffer);
		view.setUint32(0, data.byteLength);
		out.set(new TextEncoder().encode(type), 4);
		out.set(data, 8);
		view.setUint32(
			8 + data.byteLength,
			crc32(out.subarray(4, 8 + data.length)),
		);
		return out;
	};
	const header = new Uint8Array(13);
	new DataView(header.buffer).setUint32(0, width);
	new DataView(header.buffer).setUint32(4, height);
	header[8] = 8;
	header[9] = 6;
	const row = 1 + width * 4;
	const rows = new Uint8Array(row * height);
	for (let y = 0; y < height; y++) {
		for (let x = 0; x < width; x++) {
			rows.set([200, 200, 200, x < width / 2 ? 0 : 255], y * row + 1 + x * 4);
		}
	}
	return new Uint8Array(
		Buffer.concat([
			Buffer.from(PNG_SIGNATURE),
			chunk("IHDR", header),
			chunk("IDAT", deflateSync(rows)),
			chunk("IEND", new Uint8Array()),
		]),
	);
}

async function setup() {
	const root = await mkdtemp(join(tmpdir(), "hatchlight-image-api-"));
	const fake = new LoraProvider();
	const paid = new FakeProvider("paid");
	paid.requiresKey = true;
	const runtime = await createRuntime({
		dataDir: root,
		providers: [fake, paid],
		localModels: [],
		engines: [],
		hardware: async () => ({
			os: "linux",
			arch: "x64",
			wsl: false,
			memoryBytes: 8 * 1024 ** 3,
			gpus: [],
		}),
		checkEngine: async () => null,
		fetch: async () => new Response("not here", { status: 404 }),
	});
	cleanups.push(async () => {
		await runtime.engine.idle();
		runtime.close();
		await rm(root, { recursive: true });
	});
	await runtime.start();
	const app = createApp(runtime);
	const call = (path: string, init?: RequestInit) =>
		app.request(`http://localhost:4096${path}`, init);
	/** As programs send it: JSON, and no Origin. */
	const post = (
		path: string,
		body: unknown,
		headers: Record<string, string> = {},
	) =>
		call(path, {
			method: "POST",
			headers: { "content-type": "application/json", ...headers },
			body: typeof body === "string" ? body : JSON.stringify(body),
		});
	return { app, call, post, runtime, fake, paid, root };
}

test("an OpenAI client makes pictures, as PNG, in a session for its app", async () => {
	const { call, post, fake } = await setup();
	const made = await post(
		"/v1/images/generations",
		{ prompt: "a red fox", n: 3, size: "1792x1024", model: "dall-e-3" },
		{ "user-agent": "OpenAI/Python 1.40.0" },
	);
	expect(made.status).toBe(200);
	const body = (await made.json()) as {
		created: number;
		data: { b64_json: string }[];
	};
	expect(body.data).toHaveLength(3);
	expect(body.data.every((d) => isPng(d.b64_json))).toBe(true);
	expect(body.created).toBeGreaterThan(0);
	// An unknown model is the best free one; the size, its nearest ratio;
	// two at a time, as the model makes them.
	expect(fake.submitted.map((s) => [s.model, s.aspectRatio, s.count])).toEqual([
		["fake/alpha", "16:9", 2],
		["fake/alpha", "16:9", 1],
	]);

	await post(
		"/v1/images/generations",
		{ prompt: "a blue fox" },
		{ "user-agent": "OpenAI/Python 1.40.0" },
	);
	await post("/v1/images/generations", { prompt: "a green fox" });
	const sessions = (await (await call("/api/sessions")).json()) as {
		title: string;
	}[];
	expect(sessions.map((s) => s.title).sort()).toEqual([
		"Image API",
		"Image API: OpenAI",
	]);
	const gallery = (await (
		await call("/api/gallery?query=fox")
	).json()) as unknown[];
	expect(gallery).toHaveLength(5);
});

test("a URL can be asked for instead, and models are named loosely", async () => {
	const { call, post, fake } = await setup();
	const made = await post("/v1/images/generations", {
		prompt: "a cat",
		model: "beta",
		response_format: "url",
	});
	const { data } = (await made.json()) as { data: { url: string }[] };
	const url = new URL(data[0]?.url ?? "");
	expect(url.origin).toBe("http://localhost:4096");
	expect((await call(url.pathname)).status).toBe(200);
	expect(fake.submitted.map((s) => s.model)).toEqual(["fake/beta"]);

	const models = (await (await call("/v1/models")).json()) as {
		object: string;
		data: { id: string; object: string; owned_by: string }[];
	};
	expect(models.object).toBe("list");
	// Paid models are off for other apps.
	expect(models.data.map((m) => m.id)).toEqual(["fake/alpha", "fake/beta"]);
	expect(models.data[0]).toMatchObject({ object: "model", owned_by: "fake" });
});

test("errors come in OpenAI's shape", async () => {
	const { call, post } = await setup();
	const many = await post("/v1/images/generations", { prompt: "x", n: 9 });
	expect(many.status).toBe(400);
	expect(await many.json()).toEqual({
		error: {
			message: "n must be a whole number from 1 to 8",
			type: "invalid_request_error",
			param: null,
			code: null,
		},
	});
	const broken = await post("/v1/images/generations", "{not json");
	expect(broken.status).toBe(400);
	expect(
		((await broken.json()) as { error: { message: string } }).error,
	).toBeDefined();
	for (const body of [
		{ prompt: "" },
		{ prompt: "x", size: "big" },
		{ prompt: "x", response_format: "gif" },
	]) {
		expect((await post("/v1/images/generations", body)).status).toBe(400);
	}
	const missing = await call("/v1/audio/speech", { method: "POST" });
	expect(missing.status).toBe(404);
	expect(
		((await missing.json()) as { error: { type: string } }).error.type,
	).toBe("invalid_request_error");
	// AUTOMATIC1111's clients read `detail`.
	const a1111 = await post("/sdapi/v1/txt2img", { prompt: "x", batch_size: 9 });
	expect(a1111.status).toBe(400);
	expect(await a1111.json()).toMatchObject({
		detail: "batch_size must be a whole number from 1 to 8",
	});
});

test("an edit uploads the pictures and turns OpenAI's mask into Hatchlight's", async () => {
	const { call, fake } = await setup();
	const form = new FormData();
	form.append(
		"image",
		new Blob([picture(8, 4)], { type: "image/png" }),
		"a.png",
	);
	form.append(
		"mask",
		new Blob([halfTransparent(8, 4)], { type: "image/png" }),
		"mask.png",
	);
	form.append("prompt", "a hat");
	form.append("n", "1");
	const made = await call("/v1/images/edits", { method: "POST", body: form });
	expect(made.status).toBe(200);
	const { data } = (await made.json()) as { data: { b64_json: string }[] };
	expect(data).toHaveLength(1);
	// The model that takes a picture and a mask.
	const [sent] = fake.submitted;
	expect(sent?.model).toBe("fake/alpha");
	const mask = await maskPixels(sent?.mask ?? new Uint8Array());
	expect([mask.width, mask.height]).toEqual([8, 4]);
	// Transparent (left) is redrawn: white.
	expect(mask.white.slice(0, 8)).toEqual([
		true,
		true,
		true,
		true,
		false,
		false,
		false,
		false,
	]);

	const none = await call("/v1/images/edits", {
		method: "POST",
		body: (() => {
			const f = new FormData();
			f.append("prompt", "x");
			return f;
		})(),
	});
	expect(none.status).toBe(400);
});

test("other apps name a character or style from the library with tags", async () => {
	const { post, fake, runtime } = await setup();
	await runtime.service.saveLibraryEntry(
		{ userId: "local" },
		{ kind: "style", name: "Ink wash", prompt: "ink wash painting" },
	);
	const made = await post("/sdapi/v1/txt2img", {
		prompt: "a heron <style:ink wash>",
		width: 512,
		height: 512,
	});
	expect(made.status).toBe(200);
	expect(fake.submitted[0]?.prompt).toBe("a heron, ink wash painting");
	const unknown = await post("/sdapi/v1/txt2img", {
		prompt: "a heron <style:oil>",
	});
	expect(unknown.status).toBe(404);
});

test("AUTOMATIC1111's txt2img makes batches, tells the seed, and reads LoRA tags", async () => {
	const { call, post, fake, runtime } = await setup();
	const file = safetensors(["lora_unet_input_blocks_4_1_proj_in.alpha"], {
		"modelspec.title": "Porcelain",
	});
	const added = await call("/api/loras?name=porcelain.safetensors", {
		method: "POST",
		body: file,
	});
	expect(added.status).toBe(201);

	const made = await post("/sdapi/v1/txt2img", {
		prompt: "a vase <lora:Porcelain:0.7> <lora:unknown:1>",
		negative_prompt: "blurry",
		width: 1024,
		height: 576,
		seed: -1,
		batch_size: 2,
		n_iter: 2,
		steps: 4,
	});
	expect(made.status).toBe(200);
	const body = (await made.json()) as {
		images: string[];
		parameters: Record<string, unknown>;
		info: string;
	};
	expect(body.images).toHaveLength(4);
	expect(body.images.every(isPng)).toBe(true);
	expect(body.parameters).toMatchObject({ steps: 4, batch_size: 2 });
	const info = JSON.parse(body.info) as {
		seed: number;
		all_seeds: number[];
		sd_model_name: string;
	};
	expect(info.seed).toBeGreaterThanOrEqual(0);
	expect(info.all_seeds).toEqual([0, 1, 2, 3].map((i) => info.seed + i));
	expect(info.sd_model_name).toBe("fake/alpha");
	expect(fake.submitted.map((s) => s.aspectRatio)).toEqual(["16:9", "16:9"]);
	// The known LoRA is used; the unknown tag is left as written.
	expect(fake.submitted[0]?.prompt).toBe("a vase <lora:unknown:1>");
	const [session] = (await runtime.service.listSessions({
		userId: "local",
	})) as { id: string }[];
	const detail = await runtime.service.getSession(
		{ userId: "local" },
		session?.id ?? "",
	);
	expect(detail.turns[0]?.jobs[0]?.params.loras).toEqual([
		{ id: "porcelain", weight: 0.7 },
	]);
	expect(detail.turns[0]?.jobs[0]?.params.seed).toBe(info.seed);
});

test("img2img redraws a picture, with a mask read either way round", async () => {
	const { post, fake } = await setup();
	const image = Buffer.from(picture(8, 4)).toString("base64");
	const made = await post("/sdapi/v1/img2img", {
		prompt: "make it gold",
		init_images: [`data:image/png;base64,${image}`],
		mask: Buffer.from(picture(8, 4)).toString("base64"),
		inpainting_mask_invert: 1,
		denoising_strength: 0.6,
	});
	expect(made.status).toBe(200);
	expect(((await made.json()) as { images: string[] }).images).toHaveLength(1);
	// The mid-grey mask reads as white; inverted, all of it is kept.
	const mask = await maskPixels(fake.submitted[0]?.mask ?? new Uint8Array());
	expect(mask.white.some(Boolean)).toBe(false);
	// Clients send the flag as true as well as 1.
	await post("/sdapi/v1/img2img", {
		prompt: "make it gold",
		init_images: [image],
		mask: Buffer.from(picture(8, 4)).toString("base64"),
		inpainting_mask_invert: true,
	});
	const again = await maskPixels(fake.submitted[1]?.mask ?? new Uint8Array());
	expect(again.white.some(Boolean)).toBe(false);

	expect(
		(await post("/sdapi/v1/img2img", { prompt: "x", init_images: [] })).status,
	).toBe(400);
	expect(
		(
			await post("/sdapi/v1/img2img", {
				prompt: "x",
				init_images: [image],
				denoising_strength: 2,
			})
		).status,
	).toBe(400);
});

test("the model chosen through options is the default, kept in settings", async () => {
	const { call, post, fake } = await setup();
	const models = (await (await call("/sdapi/v1/sd-models")).json()) as {
		title: string;
		model_name: string;
	}[];
	expect(models.map((m) => m.title)).toEqual(["fake/alpha", "fake/beta"]);
	const current = async () =>
		(
			(await (await call("/sdapi/v1/options")).json()) as {
				sd_model_checkpoint: string;
			}
		).sd_model_checkpoint;
	expect(await current()).toBe("fake/alpha");

	expect(
		(await post("/sdapi/v1/options", { sd_model_checkpoint: "Fake beta" }))
			.status,
	).toBe(200);
	expect(await current()).toBe("fake/beta");
	expect(
		((await (await call("/api/settings")).json()) as { otherAppsModel: string })
			.otherAppsModel,
	).toBe("fake/beta");
	await post("/sdapi/v1/txt2img", { prompt: "a boat" });
	// A model named in the request wins.
	await post("/sdapi/v1/txt2img", {
		prompt: "a boat",
		override_settings: { sd_model_checkpoint: "fake/alpha" },
	});
	expect(fake.submitted.map((s) => s.model)).toEqual([
		"fake/beta",
		"fake/alpha",
	]);

	const unknown = await post("/sdapi/v1/options", {
		sd_model_checkpoint: "nope",
	});
	expect(unknown.status).toBe(400);
	// What clients look at before they start.
	for (const path of [
		"/sdapi/v1/samplers",
		"/sdapi/v1/schedulers",
		"/sdapi/v1/upscalers",
		"/sdapi/v1/sd-vae",
		"/sdapi/v1/loras",
	]) {
		expect(Array.isArray(await (await call(path)).json())).toBe(true);
	}
	expect(await (await call("/sdapi/v1/progress")).json()).toMatchObject({
		progress: 0,
		state: { job_count: 0 },
	});
});

test("paid models are refused until the person lets other apps use them", async () => {
	const { call, post, paid } = await setup();
	await call("/api/providers/paid/key", {
		method: "PUT",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({ key: "k" }),
	});
	const ask = () =>
		post("/v1/images/generations", { prompt: "x", model: "paid/alpha" });
	const refused = await ask();
	expect(refused.status).toBe(403);
	expect(
		((await refused.json()) as { error: { code: string } }).error.code,
	).toBe("otherAppsPaidOff");
	expect(paid.submitted).toHaveLength(0);
	expect(
		(await post("/sdapi/v1/options", { sd_model_checkpoint: "paid/alpha" }))
			.status,
	).toBe(400);

	const turnedOn = await call("/api/settings", {
		method: "PUT",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({ otherAppsPaid: true }),
	});
	expect(await turnedOn.json()).toMatchObject({ otherAppsPaid: true });
	expect((await ask()).status).toBe(200);
	expect(paid.submitted).toHaveLength(1);
	const models = (await (await call("/v1/models")).json()) as {
		data: { id: string }[];
	};
	expect(models.data.map((m) => m.id)).toContain("paid/alpha");
	// Unasked, an app still gets a free model.
	await post("/v1/images/generations", { prompt: "y" });
	expect(paid.submitted).toHaveLength(1);

	expect(
		(
			await call("/api/settings", {
				method: "PUT",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ otherAppsPaid: "yes" }),
			})
		).status,
	).toBe(400);
});

test("web pages on other sites are refused; programs are not", async () => {
	const { app, call, post } = await setup();
	const evil = await post(
		"/v1/images/generations",
		{ prompt: "x" },
		{ origin: "https://evil.example" },
	);
	expect(evil.status).toBe(403);
	// A page sending no Origin still says where it is.
	const sneaky = await post(
		"/sdapi/v1/txt2img",
		{ prompt: "x" },
		{ "sec-fetch-site": "cross-site" },
	);
	expect(sneaky.status).toBe(403);
	const preflight = await call("/v1/images/generations", {
		method: "OPTIONS",
		headers: {
			origin: "https://evil.example",
			"access-control-request-method": "POST",
		},
	});
	expect(preflight.status).toBe(403);
	expect(preflight.headers.get("access-control-allow-origin")).toBeNull();
	// Another name for this computer, as DNS rebinding would use.
	expect((await app.request("http://evil.example:4096/v1/models")).status).toBe(
		403,
	);
	expect((await call("/v1/models")).status).toBe(200);
});

test("a client that goes away cancels what it asked for", async () => {
	const { app, fake, runtime } = await setup();
	fake.gate = new Promise(() => {});
	const controller = new AbortController();
	const answer = app.request("http://localhost:4096/v1/images/generations", {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({ prompt: "slow" }),
		signal: controller.signal,
	});
	while (fake.submitted.length === 0) await Bun.sleep(5);
	controller.abort();
	expect((await answer).status).toBe(499);
	await runtime.engine.idle();
	const [session] = await runtime.service.listSessions({ userId: "local" });
	const detail = await runtime.service.getSession(
		{ userId: "local" },
		session?.id ?? "",
	);
	expect(detail.turns[0]?.jobs[0]?.status).toBe("canceled");
});

test("bodies are limited, and pictures too large are refused clearly", async () => {
	const { call, post } = await setup();
	const big = await post("/v1/images/generations", {
		prompt: "x".repeat(1024 * 1024 + 10),
	});
	expect(big.status).toBe(413);
	expect(
		((await big.json()) as { error: { message: string } }).error.message,
	).toBe("The request is too large");
	const huge = "A".repeat(28 * 1024 * 1024);
	const img = await post("/sdapi/v1/img2img", {
		prompt: "x",
		init_images: [huge],
	});
	expect(img.status).toBe(413);
	expect(((await img.json()) as { detail: string }).detail).toBe(
		"A picture is larger than 20 MB",
	);
	const form = new FormData();
	form.append("image", new Blob([new Uint8Array(21 * 1024 * 1024)]), "a.png");
	form.append("prompt", "x");
	expect(
		(await call("/v1/images/edits", { method: "POST", body: form })).status,
	).toBe(413);
});

test("sizes map to the nearest ratio a model offers", () => {
	const ratios = ["1:1", "16:9", "9:16", "4:3"];
	expect(nearestRatio(ratios, 1024, 1024)).toBe("1:1");
	expect(nearestRatio(ratios, 1792, 1024)).toBe("16:9");
	expect(nearestRatio(ratios, 1024, 1792)).toBe("9:16");
	expect(nearestRatio(ratios, 1536, 1024)).toBe("4:3");
	expect(nearestRatio([], 1024, 1024)).toBeUndefined();
	expect(nearestRatio(ratios, undefined, undefined)).toBeUndefined();
});

test("requests at once are counted before any of them waits", async () => {
	const { call, post, fake } = await setup();
	fake.gate = new Promise(() => {});
	const asks = Array.from({ length: 17 }, () =>
		post("/v1/images/generations", { prompt: "a crowd" }),
	);
	// Sixteen wait on your own computer; the one more is refused at once.
	const refused = await Promise.race(asks);
	expect(refused.status).toBe(429);
	// Jobs under way, whether running or queued behind the ones running.
	const count = async () =>
		(
			(await (await call("/sdapi/v1/progress")).json()) as {
				state: { job_count: number };
			}
		).state.job_count;
	while ((await count()) < 16) await Bun.sleep(5);
	expect(fake.submitted.length).toBeGreaterThan(0);
	expect((await post("/sdapi/v1/interrupt", {})).status).toBe(200);
	const statuses = (await Promise.all(asks)).map((r) => r.status).sort();
	expect(statuses).toEqual([429, ...Array(16).fill(502)]);
	expect(await (await call("/sdapi/v1/progress")).json()).toMatchObject({
		state: { job_count: 0 },
	});
});

test("pictures and masks larger than models make are refused before decoding", async () => {
	const { call } = await setup();
	const edit = (image: Uint8Array, mask?: Uint8Array) => {
		const form = new FormData();
		form.append("image", new Blob([image]), "a.png");
		if (mask) form.append("mask", new Blob([mask]), "mask.png");
		form.append("prompt", "x");
		return call("/v1/images/edits", { method: "POST", body: form });
	};
	for (const response of [
		await edit(picture(8, 4), halfTransparent(4097, 1)),
		await edit(picture(4097, 1)),
	]) {
		expect(response.status).toBe(400);
		expect(
			((await response.json()) as { error: { message: string } }).error.message,
		).toBe("A picture may be at most 4096 pixels on a side");
	}
});

test("a mask is never dropped silently", async () => {
	const { call } = await setup();
	const edit = (model: string | null, images: number) => {
		const form = new FormData();
		for (let i = 0; i < images; i++) {
			form.append("image[]", new Blob([picture(8, 4)]), `${i}.png`);
		}
		form.append("mask", new Blob([halfTransparent(8, 4)]), "mask.png");
		form.append("prompt", "x");
		if (model) form.append("model", model);
		return call("/v1/images/edits", { method: "POST", body: form });
	};
	const code = async (response: Response) =>
		((await response.json()) as { error: { code: string } }).error.code;
	const unmasked = await edit("fake/beta", 1);
	expect(unmasked.status).toBe(400);
	expect(await code(unmasked)).toBe("noMask");
	const several = await edit(null, 2);
	expect(several.status).toBe(400);
	expect(await code(several)).toBe("maskWithoutReference");
});

test("a saved paid model is never the default, even with paid models on", async () => {
	const { call, post, fake, paid } = await setup();
	const put = (body: unknown) =>
		call("/api/settings", {
			method: "PUT",
			headers: { "content-type": "application/json" },
			body: JSON.stringify(body),
		});
	await call("/api/providers/paid/key", {
		method: "PUT",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({ key: "k" }),
	});
	expect(
		(await put({ otherAppsPaid: true, otherAppsModel: "paid/alpha" })).status,
	).toBe(200);
	await post("/v1/images/generations", { prompt: "x", model: "dall-e-3" });
	expect(paid.submitted).toHaveLength(0);
	expect(fake.submitted.map((s) => s.model)).toEqual(["fake/alpha"]);
	// It can be set back to automatic, and only to a model that exists.
	expect(await (await put({ otherAppsModel: null })).json()).toMatchObject({
		otherAppsModel: null,
	});
	expect((await put({ otherAppsModel: "nope/x" })).status).toBe(400);
});

test("seeds wrap at 32 bits, and A1111's info says only what was used", async () => {
	const { post, runtime } = await setup();
	await post("/v1/images/generations", {
		prompt: "x",
		n: 3,
		seed: 2 ** 32 - 1,
	});
	const [session] = await runtime.service.listSessions({ userId: "local" });
	const detail = await runtime.service.getSession(
		{ userId: "local" },
		session?.id ?? "",
	);
	expect(detail.turns.map((t) => t.jobs[0]?.params.seed)).toEqual([
		2 ** 32 - 1,
		1,
	]);

	const made = await post("/sdapi/v1/txt2img", {
		prompt: "y",
		width: 1024,
		height: 576,
		steps: 30,
		cfg_scale: 9,
	});
	const info = JSON.parse(((await made.json()) as { info: string }).info) as {
		steps: unknown;
		cfg_scale: unknown;
		sampler_name: unknown;
		width: number;
		height: number;
	};
	expect([info.steps, info.cfg_scale, info.sampler_name]).toEqual([
		null,
		null,
		null,
	]);
	// The fake makes small pictures: the size made, not the size asked.
	expect(info.width / info.height).toBeCloseTo(16 / 9, 1);
	expect(info.width).toBeLessThan(1024);
});

test("OpenAI's answer tells the size made, not the size asked", async () => {
	const { post } = await setup();
	for (const format of ["b64_json", "url"]) {
		const made = await post("/v1/images/generations", {
			prompt: "a harbour",
			size: "1792x1024",
			response_format: format,
		});
		const { size } = (await made.json()) as { size: string };
		const [width = 0, height = 0] = size.split("x").map(Number);
		expect(width / height).toBeCloseTo(16 / 9, 1);
		expect(width).toBeLessThan(1792);
	}
});

test("A1111's negative prompt reaches models that read one, and info says when not", async () => {
	const { post, runtime } = await setup();
	const ask = (model: string) =>
		post("/sdapi/v1/txt2img", {
			prompt: "a portrait",
			negative_prompt: "bad hands, extra fingers",
			steps: 20,
			cfg_scale: 5,
			sampler_name: "Euler a",
			override_settings: { sd_model_checkpoint: model },
		});
	type Info = {
		negative_prompt: string;
		steps: number | null;
		cfg_scale: number | null;
		sampler_name: string | null;
		ignored: string[];
		infotexts: string[];
	};
	const infoOf = async (made: Response) =>
		JSON.parse(((await made.json()) as { info: string }).info) as Info;
	const jobs = async () => {
		const [session] = await runtime.service.listSessions({ userId: "local" });
		const detail = await runtime.service.getSession(
			{ userId: "local" },
			session?.id ?? "",
		);
		return detail.turns.map((t) => t.jobs[0]?.params);
	};

	// Steps, CFG and sampler are the model's own until the person lets
	// apps set them.
	const sdxl = await infoOf(await ask("alpha"));
	expect(sdxl).toMatchObject({
		negative_prompt: "bad hands, extra fingers",
		steps: null,
		cfg_scale: null,
		sampler_name: null,
		ignored: ["steps", "cfg_scale", "sampler_name"],
	});
	expect(sdxl.infotexts[0]).toContain(
		"\nNegative prompt: bad hands, extra fingers\n",
	);
	// A distilled model reads no negative prompt: dropped, and said.
	const flux = await infoOf(await ask("beta"));
	expect(flux.negative_prompt).toBe("");
	expect(flux.ignored).toContain("negative_prompt");
	const [first, second] = await jobs();
	expect(first?.negativePrompt).toBe("bad hands, extra fingers");
	expect(first?.steps).toBeUndefined();
	expect(second?.negativePrompt).toBeUndefined();
});

test("with the person's leave, A1111 apps set steps, CFG and sampler, within limits", async () => {
	const { call, post } = await setup();
	const turnOn = await call("/api/settings", {
		method: "PUT",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({ otherAppsSampling: true }),
	});
	expect(await turnOn.json()).toMatchObject({ otherAppsSampling: true });
	const ask = async (body: Record<string, unknown>) => {
		const made = await post("/sdapi/v1/txt2img", { prompt: "x", ...body });
		return JSON.parse(((await made.json()) as { info: string }).info) as {
			steps: number | null;
			cfg_scale: number | null;
			sampler_name: string | null;
			ignored: string[];
			infotexts: string[];
		};
	};
	const sdxl = await ask({
		steps: 150,
		cfg_scale: 9,
		// An older client's name, with the schedule in it.
		sampler_name: "DPM++ 2M Karras",
		override_settings: { sd_model_checkpoint: "alpha" },
	});
	expect(sdxl).toMatchObject({
		steps: 60,
		cfg_scale: 9,
		sampler_name: "DPM++ 2M",
		ignored: [],
	});
	expect(sdxl.infotexts[0]).toContain(
		"Steps: 60, Sampler: DPM++ 2M, CFG scale: 9, Seed: ",
	);
	// A distilled model takes steps only: its CFG stays 1, its sampler its own.
	const flux = await ask({
		steps: 6,
		cfg_scale: 7,
		sampler_name: "Euler a",
		override_settings: { sd_model_checkpoint: "beta" },
	});
	expect(flux).toMatchObject({
		steps: 6,
		cfg_scale: 1,
		sampler_name: null,
		ignored: ["sampler_name"],
	});
	// A sampler the engine does not have is ignored, and said.
	expect(
		(
			await ask({
				sampler_name: "DPM++ 2M SDE",
				override_settings: { sd_model_checkpoint: "alpha" },
			})
		).ignored,
	).toEqual(["sampler_name"]);
	const samplers = (await (await call("/sdapi/v1/samplers")).json()) as {
		name: string;
	}[];
	expect(samplers.map((s) => s.name)).toContain("DPM++ 2M");
});

test("A1111's sampler names map to the engine's, schedule or not", () => {
	expect(samplerOf("Euler a")).toBe("euler_a");
	expect(samplerOf("k_euler_a")).toBe("euler_a");
	expect(samplerOf("euler")).toBe("euler");
	expect(samplerOf("DPM++ 2M Karras")).toBe("dpm++2m");
	expect(samplerOf("DPM++ 2S a Exponential")).toBe("dpm++2s_a");
	// Not in the engine.
	expect(samplerOf("DPM++ 2M SDE Karras")).toBeUndefined();
	expect(samplerOf("UniPC")).toBeUndefined();
});

test("OpenAI's API takes a negative prompt too", async () => {
	const { post, runtime } = await setup();
	await post("/v1/images/generations", {
		prompt: "a fox",
		model: "alpha",
		negative_prompt: "  blurry ",
	});
	const [session] = await runtime.service.listSessions({ userId: "local" });
	const detail = await runtime.service.getSession(
		{ userId: "local" },
		session?.id ?? "",
	);
	expect(detail.turns[0]?.jobs[0]?.params.negativePrompt).toBe("blurry");
	const long = await post("/v1/images/generations", {
		prompt: "a fox",
		negative_prompt: "x".repeat(8001),
	});
	expect(long.status).toBe(400);
});

test("apps share one session past twenty, and a deleted one is made again", async () => {
	const { call, post } = await setup();
	for (let i = 0; i < 21; i++) {
		await post(
			"/v1/images/generations",
			{ prompt: "x" },
			{ "user-agent": `app${i}/1.0` },
		);
	}
	const titles = async () =>
		(await (await call("/api/sessions")).json()) as {
			id: string;
			title: string;
		}[];
	const listed = await titles();
	expect(listed.filter((s) => s.title.startsWith("Image API: "))).toHaveLength(
		20,
	);
	expect(listed.filter((s) => s.title === "Image API")).toHaveLength(1);

	const app0 = listed.find((s) => s.title === "Image API: app0");
	await call(`/api/sessions/${app0?.id}`, { method: "DELETE" });
	await post(
		"/v1/images/generations",
		{ prompt: "x" },
		{ "user-agent": "app0/1.0" },
	);
	const again = (await titles()).find((s) => s.title === "Image API: app0");
	expect(again?.id).toBeDefined();
	expect(again?.id).not.toBe(app0?.id);
});

test("pictures uploaded for a turn that could not be made are removed", async () => {
	const { call, root } = await setup();
	const files = async () =>
		(
			await readdir(join(root, "assets"), { recursive: true }).catch(() => [])
		).filter((name) => /(^|\/)[0-9a-f]{64}$/.test(String(name))).length;
	const before = await files();
	const form = new FormData();
	form.append("image", new Blob([picture(8, 4)]), "a.png");
	form.append("prompt", "x");
	// This model takes no pictures: the turn is refused after the upload.
	form.append("model", "fake/beta");
	const refused = await call("/v1/images/edits", {
		method: "POST",
		body: form,
	});
	expect(refused.status).toBe(400);
	expect(await files()).toBe(before);
	// What is counted: one that works keeps its picture and what it made.
	form.set("model", "fake/alpha");
	expect(
		(await call("/v1/images/edits", { method: "POST", body: form })).status,
	).toBe(200);
	expect(await files()).toBeGreaterThan(before);
});

test("without a named model, the preferred one for the prompt is used", async () => {
	const { call, post, runtime, fake, paid } = await setup();
	// Stand in for models on this computer, whose ids a fake provider runs.
	const models = runtime.service.listModels();
	const asLocal = (
		id: string,
		more: Partial<ModelSpec["capabilities"]> = {},
	) => {
		const model = models.find((m) => m.id === "fake/beta") as ModelSpec;
		return {
			...model,
			id: `local/${id}`,
			providerId: "local",
			providerModelId: id,
			pricing: { usdPerOutput: 0 },
			capabilities: { ...model.capabilities, ...more },
		};
	};
	const redraws = { maxReferenceImages: 1, strength: 0.75, mask: 0.85 };
	const local: ModelSpec[] = [
		{
			...asLocal("best", redraws),
			profile: {
				family: "Test",
				name: "Best",
				author: "Example",
				quality: 3,
				speed: 1,
				text: false,
				bestFor: [],
			},
		},
		asLocal("any", { maxReferenceImages: 1 }),
		asLocal("portrait"),
	];
	runtime.service.listModels = () => [...models, ...local];
	const asked: string[][] = [];
	runtime.service.createTurn = async (_ctx, input) => {
		asked.push(input.modelIds);
		throw new ValidationError("not in this test");
	};
	const used = async (path: string, body: unknown) => {
		asked.length = 0;
		await post(path, body);
		return asked[0]?.[0];
	};
	const make = (prompt: string, model?: string) =>
		used("/v1/images/generations", { prompt, model });
	const put = async (change: unknown) =>
		expect(
			(
				await call("/api/settings", {
					method: "PUT",
					headers: { "content-type": "application/json" },
					body: JSON.stringify(change),
				})
			).status,
		).toBe(200);

	expect(await make("a fox")).toBe("local/best");
	// Picked most in comparisons, it comes before the best on paper.
	const ranking = runtime.service.ranking;
	runtime.service.ranking = async () => ({
		models: [
			{
				modelId: "local/portrait",
				few: false,
				name: "portrait",
				media: "image",
				comparisons: 9,
				wins: 9,
				winRate: 1,
				score: 0.7,
				msPerOutput: null,
				usdPerOutput: 0,
				exampleAssetId: null,
			},
		],
		comparisons: 9,
		minComparisons: 5,
	});
	expect(await make("a fox")).toBe("local/portrait");
	runtime.service.ranking = async () => {
		throw new Error("not now");
	};
	expect(await make("a fox")).toBe("local/best");
	runtime.service.ranking = ranking;

	await put({
		preferredModels: { any: "local/any", portrait: "local/portrait" },
	});
	expect(await make("a fox", "dall-e-3")).toBe("local/any");
	expect(await make("a portrait")).toBe("local/portrait");
	expect(await used("/sdapi/v1/txt2img", { prompt: "a portrait" })).toBe(
		"local/portrait",
	);
	// What a tag names is not what the prompt asks for.
	expect(await make("a fox <lora:portrait_xl:0.8>")).toBe("local/any");
	expect(await (await call("/sdapi/v1/options")).json()).toMatchObject({
		sd_model_checkpoint: "local/any",
	});

	// The preferred one that cannot do the job is passed over.
	const init = Buffer.from(picture(8, 4)).toString("base64");
	const edit = { prompt: "a portrait", init_images: [init] };
	expect(await used("/sdapi/v1/img2img", edit)).toBe("local/any");
	expect(await used("/sdapi/v1/img2img", { ...edit, mask: init })).toBe(
		"local/best",
	);

	// A model named, or chosen for other apps, comes first.
	expect(await make("a portrait", "fake/beta")).toBe("fake/beta");
	await put({ otherAppsModel: "fake/alpha" });
	expect(await make("a portrait")).toBe("fake/alpha");
	await put({ otherAppsModel: null });

	// A paid one stored by other means is never used unnamed.
	await runtime.settings.set(
		{ userId: "local" },
		{ preferredModels: { any: "paid/alpha", portrait: "local/gone" } },
	);
	await call("/api/providers/paid/key", {
		method: "PUT",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({ key: "k" }),
	});
	await put({ otherAppsPaid: true });
	expect(await make("a portrait")).toBe("local/best");
	expect(fake.submitted).toEqual([]);
	expect(paid.submitted).toEqual([]);
});

test("without a named model, a character is made with one that can use it", async () => {
	const { call, post, runtime, fake } = await setup();
	const me = { userId: "local" };
	const [, beta] = runtime.service.listModels() as [ModelSpec, ModelSpec];
	const local = (
		id: string,
		more: Partial<ModelSpec["capabilities"]>,
		quality: 1 | 3 = 1,
	): ModelSpec => ({
		...beta,
		id: `local/${id}`,
		providerId: "local",
		providerModelId: id,
		pricing: { usdPerOutput: 0 },
		profile: {
			family: id,
			name: id,
			author: "Example",
			quality,
			speed: 1,
			text: false,
			bestFor: [],
		},
		capabilities: { ...beta.capabilities, ...more },
	});
	const redraws = { maxReferenceImages: 1, strength: 0.75, mask: 0.85 };
	const best = local("best", redraws, 3);
	const follows = local("follows", { maxReferenceImages: 2 });
	const sdxl = local("sdxl", { ...redraws, loraBase: "sdxl" });
	let offered = [best, follows, sdxl];
	const all = runtime.service.listModels();
	runtime.service.listModels = () => [...all, ...offered];
	const added = await call("/api/loras?name=rexy.safetensors", {
		method: "POST",
		body: safetensors(["lora_unet_input_blocks_4_1_proj_in.alpha"], {}),
	});
	expect(added.status).toBe(201);
	const pictureId = (await runtime.service.uploadAsset(me, picture(8, 8))).id;
	const fields = { kind: "character" as const, pictureIds: [pictureId] };
	await runtime.service.saveLibraryEntry(me, { ...fields, name: "Rex" });
	await runtime.service.saveLibraryEntry(me, {
		...fields,
		name: "Lora",
		loras: [{ id: "rexy", weight: 1, trigger: null }],
	});
	await runtime.service.saveLibraryEntry(me, {
		kind: "style",
		name: "Ink",
		prompt: "ink",
	});
	const { createTurn, ranking } = runtime.service;
	const asked: string[][] = [];
	runtime.service.createTurn = async (_ctx, input) => {
		asked.push(input.modelIds);
		throw new ValidationError("not in this test");
	};
	const used = async (body: object, path = "/sdapi/v1/txt2img") => {
		asked.length = 0;
		await post(path, body);
		return asked[0]?.[0];
	};
	const make = (prompt: string) => used({ prompt });
	const prefer = (any: string | null) =>
		runtime.settings.set(me, { preferredModels: { any } });
	const rank = (modelId: string) => {
		runtime.service.ranking = async () => ({
			models: [{ modelId, few: false, winRate: 1 } as never],
			comparisons: 9,
			minComparisons: 5,
		});
	};

	expect(await make("<character:Rex> asleep")).toBe("local/follows");
	rank("local/best");
	expect(await make("<character:Rex> asleep")).toBe("local/follows");
	await prefer("local/best");
	expect(await make("<character:Rex> asleep")).toBe("local/follows");
	expect(
		await used(
			{ prompt: "<character:rex> asleep", model: "dall-e-3" },
			"/v1/images/generations",
		),
	).toBe("local/follows");
	// One that takes its LoRA is accepted by the server, and so preferred.
	await prefer("local/sdxl");
	expect(await make("<character:Lora> asleep")).toBe("local/sdxl");
	expect(await make("<character:Rex> asleep")).toBe("local/follows");
	offered = [best, sdxl];
	await prefer("local/best");
	expect(await make("<character:Lora> asleep")).toBe("local/sdxl");

	// A mask marks the one picture given: no character's may join it.
	const init = Buffer.from(picture(8, 8)).toString("base64");
	const masked = (name: string) =>
		used(
			{ prompt: `<character:${name}>`, init_images: [init], mask: init },
			"/sdapi/v1/img2img",
		);
	const masks = local("masks", { maxReferenceImages: 2, mask: 0.85 });
	offered = [best, masks, follows, sdxl];
	await prefer("local/masks");
	expect(await masked("Lora")).toBe("local/sdxl");
	await prefer("local/follows");
	expect(await masked("Lora")).toBe("local/sdxl");

	// A style alone changes nothing, nor does GET options.
	await prefer("local/best");
	expect(await make("a fox <style:Ink>")).toBe("local/best");
	expect(await (await call("/sdapi/v1/options")).json()).toMatchObject({
		sd_model_checkpoint: "local/best",
	});
	// A model named, or chosen for other apps, comes first, whatever it can.
	expect(
		await used({
			prompt: "<character:Rex>",
			override_settings: { sd_model_checkpoint: "local/best" },
		}),
	).toBe("local/best");
	await runtime.settings.set(me, { otherAppsModel: "fake/beta" });
	expect(await make("<character:Rex>")).toBe("fake/beta");
	await runtime.settings.set(me, { otherAppsModel: null });

	// No character of that name, someone else's, or one that nothing can use.
	const bia = { userId: "bia" };
	await runtime.service.saveLibraryEntry(bia, {
		kind: "character",
		name: "Secret",
		prompt: "a spy",
	});
	const refused = async (name: string) => {
		const answer = await post("/sdapi/v1/txt2img", {
			prompt: `<character:${name}>`,
		});
		return [answer.status, ((await answer.json()) as { error: string }).error];
	};
	for (const name of ["Nobody", "Secret", "Ink"]) {
		expect(await refused(name)).toEqual([404, "libraryEntryNotFound"]);
	}
	runtime.service.createTurn = createTurn;
	runtime.service.ranking = ranking;
	offered = [best];
	expect(await refused("Rex")).toEqual([400, "unknownModel"]);
	expect(fake.submitted).toEqual([]);
});
