import { afterEach, describe, expect, test } from "bun:test";
import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
	LEGACY_NAME,
	type LocalModelSpec,
	plainlyEnglish,
} from "@hatchlight/core";
import { safetensors } from "@hatchlight/core/testing";
import { ServerError } from "@hatchlight/mcp";
import { COMMANDS, EXIT, UsageError } from "./commands";
import { FIRST_PROMPT, resumeLine } from "./setup";
import { fakeAgents, GPU } from "./setup-testing";
import { cleanups, type TerminalOptions, TINY, terminal } from "./testing";

afterEach(async () => {
	for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

type Terminal = Awaited<ReturnType<typeof terminal>>;

/** Everything a person was shown. */
const seen = (t: Terminal) => [...t.err, ...t.out, ...t.prompts].join("\n");

/** Another app's folder, with a LoRA in it. */
async function comfy(dir: string, name = "ComfyUI") {
	const loras = join(dir, name, "models", "loras");
	await mkdir(loras, { recursive: true });
	await writeFile(
		join(loras, "Ink.safetensors"),
		safetensors(["lora_unet_input_blocks_4_1_proj_in.alpha"]),
	);
	return join(dir, name);
}

/** A terminal with a suggested folder, a GPU, a key to set and agents. */
async function whole(options: TerminalOptions = {}) {
	const fake = await fakeAgents();
	const t = await terminal({
		gpu: GPU,
		agents: fake.agents,
		folderPlaces: (dir) => [join(dir, "ComfyUI")],
		...options,
	});
	t.provider.requiresKey = true;
	await comfy(t.dir);
	/** What setup may have changed. */
	const state = async () => ({
		folders: (await t.api.modelFolders()).length,
		models: (await t.api.localModels()).models.filter(
			(m) => m.state !== "available" || m.receivedBytes > 0,
		).length,
		keys: (await t.api.providers()).filter((p) => p.requiresKey && p.hasKey)
			.length,
		agents: await fake.files(),
		runs: fake.runs.length,
		sessions: (await t.sessions()).length,
	});
	return { ...t, t, fake, state, before: await state() };
}

/** Makes the fake models free ones on this computer. */
function free(t: Terminal, count = 2) {
	const models = t.api.models;
	t.api.models = async () =>
		(await models())
			.filter((m) => m.providerId === "fake")
			.slice(0, count)
			.map((m) => ({ ...m, providerId: "local", pricing: undefined }));
}

const results = (t: { json(): unknown }) =>
	(
		t.json() as {
			results: { step: string; what: string; state: string; detail: string }[];
		}
	).results;

test("the first picture's prompt is put through no translation service", () => {
	expect(plainlyEnglish(FIRST_PROMPT)).toBe(true);
});

describe("what a person agrees to", () => {
	for (const [name, answer] of [
		["Enter", ""],
		["n", "n"],
		["something else", "maybe so"],
	] as const) {
		test(`${name} at every question changes nothing`, async () => {
			const w = await whole({
				typed: Array(30).fill(answer === "maybe so" ? "" : answer),
			});
			if (answer === "maybe so") {
				// A question that takes a path or an id reads it as one.
				w.typed.splice(0, 30, answer, "", "", answer, answer, answer, answer);
			}
			expect(await w.run("setup")).toBe(EXIT.ok);
			expect(await w.state()).toEqual(w.before);
			expect(w.out.join("\n")).toContain("Go on with: hatchlight setup --only");
		});
	}

	test("every question says what Enter does", async () => {
		const w = await whole({ typed: ["", "", "", "", "", "", ""] });
		free(w.t);
		await w.run("setup");
		expect(w.prompts.length).toBeGreaterThan(5);
		for (const prompt of w.prompts) {
			expect(prompt).toMatch(/\[y\/N\] $|Enter (for none|skips)/);
		}
	});

	for (const end of ["q", "Q", "quit", null]) {
		for (let at = 0; at < 8; at++) {
			test(`${end ?? "Ctrl+D"} at question ${at + 1} skips the rest, with the summary`, async () => {
				const typed = [...Array(at).fill(""), ...(end ? [end] : [])];
				const w = await whole({ typed });
				expect(await w.run("setup")).toBe(EXIT.ok);
				expect(await w.state()).toEqual(w.before);
				expect(w.prompts.length).toBeLessThanOrEqual(at + 1);
				expect(w.out.join("\n")).toContain("skipped");
			});
		}
	}

	for (let at = 1; at <= 8; at++) {
		test(`Ctrl+C at question ${at} ends with the summary and 130`, async () => {
			let asked = 0;
			const w = await whole({
				typed: Array(20).fill(""),
				onPrompt: () => {
					if (++asked === at) w.interrupt();
				},
			});
			const code = await w.run("setup");
			expect(code).toBe(asked < at ? EXIT.ok : EXIT.interrupted);
			expect(w.prompts.length).toBeLessThanOrEqual(at);
			expect(await w.state()).toEqual(w.before);
			expect(w.out.join("\n")).toContain("Go on with");
		});
	}

	test("what was typed ahead answers no question", async () => {
		const w = await whole({ typed: Array(20).fill("") });
		for (let i = 0; i < 20; i++) w.typeAhead("y");
		await w.run("setup");
		expect(await w.state()).toEqual(w.before);
	});
});

describe("folders", () => {
	test("are linked one by one, when agreed to, and a path can be typed", async () => {
		const w = await whole({
			typed: ["y", "y", "Other", "missing", ""],
		});
		const other = await comfy(w.dir, "Other");
		expect(await w.run("setup", ["--only", "models"])).toBe(EXIT.failed);
		const linked = (await w.api.modelFolders()).map((f) => f.path);
		expect(linked.sort()).toEqual([join(w.dir, "ComfyUI"), other].sort());
		expect(w.prompts[0]).toContain(join(w.dir, "ComfyUI"));
		expect(seen(w.t)).toContain("nothing is copied, moved or deleted");
		// The missing one failed, and the model was still asked about.
		expect(w.out.join("\n")).toMatch(/FAILED.*missing/);
		expect(seen(w.t)).toContain("Download Tiny?");
	});

	test("those linked are not asked about again", async () => {
		const w = await whole({ typed: ["y", "", "", ""] });
		await w.run("setup", ["--only", "models"]);
		const asked = w.prompts.length;
		w.typed.push("", "");
		await w.run("setup", ["--only", "models"]);
		expect(seen(w.t)).toContain("already done");
		expect(
			w.prompts.slice(asked).filter((p) => /folder|ComfyUI/.test(p)),
		).toEqual([]);
		expect(await w.api.modelFolders()).toHaveLength(1);
	});

	for (const typed of [undefined, Array(20).fill("")]) {
		test(`--yes links the suggested folders and nothing else (${typed ? "a person" : "a script"})`, async () => {
			const w = await whole({ typed });
			expect(await w.run("setup", ["--yes"])).toBe(EXIT.ok);
			expect(await w.state()).toEqual({ ...w.before, folders: 1 });
			// Again, it repeats nothing.
			w.typed.push(...Array(20).fill(""));
			expect(await w.run("setup", ["--yes", "--json"])).toBe(EXIT.ok);
			expect(await w.state()).toEqual({ ...w.before, folders: 1 });
			expect(results(w)).toContainEqual(
				expect.objectContaining({ step: "models", state: "already" }),
			);
		});
	}

	test("--yes does not set a limit, make a picture or agree to anything paid", async () => {
		const w = await whole();
		free(w.t);
		await w.api.setKey("fake", "k");
		const before = await w.state();
		expect(await w.run("setup", ["--yes"])).toBe(EXIT.ok);
		expect(await w.state()).toEqual({ ...before, folders: 1 });
		expect(w.provider.submitted).toEqual([]);
	});
});

const model = (id: string, change: Partial<LocalModelSpec> = {}) => ({
	...TINY,
	id,
	name: id.toUpperCase(),
	...change,
});

describe("the model", () => {
	const only = ["--only", "models"];
	const noFolders = { folderPlaces: () => [] };

	test("the recommended one shows size, fit, license and room, and is installed on a yes", async () => {
		const w = await whole({ ...noFolders, typed: ["", "y"] });
		expect(await w.run("setup", only)).toBe(EXIT.ok);
		const said = w.err.join("\n");
		expect(said).toMatch(
			/Tiny, Full: about \d.* to download\. It fits the GPU\. License MIT: personal use only\. .* free\./,
		);
		expect(said.indexOf("License")).toBeLessThan(said.indexOf("is installed"));
		expect(w.out.join("\n")).toMatch(/done\s+Tiny/);
		// Ready now: nothing is asked or downloaded again.
		w.typed.push("");
		w.prompts.length = 0;
		expect(await w.run("setup", only)).toBe(EXIT.ok);
		expect(w.prompts.filter((p) => p.includes("Download"))).toEqual([]);
		expect(w.out.join("\n")).toMatch(/already done\s+A model\s+local\/tiny/);
	});

	test("another id is shown, and needs a yes of its own", async () => {
		const localModels = [TINY, model("other")];
		const no = await whole({
			...noFolders,
			localModels,
			typed: ["", "other", ""],
		});
		await no.run("setup", only);
		expect(no.err.join("\n")).toContain("OTHER, Full: about");
		expect(no.prompts.at(-1)).toContain("Download OTHER?");
		expect((await no.state()).models).toBe(0);
		const yes = await whole({
			...noFolders,
			localModels,
			typed: ["", "nope", "other", "y"],
		});
		await yes.run("setup", only);
		expect(yes.err.join("\n")).toContain("No model nope");
		const installed = (await yes.api.localModels()).models.filter(
			(m) => m.state === "installed",
		);
		expect(installed.map((m) => m.id)).toEqual(["other"]);
	});

	test("a yes after an id that cannot be had installs nothing", async () => {
		const w = await whole({
			...noFolders,
			typed: ["", "nope", "y", ""],
		});
		await w.run("setup", only);
		expect((await w.state()).models).toBe(0);
	});

	test("one that does not fit the disk is not offered", async () => {
		const w = await whole({ ...noFolders, typed: ["", "tiny", "y", ""] });
		const localModels = w.api.localModels;
		w.api.localModels = async () => {
			const view = await localModels();
			return { ...view, disk: { ...view.disk, freeBytes: 5 } };
		};
		await w.run("setup", only);
		expect(seen(w.t)).not.toContain("Download Tiny?");
		expect(w.err.join("\n")).toContain("only 5 B is free");
		expect((await w.state()).models).toBe(0);
		w.typed.push(...Array(20).fill(""));
		expect(await w.run("setup", ["--install", "tiny"])).toBe(EXIT.failed);
		expect((await w.state()).models).toBe(0);
	});

	test("without a graphics card none is recommended, and a key is suggested", async () => {
		const w = await whole({ ...noFolders, gpu: undefined, typed: ["", ""] });
		await w.run("setup", only);
		expect(w.err.join("\n")).toContain("Cloud models need no graphics card");
		expect(seen(w.t)).not.toContain("Download Tiny?");
	});

	test("--install downloads that one, in a script, once", async () => {
		const w = await whole();
		expect(await w.run("setup", ["--install", "local/tiny"])).toBe(EXIT.ok);
		expect(await w.state()).toEqual({ ...w.before, models: 1 });
		expect(await w.run("setup", ["--install", "tiny", "--json"])).toBe(EXIT.ok);
		expect(results(w)).toContainEqual(
			expect.objectContaining({ what: "Tiny", state: "already" }),
		);
		expect(await w.run("setup", ["--install", "nope"])).toBe(EXIT.failed);
		expect(w.err.join("\n")).toContain("No model nope");
	});

	test("a failed download fails its step, and the next ones go on", async () => {
		const w = await whole({
			fetch: async () => new Response("gone", { status: 404 }),
		});
		const code = await w.run("setup", ["--install", "tiny", "--json"]);
		expect(code).toBe(EXIT.failed);
		const found = results(w);
		expect(found).toContainEqual(
			expect.objectContaining({ what: "Tiny", state: "failed" }),
		);
		for (const step of ["keys", "agents", "test"]) {
			expect(found.some((r) => r.step === step)).toBe(true);
		}
		expect((w.json() as { resume: string }).resume).toContain("--only models");
	});

	for (const startedServer of [true, false]) {
		test(`Ctrl+C stops ${startedServer ? "the download, and it goes on later" : "waiting"}`, async () => {
			const w = await whole({
				startedServer,
				typed: ["", "y"],
				...noFolders,
				fetch: async (url, init) => {
					if (url.endsWith(".zip") || !blocked) return null;
					setTimeout(() => w.interrupt(), 20);
					// Half of it comes, and the rest never does.
					return new Response(
						new ReadableStream({
							start(controller) {
								controller.enqueue(new TextEncoder().encode("the weights"));
								init?.signal?.addEventListener("abort", () =>
									controller.error(new Error("aborted")),
								);
							},
						}),
					);
				},
			});
			let blocked = true;
			expect(await w.run("setup", only)).toBe(EXIT.interrupted);
			expect(w.out.join("\n")).toContain(
				startedServer
					? "hatchlight install tiny"
					: "hatchlight install --cancel tiny",
			);
			const [tiny] = (await w.api.localModels()).models;
			expect(tiny?.receivedBytes).toBeGreaterThan(0);
			expect(tiny?.state).toBe(startedServer ? "available" : "downloading");
			blocked = false;
			await w.api.cancelInstall("tiny");
		});
	}
});

describe("keys", () => {
	const SECRET = "sk-very-secret-123";

	for (const args of [[], ["--json"]]) {
		test(`are set unseen, and never printed (${args.join("") || "text"})`, async () => {
			const secrets: string[] = [];
			const w = await whole({
				typed: ["y", SECRET],
				onSecret: (prompt) => {
					secrets.push(prompt);
				},
			});
			expect(await w.run("setup", ["--only", "keys", ...args])).toBe(EXIT.ok);
			expect((await w.state()).keys).toBe(1);
			expect(secrets).toHaveLength(1);
			expect(seen(w.t)).not.toContain(SECRET);
			w.prompts.length = 0;
			expect(await w.run("setup", ["--only", "keys", ...args])).toBe(EXIT.ok);
			expect(w.prompts).toEqual([]);
			expect(seen(w.t)).toContain("already");
		});
	}

	test("one refused is not printed either", async () => {
		for (const args of [[], ["--json"]]) {
			const w = await whole({ typed: ["y", SECRET] });
			w.api.setKey = async (_id, key) => {
				throw new ServerError(`Not a key: ${key}`, 400, null);
			};
			expect(await w.run("setup", ["--only", "keys", ...args])).toBe(
				EXIT.failed,
			);
			expect(seen(w.t)).toContain("Not a key");
			expect(seen(w.t)).not.toContain(SECRET);
		}
	});

	test("Enter or a no sets none, and a script is not asked", async () => {
		for (const typed of [["y", ""], ["y", "  "], ["n"]]) {
			const w = await whole({ typed });
			await w.run("setup", ["--only", "keys"]);
			expect((await w.state()).keys).toBe(0);
		}
		const w = await whole({ piped: SECRET });
		await w.run("setup", ["--yes"]);
		expect((await w.state()).keys).toBe(0);
	});

	test("what was typed ahead is no key", async () => {
		const w = await whole({
			typed: [""],
			onPrompt: (prompt) => {
				if (prompt.includes("Add keys")) {
					w.typeAhead("y");
					w.typeAhead("stray words");
				}
			},
		});
		await w.run("setup", ["--only", "keys"]);
		expect((await w.state()).keys).toBe(0);
	});
});

describe("agents", () => {
	const only = ["--only", "agents"];

	test("each is connected on a yes, without paid models, and once", async () => {
		const w = await whole({ typed: ["y", "y", "y", "y"] });
		expect(await w.run("setup", only)).toBe(EXIT.ok);
		const { desktop, cursor } = await w.fake.files();
		expect(JSON.parse(desktop ?? "").mcpServers.hatchlight).toBeDefined();
		expect(JSON.parse(cursor ?? "").mcpServers.hatchlight).toBeDefined();
		expect(w.fake.runs.map(([, ...args]) => args.slice(0, 2))).toEqual([
			["mcp", "add"],
			["mcp", "add"],
		]);
		const written = JSON.stringify([await w.fake.files(), w.fake.runs]);
		expect(written).not.toContain("--allow-paid");
		// VS Code is the person's to set up.
		expect(w.err.join("\n")).toContain("To connect VS Code yourself, run:");
		expect(w.err.join("\n")).toContain("code --add-mcp");

		const after = await w.state();
		w.prompts.length = 0;
		expect(await w.run("setup", only)).toBe(EXIT.ok);
		expect(w.prompts).toEqual([]);
		expect(await w.state()).toEqual(after);
		expect(
			w.out.filter((line) => line.startsWith("already done")),
		).toHaveLength(4);
	});

	for (const [name, entry] of [
		["someone else's", { command: "npx", args: ["-y", "another", "mcp"] }],
		["not readable as one", 5],
		[
			"this app's, from another place",
			{ command: "/o/hatchlight", args: ["mcp"] },
		],
	] as const) {
		for (const how of ["asked", "--connect"] as const) {
			test(`an entry that is ${name} stays as it is (${how})`, async () => {
				const w = await whole(
					how === "asked" ? { typed: Array(20).fill("y") } : {},
				);
				await w.fake.put(entry);
				const before = await w.state();
				await w.run(
					"setup",
					how === "asked"
						? only
						: ["--connect", "claude-desktop,claude-code,cursor,codex"],
				);
				expect((await w.state()).agents).toEqual(before.agents);
				expect(w.fake.runs).toEqual([]);
				expect(w.prompts.filter((p) => p.startsWith("Connect"))).toEqual([]);
				// What to do by hand is shown instead.
				const said = w.err.join("\n");
				expect(said).toContain("claude mcp add hatchlight");
				expect(said).toContain("claude mcp remove hatchlight");
				expect(said).not.toContain("--allow-paid");
			});
		}
	}

	for (const how of ["asked", "--connect"] as const) {
		test(`Claude Desktop's, when it is another's, is said and left (${how})`, async () => {
			const asked = how === "asked";
			const w = await whole(asked ? { typed: Array(20).fill("y") } : {});
			const text = JSON.stringify({
				mcpServers: { hatchlight: { command: "npx", args: ["another"] } },
			});
			await writeFile(w.fake.paths.desktop, text);
			const puts: string[] = [];
			w.api.connectAgent = async (id) => {
				puts.push(id);
			};
			const code = await w.run(
				"setup",
				asked ? only : ["--connect", "claude-desktop"],
			);
			expect(code).toBe(asked ? EXIT.ok : EXIT.failed);
			expect(puts).not.toContain("claude-desktop");
			expect(w.prompts.join("\n")).not.toContain("Claude Desktop");
			expect(await readFile(w.fake.paths.desktop, "utf8")).toBe(text);
			const line = w.out.find((l) => l.includes("Claude Desktop"));
			expect(line).toStartWith(asked ? "skipped" : "FAILED");
			expect(line).toContain("not this app's, which is left as it is");
		});

		test(`Claude Desktop's of the old name with a token elsewhere is left (${how})`, async () => {
			const asked = how === "asked";
			for (const servers of [
				{},
				{ hatchlight: { command: "npx", args: [] } },
			]) {
				const w = await whole(asked ? { typed: Array(20).fill("y") } : {});
				const old = {
					command: `/opt/${LEGACY_NAME}`,
					args: ["mcp", "--token=t"],
				};
				const text = JSON.stringify({
					mcpServers: { ...servers, [LEGACY_NAME]: old },
				});
				await writeFile(w.fake.paths.desktop, text);
				await w.run("setup", asked ? only : ["--connect", "claude-desktop"]);
				expect(await readFile(w.fake.paths.desktop, "utf8")).toBe(text);
				expect(w.prompts.join("\n")).not.toContain("Claude Desktop");
				const line = w.out.find((l) => l.includes("Claude Desktop"));
				expect(line).toContain("old name that uses a Hatchlight elsewhere");
				expect(line).toStartWith(asked ? "skipped" : "FAILED");
			}
		});

		test(`an older server, which does not say whose it is, changes none (${how})`, async () => {
			const asked = how === "asked";
			const w = await whole(asked ? { typed: Array(20).fill("y") } : {});
			const { agents } = w.api;
			// What it says of an entry that is there, whatever it is.
			w.api.agents = async () => {
				const now = await agents();
				const { foreign, foreignId, ...desktop } = now.claudeDesktop;
				return {
					...now,
					claudeDesktop: { ...desktop, connected: true },
				} as typeof now;
			};
			const puts: string[] = [];
			w.api.connectAgent = async (id) => {
				puts.push(id);
			};
			await w.run("setup", asked ? only : ["--connect", "claude-desktop"]);
			expect(puts).not.toContain("claude-desktop");
			const line = w.out.find((l) => l.includes("Claude Desktop"));
			expect(line).toStartWith(asked ? "skipped" : "FAILED");
			expect(line).toContain("change it in the app");
		});
	}

	test("Claude Desktop is not offered where the server says it would refuse", async () => {
		const w = await whole({ typed: Array(20).fill("y") });
		const { agents } = w.api;
		w.api.agents = async () => {
			const now = await agents();
			return {
				...now,
				claudeDesktop: { ...now.claudeDesktop, oldElsewhere: true },
			};
		};
		await w.run("setup", only);
		expect(w.prompts.join("\n")).not.toContain("Claude Desktop");
		expect((await w.fake.files()).desktop).toBeNull();
	});

	test("an older server still adds to Claude Desktop where nothing is", async () => {
		const w = await whole({});
		const { agents } = w.api;
		w.api.agents = async () => {
			const now = await agents();
			const { foreign, foreignId, ...desktop } = now.claudeDesktop;
			return { ...now, claudeDesktop: desktop } as typeof now;
		};
		expect(await w.run("setup", ["--connect", "claude-desktop"])).toBe(EXIT.ok);
		expect(await readFile(w.fake.paths.desktop, "utf8")).toContain(
			"hatchlight",
		);
	});

	test("settings that cannot be read are left as they are", async () => {
		for (const typed of [undefined, Array(20).fill("y")]) {
			const w = await whole({ typed });
			await w.fake.putText("{ not settings");
			const before = await w.state();
			await w.run(
				"setup",
				typed ? only : ["--connect", "claude-desktop,claude-code,cursor,codex"],
			);
			expect(await w.state()).toEqual(before);
		}
	});

	test("a project's own server by this name is left to the person", async () => {
		const w = await whole({ typed: Array(20).fill("y") });
		await writeFile(
			w.fake.paths.claude,
			JSON.stringify({
				projects: { "/p": { mcpServers: { hatchlight: {} } } },
			}),
		);
		await w.run("setup", only);
		expect(w.fake.runs.filter(([p]) => p?.includes("claude"))).toEqual([]);
		expect(w.err.join("\n")).toContain("comes first in /p");
	});

	test("one connected while the person answered is left as it is", async () => {
		const entry = { command: "npx", args: ["another"] };
		const w = await whole({
			typed: ["y", "y", "y", "y"],
			onPrompt: () => w.fake.put(entry),
		});
		expect(await w.run("setup", only)).toBe(EXIT.failed);
		expect(w.fake.runs).toEqual([]);
		for (const text of Object.values(await w.fake.files())) {
			expect(text).not.toContain('"mcp"]');
		}
		expect(w.out.join("\n")).toContain("changed meanwhile");
	});

	test("an agent that is not known to be unconnected is never connected", async () => {
		const w = await whole({ typed: Array(20).fill("y") });
		const status = w.api.agents;
		const puts: string[] = [];
		w.api.connectAgent = async (id) => {
			puts.push(id);
		};
		for (const change of [
			{ connected: null },
			{ present: true },
			{ canConnect: false },
			{ available: false },
		]) {
			w.api.agents = async () => {
				const now = await status();
				return {
					...now,
					claudeDesktop: { ...now.claudeDesktop, problem: "unreadable" },
					agents: now.agents.map((a) => ({ ...a, ...change })),
				};
			};
			w.typed.splice(0, 99, ...Array(20).fill("y"));
			await w.run("setup", only);
			expect([change, puts]).toEqual([change, []]);
			w.resetInterrupt();
		}
	});

	test("one that fails does not stop the others", async () => {
		const w = await whole({ typed: ["y", "y", "y", "y"] });
		w.fake.failing = true;
		expect(await w.run("setup", only)).toBe(EXIT.failed);
		expect(w.out.join("\n")).toMatch(/FAILED\s+Claude Code/);
		expect(w.out.join("\n")).toMatch(/done\s+Cursor/);
		expect(w.out.join("\n")).toContain("Go on with: hatchlight setup --only");
	});

	describe("paid models", () => {
		const CURSOR = ["n", "n", "y"];
		const args = async (w: Awaited<ReturnType<typeof whole>>) =>
			JSON.parse((await w.fake.files()).cursor ?? "{}").mcpServers?.hatchlight
				?.args as string[] | undefined;
		const paid = async (typed: string[]) => {
			const w = await whole({ typed: [...CURSOR, ...typed] });
			await w.api.setKey("fake", "k");
			return w;
		};

		for (const typed of [[""], ["n"], ["sure"], ["y", ""], ["y", "0", ""]]) {
			test(`stay off with ${JSON.stringify(typed)}`, async () => {
				const w = await paid([...typed, "", "", ""]);
				await w.run("setup", only);
				expect(await args(w)).toBeDefined();
				expect(await args(w)).not.toContain("--allow-paid");
			});
		}

		for (const bad of [
			"0",
			"-1",
			"x",
			"Infinity",
			"1e999",
			"none",
			"0.0",
			"9".repeat(400),
		]) {
			test(`${bad.slice(0, 9)} is no limit: it is asked for again`, async () => {
				const w = await paid(["y", bad, "2.5", "n", "n"]);
				await w.run("setup", only);
				expect((await args(w))?.slice(-3)).toEqual([
					"--allow-paid",
					"--spend-limit",
					"2.5",
				]);
				expect(w.err.join("\n")).toContain("Type an amount above 0");
			});
		}

		test("q or Ctrl+D at the limit connects nothing", async () => {
			for (const typed of [["y", "q"], ["y"], ["q"], []]) {
				const w = await paid(typed);
				const before = await w.state();
				expect(await w.run("setup", only)).toBe(EXIT.ok);
				expect(await w.state()).toEqual(before);
			}
		});

		test("--connect never turns them on", async () => {
			const w = await whole();
			await w.api.setKey("fake", "k");
			expect(
				await w.run("setup", [
					"--connect",
					"claude-desktop,claude-code,cursor,codex",
				]),
			).toBe(EXIT.ok);
			expect(w.fake.runs).toHaveLength(2);
			expect(JSON.stringify([await w.fake.files(), w.fake.runs])).not.toContain(
				"paid",
			);
		});
	});

	test("--connect connects only those named", async () => {
		const w = await whole();
		expect(await w.run("setup", ["--connect", "cursor"])).toBe(EXIT.ok);
		expect(w.fake.runs).toEqual([]);
		const files = await w.fake.files();
		expect(files.cursor).toContain("hatchlight");
		expect(files.desktop).toBe(w.before.agents.desktop);
		expect(await w.state()).toEqual({ ...w.before, agents: files });
		expect(await w.run("setup", ["--connect", "vscode"])).toBe(EXIT.failed);
		await expect(w.run("setup", ["--connect", "emacs"])).rejects.toThrow(
			"--connect takes",
		);
	});

	test("none wired, or none found, is said and is no failure", async () => {
		const w = await terminal({ typed: [] });
		expect(await w.run("setup", only)).toBe(EXIT.ok);
		expect(w.out.join("\n")).toContain("cannot connect them");
	});
});

describe("the first picture", () => {
	const only = ["--only", "test"];

	test("is made on a yes, for free, and once", async () => {
		const w = await whole({ typed: ["y", ""] });
		free(w.t);
		w.provider.requiresKey = false;
		expect(await w.run("setup", only)).toBe(EXIT.ok);
		expect(w.provider.submitted.map((s) => s.prompt)).toEqual([FIRST_PROMPT]);
		expect(w.out.join("\n")).toContain("Session ses_");
		expect(w.prompts[0]).toContain("for free");
		w.typed.push("");
		await w.run("setup", only);
		expect(w.provider.submitted).toHaveLength(1);
		expect(w.err.join("\n")).toContain("First picture: already done");
	});

	test("never uses a paid model", async () => {
		const w = await whole({ typed: ["y", "y", "y"] });
		await w.api.setKey("fake", "k");
		await w.run("setup", only);
		expect(w.provider.submitted).toEqual([]);
		expect(w.prompts).toEqual([]);
		expect(w.out.join("\n")).toContain("no model on this computer is ready");
	});

	test("rank is offered with two models, and only then", async () => {
		const one = await whole({ typed: ["", ""] });
		free(one.t, 1);
		await one.run("setup", only);
		expect(seen(one.t)).not.toContain("Compare your models");
		const two = await whole({ typed: ["", "y", "q"] });
		free(two.t);
		two.provider.requiresKey = false;
		await two.run("setup", only);
		expect(two.prompts[1]).toContain("Compare your models blind");
		expect(two.prompts[2]).toContain("Which is better?");
	});

	test("one that fails is said to, with what to do next", async () => {
		const w = await whole({ typed: ["y", ""] });
		free(w.t, 1);
		w.provider.requiresKey = false;
		w.provider.failWith = "no";
		expect(await w.run("setup", only)).toBe(EXIT.failed);
		expect(w.out.join("\n")).toContain(
			"Go on with: hatchlight setup --only test",
		);
	});

	test("Ctrl+C while it is made ends with the summary", async () => {
		const w = await whole({ typed: ["y", ""] });
		free(w.t, 1);
		w.provider.requiresKey = false;
		let open = () => {};
		w.provider.gate = new Promise((resolve) => {
			open = resolve;
		});
		setTimeout(() => w.interrupt(), 100);
		expect(await w.run("setup", only)).toBe(EXIT.interrupted);
		expect(w.out.join("\n")).toContain("Go on with");
		open();
	});
});

describe("without a terminal", () => {
	for (const args of [
		[],
		["--json"],
		["--only", "models"],
		["--only", "test", "--json"],
	]) {
		test(`nothing is changed, and what is missing is said: ${args.join(" ") || "no options"}`, async () => {
			const w = await whole({ piped: "y\ny\ny\ny\n" });
			free(w.t);
			expect(await w.run("setup", args)).toBe(EXIT.usage);
			expect(await w.state()).toEqual(w.before);
			expect(w.prompts).toEqual([]);
			expect(w.provider.submitted).toEqual([]);
			expect(w.out.join("\n")).toContain("hatchlight setup --only");
		});
	}

	test("--json puts the summary alone on standard output", async () => {
		const w = await whole({ typed: ["y", ""] });
		free(w.t, 1);
		w.provider.requiresKey = false;
		await w.run("setup", ["--only", "test", "--json"]);
		expect(w.json()).toMatchObject({ mode: "personal" });
		expect(results(w)).toContainEqual(
			expect.objectContaining({ what: "First picture", state: "done" }),
		);
	});

	test("options that are wrong, or do not go together, are refused", async () => {
		const w = await whole();
		for (const args of [
			["--only", "everything"],
			["--only", ""],
			["--install", "tiny", "--only", "keys"],
			["--install", ""],
			["--connect", ""],
			["--connect", "cursor", "--only", "keys"],
			["--yes", "--only", "agents"],
			["extra"],
		]) {
			await expect(w.run("setup", args)).rejects.toBeInstanceOf(UsageError);
		}
		expect(await w.state()).toEqual(w.before);
	});
});

describe("not on a person's own computer", () => {
	for (const mode of ["server", "demo"]) {
		test(`a ${mode} is left as it is, and that is explained`, async () => {
			const w = await whole({ typed: Array(20).fill("y") });
			w.api.serverMode = async () => mode;
			expect(await w.run("setup", ["--yes", "--install", "tiny"])).toBe(
				EXIT.failed,
			);
			expect(await w.state()).toEqual(w.before);
			expect(w.prompts).toEqual([]);
			expect(w.err.join("\n")).toContain("nothing was changed");
			await w.run("setup", ["--json"]);
			expect(w.json()).toMatchObject({ mode, results: [] });
		});
	}

	test("one that does not say what it is is left as it is", async () => {
		const w = await whole({ typed: Array(20).fill("y") });
		w.api.serverMode = async () => {
			throw new ServerError("Hatchlight answered 404", 404, null);
		};
		await expect(w.run("setup", ["--yes"])).rejects.toThrow("404");
		expect(await w.state()).toEqual(w.before);
	});
});

test("the first command in the help, and the doctor, point to it", async () => {
	expect(Object.keys(COMMANDS)[0]).toBe("setup");
	const t = await terminal();
	await t.run("doctor");
	expect(t.err.join("\n")).toContain("hatchlight setup");
	const index = await readFile(join(import.meta.dir, "index.ts"), "utf8");
	expect(index).toContain("hatchlight setup");
	await t.run("completions", ["bash"]);
	expect(t.out.join("\n")).toContain("--connect");
});

test("a step that fails whole does not stop the next", async () => {
	const w = await whole({ typed: Array(20).fill("") });
	w.api.localModels = async () => {
		throw new Error("the disk is gone");
	};
	expect(await w.run("setup")).toBe(EXIT.failed);
	const said = w.out.join("\n");
	expect(said).toMatch(/FAILED\s+This computer\s+the disk is gone/);
	expect(said).toMatch(/skipped\s+Cloud keys/);
	expect(said).toMatch(/skipped\s+Cursor/);
});

test("nothing is left beside the settings it was told to leave", async () => {
	const w = await whole({ typed: Array(20).fill("") });
	await w.run("setup");
	expect((await readdir(w.fake.home)).sort()).toEqual(
		[".claude.json", "Claude", "codex", "cursor"].sort(),
	);
});

describe("what is asked for by options", () => {
	for (const end of ["q", null]) {
		test(`is done before any question, and ${end ?? "Ctrl+D"} does not skip it`, async () => {
			const w = await whole({ typed: end ? [end] : [] });
			const code = await w.run("setup", [
				"--install",
				"tiny",
				"--connect",
				"cursor",
			]);
			expect(code).toBe(EXIT.ok);
			const state = await w.state();
			expect(state.models).toBe(1);
			expect(state.agents.cursor).toContain("hatchlight");
		});
	}

	test("failed, q does not turn it into success", async () => {
		const w = await whole({ typed: ["q"] });
		expect(await w.run("setup", ["--install", "nope"])).toBe(EXIT.failed);
		const v = await whole({ typed: ["q"] });
		v.fake.failing = true;
		expect(await v.run("setup", ["--connect", "codex"])).toBe(EXIT.failed);
	});

	test("is kept in the command to go on with, when it was not done", async () => {
		const w = await whole();
		await w.fake.put({ command: "npx", args: ["x"] });
		w.fake.failing = true;
		await w.run("setup", [
			"--install",
			"nope",
			"--connect",
			"cursor,codex",
			"--json",
		]);
		const { resume } = w.json() as { resume: string };
		expect(resume).toContain("--install nope");
		expect(resume).toContain("--connect cursor,codex");
		const ok = await whole();
		await ok.run("setup", [
			"--install",
			"tiny",
			"--connect",
			"cursor",
			"--json",
		]);
		const done = (ok.json() as { resume: string }).resume;
		expect(done).not.toContain("--install");
		expect(done).not.toContain("--connect");
		const half = await whole();
		half.fake.failing = true;
		await half.run("setup", ["--connect", "cursor,codex", "--json"]);
		expect((half.json() as { resume: string }).resume).toMatch(
			/--connect codex($| )/,
		);
	});

	test("Ctrl+C before it leaves it in the command", async () => {
		const w = await whole({ typed: [] });
		const install = w.api.install;
		w.api.install = async (...given) => {
			w.interrupt();
			return install(...given);
		};
		expect(
			await w.run("setup", ["--install", "tiny", "--connect", "codex"]),
		).toBe(EXIT.interrupted);
		expect(w.fake.runs).toEqual([]);
		expect(w.out.join("\n")).toContain("--install tiny");
		expect(w.out.join("\n")).toContain("--connect codex");
		await w.api.cancelInstall("tiny");
	});

	test("the command to go on with never has a key", async () => {
		const w = await whole({ typed: ["y", "sk-typed-1", "", "", "", "", ""] });
		w.api.setKey = async () => {
			throw new Error("no");
		};
		await w.run("setup", ["--only", "keys", "--json"]);
		expect((w.json() as { resume: string }).resume).not.toContain("sk-");
	});
});

describe("a model counts", () => {
	test("as installed only when it can run", async () => {
		let gone = false;
		const w = await whole({
			fetch: async (url) =>
				gone && url.endsWith(".zip")
					? new Response("gone", { status: 404 })
					: null,
		});
		await w.run("install", ["tiny"]);
		gone = true;
		await rm(join(w.dir, "data", "models", "engines"), { recursive: true });
		const code = await w.run("setup", ["--install", "tiny", "--json"]);
		expect(code).toBe(EXIT.failed);
		expect(results(w)).toContainEqual(
			expect.objectContaining({ what: "Tiny", state: "failed" }),
		);
	});

	const EDITS = {
		tasks: ["image-edit"] as LocalModelSpec["tasks"],
		defaults: { ...TINY.defaults, references: { max: 1 } },
	} as Partial<LocalModelSpec>;
	const UPSCALES = { tasks: ["upscale"] } as Partial<LocalModelSpec>;

	for (const [name, change] of [
		["edits", EDITS],
		["upscales", UPSCALES],
	] as const) {
		test(`as one to make pictures with only when it does not just ${name}`, async () => {
			// The one that does not is preferred by everything else.
			const other = model("sdxl-turbo", change);
			const w = await whole({
				folderPlaces: () => [],
				localModels: [other, TINY],
				typed: ["", ""],
			});
			await w.run("setup", ["--only", "models"]);
			expect(w.prompts.at(-1)).toContain("Download Tiny?");
			const alone = await whole({
				folderPlaces: () => [],
				localModels: [other],
				typed: ["", ""],
			});
			await alone.run("setup", ["--only", "models"]);
			expect(seen(alone.t)).not.toContain("Download SDXL-TURBO?");
			// Installed, it does not stand for one.
			await w.run("install", ["sdxl-turbo"]);
			w.typed.splice(0, 9, "", "sdxl-turbo", "");
			w.prompts.length = 0;
			await w.run("setup", ["--only", "models"]);
			expect(w.prompts.join()).toContain("Download Tiny?");
			expect(w.out.join("\n")).not.toMatch(/already done\s+(A model|SDXL)/);
		});
	}
});

describe("connecting", () => {
	test("always asks to add only", async () => {
		for (const typed of [Array(20).fill("y"), undefined]) {
			const w = await whole({ typed });
			const bodies: unknown[] = [];
			const { connectAgent } = w.api;
			w.api.connectAgent = async (id, body) => {
				bodies.push(body);
				return connectAgent(id, body);
			};
			await w.run(
				"setup",
				typed
					? ["--only", "agents"]
					: ["--connect", "claude-desktop,claude-code,cursor,codex"],
			);
			expect(bodies).toHaveLength(4);
			for (const body of bodies) {
				expect(body).toMatchObject({ onlyNew: true });
			}
		}
	});

	for (const id of ["desktop", "cursor"] as const) {
		for (const entry of [
			null,
			{ command: "npx", args: ["x"] },
			{ command: "/opt/hatchlight", args: ["mcp", "--allow-paid"] },
		]) {
			test(`an entry (${JSON.stringify(entry)}) put there at the last moment stays (${id})`, async () => {
				const w = await whole({ typed: Array(20).fill("y") });
				const text = JSON.stringify({ mcpServers: { hatchlight: entry } });
				const { connectAgent } = w.api;
				w.api.connectAgent = async (agent, body) => {
					if (agent.endsWith(id)) await writeFile(w.fake.paths[id], text);
					return connectAgent(agent, body);
				};
				expect(await w.run("setup", ["--only", "agents"])).toBe(EXIT.failed);
				expect(await readFile(w.fake.paths[id], "utf8")).toBe(text);
			});
		}
	}

	test("a server that does not know of adding only is not asked to", async () => {
		for (const typed of [Array(20).fill("y"), undefined]) {
			const w = await whole({ typed });
			const { agents } = w.api;
			w.api.agents = async () => ({ ...(await agents()), onlyNew: undefined });
			let puts = 0;
			w.api.connectAgent = async () => {
				puts++;
			};
			await w.run(
				"setup",
				typed
					? ["--only", "agents"]
					: ["--connect", "claude-desktop,claude-code,cursor,codex"],
			);
			expect(puts).toBe(0);
			expect(w.err.join("\n")).toContain("claude mcp add hatchlight");
			expect(w.err.join("\n")).toContain("codex mcp add hatchlight");
		}
	});

	test("lines to copy for PowerShell say so", async () => {
		const w = await whole({ typed: [] });
		const { agents } = w.api;
		w.api.agents = async () => {
			const now = await agents();
			return {
				...now,
				agents: now.agents.map((a) => ({
					...a,
					canConnect: false,
					shell: "powershell" as const,
				})),
			};
		};
		await w.run("setup", ["--only", "agents", "--connect", "claude-code"]);
		expect(w.err.join("\n")).toContain("in PowerShell");
	});
});

test("the command to go on with is right for both of Windows' shells", () => {
	const line = (...words: string[]) => resumeLine(words, "win32");
	expect(line("hatchlight", "--only", "models,keys")).toBe(
		'hatchlight --only "models,keys"',
	);
	expect(line("a", "C:\\My Data\\x")).toBe('a "C:\\My Data\\x"');
	// What the two read differently is for one, which is named.
	for (const odd of ["C:\\$x", "C:\\a`b", "C:\\%TEMP%", "C:\\a\u201db"]) {
		expect(line("a", odd)).toStartWith("(in PowerShell) ");
	}
	expect(line("a", "C:\\x\\")).toBe("a C:\\x\\");
	// A backslash before a closing quote is read differently: not offered.
	for (const odd of ["C:\\a b\\", "C:\\\u00e9\\", "C:\\$x\\", 'a"b']) {
		expect(line("a", odd)).toBeNull();
	}
	expect(resumeLine(["a", "b c"], "linux")).toBe("a 'b c'");
});

describe("hints", () => {
	test("say the data directory that was given", async () => {
		const w = await whole({ typed: Array(20).fill("") });
		free(w.t);
		await w.run("setup", ["--data-dir", "/d"]);
		const hints = w.out.filter((line) =>
			/hatchlight (gallery|generate|rank|keys|install|setup)/.test(line),
		);
		expect(hints.length).toBeGreaterThan(3);
		for (const hint of hints) expect(hint).toContain("--data-dir /d");
	});

	for (const startedServer of [true, false]) {
		test(`about a stopped download agree (${startedServer ? "started" : "running"})`, async () => {
			const w = await whole({
				startedServer,
				fetch: (url, init) => {
					if (url.endsWith(".zip")) return Promise.resolve(null);
					setTimeout(() => w.interrupt(), 10);
					return new Promise((_, reject) =>
						init?.signal?.addEventListener("abort", () =>
							reject(new Error("aborted")),
						),
					);
				},
			});
			await w.run("setup", ["--install", "tiny", "--data-dir", "/d"]);
			const said = seen(w.t);
			const goesOn = /goes on in Hatchlight/.test(said);
			const stopped = /goes on from there/.test(said);
			expect([goesOn, stopped]).toEqual([!startedServer, startedServer]);
			const line = w.out.find((l) => l.includes("Tiny"));
			expect(line).toContain("--data-dir /d");
			await w.api.cancelInstall("tiny");
		});
	}
});

describe("the first picture, and comparing", () => {
	for (const end of ["q", null]) {
		test(`${end ?? "Ctrl+D"} at the first duel is skipped, not done`, async () => {
			const w = await whole({ typed: ["", "y", ...(end ? [end] : [])] });
			free(w.t);
			w.provider.requiresKey = false;
			await w.run("setup", ["--only", "test"]);
			expect(w.out.join("\n")).toMatch(/skipped\s+Comparing models/);
			expect(w.out.join("\n")).not.toMatch(/done\s+Comparing models/);
		});
	}

	for (const stops of [true, false]) {
		test(`Ctrl+C says what was started and that it was ${stops ? "" : "perhaps not "}stopped`, async () => {
			const w = await whole({ typed: ["y", ""], stopMs: 300 });
			free(w.t, 1);
			w.provider.requiresKey = false;
			let open = () => {};
			w.provider.gate = new Promise((resolve) => {
				open = resolve;
			});
			const { cancelJob } = w.api;
			if (!stops) w.api.cancelJob = async () => {};
			setTimeout(() => w.interrupt(), 100);
			expect(await w.run("setup", ["--only", "test"])).toBe(EXIT.interrupted);
			const [session] = await w.sessions();
			const line = w.out.find((l) => /skipped\s+First picture/.test(l));
			expect(line).toContain(session?.id as string);
			expect(line).toContain(stops ? "it was stopped" : "could not confirm");
			const [turn] = (await w.api.session(session?.id as string)).turns;
			if (stops) expect(turn?.jobs[0]?.status).toBe("canceled");
			else await cancelJob(turn?.jobs[0]?.id as string);
			open();
		});
	}
});

describe("input that cannot be told apart", () => {
	for (let at = 0; at < 8; at++) {
		test(`a key held down before question ${at + 1} ends it, changing nothing`, async () => {
			const w = await whole({
				typed: [...Array(at).fill(""), ...Array(20).fill("y")],
				held: (asked) => asked === at,
			});
			expect(await w.run("setup")).toBe(EXIT.ok);
			expect(w.prompts).toHaveLength(at);
			expect(await w.state()).toEqual(w.before);
			expect(w.out.join("\n")).toContain("Go on with");
		});
	}

	test("one held before a key is typed", async () => {
		const w = await whole({ typed: ["y", "sk-1"], held: (n) => n === 1 });
		await w.run("setup", ["--only", "keys"]);
		expect(await w.state()).toEqual(w.before);
	});

	test("more than one line is no key, and is shown nowhere", async () => {
		const w = await whole({ typed: ["y", "sk-first\nsecond\ny"] });
		await w.run("setup", ["--only", "keys"]);
		expect((await w.state()).keys).toBe(0);
		expect(seen(w.t)).toContain("everal lines");
		expect(seen(w.t)).not.toMatch(/sk-first|second/);
	});
});

test("the guide says the command has to be there", async () => {
	const text = await readFile(
		join(import.meta.dir, "../../../docs/getting-started.md"),
		"utf8",
	);
	const at = text.indexOf("`hatchlight setup`");
	expect(text.slice(at, at + 500)).toContain("#getting-the-command");
});

describe("following the first picture", () => {
	const only = ["--only", "test"];

	/** Looking at the session fails `times` times, or is never answered. */
	function failing(
		w: Awaited<ReturnType<typeof whole>>,
		times: number,
		how: "fails" | "hangs",
	) {
		const { session } = w.api;
		let left = times;
		w.api.session = (id) => {
			if (left-- <= 0) return session(id);
			return how === "fails"
				? Promise.reject(new Error("connection lost"))
				: new Promise(() => {});
		};
	}

	for (const how of ["fails", "hangs"] as const) {
		test(`goes on past a look that ${how}`, async () => {
			const w = await whole({ typed: ["y", ""], lookMs: 20 });
			free(w.t, 1);
			w.provider.requiresKey = false;
			failing(w, 3, how);
			expect(await w.run("setup", only)).toBe(EXIT.ok);
			expect(w.out.join("\n")).toMatch(/done\s+First picture/);
			expect(w.err.join("\n")).toContain("trying again");
		});

		for (const stops of [true, false]) {
			test(`ends after too many that ${how}, saying it was ${stops ? "" : "perhaps not "}stopped`, async () => {
				const w = await whole({ typed: ["y", ""], lookMs: 20, stopMs: 400 });
				free(w.t, 1);
				w.provider.requiresKey = false;
				let open = () => {};
				w.provider.gate = new Promise((resolve) => {
					open = resolve;
				});
				failing(w, stops ? 10 : Number.POSITIVE_INFINITY, how);
				const { cancelJob } = w.api;
				const jobs: string[] = [];
				w.api.cancelJob = async (id) => {
					jobs.push(id);
					if (stops) await cancelJob(id);
				};
				expect(await w.run("setup", only)).toBe(EXIT.failed);
				const [session] = await w.sessions();
				const line = w.out.find((l) => /FAILED\s+First picture/.test(l));
				expect(line).toContain(session?.id as string);
				expect(line).toContain(
					stops ? "it was stopped" : "could not confirm that it was stopped",
				);
				for (const id of jobs) await cancelJob(id);
				open();
			});
		}
	}
});

test("Ctrl+C after a vote: the summary has the comparing, with its votes", async () => {
	let votes = 0;
	const w = await whole({
		typed: ["", "y", "a", "a"],
		onPrompt: (prompt) => {
			if (prompt.startsWith("Which") && ++votes === 2) w.interrupt();
		},
	});
	free(w.t);
	w.provider.requiresKey = false;
	expect(await w.run("setup", ["--only", "test"])).toBe(EXIT.interrupted);
	expect((await w.api.ranking()).comparisons).toBe(1);
	expect(w.out.join("\n")).toMatch(/done\s+Comparing models\s+1 vote/);
});

test("without a line that both shells read, none is offered", async () => {
	expect(resumeLine(["hatchlight", "C:\\a b\\"], "win32")).toBeNull();
});
