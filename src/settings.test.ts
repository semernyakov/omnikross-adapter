import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderedSettings, resetRenderedSettings } from "./__mocks__/obsidian";
import OmniKrossPlugin from "./main";
import { OmniKrossSettingTab } from "./settings";
import { DEFAULT_SETTINGS } from "./types";

beforeEach(() => {
	resetRenderedSettings();
});

describe("OmniKrossSettingTab", () => {
	it("passes the password only to connect and never stores it", async () => {
		const plugin = new OmniKrossPlugin();
		plugin.settings = { ...DEFAULT_SETTINGS, email: "admin@omnikross.local" };
		plugin.connect = vi.fn().mockResolvedValue(undefined);
		const tab = new OmniKrossSettingTab(plugin.app, plugin);
		tab.display();
		const password = renderedSettings.find((setting) => setting.name === "Пароль");
		password?.texts[0]?.type("secret-password");
		const connection = renderedSettings.find((setting) => setting.name === "Подключение");
		connection?.buttons[0]?.click();
		await vi.waitFor(() => expect(plugin.connect).toHaveBeenCalledWith("secret-password"));
		const saved = (await plugin.loadData()) as null;
		expect(saved).toBeNull();
	});

	it("clears a stale session when the account changes", async () => {
		const plugin = new OmniKrossPlugin();
		plugin.settings = {
			...DEFAULT_SETTINGS,
			sessionCookie: "authjs.session-token=old",
		};
		const tab = new OmniKrossSettingTab(plugin.app, plugin);
		tab.display();
		const email = renderedSettings.find((setting) => setting.name === "Email");
		email?.texts[0]?.type("new@omnikross.local");
		await vi.waitFor(() => expect(plugin.settings.sessionCookie).toBe(""));
	});
});
