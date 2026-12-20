// src/lib/game/activities/grooveboxShareV2.ts
/**
 * C8 Binary Share Codes & Safe JSON Wrapper for PO-98 Synth Studio v2:
 * - `PO98V2:<b64url>` (~600–4,621 chars; honestly labeled "Paste / Discord Code")
 * - Legacy `PO98:` v1 reader (upgrades losslessly to `GrooveboxProjectV2`)
 * - `.po98.json` wrapper (256 KB hard cap, strict `sanitizeProjectV2`)
 * - (`PO98Z:` CompressionStream intentionally deferred to avoid zip-bomb DoS & iOS <16.4 gaps.)
 */

import { decodeShareCode } from './grooveboxModel';
import {
	decodeProjectV2FromCompactString,
	encodeProjectV2ToCompactString
} from './grooveboxBinaryCodec';
import { sanitizeProjectV2, upgradeV1ToV2, type GrooveboxProjectV2 } from './grooveboxProjectV2';

export const PO98_V2_SHARE_PREFIX = 'PO98V2:';
export const MAX_PO98_JSON_BYTES = 256 * 1024;
export const MAX_PO98_SHARE_CHARS = 8192;

export function encodeShareCodeV2(proj: GrooveboxProjectV2): string {
	return `${PO98_V2_SHARE_PREFIX}${encodeProjectV2ToCompactString(proj)}`;
}

/** Decodes `PO98V2:` binary codes OR legacy `PO98:` v1 codes into `GrooveboxProjectV2`. */
export function decodeAnyShareCode(raw: string): GrooveboxProjectV2 | null {
	if (typeof raw !== 'string') return null;
	const trimmed = raw.trim();
	if (trimmed.length === 0 || trimmed.length > MAX_PO98_SHARE_CHARS) return null;

	if (trimmed.startsWith(PO98_V2_SHARE_PREFIX)) {
		const payload = trimmed.slice(PO98_V2_SHARE_PREFIX.length);
		return decodeProjectV2FromCompactString(payload);
	}
	if (trimmed.startsWith('PO98:')) {
		const v1 = decodeShareCode(trimmed);
		return v1 ? upgradeV1ToV2(v1) : null;
	}
	return null;
}

export function exportProjectJson(proj: GrooveboxProjectV2): string {
	return JSON.stringify(
		{
			format: 'po98-project-v2',
			project: proj
		},
		null,
		2
	);
}

export function importProjectJson(rawText: string): GrooveboxProjectV2 | null {
	if (typeof rawText !== 'string' || rawText.length === 0) return null;
	if (new TextEncoder().encode(rawText).length > MAX_PO98_JSON_BYTES) return null;
	try {
		const parsed = JSON.parse(rawText) as unknown;
		if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
		const obj = parsed as Record<string, unknown>;
		// Reject dangerous keys at envelope level
		if (Object.prototype.hasOwnProperty.call(obj, '__proto__') || Object.prototype.hasOwnProperty.call(obj, 'constructor')) {
			return null;
		}
		const candidate = obj.format === 'po98-project-v2' ? obj.project : obj;
		return sanitizeProjectV2(candidate);
	} catch {
		return null;
	}
}

export function triggerBinaryDownload(bytes: Uint8Array, filename: string, mimeType: string): void {
	if (typeof document === 'undefined' || typeof URL === 'undefined') return;
	const safeCopy = new Uint8Array(bytes.byteLength);
	safeCopy.set(bytes);
	const blob = new Blob([safeCopy], { type: mimeType });
	const url = URL.createObjectURL(blob);
	const a = document.createElement('a');
	a.href = url;
	a.download = filename;
	document.body.appendChild(a);
	a.click();
	a.remove();
	setTimeout(() => URL.revokeObjectURL(url), 1000);
}
