import { beforeEach, describe, expect, it, vi } from "vitest";
import { Notice, TFile } from "obsidian";
import OmniKrossPlugin from "./main";
import { DEFAULT_SETTINGS, PluginData, PublishedNote } from "./types";

vi.mock("./api", () => ({
	documentUrl: vi.fn((settings, id) => `${settings.baseUrl}/documents/${id}`),
	listDocuments: vi.fn(),
	login: vi.fn(),
	publishDocument: vi.fn(),
	setClientVersion: vi.fn(),
	uploadImage: vi.fn(),
}));

vi.mock("./modals", () => ({
	DocumentListModal: vi.fn().mockImplementation(() => ({ open: vi.fn(), close: vi.fn() })),
}));

import { listDocuments, login, publishDocument } from "./api";
import { DocumentListModal } from "./modals";

const mockPublishDocument = vi.mocked(publishDocument);
const mockListDocuments = vi.mocked(listDocuments);
const mockLogin = vi.mocked(login);

function makeFile(path: string): TFile {
	const file = new TFile();
	file.path = path;
	file.name = path.split("/").pop()!;
	file.basename = file.name.replace(/\.md$/, "");
	file.extension = "md";
	return file;
}

function createPlugin(data: Partial<PluginData> = {}): OmniKrossPlugin {
	const plugin = new OmniKrossPlugin();
	(plugin as unknown as { _setData(value: unknown): void })._setData(data);
	return plugin;
}

function connectedData(): Partial<PluginData> {
	return {
		settings: {
			...DEFAULT_SETTINGS,
			email: "admin@omnikross.local",
			sessionCookie: "authjs.session-token=test",
			autoCopyLink: false,
		},
	};
}

beforeEach(() => {
	vi.clearAllMocks();
});

describe("settings and registration", () => {
	it("loads defaults and persists connection metadata without a password", async () => {
		const plugin = createPlugin();
		await plugin.loadSettings();
		expect(plugin.settings).toEqual(DEFAULT_SETTINGS);
		mockLogin.mockResolvedValue("authjs.session-token=signed");
		plugin.settings.email = "admin@omnikross.local";
		await plugin.connect("secret-password");
		expect(mockLogin).toHaveBeenCalledWith(plugin.settings, "secret-password");
		expect(plugin.settings.sessionCookie).toBe("authjs.session-token=signed");
		expect(plugin.settings).not.toHaveProperty("password");
	});

	it("registers OmniKross commands and frontmatter types", async () => {
		const plugin = createPlugin(connectedData());
		await plugin.onload();
		expect(plugin.addRibbonIcon).toHaveBeenCalledWith("upload-cloud", "Отправить в OmniKross", expect.any(Function));
		expect(plugin.addCommand).toHaveBeenCalledTimes(4);
		const manager = (plugin.app as unknown as Record<string, unknown>).metadataTypeManager as {
			setType: ReturnType<typeof vi.fn>;
		};
		expect(manager.setType).toHaveBeenCalledWith("omnikross_document_id", "text");
	});
});

describe("publishFile", () => {
	it("requires a session before reading or sending a note", async () => {
		const plugin = createPlugin();
		await plugin.loadSettings();
		const file = makeFile("note.md");
		await plugin.publishFile(file);
		expect(mockPublishDocument).not.toHaveBeenCalled();
		expect(vi.mocked(Notice)).toHaveBeenCalledWith("Сначала войдите в OmniKross в настройках плагина.");
	});

	it("creates a document and stores its stable id and URL", async () => {
		const plugin = createPlugin(connectedData());
		await plugin.loadSettings();
		const file = makeFile("notes/hello.md");
		plugin.app.vault.read = vi.fn().mockResolvedValue("# Hello\n\nBody");
		mockPublishDocument.mockResolvedValue({
			documentId: "doc-1",
			title: "Hello",
			url: "http://localhost:3000/documents/doc-1",
			version: 1,
			created: true,
			unchanged: false,
		});
		await plugin.publishFile(file);
		expect(mockPublishDocument).toHaveBeenCalledWith(
			plugin.settings,
			"Hello",
			"# Hello\n\nBody",
			undefined,
			expect.stringMatching(/^obsidian:/)
		);
		expect(plugin.publishedNotes[file.path]).toMatchObject({ documentId: "doc-1", version: 1 });
		expect(plugin.createKeys[file.path]).toBeUndefined();
	});

	it("updates the same document as a new immutable version", async () => {
		const existing: PublishedNote = {
			documentId: "doc-1",
			url: "http://localhost:3000/documents/doc-1",
			version: 1,
			publishedAt: "2026-01-01",
		};
		const plugin = createPlugin({ ...connectedData(), publishedNotes: { "note.md": existing } });
		await plugin.loadSettings();
		plugin.app.vault.read = vi.fn().mockResolvedValue("# Updated");
		mockPublishDocument.mockResolvedValue({
			documentId: "doc-1",
			title: "Updated",
			url: existing.url,
			version: 2,
			created: false,
			unchanged: false,
		});
		await plugin.publishFile(makeFile("note.md"));
		expect(mockPublishDocument).toHaveBeenCalledWith(plugin.settings, "Updated", "# Updated", "doc-1", undefined);
		expect(plugin.publishedNotes["note.md"].version).toBe(2);
	});

	it("reuses the creation idempotency key after a failed request", async () => {
		const plugin = createPlugin(connectedData());
		await plugin.loadSettings();
		plugin.app.vault.read = vi.fn().mockResolvedValue("# Retry");
		mockPublishDocument.mockRejectedValueOnce(new Error("network")).mockResolvedValueOnce({
			documentId: "doc-1",
			title: "Retry",
			url: "http://localhost:3000/documents/doc-1",
			version: 1,
			created: true,
			unchanged: false,
		});
		const file = makeFile("retry.md");
		await plugin.publishFile(file);
		const key = plugin.createKeys[file.path];
		expect(key).toMatch(/^obsidian:/);
		await plugin.publishFile(file);
		expect(mockPublishDocument.mock.calls[0][4]).toBe(key);
		expect(mockPublishDocument.mock.calls[1][4]).toBe(key);
	});

	it("blocks reentrant publishing of the same file", async () => {
		const plugin = createPlugin(connectedData());
		await plugin.loadSettings();
		let resolveRead: (value: string) => void = () => undefined;
		plugin.app.vault.read = vi.fn().mockImplementation(() => new Promise<string>((resolve) => { resolveRead = resolve; }));
		mockPublishDocument.mockResolvedValue({
			documentId: "doc-1",
			title: "Once",
			url: "http://localhost:3000/documents/doc-1",
			version: 1,
			created: true,
			unchanged: false,
		});
		const file = makeFile("once.md");
		const first = plugin.publishFile(file);
		await plugin.publishFile(file);
		resolveRead("# Once");
		await first;
		expect(mockPublishDocument).toHaveBeenCalledOnce();
	});

	it("writes OmniKross receipt properties", async () => {
		const plugin = createPlugin(connectedData());
		await plugin.loadSettings();
		const file = makeFile("properties.md");
		plugin.app.vault.read = vi.fn().mockResolvedValue("# Properties");
		mockPublishDocument.mockResolvedValue({
			documentId: "doc-9",
			title: "Properties",
			url: "http://localhost:3000/documents/doc-9",
			version: 1,
			created: true,
			unchanged: false,
		});
		await plugin.publishFile(file);
		const callback = plugin.app.fileManager.processFrontMatter.mock.calls[0][1] as (
			frontmatter: Record<string, unknown>
		) => void;
		const frontmatter: Record<string, unknown> = {};
		callback(frontmatter);
		expect(frontmatter).toEqual({
			omnikross_link: "http://localhost:3000/documents/doc-9",
			omnikross_document_id: "doc-9",
			omnikross_version: 1,
		});
	});
});

describe("document list", () => {
	it("loads documents through the authenticated API", async () => {
		const plugin = createPlugin(connectedData());
		await plugin.loadSettings();
		mockListDocuments.mockResolvedValue({ documents: [] });
		await (plugin as unknown as { showDocumentList(): Promise<void> }).showDocumentList();
		expect(mockListDocuments).toHaveBeenCalledWith(plugin.settings);
		expect(DocumentListModal).toHaveBeenCalledWith(plugin.app, []);
	});
});
