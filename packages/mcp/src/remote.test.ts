import { afterEach, expect, test } from "bun:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { type ServerError, shortText } from "./client";
import {
	checkRemote,
	HatchlightClient,
	modeAt,
	remoteClient,
	remoteFetch,
	remoteGiven,
	remoteOrigin,
} from "./index";
import { startServer } from "./testing";
import { createMcpServer } from "./tools";

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
	for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});
const realServer = () => startServer(cleanups);

/** An agent connected through a client of `url` signed with `token`. */
async function agentOf(url: string, token: string) {
	// The fake models count as paid ones to the tools.
	const server = createMcpServer(remoteClient(url, token), {
		allowPaid: true,
		spendLimitUsd: null,
		pollMs: 5,
		files: false,
	});
	const [ours, theirs] = InMemoryTransport.createLinkedPair();
	await server.connect(ours);
	const client = new Client({ name: "test", version: "1" });
	await client.connect(theirs);
	cleanups.push(() => client.close());
	return async (name: string, args: Record<string, unknown> = {}) =>
		(await client.callTool({ name, arguments: args })) as CallToolResult;
}

const textOf = (result: CallToolResult) =>
	result.content
		.filter((c) => c.type === "text")
		.map((c) => c.text)
		.join("\n");

test("a server elsewhere is reached over https, or plain http only on this computer", () => {
	expect(remoteOrigin("https://nas.example/some/path")).toBe(
		"https://nas.example",
	);
	expect(remoteOrigin("http://127.0.0.1:4096")).toBe("http://127.0.0.1:4096");
	expect(remoteOrigin("http://localhost:4096")).toBe("http://localhost:4096");
	expect(remoteOrigin("http://[::1]:4096")).toBe("http://[::1]:4096");
	expect(() => remoteOrigin("http://nas.local:4096")).toThrow("--insecure");
	expect(() => remoteOrigin("http://127.0.0.1.nip.io")).toThrow("--insecure");
	expect(remoteOrigin("http://nas.local:4096", true)).toBe(
		"http://nas.local:4096",
	);
	expect(() => remoteOrigin("ftp://nas.example")).toThrow();
	expect(() => remoteOrigin("nas.example")).toThrow();
});

test("an agent uses a server elsewhere with a token, within its scopes", async () => {
	const { url, token } = await realServer();
	const call = await agentOf(url, token(["read", "generate"]).token);
	const models = await call("list_models");
	expect(textOf(models)).toContain("fake/alpha");
	const made = await call("generate", {
		prompt: "a lighthouse",
		models: ["fake/alpha"],
	});
	expect(made.isError).toBeUndefined();
	expect(made.content.some((c) => c.type === "image")).toBe(true);
	// Links lead to the server it uses.
	expect(textOf(made)).toContain(url);

	// A token that may only look cannot make anything.
	const looking = await agentOf(url, token(["read"]).token);
	expect(textOf(await looking("list_models"))).toContain("fake/alpha");
	const refused = await looking("generate", {
		prompt: "a lighthouse",
		models: ["fake/alpha"],
	});
	expect(refused.isError).toBe(true);
	expect(textOf(refused)).toContain("generate");
});

test("a wrong, revoked or expired token is refused at once", async () => {
	const { url, token, runtime, ownerId } = await realServer();
	const refused = (value: string) =>
		remoteClient(url, value)
			.models()
			.then(
				() => null,
				(error: ServerError) => error.status,
			);
	expect(await refused("hl_made-up")).toBe(401);
	const { token: revoked, view } = token(["read"]);
	expect(await refused(revoked)).toBeNull();
	runtime.accounts.revokeApiToken(ownerId, view.id);
	expect(await refused(revoked)).toBe(401);
	// Said in words a person acts on.
	await expect(checkRemote(remoteClient(url, revoked))).rejects.toThrow(
		"revoked or expired",
	);
	await expect(
		checkRemote(remoteClient(url, token(["generate"]).token)),
	).rejects.toThrow("read permission");
});

/** Serves what is told, and what signed each request. */
function stand(answer: (request: Request) => Response) {
	const seen: (string | null)[] = [];
	const server = Bun.serve({
		port: 0,
		hostname: "127.0.0.1",
		fetch: (request) => {
			seen.push(request.headers.get("authorization"));
			return answer(request);
		},
	});
	cleanups.push(() => server.stop(true));
	return { url: `http://127.0.0.1:${server.port}`, seen };
}

test("for agents, a redirect is followed without the token to another server", async () => {
	for (const status of [301, 302, 303, 307, 308]) {
		const other = stand(() => Response.json([]));
		const at = stand((request) =>
			new URL(request.url).pathname === "/api/models"
				? Response.redirect(`${other.url}/api/models`, status)
				: new Response(null, { status, headers: { location: "/api/models" } }),
		);
		const client = remoteClient(at.url, "hl_secret");
		expect(await client.models()).toEqual([]);
		expect([at.seen, other.seen]).toEqual([["Bearer hl_secret"], [null]]);
		// To the server itself it goes with it.
		expect(await client.providers()).toEqual([]);
		expect(at.seen).toEqual(Array(3).fill("Bearer hl_secret"));
		expect(other.seen).toEqual([null, null]);
	}
});

test("for commands, the token stays with its server", async () => {
	const other = stand(() => Response.json([]));
	const at = stand(() => Response.redirect(`${other.url}/api/models`));
	const fetch = remoteFetch(at.url, "hl_secret");
	const client = new HatchlightClient(at.url, fetch);
	for (const work of [
		() => client.models(),
		() => client.asset("ast_1"),
		() => client.upload(new Uint8Array(1)),
		() => client.events(new AbortController().signal).next(),
	]) {
		const error = await (work() as Promise<unknown>).catch((e) => e.message);
		expect(error).toEqual(expect.stringContaining("answers with a redirect"));
	}
	expect(at.seen).toEqual(Array(4).fill("Bearer hl_secret"));
	for (const address of [
		`${other.url}/api/models`,
		`${at.url}.example/api/models`,
		`${at.url.replace("http://", "http://x@")}.example/`,
		"/api/models",
	]) {
		await expect(fetch(address)).rejects.toThrow("Not an address of");
	}
	expect([at.seen.length, other.seen]).toEqual([4, []]);
});

test("an answer that should be short is not read without end", async () => {
	let sent = 0;
	const endless = (status: number, piece: number, wait: number) =>
		new Response(
			new ReadableStream({
				async pull(controller) {
					await Bun.sleep(wait);
					sent += piece;
					controller.enqueue(new Uint8Array(piece).fill(32));
				},
			}),
			{ status },
		);
	const large = stand(() => endless(500, 64 * 1024, 1));
	await expect(modeAt(large.url, 5000)).resolves.toBeNull();
	await expect(new HatchlightClient(large.url).models()).rejects.toThrow(
		"answered 500",
	);
	expect(sent).toBeLessThan(16 * 1024 * 1024);
	const slow = endless(500, 1, 20);
	const started = Date.now();
	expect(await shortText(slow, 100)).toBe("");
	const still = new Response(new ReadableStream({}));
	expect(await shortText(still, 100)).toBe("");
	const silent = stand(() => new Response(new ReadableStream({})));
	await expect(modeAt(silent.url, 100)).rejects.toThrow();
	expect(Date.now() - started).toBeLessThan(3000);
});

test("the server and token come from the options, else the environment", () => {
	const env = { HATCHLIGHT_URL: "https://a.example", HATCHLIGHT_TOKEN: "env" };
	expect(remoteGiven({}, env)).toEqual({
		url: "https://a.example",
		token: "env",
	});
	expect(remoteGiven({ token: "own" }, env).token).toBe("own");
	// The same server, written otherwise, has the same token.
	expect(remoteGiven({ url: "https://A.example/x" }, env).token).toBe("env");
	// What is around a token is not of it.
	expect(remoteGiven({ token: " own\r\n" }, env).token).toBe("own");
	expect(remoteGiven({}, { HATCHLIGHT_TOKEN: " own\n" }).token).toBe("own");
	expect(remoteGiven({}, { HATCHLIGHT_TOKEN: " " }).token).toBeUndefined();
	expect(() => remoteGiven({ token: " " }, env)).toThrow("--token is empty");
	expect(
		remoteGiven({ url: "https://b.example" }, { HATCHLIGHT_TOKEN: "env" }),
	).toEqual({ url: "https://b.example", token: "env" });
	expect(remoteGiven({}, { HATCHLIGHT_URL: "", HATCHLIGHT_TOKEN: "" })).toEqual(
		{},
	);
	expect(() => remoteGiven({ url: "" }, env)).toThrow("--url is empty");
	expect(() => remoteGiven({ token: "" }, env)).toThrow("--token is empty");
	expect(() => remoteGiven({ token: "two words" }, env)).toThrow("characters");
});
