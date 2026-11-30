import { expect, test } from "bun:test";
import { href, parse, SETTINGS_SECTIONS } from "./route";

test("a broken escape in a models link opens the page instead of failing", () => {
	expect(parse("#/models/%E0")).toEqual({ view: "models" });
	expect(parse("#/models/sdxl%2Dturbo")).toEqual({
		view: "models",
		focus: "sdxl-turbo",
	});
	expect(parse("#/models")).toEqual({ view: "models" });
});

test("settings open at a section, and at the first one for any other name", () => {
	for (const section of SETTINGS_SECTIONS) {
		expect(parse(href.settingsSection(section))).toEqual({
			view: "settings",
			section,
		});
	}
	expect(parse("#/settings")).toEqual({ view: "settings" });
	expect(parse("#/settings/nothing")).toEqual({ view: "settings" });
});
