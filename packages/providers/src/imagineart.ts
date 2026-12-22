import type {
	ModelSpec,
	ProviderAdapter,
	ProviderContext,
	ProviderEvent,
	ProviderRequest,
} from "@hatchlight/core";
import { errorMessage, type Fetch, refusal, send, sleep } from "./http";

const API = "https://api.imagine.art/v1";
const MAX_POLL_FAILURES = 5;

function spec(slug: string, name: string, aspectRatios: string[]): ModelSpec {
	return {
		id: `imagineart/${slug}`,
		providerId: "imagineart",
		providerModelId: slug,
		name,
		media: "image",
		operations: ["generate"],
		capabilities: {
			aspectRatios,
			seed: false,
			maxCount: 1,
			maxReferenceImages: 0,
		},
	};
}

const MODELS: ModelSpec[] = [
	spec("imagineart-2.0", "ImagineArt 2.0", [
		"1:1",
		"16:9",
		"9:16",
		"4:3",
		"3:4",
		"3:2",
		"2:3",
		"21:9",
		"4:5",
		"5:4",
	]),
	spec("imagineart-1.5-pro", "ImagineArt 1.5 Pro", [
		"1:1",
		"16:9",
		"9:16",
		"4:3",
		"3:4",
		"3:2",
		"2:3",
		"1:3",
		"3:1",
	]),
	spec("imagineart-1.5", "ImagineArt 1.5", [
		"1:1",
		"16:9",
		"9:16",
		"4:3",
		"3:4",
		"3:2",
		"2:3",
		"1:3",
		"3:1",
	]),
	spec("z-image-turbo", "Z-Image Turbo", [
		"1:1",
		"16:9",
		"9:16",
		"4:3",
		"3:4",
		"3:2",
		"2:3",
		"21:9",
		"1:3",
		"3:1",
	]),
];

export interface ImagineArtHandle {
	id: string;
}

interface Generation {
	id?: unknown;
	status?: unknown;
	images?: unknown;
	error?: unknown;
	message?: unknown;
}

/** The generation inside the envelope every ImagineArt answer wears. */
function generation(body: unknown): Generation {
	const data = (body as { data?: unknown } | null)?.data;
	return data && typeof data === "object" ? (data as Generation) : {};
}

export class ImagineArtProvider implements ProviderAdapter<ImagineArtHandle> {
	id = "imagineart";
	name = "ImagineArt";
	keyEnv = "IMAGINE_API_KEY";
	requiresKey = true;
	resumable = true;

	constructor(
		private fetch: Fetch = globalThis.fetch,
		// ImagineArt asks for a poll every three seconds for pictures.
		private pollMs = 3000,
	) {}

	listModels(): ModelSpec[] {
		return MODELS;
	}

	private headers(ctx: ProviderContext): Record<string, string> {
		return { authorization: `Bearer ${ctx.apiKey}` };
	}

	async submit(
		request: ProviderRequest,
		ctx: ProviderContext,
	): Promise<ImagineArtHandle> {
		const model = MODELS.find((m) => m.id === request.model.id);
		if (!model) {
			throw new Error(`Unknown ImagineArt model: ${request.model.id}`);
		}
		const response = await send(
			this.fetch,
			`${API}/image/generate`,
			{
				method: "POST",
				headers: {
					...this.headers(ctx),
					"content-type": "application/json",
				},
				body: JSON.stringify({
					model: model.providerModelId,
					input: {
						prompt: request.params.prompt,
						...(request.params.aspectRatio && {
							aspect_ratio: request.params.aspectRatio,
						}),
						...request.params.extras,
					},
				}),
				signal: ctx.signal,
			},
			this.name,
		);
		if (!response.ok) throw await refusal(response, this.name);
		const { id } = generation(await response.json());
		if (typeof id !== "string" || !id) {
			throw new Error("ImagineArt returned no generation id");
		}
		return { id };
	}

	async *events(
		handle: ImagineArtHandle,
		ctx: ProviderContext,
	): AsyncIterable<ProviderEvent> {
		// The id comes back from storage, so it is escaped into the path:
		// the key only ever goes to ImagineArt's own address.
		const url = `${API}/generations/${encodeURIComponent(handle.id)}/status`;
		const init = { headers: this.headers(ctx), signal: ctx.signal };
		let failures = 0;
		for (;;) {
			// The generation keeps running (and billing) whatever happens to
			// one poll, so a network error or a 429/5xx is retried first.
			const response = await this.fetch(url, init).catch((error) => {
				if (ctx.signal.aborted) throw error;
				return null;
			});
			if (!response || response.status === 429 || response.status >= 500) {
				if (++failures > MAX_POLL_FAILURES) {
					yield {
						type: "failed",
						error: response
							? await errorMessage(response)
							: "Lost the connection to ImagineArt",
						// The job may still finish there: trying again follows it.
						code: "connectionLost",
						params: { provider: this.name },
					};
					return;
				}
				await sleep(this.pollMs * 2 ** failures, ctx.signal);
				continue;
			}
			failures = 0;
			if (!response.ok) {
				yield { type: "failed", error: await errorMessage(response) };
				return;
			}
			const result = generation(await response.json());
			if (result.status === "completed") {
				const urls = (Array.isArray(result.images) ? result.images : [])
					.map((image) =>
						image && typeof image === "object"
							? (image as { url?: unknown }).url
							: null,
					)
					.filter((url): url is string => typeof url === "string");
				if (urls.length === 0) {
					yield {
						type: "failed",
						error: "ImagineArt returned no result",
					};
					return;
				}
				yield {
					type: "completed",
					outputs: urls.map((url) => ({ url })),
				};
				return;
			}
			if (result.status !== "pending" && result.status !== "processing") {
				yield {
					type: "failed",
					error:
						typeof result.error === "string" && result.error
							? result.error
							: typeof result.message === "string" && result.message
								? result.message
								: "The generation failed",
				};
				return;
			}
			yield {
				type: "progress",
				...(result.status === "pending"
					? { message: "Queued", stage: "queued" as const }
					: { message: "Generating", stage: "generating" as const }),
			};
			await sleep(this.pollMs, ctx.signal);
		}
	}
}
