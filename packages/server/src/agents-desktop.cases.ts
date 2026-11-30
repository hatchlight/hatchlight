/**
 * Claude Desktop settings files to compare with what Hatchlight did to them
 * before other agents were connected. `agents-desktop.recorded.json` has the
 * answers of that version, made by running `record` on it.
 */
import {
	lstat,
	mkdtemp,
	readFile,
	rm,
	symlink,
	writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

interface Launch {
	command: string;
	args: string[];
	env?: Record<string, string>;
}

interface Connector {
	status(): Promise<{ claudeDesktop: unknown }>;
	connectClaudeDesktop(policy: {
		allowPaid: boolean;
		spendLimitUsd: number | null;
	}): Promise<void>;
	disconnectClaudeDesktop(): Promise<void>;
}

type Make = (load: () => Promise<never>) => Connector;

const OLD = "open-reel";
const PROGRAM = "/opt/hatchlight/hatchlight";
const LAUNCHES: Record<string, Launch> = {
	plain: {
		command: PROGRAM,
		args: ["mcp", "--data-dir", "/data"],
		env: { HATCHLIGHT_MODELS_DIR: "/models" },
	},
	wsl: { command: "wsl.exe", args: ["-d", "U", "-e", PROGRAM, "mcp"] },
	bun: {
		command: "/usr/bin/bun",
		args: ["/src/hatchlight/packages/cli/src/index.ts", "mcp"],
	},
};

const entry = (command: unknown, ...args: unknown[]) => ({ command, args });

const ENTRIES: Record<string, unknown> = {
	"bunx of the old name": entry("bunx", OLD, "mcp", "--allow-paid"),
	"bunx of the old name through wsl": entry(
		"wsl.exe",
		...["-d", "U", "-e", "bunx", OLD, "mcp", "--allow-paid"],
	),
	"the old bare name": entry(OLD, "mcp", "--allow-paid"),
	"bun run": entry(
		"bun",
		...["run", `/home/a/${OLD}/packages/cli/src/index.ts`, "mcp"],
	),
	"this program with an unknown option": entry(PROGRAM, "mcp", "--other", "x"),
	"this program by bun with an unknown option": entry(
		"/usr/bin/bun",
		...["/src/x.ts", "mcp", "--other=1"],
	),
	current: LAUNCHES.plain,
	"current through wsl": LAUNCHES.wsl,
	"current by bun": LAUNCHES.bun,
	"current, paid": entry(
		PROGRAM,
		...["mcp", "--data-dir", "/data", "--allow-paid", "--spend-limit", "7"],
	),
	"with a limit in one word": entry(
		PROGRAM,
		...["mcp", "--allow-paid", "--spend-limit=5"],
	),
	"with an odd limit": entry(
		PROGRAM,
		...["mcp", "--allow-paid", "--spend-limit", "1e-7"],
	),
	"with two limits": entry(
		PROGRAM,
		...["mcp", "--allow-paid", "--spend-limit", "1", "--spend-limit", "9"],
	),
	"a limit without paid": entry(PROGRAM, "mcp", "--spend-limit", "5"),
	"what a person added": {
		...entry(
			`C:\\${OLD}\\${OLD}-server.exe`,
			...["mcp", "--data-dir", "/d", "--resources", "/r", "--allow-paid"],
		),
		env: {
			OPEN_REEL_MODELS_DIR: "/m",
			WSLENV: "OPEN_REEL_MODELS_DIR/p:X",
			OTHER: "x",
		},
	},
	"a value that is an option of the launch": entry(
		...([`/opt/${OLD}`, "mcp", "--resources", "/data", "/data"] as const),
	),
	"a server elsewhere": {
		...entry("hatchlight", "mcp", "--url", "https://nas.example"),
		env: { HATCHLIGHT_TOKEN: "secret" },
	},
	"a server elsewhere, the old way": entry(
		...([`/opt/${OLD}`, "mcp", "--url", "https://a", "--token", "t"] as const),
	),
	"a folder of the old name": entry("node", `/h/${OLD}-dev/x.js`, "mcp"),
	foreign: entry("npx", "-y", "another", "mcp"),
	ssh: entry("ssh", "nas", OLD, "mcp"),
	docker: entry("docker", "run", "-i", "hatchlight", "mcp"),
	"another wsl program": entry("wsl.exe", "-d", "U", "-e", "/opt/x", "mcp"),
	"without mcp": entry(PROGRAM, "serve"),
	"nothing after": entry(PROGRAM),
	"numbers for arguments": entry(PROGRAM, "mcp", 5, null, true),
	"a number for a program": entry(5, "mcp"),
	"no arguments": { command: PROGRAM },
	"arguments that are text": { command: PROGRAM, args: "mcp" },
	"extra fields": { ...LAUNCHES.plain, disabled: true, envFile: "/e" },
	"odd environment": { ...entry(`/opt/${OLD}`, "mcp"), env: ["a"] },
	url: { url: "https://example.test/mcp" },
	empty: {},
	null: null,
	false: false,
	text: "text",
	list: [],
};

const FILES: Record<string, string> = {
	"an empty file": "",
	"only spaces": " \n",
	"broken JSON": "{ nope",
	"a list": "[]",
	"a null": "null",
	"text alone": '"x"',
	"servers in a list": '{"mcpServers":[]}',
	"servers in text": '{"mcpServers":"x"}',
	"no servers": '{"theme":"dark","mcpServers":null}',
	"a byte order mark": '\ufeff{"theme":"dark"}',
	comments: '{/* a */"mcpServers":{}}',
};

const FREE = { allowPaid: false, spendLimitUsd: null };
const PAID = { allowPaid: true, spendLimitUsd: 5 };

/** What a version of the app does with each case, by the case's name. */
export async function record(make: Make): Promise<Record<string, string>> {
	const results: Record<string, string> = {};
	const root = await mkdtemp(join(tmpdir(), "hatchlight-desktop-"));
	const path = join(root, "claude_desktop_config.json");
	const run = async (
		name: string,
		desktop: Launch,
		put: () => Promise<unknown>,
	) => {
		const agents = make(
			async () =>
				({
					code: desktop,
					desktop,
					claudeDesktopConfig: path,
					shell: "posix",
				}) as never,
		);
		const after = async (act: () => Promise<unknown>) => {
			await rm(path, { force: true });
			await rm(`${path}.before-hatchlight`, { force: true });
			await put();
			const before = await readFile(path, "utf8").catch(() => null);
			const error = await act().then(
				(value) => value ?? null,
				(e) => (e as { code?: string }).code ?? "error",
			);
			const file = await readFile(path, "utf8").catch(() => null);
			const backup = await readFile(`${path}.before-hatchlight`, "utf8").catch(
				() => null,
			);
			const same = (text: string | null) => (text === before ? "same" : text);
			const link = await lstat(path).then(
				(found) => found.isSymbolicLink(),
				() => false,
			);
			return {
				answer: error,
				file: same(file),
				backup: backup === null ? null : same(backup),
				...(link && { link }),
			};
		};
		results[name] = JSON.stringify({
			status: await after(async () => (await agents.status()).claudeDesktop),
			connect: await after(() => agents.connectClaudeDesktop(FREE)),
			connectPaid: await after(() => agents.connectClaudeDesktop(PAID)),
			disconnect: await after(() => agents.disconnectClaudeDesktop()),
		});
	};
	try {
		for (const [launch, desktop] of Object.entries(LAUNCHES)) {
			for (const [name, value] of Object.entries(ENTRIES)) {
				for (const key of ["hatchlight", OLD]) {
					await run(`${launch}: ${name} as ${key}`, desktop, () =>
						writeFile(
							path,
							JSON.stringify({ a: 1, mcpServers: { b: {}, [key]: value } }),
						),
					);
				}
			}
			await run(`${launch}: both names`, desktop, () =>
				writeFile(
					path,
					JSON.stringify({
						mcpServers: {
							hatchlight: entry("npx", "x"),
							[OLD]: entry(`/opt/${OLD}`, "mcp"),
						},
					}),
				),
			);
			for (const [name, text] of Object.entries(FILES)) {
				await run(`${launch}: ${name}`, desktop, () => writeFile(path, text));
			}
			await run(`${launch}: no file`, desktop, async () => {});
			await run(`${launch}: a link to nothing`, desktop, () =>
				symlink(join(root, "nowhere"), path),
			);
			await run(`${launch}: a large file`, desktop, () =>
				writeFile(path, `{}${" ".repeat(16 * 1024 * 1024)}`),
			);
		}
		return results;
	} finally {
		await rm(root, { recursive: true });
	}
}
