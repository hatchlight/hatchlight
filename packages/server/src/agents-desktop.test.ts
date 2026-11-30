import { expect, test } from "bun:test";
import { Agents } from "./agents";
import { record } from "./agents-desktop.cases";
import recorded from "./agents-desktop.recorded.json";

test("Claude Desktop is connected exactly as before there were other agents", async () => {
	const now = await record((load) => new Agents(load));
	expect(Object.keys(now)).toEqual(Object.keys(recorded));
	expect(Object.keys(now).length).toBeGreaterThan(200);
	expect(now).toEqual(recorded);
}, 60_000);
