import { expect, test } from "bun:test";
import { href, parse, type Route, SETTINGS_SECTIONS } from "./route";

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

test("each view's hash opens that view", () => {
	const cases: [string, Route][] = [
		["", { view: "chat", talk: false }],
		["#", { view: "chat", talk: false }],
		["#/", { view: "chat", talk: false }],
		["#/gallery", { view: "gallery" }],
		["#/ranking", { view: "ranking" }],
		["#/library", { view: "library" }],
		["#/talk", { view: "chat", talk: true }],
		["#/s/abc", { view: "chat", sessionId: "abc", talk: false }],
		["#/s/abc/talk", { view: "chat", sessionId: "abc", talk: true }],
		["#/s/", { view: "chat", talk: false }],
		["#/nope", { view: "chat", talk: false }],
	];
	for (const [hash, route] of cases) {
		expect(parse(hash)).toEqual(route);
	}
});

test("Hugging Face links open the repository, with an optional file", () => {
	expect(parse("#/hf/owner/repo")).toEqual({
		view: "hub",
		target: { repo: "owner/repo", file: null },
	});
	expect(parse("#/hf/owner/repo?file=a+b.safetensors")).toEqual({
		view: "hub",
		target: { repo: "owner/repo", file: "a b.safetensors" },
	});
	expect(parse("#/hf/")).toEqual({ view: "hub", target: null });
	expect(parse("#/hf/onlyone")).toEqual({ view: "hub", target: null });
});

test("the links the app builds open the views they name", () => {
	expect(parse(href.session("abc"))).toEqual({
		view: "chat",
		sessionId: "abc",
		talk: false,
	});
	expect(parse(href.talk("abc"))).toEqual({
		view: "chat",
		sessionId: "abc",
		talk: true,
	});
	expect(parse(href.newTalk)).toEqual({ view: "chat", talk: true });
	expect(parse(href.gallery)).toEqual({ view: "gallery" });
	expect(parse(href.ranking)).toEqual({ view: "ranking" });
	expect(parse(href.library)).toEqual({ view: "library" });
});
