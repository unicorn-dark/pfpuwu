// src/lib/game/activities/grooveboxLibrary.ts
/**
 * C5 Compact Sharded `localStorage` Library for PO-98 Synth Studio v2:
 * - Index key: `pfpuwu_po98_idx_v2` (metadata only)
 * - Per-track entry keys: `pfpuwu_po98_t_<id>` (sparse binary base64url, 1.2–9.2 KB UTF-16)
 * - Hard caps: 48 tracks / 512 KB UTF-16 (`<= 10%` of shared 5 MB origin quota)
 * - Typed `LibraryQuotaError`, per-entry `rev` CAS optimistic concurrency, cross-tab `storage` listener
 * - Read-only migration of legacy `pfpuwu_po98_slots_v1` (sets `pfpuwu_po98_migrated_v2='1'` ONLY after readback check)
 */

import {
	GROOVEBOX_SLOTS_STORAGE_KEY,
	decodeGrooveboxSnapshot,
	sanitizeGrooveboxSnapshot,
	type GrooveboxKitId,
	type GrooveboxScaleId
} from './grooveboxModel';
import {
	decodeProjectV2FromCompactString,
	encodeProjectV2ToCompactString
} from './grooveboxBinaryCodec';
import { upgradeV1ToV2, type GrooveboxProjectV2 } from './grooveboxProjectV2';

export const LIBRARY_INDEX_KEY = 'pfpuwu_po98_idx_v2';
export const LIBRARY_ENTRY_PREFIX = 'pfpuwu_po98_t_';
export const LIBRARY_MIGRATED_KEY = 'pfpuwu_po98_migrated_v2';
export const MAX_LIBRARY_TRACKS = 48;
export const MAX_LIBRARY_UTF16_BYTES = 512 * 1024; // 512 KB UTF-16

export interface LibraryTrackMeta {
	id: string;
	title: string;
	bpm: number;
	kit: GrooveboxKitId;
	scaleId: GrooveboxScaleId;
	patCount: number;
	utf16Bytes: number;
	updatedAt: number;
	rev: number;
}

export interface LibraryUsage {
	trackCount: number;
	maxTracks: number;
	utf16Bytes: number;
	maxUtf16Bytes: number;
	pct: number;
}

export class LibraryQuotaError extends Error {
	constructor(message: string) {
		super(message);
		this.name = 'LibraryQuotaError';
	}
}

export class LibraryConflictError extends Error {
	constructor(message: string) {
		super(message);
		this.name = 'LibraryConflictError';
	}
}

export interface StorageLike {
	getItem(key: string): string | null;
	setItem(key: string, value: string): void;
	removeItem(key: string): void;
}

function defaultStorage(): StorageLike | null {
	if (typeof window === 'undefined' || !window.localStorage) return null;
	return window.localStorage;
}

function utf16ByteLen(str: string): number {
	return str.length * 2;
}

function entryKey(id: string): string {
	return `${LIBRARY_ENTRY_PREFIX}${id}`;
}

export class GrooveboxLibrary {
	private store: () => StorageLike | null;

	constructor(storageProvider?: () => StorageLike | null) {
		this.store = storageProvider ?? defaultStorage;
	}

	public listTracks(): LibraryTrackMeta[] {
		const s = this.store();
		if (!s) return [];
		try {
			const raw = s.getItem(LIBRARY_INDEX_KEY);
			if (!raw) return [];
			const parsed = JSON.parse(raw);
			if (!Array.isArray(parsed)) return [];
			return parsed
				.filter((m): m is LibraryTrackMeta => Boolean(m && typeof m.id === 'string' && typeof m.title === 'string'))
				.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
		} catch {
			return [];
		}
	}

	private writeIndex(list: LibraryTrackMeta[]): void {
		const s = this.store();
		if (!s) return;
		s.setItem(LIBRARY_INDEX_KEY, JSON.stringify(list));
	}

	/** Single-pass index + usage summary (1 getItem + 1 JSON.parse instead of 3 + 2). */
	public getSummary(): { tracks: LibraryTrackMeta[]; usage: LibraryUsage } {
		const s = this.store();
		if (!s) {
			return {
				tracks: [],
				usage: {
					trackCount: 0,
					maxTracks: MAX_LIBRARY_TRACKS,
					utf16Bytes: 0,
					maxUtf16Bytes: MAX_LIBRARY_UTF16_BYTES,
					pct: 0
				}
			};
		}
		const raw = s.getItem(LIBRARY_INDEX_KEY) || '';
		let tracks: LibraryTrackMeta[] = [];
		if (raw) {
			try {
				const parsed = JSON.parse(raw);
				if (Array.isArray(parsed)) {
					tracks = parsed
						.filter((m: any) => m && typeof m.id === 'string')
						.sort((a: LibraryTrackMeta, b: LibraryTrackMeta) => (b.updatedAt || 0) - (a.updatedAt || 0));
				}
			} catch {
				tracks = [];
			}
		}
		const idxBytes = utf16ByteLen(raw);
		const entriesBytes = tracks.reduce((sum, m) => sum + (m.utf16Bytes || 0), 0);
		const total = idxBytes + entriesBytes;
		return {
			tracks,
			usage: {
				trackCount: tracks.length,
				maxTracks: MAX_LIBRARY_TRACKS,
				utf16Bytes: total,
				maxUtf16Bytes: MAX_LIBRARY_UTF16_BYTES,
				pct: Math.min(100, Math.round((total / MAX_LIBRARY_UTF16_BYTES) * 100))
			}
		};
	}

	public getUsage(): LibraryUsage {
		return this.getSummary().usage;
	}

	public loadTrack(id: string): GrooveboxProjectV2 | null {
		const s = this.store();
		if (!s || !id) return null;
		try {
			const raw = s.getItem(entryKey(id));
			if (!raw) return null;
			const proj = decodeProjectV2FromCompactString(raw, id);
			if (!proj) return null;
			const meta = this.listTracks().find((m) => m.id === id);
			if (meta) {
				proj.rev = meta.rev;
				proj.updatedAt = meta.updatedAt;
			}
			return proj;
		} catch {
			return null;
		}
	}

	/**
	 * Saves a track into sharded localStorage with quota enforcement & optimistic `rev` CAS.
	 * Pass `expectedRev` when overwriting an existing track from an open editor tab.
	 */
	public saveTrack(proj: GrooveboxProjectV2, expectedRev?: number): LibraryTrackMeta {
		const s = this.store();
		if (!s) throw new LibraryQuotaError('Browser storage is unavailable.');

		const list = this.listTracks();
		const existingIdx = list.findIndex((m) => m.id === proj.id);
		const existing = existingIdx >= 0 ? list[existingIdx] : null;

		if (existing && expectedRev !== undefined && existing.rev !== expectedRev) {
			throw new LibraryConflictError('Track was updated in another tab. Reload or Save as Copy.');
		}
		if (!existing && list.length >= MAX_LIBRARY_TRACKS) {
			throw new LibraryQuotaError(`Library full (${MAX_LIBRARY_TRACKS} tracks max). Delete or export JSON first.`);
		}

		const encoded = encodeProjectV2ToCompactString(proj);
		const entryBytes = utf16ByteLen(encoded);
		const otherBytes = list.reduce(
			(sum, m) => (m.id === proj.id ? sum : sum + (m.utf16Bytes || 0)),
			0
		);
		const idxOverheadEst = 4096;
		if (otherBytes + entryBytes + idxOverheadEst > MAX_LIBRARY_UTF16_BYTES) {
			throw new LibraryQuotaError('Library storage cap (512 KB) reached. Export backup JSON or delete old tracks.');
		}

		const nextRev = existing ? existing.rev + 1 : 1;
		const nextMeta: LibraryTrackMeta = {
			id: proj.id,
			title: proj.title,
			bpm: proj.bpm,
			kit: proj.kit,
			scaleId: proj.scaleId,
			patCount: proj.patterns.length,
			utf16Bytes: entryBytes,
			updatedAt: Date.now(),
			rev: nextRev
		};

		const nextList = existing
			? list.map((m) => (m.id === proj.id ? nextMeta : m))
			: [nextMeta, ...list];

		try {
			s.setItem(entryKey(proj.id), encoded);
			this.writeIndex(nextList);
		} catch (err) {
			// Roll back orphan entry if index write failed
			if (!existing) {
				try {
					s.removeItem(entryKey(proj.id));
				} catch {}
			}
			const msg = err instanceof Error ? err.message : 'Storage quota exceeded';
			throw new LibraryQuotaError(`Could not save track: ${msg}`);
		}

		return nextMeta;
	}

	public renameTrack(id: string, newTitle: string): LibraryTrackMeta | null {
		const proj = this.loadTrack(id);
		if (!proj) return null;
		const nextProj = { ...proj, title: newTitle.trim().slice(0, 40) || proj.title };
		return this.saveTrack(nextProj, proj.rev);
	}

	public duplicateTrack(id: string): GrooveboxProjectV2 | null {
		const proj = this.loadTrack(id);
		if (!proj) return null;
		const copy: GrooveboxProjectV2 = {
			...proj,
			id: `trk_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
			title: `${proj.title} Copy`.slice(0, 40),
			rev: 1,
			updatedAt: Date.now()
		};
		this.saveTrack(copy);
		return copy;
	}

	public deleteTrack(id: string): boolean {
		const s = this.store();
		if (!s) return false;
		const list = this.listTracks();
		const filtered = list.filter((m) => m.id !== id);
		if (filtered.length === list.length) return false;
		try {
			s.removeItem(entryKey(id));
			this.writeIndex(filtered);
			return true;
		} catch {
			return false;
		}
	}

	/**
	 * Read-only migration from legacy `pfpuwu_po98_slots_v1`:
	 * - NEVER modifies or deletes `pfpuwu_po98_slots_v1`.
	 * - Sets `pfpuwu_po98_migrated_v2 = '1'` ONLY after every migrated track passes readback verification.
	 */
	public migrateLegacyV1Slots(): { migrated: number; skipped: boolean } {
		const s = this.store();
		if (!s) return { migrated: 0, skipped: true };
		if (s.getItem(LIBRARY_MIGRATED_KEY) === '1') return { migrated: 0, skipped: true };

		let rawSlots: string | null = null;
		try {
			rawSlots = s.getItem(GROOVEBOX_SLOTS_STORAGE_KEY);
		} catch {
			return { migrated: 0, skipped: true };
		}
		if (!rawSlots) {
			try {
				s.setItem(LIBRARY_MIGRATED_KEY, '1');
			} catch {}
			return { migrated: 0, skipped: false };
		}

		let parsed: unknown;
		try {
			parsed = JSON.parse(rawSlots);
		} catch {
			return { migrated: 0, skipped: true };
		}
		if (!Array.isArray(parsed)) return { migrated: 0, skipped: true };

		const migratedIds: string[] = [];
		let failed = false;
		for (let i = 0; i < parsed.length; i++) {
			const clean = sanitizeGrooveboxSnapshot(parsed[i]);
			if (!clean) continue;
			const v1 = decodeGrooveboxSnapshot(clean);
			if (!v1) continue;
			const id = `legacy_s${i + 1}`;
			const existing = this.loadTrack(id);
			if (existing) {
				migratedIds.push(id);
				continue;
			}
			try {
				const proj = upgradeV1ToV2(v1, id);
				proj.title = `Slot ${i + 1}: ${v1.name}`.slice(0, 40);
				this.saveTrack(proj);
				const readback = this.loadTrack(id);
				if (!readback || readback.bpm !== proj.bpm) {
					failed = true;
					break;
				}
				migratedIds.push(id);
			} catch {
				failed = true;
				break;
			}
		}

		if (!failed) {
			try {
				s.setItem(LIBRARY_MIGRATED_KEY, '1');
			} catch {}
		}
		return { migrated: migratedIds.length, skipped: false };
	}

	/** Subscribes to cross-tab localStorage updates on library keys. */
	public onExternalChange(cb: () => void): () => void {
		if (typeof window === 'undefined') return () => {};
		const handler = (e: StorageEvent) => {
			if (!e.key || e.key === LIBRARY_INDEX_KEY || e.key.startsWith(LIBRARY_ENTRY_PREFIX)) {
				cb();
			}
		};
		window.addEventListener('storage', handler);
		return () => window.removeEventListener('storage', handler);
	}
}

export const grooveboxLibrary = new GrooveboxLibrary();
