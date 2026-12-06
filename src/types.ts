export interface OmniKrossSettings {
	baseUrl: string;
	email: string;
	tenant: string;
	sessionCookie: string;
	stripTags: boolean;
	autoCopyLink: boolean;
	storeFrontmatter: boolean;
	titleMode: "auto" | "filename" | "h1";
}

export const DEFAULT_SETTINGS: OmniKrossSettings = {
	baseUrl: "http://localhost:3000",
	email: "",
	tenant: "",
	sessionCookie: "",
	stripTags: true,
	autoCopyLink: true,
	storeFrontmatter: true,
	titleMode: "auto",
};

export interface PublishedNote {
	documentId: string;
	url: string;
	version: number;
	publishedAt: string;
}

export interface PluginData {
	settings: OmniKrossSettings;
	publishedNotes: Record<string, PublishedNote>;
	createKeys: Record<string, string>;
}

export interface DocumentListItem {
	id: string;
	title: string;
	status: string;
	currentVersion: number;
	updatedAt: string;
	url: string;
}

export interface DocumentListResponse {
	documents: DocumentListItem[];
}

export interface PublishResponse {
	documentId: string;
	title: string;
	url: string;
	version: number;
	created: boolean;
	unchanged: boolean;
}

export interface ImageUploadResponse {
	url: string;
}
