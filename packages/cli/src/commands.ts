import { CHAT_COMMANDS } from "./chat";
import type { Command } from "./command";
import { completionsCommand } from "./completions";
import { LIBRARY_COMMANDS } from "./library";
import { MANAGE_COMMANDS } from "./manage";
import { MEDIA_COMMANDS } from "./media";
import { PREFER_COMMANDS } from "./prefer";
import { RANK_COMMANDS } from "./rank";
import { SETUP_COMMANDS } from "./setup";
import { TRAIN_COMMANDS } from "./train";

export {
	type Command,
	type Context,
	EXIT,
	type Io,
	lines,
	parse,
	REMOTE_HELP,
	UsageError,
	type Values,
} from "./command";
export { extension } from "./media";

/** Every command a person types, in the order the help lists them. */
export const COMMANDS: Record<string, Command> = {
	...SETUP_COMMANDS,
	...MEDIA_COMMANDS,
	...RANK_COMMANDS,
	...PREFER_COMMANDS,
	...LIBRARY_COMMANDS,
	...CHAT_COMMANDS,
	...MANAGE_COMMANDS,
	...TRAIN_COMMANDS,
	completions: completionsCommand(() => COMMANDS),
};

/** The commands, one per line, for the main help. */
export function commandList(): string {
	const width = Math.max(...Object.keys(COMMANDS).map((n) => n.length));
	return Object.entries(COMMANDS)
		.map(([name, command]) => `  ${name.padEnd(width)}  ${command.summary}`)
		.join("\n");
}
