import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { rmSync, symlinkSync, writeFileSync } from "node:fs";
import * as fs from "node:fs/promises";
import {
	lstat,
	mkdir,
	mkdtemp,
	readdir,
	readFile,
	rm,
	symlink,
	writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { envVariable, LEGACY_NAME } from "@hatchlight/core";
import { Agents, agentsSetup, type Launch } from "./agents";
import { createApp } from "./app";
import type { Runtime } from "./runtime";

const dirs: string[] = [];
afterEach(async () => {
	for (const dir of dirs.splice(0)) await rm(dir, { recursive: true });
});

const OLD = LEGACY_NAME;
const FREE = { allowPaid: false, spendLimitUsd: null };
const PAID = { allowPaid: true, spendLimitUsd: 5 };
const LAUNCH: Launch = {
	command: "/opt/hatchlight/hatchlight-server",
	args: ["mcp", "--resources", "/opt/hatchlight/resources"],
	env: { HATCHLIGHT_MODELS_DIR: "/models" },
};
/** Another server, with a token of its own. */
const FOREIGN = {
	command: "npx",
	args: ["-y", "another", "--key", "secret"],
	env: { ANOTHER_TOKEN: "secret" },
	disabled: true,
};
/** This app's from before the rename, with what a person added. */
const LEGACY = {
	command: `/opt/${OLD}`,
	args: ["mcp", "--data-dir", "/d"],
	env: { OTHER: "x" },
};

async function desktop(launch: Launch = LAUNCH) {
	const folder = await mkdtemp(join(tmpdir(), "hatchlight-foreign-"));
	dirs.push(folder);
	const path = join(folder, "claude_desktop_config.json");
	const agents = new Agents(async () => ({
		code: launch,
		desktop: launch,
		claudeDesktopConfig: path,
		shell: "posix",
	}));
	const app = createApp({
		agents,
		providers: { onKeysChanged: () => {} },
	} as unknown as Runtime & { agents: Agents });
	let said = "";
	return {
		agents,
		/** What the last answer said. */
		said: () => said,
		put: (mcpServers: Record<string, unknown>) =>
			writeFile(path, JSON.stringify({ theme: "dark", mcpServers })),
		text: () => readFile(path, "utf8"),
		servers: async () => JSON.parse(await readFile(path, "utf8")).mcpServers,
		files: () => readdir(folder),
		status: async () => (await agents.status()).claudeDesktop,
		call: async (method: string, body?: unknown) => {
			const response = await app.fetch(
				new Request("http://localhost:4096/api/agents/claude-desktop", {
					method,
					headers: { "content-type": "application/json" },
					...(body !== undefined && { body: JSON.stringify(body) }),
				}),
			);
			const text = await response.text();
			said = text;
			return [response.status, text ? JSON.parse(text).code : null];
		},
	};
}

const written = (policy: string[] = []) => ({
	command: LAUNCH.command,
	args: [...LAUNCH.args, ...policy],
	env: LAUNCH.env,
});

describe("a server of another's in Claude Desktop", () => {
	test("is told, and is not connected", async () => {
		const d = await desktop();
		await d.put({ hatchlight: FOREIGN });
		const status = await d.status();
		expect(status).toEqual({
			available: true,
			connected: false,
			current: false,
			foreign: true,
			foreignId: expect.stringMatching(/^[0-9a-f]{64}$/),
			oldElsewhere: false,
			policy: null,
			problem: null,
		});
		// It says nothing of what the entry has, and is the same each time.
		expect(JSON.stringify(status)).not.toContain("secret");
		expect((await d.status()).foreignId).toBe(status.foreignId);
		const other = await desktop();
		await other.put({ hatchlight: FOREIGN });
		expect((await other.status()).foreignId).not.toBe(status.foreignId);
	});

	test("is neither replaced nor removed", async () => {
		const d = await desktop();
		await d.put({ hatchlight: FOREIGN });
		const before = [await d.text(), await d.files()];
		for (const body of [FREE, PAID, { ...FREE, replace: null }]) {
			expect(await d.call("PUT", body)).toEqual([400, "agentEntryExists"]);
		}
		expect(await d.call("DELETE")).toEqual([400, "agentEntryExists"]);
		expect([await d.text(), await d.files()]).toEqual(before);
		await expect(d.agents.connectClaudeDesktop(FREE)).rejects.toThrow(
			"Claude Desktop has a server named hatchlight that is not this app's",
		);
	});

	test("is replaced by its id, and nothing of it kept", async () => {
		const d = await desktop();
		await d.put({ other: { command: "o" }, hatchlight: FOREIGN });
		const { foreignId: replace } = await d.status();
		expect(await d.call("PUT", { ...PAID, replace })).toEqual([204, null]);
		expect(await d.servers()).toEqual({
			other: { command: "o" },
			hatchlight: written(["--allow-paid", "--spend-limit", "5"]),
		});
		expect(await d.status()).toMatchObject({
			connected: true,
			current: true,
			foreign: false,
			foreignId: null,
			policy: PAID,
		});
		expect(await d.call("DELETE")).toEqual([204, null]);
	});

	for (const [name, servers] of Object.entries({
		"another one": { hatchlight: { ...FOREIGN, args: ["changed"] } },
		"this app's own": { hatchlight: written() },
		"this app's own, under the old name": { [OLD]: LEGACY },
		none: {},
	})) {
		test(`agreed to, is not replaced when there is ${name} by then`, async () => {
			const d = await desktop();
			await d.put({ hatchlight: FOREIGN });
			const { foreignId: replace } = await d.status();
			await d.put(servers);
			const before = [await d.text(), await d.files()];
			expect(await d.call("PUT", { ...FREE, replace })).toEqual([
				400,
				"agentEntryChanged",
			]);
			expect([await d.text(), await d.files()]).toEqual(before);
		});
	}

	test("is replaced once: of two at once, the second is refused", async () => {
		const d = await desktop();
		await d.put({ hatchlight: FOREIGN });
		const { foreignId: replace } = await d.status();
		const answers = await Promise.all([
			d.call("PUT", { ...FREE, replace }),
			d.call("PUT", { ...PAID, replace }),
		]);
		expect(answers).toEqual([
			[204, null],
			[400, "agentEntryChanged"],
		]);
		expect(await d.servers()).toEqual({ hatchlight: written() });
	});

	test("is never replaced when asked to add only, even by its id", async () => {
		const d = await desktop();
		await d.put({ hatchlight: FOREIGN });
		const before = [await d.text(), await d.files()];
		const { foreignId: replace } = await d.status();
		for (const more of [{}, { replace }, { replace: "x" }]) {
			expect(await d.call("PUT", { ...FREE, onlyNew: true, ...more })).toEqual([
				400,
				"agentAlreadyThere",
			]);
		}
		expect([await d.text(), await d.files()]).toEqual(before);
	});

	test("the route takes only text to replace", async () => {
		const d = await desktop();
		await d.put({ hatchlight: FOREIGN });
		const before = await d.text();
		for (const replace of [true, 5, {}, ["x"]]) {
			expect((await d.call("PUT", { ...FREE, replace }))[0]).toBe(400);
			expect(d.said()).toContain("replace must be text");
		}
		// Wrong, not absent.
		for (const replace of ["", "x"]) {
			expect(await d.call("PUT", { ...FREE, replace })).toEqual([
				400,
				"agentEntryChanged",
			]);
		}
		expect(await d.text()).toBe(before);
	});

	describe("beside this app's own under the old name", () => {
		const both = async () => {
			const d = await desktop();
			await d.put({ hatchlight: FOREIGN, [OLD]: LEGACY });
			return d;
		};

		test("is what is told", async () => {
			expect(await (await both()).status()).toMatchObject({
				connected: false,
				current: false,
				foreign: true,
				policy: null,
			});
		});

		test("both stay when connecting without its id", async () => {
			const d = await both();
			const before = await d.text();
			expect(await d.call("PUT", FREE)).toEqual([400, "agentEntryExists"]);
			expect(await d.text()).toBe(before);
		});

		test("replaced, both go, and nothing of either is kept", async () => {
			const d = await both();
			const { foreignId: replace } = await d.status();
			expect(await d.call("PUT", { ...FREE, replace })).toEqual([204, null]);
			expect(await d.servers()).toEqual({ hatchlight: written() });
		});

		test("disconnecting takes out the old one only, once", async () => {
			const d = await both();
			const { foreignId } = await d.status();
			expect(await d.call("DELETE")).toEqual([204, null]);
			expect(await d.servers()).toEqual({ hatchlight: FOREIGN });
			expect((await d.status()).foreignId).toBe(foreignId);
			expect(await d.call("DELETE")).toEqual([400, "agentEntryExists"]);
			expect(await d.servers()).toEqual({ hatchlight: FOREIGN });
		});
	});

	describe("with one of ours under the old name that uses a server elsewhere", () => {
		const TOKEN = envVariable(OLD, "TOKEN");
		const olds: Record<string, unknown> = {
			address: { ...LEGACY, args: ["mcp", "--url", "https://a"] },
			token: { ...LEGACY, args: ["mcp", "--token=t"] },
			variable: { ...LEGACY, env: { [TOKEN]: "t" } },
			"new variable": { ...LEGACY, env: { HATCHLIGHT_URL: "https://a" } },
			"variables given to env, through WSL": {
				command: "wsl.exe",
				args: [
					...["-d", "U", "-e", "env", `${TOKEN}=T`],
					...[`${envVariable(OLD, "URL")}=U`, `/opt/${OLD}`, "mcp"],
				],
			},
			"a variable given to env": {
				command: "/usr/bin/env",
				args: [`${TOKEN}=T`, `/opt/${OLD}`, "mcp"],
			},
			"an address of its own": { ...LEGACY, url: "https://a" },
			"an address by another name": { ...LEGACY, serverUrl: "https://a" },
			headers: { ...LEGACY, headers: {} },
			"variable passed on": { ...LEGACY, env: { WSLENV: `X:${TOKEN}/p` } },
		};
		const REFUSED = [400, "agentOldElsewhere"];
		for (const [how, old] of Object.entries(olds)) {
			for (const [beside, servers] of Object.entries({
				alone: {},
				"beside another's": { hatchlight: FOREIGN },
				"beside this app's": { hatchlight: written() },
			})) {
				test(`connecting changes nothing (${how}, ${beside})`, async () => {
					const d = await desktop();
					await d.put({ ...servers, [OLD]: old });
					const before = [await d.text(), await d.files()];
					const status = await d.status();
					expect(status).toMatchObject({
						oldElsewhere: true,
						connected: beside !== "beside another's",
						foreign: beside === "beside another's",
					});
					expect(await d.call("PUT", FREE)).toEqual(REFUSED);
					expect(d.said()).toContain("old name");
					for (const replace of [status.foreignId ?? "x", "x"]) {
						expect(await d.call("PUT", { ...FREE, replace })).toEqual(REFUSED);
					}
					expect(await d.call("PUT", { ...FREE, onlyNew: true })).toEqual([
						...[400, "agentAlreadyThere"],
					]);
					expect([await d.text(), await d.files()]).toEqual(before);
					// Disconnecting takes it out, as ever.
					expect(await d.call("DELETE")).toEqual([204, null]);
					expect(await d.servers()).toEqual(
						beside === "beside another's" ? servers : {},
					);
					expect((await d.status()).oldElsewhere).toBe(false);
				});
			}
		}

		test("folders given to env are not that", async () => {
			const d = await desktop();
			await d.put({
				[OLD]: {
					command: "/usr/bin/env",
					args: [
						...[`${envVariable(OLD, "MODELS_DIR")}=/HATCHLIGHT_TOKEN=/m`],
						...["OTHER_TOKEN=t", `/opt/${OLD}`, "mcp"],
					],
				},
			});
			expect(await d.status()).toMatchObject({
				connected: true,
				oldElsewhere: false,
			});
			expect(await d.call("PUT", FREE)).toEqual([204, null]);
		});

		test("another's under that name does not count", async () => {
			const d = await desktop();
			const old = { command: "npx", args: ["another", "--url", "x"] };
			await d.put({ [OLD]: old });
			expect((await d.status()).oldElsewhere).toBe(false);
			expect(await d.call("PUT", FREE)).toEqual([204, null]);
			expect((await d.servers())[OLD]).toEqual(old);
		});
	});

	for (const args of [[{ toString: 1 }], [["mcp"]], ["mcp", { a: 1 }]]) {
		test(`under the old name, one with ${JSON.stringify(args)} is nobody's error`, async () => {
			const d = await desktop();
			const old = { command: `/opt/${OLD}`, args };
			await d.put({ [OLD]: old });
			expect(await d.status()).toMatchObject({ connected: false });
			expect(await d.call("DELETE")).toEqual([204, null]);
			expect(await d.call("PUT", FREE)).toEqual([204, null]);
			expect(await d.servers()).toEqual({ [OLD]: old, hatchlight: written() });
		});
	}

	test("a variable that cannot be text is moved as it is written", async () => {
		const d = await desktop();
		const env = { A: { toString: 1 }, WSLENV: { toString: 1 } };
		await d.put({ [OLD]: { ...LEGACY, env } });
		expect((await d.status()).connected).toBe(true);
		expect(await d.call("PUT", FREE)).toEqual([204, null]);
		expect((await d.servers()).hatchlight.env.A).toBe('{"toString":1}');
	});

	test("under both names, both stay", async () => {
		const d = await desktop();
		await d.put({ hatchlight: FOREIGN, [OLD]: FOREIGN });
		const before = await d.text();
		expect(await d.call("PUT", FREE)).toEqual([400, "agentEntryExists"]);
		expect(await d.call("DELETE")).toEqual([400, "agentEntryExists"]);
		expect(await d.text()).toBe(before);
		const { foreignId: replace } = await d.status();
		expect(await d.call("PUT", { ...FREE, replace })).toEqual([204, null]);
		expect(await d.servers()).toEqual({
			hatchlight: written(),
			[OLD]: FOREIGN,
		});
	});

	for (const [name, entry] of Object.entries<unknown>({
		"a token in the environment": {
			...written(),
			env: { ...LAUNCH.env, HATCHLIGHT_TOKEN: "t" },
		},
		"an address in the environment, in other letters": {
			...written(),
			env: { hatchlight_url: "https://a" },
		},
		"an old variable": {
			...written(),
			env: { [envVariable(OLD, "TOKEN")]: "t" },
		},
		"an address": written(["--url", "https://a"]),
		"an address in one word": written(["--url=https://a"]),
		"a token": written(["--token", "t"]),
		"a token in one word": written(["--token=t"]),
		"what the app shows for a server elsewhere": {
			command: "hatchlight",
			args: ["mcp", "--url", "https://a"],
			env: { HATCHLIGHT_TOKEN: "t" },
		},
		"a variable through wsl": {
			command: "wsl.exe",
			args: ["-d", "U", "-e", "env", "X=1", "/opt/hatchlight", "mcp"],
		},
		"a script named after the app": {
			command: "/home/a/bin/hatchlight-remote.sh",
			args: ["mcp"],
		},
		"a shell": { command: "/bin/sh", args: ["-c", "hatchlight mcp"] },
		"another script by Bun": {
			command: "/b/bun",
			args: ["/x/index.ts", "mcp"],
		},
		"a checkout by node": {
			command: "/usr/bin/node",
			args: ["/h/hatchlight/packages/cli/src/index.ts", "mcp"],
		},
		"a program found by its name": {
			command: "hatchlight-server",
			args: ["mcp"],
		},
		"another program with another option": {
			command: "/opt/other",
			args: ["mcp", "--data-dir", "/d"],
		},
		"another program with options of its own": {
			command: "/opt/other",
			args: ["mcp", "--data-dir", "/d", "--other", "/r"],
		},
		"another program with resources that are no path": {
			command: "/opt/other",
			args: ["mcp", "--resources", "r"],
		},
		"a script with no whole path": {
			command: "bun",
			args: ["./packages/cli/src/index.ts", "mcp"],
		},
		"a table for variables that is none": { ...written(), env: "X=1" },
		"another program's own option": {
			command: "/usr/local/bin/docs-server",
			args: ["mcp", "--resources", "/srv/docs", "--api-key", "X"],
		},
		"another program's own option, with its data": {
			command: "/usr/local/bin/docs-server",
			args: ["mcp", "--data-dir", "/d", "--resources", "/srv", "--x"],
		},
		"a program that only begins as Bun": {
			command: "/opt/bundle",
			args: ["/w/packages/cli/src/index.ts", "mcp"],
		},
		"a list among its arguments": { ...written(), args: [["mcp"]] },
		"a list that reads as ours": {
			...written(),
			args: [...LAUNCH.args, ["x"]],
		},
		"what cannot be text among its arguments": {
			...written(),
			args: [{ toString: 1 }],
		},
		"a token given to env through WSL": {
			command: "wsl.exe",
			args: [
				"-d",
				"U",
				"-e",
				"env",
				"HATCHLIGHT_TOKEN=t",
				"/o/hatchlight",
				"mcp",
			],
		},
		"a token given after its own words": written(["hatchlight_token=t"]),
		"a token passed on to WSL": {
			...written(),
			env: { WSLENV: "X/p:HATCHLIGHT_TOKEN/u" },
		},
		"an address passed on, first": {
			...written(),
			env: { WSLENV: "hatchlight_url" },
		},
		"an address by another name": { ...written(), serverUrl: "https://a" },
		headers: { ...written(), headers: { authorization: "t" } },
		"also an address of its own": { ...written(), url: "https://a" },
		"of another kind": { ...written(), type: "http" },
	})) {
		test(`is one with ${name}`, async () => {
			const d = await desktop();
			await d.put({ hatchlight: entry });
			const before = await d.text();
			expect(await d.status()).toMatchObject({
				connected: false,
				foreign: true,
			});
			expect(await d.call("DELETE")).toEqual([400, "agentEntryExists"]);
			expect(await d.call("PUT", FREE)).toEqual([400, "agentEntryExists"]);
			expect(await d.text()).toBe(before);
		});
	}
});

/**
 * The ways versions have started Hatchlight in Claude Desktop's settings, on
 * each system, but for a server elsewhere. Those that can be told: not a build
 * moved and renamed, that has no resources or has options not Hatchlight's:
 * the first (ff9035b), the rename (0e889c7), what was kept in it (289a7bf),
 * and the npm package (4a1383a).
 */
const OWN: Record<string, Launch> = {};
for (const name of [OLD, "hatchlight"]) {
	const variable = (suffix: string) => envVariable(name, suffix);
	const own = (form: string, command: string, ...args: string[]) => {
		OWN[`${name}, ${form}`] = { command, args };
	};
	own(
		"the Windows app",
		`C:\\Program Files\\${name}\\${name}-server.exe`,
		"mcp",
	);
	own(
		"the Windows app, with its resources",
		`C:\\Users\\a b\\AppData\\Local\\${name}\\${name}-server.exe`,
		...["mcp", "--resources", `C:\\Users\\a b\\AppData\\Local\\${name}`],
	);
	own(
		"the Windows app, by a long path",
		`\\\\?\\C:\\Program Files\\${name}\\${name}-server.exe`,
		...["mcp", "--resources", "C:\\x"],
	);
	own("a Windows network disk", `\\\\nas\\apps\\${name}.exe`, "mcp");
	own("Windows, in capitals", `C:\\${name}\\${name.toUpperCase()}.EXE`, "mcp");
	own("a preview", `C:\\Users\\a\\AppData\\${name}-preview.exe`, "mcp");
	own(
		"the Mac app",
		`/Applications/${name}.app/Contents/MacOS/${name}-server`,
		...["mcp", "--resources", `/Applications/${name}.app/Contents/Resources`],
	);
	own("the Linux app", `/usr/bin/${name}-server`, "mcp");
	own("an AppImage", `/tmp/.mount_abc/usr/bin/${name}-server`, "mcp");
	own("a build", `/opt/${name}/bin/${name}`, "mcp", "--data-dir", "/data");
	for (const triple of [
		"x86_64-unknown-linux-gnu",
		"aarch64-apple-darwin",
		"x86_64-pc-windows-msvc.exe",
	]) {
		own(`built for ${triple}`, `/src/binaries/${name}-server-${triple}`, "mcp");
	}
	const script = "packages/cli/src/index.ts";
	own("a checkout", "/home/a/.bun/bin/bun", `/home/a/${name}/${script}`, "mcp");
	own(
		"a checkout on Windows",
		"C:\\Users\\a\\.bun\\bin\\bun.exe",
		...[`C:\\src\\${name}\\packages\\cli\\src\\index.ts`, "mcp"],
	);
	for (const [where, distro] of [
		["", ["-d", "Ubuntu"]],
		[", a distro named mcp", ["-d", "mcp"]],
	] as const) {
		own(
			`through WSL${where}`,
			"wsl.exe",
			...[...distro, "-e", `/opt/${name}/${name}`, "mcp"],
		);
		own(
			`a checkout through WSL${where}`,
			"wsl.exe",
			...[...distro, "-e", "/u/bun", `/h/${name}/${script}`, "mcp"],
		);
	}
	own(
		"through WSL, with its folders",
		"wsl.exe",
		...["-d", "U", "-e", "env", `${variable("DATA_DIR")}=/d`],
		...[`${variable("MODELS_DIR")}=/m m`, `/opt/${name}`, "mcp"],
	);
}
Object.assign(OWN, {
	"a checkout in a folder of another name": {
		command: "/usr/bin/bun",
		args: ["/home/a/work/packages/cli/src/index.ts", "mcp"],
	},
	"a checkout by another build of Bun": {
		command: "/opt/bun-debug",
		args: ["/w/packages/cli/src/index.ts", "mcp"],
	},
	"a checkout on a network disk": {
		command: "C:\\bun.exe",
		args: ["\\\\wsl$\\U\\w\\packages\\cli\\src\\index.ts", "mcp"],
	},
	"the npm package": { command: "bunx", args: ["hatchlight", "mcp"] },
	"the npm package, with its data": {
		command: "bunx",
		args: ["hatchlight", "mcp", "--data-dir", "/d"],
	},
	"the npm package through WSL": {
		command: "wsl.exe",
		args: [
			...["-d", "U", "-e", "env", "HATCHLIGHT_DATA_DIR=/d"],
			...["bunx", "hatchlight", "mcp"],
		],
	},
	"the npm package, told its resources": {
		command: "/usr/bin/bun",
		args: [
			...["/h/node_modules/hatchlight/bin/hatchlight.js", "mcp"],
			...["--resources", "/h/node_modules/hatchlight/resources"],
		],
	},
	"a build given another name": {
		command: "/home/a/bin/hl",
		args: ["mcp", "--resources", "/opt/resources"],
	},
	"a build given another name, with its data": {
		command: "/home/a/bin/hl",
		args: ["mcp", "--data-dir", "/d", "--resources", "/opt/resources"],
	},
	"an app an upgrade replaced while it ran": {
		command: "/usr/bin/hatchlight-server (deleted)",
		args: ["mcp", "--resources", "/usr/lib/hatchlight"],
	},
	"a build of another name an upgrade replaced": {
		command: "/usr/bin/hl (deleted)",
		args: ["mcp", "--resources", "/usr/lib/hatchlight"],
	},
	"Bun, replaced while it ran": {
		command: "/u/bun (deleted)",
		args: ["/w/packages/cli/src/index.ts", "mcp"],
	},
	"Bun of npm, replaced while it ran": {
		command: "/u/bun.exe (deleted)",
		args: ["/w/packages/cli/src/index.ts", "mcp"],
	},
	"Bun's build to profile": {
		command: "/u/bun-profile",
		args: ["/w/packages/cli/src/index.ts", "mcp"],
	},
	"its name alone, as its help says": { command: "hatchlight", args: ["mcp"] },
} satisfies Record<string, Launch>);

/** What a version, or the person, added to those. */
const ADDED: Record<string, (entry: Launch) => unknown> = {
	alone: (entry) => entry,
	paid: (entry) => ({ ...entry, args: [...entry.args, "--allow-paid"] }),
	"with a limit": (entry) => ({
		...entry,
		args: [...entry.args, "--allow-paid", "--spend-limit", "7"],
	}),
	"with its folders": (entry) => ({
		...entry,
		env: { HATCHLIGHT_DATA_DIR: "/d", HATCHLIGHT_MODELS_DIR: "/m" },
	}),
	"with its folders of then": (entry) => ({
		...entry,
		env: { [envVariable(OLD, "MODELS_DIR")]: "/m" },
	}),
	// Kept from the entry of before the rename.
	"with what a person had": (entry) => ({
		...entry,
		args: [...entry.args, "--other=1", "--insecure", "x", "--allow-paid"],
		env: { OTHER: "x", WSLENV: "HATCHLIGHT_MODELS_DIR/p" },
	}),
	"with other fields": (entry) => ({
		...entry,
		...{ disabled: true, envFile: "/e", type: "stdio", autoApprove: ["x"] },
	}),
};

/** How this installation is started now. */
const NOW: Record<string, Launch> = {
	app: LAUNCH,
	wsl: {
		command: "wsl.exe",
		args: ["-d", "Other", "-e", "/o/hatchlight", "mcp"],
	},
	npm: { command: "bunx", args: ["hatchlight", "mcp"] },
	checkout: {
		command: "/usr/bin/bun",
		args: ["/w/packages/cli/src/index.ts", "mcp"],
	},
};

describe("this app's own in Claude Desktop, as any version wrote it", () => {
	for (const [form, own] of Object.entries(OWN)) {
		test(`is not asked about: ${form}`, async () => {
			for (const [now, launch] of Object.entries(NOW)) {
				const d = await desktop(launch);
				for (const [added, change] of Object.entries(ADDED)) {
					const entry = change(own) as Launch;
					// The app never wrote this one, so it kept nothing of a person's in it.
					if (own.command === "hatchlight" && /had|fields/.test(added))
						continue;
					// A program of any other name is not told from another's then.
					if (/\/hl\b/.test(own.command) && added.endsWith("had")) continue;
					await d.put({ hatchlight: entry });
					const status = await d.status();
					expect([now, added, status.connected, status.foreign]).toEqual([
						...[now, added, true, false],
					]);
					expect(status.foreignId).toBeNull();
					expect(status.policy).toEqual({
						allowPaid: entry.args.includes("--allow-paid"),
						spendLimitUsd: entry.args.includes("--spend-limit") ? 7 : null,
					});
					await d.agents.disconnectClaudeDesktop();
					expect(await d.servers()).toEqual({});
					await d.put({ hatchlight: entry });
					await d.agents.connectClaudeDesktop(FREE);
					expect(await d.servers()).toEqual({ hatchlight: launch });
				}
			}
		}, 60_000);
	}

	test("also as this version writes it, on each system", async () => {
		for (const options of [
			{ platform: "linux", program: "/opt/any" },
			{ platform: "linux" },
			{ platform: "darwin", program: "/A/hatchlight-server" },
			{ platform: "win32", program: "C:\\h\\hatchlight-server.exe" },
			{ platform: "linux", npmPackage: "hatchlight" },
			{ platform: "linux", env: { WSL_DISTRO_NAME: "U" } },
		] as const) {
			const { desktop: launch } = await agentsSetup({
				home: "/home/a",
				dataDir: "/data",
				resources: "/resources",
				run: async () => null,
				mounts: async () => null,
				find: async () => null,
				...options,
				env: {
					HATCHLIGHT_MODELS_DIR: "/m",
					APPDATA: "C:\\nowhere",
					LOCALAPPDATA: "C:\\nowhere",
					...("env" in options && options.env),
				},
			});
			const before = await desktop(launch);
			await before.put({});
			await before.agents.connectClaudeDesktop(PAID);
			const servers = await before.servers();
			expect(await before.status()).toMatchObject({
				connected: true,
				current: true,
			});
			// And by an installation somewhere else.
			if ("program" in options) continue;
			const d = await desktop();
			// The script is this test here, and the checkout's in the app.
			const script = "/w/packages/cli/src/index.ts";
			await d.put(
				JSON.parse(JSON.stringify(servers).replace(Bun.main, script)),
			);
			expect(await d.status()).toMatchObject({
				connected: true,
				foreign: false,
			});
		}
	});

	test("a word that is only a variable's name sets none", async () => {
		const d = await desktop();
		await d.put({ hatchlight: written(["HATCHLIGHT_TOKEN"]) });
		expect(await d.status()).toMatchObject({ connected: true, foreign: false });
	});

	test("a program is the one of now whatever its name, with other data", async () => {
		const launch = { command: "/opt/any", args: ["mcp", "--data-dir", "/now"] };
		const d = await desktop(launch);
		await d.put({
			hatchlight: { command: "/opt/any", args: ["mcp", "--data-dir", "/then"] },
		});
		expect(await d.status()).toMatchObject({ connected: true, foreign: false });
	});

	test("so is what was moved from the old name", async () => {
		const d = await desktop();
		await d.put({
			[OLD]: { ...LEGACY, args: [...LEGACY.args, "--other=1", "x"] },
		});
		await d.agents.connectClaudeDesktop(FREE);
		expect((await d.servers()).hatchlight).toEqual({
			command: LAUNCH.command,
			args: [...LAUNCH.args, "--data-dir", "/d", "--other=1", "x"],
			env: { OTHER: "x", ...LAUNCH.env },
		});
		expect(await d.status()).toMatchObject({ connected: true, current: true });
	});
});

describe("settings another program changes meanwhile", () => {
	const OTHERS = '{"mcpServers":{"other":{"command":"new"}}}';
	/** Agents whose settings change once read, before they are written. */
	async function racing() {
		const folder = await mkdtemp(join(tmpdir(), "hatchlight-race-"));
		dirs.push(folder);
		const path = join(folder, "settings.json");
		let change: (() => void) | null = null;
		// Both look at this between the reading and the writing.
		const launch: Launch = {
			get command() {
				change?.();
				return LAUNCH.command;
			},
			args: LAUNCH.args,
		};
		const agents = new Agents(async () => ({
			code: LAUNCH,
			desktop: launch,
			claudeDesktopConfig: path,
			shell: "posix",
			targets: async () => [
				{
					id: "cursor",
					launch,
					config: path,
					program: null,
					installed: true,
					shell: "posix",
				},
			],
		}));
		return {
			agents,
			path,
			folder,
			during: (act: () => void) => {
				change = () => {
					change = null;
					act();
				};
			},
		};
	}

	for (const [name, act] of Object.entries({
		"Claude Desktop, connecting": (a: Agents) => a.connectClaudeDesktop(FREE),
		"Claude Desktop, disconnecting": (a: Agents) => a.disconnectClaudeDesktop(),
		"Cursor, connecting": (a: Agents) => a.connect("cursor", FREE),
		"Cursor, disconnecting": (a: Agents) => a.disconnect("cursor"),
	})) {
		const own = JSON.stringify({ mcpServers: { hatchlight: written() } });
		const agent = name.split(",")[0] as string;
		for (const [how, before, now] of [
			["written", own, OTHERS],
			["taken away", own, null],
			["made", null, OTHERS],
		] as const) {
			if (before === null && name.includes("disconnecting")) continue;
			test(`are left as they are: ${name}, ${how}`, async () => {
				const r = await racing();
				if (before !== null) await writeFile(r.path, before);
				r.during(() =>
					now === null ? rmSync(r.path) : writeFileSync(r.path, now),
				);
				await expect(act(r.agents)).rejects.toMatchObject({
					code: "agentSettingsChanged",
					params: { agent },
				});
				expect(await readFile(r.path, "utf8").catch(() => null)).toBe(now);
				// Nothing else is left, nor a copy of what was not changed.
				expect(await readdir(r.folder)).toEqual(
					now === null ? [] : ["settings.json"],
				);
			});
		}

		const backupOf = (path: string) =>
			readFile(`${path}.before-hatchlight`, "utf8").catch(() => null);

		for (const first of [null, "first"]) {
			const kept = first === null ? "none" : "one";
			test(`a write leaves a copy, where there was ${kept}: ${name}`, async () => {
				const r = await racing();
				await writeFile(r.path, own);
				if (first) await writeFile(`${r.path}.before-hatchlight`, first);
				await act(r.agents);
				expect(await backupOf(r.path)).toBe(first ?? own);
				expect((await readdir(r.folder)).sort()).toEqual([
					...["settings.json", "settings.json.before-hatchlight"],
				]);
			});
		}

		test(`another program's copy, made meanwhile, stays: ${name}`, async () => {
			// With what it copied replaced, so this is refused, and not.
			for (const refused of [true, false]) {
				const r = await racing();
				await writeFile(r.path, own);
				r.during(() => {
					writeFileSync(`${r.path}.before-hatchlight`, "another's");
					if (refused) writeFileSync(r.path, OTHERS);
				});
				const done = await act(r.agents).then(
					() => null,
					(error) => error.code,
				);
				expect(done).toBe(refused ? "agentSettingsChanged" : null);
				expect(await backupOf(r.path)).toBe("another's");
				expect((await readdir(r.folder)).sort()).toEqual([
					...["settings.json", "settings.json.before-hatchlight"],
				]);
			}
		});

		test(`a copy that cannot be made stops the write: ${name}`, async () => {
			const r = await racing();
			await writeFile(r.path, own);
			const real = fs.copyFile;
			const copy = spyOn(fs, "copyFile").mockImplementation((async () => {
				throw Object.assign(new Error("no space"), { code: "ENOSPC" });
			}) as typeof real);
			const said = await act(r.agents).then(
				() => null,
				(error) => error.code,
			);
			copy.mockRestore();
			expect(said).toBe("ENOSPC");
			expect(await readFile(r.path, "utf8")).toBe(own);
			expect(await readdir(r.folder)).toEqual(["settings.json"]);
		});

		test(`a copy's link to nothing is written through: ${name}`, async () => {
			const r = await racing();
			await writeFile(r.path, own);
			const backup = `${r.path}.before-hatchlight`;
			// One link to another, by its name and by its whole path.
			await symlink("second", backup);
			await symlink(join(r.folder, "kept"), join(r.folder, "second"));
			await act(r.agents);
			expect(await readFile(join(r.folder, "kept"), "utf8")).toBe(own);
			expect((await lstat(backup)).isSymbolicLink()).toBe(true);
			expect(await readFile(r.path, "utf8")).not.toBe(own);
		});

		test(`a copy's link goes where the system says: ${name}`, async () => {
			const r = await racing();
			await writeFile(r.path, own);
			await mkdir(join(r.folder, "far", "deep"), { recursive: true });
			await symlink(join("far", "deep"), join(r.folder, "sub"));
			await symlink("sub/../kept", `${r.path}.before-hatchlight`);
			await act(r.agents);
			expect(await readFile(join(r.folder, "far", "kept"), "utf8")).toBe(own);
			expect(await readdir(r.folder)).not.toContain("kept");
		});

		test(`a copy's link filled meanwhile keeps what it has: ${name}`, async () => {
			const r = await racing();
			await writeFile(r.path, own);
			await symlink("kept", `${r.path}.before-hatchlight`);
			const real = fs.readlink;
			const look = spyOn(fs, "readlink").mockImplementation((async (
				path: string,
			) => {
				writeFileSync(join(r.folder, "kept"), "another's");
				return real(path);
			}) as typeof real);
			await act(r.agents).finally(() => look.mockRestore());
			expect(await readFile(join(r.folder, "kept"), "utf8")).toBe("another's");
		});

		test(`a copy's link that never ends stops the write: ${name}`, async () => {
			const r = await racing();
			await writeFile(r.path, own);
			await symlink("0", `${r.path}.before-hatchlight`);
			let made = 0;
			const look = spyOn(fs, "readlink").mockImplementation((async () => {
				// It gives up well before this.
				if (made < 200) symlinkSync("nothing", join(r.folder, `${made}`));
				return `${made++}`;
			}) as unknown as typeof fs.readlink);
			await expect(
				act(r.agents).finally(() => look.mockRestore()),
			).rejects.toMatchObject({ code: "EEXIST" });
			expect(made).toBe(40);
			expect(await readFile(r.path, "utf8")).toBe(own);
		});

		for (const [what, to, code] of [
			["a folder that is gone", "gone/kept", "ENOENT"],
			["itself", "settings.json.before-hatchlight", "ELOOP"],
		] as const) {
			test(`a copy's link to ${what} stops the write: ${name}`, async () => {
				const r = await racing();
				await writeFile(r.path, own);
				await symlink(to, `${r.path}.before-hatchlight`);
				await expect(act(r.agents)).rejects.toMatchObject({ code });
				expect(await readFile(r.path, "utf8")).toBe(own);
				expect((await readdir(r.folder)).sort()).toEqual([
					...["settings.json", "settings.json.before-hatchlight"],
				]);
			});
		}

		test(`a copy from before stays: ${name}`, async () => {
			const r = await racing();
			await writeFile(r.path, own);
			await writeFile(`${r.path}.before-hatchlight`, "first");
			r.during(() => writeFileSync(r.path, OTHERS));
			await expect(act(r.agents)).rejects.toMatchObject({
				code: "agentSettingsChanged",
			});
			expect(await readFile(`${r.path}.before-hatchlight`, "utf8")).toBe(
				"first",
			);
		});

		test(`with a byte order mark, and unchanged, are written: ${name}`, async () => {
			const r = await racing();
			await writeFile(r.path, `\ufeff${own}`);
			await act(r.agents);
			expect(await readFile(`${r.path}.before-hatchlight`, "utf8")).toContain(
				own,
			);
		});
	}
});

test("without Claude Desktop, or with settings not read, none is another's", async () => {
	const d = await desktop();
	const none = { foreign: false, foreignId: null };
	expect(await d.status()).toMatchObject(none);
	await mkdir(join(dirs.at(-1) as string, "claude_desktop_config.json"));
	expect(await d.status()).toMatchObject({ ...none, connected: false });
});
