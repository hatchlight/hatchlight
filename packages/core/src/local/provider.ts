import { mkdir, rm } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { NotFoundError, ValidationError } from "../errors";
import { sniffMime } from "../mime";
import { programFolder, programPath } from "../programs";
import type {
	ProviderAdapter,
	ProviderContext,
	ProviderEvent,
	ProviderRequest,
} from "../provider";
import {
	type CheckpointInfo,
	DEFAULT_MASK_STRENGTH,
	DEFAULT_STRENGTH,
	type GenerationParams,
	type LocalModelDefaults,
	type LocalModelSpec,
	MAX_LORAS,
	type ModelCapabilities,
	type ModelSpec,
} from "../types";
import {
	CHECKPOINT_TEMPLATES,
	checkpointModelId,
	checkpointOf,
} from "./checkpoints";
import { type GpuMemory, readGpuMemory } from "./hardware";
import {
	type FileLinks,
	jobLorasDir,
	linkedLoraCache,
	lorasFolder,
} from "./linked";
import { engineName } from "./lora-names";
import { readSafetensorsHeader } from "./shelf";
import type { LocalModelStore, LocalRuntime } from "./store";
import { WarmEngines } from "./warm";

export interface LocalHandle {
	modelId: string;
	params: GenerationParams;
	/**
	 * Pictures the person gave, made ready for the engine. They are written
	 * to files for each run, so a run tried again finds them there too.
	 */
	pictures?: { data: Uint8Array; extension: string }[];
	/** The size to make, when it follows a picture being redrawn. */
	size?: { width: number; height: number };
	/** What of the picture to redraw, made ready for the engine. */
	mask?: Uint8Array;
	/** The guide picture, at the size to make. */
	guide?: Uint8Array;
	/**
	 * LoRAs checked against the model. Found by id when the job runs: the
	 * models folder may have moved since.
	 */
	loras?: HandleLora[];
}

export interface HandleLora {
	id: string;
	weight: number;
	/** Put before the prompt when the prompt lacks it. */
	trigger: string | null;
}

/** A LoRA as the engine is given it. */
export interface EngineLora extends HandleLora {
	/** Its file, on this side: the engine is told its folder. */
	path: string;
}

/**
 * The prompt without `<lora:…>`, `<lyco:…>` and `<hypernet:…>` tags, each
 * replaced by a space. Each tag ends at the first `>`; scanned by hand, where
 * a regular expression would take quadratic time on many unclosed tags.
 */
function withoutNetworkTags(prompt: string): string {
	const tag = /<(?:lora|lyco|hypernet):/gi;
	let kept = "";
	let from = 0;
	for (;;) {
		tag.lastIndex = from;
		const found = tag.exec(prompt);
		const end = found ? prompt.indexOf(">", found.index) : -1;
		if (!found || end < 0) return kept + prompt.slice(from);
		kept += `${prompt.slice(from, found.index)} `;
		from = end + 1;
	}
}

/**
 * The prompt with the LoRAs named the way the engine reads them,
 * `<lora:name:weight>`, and their trigger words when missing.
 */
export function loraPrompt(prompt: string, loras: HandleLora[]): string {
	// LoRAs come only from the shelf, checked against the model: a tag
	// pasted with a prompt found online would skip that.
	const written = withoutNetworkTags(prompt)
		.replace(/\s{2,}/g, " ")
		.trim();
	const used = loras.filter((lora) => lora.weight !== 0);
	if (used.length === 0) return written;
	const has = (word: string) =>
		new RegExp(
			`(^|[^\\p{L}\\p{N}])${word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}($|[^\\p{L}\\p{N}])`,
			"iu",
		).test(written);
	const triggers = [
		...new Set(
			used
				.map((lora) => lora.trigger)
				.filter((t): t is string => !!t && !has(t)),
		),
	];
	const text = triggers.length ? `${triggers.join(", ")}, ${written}` : written;
	const tags = used.map(
		(lora) => `<lora:${lora.id}:${Math.round(lora.weight * 100) / 100}>`,
	);
	return `${text} ${tags.join(" ")}`;
}

/** Turns a path into one the engine can open, e.g. a Windows path under WSL. */
export type PathMapper = (path: string) => Promise<string>;

/** Starts the engine; tests replace it with a fake process. */
export type Spawn = (argv: string[]) => {
	output: AsyncIterable<string>;
	exited: Promise<number>;
	kill(): void;
};

export const spawnProcess: Spawn = (argv) => {
	const child = Bun.spawn(argv, {
		cwd: programFolder(argv[0] ?? ""),
		stdin: "ignore",
		stdout: "pipe",
		stderr: "pipe",
	});
	async function* lines() {
		// Progress bars redraw with carriage returns; split on those too.
		const queue: string[] = [];
		const waiting: { wake: (() => void) | null } = { wake: null };
		const notify = () => {
			waiting.wake?.();
			waiting.wake = null;
		};
		const readers = [child.stdout, child.stderr].map(async (stream) => {
			let rest = "";
			for await (const text of stream.pipeThrough(new TextDecoderStream())) {
				const parts = (rest + text).split(/[\r\n]/);
				rest = parts.pop() ?? "";
				queue.push(...parts);
				notify();
			}
			if (rest) queue.push(rest);
		});
		let open = true;
		void Promise.all(readers).finally(() => {
			open = false;
			notify();
		});
		while (open || queue.length > 0) {
			const line = queue.shift();
			if (line != null) {
				yield line;
				continue;
			}
			await new Promise<void>((resolve) => {
				waiting.wake = resolve;
			});
		}
	}
	return { output: lines(), exited: child.exited, kill: () => child.kill() };
};

export const windowsPath: PathMapper = async (path) => {
	const wslpath = programPath("wslpath");
	if (!wslpath) throw new Error(`Could not translate ${path} for Windows`);
	const child = Bun.spawn([wslpath, "-w", path], { stdout: "pipe" });
	const text = (await new Response(child.stdout).text()).trim();
	if ((await child.exited) !== 0 || !text) {
		throw new Error(`Could not translate ${path} for Windows`);
	}
	return text;
};

/**
 * The engine option for each role a file can have: stable-diffusion.cpp's
 * file options. Most roles are spelled as their option.
 */
const ROLE_OPTIONS: Record<string, string> = {
	model: "-m",
	diffusion_model: "--diffusion-model",
	"high-noise-diffusion-model": "--high-noise-diffusion-model",
	vae: "--vae",
	taesd: "--taesd",
	clip_l: "--clip_l",
	clip_g: "--clip_g",
	clip_vision: "--clip_vision",
	t5xxl: "--t5xxl",
	llm: "--llm",
	llm_vision: "--llm_vision",
	tokenizer: "--tokenizer",
	upscale_model: "--upscale-model",
	"embeddings-connectors": "--embeddings-connectors",
	control_net: "--control-net",
};

/** The engine option for a file's role; an unknown role is refused, not guessed. */
export function roleOption(role: string): string {
	const option = ROLE_OPTIONS[role];
	if (!option) throw new Error(`No engine option for a ${role} file`);
	return option;
}

/**
 * The GPU memory a model that runs in pieces may use, in whole GiB: all but
 * 4 GiB, left for the screen, other programs and the engine's own buffers.
 * 8 of a 12 GB card was measured to work.
 */
export function vramBudget(gpuMemoryBytes: number): number {
	return Math.max(1, Math.round(gpuMemoryBytes / 2 ** 30) - 4);
}

/**
 * Options every run of a model takes: its own, offloading when short, and a
 * memory budget for a model that needs one.
 */
function modelOptions(runtime: LocalRuntime): string[] {
	const budget =
		runtime.model.defaults.vramBudget && runtime.gpuMemoryBytes
			? ["--max-vram", String(vramBudget(runtime.gpuMemoryBytes))]
			: [];
	return [
		...(runtime.model.defaults.engineArgs ?? []),
		...(runtime.fit === "offload" ? ["--offload-to-cpu"] : []),
		...budget,
	];
}

/** Width and height for a ratio, the longer side `size`, in steps of `step`. */
export function dimensions(
	size: number,
	ratio: string | undefined,
	step = 64,
): { width: number; height: number } {
	const [w = 1, h = 1] = (ratio ?? "1:1").split(":").map(Number);
	const round = (value: number) =>
		Math.max(step, Math.round(value / step) * step);
	return w >= h
		? { width: round(size), height: round((size * h) / w) }
		: { width: round((size * w) / h), height: round(size) };
}

/** The ratio a model offers nearest the size asked for. */
export function nearestRatio(
	ratios: string[],
	width: number | undefined,
	height: number | undefined,
): string | undefined {
	if (!width || !height || width <= 0 || height <= 0) return undefined;
	const wanted = Math.log(width / height);
	const off = (ratio: string) => {
		const [w = 1, h = 1] = ratio.split(":").map(Number);
		return Math.abs(Math.log(w / h) - wanted);
	};
	return ratios.reduce<string | undefined>(
		(best, ratio) =>
			best === undefined || off(ratio) < off(best) ? ratio : best,
		undefined,
	);
}

/** A picture model that starts from a picture: image-to-image. */
export function redraws(model: LocalModelSpec): boolean {
	return (
		model.media === "image" &&
		model.defaults.references?.as === "init" &&
		model.defaults.upscale == null
	);
}

/**
 * The longest side a picture is upscaled from: four times larger it is
 * already over 6000 pixels, and the engine's memory grows with it.
 */
export const MAX_UPSCALE_INPUT = 1536;

/**
 * Steps to ask for when redrawing: the engine runs only `steps × strength`
 * of them, rounded down, which for a model distilled to one to four steps
 * would be none, and would make most strengths alike. Asking for enough that
 * about four are run gives every model a strength that means something.
 */
export function redrawSteps(steps: number, strength: number): number {
	return Math.max(steps, Math.ceil(4 / strength));
}

/**
 * What of a picture model's sampling other apps may set. A model run with
 * guidance (CFG above 1) reads a negative prompt, and takes up to twice its
 * guidance and another sampler; a guidance-distilled one keeps both. Either
 * takes up to twice its steps, and at least 8.
 */
export function sampling(
	defaults: LocalModelDefaults,
): Pick<ModelCapabilities, "negativePrompt" | "sampling"> {
	const guided = defaults.cfgScale > 1;
	return {
		...(guided && { negativePrompt: true }),
		sampling: {
			steps: defaults.steps,
			maxSteps: Math.min(200, Math.max(8, defaults.steps * 2)),
			cfgScale: defaults.cfgScale,
			maxCfgScale: guided
				? Math.min(30, defaults.cfgScale * 2)
				: defaults.cfgScale,
			samplers: guided,
		},
	};
}

/** The negative prompt asked for, before the model's own if it has one. */
export function negativePrompt(
	defaults: LocalModelDefaults,
	params: GenerationParams,
): string | undefined {
	const parts = [params.negativePrompt, defaults.negativePrompt].filter(
		(part): part is string => !!part,
	);
	return parts.length > 0 ? parts.join(", ") : undefined;
}

/**
 * The size, steps and redrawing of a job, the same whether the engine runs
 * once or is kept loaded.
 */
export function shape(
	runtime: LocalRuntime,
	defaults: LocalModelDefaults,
	params: GenerationParams,
	references: number,
	size: { width: number; height: number } | undefined,
	hasMask: boolean,
) {
	const video = runtime.model.media === "video";
	const { width, height } =
		size ??
		dimensions(
			defaults.size,
			params.aspectRatio ?? defaults.aspectRatios[0],
			video ? 16 : 64,
		);
	const redrawing = redraws(runtime.model) && references > 0;
	const masked = redrawing && hasMask;
	const strength =
		params.strength ?? (masked ? DEFAULT_MASK_STRENGTH : DEFAULT_STRENGTH);
	const asked = params.steps ?? defaults.steps;
	const steps = redrawing ? redrawSteps(asked, strength) : asked;
	const cfgScale = params.cfgScale ?? defaults.cfgScale;
	const sampler = params.sampler ?? defaults.sampler;
	return {
		width,
		height,
		redrawing,
		masked,
		strength,
		steps,
		cfgScale,
		sampler,
	};
}

/**
 * How the engine follows a job's guide picture, the same whether it runs
 * once or is kept loaded; null when there is none to follow.
 */
export function guideOptions(
	defaults: LocalModelDefaults,
	params: GenerationParams,
): { strength: number; preprocess?: string } | null {
	const guide = params.guide;
	if (!guide || !defaults.guide) return null;
	return {
		strength: guide.strength ?? defaults.guide.strength,
		// The engine finds the outlines of any picture; other maps come made.
		...(guide.kind === "outlines" &&
			!guide.ready && { preprocess: "target=control,canny=true" }),
	};
}

/** The engine's arguments for one job, with paths as the engine sees them. */
export async function engineArguments(
	runtime: LocalRuntime,
	defaults: LocalModelDefaults,
	params: GenerationParams,
	output: string,
	path: PathMapper,
	references: string[] = [],
	/** The size to make instead of the ratio's, e.g. the redrawn picture's. */
	size?: { width: number; height: number },
	/** What of the redrawn picture to change: white is redrawn. */
	mask?: string,
	/** LoRAs to add; all in one folder. */
	loras: EngineLora[] = [],
	/** The guide picture, at the size to make. */
	guide?: string,
): Promise<string[]> {
	if (defaults.upscale != null) {
		const [picture] = references;
		if (!picture) throw new Error("An upscaler needs a picture");
		const args = ["-M", "upscale"];
		for (const [role, file] of Object.entries(runtime.files)) {
			args.push(roleOption(role), await path(file));
		}
		args.push("-i", await path(picture), "-o", await path(output));
		return [...args, ...modelOptions(runtime)];
	}
	const video = runtime.model.media === "video";
	const {
		width,
		height,
		redrawing,
		masked,
		strength,
		steps,
		cfgScale,
		sampler,
	} = shape(runtime, defaults, params, references.length, size, mask != null);
	const negative = negativePrompt(defaults, params);
	const args = ["-M", video ? "vid_gen" : "img_gen"];
	for (const [role, file] of Object.entries(runtime.files)) {
		args.push(roleOption(role), await path(file));
	}
	args.push(
		"-p",
		loraPrompt(params.prompt, loras),
		"--steps",
		String(steps),
		"--cfg-scale",
		String(cfgScale),
		"-W",
		String(width),
		"-H",
		String(height),
		"-s",
		String(params.seed ?? Math.floor(Math.random() * 2 ** 31)),
		"-o",
		await path(output),
	);
	if (sampler) args.push("--sampling-method", sampler);
	if (negative) args.push("-n", negative);
	if (defaults.flowShift != null) {
		args.push("--flow-shift", String(defaults.flowShift));
	}
	if (defaults.references) {
		const flag = defaults.references.as === "init" ? "-i" : "-r";
		for (const reference of references.slice(0, defaults.references.max)) {
			args.push(flag, await path(reference));
		}
	}
	if (redrawing) args.push("--strength", String(strength));
	if (masked && mask) args.push("--mask", await path(mask));
	const guided = guide != null ? guideOptions(defaults, params) : null;
	if (guide != null && guided) {
		args.push(
			"--control-image",
			await path(guide),
			"--control-strength",
			String(guided.strength),
		);
		if (guided.preprocess) args.push("--image-preprocess", guided.preprocess);
	}
	const [lora] = loras;
	if (lora) args.push("--lora-model-dir", await path(dirname(lora.path)));
	args.push(...modelOptions(runtime));
	if (video) {
		const fps = defaults.fps ?? 16;
		const seconds = params.durationSeconds ?? defaults.durations?.[0] ?? 2;
		// Wan makes 4n + 1 frames.
		const frames = Math.round((fps * seconds) / 4) * 4 + 1;
		args.push("--video-frames", String(frames), "--fps", String(fps));
	}
	return args;
}

/** Reads "| 3/8 - 1.2s/it" from the engine's sampling progress bar. */
export function samplingProgress(
	line: string,
): { step: number; steps: number } | null {
	const match = line.match(
		/\|[=> ]*\|\s*(\d+)\/(\d+)\s+-\s+[\d.]+\s*(?:s\/it|it\/s)/,
	);
	if (!match) return null;
	const steps = Number(match[2]);
	return steps > 0 ? { step: Math.min(Number(match[1]), steps), steps } : null;
}

export interface LocalProviderOptions {
	store: LocalModelStore;
	catalog: LocalModelSpec[];
	spawn?: Spawn;
	/** For engines that run as Windows programs under WSL. */
	windowsPath?: PathMapper;
	/**
	 * Keeps a model loaded between pictures. `false` runs the engine once per
	 * picture, as tests and engines without a server do.
	 */
	warm?: WarmEngines | false;
	/** Reads the GPU's free memory; tests give their own. */
	freeMemory?: () => Promise<GpuMemory | null>;
	/** How LoRAs are linked into a job's folder; tests give their own. */
	links?: Partial<FileLinks>;
}

/** How long a job waits for the reading of free graphics memory. */
const MEMORY_READ_MS = 1_500;
/** Readings of free graphics memory tried while Hatchlight's own changes. */
const MEMORY_READINGS = 2;

/** `promise`'s value, null after `ms`, or a throw of the reason when aborted. */
function withinMs<T>(
	promise: Promise<T | null>,
	signal: AbortSignal,
	ms: number,
): Promise<T | null> {
	return new Promise((resolve, reject) => {
		const done = () => {
			clearTimeout(timer);
			signal.removeEventListener("abort", abort);
		};
		const abort = () => {
			done();
			reject(signal.reason);
		};
		const timer = setTimeout(() => {
			done();
			resolve(null);
		}, ms);
		if (signal.aborted) return abort();
		signal.addEventListener("abort", abort, { once: true });
		promise.then(
			(value) => {
				done();
				resolve(value);
			},
			() => {
				done();
				resolve(null);
			},
		);
	});
}

/**
 * How much graphics memory other programs hold, when the free memory (plus
 * `own`, what this process already holds and reuses or gives back) is below
 * what the model needs; null when there is enough or it is not known.
 */
export function busyGpuMemory(
	memory: GpuMemory | null,
	needed: number,
	own = 0,
): number | null {
	if (!memory) return null;
	const free = memory.freeBytes + own;
	return free < needed ? Math.max(0, memory.totalBytes - free) : null;
}

/** At most this many pictures are shown while one forms: each costs a decode. */
const PREVIEWS_PER_JOB = 4;

/**
 * How many sampling steps go between pictures of a job in progress, or null
 * when there is nothing worth showing (a single step is the final picture).
 */
/** Whether a job shows its picture as it forms, given what it follows. */
function previews(defaults: LocalModelDefaults, pictures: number): boolean {
	return pictures === 0 || defaults.previewsWhileFollowing !== false;
}

export function previewInterval(steps: number): number | null {
	return steps > 1 ? Math.ceil(steps / PREVIEWS_PER_JOB) : null;
}

/** A PNG the engine has finished writing: it ends with its IEND chunk. */
function completePng(data: Uint8Array): boolean {
	const end = [0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82];
	return (
		data.length > end.length &&
		end.every((byte, i) => data[data.length - end.length + i] === byte)
	);
}

/** What a model can be asked to do: make from words, change a picture, or both. */
export function operationsOf(model: LocalModelSpec): ModelSpec["operations"] {
	const operations: ModelSpec["operations"] = [];
	if (model.tasks.some((t) => t === "text-to-image" || t === "text-to-video")) {
		operations.push("generate");
	}
	if (model.defaults.references) operations.push("edit");
	return operations;
}

/**
 * A checkpoint added by hand, as a model: run like the catalog model of its
 * family, with its own name, steps and guidance.
 */
export function checkpointSpec(
	info: CheckpointInfo,
	template: LocalModelSpec,
): LocalModelSpec {
	const [variant] = template.variants;
	// A larger file (32-bit weights) takes more memory to run.
	const templateBytes =
		variant?.files.reduce((sum, file) => sum + file.size, 0) ?? 0;
	const scale = templateBytes > 0 ? Math.max(1, info.size / templateBytes) : 1;
	return {
		...template,
		id: checkpointModelId(info.id),
		name: info.name,
		author: "",
		summary: "",
		homepage: "",
		// Its license is its authors', not the base model's: unknown here.
		license: "",
		licenseUrl: "",
		commercial: { kind: "none" },
		demos: [],
		profile: undefined,
		...(info.linked && { linked: info.linked }),
		variants: variant
			? [
					{
						...variant,
						id: "file",
						label: "file",
						files: [],
						memoryBytes: Math.round(variant.memoryBytes * scale),
					},
				]
			: [],
		defaults: {
			...template.defaults,
			steps: info.steps,
			cfgScale: info.cfgScale,
			engineArgs: [
				...(template.defaults.engineArgs ?? []),
				...(info.clipSkip != null
					? ["--clip-skip", String(info.clipSkip)]
					: []),
			],
		},
	};
}

/** The engine's server program, next to its one-shot program. */
function serverProgram(executable: string): string {
	return join(
		dirname(executable),
		basename(executable).replace("sd-cli", "sd-server"),
	);
}

/**
 * Runs installed local models. Its models are the installed ones, so the list
 * changes; `onChange` is told when it does.
 */
export class LocalProvider implements ProviderAdapter<LocalHandle> {
	id = "local";
	name = "This computer";
	requiresKey = false;
	// A job lives in the engine process, which dies with Hatchlight.
	resumable = false;
	// One picture and one video at a time (see lineOf), and both at once only
	// when they fit in the GPU's memory: the GPU lock decides.
	maxConcurrency = 1;
	onChange: (() => void) | null = null;
	private installed: string[] = [];
	/** Checkpoints added by hand, as models; offered once their engine is here. */
	private checkpoints: LocalModelSpec[] = [];
	private loading: Promise<void> = Promise.resolve();
	private store: LocalModelStore;
	private catalog: LocalModelSpec[];
	private spawn: Spawn;
	private windowsPath: PathMapper;
	private warm: WarmEngines | false;
	private freeMemory: () => Promise<GpuMemory | null>;
	private links: Partial<FileLinks> | undefined;

	constructor(options: LocalProviderOptions) {
		this.store = options.store;
		this.catalog = options.catalog;
		this.spawn = options.spawn ?? spawnProcess;
		this.windowsPath = options.windowsPath ?? windowsPath;
		this.freeMemory = options.freeMemory ?? (() => readGpuMemory());
		this.links = options.links;
		this.warm =
			options.warm ??
			new WarmEngines({ spawn: this.spawn, gpu: this.store.gpu });
		this.store.subscribe((event) => {
			// What was known stays when a look fails (its folder going away,
			// say); the next change looks again.
			if (event.type === "models.changed") this.load().catch(() => {});
		});
	}

	/** Reads which models are installed. */
	async load(): Promise<void> {
		// One at a time, so an older look never overwrites a newer one.
		const next = this.loading.then(
			() => this.loadNow(),
			() => this.loadNow(),
		);
		this.loading = next.catch(() => {});
		return next;
	}

	private async loadNow(): Promise<void> {
		const view = await this.store.list();
		// Offered only once its engine is there too.
		const installed = view.models.filter((m) => m.ready).map((m) => m.id);
		const engines = new Set(
			this.catalog
				.filter((model) => installed.includes(model.id))
				.flatMap((model) => model.variants.map((v) => v.engine)),
		);
		const checkpoints = (await this.store.checkpoints.list().catch(() => []))
			.flatMap((info) => {
				const template = this.catalog.find(
					(model) => model.id === CHECKPOINT_TEMPLATES[info.base],
				);
				return template ? [checkpointSpec(info, template)] : [];
			})
			.filter((model) => model.variants.some((v) => engines.has(v.engine)));
		// A loaded model holds its files open, and Windows cannot delete them.
		const loaded = this.warm ? this.warm.loaded?.split(":")[0] : null;
		const offered = [...installed, ...checkpoints.map((model) => model.id)];
		if (this.warm && loaded && !offered.includes(loaded)) this.warm.stop();
		const before = JSON.stringify([this.installed, this.checkpoints]);
		this.installed = installed;
		this.checkpoints = checkpoints;
		if (JSON.stringify([installed, checkpoints]) !== before) this.onChange?.();
	}

	/**
	 * Pictures and videos wait in separate lines: the loaded model is one, so
	 * a second job of the same kind could only wait for it.
	 */
	lineOf(modelId: string): string {
		const id = modelId.replace(/^local\//, "");
		return this.spec(id)?.media ?? "image";
	}

	/** A catalog model, or a checkpoint added by hand. */
	private spec(id: string): LocalModelSpec | undefined {
		return checkpointOf(id) != null
			? this.checkpoints.find((model) => model.id === id)
			: this.catalog.find((model) => model.id === id);
	}

	listModels(): ModelSpec[] {
		return [
			...this.catalog.filter((model) => this.installed.includes(model.id)),
			...this.checkpoints,
		]
			.flatMap((model) =>
				// A text model helps the others; it makes no pictures itself.
				model.media === "text" ? [] : [{ ...model, media: model.media }],
			)
			.map((model) => ({
				id: `local/${model.id}`,
				providerId: this.id,
				providerModelId: model.id,
				name: model.name,
				media: model.media,
				operations: operationsOf(model),
				capabilities: {
					aspectRatios: model.defaults.upscale
						? []
						: model.defaults.aspectRatios,
					seed: true,
					maxCount: 1,
					maxReferenceImages: model.defaults.references?.max ?? 0,
					...(redraws(model) && {
						strength: DEFAULT_STRENGTH,
						mask: DEFAULT_MASK_STRENGTH,
					}),
					...(model.defaults.upscale != null && {
						upscale: model.defaults.upscale,
					}),
					...(model.defaults.durations && {
						durations: model.defaults.durations,
					}),
					...(model.englishPrompts && { englishPrompts: true }),
					...(model.loraBase && { loraBase: model.loraBase }),
					...(model.defaults.guide && { guide: model.defaults.guide }),
					...(model.media === "image" &&
						model.defaults.upscale == null &&
						sampling(model.defaults)),
				},
				pricing: { usdPerOutput: 0 },
				...(model.profile && { profile: model.profile }),
				...(model.linked && { linked: model.linked }),
			}));
	}

	async submit(request: ProviderRequest): Promise<LocalHandle> {
		const handle: LocalHandle = {
			modelId: request.model.providerModelId,
			params: request.params,
		};
		const spec = this.spec(handle.modelId);
		const loras = request.params.loras ?? [];
		if (spec && loras.length > 0)
			handle.loras = await this.checkLoras(spec, loras);
		const readable = (data: Uint8Array) => {
			const picture = new Bun.Image(data);
			return picture
				.metadata()
				.then((size) => ({ picture, ...size }))
				.catch(() => {
					throw new ValidationError(
						"The reference picture cannot be read",
						"referenceUnreadable",
					);
				});
		};
		if (spec?.defaults.guide && request.guide && request.params.guide) {
			// The new picture takes the model's ratio nearest the guide's, at
			// the model's size: a guide of an odd shape makes no sliver.
			const { picture, width, height } = await readable(request.guide.data);
			const size = dimensions(
				spec.defaults.size,
				nearestRatio(spec.defaults.aspectRatios, width, height),
			);
			handle.size = size;
			// As JPEG at full quality: three channels, as the engine reads a
			// guide, with no transparency to read one way or another.
			handle.guide = await picture
				.resize(size.width, size.height, { fit: "fill" })
				.jpeg({ quality: 100 })
				.bytes();
		}
		const max = spec?.defaults.references?.max ?? 0;
		if (!spec || request.references.length === 0 || max === 0) return handle;
		const [first] = request.references;
		if (spec.defaults.upscale != null && first) {
			// As a PNG the engine surely reads, no larger than it can take.
			const { picture, width, height } = await readable(first.data);
			const shrink = Math.max(width, height) > MAX_UPSCALE_INPUT;
			const data = await (shrink
				? picture.resize(MAX_UPSCALE_INPUT, MAX_UPSCALE_INPUT, {
						fit: "inside",
					})
				: picture
			)
				.png()
				.bytes();
			handle.pictures = [{ data, extension: "png" }];
			return handle;
		}
		if (redraws(spec) && first) {
			// The new picture keeps the old one's shape, at the model's size;
			// the engine is given it at exactly that size.
			const { picture, width, height } = await readable(first.data);
			const size = dimensions(spec.defaults.size, `${width}:${height}`);
			handle.size = size;
			handle.pictures = [
				{
					data: await picture
						.resize(size.width, size.height, { fit: "fill" })
						.png()
						.bytes(),
					extension: "png",
				},
			];
			if (request.mask) {
				// Marked on the picture as shown: stretched the same way.
				const marked = await readable(request.mask.data);
				handle.mask = await marked.picture
					.resize(size.width, size.height, { fit: "fill" })
					.png()
					.bytes();
			}
			return handle;
		}
		handle.pictures = request.references.slice(0, max).map((reference) => ({
			data: reference.data,
			extension: reference.mime.split("/")[1] ?? "png",
		}));
		return handle;
	}

	/** The LoRAs asked for, each one there and made for this model. */
	private async checkLoras(
		spec: LocalModelSpec,
		asked: { id: string; weight: number }[],
	): Promise<HandleLora[]> {
		const checked: HandleLora[] = [];
		let other: string | null = null;
		for (const { id, weight } of asked) {
			const lora = await this.store.loras.get(id);
			// One prompt can go to models of different families, each with
			// LoRAs of its own: the others' are left out.
			if (!spec.loraBase || lora.base !== spec.loraBase) {
				other = lora.name;
				continue;
			}
			if (!checked.some((c) => c.id === id)) {
				checked.push({ id, weight, trigger: lora.trigger });
			}
		}
		if (checked.length > MAX_LORAS) {
			throw new ValidationError(
				`At most ${MAX_LORAS} LoRAs can be used at once`,
				"tooManyLoras",
				{ max: MAX_LORAS },
			);
		}
		if (checked.length === 0 && other) {
			throw new ValidationError(
				`${other} is not made for ${spec.name}`,
				"loraWrongBase",
				{ lora: other, model: spec.name },
			);
		}
		return checked;
	}

	async *events(
		handle: LocalHandle,
		ctx: ProviderContext,
	): AsyncIterable<ProviderEvent> {
		const checkpoint = checkpointOf(handle.modelId);
		const spec = checkpoint != null ? this.spec(handle.modelId) : undefined;
		if (checkpoint != null && !spec) {
			throw new NotFoundError(
				"That model is no longer here",
				"checkpointMissing",
				{
					id: checkpoint,
				},
			);
		}
		const runtime =
			checkpoint != null && spec
				? await this.store.checkpointRuntime(checkpoint, spec)
				: await this.store.runtime(handle.modelId);
		const video = runtime.model.media === "video";
		await mkdir(runtime.scratch, { recursive: true });
		const output = join(
			runtime.scratch,
			`${crypto.randomUUID()}.${video ? "webm" : "png"}`,
		);
		const path = runtime.throughWindows
			? this.windowsPath
			: async (p: string) => p;

		// Pictures go through a server that keeps the model loaded, when the
		// engine has one. Not under WSL, where the server's port on the Windows
		// side cannot be reached, and not yet for video.
		const server = serverProgram(runtime.executable);
		if (
			this.warm &&
			!video &&
			// Not checked with LoRAs yet: the engine run once is.
			// (The server takes them only as a list, not in the prompt.)
			!handle.loras?.length &&
			// Nor whether the server applies a clip skip given at its start.
			!runtime.model.defaults.engineArgs?.includes("--clip-skip") &&
			runtime.model.defaults.upscale == null &&
			!runtime.throughWindows &&
			server !== runtime.executable &&
			(await Bun.file(server).exists())
		) {
			const defaults = runtime.model.defaults;
			const pictures = (handle.pictures ?? []).map((p) =>
				Buffer.from(p.data).toString("base64"),
			);
			const {
				width,
				height,
				redrawing,
				masked,
				strength,
				steps,
				cfgScale,
				sampler,
			} = shape(
				runtime,
				defaults,
				handle.params,
				pictures.length,
				handle.size,
				handle.mask != null,
			);
			const given = defaults.references
				? pictures.slice(0, defaults.references.max)
				: [];
			const asInit = defaults.references?.as === "init";
			const guided = guideOptions(defaults, handle.params);
			const argv = [server];
			for (const [role, file] of Object.entries(runtime.files)) {
				argv.push(roleOption(role), file);
			}
			argv.push(...modelOptions(runtime));
			try {
				yield* this.warm.run(
					// With its options: a model whose settings changed starts anew.
					`${runtime.model.id}:${runtime.variant.id}:${modelOptions(runtime).join(" ")}`,
					argv,
					{
						video: false,
						prompt: loraPrompt(handle.params.prompt, []),
						negativePrompt: negativePrompt(defaults, handle.params),
						width,
						height,
						seed: handle.params.seed ?? Math.floor(Math.random() * 2 ** 31),
						steps,
						...(asInit && given[0] != null && { initImage: given[0] }),
						...(!asInit && given.length > 0 && { refImages: given }),
						...(masked &&
							handle.mask && {
								maskImage: Buffer.from(handle.mask).toString("base64"),
							}),
						...(redrawing && { strength }),
						...(guided &&
							handle.guide && {
								controlImage: Buffer.from(handle.guide).toString("base64"),
								controlStrength: guided.strength,
								...(guided.preprocess && {
									imagePreprocess: guided.preprocess,
								}),
							}),
						cfgScale,
						sampler,
						flowShift: defaults.flowShift,
						previewInterval: previews(defaults, pictures.length)
							? (previewInterval(steps) ?? undefined)
							: undefined,
					},
					ctx.signal,
					runtime.variant.memoryBytes,
					(released) => this.warnIfSlow(runtime, ctx.signal, released),
				);
				return;
			} catch (error) {
				if (ctx.signal.aborted) throw error;
				// The server would not start; run the engine once instead.
			}
		}
		// Written for this run and removed after it: a run tried again
		// writes them anew.
		const written: string[] = [];
		const write = async (data: Uint8Array, name: string) => {
			const file = join(runtime.scratch, `${crypto.randomUUID()}${name}`);
			written.push(file);
			await Bun.write(file, data);
			return file;
		};
		try {
			const references: string[] = [];
			for (const picture of handle.pictures ?? []) {
				references.push(await write(picture.data, `.${picture.extension}`));
			}
			const mask = handle.mask && (await write(handle.mask, "-mask.png"));
			const guide = handle.guide && (await write(handle.guide, "-guide.jpg"));
			const hold = yield* this.store.gpu.acquire(
				runtime.variant.memoryBytes,
				ctx.signal,
			);
			try {
				// A model kept loaded may have been unloaded for this job: until
				// its engine exits, its memory is Hatchlight's, not other programs'.
				const warm = this.warm;
				if (warm) await warm.unloading(ctx.signal);
				yield* this.warnIfSlow(runtime, ctx.signal, () =>
					warm ? warm.unloadedBytes : 0,
				);
				yield* this.once(
					runtime,
					handle,
					ctx,
					output,
					path,
					references,
					mask,
					guide,
				);
			} finally {
				hold.release();
			}
		} finally {
			for (const file of written) await rm(file, { force: true });
		}
	}

	/**
	 * Says so when other programs leave too little graphics memory for the
	 * model, which would then spill over to the computer's and run many times
	 * slower. Called once the job holds the GPU, so what Hatchlight's own jobs
	 * use is accounted for: another Hatchlight's reservations, and the models
	 * this process unloaded whose engines are still exiting (`released`), are
	 * not other programs; this process's other holds are in use and not
	 * counted as free. When an engine exits during a reading, the reading may
	 * or may not show its memory freed, so it is read again; a reading that
	 * stays unsure, like a reservation that cannot be read, gives no warning.
	 * Each reading is given a moment and ends with a cancel.
	 */
	private async *warnIfSlow(
		runtime: LocalRuntime,
		signal: AbortSignal,
		released: () => number = () => 0,
	): AsyncIterable<ProviderEvent> {
		if (runtime.fit !== "gpu") return;
		for (let reading = 1; reading <= MEMORY_READINGS; reading++) {
			const before = released();
			const memory = await withinMs(
				this.freeMemory().catch(() => null),
				signal,
				MEMORY_READ_MS,
			);
			const own = released();
			if (own !== before) continue;
			const busyBytes = busyGpuMemory(
				memory,
				runtime.variant.memoryBytes,
				own + (await this.store.gpu.othersReserved()),
			);
			if (busyBytes != null) {
				yield {
					type: "progress",
					message:
						"Other programs are using graphics memory, so this may be slow",
					stage: "lowMemory",
					busyBytes,
				};
			}
			return;
		}
	}

	/** Runs the engine once for this job, with its LoRAs in one folder. */
	private async *once(
		runtime: LocalRuntime,
		handle: LocalHandle,
		ctx: ProviderContext,
		output: string,
		path: PathMapper,
		references: string[],
		mask: string | undefined,
		guide: string | undefined,
	): AsyncIterable<ProviderEvent> {
		const loras = await this.engineLoras(handle, runtime);
		try {
			yield* this.runOnce(
				runtime,
				handle,
				ctx,
				output,
				path,
				references,
				mask,
				loras.loras,
				guide,
			);
		} finally {
			await loras.done();
		}
	}

	private async *runOnce(
		runtime: LocalRuntime,
		handle: LocalHandle,
		ctx: ProviderContext,
		output: string,
		path: PathMapper,
		references: string[],
		mask: string | undefined,
		loras: EngineLora[],
		guide: string | undefined,
	): AsyncIterable<ProviderEvent> {
		const video = runtime.model.media === "video";
		const argv = [
			runtime.executable,
			...(await engineArguments(
				runtime,
				runtime.model.defaults,
				handle.params,
				output,
				path,
				references,
				handle.size,
				mask,
				loras,
				guide,
			)),
		];
		// The engine writes the picture as it forms, numbered from 000.
		const interval = video
			? null
			: previews(runtime.model.defaults, references.length)
				? previewInterval(handle.params.steps ?? runtime.model.defaults.steps)
				: null;
		const previewBase = output.replace(/\.png$/, "");
		const previewFile = (index: number) =>
			`${previewBase}-${String(index).padStart(3, "0")}.png`;
		let nextPreview = 0;
		if (interval != null) {
			argv.push(
				"--preview",
				"vae",
				"--preview-interval",
				String(interval),
				"--preview-path",
				await path(`${previewBase}-%03d.png`),
			);
		}

		yield { type: "progress", message: "Loading the model", stage: "loading" };
		const child = this.spawn(argv);
		// A killed process may not close its output; stop reading on abort.
		const aborted = new Promise<never>((_, reject) => {
			const stop = () => {
				child.kill();
				reject(ctx.signal.reason);
			};
			if (ctx.signal.aborted) stop();
			else ctx.signal.addEventListener("abort", stop, { once: true });
		});
		aborted.catch(() => {});
		const lines = child.output[Symbol.asyncIterator]();
		const tail: string[] = [];
		try {
			let last = -1;
			for (;;) {
				const next = await Promise.race([lines.next(), aborted]);
				if (next.done) break;
				const line = next.value;
				if (line.trim()) tail.push(line.trim());
				if (tail.length > 20) tail.shift();
				const sampling = samplingProgress(line);
				// The bar redraws many times a second; report whole percents.
				const fraction = sampling && sampling.step / sampling.steps;
				if (
					sampling &&
					fraction != null &&
					Math.floor(fraction * 100) !== last
				) {
					last = Math.floor(fraction * 100);
					// The newest picture the engine has finished writing, if any.
					let preview: { data: Uint8Array; mime: string } | undefined;
					while (interval != null) {
						const data = await Bun.file(previewFile(nextPreview))
							.bytes()
							.catch(() => null);
						if (!data || !completePng(data)) break;
						preview = { data, mime: "image/png" };
						nextPreview++;
					}
					yield {
						type: "progress",
						fraction,
						message: "Generating",
						stage: "generating",
						step: sampling.step,
						steps: sampling.steps,
						...(preview && { preview }),
					};
				}
			}
			const code = await Promise.race([child.exited, aborted]);
			if (code !== 0) {
				const reason = tail.filter((l) => /error|fail/i.test(l)).at(-1);
				const detail = reason?.replace(/^\[\w\]\s*/, "");
				// A crash may not happen twice (memory another program held, a
				// driver hiccup), and trying again costs nothing but time: once.
				const retry = { attempts: 2 };
				yield detail
					? {
							type: "failed",
							error: `The engine stopped: ${detail}`,
							code: "engineStopped",
							params: { reason: detail },
							retry,
						}
					: {
							type: "failed",
							error: `The engine stopped with code ${code}`,
							code: "engineExitCode",
							params: { code },
							retry,
						};
				return;
			}
			const data = await Bun.file(output)
				.bytes()
				.catch(() => null);
			const mime = data && sniffMime(data);
			if (!data || !mime) {
				yield {
					type: "failed",
					error: "The engine produced no result",
					code: "engineNoResult",
				};
				return;
			}
			yield { type: "completed", outputs: [{ data, mime }], costUsd: 0 };
		} finally {
			child.kill();
			await rm(output, { force: true });
			for (let i = 0; i <= nextPreview + PREVIEWS_PER_JOB; i++) {
				await rm(previewFile(i), { force: true });
			}
		}
	}

	/**
	 * The handle's LoRAs, found where the models folder is now. The engine
	 * reads them from one folder by id: with any from another app's folder,
	 * or with tensor names the engine would not know, they are all put in a folder of this job's, removed by `done`.
	 */
	private async engineLoras(
		handle: LocalHandle,
		runtime: LocalRuntime,
	): Promise<{ loras: EngineLora[]; done(): Promise<void> }> {
		const loras: (EngineLora & { rename: boolean })[] = [];
		let apart = false;
		for (const lora of handle.loras ?? []) {
			// Deleted since the job was asked for: say so, not a vague failure.
			const info = await this.store.loras.get(lora.id);
			const path = this.store.loras.path(lora.id);
			const flat =
				info.base === "z-image" &&
				(
					await readSafetensorsHeader(Bun.file(path), () =>
						this.store.loras.unreadable(),
					)
				).keys.some((key) => engineName(key) !== key);
			if (info.linked || flat) apart = true;
			loras.push({ ...lora, path, rename: flat });
		}
		if (!apart) return { loras, done: async () => {} };
		const folder = await lorasFolder(loras, {
			dir: jobLorasDir(runtime.scratch),
			cache: linkedLoraCache(runtime.scratch),
			throughWindows: runtime.throughWindows,
			links: this.links,
		});
		return {
			loras: loras.map(({ rename: _, ...lora }) => ({
				...lora,
				path: join(folder.dir, `${lora.id}.safetensors`),
			})),
			done: folder.remove,
		};
	}

	async cancel(): Promise<void> {
		// Aborting the job's signal already stops the engine.
	}

	/** Unloads a model kept loaded between pictures, unless a job uses it. */
	async unloadIdle(): Promise<void> {
		if (this.warm === false) return;
		// Windows lets go of the files only once the engine has exited.
		if (this.warm.unused) await this.warm.stopAndWait();
	}

	/** Unloads the model, so no engine outlives Hatchlight. */
	close(): void {
		if (this.warm) this.warm.stop();
		this.store.gpu.close();
	}
}
