import { Notice, Plugin, TAbstractFile, TFile, MarkdownView } from "obsidian";
import {
	DEFAULT_SETTINGS,
	OmniKrossSettings,
	PluginData,
	PublishedNote,
} from "./types";
import {
	documentUrl,
	listDocuments,
	login,
	publishDocument,
	setClientVersion,
} from "./api";
import { applyTitleMode, processMarkdown } from "./markdown";
import { DocumentListModal } from "./modals";
import { OmniKrossSettingTab } from "./settings";

const MAX_MARKDOWN_CHARS = 1_000_000;
const MAX_TITLE_CHARS = 500;

export default class OmniKrossPlugin extends Plugin {
	settings: OmniKrossSettings = DEFAULT_SETTINGS;
	publishedNotes: Record<string, PublishedNote> = {};
	createKeys: Record<string, string> = {};
	private publishing = new Set<string>();

	// The pinned Obsidian 1.4 typings declare onload as void-returning.
	// eslint-disable-next-line @typescript-eslint/no-misused-promises -- the Obsidian loader awaits async onload.
	async onload(): Promise<void> {
		setClientVersion(this.manifest.version);
		await this.loadSettings();
		this.app.workspace.onLayoutReady(() => this.reconcileFrontmatter());

		const metadataTypeManager = (this.app as unknown as Record<string, unknown>).metadataTypeManager as
			| { setType(name: string, type: string): void }
			| undefined;
		metadataTypeManager?.setType("omnikross_link", "text");
		metadataTypeManager?.setType("omnikross_document_id", "text");
		metadataTypeManager?.setType("omnikross_version", "number");

		this.addRibbonIcon("upload-cloud", "Отправить в OmniKross", () => {
			void this.publishActiveNote();
		});
		this.addCommand({
			id: "publish-current-note",
			name: "Отправить текущую заметку",
			checkCallback: (checking) => {
				const file = this.getActiveMarkdownFile();
				if (!file) return false;
				if (!checking) void this.publishActiveNote();
				return true;
			},
		});
		this.addCommand({
			id: "copy-link",
			name: "Скопировать ссылку на документ",
			checkCallback: (checking) => {
				const file = this.getActiveMarkdownFile();
				const published = file ? this.publishedNotes[file.path] : undefined;
				if (!published) return false;
				if (!checking) void this.copyLink(published);
				return true;
			},
		});
		this.addCommand({
			id: "open-document",
			name: "Открыть документ в кабинете",
			checkCallback: (checking) => {
				const file = this.getActiveMarkdownFile();
				const published = file ? this.publishedNotes[file.path] : undefined;
				if (!published) return false;
				if (!checking) window.open(published.url);
				return true;
			},
		});
		this.addCommand({
			id: "list-documents",
			name: "Показать документы",
			callback: () => {
				void this.showDocumentList();
			},
		});

		this.registerEvent(
			this.app.workspace.on("file-menu", (menu, file) => {
				if (!(file instanceof TFile) || file.extension !== "md") return;
				const published = this.publishedNotes[file.path];
				menu.addItem((item) => {
					item
						.setTitle(published ? "Обновить в OmniKross" : "Отправить в OmniKross")
						.setIcon("upload-cloud")
						.onClick(() => {
							void this.publishFile(file);
						});
				});
				if (published) {
					menu.addItem((item) => {
						item.setTitle("Открыть в OmniKross").setIcon("external-link").onClick(() => {
							window.open(published.url);
						});
					});
				}
			})
		);
		this.registerEvent(
			this.app.vault.on("rename", (file: TAbstractFile, oldPath: string) => {
				if (!(file instanceof TFile)) return;
				const published = this.publishedNotes[oldPath];
				if (published) {
					this.publishedNotes[file.path] = published;
					delete this.publishedNotes[oldPath];
				}
				const createKey = this.createKeys[oldPath];
				if (createKey) {
					this.createKeys[file.path] = createKey;
					delete this.createKeys[oldPath];
				}
				if (published || createKey) void this.saveSettings();
			})
		);
		this.registerEvent(
			this.app.vault.on("delete", (file: TAbstractFile) => {
				if (!(file instanceof TFile)) return;
				if (this.publishedNotes[file.path] || this.createKeys[file.path]) {
					delete this.publishedNotes[file.path];
					delete this.createKeys[file.path];
					void this.saveSettings();
				}
			})
		);
		this.addSettingTab(new OmniKrossSettingTab(this.app, this));
	}

	private getActiveMarkdownFile(): TFile | null {
		const view = this.app.workspace.getActiveViewOfType(MarkdownView);
		if (view?.file) return view.file;
		const file = this.app.workspace.getActiveFile?.();
		return file instanceof TFile && file.extension === "md" ? file : null;
	}

	async connect(password: string): Promise<void> {
		this.settings.sessionCookie = await login(this.settings, password);
		await this.saveSettings();
	}

	async disconnect(): Promise<void> {
		this.settings.sessionCookie = "";
		await this.saveSettings();
	}

	private async publishActiveNote(): Promise<void> {
		const file = this.getActiveMarkdownFile();
		if (!file) {
			new Notice("Нет активной Markdown-заметки.");
			return;
		}
		await this.publishFile(file);
	}

	async publishFile(file: TFile): Promise<void> {
		if (this.publishing.has(file.path)) {
			new Notice("Заметка уже отправляется.");
			return;
		}
		if (!this.settings.sessionCookie) {
			new Notice("Сначала войдите в OmniKross в настройках плагина.");
			return;
		}
		this.publishing.add(file.path);
		const existing = this.publishedNotes[file.path];
		try {
			const content = await this.app.vault.read(file);
			const failedImages: string[] = [];
			const processed = await processMarkdown(content, this.app.vault, "", this.settings.stripTags, {
				sourcePath: file.path,
				onImageFailure: (name) => failedImages.push(name),
				resolveLink: (linkpath, sourcePath) =>
					this.app.metadataCache.getFirstLinkpathDest(linkpath, sourcePath),
			});
			if (failedImages.length > 0) {
				new Notice(`Не удалось встроить изображения: ${[...new Set(failedImages)].slice(0, 5).join(", ")}`, 10000);
			}
			const { title, markdown } = applyTitleMode(this.settings.titleMode, processed, content, file);
			if (!title.trim() || title.length > MAX_TITLE_CHARS) {
				throw new Error(`Заголовок должен содержать от 1 до ${MAX_TITLE_CHARS} символов.`);
			}
			if (!markdown.trim()) throw new Error("Нельзя отправить пустой документ.");
			if (markdown.length > MAX_MARKDOWN_CHARS) {
				throw new Error("Документ вместе с изображениями превышает лимит OmniKross в 1 000 000 символов.");
			}

			let createKey: string | undefined;
			if (!existing) {
				createKey = this.createKeys[file.path] ?? `obsidian:${crypto.randomUUID()}`;
				this.createKeys[file.path] = createKey;
				await this.saveSettings();
			}
			const result = await publishDocument(
				this.settings,
				title,
				markdown,
				existing?.documentId,
				createKey
			);
			this.publishedNotes[file.path] = {
				documentId: result.documentId,
				url: result.url,
				version: result.version,
				publishedAt: new Date().toISOString(),
			};
			delete this.createKeys[file.path];
			await this.saveSettings();
			await this.writeFrontmatter(file, this.publishedNotes[file.path]);
			if (this.settings.autoCopyLink) await navigator.clipboard.writeText(result.url);
			new Notice(
				result.unchanged
					? "Документ не изменился."
					: result.created
						? "Документ создан в OmniKross."
						: `Создана версия ${result.version} в OmniKross.`,
				5000
			);
		} catch (error) {
			new Notice(error instanceof Error ? error.message : "Не удалось отправить документ.", 10000);
		} finally {
			this.publishing.delete(file.path);
		}
	}

	private async copyLink(published: PublishedNote): Promise<void> {
		await navigator.clipboard.writeText(published.url);
		new Notice("Ссылка скопирована.");
	}

	private async showDocumentList(): Promise<void> {
		try {
			const result = await listDocuments(this.settings);
			new DocumentListModal(this.app, result.documents).open();
		} catch (error) {
			new Notice(error instanceof Error ? error.message : "Не удалось загрузить документы.", 10000);
		}
	}

	private async writeFrontmatter(file: TFile, published: PublishedNote): Promise<void> {
		if (!this.settings.storeFrontmatter) return;
		try {
			await this.app.fileManager.processFrontMatter(file, (frontmatter: Record<string, unknown>) => {
				frontmatter.omnikross_link = published.url;
				frontmatter.omnikross_document_id = published.documentId;
				frontmatter.omnikross_version = published.version;
			});
		} catch (error) {
			console.warn("OmniKross: failed to write frontmatter", error);
		}
	}

	private reconcileFrontmatter(): void {
		let changed = false;
		for (const file of this.app.vault.getMarkdownFiles()) {
			if (this.publishedNotes[file.path]) continue;
			const frontmatter = this.app.metadataCache.getFileCache(file)?.frontmatter;
			const documentId: unknown = frontmatter?.omnikross_document_id;
			if (typeof documentId !== "string" || !documentId) continue;
			const link: unknown = frontmatter?.omnikross_link;
			this.publishedNotes[file.path] = {
				documentId,
				url: typeof link === "string" && link ? link : documentUrl(this.settings, documentId),
				version: typeof frontmatter?.omnikross_version === "number" ? frontmatter.omnikross_version : 1,
				publishedAt: "",
			};
			changed = true;
		}
		if (changed) void this.saveSettings();
	}

	async loadSettings(): Promise<void> {
		const data = ((await this.loadData()) as Partial<PluginData> | null) ?? {};
		this.settings = Object.assign({}, DEFAULT_SETTINGS, data.settings);
		this.publishedNotes = data.publishedNotes ?? {};
		this.createKeys = data.createKeys ?? {};
	}

	async saveSettings(): Promise<void> {
		const data: PluginData = {
			settings: this.settings,
			publishedNotes: this.publishedNotes,
			createKeys: this.createKeys,
		};
		await this.saveData(data);
	}
}
