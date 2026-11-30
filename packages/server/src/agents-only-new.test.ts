import { afterEach, describe, expect, test } from "bun:test";
import {
	mkdir,
	mkdtemp,
	readdir,
	readFile,
	rm,
	writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LEGACY_NAME } from "@hatchlight/core";
import { type AgentId, Agents, type Launch } from "./agents";
import { createApp } from "./app";
import type { Runtime } from "./runtime";

const dirs: string[] = [];
afterEach(async () => {
	for (const dir of dirs.splice(0)) await rm(dir, { recursive: true });
});

const LAUNCH: Launch = { command: "/opt/hatchlight", args: ["mcp"] };
const FREE = { allowPaid: false, spendLimitUsd: null };
const ENTRY = { command: "npx", args: ["another"] };

async function setup() {
	const home = await mkdtemp(join(tmpdir(), "hatchlight-only-new-"));
	dirs.push(home);
	const folder = async (name: string, file: string) => {
		await mkdir(join(home, name));
		return join(home, name, file);
	};
	const paths: Record<AgentId | "claude-desktop", string> = {
		"claude-desktop": await folder("Claude", "claude_desktop_config.json"),
		"claude-code": join(home, ".claude.json"),
		cursor: await folder("cursor", "mcp.json"),
		codex: await folder("codex", "config.toml"),
		vscode: join(home, "none"),
	};
	const runs: string[][] = [];
	const agents = new Agents(
		async () => ({
			code: LAUNCH,
			desktop: LAUNCH,
			claudeDesktopConfig: paths["claude-desktop"],
			shell: "posix",
			targets: async () =>
				(["claude-code", "cursor", "codex"] as const).map((id) => ({
					id,
					launch: LAUNCH,
					config: paths[id],
					program: `/fake/${id}`,
					installed: true,
					shell: "posix" as const,
				})),
		}),
		async (argv) => {
			runs.push(argv);
			return { code: 0, timedOut: false, output: "" };
		},
	);
	const app = createApp({
		agents,
		providers: { onKeysChanged: () => {} },
	} as unknown as Runtime & { agents: Agents });
	const put = async (id: string, body: unknown) => {
		const response = await app.fetch(
			new Request(`http://localhost:4096/api/agents/${id}`, {
				method: "PUT",
				headers: { "content-type": "application/json" },
				body: JSON.stringify(body),
			}),
		);
		const text = await response.text();
		return {
			status: response.status,
			code: text ? (JSON.parse(text).code as string) : null,
		};
	};
	const status = async () =>
		(await (
			await app.fetch(new Request("http://localhost:4096/api/agents"))
		).json()) as { onlyNew?: boolean };
	return { agents, paths, runs, put, status, home };
}

const ONLY_NEW = { ...FREE, onlyNew: true };

describe("adding only", () => {
	test("is said to be known", async () => {
		expect((await (await setup()).status()).onlyNew).toBe(true);
	});

	for (const id of ["claude-desktop", "claude-code", "cursor"] as const) {
		for (const entry of [ENTRY, LAUNCH, null, 5, "", false, [], {}]) {
			test(`${id} with ${JSON.stringify(entry)} is refused, and nothing is written`, async () => {
				const s = await setup();
				const text = JSON.stringify({ mcpServers: { hatchlight: entry } });
				await writeFile(s.paths[id], text);
				const before = (await readdir(s.home, { recursive: true })).sort();
				expect(await s.put(id, ONLY_NEW)).toEqual({
					status: 400,
					code: "agentAlreadyThere",
				});
				expect(await readFile(s.paths[id], "utf8")).toBe(text);
				expect((await readdir(s.home, { recursive: true })).sort()).toEqual(
					before,
				);
				expect(s.runs).toEqual([]);
			});
		}
	}

	test("Codex with one is refused", async () => {
		for (const toml of [
			'[mcp_servers.hatchlight]\ncommand = "npx"\n',
			"[mcp_servers]\nhatchlight = 5\n",
		]) {
			const s = await setup();
			await writeFile(s.paths.codex, toml);
			expect((await s.put("codex", ONLY_NEW)).code).toBe("agentAlreadyThere");
			expect(s.runs).toEqual([]);
		}
	});

	for (const entry of [
		{ command: LAUNCH.command, args: ["mcp"] },
		{ command: "someone", args: [] },
		null,
	]) {
		test(`Claude Desktop with ${JSON.stringify(entry)} under the old name is refused`, async () => {
			const s = await setup();
			const path = s.paths["claude-desktop"];
			const text = JSON.stringify({ mcpServers: { [LEGACY_NAME]: entry } });
			await writeFile(path, text);
			expect((await s.put("claude-desktop", ONLY_NEW)).code).toBe(
				"agentAlreadyThere",
			);
			expect(await readFile(path, "utf8")).toBe(text);
		});
	}

	test("not even one agreed to be replaced is", async () => {
		const s = await setup();
		const text = JSON.stringify({ mcpServers: { hatchlight: ENTRY } });
		await writeFile(s.paths.cursor, text);
		const cursor = (await s.agents.status()).agents.find(
			(a) => a.id === "cursor",
		);
		const replace = cursor?.foreignId;
		expect(replace).toBeString();
		expect((await s.put("cursor", { ...ONLY_NEW, replace })).status).toBe(400);
		expect(await readFile(s.paths.cursor, "utf8")).toBe(text);
	});

	test("of two at once, one is added, and the other refused", async () => {
		for (const id of ["cursor", "claude-desktop"]) {
			const s = await setup();
			const answers = await Promise.all([
				s.put(id, ONLY_NEW),
				s.put(id, { allowPaid: true, spendLimitUsd: 9, onlyNew: true }),
			]);
			expect(answers.map((a) => a.status)).toEqual([204, 400]);
			expect(await readFile(s.paths[id as "cursor"], "utf8")).not.toContain(
				"allow-paid",
			);
		}
	});

	test("what is not true or false is refused", async () => {
		const s = await setup();
		for (const id of ["cursor", "claude-desktop"]) {
			for (const onlyNew of ["true", 1, {}]) {
				expect((await s.put(id, { ...FREE, onlyNew })).status).toBe(400);
			}
		}
		expect(await readdir(join(s.home, "cursor"))).toEqual([]);
	});

	test("without it, or false, all is as before", async () => {
		for (const onlyNew of [{}, { onlyNew: false }]) {
			const s = await setup();
			for (const id of ["cursor", "claude-desktop"] as const) {
				expect((await s.put(id, { ...FREE, ...onlyNew })).status).toBe(204);
				expect(
					(await s.put(id, { allowPaid: true, spendLimitUsd: 2, ...onlyNew }))
						.status,
				).toBe(204);
				expect(await readFile(s.paths[id], "utf8")).toContain("--allow-paid");
			}
		}
	});
});

test("the refusal also speaks of the old name", async () => {
	const s = await setup();
	await writeFile(
		s.paths["claude-desktop"],
		JSON.stringify({ mcpServers: { [LEGACY_NAME]: ENTRY } }),
	);
	const refused = s.agents.connectClaudeDesktop(FREE, true);
	await expect(refused).rejects.toThrow("old name");
});
