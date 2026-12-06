import { App, Modal } from "obsidian";
import { DocumentListItem } from "./types";

export class DocumentListModal extends Modal {
	private documents: DocumentListItem[];

	constructor(app: App, documents: DocumentListItem[]) {
		super(app);
		this.documents = documents;
	}

	onOpen(): void {
		const { contentEl } = this;
		contentEl.addClass("omnikross-doc-list-modal");
		contentEl.createEl("h2", { text: "Документы OmniKross" });
		if (this.documents.length === 0) {
			contentEl.createEl("p", {
				text: "Документов пока нет. Отправьте первую заметку из Obsidian.",
				cls: "omnikross-doc-list-empty",
			});
			return;
		}
		const list = contentEl.createDiv({ cls: "omnikross-doc-list" });
		for (const document of this.documents) {
			const item = list.createDiv({ cls: "omnikross-doc-item" });
			const row = item.createDiv({ cls: "omnikross-doc-title-row" });
			row.createSpan({ text: document.title, cls: "omnikross-doc-title" });
			row.createSpan({ text: `v${document.currentVersion}`, cls: "omnikross-doc-date" });
			item.createEl("a", { text: document.url, href: document.url, cls: "omnikross-doc-url" });
		}
	}

	onClose(): void {
		this.contentEl.empty();
	}
}
