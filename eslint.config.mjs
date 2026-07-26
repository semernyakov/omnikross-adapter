import tsparser from "@typescript-eslint/parser";
import { defineConfig } from "eslint/config";
import obsidianmd from "eslint-plugin-obsidianmd";

export default defineConfig([
	{ ignores: ["src/**/*.test.ts", "src/__mocks__/**"] },
	...obsidianmd.configs.recommended,
	{
		files: ["src/**/*.ts"],
		languageOptions: {
			parser: tsparser,
			parserOptions: { project: "./tsconfig.json" },
		},
		rules: {
			// "Pro" is the JotBird subscription tier (a proper noun), not a
			// mis-capitalized word.
			"obsidianmd/ui/sentence-case": [
				"error",
				{ ignoreWords: ["JotBird", "Pro"] },
			],
			// DEFERRED (2026-07-26): adopting the declarative settings API
			// (getSettingDefinitions) means redesigning our *dynamic* settings tab
			// — debounced API-key validation, async Pro checks, conditional
			// re-renders — not a mechanical change. It only affects settings
			// *search* on Obsidian 1.13.0+; the tab itself works. Off so a real
			// lint regression isn't lost in this known warning. Re-enable on migrate.
			// (The community review bot still surfaces this via its own config.)
			"obsidianmd/settings-tab/prefer-setting-definitions": "off",
		},
	},
]);
