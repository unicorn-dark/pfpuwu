import { describe, expect, it, vi } from 'vitest';
import {
    BAR_GL_CAP_DESK,
    BAR_GL_CAP_MOBILE,
    BAR_PASS1_TRAIL_FRAG_SRC,
    BarVisualFxController,
    MAX_MODULATION_HZ,
    computeBlackoutEyelidParams,
    computeCappedDimensions
} from '$lib/game/isometric/barVisualFx';
import { BarStateManager } from '$lib/game/activities/barState';

describe('barVisualFx shaders, VRAM caps, blackout eyelids & V4 fallback', () => {
    it('caps backing dimensions to 1280px desktop / 768px mobile with even aspect-preserved ints', () => {
        const desk = computeCappedDimensions(2560, 1440, false);
        expect(desk.width).toBe(BAR_GL_CAP_DESK);
        expect(desk.height % 2).toBe(0);
        expect(desk.width / desk.height).toBeCloseTo(16 / 9, 1);

        const mob = computeCappedDimensions(1170, 2532, true);
        expect(mob.width).toBe(BAR_GL_CAP_MOBILE);
        expect(mob.height % 2).toBe(0);
    });

    it('enforces WCAG 2.1 SC 2.3.1 (< 3 Hz) and Museum Sobel+saturation bright-pass', () => {
        expect(MAX_MODULATION_HZ).toBe(2.4);
        expect(MAX_MODULATION_HZ).toBeLessThan(3);
        expect(BAR_PASS1_TRAIL_FRAG_SRC).toContain('edge');
        expect(BAR_PASS1_TRAIL_FRAG_SRC).toContain('sat * 1.45');
        expect(BAR_PASS1_TRAIL_FRAG_SRC).toContain('ign(');
    });

    it('computes twilight slit blackout eyelids (open in [0.22, 0.34], exposure ~0.22) and disables blinks in Soft FX', () => {
        for (const ms of [1500, 3000, 4600, 6500, 7900]) {
            const p = computeBlackoutEyelidParams(ms, false);
            expect(p.open).toBeGreaterThanOrEqual(0.22);
            expect(p.open).toBeLessThanOrEqual(0.34);
            expect(p.exposure).toBeGreaterThanOrEqual(0.2);
            expect(p.exposure).toBeLessThanOrEqual(0.35);
        }

        // Revival ends cleanly wide open
        const awake = computeBlackoutEyelidParams(10_000, false);
        expect(awake.open).toBeCloseTo(1.0, 2);
        expect(awake.exposure).toBeCloseTo(1.0, 2);

        // Soft FX removes blink dips and maintains >= 0.38 exposure
        const soft = computeBlackoutEyelidParams(4600, true);
        expect(soft.open).toBe(1.0);
        expect(soft.exposure).toBeGreaterThanOrEqual(0.38);
    });

    it('falls back cleanly to V4 half-res Canvas2D when WebGL is unavailable and disposes safely', () => {
        const ctx2d = {
            clearRect: vi.fn(),
            drawImage: vi.fn(),
            save: vi.fn(),
            restore: vi.fn(),
            fillRect: vi.fn(),
            beginPath: vi.fn(),
            moveTo: vi.fn(),
            lineTo: vi.fn(),
            quadraticCurveTo: vi.fn(),
            closePath: vi.fn(),
            fill: vi.fn(),
            globalAlpha: 1,
            globalCompositeOperation: 'source-over',
            fillStyle: ''
        };
        const mainCanvas = { width: 1280, height: 720 } as HTMLCanvasElement;
        const fxCanvas = {
            width: 0,
            height: 0,
            style: { display: 'none' },
            getContext: vi.fn((type: string) => (type === 'webgl' ? null : ctx2d)),
            addEventListener: vi.fn(),
            removeEventListener: vi.fn()
        } as unknown as HTMLCanvasElement;

        const ctrl = new BarVisualFxController();
        const mgr = new BarStateManager({ rng: () => 0.05 });
        mgr.consume('alcohol', 1000);
        const snap = mgr.consume('alcohol', 1000).snapshot;

        ctrl.renderFrame(mainCanvas, fxCanvas, snap, 'museum', 2000, { isMobile: false });
        expect(ctrl.isUsingFallback()).toBe(true);
        expect(fxCanvas.style.display).toBe('block');
        expect(fxCanvas.width).toBe(640);
        expect(fxCanvas.height).toBe(360);
        expect(ctx2d.drawImage).toHaveBeenCalled();

        // Dispose releases resources without throwing
        expect(() => ctrl.dispose()).not.toThrow();
        expect(fxCanvas.style.display).toBe('none');
    });
});
