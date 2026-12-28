// src/lib/game/isometric/barVisualFx.ts
/**
 * Hybrid WebGL1 two-pass shader + lazy world-space Canvas2D FX + V4 half-res Canvas2D fallback.
 * - Sole WebGL1 context in the app (powerPreference: 'default' — never 'high-performance').
 * - Safari Metal fast path: texSubImage2D, UNPACK_PREMULTIPLY_ALPHA_WEBGL=true, FLIP_Y=false.
 * - Capped backing store: <= 1280px desk / <= 768px mobile (<= 8.9 MiB desk / <= 3.1 MiB mobile / 0 B sober).
 * - 15s idle VRAM reaper after sobering up; zero-black-flash display:none -> first draw -> display:block.
 * - WCAG 2.1 SC 2.3.1: MAX_MODULATION_HZ = 2.4 (< 3 Hz), continuous sine/cosine only, 0 strobes.
 */

export interface BarVisualPerfHook {
    readonly enabled: boolean;
    recordPhase(name: string, durationMs: number): void;
    registerOffscreenCanvas(label: string, getter: () => { width: number; height: number } | null): void;
    unregisterOffscreenCanvas(label: string): void;
}
import { BAR_WIRE_COLORS } from '../activities/barState';
import type { BarFxSnapshot, BarPuddle, PeerBarFx } from '../activities/barTypes';
import { gridToScreen } from './isoMath';
import type { WorldZone } from './stationRegistry';

export const MAX_MODULATION_HZ = 2.4;
export const BAR_GL_CAP_DESK = 1280;
export const BAR_GL_CAP_MOBILE = 768;
export const BAR_IDLE_REAP_MS = 15_000;
export const BAR_SANDEVISTAN_CAP = 4;

export interface BlackoutEyelidParams {
    open: number; // 0 = closed, 1 = wide open
    exposure: number; // 0..1 brightness multiplier
    upperCurve: number;
    lowerCurve: number;
}

export function computeCappedDimensions(
    srcW: number,
    srcH: number,
    isMobile: boolean
): { width: number; height: number } {
    const safeW = Math.max(2, Math.round(srcW || 2));
    const safeH = Math.max(2, Math.round(srcH || 2));
    const capW = isMobile ? BAR_GL_CAP_MOBILE : BAR_GL_CAP_DESK;
    const scale = safeW > capW ? capW / safeW : 1;
    const w = Math.max(2, Math.round((safeW * scale) / 2) * 2);
    const h = Math.max(2, Math.round((safeH * scale) / 2) * 2);
    return { width: w, height: h };
}

function clamp01(v: number): number {
    return v < 0 ? 0 : v > 1 ? 1 : v;
}

function lerp(a: number, b: number, t: number): number {
    return a + (b - a) * clamp01(t);
}

/**
 * Unwarped twilight blackout eyelid curve (10s total):
 * - 0.0–1.2s: heavy collapse droop-blink (1.0 -> 0.04 -> 0.24)
 * - 1.2–8.0s: drowsy breathing twilight slit (open in [0.22, 0.34], exposure ~0.22, lazy blink @ 4.6s)
 * - 8.0–10.0s: double-blink revival (0.24 -> 0.02 -> 0.58 -> 0.14 -> 1.0)
 * Soft FX removes blink dips and keeps exposure >= 0.38.
 */
export function computeBlackoutEyelidParams(
    elapsedMs: number,
    softFx = false
): BlackoutEyelidParams {
    const t = Math.max(0, Math.min(10, elapsedMs * 0.001));

    if (softFx) {
        let dim = 1;
        if (t < 1.2) dim = lerp(1.0, 0.42, t / 1.2);
        else if (t < 8.0) dim = 0.42 + Math.sin(t * 0.9) * 0.03;
        else dim = lerp(0.42, 1.0, (t - 8.0) / 2.0);
        return {
            open: 1.0,
            exposure: Math.max(0.38, dim),
            upperCurve: 0,
            lowerCurve: 0
        };
    }

    let open = 1.0;
    let exposure = 1.0;

    if (t < 0.55) {
        const p = t / 0.55;
        open = lerp(1.0, 0.04, p * p);
        exposure = lerp(1.0, 0.18, p);
    } else if (t < 1.2) {
        const p = (t - 0.55) / 0.65;
        open = lerp(0.04, 0.25, p);
        exposure = lerp(0.18, 0.22, p);
    } else if (t < 8.0) {
        const breath = 0.28 + Math.sin((t - 1.2) * 1.1) * 0.04;
        // Single lazy slow blink centered around 4.6s (dip stays soft & >= 0.22 in twilight slit outside blink)
        let lazyBlink = 0;
        const dBlink = Math.abs(t - 4.6);
        if (dBlink < 0.42) {
            lazyBlink = Math.cos((dBlink / 0.42) * Math.PI * 0.5) * 0.06;
        }
        open = Math.max(0.22, Math.min(0.34, breath - lazyBlink));
        exposure = 0.22 + (open - 0.22) * 0.35;
    } else if (t < 8.45) {
        const p = (t - 8.0) / 0.45;
        open = lerp(0.26, 0.02, p);
        exposure = lerp(0.22, 0.16, p);
    } else if (t < 9.0) {
        const p = (t - 8.45) / 0.55;
        open = lerp(0.02, 0.58, p);
        exposure = lerp(0.16, 0.65, p);
    } else if (t < 9.35) {
        const p = (t - 9.0) / 0.35;
        open = lerp(0.58, 0.14, p);
        exposure = lerp(0.65, 0.42, p);
    } else {
        const p = (t - 9.35) / 0.65;
        open = lerp(0.14, 1.0, p);
        exposure = lerp(0.42, 1.0, p);
    }

    return {
        open: clamp01(open),
        exposure: clamp01(exposure),
        upperCurve: (1 - open) * 0.18,
        lowerCurve: (1 - open) * 0.14
    };
}

export const BAR_VERT_SRC = `
attribute vec2 aPos;
attribute vec2 aUv;
varying vec2 vUv;
void main() {
    vUv = vec2(aUv.x, 1.0 - aUv.y);
    gl_Position = vec4(aPos, 0.0, 1.0);
}
`;

export const BAR_PASS1_TRAIL_FRAG_SRC = `
precision mediump float;
varying vec2 vUv;
uniform sampler2D uScene;
uniform sampler2D uPrevTrail;
uniform vec2 uTexel;
uniform float uTime;
uniform float uDecay;
uniform float uZoneId;
uniform vec4 uW;      // x:alcohol, y:cocaine, z:lsd, w:lean
uniform vec2 uW2;     // x:nitrous, y:absinthe
uniform vec2 uPlayerVelUv;

float ign(vec2 p) {
    return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715))));
}

void main() {
    vec2 advUv = vUv;
    // Lean downward gravity drip
    advUv.y -= uW.w * 0.0045;
    // Absinthe upward-curling emerald mist
    advUv.y += uW2.y * 0.0038;
    advUv.x += uW2.y * sin(uTime * 1.9 + vUv.y * 12.0) * 0.0022;
    // Cocaine directional trail advection
    advUv -= uW.y * uPlayerVelUv * 0.0085;
    // LSD subtle swirl
    vec2 c = advUv - 0.5;
    float swirl = uW.z * 0.012 * sin(uTime * 0.8 + length(c) * 5.0);
    float cs = cos(swirl);
    float sn = sin(swirl);
    advUv = vec2(c.x * cs - c.y * sn, c.x * sn + c.y * cs) + 0.5;

    vec3 prev = texture2D(uPrevTrail, clamp(advUv, vec2(0.0), vec2(1.0))).rgb;
    vec3 cur = texture2D(uScene, vUv).rgb;

    float luma = dot(cur, vec3(0.299, 0.587, 0.114));
    float maxC = max(cur.r, max(cur.g, cur.b));
    float minC = min(cur.r, min(cur.g, cur.b));
    float sat = (maxC - minC) / (maxC + 0.001);

    float bright = 0.0;
    if (uZoneId < 0.5) {
        // Casino: neon highlights & high saturation
        bright = smoothstep(0.55, 0.92, max(luma, sat * 0.95));
    } else if (uZoneId < 1.5) {
        // Sakura Park: saturation-boosted blossoms & fireflies
        bright = smoothstep(0.38, 0.80, max(luma * 0.9, sat * 1.15));
    } else {
        // Grand Art Museum: saturation + 4-tap Sobel edge so #f2ede4 marble never whites out
        float lL = dot(texture2D(uScene, vUv - vec2(uTexel.x, 0.0)).rgb, vec3(0.299, 0.587, 0.114));
        float lR = dot(texture2D(uScene, vUv + vec2(uTexel.x, 0.0)).rgb, vec3(0.299, 0.587, 0.114));
        float lU = dot(texture2D(uScene, vUv - vec2(0.0, uTexel.y)).rgb, vec3(0.299, 0.587, 0.114));
        float lD = dot(texture2D(uScene, vUv + vec2(0.0, uTexel.y)).rgb, vec3(0.299, 0.587, 0.114));
        float edge = length(vec2(lR - lL, lD - lU)) * 2.2;
        bright = smoothstep(0.32, 0.78, sat * 1.45 + edge * 0.85);
    }

    vec3 inject = cur * bright;
    // Tint injections per substance family
    if (uW.w > 0.01) inject = mix(inject, inject * vec3(0.95, 0.55, 1.35), uW.w * 0.65);
    if (uW2.y > 0.01) inject = mix(inject, inject * vec3(0.45, 1.35, 0.72), uW2.y * 0.65);
    if (uW.z > 0.01) {
        float h = uTime * 0.9 + vUv.x * 2.5 + vUv.y * 2.0;
        vec3 rib = 0.5 + 0.5 * cos(h + vec3(0.0, 2.09, 4.18));
        inject = mix(inject, inject * rib * 1.45, uW.z * 0.58);
    }

    // 8-bit RGBA8 IGN dithered decay + floor subtract (zero sticking ghosts!)
    float minStep = max(1.25 / 255.0, (1.0 - uDecay) * 0.08);
    float dither = (ign(gl_FragCoord.xy + vec2(uTime * 17.0, 0.0)) - 0.5) * (1.2 / 255.0);
    vec3 decayed = max(vec3(0.0), prev * uDecay - minStep + dither);
    vec3 outCol = max(decayed, inject * 0.92);
    gl_FragColor = vec4(clamp(outCol, 0.0, 1.0), 1.0);
}
`;

export const BAR_PASS2_SCREEN_FRAG_SRC = `
precision mediump float;
varying vec2 vUv;
uniform sampler2D uScene;
uniform sampler2D uTrail;
uniform vec2 uTexel;
uniform float uTime;
uniform float uIntensity;
uniform float uSoftFx;
uniform float uWaterFade;
uniform vec4 uW;      // x:alcohol, y:cocaine, z:lsd, w:lean
uniform vec2 uW2;     // x:nitrous, y:absinthe
uniform vec2 uPlayerVelUv;
uniform float uBoActive;
uniform float uBoOpen;
uniform float uBoExposure;
uniform float uBoUpperCurve;
uniform float uBoLowerCurve;

vec3 hsvShift(vec3 col, float angle) {
    float c = cos(angle);
    float s = sin(angle);
    vec3 k = vec3(0.57735);
    return col * c + cross(k, col) * s + k * dot(k, col) * (1.0 - c);
}

float hash21(vec2 p) {
    p = fract(p * vec2(123.34, 456.21));
    p += dot(p, p + 45.32);
    return fract(p.x * p.y);
}

void main() {
    vec2 screenUv = vUv;
    vec2 uv = vUv;
    vec2 center = uv - 0.5;
    float r = length(center);
    float softCap = mix(1.0, 0.2, uSoftFx);

    // 1. LSD breathing waves + center-safe 6-fold peripheral kaleidoscope prism
    if (uW.z > 0.01) {
        float lsd = uW.z * softCap;
        uv.x += sin(uv.y * 14.0 + uTime * 2.1) * 0.008 * lsd;
        uv.y += cos(uv.x * 11.0 + uTime * 1.7) * 0.006 * lsd;

        float kMask = smoothstep(0.26, 0.62, r) * lsd;
        if (kMask > 0.01) {
            float ang = atan(center.y, center.x) + uTime * 0.16;
            float seg = 6.2831853 / 6.0;
            float folded = abs(mod(ang, seg) - seg * 0.5);
            vec2 kUv = vec2(cos(folded), sin(folded)) * r + 0.5;
            uv = mix(uv, kUv, kMask * 0.52);
        }
    }

    // 2. Lean downward gravity-melt liquid sag
    if (uW.w > 0.01) {
        float lean = uW.w * softCap;
        float dripWave = sin(uv.x * 18.0 + uTime * 1.2) * 0.5 + 0.5;
        uv.y += dripWave * 0.014 * lean * smoothstep(0.15, 0.95, uv.y);
    }

    // 3. Nitrous 2.4 Hz glass shockwave refraction rings + radial tunnel pinch
    if (uW2.x > 0.01) {
        float nit = uW2.x * softCap;
        float ring = sin(r * 28.0 - uTime * 15.0796) * smoothstep(0.05, 0.55, r);
        vec2 dir = r > 0.001 ? center / r : vec2(0.0);
        uv += dir * ring * 0.012 * nit;
        uv -= center * r * 0.14 * nit;
    }

    // 4. Absinthe chartreuse heat-haze mirage ripple
    if (uW2.y > 0.01) {
        float absW = uW2.y * softCap;
        uv.x += sin(uv.y * 24.0 - uTime * 3.1) * 0.006 * absW;
    }

    uv = clamp(uv, vec2(0.0), vec2(1.0));
    vec3 col = texture2D(uScene, uv).rgb;
    vec3 trail = texture2D(uTrail, uv).rgb;

    // Alcohol warm optical blur + 3-tap swimming double-vision
    if (uW.x > 0.01) {
        float alc = uW.x * softCap;
        vec2 off = vec2(sin(uTime * 1.65), cos(uTime * 1.25)) * (0.011 * alc);
        vec3 dbl1 = texture2D(uScene, clamp(uv + off, 0.0, 1.0)).rgb;
        vec3 dbl2 = texture2D(uScene, clamp(uv - off * 0.7, 0.0, 1.0)).rgb;
        col = col * 0.52 + dbl1 * 0.30 + dbl2 * 0.18;
        col = mix(col, col * vec3(1.08, 0.99, 0.88), uW.x * 0.28);
    }

    // Cocaine 5-tap unsharp micro-contrast + directional velocity blur + icy cyan chroma + speedlines
    if (uW.y > 0.01) {
        float ck = uW.y;
        vec3 blurSum =
            texture2D(uScene, clamp(uv + vec2(uTexel.x, 0.0), 0.0, 1.0)).rgb +
            texture2D(uScene, clamp(uv - vec2(uTexel.x, 0.0), 0.0, 1.0)).rgb +
            texture2D(uScene, clamp(uv + vec2(0.0, uTexel.y), 0.0, 1.0)).rgb +
            texture2D(uScene, clamp(uv - vec2(0.0, uTexel.y), 0.0, 1.0)).rgb;
        vec3 sharp = col * 1.62 - blurSum * 0.155;
        col = mix(col, clamp(sharp, 0.0, 1.0), ck * 0.65);

        vec2 vDir = -uPlayerVelUv * 0.018 * ck * softCap;
        if (length(vDir) > 0.0005) {
            vec3 mb = (col +
                texture2D(uScene, clamp(uv + vDir, 0.0, 1.0)).rgb +
                texture2D(uScene, clamp(uv + vDir * 2.0, 0.0, 1.0)).rgb) / 3.0;
            col = mix(col, mb, ck * 0.55);
        }
        float edgeMask = smoothstep(0.32, 0.78, r) * ck;
        float caR = texture2D(uScene, clamp(uv + vec2(0.005 * edgeMask, 0.0), 0.0, 1.0)).r;
        float caB = texture2D(uScene, clamp(uv - vec2(0.005 * edgeMask, 0.0), 0.0, 1.0)).b;
        col.r = mix(col.r, caR, 0.65 * edgeMask);
        col.b = mix(col.b, caB, 0.75 * edgeMask);
        // Subtle radial speedlines near outer edge
        float ang = atan(center.y, center.x);
        float streak = smoothstep(0.84, 0.99, sin(ang * 38.0 + uTime * 9.0) * 0.5 + 0.5);
        col += vec3(0.45, 0.95, 1.0) * streak * edgeMask * 0.24;
    }

    // LSD bleeding light ribbons + intergalactic nebula & starfield warp
    if (uW.z > 0.01) {
        float lsd = uW.z;
        col = mix(col, hsvShift(col, sin(uTime * 0.85) * 0.85 + r * 1.4), lsd * 0.45);
        float nebula = 0.5 + 0.5 * sin(uv.x * 7.0 + uTime * 0.5) * cos(uv.y * 6.0 - uTime * 0.4);
        vec3 nebCol = mix(vec3(0.32, 0.02, 0.55), vec3(0.0, 0.72, 0.88), nebula);
        float vig = smoothstep(0.22, 0.74, r);
        col += nebCol * vig * 0.26 * lsd;
        // Procedural twinkling starfield in periphery
        vec2 starGrid = floor((screenUv + vec2(uTime * 0.015, -uTime * 0.01)) * 68.0);
        float rnd = hash21(starGrid);
        float twinkle = smoothstep(0.986, 0.999, rnd) * (0.55 + 0.45 * sin(uTime * 4.5 + rnd * 40.0));
        col += vec3(0.92, 0.86, 1.0) * twinkle * vig * lsd * 0.85;
        col += trail * 0.78 * lsd;
    }

    // Lean lavender halation + violet trail
    if (uW.w > 0.01) {
        col = mix(col, col * vec3(0.96, 0.76, 1.18), uW.w * 0.45);
        col += trail * vec3(0.88, 0.45, 1.28) * 0.68 * uW.w;
    }

    // Nitrous silver-cyan glass rim sheen
    if (uW2.x > 0.01) {
        float tunnel = smoothstep(0.25, 0.78, r);
        col = mix(col, col * vec3(0.84, 1.06, 1.12), tunnel * 0.42 * uW2.x);
        float pulseRim = 0.5 + 0.5 * sin(uTime * 15.0796);
        col += vec3(0.55, 0.92, 1.0) * tunnel * 0.14 * pulseRim * uW2.x;
    }

    // Absinthe emerald mist glow
    if (uW2.y > 0.01) {
        col = mix(col, col * vec3(0.76, 1.14, 0.86), uW2.y * 0.4);
        col += trail * vec3(0.32, 1.18, 0.62) * 0.72 * uW2.y;
    }

    // Ice Water 0.35s aqua clarity sweep
    if (uWaterFade > 0.001) {
        float wave = sin(screenUv.y * 16.0 - uWaterFade * 12.0) * 0.03;
        float clarity = smoothstep(uWaterFade - 0.12, uWaterFade + 0.12, screenUv.x + wave);
        vec3 baseCol = texture2D(uScene, screenUv).rgb;
        col = mix(baseCol, col, clarity);
        float crest = exp(-pow((screenUv.x + wave - uWaterFade) * 14.0, 2.0));
        col += vec3(0.25, 0.88, 1.0) * crest * (1.0 - uWaterFade) * 0.35;
    }

    // Blend against unwarped scene by master fade-in intensity (zero black flash!)
    if (uIntensity < 0.999) {
        vec3 sceneBase = texture2D(uScene, screenUv).rgb;
        col = mix(sceneBase, clamp(col, 0.0, 1.0), clamp(uIntensity, 0.0, 1.0));
    } else {
        col = clamp(col, 0.0, 1.0);
    }

    // Post-warp UNWARPED Blackout twilight eyelids
    if (uBoActive > 0.5) {
        col *= uBoExposure;
        if (uSoftFx < 0.5) {
            float dx = (screenUv.x - 0.5) * 2.0;
            float dyCurve = dx * dx;
            float halfOpen = max(0.01, uBoOpen * 0.5);
            float topEdge = 0.5 - halfOpen + uBoUpperCurve * dyCurve;
            float botEdge = 0.5 + halfOpen - uBoLowerCurve * dyCurve;
            float lidMask = smoothstep(topEdge - 0.06, topEdge + 0.04, screenUv.y) *
                            smoothstep(botEdge + 0.06, botEdge - 0.04, screenUv.y);
            col *= lidMask;
        }
        // Subtle drowsy navy-charcoal floor so player still sees silhouette & friends faintly
        col = max(col, vec3(0.015, 0.012, 0.028) * uBoExposure * 0.6);
    }

    gl_FragColor = vec4(clamp(col, 0.0, 1.0), 1.0);
}
`;

export interface BarGroundDrawParams {
    zone: WorldZone;
    cameraX: number;
    cameraY: number;
    canvasWidth: number;
    canvasHeight: number;
    timeMs: number;
    nowMs: number;
    puddles: BarPuddle[];
    remotes: Array<{ x: number; y: number; barFx?: PeerBarFx | null }>;
    localX: number;
    localY: number;
    localBarFx: PeerBarFx | null;
}

export interface BarOverlayDrawParams {
    zone: WorldZone;
    cameraX: number;
    cameraY: number;
    canvasWidth: number;
    canvasHeight: number;
    timeMs: number;
    snapshot: BarFxSnapshot | null;
    localX: number;
    localY: number;
    localAvatarDrawable: HTMLCanvasElement | HTMLImageElement | null;
}

interface SandevistanGhost {
    x: number;
    y: number;
    bornMs: number;
}

export class BarVisualFxController {
    private gl: WebGLRenderingContext | null = null;
    private glCanvas: HTMLCanvasElement | null = null;
    private isFallback = false;
    private contextLost = false;
    private initAttempted = false;

    private progPass1: WebGLProgram | null = null;
    private progPass2: WebGLProgram | null = null;
    private p1Locs: {
        aPos: number;
        aUv: number;
        uScene: WebGLUniformLocation | null;
        uPrevTrail: WebGLUniformLocation | null;
        uTexel: WebGLUniformLocation | null;
        uTime: WebGLUniformLocation | null;
        uDecay: WebGLUniformLocation | null;
        uZoneId: WebGLUniformLocation | null;
        uW: WebGLUniformLocation | null;
        uW2: WebGLUniformLocation | null;
        uPlayerVelUv: WebGLUniformLocation | null;
    } | null = null;
    private p2Locs: {
        aPos: number;
        aUv: number;
        uScene: WebGLUniformLocation | null;
        uTrail: WebGLUniformLocation | null;
        uTexel: WebGLUniformLocation | null;
        uTime: WebGLUniformLocation | null;
        uIntensity: WebGLUniformLocation | null;
        uSoftFx: WebGLUniformLocation | null;
        uWaterFade: WebGLUniformLocation | null;
        uW: WebGLUniformLocation | null;
        uW2: WebGLUniformLocation | null;
        uPlayerVelUv: WebGLUniformLocation | null;
        uBoActive: WebGLUniformLocation | null;
        uBoOpen: WebGLUniformLocation | null;
        uBoExposure: WebGLUniformLocation | null;
        uBoUpperCurve: WebGLUniformLocation | null;
        uBoLowerCurve: WebGLUniformLocation | null;
    } | null = null;
    private quadBuf: WebGLBuffer | null = null;
    private sceneTex: WebGLTexture | null = null;
    private trailTexA: WebGLTexture | null = null;
    private trailTexB: WebGLTexture | null = null;
    private trailFboA: WebGLFramebuffer | null = null;
    private trailFboB: WebGLFramebuffer | null = null;
    private pingIdx = 0;

    private curW = 0;
    private curH = 0;
    private halfW = 0;
    private halfH = 0;
    private uploadCanvas: HTMLCanvasElement | null = null;
    private uploadCtx: CanvasRenderingContext2D | null = null;

    // V4 half-res Canvas2D fallback buffers
    private fbOverlayCanvas: HTMLCanvasElement | null = null;
    private fbOverlayCtx: CanvasRenderingContext2D | null = null;
    private fbTrailCanvas: HTMLCanvasElement | null = null;
    private fbTrailCtx: CanvasRenderingContext2D | null = null;

    private lastActiveAtMs = 0;
    private fadeInIntensity = 0;
    private hasDrawnFirstFrame = false;
    private isShown = false;

    // Sandevistan 4-ghost ring buffer
    private ghosts: SandevistanGhost[] = [];
    private lastGhostPushMs = 0;
    private lastGhostX = 0;
    private lastGhostY = 0;

    private lostHandler: ((e: Event) => void) | null = null;
    private restoredHandler: (() => void) | null = null;
    private perfHook: BarVisualPerfHook | null;

    constructor(perfHook: BarVisualPerfHook | null = null) {
        this.perfHook = perfHook;
    }

    public isUsingFallback(): boolean {
        return this.isFallback;
    }

    public getActiveBackingSize(): { width: number; height: number } {
        if (this.glCanvas && this.glCanvas.width > 0) {
            return { width: this.glCanvas.width, height: this.glCanvas.height };
        }
        return { width: 0, height: 0 };
    }

    public drawGroundLayer(ctx: CanvasRenderingContext2D, params: BarGroundDrawParams): void {
        const {
            zone,
            cameraX,
            cameraY,
            canvasWidth,
            canvasHeight,
            timeMs,
            nowMs,
            puddles,
            remotes,
            localX,
            localY,
            localBarFx
        } = params;

        // 1. Peer & local substance foot aura rings
        const drawAura = (x: number, y: number, fx: PeerBarFx | null | undefined) => {
            if (!fx || fx.s.length === 0) return;
            const sc = gridToScreen(x, y, 0, cameraX, cameraY, canvasWidth, canvasHeight);
            const col = BAR_WIRE_COLORS[fx.s[0]] || '#00ffff';
            const pulse = 0.72 + 0.28 * Math.sin(timeMs * 0.006);
            ctx.save();
            ctx.strokeStyle = col;
            ctx.globalAlpha = 0.5 * pulse;
            ctx.lineWidth = 2;
            ctx.beginPath();
            ctx.ellipse(sc.x, sc.y + 3, 21 + pulse * 3, 10.5 + pulse * 1.5, 0, 0, Math.PI * 2);
            ctx.stroke();
            ctx.restore();
        };

        for (let i = 0; i < remotes.length; i++) {
            drawAura(remotes[i].x, remotes[i].y, remotes[i].barFx);
        }
        drawAura(localX, localY, localBarFx);

        // 2. Zone-scoped bubbling toxic-lime arcade puke puddles (zero StaticFloorCache mutation!)
        for (let i = 0; i < puddles.length; i++) {
            const p = puddles[i];
            if (p.zone !== zone || p.expiresAtMs <= nowMs) continue;
            const remMs = p.expiresAtMs - nowMs;
            const alpha = remMs < 4000 ? clamp01(remMs / 4000) : 1;
            const sc = gridToScreen(p.x, p.y, 0, cameraX, cameraY, canvasWidth, canvasHeight);

            ctx.save();
            ctx.globalAlpha = alpha * 0.88;
            ctx.fillStyle = '#38c714';
            ctx.beginPath();
            ctx.ellipse(sc.x, sc.y + 2, 18, 9, 0, 0, Math.PI * 2);
            ctx.fill();
            ctx.fillStyle = '#7dff2c';
            ctx.beginPath();
            ctx.ellipse(sc.x - 4, sc.y + 1, 10, 4.5, 0.2, 0, Math.PI * 2);
            ctx.fill();
            ctx.strokeStyle = '#1b5e20';
            ctx.lineWidth = 1;
            ctx.stroke();

            // 3 bubbling chartreuse highlights
            for (let b = 0; b < 3; b++) {
                const cyc = ((timeMs * 0.002 + p.seed + b * 0.37) % 1);
                const bx = sc.x + Math.sin(p.seed * 3 + b * 2.1) * 9;
                const by = sc.y + 2 - cyc * 6;
                const br = (1 - cyc * 0.4) * 2.4;
                ctx.fillStyle = 'rgba(220, 255, 160, 0.9)';
                ctx.beginPath();
                ctx.arc(bx, by, br, 0, Math.PI * 2);
                ctx.fill();
            }
            ctx.restore();
        }
    }

    public drawOverlayLayer(ctx: CanvasRenderingContext2D, params: BarOverlayDrawParams): void {
        const {
            zone,
            cameraX,
            cameraY,
            canvasWidth,
            canvasHeight,
            timeMs,
            snapshot,
            localX,
            localY,
            localAvatarDrawable
        } = params;

        if (!snapshot) return;
        const softScale = snapshot.softFx ? 0.25 : 1.0;

        // 1. Cocaine 4-ghost Sandevistan afterimages
        const cokeW = snapshot.weights.cocaine;
        if (cokeW > 0.15) {
            if (
                timeMs - this.lastGhostPushMs >= 55 &&
                Math.hypot(localX - this.lastGhostX, localY - this.lastGhostY) > 0.04
            ) {
                this.lastGhostPushMs = timeMs;
                this.lastGhostX = localX;
                this.lastGhostY = localY;
                this.ghosts.push({ x: localX, y: localY, bornMs: timeMs });
                while (this.ghosts.length > BAR_SANDEVISTAN_CAP) this.ghosts.shift();
            }
            this.ghosts = this.ghosts.filter((g) => timeMs - g.bornMs < 280);
            for (let i = 0; i < this.ghosts.length; i++) {
                const g = this.ghosts[i];
                const age = (timeMs - g.bornMs) / 280;
                const sc = gridToScreen(g.x, g.y, 0, cameraX, cameraY, canvasWidth, canvasHeight);
                ctx.save();
                ctx.globalAlpha = (1 - age) * 0.34 * cokeW * softScale;
                ctx.fillStyle = i % 2 === 0 ? '#00f0ff' : '#ff2a85';
                if (localAvatarDrawable) {
                    ctx.drawImage(localAvatarDrawable, sc.x - 32, sc.y - 59, 64, 64);
                } else {
                    ctx.beginPath();
                    ctx.arc(sc.x, sc.y - 26, 15, 0, Math.PI * 2);
                    ctx.fill();
                }
                ctx.restore();
            }
        } else if (this.ghosts.length > 0) {
            this.ghosts.length = 0;
        }

        // 2. Absinthe out-of-body astral emerald silhouette
        const absW = snapshot.weights.absinthe;
        if (absW > 0.12 && !snapshot.blackoutActive) {
            const sc = gridToScreen(localX, localY, 0, cameraX, cameraY, canvasWidth, canvasHeight);
            const ox = Math.sin(timeMs * 0.0022) * 16 * absW * softScale;
            const oy = -18 + Math.cos(timeMs * 0.0031) * 8 * absW * softScale;
            ctx.save();
            ctx.globalAlpha = 0.28 * absW * softScale;
            if (localAvatarDrawable) {
                ctx.drawImage(localAvatarDrawable, sc.x - 32 + ox, sc.y - 59 + oy, 64, 64);
            } else {
                ctx.fillStyle = '#00e676';
                ctx.beginPath();
                ctx.arc(sc.x + ox, sc.y - 26 + oy, 15, 0, Math.PI * 2);
                ctx.fill();
            }
            ctx.restore();
        }

        // 3. Parabolic 16-droplet puke splash arc during Boot & Rally
        if (snapshot.pukeActive) {
            const sc = gridToScreen(localX, localY, 0, cameraX, cameraY, canvasWidth, canvasHeight);
            const p = snapshot.pukeProgress;
            ctx.save();
            for (let i = 0; i < 16; i++) {
                const phase = (p * 1.45 + i * 0.045) % 1;
                const spread = ((i % 5) - 2) * 5.5 + Math.sin(i * 3.1) * 4;
                const dx = spread * phase + 10 * phase;
                const dy = -26 + phase * 32 - Math.sin(phase * Math.PI) * 18;
                ctx.globalAlpha = (1 - phase) * 0.92;
                ctx.fillStyle = i % 3 === 0 ? '#a6ff2e' : '#44cc11';
                ctx.beginPath();
                ctx.arc(sc.x + dx, sc.y + dy, 2.2 + (i % 2) * 1.2, 0, Math.PI * 2);
                ctx.fill();
            }
            ctx.restore();
        }

        // 4. Zone-aware world prop enhancements (Park petals & firefly comets, Museum skylight prism shafts)
        const psych = Math.max(snapshot.weights.lsd, snapshot.weights.absinthe, snapshot.weights.nitrous);
        if (psych > 0.12 && !snapshot.blackoutActive) {
            if (zone === 'forest') {
                ctx.save();
                ctx.globalAlpha = 0.55 * psych * softScale;
                for (let i = 0; i < 18; i++) {
                    const px = ((i * 97 + timeMs * (0.04 + (i % 3) * 0.02)) % (canvasWidth + 40)) - 20;
                    const py = ((i * 53 + Math.sin(timeMs * 0.002 + i) * 32 + timeMs * 0.025) % (canvasHeight + 40)) - 20;
                    ctx.fillStyle = i % 3 === 0 ? '#ff80ff' : i % 3 === 1 ? '#69f0ae' : '#ffe066';
                    ctx.beginPath();
                    ctx.ellipse(px, py, 5, 2.6, timeMs * 0.003 + i, 0, Math.PI * 2);
                    ctx.fill();
                }
                ctx.restore();
            } else if (zone === 'museum') {
                // Soft angled skylight prism shafts (zero marble white-out!)
                ctx.save();
                ctx.globalCompositeOperation = 'screen';
                ctx.globalAlpha = 0.16 * psych * softScale;
                for (let s = 0; s < 3; s++) {
                    const bx = canvasWidth * (0.2 + s * 0.3) + Math.sin(timeMs * 0.0007 + s) * 28;
                    const hue = (timeMs * 0.04 + s * 95) % 360;
                    const grad = ctx.createLinearGradient(bx, 0, bx + 110, canvasHeight);
                    grad.addColorStop(0, `hsla(${hue.toFixed(0)}, 92%, 68%, 0.9)`);
                    grad.addColorStop(1, `hsla(${hue.toFixed(0)}, 92%, 68%, 0)`);
                    ctx.fillStyle = grad;
                    ctx.beginPath();
                    ctx.moveTo(bx - 28, 0);
                    ctx.lineTo(bx + 42, 0);
                    ctx.lineTo(bx + 150, canvasHeight);
                    ctx.lineTo(bx + 45, canvasHeight);
                    ctx.closePath();
                    ctx.fill();
                }
                ctx.restore();
            }
        }
    }

    public renderFrame(
        mainCanvas: HTMLCanvasElement,
        fxCanvas: HTMLCanvasElement,
        snapshot: BarFxSnapshot | null,
        zone: WorldZone,
        timeMs: number,
        opts: { isPaused?: boolean; isDraggingWindow?: boolean; isMobile?: boolean } = {}
    ): void {
        const nowMs = Date.now();
        const isActive = Boolean(
            snapshot &&
                (snapshot.overallIntensity > 0.002 ||
                    snapshot.blackoutActive ||
                    snapshot.waterFadeProgress > 0.001)
        );

        if (isActive) {
            this.lastActiveAtMs = nowMs;
        }

        if (!isActive) {
            if (this.isShown) {
                fxCanvas.style.display = 'none';
                this.isShown = false;
                this.hasDrawnFirstFrame = false;
                this.fadeInIntensity = 0;
            }
            if (this.lastActiveAtMs > 0 && nowMs - this.lastActiveAtMs >= BAR_IDLE_REAP_MS) {
                this.reapIdleVram(fxCanvas);
                this.lastActiveAtMs = 0;
            }
            return;
        }

        if (opts.isPaused || opts.isDraggingWindow) {
            return;
        }

        const perfOn = Boolean(this.perfHook?.enabled);
        const t0 = perfOn ? performance.now() : 0;

        const isMobile =
            opts.isMobile ?? (typeof window !== 'undefined' ? window.innerWidth <= 768 : false);
        const target = computeCappedDimensions(mainCanvas.width, mainCanvas.height, isMobile);

        if (!this.initAttempted || this.glCanvas !== fxCanvas) {
            this.initContext(fxCanvas);
        }

        // Smooth fade-in after first valid frame (zero black flash)
        this.fadeInIntensity = !this.hasDrawnFirstFrame
            ? 0.001
            : Math.min(1.0, this.fadeInIntensity + 0.06);

        if (this.isFallback || !this.gl || this.contextLost) {
            this.renderFallback2D(mainCanvas, fxCanvas, snapshot!, timeMs, target.width, target.height);
        } else {
            this.renderWebGL(mainCanvas, fxCanvas, snapshot!, zone, timeMs, target.width, target.height);
        }

        if (!this.isShown) {
            fxCanvas.style.display = 'block';
            this.isShown = true;
        }
        this.hasDrawnFirstFrame = true;

        if (perfOn) {
            this.perfHook?.recordPhase('barVisualFx', performance.now() - t0);
        }
    }

    private initContext(fxCanvas: HTMLCanvasElement): void {
        this.initAttempted = true;
        this.glCanvas = fxCanvas;

        if (!this.lostHandler) {
            this.lostHandler = (e: Event) => {
                e.preventDefault();
                this.contextLost = true;
                this.isFallback = true;
                if (this.glCanvas) {
                    this.glCanvas.style.display = 'none';
                    this.isShown = false;
                }
            };
            this.restoredHandler = () => {
                this.contextLost = false;
                this.initAttempted = false;
                this.isFallback = false;
                this.gl = null;
                this.p1Locs = null;
                this.p2Locs = null;
            };
            fxCanvas.addEventListener('webglcontextlost', this.lostHandler);
            fxCanvas.addEventListener('webglcontextrestored', this.restoredHandler);
        }

        let gl: WebGLRenderingContext | null = null;
        try {
            gl = fxCanvas.getContext('webgl', {
                alpha: false,
                depth: false,
                stencil: false,
                antialias: false,
                preserveDrawingBuffer: false,
                powerPreference: 'default'
            }) as WebGLRenderingContext | null;
        } catch {
            gl = null;
        }

        if (!gl) {
            this.gl = null;
            this.isFallback = true;
            return;
        }

        const p1 = this.createProgram(gl, BAR_VERT_SRC, BAR_PASS1_TRAIL_FRAG_SRC);
        const p2 = this.createProgram(gl, BAR_VERT_SRC, BAR_PASS2_SCREEN_FRAG_SRC);
        if (!p1 || !p2) {
            if (p1) gl.deleteProgram(p1);
            if (p2) gl.deleteProgram(p2);
            this.gl = null;
            this.isFallback = true;
            return;
        }

        this.gl = gl;
        this.isFallback = false;
        this.progPass1 = p1;
        this.progPass2 = p2;
        this.p1Locs = {
            aPos: gl.getAttribLocation(p1, 'aPos'),
            aUv: gl.getAttribLocation(p1, 'aUv'),
            uScene: gl.getUniformLocation(p1, 'uScene'),
            uPrevTrail: gl.getUniformLocation(p1, 'uPrevTrail'),
            uTexel: gl.getUniformLocation(p1, 'uTexel'),
            uTime: gl.getUniformLocation(p1, 'uTime'),
            uDecay: gl.getUniformLocation(p1, 'uDecay'),
            uZoneId: gl.getUniformLocation(p1, 'uZoneId'),
            uW: gl.getUniformLocation(p1, 'uW'),
            uW2: gl.getUniformLocation(p1, 'uW2'),
            uPlayerVelUv: gl.getUniformLocation(p1, 'uPlayerVelUv')
        };
        this.p2Locs = {
            aPos: gl.getAttribLocation(p2, 'aPos'),
            aUv: gl.getAttribLocation(p2, 'aUv'),
            uScene: gl.getUniformLocation(p2, 'uScene'),
            uTrail: gl.getUniformLocation(p2, 'uTrail'),
            uTexel: gl.getUniformLocation(p2, 'uTexel'),
            uTime: gl.getUniformLocation(p2, 'uTime'),
            uIntensity: gl.getUniformLocation(p2, 'uIntensity'),
            uSoftFx: gl.getUniformLocation(p2, 'uSoftFx'),
            uWaterFade: gl.getUniformLocation(p2, 'uWaterFade'),
            uW: gl.getUniformLocation(p2, 'uW'),
            uW2: gl.getUniformLocation(p2, 'uW2'),
            uPlayerVelUv: gl.getUniformLocation(p2, 'uPlayerVelUv'),
            uBoActive: gl.getUniformLocation(p2, 'uBoActive'),
            uBoOpen: gl.getUniformLocation(p2, 'uBoOpen'),
            uBoExposure: gl.getUniformLocation(p2, 'uBoExposure'),
            uBoUpperCurve: gl.getUniformLocation(p2, 'uBoUpperCurve'),
            uBoLowerCurve: gl.getUniformLocation(p2, 'uBoLowerCurve')
        };

        // Interleaved fullscreen quad: (x, y, u, v)
        const quad = new Float32Array([
            -1, -1, 0, 0,
            1, -1, 1, 0,
            -1, 1, 0, 1,
            1, 1, 1, 1
        ]);
        this.quadBuf = gl.createBuffer();
        gl.bindBuffer(gl.ARRAY_BUFFER, this.quadBuf);
        gl.bufferData(gl.ARRAY_BUFFER, quad, gl.STATIC_DRAW);

        // Safari Metal fast path: premultiplied alpha + shader-side Y flip
        gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
        gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);

        this.perfHook?.registerOffscreenCanvas('barFxGl', () =>
            this.glCanvas && this.glCanvas.width > 0
                ? { width: this.glCanvas.width, height: this.glCanvas.height }
                : null
        );
    }

    private compileShader(gl: WebGLRenderingContext, type: number, src: string): WebGLShader | null {
        const sh = gl.createShader(type);
        if (!sh) return null;
        gl.shaderSource(sh, src);
        gl.compileShader(sh);
        if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
            gl.deleteShader(sh);
            return null;
        }
        return sh;
    }

    private createProgram(gl: WebGLRenderingContext, vsSrc: string, fsSrc: string): WebGLProgram | null {
        const vs = this.compileShader(gl, gl.VERTEX_SHADER, vsSrc);
        const fs = this.compileShader(gl, gl.FRAGMENT_SHADER, fsSrc);
        if (!vs || !fs) {
            if (vs) gl.deleteShader(vs);
            if (fs) gl.deleteShader(fs);
            return null;
        }
        const prog = gl.createProgram();
        if (!prog) {
            gl.deleteShader(vs);
            gl.deleteShader(fs);
            return null;
        }
        gl.attachShader(prog, vs);
        gl.attachShader(prog, fs);
        gl.linkProgram(prog);
        gl.deleteShader(vs);
        gl.deleteShader(fs);
        if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
            gl.deleteProgram(prog);
            return null;
        }
        return prog;
    }

    private makeTexture(gl: WebGLRenderingContext, w: number, h: number): WebGLTexture | null {
        const tex = gl.createTexture();
        if (!tex) return null;
        gl.bindTexture(gl.TEXTURE_2D, tex);
        // NPOT WebGL1 textures MUST use CLAMP_TO_EDGE + LINEAR (no mipmaps!)
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
        return tex;
    }

    private ensureGlTargets(gl: WebGLRenderingContext, fxCanvas: HTMLCanvasElement, w: number, h: number): void {
        if (this.curW === w && this.curH === h && this.sceneTex && this.trailFboA && this.trailFboB) {
            return;
        }
        this.deleteGlTargets(gl);
        this.curW = w;
        this.curH = h;
        this.halfW = Math.max(2, Math.floor(w / 2));
        this.halfH = Math.max(2, Math.floor(h / 2));

        fxCanvas.width = w;
        fxCanvas.height = h;

        this.sceneTex = this.makeTexture(gl, w, h);
        this.trailTexA = this.makeTexture(gl, this.halfW, this.halfH);
        this.trailTexB = this.makeTexture(gl, this.halfW, this.halfH);

        this.trailFboA = gl.createFramebuffer();
        gl.bindFramebuffer(gl.FRAMEBUFFER, this.trailFboA);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.trailTexA, 0);

        this.trailFboB = gl.createFramebuffer();
        gl.bindFramebuffer(gl.FRAMEBUFFER, this.trailFboB);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.trailTexB, 0);
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        this.pingIdx = 0;
    }

    private bindQuad(gl: WebGLRenderingContext, posLoc: number, uvLoc: number): void {
        gl.bindBuffer(gl.ARRAY_BUFFER, this.quadBuf);
        if (posLoc >= 0) {
            gl.enableVertexAttribArray(posLoc);
            gl.vertexAttribPointer(posLoc, 2, gl.FLOAT, false, 16, 0);
        }
        if (uvLoc >= 0) {
            gl.enableVertexAttribArray(uvLoc);
            gl.vertexAttribPointer(uvLoc, 2, gl.FLOAT, false, 16, 8);
        }
    }

    private renderWebGL(
        mainCanvas: HTMLCanvasElement,
        fxCanvas: HTMLCanvasElement,
        snap: BarFxSnapshot,
        zone: WorldZone,
        timeMs: number,
        w: number,
        h: number
    ): void {
        const gl = this.gl;
        const p1 = this.p1Locs;
        const p2 = this.p2Locs;
        if (!gl || !this.progPass1 || !this.progPass2 || !p1 || !p2) return;
        this.ensureGlTargets(gl, fxCanvas, w, h);
        if (!this.sceneTex || !this.trailTexA || !this.trailTexB || !this.trailFboA || !this.trailFboB) return;

        // Upload mainCanvas via texSubImage2D (direct if <= capW, else 1-call downscale)
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, this.sceneTex);
        if (mainCanvas.width <= w && mainCanvas.height <= h && mainCanvas.width === w && mainCanvas.height === h) {
            gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, gl.RGBA, gl.UNSIGNED_BYTE, mainCanvas);
        } else {
            if (!this.uploadCanvas && typeof document !== 'undefined') {
                this.uploadCanvas = document.createElement('canvas');
                this.uploadCtx = this.uploadCanvas.getContext('2d', { alpha: false });
            }
            if (this.uploadCanvas && this.uploadCtx) {
                if (this.uploadCanvas.width !== w || this.uploadCanvas.height !== h) {
                    this.uploadCanvas.width = w;
                    this.uploadCanvas.height = h;
                }
                this.uploadCtx.drawImage(mainCanvas, 0, 0, w, h);
                gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, gl.RGBA, gl.UNSIGNED_BYTE, this.uploadCanvas);
            }
        }

        const uTime = (timeMs * 0.001) % 628.3185;
        const zoneId = zone === 'forest' ? 1 : zone === 'museum' ? 2 : 0;
        const wt = snap.weights;
        const bo = snap.blackoutActive
            ? computeBlackoutEyelidParams(snap.blackoutElapsedMs, snap.softFx)
            : { open: 1, exposure: 1, upperCurve: 0, lowerCurve: 0 };

        // Pass 1: half-res IGN ping-pong bright-pass trail
        const prevTex = this.pingIdx === 0 ? this.trailTexA : this.trailTexB;
        const dstFbo = this.pingIdx === 0 ? this.trailFboB : this.trailFboA;
        const dstTex = this.pingIdx === 0 ? this.trailTexB : this.trailTexA;
        this.pingIdx = 1 - this.pingIdx;

        gl.bindFramebuffer(gl.FRAMEBUFFER, dstFbo);
        gl.viewport(0, 0, this.halfW, this.halfH);
        gl.useProgram(this.progPass1);
        this.bindQuad(gl, p1.aPos, p1.aUv);
        gl.uniform1i(p1.uScene, 0);
        gl.activeTexture(gl.TEXTURE1);
        gl.bindTexture(gl.TEXTURE_2D, prevTex);
        gl.uniform1i(p1.uPrevTrail, 1);
        gl.uniform2f(p1.uTexel, 1 / this.halfW, 1 / this.halfH);
        gl.uniform1f(p1.uTime, uTime);
        const decay = Math.max(0.75, Math.min(0.92, 0.8 + wt.lsd * 0.09 + wt.lean * 0.1 + wt.absinthe * 0.08));
        gl.uniform1f(p1.uDecay, decay);
        gl.uniform1f(p1.uZoneId, zoneId);
        gl.uniform4f(p1.uW, wt.alcohol, wt.cocaine, wt.lsd, wt.lean);
        gl.uniform2f(p1.uW2, wt.nitrous, wt.absinthe);
        gl.uniform2f(p1.uPlayerVelUv, snap.velUvX, snap.velUvY);
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

        // Pass 2: screen composite uber-shader + unwarped blackout eyelids
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        gl.viewport(0, 0, w, h);
        gl.useProgram(this.progPass2);
        this.bindQuad(gl, p2.aPos, p2.aUv);
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, this.sceneTex);
        gl.uniform1i(p2.uScene, 0);
        gl.activeTexture(gl.TEXTURE1);
        gl.bindTexture(gl.TEXTURE_2D, dstTex);
        gl.uniform1i(p2.uTrail, 1);
        gl.uniform2f(p2.uTexel, 1 / w, 1 / h);
        gl.uniform1f(p2.uTime, uTime);
        gl.uniform1f(p2.uIntensity, this.fadeInIntensity);
        gl.uniform1f(p2.uSoftFx, snap.softFx ? 1 : 0);
        gl.uniform1f(p2.uWaterFade, snap.waterFadeProgress);
        gl.uniform4f(p2.uW, wt.alcohol, wt.cocaine, wt.lsd, wt.lean);
        gl.uniform2f(p2.uW2, wt.nitrous, wt.absinthe);
        gl.uniform2f(p2.uPlayerVelUv, snap.velUvX, snap.velUvY);
        gl.uniform1f(p2.uBoActive, snap.blackoutActive ? 1 : 0);
        gl.uniform1f(p2.uBoOpen, bo.open);
        gl.uniform1f(p2.uBoExposure, bo.exposure);
        gl.uniform1f(p2.uBoUpperCurve, bo.upperCurve);
        gl.uniform1f(p2.uBoLowerCurve, bo.lowerCurve);
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    }

    /** V4 Half-Res Canvas2D Fallback (used when WebGL unavailable or lost). */
    private renderFallback2D(
        mainCanvas: HTMLCanvasElement,
        fxCanvas: HTMLCanvasElement,
        snap: BarFxSnapshot,
        timeMs: number,
        _w: number,
        _h: number
    ): void {
        const fw = 640;
        const fh = 360;
        if (!this.fbOverlayCtx) {
            this.fbOverlayCanvas = fxCanvas;
            this.fbOverlayCtx = fxCanvas.getContext('2d');
        }
        const ctx = this.fbOverlayCtx;
        if (!ctx) return;

        if (fxCanvas.width !== fw || fxCanvas.height !== fh) {
            fxCanvas.width = fw;
            fxCanvas.height = fh;
        }
        if (!this.fbTrailCanvas && typeof document !== 'undefined') {
            this.fbTrailCanvas = document.createElement('canvas');
            this.fbTrailCanvas.width = fw;
            this.fbTrailCanvas.height = fh;
            this.fbTrailCtx = this.fbTrailCanvas.getContext('2d');
        }

        const wt = snap.weights;
        const t = timeMs * 0.001;
        const softScale = snap.softFx ? 0.2 : 1.0;

        ctx.clearRect(0, 0, fw, fh);
        ctx.drawImage(mainCanvas, 0, 0, fw, fh);

        // Alcohol double-vision offset blit
        if (wt.alcohol > 0.05) {
            const ox = Math.sin(t * 1.65) * 9 * wt.alcohol * softScale;
            const oy = Math.cos(t * 1.25) * 6 * wt.alcohol * softScale;
            ctx.save();
            ctx.globalAlpha = 0.32 * wt.alcohol;
            ctx.drawImage(mainCanvas, ox, oy, fw, fh);
            ctx.restore();
        }

        // Half-res destination-out ghost trail buffer
        if (this.fbTrailCtx && this.fbTrailCanvas) {
            this.fbTrailCtx.save();
            this.fbTrailCtx.globalCompositeOperation = 'destination-out';
            this.fbTrailCtx.fillStyle = 'rgba(0,0,0,0.16)';
            this.fbTrailCtx.fillRect(0, 0, fw, fh);
            this.fbTrailCtx.restore();
            this.fbTrailCtx.save();
            this.fbTrailCtx.globalAlpha = 0.14 * snap.overallIntensity;
            this.fbTrailCtx.drawImage(mainCanvas, 0, 0, fw, fh);
            this.fbTrailCtx.restore();
            ctx.save();
            ctx.globalCompositeOperation = 'screen';
            ctx.globalAlpha = 0.35 * (wt.lsd + wt.lean + wt.absinthe);
            ctx.drawImage(this.fbTrailCanvas, 0, 0, fw, fh);
            ctx.restore();
        }

        // Peripheral radial prism wedges for LSD / Nitrous / Absinthe
        const prism = Math.max(wt.lsd, wt.nitrous, wt.absinthe);
        if (prism > 0.08) {
            ctx.save();
            ctx.globalAlpha = 0.24 * prism * softScale;
            for (let i = 0; i < 6; i++) {
                const a0 = (i / 6) * Math.PI * 2 + t * 0.4;
                const hue = (t * 60 + i * 60) % 360;
                ctx.fillStyle = `hsl(${hue.toFixed(0)}, 90%, 60%)`;
                ctx.beginPath();
                ctx.moveTo(fw / 2 + Math.cos(a0) * 140, fh / 2 + Math.sin(a0) * 100);
                ctx.lineTo(fw / 2 + Math.cos(a0 + 0.35) * 420, fh / 2 + Math.sin(a0 + 0.35) * 320);
                ctx.lineTo(fw / 2 + Math.cos(a0 - 0.1) * 420, fh / 2 + Math.sin(a0 - 0.1) * 320);
                ctx.closePath();
                ctx.fill();
            }
            ctx.restore();
        }

        // Curved twilight blackout eyelids
        if (snap.blackoutActive) {
            const bo = computeBlackoutEyelidParams(snap.blackoutElapsedMs, snap.softFx);
            ctx.save();
            ctx.fillStyle = `rgba(4, 3, 12, ${(1 - bo.exposure) * 0.92})`;
            ctx.fillRect(0, 0, fw, fh);
            if (!snap.softFx) {
                const halfOpen = (bo.open * fh) / 2;
                ctx.fillStyle = '#04030c';
                ctx.beginPath();
                ctx.moveTo(0, 0);
                ctx.lineTo(fw, 0);
                ctx.lineTo(fw, fh / 2 - halfOpen * 0.6);
                ctx.quadraticCurveTo(fw / 2, fh / 2 - halfOpen * 1.25, 0, fh / 2 - halfOpen * 0.6);
                ctx.closePath();
                ctx.fill();

                ctx.beginPath();
                ctx.moveTo(0, fh);
                ctx.lineTo(fw, fh);
                ctx.lineTo(fw, fh / 2 + halfOpen * 0.6);
                ctx.quadraticCurveTo(fw / 2, fh / 2 + halfOpen * 1.25, 0, fh / 2 + halfOpen * 0.6);
                ctx.closePath();
                ctx.fill();
            }
            ctx.restore();
        }
    }

    private deleteGlTargets(gl: WebGLRenderingContext): void {
        if (this.sceneTex) { gl.deleteTexture(this.sceneTex); this.sceneTex = null; }
        if (this.trailTexA) { gl.deleteTexture(this.trailTexA); this.trailTexA = null; }
        if (this.trailTexB) { gl.deleteTexture(this.trailTexB); this.trailTexB = null; }
        if (this.trailFboA) { gl.deleteFramebuffer(this.trailFboA); this.trailFboA = null; }
        if (this.trailFboB) { gl.deleteFramebuffer(this.trailFboB); this.trailFboB = null; }
        this.curW = 0;
        this.curH = 0;
        this.halfW = 0;
        this.halfH = 0;
    }

    public reapIdleVram(fxCanvas?: HTMLCanvasElement | null): void {
        if (this.gl) {
            this.deleteGlTargets(this.gl);
        }
        if (this.uploadCanvas) {
            this.uploadCanvas.width = 0;
            this.uploadCanvas.height = 0;
            this.uploadCanvas = null;
            this.uploadCtx = null;
        }
        if (this.fbTrailCanvas) {
            this.fbTrailCanvas.width = 0;
            this.fbTrailCanvas.height = 0;
            this.fbTrailCanvas = null;
            this.fbTrailCtx = null;
        }
        const target = fxCanvas ?? this.glCanvas;
        if (target) {
            target.style.display = 'none';
            target.width = 0;
            target.height = 0;
        }
        this.isShown = false;
        this.hasDrawnFirstFrame = false;
        this.fadeInIntensity = 0;
    }

    public dispose(): void {
        this.reapIdleVram(this.glCanvas);
        if (this.gl) {
            if (this.quadBuf) { this.gl.deleteBuffer(this.quadBuf); this.quadBuf = null; }
            if (this.progPass1) { this.gl.deleteProgram(this.progPass1); this.progPass1 = null; }
            if (this.progPass2) { this.gl.deleteProgram(this.progPass2); this.progPass2 = null; }
            this.p1Locs = null;
            this.p2Locs = null;
            try {
                this.gl.getExtension('WEBGL_lose_context')?.loseContext();
            } catch {}
            this.gl = null;
        }
        if (this.glCanvas && this.lostHandler && this.restoredHandler) {
            this.glCanvas.removeEventListener('webglcontextlost', this.lostHandler);
            this.glCanvas.removeEventListener('webglcontextrestored', this.restoredHandler);
        }
        this.lostHandler = null;
        this.restoredHandler = null;
        this.glCanvas = null;
        this.fbOverlayCanvas = null;
        this.fbOverlayCtx = null;
        this.initAttempted = false;
        this.ghosts.length = 0;
        this.perfHook?.unregisterOffscreenCanvas('barFxGl');
    }
}
