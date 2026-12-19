import { describe, it, expect } from 'vitest';
import {
    PIXEL_GRID_SIZE,
    RELIEF_SIZE,
    RELIEF_SLICES,
    RELIEF_TEMPLATES,
    applyPixelStamp,
    compileReliefToVoxels,
    copyReliefSlice,
    countSliceBricks,
    createEmptyPixelGrid,
    createEmptyReliefSlices,
    decompileVoxelsToRelief,
    extrudeReliefSlice,
    floodFillPixels,
    paintPixelCell,
    setReliefCell,
    tracePixelLine
} from '$lib/game/activities/studioTools';
import {
    applyMuseumDeltaEvent,
    createEmptyMuseumState,
    isValidArtworkItem,
    type ArtworkItem
} from '$lib/game/activities/museumArt';

function sampleArt(overrides: Partial<ArtworkItem> = {}): ArtworkItem {
    return {
        id: 'art_1',
        artType: '2d',
        title: 'Starry Unicorn',
        artistId: 'user-1',
        artistUsername: 'alice',
        artistDisplayName: 'Alice',
        artistAvatarUrl: '/unicorn.png',
        frameStyle: 'gold',
        imageDataUrl: 'https://example.supabase.co/storage/v1/object/public/museum-art/a.webp',
        likes: [],
        createdAt: '2026-12-19T00:00:00Z',
        updatedAt: '2026-12-19T00:00:00Z',
        ...overrides
    };
}

describe('studioTools pixel & relief engines', () => {
    it('paintPixelCell handles 1px, 2px, Mirror-X, and out-of-bounds safely', () => {
        let g = createEmptyPixelGrid();
        g = paintPixelCell(g, 2, 3, '#ff0000', 1, true);
        expect(g[3 * PIXEL_GRID_SIZE + 2]).toBe('#ff0000');
        expect(g[3 * PIXEL_GRID_SIZE + (PIXEL_GRID_SIZE - 3)]).toBe('#ff0000');

        g = paintPixelCell(g, 0, 0, '#00ff00', 2, false);
        expect(g[0]).toBe('#00ff00');
        expect(g[1]).toBe('#00ff00');
        expect(g[PIXEL_GRID_SIZE]).toBe('#00ff00');
        expect(g[PIXEL_GRID_SIZE + 1]).toBe('#00ff00');

        // Out of bounds must not throw or grow array
        const g2 = paintPixelCell(g, -5, 99, '#0000ff', 1, false);
        expect(g2.length).toBe(PIXEL_GRID_SIZE * PIXEL_GRID_SIZE);
    });

    it('tracePixelLine generates contiguous horizontal, diagonal, and single-point lines', () => {
        expect(tracePixelLine(3, 4, 3, 4)).toEqual([{ x: 3, y: 4 }]);
        expect(tracePixelLine(0, 0, 4, 0).length).toBe(5);
        expect(tracePixelLine(0, 0, 4, 4)).toEqual([
            { x: 0, y: 0 },
            { x: 1, y: 1 },
            { x: 2, y: 2 },
            { x: 3, y: 3 },
            { x: 4, y: 4 }
        ]);
    });

    it('floodFillPixels fills contiguous regions without leaking across borders', () => {
        const size = 6;
        let g = createEmptyPixelGrid(size);
        // Vertical wall at x=2
        for (let y = 0; y < size; y++) g = paintPixelCell(g, 2, y, '#000000', 1, false, size);
        const filled = floodFillPixels(g, 0, 0, '#facc15', size);
        expect(filled[0]).toBe('#facc15');
        expect(filled[1]).toBe('#facc15');
        expect(filled[2]).toBe('#000000');
        expect(filled[3]).toBeNull();
    });

    it('applyPixelStamp stamps crown pixels and supports Mirror-X', () => {
        const g = applyPixelStamp(createEmptyPixelGrid(), 'crown', 10, 10, true);
        const painted = g.filter(Boolean).length;
        expect(painted).toBeGreaterThan(20);
    });

    it('compiles and decompiles 5-slice relief sculptures losslessly', () => {
        let slices = createEmptyReliefSlices();
        slices = setReliefCell(slices, 2, 4, 5, '#ec4899', true);
        const voxels = compileReliefToVoxels(slices, 'neon');
        expect(voxels.length).toBe(2);
        expect(voxels.every((v) => v.x >= 0 && v.x <= 15 && v.y >= 0 && v.y <= 15 && v.z >= 0 && v.z <= 15)).toBe(true);
        expect(voxels[0].material).toBe('neon');

        const back = decompileVoxelsToRelief(voxels);
        expect(countSliceBricks(back[2])).toBe(2);
        expect(back[2][5 * RELIEF_SIZE + 4]).toBe('#ec4899');
        expect(back[2][5 * RELIEF_SIZE + (RELIEF_SIZE - 5)]).toBe('#ec4899');
    });

    it('copyReliefSlice, extrudeReliefSlice, and all 5 templates stay valid within 0..15 bounds', () => {
        let s = createEmptyReliefSlices();
        s = setReliefCell(s, 0, 3, 3, '#ffffff', false);
        s = copyReliefSlice(s, 0, 1);
        expect(countSliceBricks(s[1])).toBe(1);

        s = extrudeReliefSlice(s, 0, 3);
        expect(countSliceBricks(s[1])).toBe(1);
        expect(countSliceBricks(s[2])).toBe(1);
        expect(countSliceBricks(s[3])).toBe(1);

        expect(RELIEF_TEMPLATES.length).toBe(5);
        for (const tpl of RELIEF_TEMPLATES) {
            const voxels = compileReliefToVoxels(tpl.build(), tpl.material);
            expect(voxels.length).toBeGreaterThan(30);
            expect(voxels.every((v) => v.x >= 0 && v.x <= 15 && v.y >= 0 && v.y <= 15 && v.z >= 0 && v.z <= 15)).toBe(true);
        }
        expect(RELIEF_SLICES).toBe(5);
    });

    it('isValidArtworkItem accepts Storage WebP URLs and applyMuseumDeltaEvent handles all delta kinds', () => {
        const art = sampleArt();
        expect(isValidArtworkItem(art)).toBe(true);

        let snap = createEmptyMuseumState();
        snap = applyMuseumDeltaEvent(snap, { kind: 'exhibit_published', spotNumber: 4, artwork: art });
        expect(snap.spots[4]?.title).toBe('Starry Unicorn');

        snap = applyMuseumDeltaEvent(snap, { kind: 'exhibit_applauded', artworkId: art.id, likes: ['bob', 'carol'] });
        expect(snap.spots[4]?.likes).toEqual(['bob', 'carol']);

        const pending = sampleArt({ id: 'art_2', title: 'Pending Piece', artistUsername: 'bob' });
        snap = applyMuseumDeltaEvent(snap, { kind: 'queue_submitted', artwork: pending });
        expect(snap.pendingQueue.length).toBe(1);

        snap = applyMuseumDeltaEvent(snap, { kind: 'queue_updated', artworkId: 'art_2' });
        expect(snap.pendingQueue.length).toBe(0);

        snap = applyMuseumDeltaEvent(snap, { kind: 'spot_vacated', spotNumber: 4 });
        expect(snap.spots[4]).toBeUndefined();

        snap = applyMuseumDeltaEvent(snap, { kind: 'vault_updated', artworkId: art.id });
        expect(snap.artworksById[art.id]).toBeUndefined();
    });
});
