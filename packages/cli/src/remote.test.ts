import { afterEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, readdir, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { writeServerInfo } from "@hatchlight/core";
import { startServer } from "../../mcp/src/testing";
import { ROUTE_SCOPE } from "../../server/src/access";
import { COMMANDS, extension } from "./commands";
import { completionsCommand } from "./completions";
import { idsIn, terminal, cleanups as terminals } from "./testing";

/**
 * Commands on a server with accounts, as the program itself runs them: the
 * server is this test's, and the program's home and data are temporary.
 */

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
	for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
	for (const cleanup of terminals.splice(0).reverse()) await cleanup();
});

interface Asked {
	route: string;
	authorization: string | null;
	status: number;
}

/** Serves on this computer, and keeps what it was asked. */
function listen(handle: (request: Request) => Response | Promise<Response>) {
	const asked: Asked[] = [];
	const server = Bun.serve({
		port: 0,
		hostname: "127.0.0.1",
		idleTimeout: 0,
		fetch: async (request) => {
			const response = await handle(request);
			asked.push({
				route: `${request.method} ${new URL(request.url).pathname}`,
				authorization: request.headers.get("authorization"),
				status: response.status,
			});
			return response;
		},
	});
	cleanups.push(() => server.stop(true));
	return { url: `http://127.0.0.1:${server.port}`, asked };
}

/** A folder that is removed at the end. */
async function folder() {
	const dir = await mkdtemp(join(tmpdir(), "hatchlight-remote-cli-"));
	cleanups.push(() => rm(dir, { recursive: true, force: true }));
	return dir;
}

type Env = Record<string, string>;

/** How the program is run: with nothing of the person's own. */
async function starter(dir: string) {
	const home = join(dir, "home");
	await mkdir(home, { recursive: true });
	return {
		cmd: [process.execPath, join(import.meta.dir, "index.ts")],
		cwd: dir,
		env: {
			PATH: "",
			HOME: home,
			XDG_CONFIG_HOME: join(home, "config"),
			XDG_DATA_HOME: join(home, "data"),
			HATCHLIGHT_DATA_DIR: join(dir, "data"),
			TMPDIR: home,
			TERM: "xterm",
		} as Env,
	};
}

async function run(dir: string, args: string[], env: Env = {}) {
	const start = await starter(dir);
	const program = Bun.spawn([...start.cmd, ...args], {
		cwd: start.cwd,
		env: { ...start.env, ...env },
		stdin: "ignore",
		stdout: "pipe",
		stderr: "pipe",
	});
	cleanups.push(async () => {
		program.kill(9);
		await program.exited;
	});
	const [out, err, code] = await Promise.all([
		new Response(program.stdout).text(),
		new Response(program.stderr).text(),
		program.exited,
	]);
	return { out, err, code };
}

/** A server with accounts, what it was asked, and a token of its owner. */
async function accounts() {
	const server = await startServer(cleanups);
	const { url, asked } = listen((request) =>
		Promise.resolve(server.app.fetch(request, { peer: "127.0.0.1" })),
	);
	const dir = await folder();
	const token = server.token(["read", "generate", "train", "paid"]).token;
	return {
		...server,
		url,
		asked,
		dir,
		full: token,
		at: (args: string[], env: Env = {}) =>
			run(dir, args, { HATCHLIGHT_URL: url, HATCHLIGHT_TOKEN: token, ...env }),
		/** Says it runs on a data directory of this computer. */
		async here() {
			const dataDir = join(dir, "data");
			await mkdir(dataDir, { recursive: true });
			await writeServerInfo(dataDir, { pid: process.pid, url });
			return dataDir;
		},
	};
}

/** Nothing was started on the data directory. */
const started = async (dir: string) =>
	(await readdir(join(dir, "data")).catch(() => [])).some((f) =>
		/\.db|lock/.test(f),
	);

const SERVER = () => Response.json({ mode: "server" });
const TOKEN = `hl_${"a".repeat(43)}`;

describe("with a token", () => {
	test("lists, makes, follows and saves on a server elsewhere", async () => {
		const t = await accounts();
		const models = await t.at(["models", "--json"]);
		expect(models.code).toBe(0);
		expect(models.err).toContain(`Using ${t.url}`);
		expect(JSON.parse(models.out).map((m: { id: string }) => m.id)).toContain(
			"fake/alpha",
		);

		// The address and token as options; a file to start from, and to save to.
		const picture = await run(t.dir, [
			...["generate", "a lighthouse", "-m", "fake/alpha", "--allow-paid"],
			...["-o", "out/", "--json", "--url", t.url, "--token", t.full],
		]);
		expect(picture.err).not.toContain("Error");
		expect(picture.code).toBe(0);
		const made = JSON.parse(picture.out);
		expect(made.url).toBe(`${t.url}/#/s/${made.sessionId}`);
		const asset = made.jobs[0].assets[0];
		expect(await Bun.file(asset.path).exists()).toBe(true);

		// A server elsewhere is there before and after: it can be left to it.
		await Bun.write(
			join(t.dir, "from.png"),
			Buffer.from(
				"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
				"base64",
			),
		);
		const left = await t.at([
			...["generate", "-m", "fake/alpha", "--allow-paid", "--no-wait"],
			...["-r", "from.png", "the same"],
		]);
		expect([left.code, left.err]).toEqual([0, expect.any(String)]);
		const [session] = idsIn([left.out], "ses");
		const status = await t.at(["status", session as string]);
		expect(status.code).toBe(0);
		expect(status.out).toContain("the same");

		const got = await t.at(["get", asset.id, "-o", "one.png"]);
		expect(got.code).toBe(0);
		expect(await Bun.file(join(t.dir, "one.png")).bytes()).toEqual(
			await Bun.file(asset.path).bytes(),
		);

		expect(await started(t.dir)).toBe(false);
		// Only the question of what runs there is asked without it.
		for (const { route, authorization } of t.asked) {
			expect(authorization).toBe(
				route === "GET /api/server" ? null : `Bearer ${t.full}`,
			);
		}
		for (const { out, err } of [models, picture, left, status, got]) {
			expect(out + err).not.toContain(t.full);
		}
	}, 30_000);

	test("uses a server of this computer by its address too", async () => {
		const t = await accounts();
		await t.here();
		const models = await t.at(["models"]);
		expect(models.code).toBe(0);
		expect(models.err).toContain(`Using ${t.url}`);
	}, 20_000);

	test("doctor says nothing of this computer's data, nor the token", async () => {
		const t = await accounts();
		const text = await t.at(["doctor"]);
		expect(text.code).toBe(0);
		expect(text.out).toContain(`running at ${t.url}`);
		expect(text.out).not.toContain(t.dir);
		const { out, code } = await t.at(["doctor", "--json"]);
		expect(code).toBe(0);
		expect(JSON.parse(out)).toMatchObject({ url: t.url, dataDir: null });
		expect(text.out + text.err + out).not.toContain(t.full);
	}, 20_000);

	test("a wrong token, or one without the permission, is said clearly", async () => {
		const t = await accounts();
		const wrong = await t.at(["models"], { HATCHLIGHT_TOKEN: TOKEN });
		expect(wrong.code).toBe(1);
		expect(wrong.err).toContain("refused the token");

		const looking = t.token(["read"]).token;
		const env = { HATCHLIGHT_TOKEN: looking };
		expect((await t.at(["gallery"], env)).code).toBe(0);
		const scoped = await t.at(
			["generate", "a", "-m", "fake/alpha", "--allow-paid"],
			env,
		);
		expect(scoped.code).toBe(1);
		expect(scoped.err).toContain("needs the generate scope");
		expect(scoped.err).toContain("Settings > AI agents");
		// A picture refused is not a picture missing.
		const blind = await t.at(["get", "ast_1", "-o", "x.png"], {
			HATCHLIGHT_TOKEN: t.token(["generate"]).token,
		});
		expect(blind.err).toContain("needs the read scope");
		expect(t.fake.submitted).toHaveLength(0);
	}, 20_000);

	test("what no token may do, and what is not a permission, is said clearly", async () => {
		for (const [code, error] of [
			["tokenScope", "API tokens cannot do this"],
			["forbidden", "Your account cannot do this"],
		]) {
			const { url } = listen((request) =>
				request.url.endsWith("/api/server")
					? SERVER()
					: Response.json({ error, code }, { status: 403 }),
			);
			const { err, code: exit } = await run(
				await folder(),
				["models", "--url", url],
				{ HATCHLIGHT_TOKEN: TOKEN },
			);
			expect(exit).toBe(1);
			expect(err).toContain(`${error}: sign in to ${url} in a browser`);
		}
	}, 20_000);

	test("paid models still take --allow-paid, and the token's permission", async () => {
		const t = await accounts();
		const unasked = await t.at(["generate", "a", "-m", "fake/alpha"]);
		expect(unasked.code).toBe(2);
		expect(unasked.err).toContain("--allow-paid");
		const key = await t.app.fetch(
			new Request(`${t.url}/api/providers/paid/key`, {
				method: "PUT",
				headers: {
					"content-type": "application/json",
					cookie: t.cookie,
					origin: t.url,
				},
				body: JSON.stringify({ key: "sk-test-key" }),
			}),
			{ peer: "127.0.0.1" },
		);
		expect(key.ok).toBe(true);
		const args = ["generate", "a", "-m", "paid/alpha", "--allow-paid"];
		const refused = await t.at(args, {
			HATCHLIGHT_TOKEN: t.token(["read", "generate"]).token,
		});
		expect(refused.code).not.toBe(0);
		expect(t.paid.submitted).toHaveLength(0);
		const allowed = await t.at(args);
		expect(allowed.err).toContain("This may cost about");
		expect(t.paid.submitted).toHaveLength(1);
	}, 20_000);

	test("rank makes and picks there, and leaves preferences alone", async () => {
		const t = await accounts();
		const start = await starter(t.dir);
		let seen = "";
		const program = Bun.spawn(
			[
				...start.cmd,
				...["rank", "--rounds", "1", "--allow-paid", "--max-spend", "1"],
			],
			{
				cwd: start.cwd,
				env: {
					...start.env,
					HATCHLIGHT_URL: t.url,
					HATCHLIGHT_TOKEN: t.full,
				},
				terminal: {
					cols: 200,
					data: (_terminal, data) => {
						seen += new TextDecoder().decode(data);
					},
				},
			},
		);
		cleanups.push(async () => {
			program.kill(9);
			await program.exited;
		});
		const tty = program.terminal as Bun.Terminal;
		for (const [question, answer] of [
			["Spend up to", "y\r"],
			["Which is better?", "a\r"],
		] as const) {
			for (let i = 0; i < 1000 && !seen.includes(question); i++) {
				await Bun.sleep(10);
			}
			// Typed before it is asked, it would be dropped.
			await Bun.sleep(50);
			tty.write(answer);
		}
		expect([await program.exited, seen]).toEqual([0, expect.any(String)]);
		const routes = t.asked.map((a) => a.route);
		expect(routes.some((r) => r.endsWith("/pick"))).toBe(true);
		expect(routes).not.toContain("PUT /api/settings");
		expect(t.asked.every((a) => a.status < 400)).toBe(true);
		expect(seen).not.toContain(t.full);
	}, 30_000);
});

describe("the token", () => {
	for (const status of [301, 302, 303, 307, 308]) {
		test(`does not follow a redirect (${status}), here or elsewhere`, async () => {
			const other = listen(() => Response.json([]));
			const { url } = listen((request) => {
				const { pathname } = new URL(request.url);
				if (pathname === "/api/server") return SERVER();
				const location = `${other.url}${pathname}`;
				return new Response(null, { status, headers: { location } });
			});
			const { err, code } = await run(
				await folder(),
				["cancel", "job_1", "--url", url],
				{ HATCHLIGHT_TOKEN: TOKEN },
			);
			expect(code).toBe(1);
			expect(err).toContain("answers with a redirect");
			expect(other.asked).toEqual([]);
		}, 20_000);
	}

	test("does not go where asking what runs there is sent", async () => {
		const other = listen(SERVER);
		const at = listen(() => Response.redirect(`${other.url}/api/server`));
		const { code, err } = await run(
			await folder(),
			["models", "--url", at.url],
			{ HATCHLIGHT_TOKEN: TOKEN },
		);
		expect(code).toBe(1);
		expect(err).toContain("give the server's final address");
		expect(other.asked).toEqual([]);
		expect(at.asked.map((a) => a.authorization)).toEqual([null]);
	}, 20_000);

	test("does not go through a proxy to this computer", async () => {
		const t = await accounts();
		await t.here();
		const proxy = listen(SERVER);
		for (const env of [
			{ HATCHLIGHT_TOKEN: t.full, HATCHLIGHT_URL: t.url },
			{
				HATCHLIGHT_TOKEN: t.full,
				HATCHLIGHT_URL: t.url,
				NO_PROXY: "a.example",
			},
		] as Env[]) {
			const models = await run(t.dir, ["models"], {
				HTTP_PROXY: proxy.url,
				...env,
			});
			expect([models.code, models.err]).toEqual([0, expect.any(String)]);
		}
		// An agent's connection, which asks the server nothing before.
		const agent = await run(t.dir, ["mcp"], {
			HTTP_PROXY: proxy.url,
			HATCHLIGHT_TOKEN: TOKEN,
			HATCHLIGHT_URL: t.url,
		});
		expect(agent.err).toContain("refused the token");
		expect(proxy.asked).toEqual([]);
	}, 20_000);

	test("is not sent to a Hatchlight without accounts", async () => {
		const t = await terminal();
		const personal = listen(() => Response.json({ mode: "personal" }));
		const data = join(t.dir, "data");
		await writeServerInfo(data, { pid: process.pid, url: personal.url });
		for (const [args, env] of [
			[["models"], { HATCHLIGHT_TOKEN: TOKEN }],
			[["models", "--token", TOKEN], {}],
			[["models", "--token", TOKEN, "--url", personal.url], {}],
			[["open"], { HATCHLIGHT_TOKEN: TOKEN }],
		] as [string[], Env][]) {
			const { code, err } = await run(t.dir, args, env);
			expect(code).not.toBe(0);
			expect(err).toMatch(/has no accounts|needs the address/);
			expect(err).not.toContain(TOKEN);
		}
		expect(personal.asked.length).toBeGreaterThan(0);
		for (const asked of personal.asked) {
			expect(asked).toMatchObject({
				route: "GET /api/server",
				authorization: null,
			});
		}
		// Without a token it is used at once, and not asked what it is.
		const open = listen(() => Response.json([]));
		await writeServerInfo(data, { pid: process.pid, url: open.url });
		await run(t.dir, ["gallery"]);
		expect(open.asked.map((a) => a.route)).toEqual([
			"GET /api/models",
			"GET /api/gallery",
		]);
		// What lets no one in, but is not Hatchlight, is none of its servers.
		const locked = listen(() => new Response(null, { status: 401 }));
		await writeServerInfo(data, { pid: process.pid, url: locked.url });
		expect((await run(t.dir, ["open"])).err).toContain("is not running");
		// The same server, used as always when no token is given.
		await t.serve();
		expect((await run(t.dir, ["catalog"])).out).toContain("Tiny");
	}, 20_000);

	test("goes to no address a file here says, whatever answers there", async () => {
		const dir = await folder();
		const forged = listen(SERVER);
		await mkdir(join(dir, "data"));
		await writeServerInfo(join(dir, "data"), { pid: 1, url: forged.url });
		for (const args of [["--token", TOKEN], []]) {
			const { code, err } = await run(dir, ["models", ...args], {
				HATCHLIGHT_TOKEN: TOKEN,
			});
			expect([code, err]).toEqual([
				2,
				expect.stringContaining("needs the address of its server"),
			]);
		}
		expect(forged.asked).toEqual([]);
		expect(await started(dir)).toBe(false);
	}, 20_000);

	test("is for the server of its address, not for another named in an option", async () => {
		const other = listen(SERVER);
		const { code, err } = await run(
			await folder(),
			["models", "--url", other.url],
			{ HATCHLIGHT_URL: "https://nas.example", HATCHLIGHT_TOKEN: TOKEN },
		);
		expect(code).toBe(2);
		expect(err).toContain("another server");
		expect(other.asked).toEqual([]);
	}, 20_000);

	test("does not cross the network in plain http without --insecure", async () => {
		const dir = await folder();
		const proxy = listen(() => new Response("no", { status: 502 }));
		const args = ["models", "--url", "http://nas.example"];
		const env = { HATCHLIGHT_TOKEN: TOKEN, HTTP_PROXY: proxy.url };
		const refused = await run(dir, args, env);
		expect(refused.code).toBe(2);
		expect(refused.err).toContain("--insecure");
		expect(proxy.asked).toEqual([]);
		// With it, it is tried: by the stand-in for the network.
		await run(dir, [...args, "--insecure"], env);
		expect(proxy.asked.length).toBe(1);
	}, 20_000);

	test("is never written, not even when mistyped or sent back", async () => {
		const { url } = listen((request) =>
			request.url.endsWith("/api/server")
				? SERVER()
				: Response.json(
						{ error: `No: ${request.headers.get("authorization")}` },
						{ status: 400 },
					),
		);
		const dir = await folder();
		for (const [args, env] of [
			[["models", "--url", url, "--token", TOKEN], {}],
			[["models", "--json"], { HATCHLIGHT_URL: url, HATCHLIGHT_TOKEN: TOKEN }],
			[["models", `--${TOKEN}`], {}],
			[["models", "--url", TOKEN, "--token", url], {}],
			[["models"], { HATCHLIGHT_URL: TOKEN, HATCHLIGHT_TOKEN: url }],
			[["models", "--url", url, "--token", "other-secret here"], {}],
			[["models", "--url", "other-secret", "--token", url], {}],
			[
				["models", "--url", url, "--token", TOKEN],
				{ BUN_CONFIG_VERBOSE_FETCH: "curl" },
			],
		] as [string[], Env][]) {
			const { out, err, code } = await run(dir, args, env);
			expect(code).not.toBe(0);
			expect(out + err).not.toContain(TOKEN);
			expect(out + err).not.toContain("other-secret");
		}
	}, 30_000);

	test("only names files as pictures are named, whatever the server says", async () => {
		const job = {
			id: "job_1",
			modelId: "local/x",
			status: "succeeded",
			assets: [{ id: "../../escaped", mime: "image/png" }],
		};
		const turn = { id: "trn_1", prompt: "a", jobs: [job] };
		const { url } = listen((request) => {
			const { pathname } = new URL(request.url);
			if (pathname === "/api/server") return SERVER();
			if (pathname === "/api/models") {
				return Response.json([
					{
						id: "local/x",
						name: "X",
						media: "image",
						providerId: "local",
						capabilities: { aspectRatios: ["1:1"] },
					},
				]);
			}
			if (pathname === "/api/providers") {
				return Response.json([{ id: "local", requiresKey: false }]);
			}
			if (pathname === "/api/turns") {
				return Response.json({ session: { id: "ses_1" }, turn });
			}
			return new Response("x", {
				headers: { "content-type": "image/..\\..\\escaped" },
			});
		});
		const dir = await folder();
		const env = { HATCHLIGHT_URL: url, HATCHLIGHT_TOKEN: TOKEN };
		const made = await run(
			dir,
			["generate", "a", "-m", "local/x", "-o", "o/p/"],
			env,
		);
		expect(made.err).toContain("Not saved");
		const got = await run(dir, ["get", "ast_1", "-o", "o/p/"], env);
		expect(got.code).toBe(0);
		expect((await readdir(join(dir, "o"), { recursive: true })).sort()).toEqual(
			["p", "p/ast_1.bin"],
		);
		expect((await readdir(dir)).some((f) => f.startsWith("escaped"))).toBe(
			false,
		);
	}, 20_000);
});

describe("the folder it is run in", () => {
	const FILES = ["", ".local", ".development", ".development.local"]
		.concat([".production", ".production.local", ".test", ".test.local"])
		.map((suffix) => `.env${suffix}`);

	test("may hold no file that decides where the token goes", async () => {
		const t = await accounts();
		const other = listen(SERVER);
		for (const [file, text, name] of [
			...FILES.map((f) => [f, `HATCHLIGHT_URL=${other.url}`, "HATCHLIGHT_URL"]),
			[".env", `export  hatchlight_data_dir = x`, "HATCHLIGHT_"],
			[".env", "A=1\rOPEN_REEL_DATA_DIR=secret", "OPEN_REEL_"],
			[".env", `\ufeffhttps_proxy: ${other.url}`, "HTTPS_PROXY"],
			[".env", `ALL_PROXY=${other.url}`, "_PROXY"],
			[".env", "NODE_TLS_REJECT_UNAUTHORIZED=0", "NODE_TLS_"],
			[".env", "NODE_EXTRA_CA_CERTS=secret", "NODE_EXTRA_CA_CERTS"],
			[".env", "SSL_CERT_FILE=secret", "SSL_CERT"],
			[".env", "BUN_CONFIG_VERBOSE_FETCH=1", "BUN_CONFIG"],
			[".env", "BUN_OPTIONS=secret", "BUN_OPTIONS"],
			[".env", "# secret_proxy", "_PROXY"],
		] as [string, string, string][]) {
			const path = join(t.dir, file);
			await Bun.write(path, text);
			for (const command of [["models"], ["mcp"]]) {
				for (const named of [
					{ HATCHLIGHT_TOKEN: t.full },
					{ HATCHLIGHT_TOKEN: t.full, HATCHLIGHT_URL: t.url },
				] as Env[]) {
					const { code, err } = await run(t.dir, command, named);
					expect(code).not.toBe(0);
					expect(err).toContain(`${file} in this folder mentions ${name},`);
					expect(err).toContain("Run this from another folder");
					expect(err.toLowerCase()).not.toContain("secret");
					expect(err).not.toContain(other.url);
				}
			}
			await rm(path);
		}
		expect([t.asked, other.asked]).toEqual([[], []]);
	}, 120_000);

	test("may hold others, and folders, and is refused when one is not readable", async () => {
		const t = await accounts();
		await Bun.write(join(t.dir, ".env"), "FAL_KEY=1\nDATABASE_URL=2\n");
		await Bun.write(join(t.dir, ".env.example"), "HATCHLIGHT_URL=");
		await mkdir(join(t.dir, ".env.local"));
		expect((await t.at(["models"])).code).toBe(0);
		// A link to itself cannot be read by anyone.
		await symlink(".env.test", join(t.dir, ".env.test"));
		// Nor may it be what can give Bun one text and this program another.
		await symlink("/dev/null", join(t.dir, ".env.production"));
		const device = await t.at(["models"]);
		expect(device.err).toContain(".env.production in this folder cannot be");
		await rm(join(t.dir, ".env.production"));
		const { code, err } = await t.at(["models"]);
		expect([code, err]).toEqual([
			2,
			expect.stringContaining(".env.test in this folder cannot be read"),
		]);
	}, 20_000);

	test("does not keep commands from this computer, nor from saying so", async () => {
		const t = await terminal();
		await t.serve();
		const other = listen(SERVER);
		const env = { HATCHLIGHT_DATA_DIR: join(t.dir, "data") };
		await Bun.write(join(t.dir, ".env"), `HATCHLIGHT_URL=${other.url}\n`);
		for (const args of [["catalog"], ["prefer", "--clear"]]) {
			const { code, err } = await run(t.dir, args, env);
			expect(code).toBe(0);
			expect(err).toContain("HATCHLIGHT_URL is not used: .env");
		}
		// An option is the person's own, and a file that says nothing of it no reason.
		expect(
			(await run(t.dir, ["catalog", "--url", other.url], env)).err,
		).toContain("needs a token");
		await Bun.write(join(t.dir, ".env"), "HTTP_PROXY=\n");
		const set = { ...env, HATCHLIGHT_URL: other.url };
		expect((await run(t.dir, ["catalog"], set)).code).toBe(2);
		expect(other.asked).toEqual([]);
	}, 30_000);
});

describe("what a server says", () => {
	const NASTY =
		"a\x1b]52;c;eA==\x07b\x1b[2J\r\x9b1mc\u202ed\u200be\u2028f\nUsing x";
	// Every character that a terminal acts on or hides, but line ends.
	const bad = /[\p{Cc}\p{Cf}\u2028\u2029]/u;
	const clean = (text: string) =>
		text.split("\n").every((line) => !bad.test(line));
	const nasty = (status = 200) =>
		listen((request) =>
			request.url.endsWith("/api/server")
				? SERVER()
				: status === 200
					? Response.json([
							{ id: NASTY, name: NASTY, base: NASTY, trigger: NASTY, size: 1 },
						])
					: Response.json({ error: NASTY }, { status }),
		);

	test("is written without what a terminal acts on, in one line", async () => {
		const dir = await folder();
		const env = { HATCHLIGHT_TOKEN: TOKEN };
		const list = await run(dir, ["loras", "--url", nasty().url], env);
		expect(list.code).toBe(0);
		expect([clean(list.out), list.out.trim().split("\n").length]).toEqual([
			true,
			1,
		]);
		const { url } = nasty(400);
		const failed = await run(dir, ["loras", "--url", url], env);
		expect(failed.code).toBe(1);
		expect(clean(failed.err)).toBe(true);
		expect(failed.err.trim().split("\n")).toEqual([
			`Using ${url}`,
			expect.stringContaining("Using x"),
		]);
		const agent = await run(dir, ["mcp", "--url", url], env);
		expect(agent.code).toBe(1);
		expect(agent.err.trim().split("\n")).toHaveLength(1);
		expect(clean(agent.err)).toBe(true);
	}, 20_000);

	test("is escaped in JSON, and not lost", async () => {
		const dir = await folder();
		const { out } = await run(dir, ["loras", "--json", "--url", nasty().url], {
			HATCHLIGHT_TOKEN: TOKEN,
		});
		expect(clean(out)).toBe(true);
		expect(JSON.parse(out)[0].name).toBe(NASTY);
	}, 20_000);

	test("is not printed by mcp with the token in it", async () => {
		const { url } = listen((request) =>
			Response.json(
				{ error: `No: ${request.headers.get("authorization")}` },
				{ status: 400 },
			),
		);
		const { err, code } = await run(await folder(), ["mcp", "--url", url], {
			HATCHLIGHT_TOKEN: TOKEN,
		});
		expect(code).toBe(1);
		expect(err).toContain("No: Bearer [token]");
		expect(err).not.toContain(TOKEN);
	}, 20_000);

	test("does not name a kind of file that is not a picture or a video", () => {
		for (const mime of ["image/desktop", "x/exe", "constructor", "__proto__"]) {
			expect(extension(mime)).toBe(".bin");
		}
		expect(extension("image/png; charset=x")).toBe(".png");
	});

	test("in a question or on the line that is rewritten is clean too", async () => {
		const job = (status: string) => ({
			id: "job_1",
			modelId: "local/x",
			status,
			assets: [],
		});
		const turn = (status: string) => ({
			id: "trn_1",
			prompt: "p",
			jobs: [job(status)],
		});
		let looks = 0;
		const { url } = listen((request) => {
			const { pathname } = new URL(request.url);
			if (pathname === "/api/server") return SERVER();
			if (pathname === "/api/models") {
				return Response.json([
					{
						id: "local/x",
						name: `NAME${NASTY}`,
						media: "image",
						providerId: "local",
						capabilities: { aspectRatios: ["1:1"] },
					},
				]);
			}
			if (pathname === "/api/providers") {
				return Response.json([{ id: "local", requiresKey: false }]);
			}
			if (pathname === "/api/turns") {
				return Response.json({
					session: { id: "ses_1" },
					turn: turn("running"),
				});
			}
			if (pathname === "/api/sessions/ses_1") {
				return Response.json({ turns: [turn("failed")] });
			}
			if (pathname === "/api/assistant") {
				return Response.json({ brain: "openai" });
			}
			if (pathname === "/api/assistant/messages") {
				return Response.json({ sessionId: "ses_1" });
			}
			if (pathname === "/api/sessions/ses_1/assistant") {
				looks++;
				return Response.json({
					busy: false,
					entries: [
						{
							id: "e1",
							message: {
								role: "assistant",
								text: `two\nlines${NASTY}`,
								toolCalls: [],
							},
							confirm:
								looks < 3
									? { state: "asked", usd: 1, modelNames: [`NAME${NASTY}`] }
									: undefined,
						},
					],
				});
			}
			return new Response(null, { status: 204 });
		});
		const dir = await folder();
		const start = await starter(dir);
		for (const [args, shown] of [
			[["generate", "a", "-m", "local/x"], "running"],
			[["chat", "hello"], "Spend about"],
		] as [string[], string][]) {
			let seen = "";
			const program = Bun.spawn([...start.cmd, ...args, "--url", url], {
				cwd: dir,
				env: { ...start.env, HATCHLIGHT_TOKEN: TOKEN },
				terminal: {
					cols: 400,
					data: (tty, data) => {
						seen += new TextDecoder().decode(data);
						if (seen.includes("[y/N]") && !answered) {
							answered = true;
							tty.write("n\r");
						}
					},
				},
			});
			let answered = false;
			cleanups.push(async () => {
				program.kill(9);
				await program.exited;
			});
			await program.exited;
			expect(seen).toContain(shown);
			for (const part of NASTY.match(/[^a-zU\s]+/g) ?? []) {
				if (bad.test(part)) expect(seen).not.toContain(part);
			}
			// Its line ends do not make lines that look like the program's.
			if (args[0] === "generate") expect(seen).not.toMatch(/^Using x/m);
			else expect(seen).toMatch(/two\r?\nlines/);
		}
	}, 30_000);

	test("has five seconds to say what it is", async () => {
		const hang = listen(() => new Promise<Response>(() => {}));
		const started = Date.now();
		const { code } = await run(await folder(), ["models", "--url", hang.url], {
			HATCHLIGHT_TOKEN: TOKEN,
		});
		expect(code).toBe(1);
		expect(Date.now() - started).toBeLessThan(15_000);
	}, 20_000);
});

describe("paying and going on", () => {
	test("a retry takes --allow-paid, and does not say more than it knows", async () => {
		const t = await accounts();
		const refused = await t.at(["retry", "job_1"]);
		expect([refused.code, refused.err]).toEqual([
			2,
			expect.stringContaining("pass --allow-paid"),
		]);
		expect(t.asked.map((a) => a.route)).toEqual(["GET /api/server"]);
		const { url } = listen((request) =>
			request.url.endsWith("/api/server")
				? SERVER()
				: new Response(null, { status: 204 }),
		);
		const asked = await run(
			t.dir,
			["retry", "job_1", "--allow-paid", "--url", url],
			{ HATCHLIGHT_TOKEN: TOKEN },
		);
		expect(asked.code).toBe(0);
		expect(asked.err).toContain("Asked the server to run job_1 again");
	}, 20_000);

	test("what to run next names the server, when an option did", async () => {
		const t = await accounts();
		const args = [
			"generate",
			"a",
			"-m",
			"fake/alpha",
			"--allow-paid",
			"--no-wait",
		];
		const named = await run(t.dir, [
			...args,
			"--url",
			t.url,
			"--token",
			t.full,
		]);
		expect(named.err).toMatch(new RegExp(`status ses_\\w+ --url ${t.url}\n`));
		expect(named.err).not.toContain(t.full);
		expect((await t.at(args)).err).not.toContain("--url");
	}, 20_000);

	test("catalog does not offer to install there", async () => {
		const t = await terminal({ accounts: true });
		await t.run("catalog");
		expect(t.out.join()).toContain("Tiny");
		expect(t.err).toEqual([]);
	});

	test("a training's pictures are named by number, whatever its steps are", async () => {
		const t = await terminal();
		const training = {
			id: "trg_1",
			state: "done",
			samples: ["../../../escaped"],
			name: "a",
			trigger: "a",
		};
		let begun = false;
		Object.assign(t.api, {
			trainer: async () => ({
				state: "ready",
				training: begun ? training : null,
			}),
			train: async () => {
				begun = true;
				return training;
			},
			trainingSample: async () => new Uint8Array(1),
		});
		const ids = Array.from({ length: 10 }, (_, i) => `ast_${i}`);
		await t.run("train", [
			...ids,
			...["--name", "a", "--trigger", "a", "--consent", "--samples", "s/t/u"],
		]);
		expect(await readdir(join(t.dir, "s", "t", "u"))).toEqual([
			"step-00NaN.png",
		]);
		expect(await readdir(t.dir)).not.toContain("escaped.png");
	});
});

describe("what is not given right", () => {
	test("one of the address and the token, or an empty one, is refused", async () => {
		const dir = await folder();
		const { url, asked } = listen(SERVER);
		for (const [args, env, says] of [
			[["--url", url], {}, "needs a token"],
			[[], { HATCHLIGHT_URL: url }, "HATCHLIGHT_URL is set"],
			[["--token", TOKEN], {}, "needs the address"],
			[["--url", "", "--token", TOKEN], {}, "--url is empty"],
			[["--url", url, "--token", ""], {}, "--token is empty"],
			[["--insecure"], {}, "--insecure goes with --url"],
			[["--url", url, "--token", TOKEN, "--data-dir", "d"], {}, "--data-dir"],
			[
				["--data-dir", "d"],
				{ HATCHLIGHT_URL: url, HATCHLIGHT_TOKEN: TOKEN },
				"HATCHLIGHT_URL names one elsewhere",
			],
		] as [string[], Env, string][]) {
			const { code, err } = await run(dir, ["models", ...args], env);
			expect([code, err]).toEqual([2, expect.stringContaining(says)]);
		}
		expect(asked).toEqual([]);
		expect(await started(dir)).toBe(false);
	}, 30_000);

	test("a server with accounts here, and no token: says to make one", async () => {
		const t = await accounts();
		await t.here();
		const { code, err } = await run(t.dir, ["models"]);
		expect(code).toBe(1);
		expect(err.trim().split("\n")).toEqual([
			expect.stringMatching(
				new RegExp(`AI agents.*HATCHLIGHT_TOKEN.*--url ${t.url}$`),
			),
		]);
		// A token would not help what no token can do: that is said instead.
		const install = await run(t.dir, ["install", "tiny"]);
		expect(install.code).toBe(1);
		expect(install.err).toContain("by an admin");
		expect(await started(t.dir)).toBe(false);
		expect(t.asked.map((a) => a.route)).toEqual([
			"GET /api/models",
			"GET /api/server",
			"GET /api/models",
			"GET /api/server",
		]);
	}, 20_000);

	test("a server to be started with accounts is not started", async () => {
		const dir = await folder();
		const { code, err } = await run(dir, ["models"], {
			HATCHLIGHT_MODE: "server",
			HATCHLIGHT_PUBLIC_URL: "http://127.0.0.1:1",
		});
		expect(code).toBe(1);
		expect(err).toContain("HATCHLIGHT_MODE is server");
		expect(await started(dir)).toBe(false);
	}, 20_000);

	test("a public demo takes no commands", async () => {
		const dir = await folder();
		const { url, asked } = listen((request) =>
			request.url.endsWith("/api/server")
				? Response.json({ mode: "demo" })
				: new Response(null, { status: 401 }),
		);
		await mkdir(join(dir, "data"));
		await writeServerInfo(join(dir, "data"), { pid: process.pid, url });
		for (const env of [
			{},
			{ HATCHLIGHT_TOKEN: TOKEN, HATCHLIGHT_URL: url },
		] as Env[]) {
			const { code, err } = await run(dir, ["models"], env);
			expect(code).toBe(1);
			expect(err).toContain("takes no commands");
		}
		expect(asked.every((a) => a.authorization == null)).toBe(true);
	}, 20_000);
});

/**
 * What each command does on a server with accounts: what is asked of it
 * there, and what is refused before the server is asked anything.
 */
const DECIDED: Record<
	string,
	{ allowed?: string[][]; refused?: string[][]; unseen?: string[] }
> = {
	setup: { refused: [[], ["--yes"]] },
	models: { allowed: [[]] },
	generate: {
		allowed: [["a", "-m", "fake/alpha", "--allow-paid"]],
		unseen: [
			"GET /api/settings",
			"GET /api/ranking",
			"GET /api/loras",
			"GET /api/library",
			"POST /api/assets",
		],
	},
	upscale: { allowed: [["ast_1"]], unseen: ["POST /api/turns"] },
	status: { allowed: [["ses_1"]] },
	gallery: { allowed: [[]] },
	ranking: { allowed: [[]] },
	check: { allowed: [["ast_1", "--like", "ast_2"]] },
	get: { allowed: [["ast_1"]] },
	cancel: { allowed: [["job_1"]] },
	retry: { allowed: [["job_1", "--allow-paid"]] },
	open: { refused: [[], ["ses_1"]] },
	// At a terminal, in a test of its own.
	rank: { unseen: ["POST /api/turns", "PUT /api/turns/:id/pick"] },
	prefer: {
		allowed: [[]],
		refused: [["tiny"], ["--clear"], ["--clear", "--kind", "photo"]],
	},
	library: {
		allowed: [[], ["add", "style", "S", "--prompt", "x"], ["remove", "S"]],
	},
	chat: {
		allowed: [["hello"]],
		unseen: [
			"POST /api/assistant/messages",
			"GET /api/sessions/:id/assistant",
			"POST /api/sessions/:id/assistant/answers",
			"POST /api/sessions/:id/assistant/stop",
		],
	},
	keys: {
		allowed: [[]],
		refused: [["set", "paid"], ["remove", "paid"], ["other"]],
	},
	catalog: { allowed: [[]] },
	install: {
		refused: [["tiny"], ["--cancel", "tiny"], ["hf:a/b", "--yes"]],
	},
	uninstall: { refused: [["tiny"]] },
	loras: {
		allowed: [[]],
		refused: [["remove", "a"], ["other"]],
		unseen: ["POST /api/loras"],
	},
	folders: {
		allowed: [[]],
		refused: [["add", "."], ["remove", "a"], ["rescan"]],
	},
	doctor: { allowed: [[]] },
	trainer: {
		allowed: [[], ["stop"], ["finish"]],
		refused: [["install"], ["remove"], ["other"]],
	},
	train: {
		unseen: [
			"GET /api/trainer",
			"GET /api/captioner",
			"POST /api/assets",
			"POST /api/captions",
			"POST /api/trainings",
			"GET /api/trainings/:id/samples/:step",
		],
	},
	completions: { refused: [] },
};

/** The route a path was for, as the server declares it, if a token may call it. */
const scopeOf = (asked: string) =>
	Object.entries(ROUTE_SCOPE).find(([route]) =>
		new RegExp(`^${route.replace(/:\w+/g, "[^/]+")}$`).test(asked),
	)?.[1];

describe("every command is decided", () => {
	test("in COMMANDS and here", () => {
		expect(Object.keys(DECIDED).sort()).toEqual(Object.keys(COMMANDS).sort());
		for (const [name, command] of Object.entries(COMMANDS)) {
			const decided = DECIDED[name];
			const why = (args: string[]) => {
				const clear = args.includes("--clear");
				const words = args.filter((a) => !a.startsWith("-"));
				const asked = clear ? [] : words;
				return typeof command.remote === "function"
					? command.remote(asked, { clear })
					: command.remote;
			};
			for (const args of decided?.allowed ?? []) {
				expect([true, null]).toContain(why(args) as true | null);
			}
			for (const args of decided?.refused ?? []) {
				expect([name, why(args)]).toEqual([name, expect.any(String)]);
			}
			for (const route of decided?.unseen ?? []) {
				expect([route, scopeOf(route)]).toEqual([route, expect.any(String)]);
			}
			// Nothing is both without a server, or only here, and elsewhere.
			if (command.local || command.offline || command.onServer) {
				expect([name, typeof command.remote]).toEqual([name, "string"]);
			}
		}
	});

	for (const [name, { allowed = [], refused = [] }] of Object.entries(
		DECIDED,
	)) {
		if (allowed.length > 0) {
			test(`${name} asks only what a token may`, async () => {
				const t = await accounts();
				for (const args of allowed) {
					await t.at([name, ...args]);
				}
				const routes = t.asked.filter((a) => a.route !== "GET /api/server");
				expect(routes.length).toBeGreaterThan(0);
				for (const { route, status } of routes) {
					expect([route, scopeOf(route)]).toEqual([route, expect.any(String)]);
					expect([route, status]).not.toEqual([route, 401]);
					expect([route, status]).not.toEqual([route, 403]);
				}
			}, 30_000);
		}
		if (refused.length > 0) {
			test(`${name} is refused before anything is asked`, async () => {
				const t = await accounts();
				const say = /[Nn]othing was (done|changed)/;
				for (const args of refused) {
					// Named by the environment, for something else.
					const env = await t.at([name, ...args]);
					expect([env.code, env.err]).toEqual([1, expect.stringMatching(say)]);
					expect(env.err).toContain("HATCHLIGHT_URL is set: unset it");
					const option = await run(t.dir, [
						...[name, ...args, "--url", t.url, "--token", t.full],
					]);
					expect([option.code, option.err]).toEqual([
						1,
						expect.stringMatching(say),
					]);
				}
				expect(t.asked).toEqual([]);
				expect(await started(t.dir)).toBe(false);
			}, 30_000);
		}
	}

	test("completions use no server, whatever the environment names", async () => {
		const dir = await folder();
		const env = {
			HATCHLIGHT_URL: "https://nas.example",
			HATCHLIGHT_TOKEN: TOKEN,
		};
		expect((await run(dir, ["completions", "bash"], env)).code).toBe(0);
		const named = await run(dir, [
			...["completions", "bash", "--url", "https://nas.example"],
		]);
		expect(named.code).toBe(1);
		expect(named.err).toContain("uses no server");
	}, 20_000);

	test("the help and completions offer the options where they work", async () => {
		const dir = await folder();
		expect((await run(dir, ["models", "--help"])).out).toContain("--url");
		expect((await run(dir, ["install", "--help"])).out).not.toContain("--url");
		const lines: string[] = [];
		await completionsCommand(() => COMMANDS).run({}, ["bash"], {
			io: { out: (line: string) => lines.push(line) },
		} as never);
		const line = (name: string) =>
			lines
				.join("\n")
				.split("\n")
				.find((l) => l.includes(`\t${name}) opts=`));
		expect(line("models")).toContain("--token");
		expect(line("install")).not.toContain("--token");
	}, 20_000);
});
