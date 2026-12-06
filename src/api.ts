import { requestUrl, RequestUrlParam } from "obsidian";
import {
	DocumentListItem,
	DocumentListResponse,
	ImageUploadResponse,
	OmniKrossSettings,
	PublishResponse,
} from "./types";

let userAgent = "omnikross-obsidian/0.0.0";

export function setClientVersion(version: string): void {
	userAgent = `omnikross-obsidian/${version}`;
}

export function normalizeBaseUrl(value: string): string {
	const url = new URL(value.trim());
	if (url.protocol !== "http:" && url.protocol !== "https:") {
		throw new Error("Адрес OmniKross должен использовать HTTP или HTTPS.");
	}
	if (url.username || url.password || url.search || url.hash) {
		throw new Error("Адрес OmniKross не должен содержать учётные данные, параметры или якорь.");
	}
	return url.toString().replace(/\/+$/, "");
}

export function documentUrl(settings: OmniKrossSettings, documentId: string): string {
	return `${normalizeBaseUrl(settings.baseUrl)}/documents/${encodeURIComponent(documentId)}`;
}

function responseError(json: unknown, status: number): string {
	if (json && typeof json === "object") {
		const error = (json as { error?: unknown }).error;
		if (typeof error === "string") return error;
		if (error && typeof error === "object" && "message" in error) {
			const message = (error as { message?: unknown }).message;
			if (typeof message === "string") return message;
		}
	}
	return `Запрос завершился со статусом ${status}.`;
}

async function apiRequest(
	settings: OmniKrossSettings,
	path: string,
	params: Partial<RequestUrlParam> = {}
): Promise<{ status: number; json: unknown; headers: Record<string, string> }> {
	if (!settings.sessionCookie) {
		throw new Error("Сначала войдите в OmniKross в настройках плагина.");
	}
	const response = await requestUrl({
		url: `${normalizeBaseUrl(settings.baseUrl)}${path}`,
		throw: false,
		...params,
		headers: {
			"User-Agent": userAgent,
			Cookie: settings.sessionCookie,
			...params.headers,
		},
	});
	let json: unknown;
	try {
		json = response.json;
	} catch {
		json = null;
	}
	if (response.status < 200 || response.status >= 300) {
		if (response.status === 401) {
			throw new Error("Сессия OmniKross истекла. Войдите снова в настройках плагина.");
		}
		throw new Error(responseError(json, response.status));
	}
	return { status: response.status, json, headers: response.headers ?? {} };
}

export function extractSessionCookie(headers: Record<string, unknown>): string {
	const key = Object.keys(headers).find((name) => name.toLowerCase() === "set-cookie");
	const raw: unknown = key ? headers[key] : "";
	const values = Array.isArray(raw) ? raw : [raw];
	for (const value of values) {
		if (typeof value !== "string") continue;
		const match = value.match(/(?:^|,\s*)((?:__Secure-)?(?:authjs|next-auth)\.session-token=[^;]+)/i);
		if (match) return match[1];
	}
	return "";
}

export async function login(settings: OmniKrossSettings, password: string): Promise<string> {
	if (!settings.email.trim()) throw new Error("Укажите email аккаунта OmniKross.");
	if (!password) throw new Error("Укажите пароль аккаунта OmniKross.");
	const response = await requestUrl({
		url: `${normalizeBaseUrl(settings.baseUrl)}/api/auth/login`,
		method: "POST",
		contentType: "application/json",
		body: JSON.stringify({
			email: settings.email.trim(),
			password,
			...(settings.tenant.trim() ? { tenant: settings.tenant.trim() } : {}),
		}),
		headers: { "User-Agent": userAgent },
		throw: false,
	});
	if (response.status < 200 || response.status >= 300) {
		let json: unknown = null;
		try {
			json = response.json;
		} catch {
			// The status below is sufficient when the response is not JSON.
		}
		throw new Error(responseError(json, response.status));
	}
	const cookie = extractSessionCookie(response.headers ?? {});
	if (!cookie) {
		throw new Error("OmniKross не вернул сессионный cookie. Проверьте совместимость сервера.");
	}
	return cookie;
}

interface DocumentDto {
	id: string;
	title: string;
	currentVersion: number;
}

function parseDocument(json: unknown): DocumentDto {
	const value = (json as { document?: unknown })?.document;
	if (!value || typeof value !== "object") throw new Error("OmniKross вернул некорректный документ.");
	const document = value as Record<string, unknown>;
	if (
		typeof document.id !== "string" ||
		typeof document.title !== "string" ||
		typeof document.currentVersion !== "number"
	) {
		throw new Error("OmniKross вернул документ без id, title или currentVersion.");
	}
	return {
		id: document.id,
		title: document.title,
		currentVersion: document.currentVersion,
	};
}

export async function publishDocument(
	settings: OmniKrossSettings,
	title: string,
	markdown: string,
	documentId?: string,
	idempotencyKey?: string
): Promise<PublishResponse> {
	const updating = !!documentId;
	const path = updating
		? `/api/documents/${encodeURIComponent(documentId)}/versions`
		: "/api/documents";
	const { status, json } = await apiRequest(settings, path, {
		method: "POST",
		contentType: "application/json",
		body: JSON.stringify({ title, markdown }),
		headers: !updating && idempotencyKey ? { "Idempotency-Key": idempotencyKey } : {},
	});
	const document = parseDocument(json);
	return {
		documentId: document.id,
		title: document.title,
		url: documentUrl(settings, document.id),
		version: document.currentVersion,
		created: !updating && status === 201,
		unchanged: updating
			? status === 200 && (json as { unchanged?: unknown })?.unchanged === true
			: (json as { reused?: unknown })?.reused === true,
	};
}

export async function listDocuments(settings: OmniKrossSettings): Promise<DocumentListResponse> {
	const { json } = await apiRequest(settings, "/api/documents", { method: "GET" });
	const raw = (json as { documents?: unknown })?.documents;
	if (!Array.isArray(raw)) throw new Error("OmniKross вернул некорректный список документов.");
	const documents: DocumentListItem[] = [];
	for (const item of raw) {
		if (!item || typeof item !== "object") continue;
		const value = item as Record<string, unknown>;
		if (typeof value.id !== "string" || typeof value.title !== "string") continue;
		documents.push({
			id: value.id,
			title: value.title,
			status: typeof value.status === "string" ? value.status : "draft",
			currentVersion: typeof value.currentVersion === "number" ? value.currentVersion : 1,
			updatedAt: typeof value.updatedAt === "string" ? value.updatedAt : "",
			url: documentUrl(settings, value.id),
		});
	}
	return { documents };
}

export async function uploadImage(
	_apiKey: string,
	imageData: ArrayBuffer,
	_filename: string,
	mimeType: string
): Promise<ImageUploadResponse> {
	if (!new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]).has(mimeType)) {
		throw new Error("Поддерживаются только PNG, JPEG, GIF и WebP.");
	}
	const bytes = new Uint8Array(imageData);
	let binary = "";
	for (let offset = 0; offset < bytes.length; offset += 0x8000) {
		binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
	}
	return { url: `data:${mimeType};base64,${btoa(binary)}` };
}
