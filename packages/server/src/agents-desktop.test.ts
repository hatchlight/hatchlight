import { expect, test } from "bun:test";
import { LEGACY_NAME } from "@hatchlight/core";
import { Agents } from "./agents";
import { record } from "./agents-desktop.cases";
import recorded from "./agents-desktop.recorded.json";

const OLD = LEGACY_NAME;

/** Entries named hatchlight that were taken for this app's own, and are not. */
const FOREIGN = [
	// This app was never started so, under its name of now.
	"bunx of the old name",
	"bunx of the old name through wsl",
	"the old bare name",
	"bun run",
	"this program by bun with an unknown option",
	"a folder of the old name",
	// It uses a server elsewhere, with a token that may be nowhere else.
	"a server elsewhere",
	"a server elsewhere, the old way",
	// Another program.
	"foreign",
	"ssh",
	"docker",
	"another wsl program",
	// Nothing this app would have written.
	"without mcp",
	"nothing after",
	"a number for a program",
	"no arguments",
	"arguments that are text",
	"odd environment",
	"url",
	"empty",
	"null",
	"false",
	"text",
	"list",
];

const REFUSED = { answer: "agentEntryExists", file: "same", backup: null };

/** What is done now with each case meant to differ; the rest is as recorded. */
const DIFFERENT = Object.fromEntries(
	["plain", "wsl", "bun"].flatMap((launch) => {
		const now = {
			status: {
				answer: {
					available: true,
					connected: false,
					current: false,
					foreign: true,
					oldElsewhere: false,
					policy: null,
					problem: null,
				},
				file: "same",
				backup: null,
			},
			connect: REFUSED,
			connectPaid: REFUSED,
			disconnect: REFUSED,
		};
		// The old entry's token is kept: connecting would drop or move it.
		const old = {
			status: {
				answer: {
					...now.status.answer,
					connected: true,
					foreign: false,
					oldElsewhere: true,
					policy: { allowPaid: false, spendLimitUsd: null },
				},
				file: "same",
				backup: null,
			},
			connect: { ...REFUSED, answer: "agentOldElsewhere" },
			connectPaid: { ...REFUSED, answer: "agentOldElsewhere" },
			// As before: it is taken out.
			disconnect: {
				answer: null,
				file: `${JSON.stringify({ a: 1, mcpServers: { b: {} } }, null, 2)}\n`,
				backup: "same",
			},
		};
		const both = `${launch}: both names`;
		return [
			...FOREIGN.map((name) => [`${launch}: ${name} as hatchlight`, now]),
			[`${launch}: a server elsewhere, the old way as ${OLD}`, old],
			[
				both,
				{
					...now,
					// Our old entry goes; the other one stays.
					disconnect: {
						answer: null,
						file: `${JSON.stringify(
							{ mcpServers: { hatchlight: { command: "npx", args: ["x"] } } },
							null,
							2,
						)}\n`,
						backup: "same",
					},
				},
			],
		];
	}),
) as Record<string, unknown>;

test("Claude Desktop is connected as before there were other agents, but where a server is not this app's", async () => {
	const now = await record((load) => new Agents(load));
	const baseline = recorded as Record<string, string>;
	expect(Object.keys(now)).toEqual(Object.keys(baseline));
	expect(Object.keys(now)).toHaveLength(267);
	expect(Object.keys(DIFFERENT)).toHaveLength(78);
	for (const name of Object.keys(DIFFERENT)) {
		expect(baseline).toHaveProperty([name]);
	}
	for (const [name, text] of Object.entries(now)) {
		const result = JSON.parse(text);
		const { foreignId, ...answer } = result.status.answer;
		result.status.answer = answer;
		if (Object.hasOwn(DIFFERENT, name)) {
			if (answer.foreign) expect(foreignId).toMatch(/^[0-9a-f]{64}$/);
			else expect(foreignId).toBeNull();
			expect([name, result]).toEqual([name, DIFFERENT[name]]);
		} else {
			// The recording was made before these three were told.
			expect([name, foreignId, answer.foreign, answer.oldElsewhere]).toEqual([
				...[name, null, false, false],
			]);
			delete answer.foreign;
			delete answer.oldElsewhere;
			expect([name, JSON.stringify(result)]).toEqual([
				name,
				baseline[name] as string,
			]);
		}
	}
}, 60_000);
