import { TFile, Vault } from "obsidian";
import { uploadImage } from "./api";

/**
 * Strip YAML frontmatter from the beginning of a markdown string.
 */
function stripFrontmatter(md: string): string {
	const match = md.match(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/);
	if (match) {
		return md.slice(match[0].length);
	}
	return md;
}

/**
 * Convert Obsidian wiki links to plain text.
 * [[Page Name]] -> Page Name
 * [[Page Name|display text]] -> display text
 */
function convertWikiLinks(md: string): string {
	// Handle aliased links first: [[target|display]]
	md = md.replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g, "$2");
	// Handle plain links: [[target]]
	md = md.replace(/\[\[([^\]]+)\]\]/g, "$1");
	return md;
}

/**
 * Strip Obsidian comments: %%comment%%
 * Handles both inline and multi-line comments.
 */
function stripComments(md: string): string {
	return md.replace(/%%[\s\S]*?%%/g, "");
}

/**
 * Strip hashtag-style tags (#tag).
 * Avoids stripping markdown headings (# heading) by requiring tags
 * to not be at the start of a line or preceded only by whitespace with #.
 */
function stripTags(md: string): string {
	// Match #tag that isn't a heading (headings: line starts with # followed by space)
	// Tags: # followed by word chars, not preceded by line-start-only hashes
	return md.replace(/(^|\s)#(?!#|\s)([\w/-]+)/gm, (match: string, prefix: string, _tag: string, offset: number, str: string) => {
		// Check if this is a heading: line starts with one or more # then space
		const lineStart = str.lastIndexOf("\n", offset - 1) + 1;
		const beforeOnLine = str.slice(lineStart, offset + prefix.length);
		if (/^#{0,6}$/.test(beforeOnLine.trim()) && beforeOnLine.trim().length > 0) {
			// This # is part of a heading like "## #tag" - still strip the tag
			// But "# heading" shouldn't match since heading text doesn't start with #
			return match;
		}
		// Strip the tag but preserve the leading whitespace/start-of-line
		return prefix;
	});
}

/**
 * Identify regions in the markdown that are inside fenced code blocks or inline code,
 * so image regex matches inside them can be skipped.
 */
function buildCodeRegions(md: string): Array<{ start: number; end: number }> {
	const regions: Array<{ start: number; end: number }> = [];
	// Fenced code blocks: ``` or ~~~
	const fencedRe = /^(`{3,}|~{3,}).*\n[\s\S]*?\n\1\s*$/gm;
	let m;
	while ((m = fencedRe.exec(md)) !== null) {
		regions.push({ start: m.index, end: m.index + m[0].length });
	}
	// Inline code: `...`
	const inlineRe = /`[^`\n]+`/g;
	while ((m = inlineRe.exec(md)) !== null) {
		regions.push({ start: m.index, end: m.index + m[0].length });
	}
	return regions;
}

function isInsideCode(offset: number, regions: Array<{ start: number; end: number }>): boolean {
	return regions.some((r) => offset >= r.start && offset < r.end);
}

/**
 * Find all local image references in markdown and upload them.
 * Handles both wiki-style ![[image.png]] and standard ![alt](path) syntax.
 * Returns the markdown with local paths replaced by uploaded URLs.
 * Skips image references inside fenced code blocks and inline code.
 */
async function processImages(
	md: string,
	vault: Vault,
	apiKey: string,
	sourcePath?: string,
	onImageFailure?: (fileName: string) => void,
	resolveLink?: LinkResolver
): Promise<string> {
	// ⚠️ MIRROR of the server's ALLOWED_IMAGE_TYPES (workers/jotbird-share/src/handlers/images.ts),
	// which accepts png/jpeg/gif/webp and NOTHING else — it also sniffs magic bytes, so the type
	// can't be talked around. SVG used to be listed here and is deliberately absent server-side
	// (it can carry active content, and the web app excludes it for the same reason). The mismatch
	// was invisible and total: every .svg embed resolved, uploaded, got a 400, threw, was swallowed
	// as "couldn't upload", and shipped its RAW syntax to the published page. Adding a format here
	// without adding it there recreates exactly that.
	const imageExtensions = /\.(png|jpe?g|gif|webp)$/i;
	// Formats that are unmistakably IMAGES but that the server will not accept. They have to be
	// told apart from a plain `![[some-note]]` embed: a note embed is not an image and must pass
	// through quietly, whereas an unsupported image is a picture the user expects to see on the
	// page — skipping it without a word is how a `.svg` reached a published page as the literal
	// text "!logo.svg" with nothing to explain it.
	const unsupportedImageExtensions = /\.(svg|bmp|avif|heic|heif|tiff?|ico)$/i;
	const codeRegions = buildCodeRegions(md);

	// Collect all image references to process
	const replacements: { original: string; url: string }[] = [];

	// Match wiki-style images: ![[filename.ext]] or ![[filename.ext|alt]]
	const wikiImageRegex = /!\[\[([^\]|]+(?:\.[a-zA-Z]+))(?:\|[^\]]*)?\]\]/g;
	let match;
	while ((match = wikiImageRegex.exec(md)) !== null) {
		if (isInsideCode(match.index, codeRegions)) continue;
		const imageName = match[0];
		const fileName = match[1];
		if (!imageExtensions.test(stripLinkFragment(fileName))) {
			if (unsupportedImageExtensions.test(stripLinkFragment(fileName))) onImageFailure?.(fileName);
			continue;
		}

		const url = await resolveAndUploadImage(vault, fileName, apiKey, sourcePath, resolveLink);
		if (url) {
			replacements.push({ original: imageName, url });
		} else {
			onImageFailure?.(fileName);
		}
	}

	// Match standard markdown images: ![alt](path)
	// Only process local paths (not http/https URLs)
	const mdImageRegex = /!\[([^\]]*)\]\((?!https?:\/\/)([^)]+)\)/g;
	while ((match = mdImageRegex.exec(md)) !== null) {
		if (isInsideCode(match.index, codeRegions)) continue;
		const imageName = match[0];
		const alt = match[1];
		const path = match[2];
		if (!imageExtensions.test(stripLinkFragment(path))) {
			if (unsupportedImageExtensions.test(stripLinkFragment(path))) onImageFailure?.(path);
			continue;
		}

		const url = await resolveAndUploadImage(vault, path, apiKey, sourcePath, resolveLink);
		if (url) {
			replacements.push({ original: imageName, url: `![${alt}](${url})` });
		} else {
			onImageFailure?.(path);
		}
	}

	// Apply replacements (use split/join to replace all occurrences and avoid $-pattern issues)
	for (const { original, url } of replacements) {
		const replacement = original.startsWith("![[") ? `![](${url})` : url;
		md = md.split(original).join(replacement);
	}

	return md;
}

/**
 * Strip a link's `#anchor` / `?query` tail. Obsidian writes these on image embeds (sizing hints,
 * cache-busters), and they made the extension test fail outright — so the reference was skipped
 * before any upload was even attempted and shipped to the page as raw syntax.
 */
export function stripLinkFragment(path: string): string {
	return path.split(/[#?]/)[0];
}

/**
 * Turn a link path into the vault-relative form the file list uses.
 *
 * Obsidian's **"Relative path to file"** link setting (Files & Links → New link format) writes
 * `../attachments/x.png`, and a leading `/` or `./` also appear in hand-written links. None of
 * those match a vault-relative `attachments/x.png` by string comparison, so the image silently
 * failed to resolve and the raw markdown was published. `..` is resolved against the FOLDER of the
 * note being published, which is why the source path has to be threaded down here.
 */
export function resolveVaultPath(linkPath: string, sourcePath?: string): string {
	const clean = stripLinkFragment(linkPath).replace(/^\/+/, "");
	if (!/^\.\.?\//.test(clean)) return clean;
	const folder = sourcePath ? sourcePath.split("/").slice(0, -1) : [];
	for (const segment of clean.split("/")) {
		if (segment === "" || segment === ".") continue;
		if (segment === "..") folder.pop();
		else folder.push(segment);
	}
	return folder.join("/");
}

/**
 * Resolve a link the way Obsidian itself does — `metadataCache.getFirstLinkpathDest`.
 *
 * This is THE canonical resolver: it applies every rule Obsidian uses (relative paths, shortest-
 * path matching, the "New link format" setting, extension handling), including rules we would
 * otherwise have to keep rediscovering one bug at a time. Matching link text against the file list
 * ourselves means reimplementing Obsidian's link resolution, and every gap in that reimplementation
 * ships as an image that silently fails to publish.
 *
 * Injected rather than reached for through `app` so this module stays testable without a live
 * Obsidian, and so the caller owns the coupling.
 */
export type LinkResolver = (linkpath: string, sourcePath: string) => TFile | null;

async function resolveAndUploadImage(
	vault: Vault,
	fileName: string,
	apiKey: string,
	sourcePath?: string,
	resolveLink?: LinkResolver
): Promise<string | null> {
	// Obsidian's own resolver first. It takes a decoded link path — a markdown link percent-encodes
	// spaces, a wikilink does not — and any `#anchor`/`?query` tail is addressing, not filename.
	if (resolveLink) {
		const linkpath = stripLinkFragment(fileName);
		const decoded = safeDecode(linkpath);
		// Deduped: a WIKI link is never percent-encoded, so the decoded form is identical and the
		// second lookup would just repeat the first.
		const forms = decoded === linkpath ? [linkpath] : [linkpath, decoded];
		for (const form of forms) {
			const hit = resolveLink(form, sourcePath ?? "");
			if (hit) return uploadResolved(vault, hit, apiKey);
		}
	}
	// FALLBACK — only reached when no resolver was injected (unit tests, and defence in depth).
	// Production always injects Obsidian's, so this scan is not the path that matters; it exists so
	// the module keeps working standalone. It matches the raw, vault-normalised and URL-decoded
	// forms against the file list.
	const forms = [fileName, resolveVaultPath(fileName, sourcePath)];
	const candidates: string[] = [];
	for (const form of forms) {
		for (const variant of [form, safeDecode(form)]) {
			if (!candidates.includes(variant)) candidates.push(variant);
		}
	}

	const resolved = vault.getFiles().find((f) =>
		candidates.some((c) => f.path === c || f.name === c || f.path.endsWith("/" + c))
	);
	if (!resolved) return null;
	return uploadResolved(vault, resolved, apiKey);
}

/** Percent-decode when possible; a malformed %-sequence yields the input unchanged. */
function safeDecode(value: string): string {
	try {
		return decodeURIComponent(value);
	} catch {
		return value;
	}
}

/**
 * Read a resolved vault file and upload it. Shared by both resolution paths so the type gate and
 * the failure behaviour can't drift between them.
 */
async function uploadResolved(vault: Vault, file: TFile, apiKey: string): Promise<string | null> {
	try {
		const mimeType = getMimeType(file.extension);
		if (!mimeType) return null;
		const data = await vault.readBinary(file);
		const result = await uploadImage(apiKey, data, file.name, mimeType);
		return result.url;
	} catch {
		return null;
	}
}

function getMimeType(ext: string): string | null {
	const map: Record<string, string> = {
		png: "image/png",
		jpg: "image/jpeg",
		jpeg: "image/jpeg",
		gif: "image/gif",
		webp: "image/webp",
		// No `svg` — see the imageExtensions note above. Leaving it here would be a live trap: it
		// is only unreachable because the extension regex filters SVG out first.
	};
	return map[ext.toLowerCase()] ?? null;
}

/**
 * Process markdown content for publishing.
 * Strips frontmatter, converts wiki links, strips comments,
 * optionally strips tags, and uploads local images.
 */
export async function processMarkdown(
	content: string,
	vault: Vault,
	apiKey: string,
	shouldStripTags: boolean,
	opts?: {
		sourcePath?: string;
		onImageFailure?: (fileName: string) => void;
		resolveLink?: LinkResolver;
	}
): Promise<string> {
	let md = stripFrontmatter(content);
	md = stripComments(md);
	// Process images before converting wiki links, so ![[image.png]] is still intact
	md = await processImages(md, vault, apiKey, opts?.sourcePath, opts?.onImageFailure, opts?.resolveLink);
	md = convertWikiLinks(md);
	if (shouldStripTags) {
		md = stripTags(md);
	}
	// Trim leading/trailing whitespace
	md = md.trim();
	return md;
}

/**
 * Extract a title from the note. Uses the first H1 heading if present,
 * otherwise falls back to the filename without extension.
 */
export function extractTitle(content: string, file: TFile): string {
	// Try frontmatter title first
	const fmMatch = content.match(/^---\r?\n[\s\S]*?\r?\n---/);
	if (fmMatch) {
		const titleMatch = fmMatch[0].match(/^title:\s*(.+)$/m);
		if (titleMatch) {
			return titleMatch[1].trim().replace(/^["']|["']$/g, "");
		}
	}

	// Try first H1
	const stripped = stripFrontmatter(content);
	const h1Match = stripped.match(/^#\s+(.+)$/m);
	if (h1Match) {
		return h1Match[1].trim();
	}

	// Fall back to filename
	return file.basename;
}

export type TitleMode = "auto" | "filename" | "h1";

export interface ResolvedTitle {
	/** The title string to publish (used for <title>/OG and, when renderTitle, the page header). */
	title: string;
	/** When true, the server renders a dedicated page-title header from `title`. */
	renderTitle: boolean;
	/** The (possibly adjusted) processed markdown body to publish. */
	markdown: string;
}

/**
 * Resolve the published title and adjust the body per the user's title mode.
 * `markdown` is the already-processed body; `content` is the raw note.
 *
 * - "auto": historical behavior — inject `# <title>` as a body heading only when the
 *   body has none. No dedicated header (renderTitle = false). Output is unchanged.
 * - "filename": render the filename as a dedicated page title; body left untouched.
 * - "h1": render the body's first H1 as the page title and remove it from the body so
 *   it isn't shown twice; falls back to the filename when the body has no H1.
 */
export function applyTitleMode(
	mode: TitleMode,
	markdown: string,
	content: string,
	file: TFile
): ResolvedTitle {
	if (mode === "filename") {
		return { title: file.basename, renderTitle: true, markdown };
	}

	if (mode === "h1") {
		const h1Match = markdown.match(/^#\s+(.+)$/m);
		if (h1Match) {
			// Remove the matched H1 line (and a trailing blank line) so it isn't duplicated.
			const body = markdown.replace(/^#\s+.+$\r?\n?/m, "").replace(/^\r?\n/, "");
			return { title: h1Match[1].trim(), renderTitle: true, markdown: body };
		}
		// No H1 in the body — fall back to the filename.
		return { title: file.basename, renderTitle: true, markdown };
	}

	// "auto" (default): preserve historical behavior exactly.
	const title = extractTitle(content, file);
	let body = markdown;
	if (!/^# /.test(body)) {
		body = `# ${title}\n\n${body}`;
	}
	return { title, renderTitle: false, markdown: body };
}
