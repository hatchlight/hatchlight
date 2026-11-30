import type {
	Asset,
	ConsistencyCheck,
	ConsistencyResult,
	CreateTurnInput,
	EngineEvent,
	GalleryItem,
	LibraryEntry,
	LocalModelEvent,
	LoraInfo,
	ModelSpec,
	ProviderStatus,
	Ranking,
	RankingQuery,
	Session,
	Settings,
	TrainerEvent,
	TurnView,
} from "@hatchlight/core/types";
import type { AssistantEvent, Reel, SessionDetail } from "@hatchlight/tools";

/** What the server tells of: jobs, models, the trainer and the assistant. */
export type ServerEvent =
	| EngineEvent
	| LocalModelEvent
	| TrainerEvent
	| AssistantEvent;

/** An error the Hatchlight server answered with. */
export class ServerError extends Error {
	constructor(
		message: string,
		readonly status: number,
		readonly code: string | null,
	) {
		super(message);
	}
}

/** The most an answer that says only a few things may take. */
const SHORT_BYTES = 1024 * 1024;

/** An answer's text, or none when it is too long or takes too long. */
export async function shortText(
	response: Response,
	timeoutMs = 10_000,
): Promise<string> {
	const reader = response.body?.getReader();
	if (!reader) return "";
	const parts: Uint8Array[] = [];
	let size = 0;
	let late = false;
	const timer = setTimeout(() => {
		late = true;
		void reader.cancel().catch(() => {});
	}, timeoutMs);
	try {
		for (;;) {
			const { value, done } = await reader.read();
			if (late) return "";
			if (done) return new TextDecoder().decode(Buffer.concat(parts));
			size += value.byteLength;
			if (size > SHORT_BYTES) {
				void reader.cancel().catch(() => {});
				return "";
			}
			parts.push(value);
		}
	} finally {
		clearTimeout(timer);
	}
}

/** What a terminal acts on: control, direction and invisible characters. */
export const UNSAFE =
	/[\p{Cc}\u2028\u2029\u202a-\u202e\u2066-\u2069\u200b\ufeff]/gu;

/** A text without those, but for tabs; its line ends go too. */
export const plain = (text: string) =>
	text.replace(UNSAFE, (c) => (c === "\t" ? c : " "));

/** What a response that is not a success says went wrong. */
async function refusal(response: Response): Promise<ServerError> {
	let body: { error?: string; code?: string } | null = null;
	try {
		body = JSON.parse(await shortText(response));
	} catch {
		// It says nothing that can be read: its status does.
	}
	return new ServerError(
		typeof body?.error === "string"
			? body.error
			: `Hatchlight answered ${response.status}`,
		response.status,
		body?.code ?? null,
	);
}

export type Fetch = (url: string, init?: RequestInit) => Promise<Response>;

/** Talks to a running Hatchlight server, over its HTTP API. */
export class HatchlightClient implements Reel {
	constructor(
		readonly baseUrl: string,
		// The global one: inside these parameters, `fetch` names this one.
		protected fetch: Fetch = (url, init) => globalThis.fetch(url, init),
	) {}

	protected async request<T>(path: string, init?: RequestInit): Promise<T> {
		const response = await this.fetch(`${this.baseUrl}${path}`, init);
		if (!response.ok) throw await refusal(response);
		// Some answers carry nothing, such as 202 Accepted and 204 No Content.
		const text = await response.text();
		return (text ? JSON.parse(text) : undefined) as T;
	}

	protected post = (path: string) =>
		this.request<void>(path, { method: "POST" });

	models = () => this.request<ModelSpec[]>("/api/models");
	providers = () => this.request<ProviderStatus[]>("/api/providers");
	session = (id: string) =>
		this.request<SessionDetail>(`/api/sessions/${encodeURIComponent(id)}`);

	createTurn = (input: CreateTurnInput) =>
		this.request<{ session: Session; turn: TurnView }>("/api/turns", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify(input),
		});

	upload = (data: Uint8Array) =>
		this.request<Asset>("/api/assets", { method: "POST", body: data });

	gallery = (options: { query?: string; limit?: number }) => {
		const search = new URLSearchParams();
		if (options.query) search.set("query", options.query);
		search.set("limit", String(options.limit ?? 20));
		return this.request<GalleryItem[]>(`/api/gallery?${search}`);
	};

	/** An asset's bytes and type. */
	async asset(id: string): Promise<{ data: Uint8Array; mime: string }> {
		const response = await this.fetch(
			`${this.baseUrl}/api/assets/${encodeURIComponent(id)}`,
		);
		if (!response.ok) {
			if (response.status !== 404) throw await refusal(response);
			throw new ServerError(
				`No picture or video with id ${id}`,
				response.status,
				"assetNotFound",
			);
		}
		return {
			data: new Uint8Array(await response.arrayBuffer()),
			mime: response.headers.get("content-type") ?? "application/octet-stream",
		};
	}

	/** How the person's picks rank the models they compared. */
	ranking = (query: RankingQuery = {}) => {
		const search = new URLSearchParams(
			Object.entries(query).filter(([, value]) => value != null),
		);
		return this.request<Ranking>(`/api/ranking?${search}`);
	};

	/** The person's characters and styles. */
	library = () => this.request<LibraryEntry[]>("/api/library");

	/** The LoRAs installed. */
	loras = () => this.request<LoraInfo[]>("/api/loras");

	/** The person's choices, such as hiding model names until a pick. */
	settings = () => this.request<Settings>("/api/settings");

	/** Whether a picture shows the same character as pictures of it. */
	checkConsistency = (check: ConsistencyCheck, signal?: AbortSignal) =>
		this.request<ConsistencyResult>("/api/consistency", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify(check),
			...(signal && { signal }),
		});

	/** Marks the best result of a turn; null clears it. */
	pick = (turnId: string, assetId: string | null) =>
		this.request<void>(`/api/turns/${encodeURIComponent(turnId)}/pick`, {
			method: "PUT",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ assetId }),
		});

	cancelJob = (id: string) =>
		this.post(`/api/jobs/${encodeURIComponent(id)}/cancel`);
	retryJob = (id: string) =>
		this.post(`/api/jobs/${encodeURIComponent(id)}/retry`);

	/**
	 * How jobs move, as the server tells it, until `signal` stops it.
	 * `onReady` is called once the server listens: nothing after it is missed.
	 */
	async *events(
		signal: AbortSignal,
		onReady?: () => void,
	): AsyncGenerator<ServerEvent> {
		const response = await this.fetch(`${this.baseUrl}/api/events`, {
			signal,
		});
		if (!response.ok || !response.body) return;
		let buffer = "";
		try {
			for await (const chunk of response.body.pipeThrough(
				new TextDecoderStream(),
			)) {
				// Over the whole buffer: a "\r\n" may come cut in two.
				buffer = (buffer + chunk).replaceAll("\r\n", "\n");
				for (;;) {
					const end = buffer.indexOf("\n\n");
					if (end < 0) break;
					const block = buffer.slice(0, end);
					buffer = buffer.slice(end + 2);
					if (block.split("\n").includes("event: ready")) onReady?.();
					const data = block
						.split("\n")
						.filter((line) => line.startsWith("data:"))
						.map((line) => line.slice(5).trimStart())
						.join("\n");
					if (!data) continue;
					const event = JSON.parse(data) as { type?: string };
					// The stream's own greetings carry no type.
					if (typeof event.type === "string") yield event as ServerEvent;
				}
			}
		} catch (error) {
			if (!signal.aborted) throw error;
		}
	}

	/** Where a person can see a session in the app. */
	sessionUrl = (id: string) => `${this.baseUrl}/#/s/${encodeURIComponent(id)}`;
}
