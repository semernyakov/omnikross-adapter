import { App, Notice, PluginSettingTab, Setting } from "obsidian";
import type OmniKrossPlugin from "./main";
import { OmniKrossSettings } from "./types";

export class OmniKrossSettingTab extends PluginSettingTab {
	plugin: OmniKrossPlugin;
	private password = "";
	private connecting = false;

	constructor(app: App, plugin: OmniKrossPlugin) {
		super(app, plugin);
		this.plugin = plugin;
	}

	display(): void {
		const { containerEl } = this;
		containerEl.empty();

		new Setting(containerEl)
			.setName("Адрес OmniKross")
			.setDesc("Адрес локального или боевого кабинета.")
			.addText((text) =>
				text
					.setValue(this.plugin.settings.baseUrl)
					.onChange(async (value) => {
						this.plugin.settings.baseUrl = value.trim();
						this.plugin.settings.sessionCookie = "";
						await this.plugin.saveSettings();
					})
			);

		new Setting(containerEl).setName("Email").addText((text) =>
			text
				.setValue(this.plugin.settings.email)
				.onChange(async (value) => {
					this.plugin.settings.email = value.trim();
					this.plugin.settings.sessionCookie = "";
					await this.plugin.saveSettings();
				})
		);

		new Setting(containerEl)
			.setName("Компания")
			.setDesc("Slug компании. Оставьте пустым для компании по умолчанию.")
			.addText((text) =>
				text
					.setValue(this.plugin.settings.tenant)
					.onChange(async (value) => {
						this.plugin.settings.tenant = value.trim();
						this.plugin.settings.sessionCookie = "";
						await this.plugin.saveSettings();
					})
			);

		new Setting(containerEl)
			.setName("Пароль")
			.setDesc("Используется только для входа и не сохраняется в хранилище Obsidian.")
			.addText((text) =>
				text.setPlaceholder("Пароль").onChange((value) => {
					this.password = value;
				})
			)
			.then((setting) => {
				const input = setting.controlEl.querySelector("input");
				if (input) input.type = "password";
			});

		new Setting(containerEl)
			.setName("Подключение")
			.setDesc(this.plugin.settings.sessionCookie ? "Сессия сохранена." : "Вход не выполнен.")
			.addButton((button) =>
				button
					.setButtonText(this.plugin.settings.sessionCookie ? "Отключиться" : "Войти")
					.setCta()
					.setDisabled(this.connecting)
					.onClick(() => {
						void this.toggleConnection();
					})
			);

		new Setting(containerEl)
			.setName("Удалять теги")
			.setDesc("Удалять #теги перед отправкой документа.")
			.addToggle((toggle) =>
				toggle.setValue(this.plugin.settings.stripTags).onChange(async (value) => {
					this.plugin.settings.stripTags = value;
					await this.plugin.saveSettings();
				})
			);

		new Setting(containerEl).setName("Заголовок").addDropdown((dropdown) =>
			dropdown
				.addOption("auto", "Автоматически")
				.addOption("filename", "Имя файла")
				.addOption("h1", "Первый заголовок")
				.setValue(this.plugin.settings.titleMode)
				.onChange(async (value) => {
					this.plugin.settings.titleMode = value as OmniKrossSettings["titleMode"];
					await this.plugin.saveSettings();
				})
		);

		new Setting(containerEl)
			.setName("Копировать ссылку")
			.setDesc("Копировать ссылку на документ после отправки.")
			.addToggle((toggle) =>
				toggle.setValue(this.plugin.settings.autoCopyLink).onChange(async (value) => {
					this.plugin.settings.autoCopyLink = value;
					await this.plugin.saveSettings();
				})
			);

		new Setting(containerEl)
			.setName("Сохранять свойства")
			.setDesc("Записывать ссылку, идентификатор документа и версию в свойства заметки.")
			.addToggle((toggle) =>
				toggle.setValue(this.plugin.settings.storeFrontmatter).onChange(async (value) => {
					this.plugin.settings.storeFrontmatter = value;
					await this.plugin.saveSettings();
				})
			);
	}

	private async toggleConnection(): Promise<void> {
		if (this.plugin.settings.sessionCookie) {
			await this.plugin.disconnect();
			this.password = "";
			this.display();
			return;
		}
		if (this.connecting) return;
		this.connecting = true;
		try {
			await this.plugin.connect(this.password);
			this.password = "";
			new Notice("OmniKross подключён.");
		} catch (error) {
			new Notice(error instanceof Error ? error.message : "Не удалось подключить OmniKross.", 10000);
		} finally {
			this.connecting = false;
			this.display();
		}
	}
}
