import { homedir } from "node:os";
import { join } from "node:path";
import { byHand, commandLine, policyArgs } from "@hatchlight/core/agents";
import { bestLocal } from "@hatchlight/core/recommend";
import type {
	LocalModelStatus,
	LocalModelsView,
	ModelFolder,
	ModelSpec,
} from "@hatchlight/core/types";
import { ServerError } from "@hatchlight/mcp";
import type {
	AgentPolicy,
	AgentStatus,
	AgentsStatus,
} from "@hatchlight/server";
import {
	canBePreferred,
	defaultModel,
	done,
	isLocal,
	usableModels,
} from "@hatchlight/tools";
import {
	bytes,
	COMMON_HELP,
	type Command,
	type Context,
	EXIT,
	type Io,
	json,
	MAX_LOOKS,
	pause,
	SeveralLinesError,
	soon,
	table,
	UsageError,
	type Values,
} from "./command";
import {
	APPS,
	brokenModels,
	computerProblems,
	computerRows,
	findModel,
	followInstall,
	fullPath,
	installText,
	skippedText,
	variantOf,
} from "./manage";
import { canDuel, RANK_COMMANDS, stopJobs, turnNow, yes } from "./rank";

/**
 * From just installed to a first picture and an agent connected. Each step
 * looks at what is there and asks before it changes anything; pressing Enter
 * at every question changes nothing.
 */

const STEPS = ["computer", "models", "keys", "agents", "test"] as const;
type Step = (typeof STEPS)[number];

const AGENTS = [
	"claude-desktop",
	"claude-code",
	"cursor",
	"vscode",
	"codex",
] as const;
type Agent = (typeof AGENTS)[number];

/** Of a kind in the ranking, and plainly English: no service translates it. */
export const FIRST_PROMPT =
	"A lighthouse on a cliff at dusk, with the light of the lamp on the water";

/** How long what is going on may take to end after Ctrl+C. */
const END_MS = 30_000;

const FREE: AgentPolicy = { allowPaid: false, spendLimitUsd: null };

interface Outcome {
	step: Step;
	what: string;
	state: "done" | "already" | "skipped" | "failed";
	detail: string;
}

/** The person is done answering: the rest is skipped. */
class Quit extends Error {}

const said = (error: unknown) => (error as Error).message ?? String(error);

class Setup {
	readonly outcomes: Outcome[] = [];
	/** Steps with something left that running this again can do. */
	readonly left = new Set<Step>();
	step: Step = "computer";
	/** What options asked for and is not done yet. */
	wanted: { install?: string; connect: string[] };

	constructor(
		readonly values: Values,
		readonly context: Context,
	) {
		this.wanted = {
			install: values.install as string | undefined,
			connect: named(values.connect) ?? [],
		};
	}

	/** Something asked for by --connect is done, or was before. */
	connected(id: string): void {
		this.wanted.connect = this.wanted.connect.filter((name) => name !== id);
	}

	/** A command to show, on the same data as this one. */
	hint = (command: string): string => {
		const dir = this.values["data-dir"] as string | undefined;
		if (!dir) return command;
		const line = resumeLine([dir]);
		// One that a shell may misread is left for the person to write.
		const safe = line && !line.startsWith("(") ? line : "<the same folder>";
		return `${command} --data-dir ${safe}`;
	};

	note(
		state: Outcome["state"],
		what: string,
		detail: string,
		/** Whether running setup again can do it. */
		again = state === "skipped" || state === "failed",
	): void {
		this.outcomes.push({ step: this.step, what, state, detail });
		if (again) this.left.add(this.step);
		if (state === "failed") this.context.io.err(`! ${what}: ${detail}`);
		if (state === "already") {
			this.context.io.err(`${what}: already done (${detail}).`);
		}
	}

	/** Ends here once Ctrl+C was pressed. */
	check(): void {
		if (this.context.io.signal.aborted) throw new Quit();
	}

	/** Does one thing, whose failure does not stop the others. */
	async attempt(what: string, work: () => Promise<void>): Promise<void> {
		this.check();
		try {
			await work();
		} catch (error) {
			if (error instanceof Quit) throw error;
			this.note("failed", what, said(error));
		}
		this.check();
	}

	private answered(answer: string | null): string {
		const text = answer?.trim();
		if (
			text === undefined ||
			this.context.io.signal.aborted ||
			/^q(uit)?$/i.test(text)
		) {
			throw new Quit();
		}
		return text;
	}

	/** Asks at the terminal, for what is typed from now on. */
	async ask(question: string): Promise<string> {
		await this.quiet();
		const { io } = this.context;
		return this.answered(await io.readLine(`${question} `));
	}

	/** Asks for a yes: Enter, or anything else, is no. */
	async agrees(question: string): Promise<boolean> {
		return yes(await this.ask(`${question} [y/N]`));
	}

	/** Asks for what must not be seen. */
	async secret(question: string): Promise<string> {
		await this.quiet();
		const { io } = this.context;
		try {
			return this.answered(await io.readSecret(`${question} `));
		} catch (error) {
			if (!(error instanceof SeveralLinesError)) throw error;
			io.err(error.message);
			return "";
		}
	}

	/**
	 * Forgets what was typed. Input that never goes quiet is a key held down:
	 * what it would answer is not what a person says, so nothing is asked.
	 */
	private async quiet(): Promise<void> {
		const { io } = this.context;
		const quiet = await io.discardTyped();
		this.check();
		if (quiet) return;
		io.err("Something keeps typing, such as a key held down: stopped here.");
		throw new Quit();
	}
}

async function computer(s: Setup): Promise<void> {
	const { api, io } = s.context;
	const view = await api.localModels();
	for (const line of table(computerRows(view))) io.err(line);
	const problems = [...computerProblems(view), ...brokenModels(view)];
	for (const problem of problems) io.err(`! ${problem}`);
	const { gpus } = view.hardware;
	s.note(
		"done",
		"This computer",
		gpus.map((gpu) => gpu.name).join(", ") || "no graphics card",
	);
}

const holds = (folder: ModelFolder) =>
	`${folder.checkpoints} checkpoints and ${folder.loras} LoRAs${skippedText(folder)}`;

/** Models other apps have, used where they are. */
async function folders(s: Setup): Promise<void> {
	const { api, io } = s.context;
	const linked = await api.modelFolders();
	const suggested = await api.modelFolderSuggestions();
	for (const folder of linked) {
		s.note("already", folder.path ?? "A folder", holds(folder));
	}
	const link = (path: string) =>
		s.attempt(path, async () => {
			const folder = await api.addModelFolder(path);
			io.err(`Linked ${folder.path ?? path}: ${holds(folder)}.`);
			s.note("done", path, "linked");
		});
	for (const { path, app } of suggested) {
		s.check();
		if (s.values.yes) {
			await link(path);
		} else if (!io.interactive) {
			s.note("skipped", path, "link it with --yes");
		} else if (
			await s.agrees(
				`Use the models of ${APPS[app]} in ${path}? They stay where they are: nothing is copied, moved or deleted.`,
			)
		) {
			await link(path);
		} else {
			s.note("skipped", path, "not linked");
		}
	}
	// Asked for once: later, `folders add` takes more.
	if (!io.interactive || s.values.yes || linked.length > 0) return;
	for (;;) {
		const typed = await s.ask(
			"Another folder with models? Type its path (Enter for none):",
		);
		if (typed === "" || /^no?$/i.test(typed)) return;
		if (yes(typed)) {
			io.err("Type the folder's path.");
			continue;
		}
		// No shell reads what is typed here.
		const path = /^~[\\/]/.test(typed)
			? join(homedir(), typed.slice(2))
			: typed;
		await link(fullPath(io.cwd, path));
	}
}

const toDownload = (model: LocalModelStatus) =>
	Math.max(0, model.size - model.receivedBytes);

/** Being installed, or waiting to be. */
const installing = (model: LocalModelStatus) =>
	model.state !== "available" && model.state !== "installed";

/** Makes pictures from words: not an editor, an upscaler or for videos. */
const drawsFromWords = (model: LocalModelStatus) =>
	model.media === "image" &&
	model.tasks.includes("text-to-image") &&
	!model.tasks.includes("upscale");

/** Why a model cannot be installed here, or null when it can. */
function refusal(
	model: LocalModelStatus,
	view: LocalModelsView,
	/** It has to make pictures from words alone. */
	words: boolean,
): string | null {
	const variant = variantOf(model);
	if (model.media === "text") return `${model.name} makes no pictures.`;
	if (words && !drawsFromWords(model)) {
		return `${model.name} makes no pictures from words alone. Get it with: hatchlight install ${model.id}`;
	}
	if (!variant || variant.fit === "none") {
		return `${model.name} does not run on this computer.`;
	}
	if (!installing(model) && toDownload(model) > view.disk.freeBytes) {
		return `${model.name} takes ${bytes(toDownload(model))}, and only ${bytes(view.disk.freeBytes)} is free in ${view.disk.path}.`;
	}
	return null;
}

/** Says what a model takes; false, with why, when it cannot be installed. */
function shows(
	s: Setup,
	model: LocalModelStatus,
	view: LocalModelsView,
	words: boolean,
): boolean {
	const { io } = s.context;
	const why = refusal(model, view, words);
	const variant = variantOf(model);
	if (why || !variant) {
		io.err(why ?? `${model.name} does not run on this computer.`);
		return false;
	}
	io.err(
		`${installText(model, variant, toDownload(model))} ${bytes(view.disk.freeBytes)} free.`,
	);
	return true;
}

async function install(s: Setup, model: LocalModelStatus): Promise<void> {
	const { api, io, startedServer, lookMs } = s.context;
	const again = s.hint(`hatchlight install ${model.id}`);
	const cancel = s.hint(`hatchlight install --cancel ${model.id}`);
	await s.attempt(model.name, async () => {
		io.err(
			startedServer
				? "Ctrl+C stops the download; what was downloaded is kept."
				: "Ctrl+C stops waiting, and leaves the download to Hatchlight.",
		);
		let code: number;
		try {
			await api.install(model.id);
			code = await followInstall(model, s.context, s.hint);
		} catch (error) {
			// It may have started all the same.
			if (startedServer) await soon(api.cancelInstall(model.id), lookMs);
			throw error;
		}
		if (code === EXIT.ok) {
			io.err(`${model.name} is installed.`);
			s.wanted.install = undefined;
			s.note("done", model.name, "installed");
			return;
		}
		const going = startedServer
			? null
			: `Hatchlight may still be downloading it; stop it with: ${cancel}`;
		if (code === EXIT.interrupted) {
			s.note(
				"skipped",
				model.name,
				going ?? `stopped: \`${again}\` goes on from there`,
			);
			throw new Quit();
		}
		const view = await soon(api.localModels(), lookMs);
		const now = view?.models.find((m) => m.id === model.id);
		s.note(
			"failed",
			model.name,
			going && (!now || installing(now))
				? `could not be followed. ${going}`
				: `not installed; try again with: ${again}`,
		);
	});
}

/** The free models that make pictures from words, ready now. */
const readyModels = async (s: Setup) =>
	(await usableModels(s.context.api, false)).filter(
		(m) => canBePreferred(m) && canDuel(m),
	);

/** The model --install names. */
async function installNamed(s: Setup, name: string): Promise<void> {
	const { api } = s.context;
	const chosen = await findModel(api, name);
	if (chosen.ready) {
		s.wanted.install = undefined;
		s.note("already", chosen.name, "installed");
	} else if (shows(s, chosen, await api.localModels(), false)) {
		await install(s, chosen);
	} else {
		s.note("failed", chosen.name, "cannot be installed here");
	}
}

/** A model on this computer, to make pictures for free. */
async function model(s: Setup): Promise<void> {
	const { api, io } = s.context;
	// Done first, and all that was asked for.
	if (s.values.install != null) return;
	const ready = await readyModels(s);
	if (ready.length > 0) {
		s.note("already", "A model", ready.map((m) => m.id).join(", "));
		return;
	}
	const view = await api.localModels();
	const best = bestLocal(
		view.models.filter((m) => refusal(m, view, true) == null),
	);
	if (best) {
		io.err("Recommended for this computer, free to use:");
		shows(s, best, view, true);
	} else {
		io.err(
			"No model would run well on this computer. Cloud models need no graphics card: the next step takes a key for one.",
		);
	}
	if (!io.interactive) {
		s.note(
			"skipped",
			"A model",
			`install one with --install ${best?.id ?? "<id>"}`,
		);
		return;
	}
	/** The model asked about, which a yes is to. */
	let offered = best;
	for (;;) {
		const answer = await s.ask(
			offered
				? `${installing(offered) ? `${offered.name} is being installed. Wait for it?` : `Download ${offered.name}?`} Or type another id from \`hatchlight catalog\`. [y/N]`
				: "Type the id of a model from `hatchlight catalog` to see it (Enter for none):",
		);
		if (yes(answer)) {
			if (offered) return install(s, offered);
			continue;
		}
		if (answer === "" || /^no?$/i.test(answer)) {
			s.note("skipped", "A model", "nothing was downloaded");
			return;
		}
		try {
			const other = await findModel(api, answer);
			// One that cannot be had is no longer what a yes is to.
			offered = shows(s, other, view, true) ? other : undefined;
			if (offered?.ready) {
				s.note("already", other.name, "installed");
				return;
			}
		} catch (error) {
			if (!(error instanceof UsageError)) throw error;
			io.err(error.message);
			offered = undefined;
		}
	}
}

async function keys(s: Setup): Promise<void> {
	const { api, io } = s.context;
	const cloud = (await api.providers()).filter((p) => p.requiresKey);
	for (const provider of cloud.filter((p) => p.hasKey)) {
		s.note("already", `Key for ${provider.name}`, "set");
	}
	const missing = cloud.filter((p) => !p.hasKey);
	if (missing.length === 0) return;
	const later = `optional: ${s.hint("hatchlight keys set <provider>")}`;
	if (!io.interactive) {
		s.note("skipped", "Cloud keys", later);
		return;
	}
	if (
		!(await s.agrees(
			`Add keys for cloud models (${missing.map((p) => p.name).join(", ")})? They are optional, and what you make with them is charged to your account there.`,
		))
	) {
		s.note("skipped", "Cloud keys", later);
		return;
	}
	for (const { id, name } of missing) {
		const key = await s.secret(`Key for ${name} (not shown; Enter skips):`);
		if (!key) {
			s.note("skipped", `Key for ${name}`, s.hint(`hatchlight keys set ${id}`));
			continue;
		}
		await s.attempt(`Key for ${name}`, async () => {
			try {
				await api.setKey(id, key);
			} catch (error) {
				// Whatever is said of it, the key itself is not.
				throw new Error(said(error).replaceAll(key, "(the key)"));
			}
			io.err(`The key for ${name} is set.`);
			s.note("done", `Key for ${name}`, "set");
		});
	}
}

/** What an agent may spend: nothing, unless a limit was typed. */
async function policy(s: Setup, name: string): Promise<AgentPolicy> {
	if (
		!(await s.agrees(
			`Let ${name} also use paid models, on your keys, up to a limit?`,
		))
	) {
		return FREE;
	}
	for (;;) {
		const typed = await s.ask(
			`The most ${name} may spend per connection, in dollars, such as 5 (Enter for nothing: paid models stay off):`,
		);
		if (typed === "") return FREE;
		const limit = /^\$?(\d+(\.\d+)?)$/.exec(typed)?.[1];
		if (Number(limit) > 0 && Number.isFinite(Number(limit))) {
			return { allowPaid: true, spendLimitUsd: Number(limit) };
		}
		s.context.io.err("Type an amount above 0, such as 5.");
	}
}

/**
 * Whether an agent can be connected without touching anything that is there:
 * it says it is not connected, and nothing by this name is seen.
 */
function connectable(status: AgentsStatus, id: Agent): boolean {
	// A server that does not know how to add only could change what is there.
	if (status.onlyNew !== true) return false;
	if (id === "claude-desktop") {
		const { available, connected, foreign, problem } = status.claudeDesktop;
		// An older server does not say `foreign`: it adds only where nothing is.
		return (
			available &&
			connected === false &&
			!foreign &&
			!status.claudeDesktop.oldElsewhere &&
			problem === null
		);
	}
	const agent = status.agents.find((a) => a.id === id);
	return (
		agent?.available === true &&
		agent.connected === false &&
		!agent.present &&
		agent.canConnect
	);
}

/** Shows what a person does themselves, where nothing may be changed here. */
function showByHand(
	agent: AgentStatus,
	wsl: string[] | null,
	{ io }: Context,
): void {
	const { name, config, command } = agent;
	const where = agent.shell === "powershell" ? ", in PowerShell" : "";
	if (agent.problem) io.err(`${name}: ${agent.problem}.`);
	if (agent.present) {
		io.err(
			`${name} already has a server named hatchlight, which is left as it is. To replace it, take it out first${agent.removeCommand ? `${where}:` : config ? `, in ${config}.` : "."}`,
		);
		if (agent.removeCommand) {
			io.err(`  ${commandLine(agent.removeCommand, agent.shell)}`);
		}
	}
	io.err(
		command
			? `To connect ${name} yourself, run${where}:`
			: agent.id === "vscode"
				? "To connect VS Code yourself, put this in its mcp.json:"
				: `To connect ${name} yourself, put this in ${config ?? "its settings"}:`,
	);
	for (const line of byHand(agent, FREE).split("\n")) io.err(`  ${line}`);
	if (agent.id === "claude-code" && wsl) {
		io.err("Or, from Linux in WSL:");
		io.err(`  ${commandLine([...wsl, ...policyArgs(FREE)], "posix")}`);
	}
}

/** How connecting an agent changes it, to agree to. */
const HOW: Record<Agent, string> = {
	"claude-desktop": "Its settings file is changed, and a copy kept beside it.",
	"claude-code": "It is asked through its own command, `claude mcp add`.",
	cursor: "Its settings file is changed, and a copy kept beside it.",
	codex: "It is asked through its own command, `codex mcp add`.",
	vscode: "",
};

/** Connects the agents --connect names, or asks about each. */
async function connectAgents(s: Setup, connect?: string[]): Promise<void> {
	const { api, io } = s.context;
	let status: AgentsStatus;
	try {
		status = await api.agents();
	} catch (error) {
		if (!(error instanceof ServerError) || error.status !== 404) throw error;
		s.note(
			connect ? "failed" : "skipped",
			"Agents",
			"this Hatchlight cannot connect them",
			connect != null,
		);
		return;
	}
	const paid = (await api.providers()).some((p) => p.requiresKey && p.hasKey);
	const { claudeDesktop: desktop } = status;
	const found = [
		{ id: "claude-desktop" as const, name: "Claude Desktop", ...desktop },
		...status.agents,
	].filter((a) => a.available);
	for (const id of connect ?? []) {
		if (!found.some((a) => a.id === id)) {
			s.note("failed", id, "not installed on this computer");
		}
	}
	const asked = found.filter((a) => !connect || connect.includes(a.id));
	if (found.length === 0 && !connect) {
		s.note("skipped", "Agents", "none was found on this computer", false);
	}
	for (const { id, name, connected, current, policy: now } of asked) {
		await s.attempt(name, async () => {
			const whole = status.agents.find((a) => a.id === id);
			if (connected && current) {
				const may = !now
					? ""
					: !now.allowPaid
						? ", without paid models"
						: now.spendLimitUsd == null
							? ", with paid models and no limit"
							: `, with paid models up to $${now.spendLimitUsd}`;
				s.connected(id);
				s.note("already", name, `connected${may}`);
				return;
			}
			if (!connectable(status, id)) {
				if (whole) showByHand(whole, status.claudeCodeWsl, s.context);
				const detail = whole
					? "by hand: what to do is shown above"
					: desktop.problem
						? desktop.problem
						: desktop.oldElsewhere
							? "it has a server under this app's old name that uses a Hatchlight elsewhere, which is left as it is: keep its token and remove it there first"
							: desktop.foreign
								? "it has a server named hatchlight that is not this app's, which is left as it is: to replace it, use the app, in Settings > AI agents"
								: !desktop.connected
									? "this Hatchlight is too old to be asked to add only: update it, or connect it in the app"
									: "it has a server named hatchlight that starts something else: change it in the app, in Settings > AI agents";
				s.note(connect ? "failed" : "skipped", name, detail, connect != null);
				return;
			}
			let may = FREE;
			if (!connect) {
				if (!io.interactive) {
					s.note("skipped", name, `connect it with --connect ${id}`);
					return;
				}
				if (!(await s.agrees(`Connect ${name}? ${HOW[id]}`))) {
					s.note("skipped", name, "not connected");
					return;
				}
				if (paid) may = await policy(s, name);
			}
			// Looked at again: it may have changed while the person answered.
			if (!connectable(await api.agents(), id)) {
				throw new Error("it changed meanwhile, so it was left as it is");
			}
			s.check();
			await api.connectAgent(id, { ...may, onlyNew: true });
			s.connected(id);
			io.err(`${name} is connected. Restart it to use Hatchlight there.`);
			s.note(
				"done",
				name,
				may.allowPaid
					? `connected, with paid models up to $${may.spendLimitUsd}`
					: "connected, without paid models",
			);
		});
	}
}

async function agents(s: Setup): Promise<void> {
	// Done first, and all that was asked for.
	if (s.values.connect == null) await connectAgents(s);
}

/** Makes a first picture, and stops it on Ctrl+C. */
async function firstPicture(s: Setup, fit: ModelSpec): Promise<void> {
	const { api, io, startedServer, pollMs = 500, stopMs, lookMs } = s.context;
	const what = "First picture";
	const { session, turn } = await api
		.createTurn({ prompt: FIRST_PROMPT, modelIds: [fit.id] })
		.catch((error) => {
			if (error instanceof ServerError) throw error;
			throw new Error(
				`${said(error)}: it may have been started; see ${s.hint("hatchlight gallery")}`,
			);
		});
	let now = turn;
	let failed = 0;
	const look = () => turnNow(api, session.id, turn.id);
	while (!done(now.jobs) && !io.signal.aborted && failed < MAX_LOOKS) {
		io.status(`${fit.name}: making a picture…`);
		await pause(pollMs, io.signal);
		const seen = await soon(look(), lookMs, io.signal);
		now = seen ?? now;
		failed = seen ? 0 : failed + 1;
		if (failed === 1 && !io.signal.aborted) {
			io.err("Could not see how the picture goes: trying again.");
		}
	}
	io.status(null);
	let how = "";
	if (!done(now.jobs)) {
		const stopped = await soon(stopJobs(session.id, now, s.context), stopMs);
		if (stopped) now = (await soon(look(), lookMs)) ?? now;
		how = stopped
			? `started in session ${session.id}, and it was stopped`
			: `started in session ${session.id}, and could not confirm that it was stopped: ${s.hint(`hatchlight status ${session.id}`)}`;
	}
	const assets = now.jobs.flatMap((job) => job.assets.map((a) => a.id));
	const save = s.hint(`hatchlight get ${assets[0]}`);
	if (assets.length > 0) {
		io.out(
			startedServer
				? `Session ${session.id}`
				: `Session ${session.id} · ${api.sessionUrl(session.id)}`,
		);
		io.out(`Made ${assets[0]} with ${fit.name}. Save it with: ${save}`);
		s.note("done", what, `${assets[0]}: save it with \`${save}\``);
	} else if (io.signal.aborted) {
		s.note("skipped", what, how || "it made nothing");
	} else if (how) {
		s.note("failed", what, `could not be followed: ${how}`);
	} else {
		throw new Error(
			now.jobs[0]?.error ?? `it made nothing; see session ${session.id}`,
		);
	}
}

/** Compares models blind: done once a vote was given. */
async function compare(s: Setup): Promise<void> {
	const { api, lookMs } = s.context;
	const what = "Comparing models";
	const code = await RANK_COMMANDS.rank?.run({}, [], s.context);
	const ranking = await soon(api.ranking({ media: "image" }), lookMs);
	const votes = ranking?.comparisons ?? 0;
	if (votes > 0) {
		s.note(
			"done",
			what,
			`${votes} ${votes === 1 ? "vote" : "votes"} kept: see \`${s.hint("hatchlight ranking")}\``,
		);
	} else if (code === EXIT.ok || code === EXIT.interrupted) {
		s.note("skipped", what, s.hint("hatchlight rank"));
	} else {
		s.note("failed", what, "it did not work; see above");
	}
}

/** A first picture, made for free, and a first comparison. */
async function test(s: Setup): Promise<void> {
	const { api, io } = s.context;
	const usable = await usableModels(api, false);
	const fit = await defaultModel(api, usable, {
		prompt: FIRST_PROMPT,
		references: 0,
	});
	if ((await api.gallery({ limit: 1 })).length > 0) {
		s.note(
			"already",
			"First picture",
			`see \`${s.hint("hatchlight gallery")}\``,
		);
	} else if (!fit) {
		s.note("skipped", "First picture", "no model on this computer is ready");
	} else if (
		io.interactive &&
		(await s.agrees(
			`Make a first picture with ${fit.name}, on this computer, for free?`,
		))
	) {
		await s.attempt("First picture", () => firstPicture(s, fit));
	} else {
		s.note("skipped", "First picture", s.hint("hatchlight generate <prompt>"));
	}
	if (usable.filter((m) => isLocal(m) && canDuel(m)).length < 2) return;
	if ((await api.ranking({ media: "image" })).comparisons > 0) {
		s.note(
			"already",
			"Comparing models",
			`see \`${s.hint("hatchlight ranking")}\``,
		);
	} else if (
		io.interactive &&
		(await s.agrees(
			"Compare your models blind, two at a time, for free, to learn which you prefer?",
		))
	) {
		await s.attempt("Comparing models", () => compare(s));
	} else {
		s.note("skipped", "Comparing models", s.hint("hatchlight rank"));
	}
}

const TITLES: Record<Step, string> = {
	computer: "This computer",
	models: "Models",
	keys: "Cloud keys",
	agents: "AI agents",
	test: "First picture",
};

const RUNS: Record<Step, ((s: Setup) => Promise<void>)[]> = {
	computer: [computer],
	models: [folders, model],
	keys: [keys],
	agents: [agents],
	test: [test],
};

/** Names separated by commas; undefined when the option was not given. */
const named = (value: Values[string]) =>
	(value as string | undefined)
		?.split(",")
		.map((name) => name.trim())
		.filter(Boolean);

function oneOf<T extends string>(
	values: Values,
	option: string,
	known: readonly T[],
): T[] | undefined {
	const names = named(values[option]);
	if (
		names &&
		(names.length === 0 || names.some((n) => !known.some((k) => k === n)))
	) {
		throw new UsageError(`--${option} takes some of ${known.join(",")}.`);
	}
	return names as T[] | undefined;
}

/**
 * A command as it is typed. On Windows, one that PowerShell and cmd.exe both
 * read the same, or else for PowerShell, which is then said; null when
 * neither is sure to read it whole.
 */
export function resumeLine(
	words: string[],
	platform: string = process.platform,
): string | null {
	if (platform !== "win32") return commandLine(words, "posix");
	const bare = (word: string) => /^[\w:./\\-]+$/.test(word);
	// PowerShell's versions pass these on in different ways.
	if (words.some((w) => w.includes('"') || (w.endsWith("\\") && !bare(w)))) {
		return null;
	}
	if (words.some((w) => /[$`%!\u201c-\u201e]/.test(w))) {
		return `(in PowerShell) ${commandLine(words, "powershell")}`;
	}
	return words.map((w) => (bare(w) ? w : `"${w}"`)).join(" ");
}

/** The command that does what is left, and nothing typed at a question. */
function resumeCommand({ left, values, wanted }: Setup): string | null {
	if (wanted.install != null) left.add("models");
	if (wanted.connect.length > 0) left.add("agents");
	if (left.size === 0) return null;
	const { yes: linking, "data-dir": dir } = values;
	return resumeLine([
		"hatchlight",
		"setup",
		"--only",
		STEPS.filter((step) => left.has(step)).join(","),
		...(linking && left.has("models") ? ["--yes"] : []),
		...(wanted.install != null ? ["--install", wanted.install] : []),
		...(wanted.connect.length > 0
			? ["--connect", wanted.connect.join(",")]
			: []),
		...(dir ? ["--data-dir", dir as string] : []),
	]);
}

const STATES: Record<Outcome["state"], string> = {
	done: "done",
	already: "already done",
	skipped: "skipped",
	failed: "FAILED",
};

function summary(s: Setup, io: Io): void {
	const resume = resumeCommand(s);
	if (s.values.json) {
		json(io, { mode: "personal", results: s.outcomes, resume });
		return;
	}
	io.out("");
	for (const line of table(
		s.outcomes.map((o) => [STATES[o.state], o.what, o.detail]),
	)) {
		io.out(line);
	}
	if (resume) io.out(`Go on with: ${resume}`);
}

/** Runs the steps in order, until the last or until the person is done. */
async function run(s: Setup, steps: Step[]): Promise<void> {
	const { io } = s.context;
	let quit = false;
	const { install: model, connect } = s.values;
	// What options ask for comes before any question, which may end it all.
	const first: [Step, () => Promise<void>][] = [
		...(model != null
			? [["models", () => installNamed(s, model as string)] as const]
			: []),
		...(connect != null
			? [["agents", () => connectAgents(s, named(connect))] as const]
			: []),
	].map(([step, work]) => [step, work]);
	for (const [step, work] of first) {
		s.step = step;
		try {
			await s.attempt(TITLES[step], work);
		} catch (error) {
			if (!(error instanceof Quit)) throw error;
			quit = true;
			break;
		}
	}
	for (const step of steps) {
		s.step = step;
		if (!quit) {
			io.err("");
			io.err(TITLES[step]);
		}
		for (const part of RUNS[step]) {
			// One part that fails does not stop the next.
			try {
				if (!quit) await s.attempt(TITLES[step], () => part(s));
			} catch (error) {
				if (!(error instanceof Quit)) throw error;
				quit = true;
			}
		}
		if (quit && !s.outcomes.some((o) => o.step === step)) {
			s.note("skipped", TITLES[step], "not reached");
		}
		// What was asked about when it ended is not done.
		if (quit) s.left.add(step);
	}
}

export const SETUP_COMMANDS: Record<string, Command> = {
	setup: {
		summary: "Set Hatchlight up, step by step, up to a first picture",
		usage: `Usage: hatchlight setup [options]

Looks at this computer, finds the models other apps have, offers a model
that runs well here, takes keys for cloud models, connects AI agents, and
makes a first picture. Asks before each change: Enter changes nothing, and q
or Ctrl+D goes to the summary. Run it again at any time: what is done is not
done again.

  --only <steps>    Only these steps: ${STEPS.join(",")}
  -y, --yes         Link the folders of other apps found here without asking.
                    Nothing else: it downloads, connects and spends nothing
  --install <id>    Download this model from \`hatchlight catalog\`
  --connect <ids>   Connect these agents, without paid models: claude-desktop,
                    claude-code,cursor,codex. One that has a server named
                    hatchlight is left as it is

Without a terminal, only --yes, --install and --connect change anything;
without them, what is missing is listed, and the exit code is 2. With --json,
only the summary goes to standard output.

${COMMON_HELP}`,
		options: {
			only: { type: "string" },
			yes: { type: "boolean", short: "y", default: false },
			install: { type: "string" },
			connect: { type: "string" },
		},
		interruptible: "once",
		stopsOnSignals: true,
		remote: "it sets up Hatchlight on this computer.",
		onServer(mode, values, io) {
			const why =
				mode === "demo"
					? "This Hatchlight is a public demo, which is set up by whoever runs it."
					: "This Hatchlight is a server with accounts: sign in to it in a browser, and its owner sets it up in Settings.";
			if (values.json) {
				json(io, { mode, results: [], resume: null, problem: why });
			}
			io.err(
				`${why} \`hatchlight setup\` is for Hatchlight on your own computer; nothing was changed.`,
			);
			return EXIT.failed;
		},
		async run(values, positionals, context) {
			const { io, api } = context;
			if (positionals.length > 0) {
				throw new UsageError(`Unexpected ${positionals[0]}.`);
			}
			const only = oneOf(values, "only", STEPS);
			const connect = oneOf(values, "connect", AGENTS);
			const steps = STEPS.filter((step) => !only || only.includes(step));
			if (values.install === "") throw new UsageError("--install takes an id.");
			for (const [option, step] of [
				["install", "models"],
				["yes", "models"],
				["connect", "agents"],
			] as const) {
				if (values[option] && !steps.includes(step)) {
					throw new UsageError(`--${option} needs ${step} in --only.`);
				}
			}
			const mode = await api.serverMode();
			if (mode !== "personal") {
				return (
					SETUP_COMMANDS.setup?.onServer?.(mode, values, io) ?? EXIT.failed
				);
			}
			const s = new Setup(values, {
				...context,
				// The summary alone goes to standard output, with --json.
				io: values.json ? { ...io, out: (line) => io.err(line) } : io,
			});
			let timer: ReturnType<typeof setTimeout> | undefined;
			let start = () => {};
			// Once interrupted it has so long to end, whatever it waits for.
			const late = new Promise<void>((resolve) => {
				start = () => {
					timer = setTimeout(
						() => {
							io.err(
								`Could not confirm how "${TITLES[s.step]}" ended: look before you run it again.`,
							);
							s.left.add(s.step);
							resolve();
						},
						context.stopMs ? context.stopMs * 3 : END_MS,
					);
				};
				io.signal.addEventListener("abort", start, { once: true });
				if (io.signal.aborted) start();
			});
			try {
				await Promise.race([run(s, steps), late]);
			} finally {
				clearTimeout(timer);
				io.signal.removeEventListener("abort", start);
				io.status(null);
			}
			summary(s, io);
			if (io.signal.aborted) return EXIT.interrupted;
			if (
				s.outcomes.some((o) => o.state === "failed") ||
				s.wanted.install != null ||
				s.wanted.connect.length > 0
			) {
				return EXIT.failed;
			}
			if (!io.interactive && !values.yes && !values.install && !connect) {
				io.err(
					"Nothing was changed. Run it in a terminal, or say what to do: see hatchlight setup --help",
				);
				return EXIT.usage;
			}
			return EXIT.ok;
		},
	},
};
