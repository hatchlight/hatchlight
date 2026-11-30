import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { type Fetch, HatchlightClient, plain, ServerError } from "./client";
import { connect } from "./connect";
import { refuseDotenv } from "./dotenv";
import { LOOPBACK, withoutProxy } from "./loopback";
import { createMcpServer, type McpOptions } from "./tools";

export {
	type Fetch,
	HatchlightClient,
	plain,
	ServerError,
	type ServerEvent,
} from "./client";
export {
	AccountsError,
	type Connection,
	connect,
	modeAt,
	running,
} from "./connect";
export { dotenvMention } from "./dotenv";
export { type McpCaller, type McpHttpOptions, mcpOverHttp } from "./http";
export { createMcpServer, type McpOptions } from "./tools";

export interface RunOptions extends McpOptions {
	dataDir: string;
	/** The program, and its script if any, that starts a Hatchlight server. */
	launcher: string[];
	/** Options the server is started with, such as its data directory. */
	serverArgs: string[];
}

/**
 * Serves the tools on standard input and output, for an agent to use, until
 * the agent closes them.
 */
export async function runMcp(options: RunOptions): Promise<void> {
	const { url } = await connect(
		options.dataDir,
		options.launcher,
		options.serverArgs,
	);
	await serve(new HatchlightClient(url), options);
}

export interface RemoteOptions extends McpOptions {
	/** The server's address, as people reach it. */
	url: string;
	/** An API token of the person the agent acts for. */
	token: string;
	/** Allows plain http to a server that is not on this computer. */
	insecure?: boolean;
}

/** How a server elsewhere is named, and what signs requests to it. */
export const REMOTE_OPTIONS = {
	url: { type: "string" },
	token: { type: "string" },
	insecure: { type: "boolean", default: false },
} as const;

/** The server and the token given, each of which may be missing. */
export interface RemoteGiven {
	url?: string;
	token?: string;
}

/**
 * The server and token named by the options, or else by the environment. An
 * empty option is refused rather than taken as not given, so a variable that
 * is not set does not lead to another server. A token is not used where a
 * file of the folder may decide where it goes.
 */
export function remoteGiven(
	values: RemoteGiven,
	env: Record<string, string | undefined>,
): RemoteGiven {
	for (const name of ["url", "token"] as const) {
		if (values[name]?.trim() === "") throw new Error(`--${name} is empty.`);
	}
	const url = values.url ?? (env.HATCHLIGHT_URL || undefined);
	const token = (values.token ?? env.HATCHLIGHT_TOKEN)?.trim() || undefined;
	if (token) refuseDotenv();
	if (token && !/^[\x21-\x7e]+$/.test(token)) {
		throw new Error("The token has characters no token has.");
	}
	return { ...(url && { url }), ...(token && { token }) };
}

/** A text without the tokens in it. */
export const redact = (text: string) =>
	text.replace(/hl_[A-Za-z0-9_-]{43}/g, "[token]");

/** Why something failed, in one line that is safe to show. */
export const reasonOf = (error: unknown) =>
	redact(plain(error instanceof Error ? error.message : String(error)));

/** A URL's origin, or null when it is not one. */
export function originOf(url: string): string | null {
	try {
		return new URL(url).origin;
	} catch {
		return null;
	}
}

/**
 * The server's origin, if it may be used: https, or plain http only to
 * this computer, or when `insecure` says so, since the token would cross
 * the network readable.
 */
export function remoteOrigin(url: string, insecure = false): string {
	let parsed: URL;
	try {
		parsed = new URL(url);
	} catch {
		throw new Error("The server's address is not a URL.");
	}
	if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
		throw new Error("The server's address is not an http or https URL.");
	}
	if (
		parsed.protocol === "http:" &&
		!LOOPBACK.test(parsed.hostname) &&
		!insecure
	) {
		throw new Error(
			`${parsed.origin} is plain http, so the token would cross the network readable. Use https, or pass --insecure if you accept that.`,
		);
	}
	return parsed.origin;
}

/** Requests signed with the token. */
function signedFetch(origin: string, token: string): Fetch {
	withoutProxy(origin);
	return (url, init) => {
		const headers = new Headers(init?.headers);
		headers.set("authorization", `Bearer ${token}`);
		// Else Bun writes the headers out when told to by the environment.
		const options = { ...init, headers, verbose: false };
		return globalThis.fetch(url, options);
	};
}

/**
 * Signed requests to one origin: none goes to another, not even when the
 * server redirects it there.
 */
export function remoteFetch(origin: string, token: string): Fetch {
	const signed = signedFetch(origin, token);
	return async (url, init) => {
		if (originOf(url) !== origin) {
			throw new Error(`Not an address of ${origin}`);
		}
		const response = await signed(url, { ...init, redirect: "manual" });
		if (response.status >= 300 && response.status < 400) {
			await response.body?.cancel();
			throw new Error(
				`${origin} answers with a redirect, which commands do not follow. Give the server's final address.`,
			);
		}
		return response;
	};
}

/** A client that signs every request with the token. */
export function remoteClient(origin: string, token: string): HatchlightClient {
	return new HatchlightClient(origin, signedFetch(origin, token));
}

/**
 * Serves the tools on standard input and output for a Hatchlight server
 * elsewhere, as the person whose token it is.
 */
export async function runRemoteMcp(options: RemoteOptions): Promise<void> {
	const origin = remoteOrigin(options.url, options.insecure);
	const client = remoteClient(origin, options.token);
	await checkRemote(client);
	await serve(client, options);
}

/**
 * Whether the server answers and takes the token: said at once, in words a
 * person acts on, rather than at the agent's first call.
 */
export async function checkRemote(client: HatchlightClient): Promise<void> {
	try {
		await client.models();
	} catch (error) {
		if (error instanceof ServerError && error.code === "tokenScope") {
			throw new Error(
				`The token cannot list models: give it the read permission. (${error.message})`,
			);
		}
		const problem = tokenProblem(error, client.baseUrl);
		throw problem ? new Error(problem) : error;
	}
}

/** Why a server did not take a token, or not for this, in words a person acts on. */
export function tokenProblem(error: unknown, origin: string): string | null {
	if (!(error instanceof ServerError)) return null;
	if (error.status === 401) {
		return `${origin} refused the token: it may be mistyped, revoked or expired. Make a new one in Settings > AI agents.`;
	}
	// What no token may do carries the same code as a missing permission.
	if (error.code === "tokenScope" && /needs the/.test(error.message)) {
		return `${error.message}: make one with that permission in Settings > AI agents.`;
	}
	if (
		error.code === "tokenScope" ||
		error.code === "forbidden" ||
		error.code === "passwordChangeRequired"
	) {
		return `${error.message}: sign in to ${origin} in a browser, or ask who runs it.`;
	}
	return null;
}

async function serve(client: HatchlightClient, options: McpOptions) {
	const server = createMcpServer(client, options);
	// The agent leaves by closing our input, which the transport does not
	// report: either way, this process ends, and a server it started with it.
	const closed = new Promise<void>((done) => {
		server.server.onclose = done;
		process.stdin.once("end", done);
		process.stdin.once("close", done);
	});
	await server.connect(new StdioServerTransport());
	await closed;
}
