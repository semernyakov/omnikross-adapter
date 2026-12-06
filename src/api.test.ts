import { beforeEach, describe, expect, it, vi } from "vitest";
import { requestUrl } from "obsidian";
import {
	documentUrl,
	extractSessionCookie,
	listDocuments,
	login,
	normalizeBaseUrl,
	publishDocument,
	setClientVersion,
	uploadImage,
} from "./api";
import { DEFAULT_SETTINGS, OmniKrossSettings } from "./types";

const mockRequestUrl = vi.mocked(requestUrl);

function settings(): OmniKrossSettings {
	return {
		...DEFAULT_SETTINGS,
		email: "admin@omnikross.local",
		tenant: "demo",
		sessionCookie: "authjs.session-token=test-session",
	};
}

function response(status: number, json: unknown, headers: Record<string, string> = {}) {
	return {
		status,
		json,
		headers,
		text: typeof json === "string" ? json : JSON.stringify(json),
		arrayBuffer: new ArrayBuffer(0),
	} as never;
}

beforeEach(() => {
	mockRequestUrl.mockReset();
	setClientVersion("0.1.0");
});

describe("configuration and authentication", () => {
	it("normalizes the server URL and builds document links", () => {
		expect(normalizeBaseUrl("http://localhost:3000/")).toBe("http://localhost:3000");
		expect(documentUrl(settings(), "doc id")).toBe("http://localhost:3000/documents/doc%20id");
		expect(() => normalizeBaseUrl("file:///tmp/omnikross")).toThrow("HTTP или HTTPS");
	});

	it("extracts Auth.js and secure session cookies", () => {
		expect(extractSessionCookie({ "set-cookie": "authjs.session-token=abc; Path=/; HttpOnly" })).toBe(
			"authjs.session-token=abc"
		);
		expect(extractSessionCookie({ "Set-Cookie": "__Secure-authjs.session-token=xyz; Path=/" })).toBe(
			"__Secure-authjs.session-token=xyz"
		);
		expect(extractSessionCookie({})).toBe("");
	});

	it("extracts the session cookie when Obsidian returns Set-Cookie as an array", () => {
		expect(
			extractSessionCookie({
				"set-cookie": [
					"authjs.callback-url=http%3A%2F%2Flocalhost%3A3000; Path=/; HttpOnly",
					"authjs.session-token=from-array; Path=/; HttpOnly",
				],
			})
		).toBe("authjs.session-token=from-array");
	});

	it("logs in without retaining the password in settings", async () => {
		const config = settings();
		mockRequestUrl.mockResolvedValue(
			response(200, { ok: true }, { "set-cookie": "authjs.session-token=signed; Path=/; HttpOnly" })
		);
		const cookie = await login(config, "secret-password");
		expect(cookie).toBe("authjs.session-token=signed");
		const call = mockRequestUrl.mock.calls[0][0];
		expect(call.url).toBe("http://localhost:3000/api/auth/login");
		expect(JSON.parse(call.body as string)).toEqual({
			email: "admin@omnikross.local",
			password: "secret-password",
			tenant: "demo",
		});
		expect(config).not.toHaveProperty("password");
	});
});

describe("documents", () => {
	it("creates a document with an Idempotency-Key and session cookie", async () => {
		mockRequestUrl.mockResolvedValue(
			response(201, {
				document: { id: "doc-1", title: "Заметка", currentVersion: 1 },
				reused: false,
			})
		);
		const result = await publishDocument(settings(), "Заметка", "# Текст", undefined, "obsidian:key-1");
		expect(result).toMatchObject({
			documentId: "doc-1",
			url: "http://localhost:3000/documents/doc-1",
			version: 1,
			created: true,
		});
		const call = mockRequestUrl.mock.calls[0][0];
		expect(call.url).toBe("http://localhost:3000/api/documents");
		expect(call.headers).toMatchObject({
			Cookie: "authjs.session-token=test-session",
			"Idempotency-Key": "obsidian:key-1",
			"User-Agent": "omnikross-obsidian/0.1.0",
		});
	});

	it("treats an idempotency replay as unchanged rather than a new document", async () => {
		mockRequestUrl.mockResolvedValue(
			response(200, {
				document: { id: "doc-1", title: "Заметка", currentVersion: 1 },
				reused: true,
			})
		);
		const result = await publishDocument(settings(), "Заметка", "# Текст", undefined, "obsidian:key-1");
		expect(result).toMatchObject({ documentId: "doc-1", created: false, unchanged: true });
	});

	it("creates a new version for an existing document", async () => {
		mockRequestUrl.mockResolvedValue(
			response(201, {
				document: { id: "doc-1", title: "Новый заголовок", currentVersion: 2 },
				version: 2,
				unchanged: false,
			})
		);
		const result = await publishDocument(settings(), "Новый заголовок", "v2", "doc-1");
		expect(result).toMatchObject({ documentId: "doc-1", version: 2, created: false, unchanged: false });
		expect(mockRequestUrl.mock.calls[0][0].url).toBe("http://localhost:3000/api/documents/doc-1/versions");
	});

	it("lists documents and adds dashboard URLs", async () => {
		mockRequestUrl.mockResolvedValue(
			response(200, {
				documents: [{ id: "doc-1", title: "One", status: "captured", currentVersion: 3, updatedAt: "2026-12-06" }],
			})
		);
		const result = await listDocuments(settings());
		expect(result.documents).toEqual([
			{
				id: "doc-1",
				title: "One",
				status: "captured",
				currentVersion: 3,
				updatedAt: "2026-12-06",
				url: "http://localhost:3000/documents/doc-1",
			},
		]);
		expect(mockRequestUrl.mock.calls[0][0].method).toBe("GET");
	});

	it("surfaces nested API errors and explains expired sessions", async () => {
		mockRequestUrl.mockResolvedValue(response(422, { error: { message: "Markdown is empty" } }));
		await expect(publishDocument(settings(), "T", "")).rejects.toThrow("Markdown is empty");
		mockRequestUrl.mockResolvedValue(response(401, { error: { message: "Unauthorized" } }));
		await expect(listDocuments(settings())).rejects.toThrow("Сессия OmniKross истекла");
	});
});

describe("images", () => {
	it("embeds raster images as data URLs without a network request", async () => {
		const data = new TextEncoder().encode("hello").buffer;
		const result = await uploadImage("", data, "hello.png", "image/png");
		expect(result.url).toBe("data:image/png;base64,aGVsbG8=");
		expect(mockRequestUrl).not.toHaveBeenCalled();
	});

	it("rejects active or unsupported image formats", async () => {
		await expect(uploadImage("", new ArrayBuffer(0), "x.svg", "image/svg+xml")).rejects.toThrow(
			"PNG, JPEG, GIF и WebP"
		);
	});
});
