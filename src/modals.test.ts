import { describe, expect, it, vi } from "vitest";
import { App } from "obsidian";
import { DocumentListModal } from "./modals";

describe("DocumentListModal", () => {
	it("renders an empty state", () => {
		const modal = new DocumentListModal({} as App, []);
		modal.onOpen();
		expect(modal.contentEl.createEl).toHaveBeenCalledWith("h2", { text: "Документы OmniKross" });
		expect(modal.contentEl.createEl).toHaveBeenCalledWith(
			"p",
			expect.objectContaining({ text: expect.stringContaining("Документов пока нет") })
		);
	});

	it("renders document versions and dashboard links", () => {
		const modal = new DocumentListModal({} as App, [
			{
				id: "doc-1",
				title: "One",
				status: "captured",
				currentVersion: 2,
				updatedAt: "",
				url: "http://localhost:3000/documents/doc-1",
			},
		]);
		const createDiv = vi.spyOn(modal.contentEl, "createDiv");
		modal.onOpen();
		expect(createDiv).toHaveBeenCalledWith({ cls: "omnikross-doc-list" });
	});
});
