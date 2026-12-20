// scripts/bakeIsoAtlas.mjs
/**
 * Unified 2× HiDPI Lossless Isometric Prop Atlas Baker (Atlas v2)
 *
 * Outputs:
 *   - static/assets/iso/atlas.webp  (1024 x <=1024, lossless WebP, 4px gutter padding)
 *   - static/assets/iso/atlas.json  (version: 2, pixelRatio: 2, exact w === drawW*2, h === drawH*2)
 *
 * Contains 51 sprites:
 *   - 30 hero props authored as deterministic 2:1 isometric SVG templates (ZERO <text> nodes!)
 *     with dual-weight #1a0d26 ink contours, NW lighting, micro-textured <pattern> grain,
 *     specular bevel rims, AO base skirts, and rich 2× micro-details (incl. arcade_cabinet_3).
 *   - 4 soft 2× radial ground shadow stamps.
 *   - 17 retained Kenney nature sprites trimmed & Mitchell-downscaled to exact 2× target sizes
 *     (ZERO hard alpha-thresholded 1px outlines!).
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';

const ROOT = process.cwd();
const OUT_DIR = path.join(ROOT, 'static', 'assets', 'iso');
const NATURE_DIR = path.join(OUT_DIR, 'nature');
const OVERRIDES_DIR = path.join(OUT_DIR, 'overrides');

const PIXEL_RATIO = 2;
const INK = '#1a0d26';

// ---------------------------------------------------------------------------
// Isometric SVG Geometry Helpers (strict 2:1 plane, zero <text>)
// ---------------------------------------------------------------------------
function r1(n) {
    return Math.round(n * 100) / 100;
}

function isoBoxSvg(cx, cy, rx, h, topFill, leftFill, rightFill, opts = {}) {
    const ry = rx / 2;
    const stroke = opts.stroke ?? INK;
    const sw = opts.sw ?? 1.25;
    const inner = opts.innerStroke ?? 'rgba(255,248,225,0.28)';
    const rim = opts.rim ?? null;
    const t = { x: cx, y: cy - ry - h };
    const r = { x: cx + rx, y: cy - h };
    const f = { x: cx, y: cy + ry - h };
    const l = { x: cx - rx, y: cy - h };
    const br = { x: cx + rx, y: cy };
    const bf = { x: cx, y: cy + ry };
    const bl = { x: cx - rx, y: cy };
    const poly = (pts) => pts.map((p) => `${r1(p.x)},${r1(p.y)}`).join(' ');
    return `
        <polygon points="${poly([l, f, bf, bl])}" fill="${leftFill}" stroke="${stroke}" stroke-width="${sw}" stroke-linejoin="round"/>
        <polygon points="${poly([r, f, bf, br])}" fill="${rightFill}" stroke="${stroke}" stroke-width="${sw}" stroke-linejoin="round"/>
        <polygon points="${poly([t, r, f, l])}" fill="${topFill}" stroke="${stroke}" stroke-width="${sw}" stroke-linejoin="round"/>
        <polyline points="${poly([l, f, r])}" fill="none" stroke="${inner}" stroke-width="0.75" stroke-linejoin="round"/>
        <line x1="${r1(f.x)}" y1="${r1(f.y)}" x2="${r1(bf.x)}" y2="${r1(bf.y)}" stroke="rgba(26,13,38,0.45)" stroke-width="0.75"/>
        ${rim ? `<polyline points="${poly([bl, l, t, r])}" fill="none" stroke="${rim}" stroke-width="0.9" stroke-linejoin="round"/>` : ''}
        ${opts.trim ? `<polyline points="${poly([l, f, r])}" fill="none" stroke="${opts.trim}" stroke-width="1.1" stroke-linejoin="round"/>` : ''}
    `;
}

function isoCylSvg(cx, cy, rx, h, topFill, sideGradId, opts = {}) {
    const ry = rx / 2;
    const stroke = opts.stroke ?? INK;
    const sw = opts.sw ?? 1.25;
    const body = `M ${r1(cx - rx)} ${r1(cy - h)} L ${r1(cx - rx)} ${r1(cy)} A ${r1(rx)} ${r1(ry)} 0 0 0 ${r1(cx + rx)} ${r1(cy)} L ${r1(cx + rx)} ${r1(cy - h)} Z`;
    return `
        <path d="${body}" fill="url(#${sideGradId})" stroke="${stroke}" stroke-width="${sw}" stroke-linejoin="round"/>
        <ellipse cx="${r1(cx)}" cy="${r1(cy - h)}" rx="${r1(rx)}" ry="${r1(ry)}" fill="${topFill}" stroke="${stroke}" stroke-width="${sw}"/>
        ${opts.trim ? `<ellipse cx="${r1(cx)}" cy="${r1(cy - h)}" rx="${r1(rx - 0.8)}" ry="${r1(ry - 0.4)}" fill="none" stroke="${opts.trim}" stroke-width="1.05"/>` : ''}
        ${opts.nwHi !== false ? `<path d="M ${r1(cx - rx + 1.5)} ${r1(cy - h)} A ${r1(rx - 1.5)} ${r1(ry - 0.75)} 0 0 1 ${r1(cx + rx * 0.25)} ${r1(cy - h - ry * 0.92)}" fill="none" stroke="rgba(255,248,225,0.45)" stroke-width="0.9"/>` : ''}
    `;
}

function baseAoEllipse(cx, cy, rx, alpha = 0.34) {
    return `<ellipse cx="${r1(cx)}" cy="${r1(cy)}" rx="${r1(rx)}" ry="${r1(rx / 2)}" fill="rgba(20,10,32,${alpha})"/>`;
}

function wrapSvg(drawW, drawH, defs, body) {
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${drawW} ${drawH}" width="${drawW * PIXEL_RATIO}" height="${drawH * PIXEL_RATIO}">
        <defs>
            <pattern id="woodGrain" width="8" height="8" patternUnits="userSpaceOnUse" patternTransform="skewY(26.565)">
                <line x1="0" y1="2" x2="8" y2="2" stroke="rgba(26,13,38,0.16)" stroke-width="0.6"/>
                <line x1="0" y1="6" x2="8" y2="6" stroke="rgba(255,232,190,0.12)" stroke-width="0.5"/>
            </pattern>
            <pattern id="feltBaize" width="4" height="4" patternUnits="userSpaceOnUse">
                <rect x="0" y="0" width="1" height="1" fill="rgba(255,255,255,0.06)"/>
                <rect x="2" y="2" width="1" height="1" fill="rgba(0,0,0,0.08)"/>
            </pattern>
            <pattern id="brushedMetal" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="skewY(-26.565)">
                <line x1="0" y1="1.5" x2="6" y2="1.5" stroke="rgba(255,255,255,0.08)" stroke-width="0.5"/>
                <line x1="0" y1="4.5" x2="6" y2="4.5" stroke="rgba(0,0,0,0.10)" stroke-width="0.5"/>
            </pattern>
            <linearGradient id="goldTrim" x1="0" y1="0" x2="1" y2="1">
                <stop offset="0%" stop-color="#fff3a8"/>
                <stop offset="50%" stop-color="#f5c430"/>
                <stop offset="100%" stop-color="#b88108"/>
            </linearGradient>
            <linearGradient id="woodSide" x1="0" y1="0" x2="1" y2="0">
                <stop offset="0%" stop-color="#8b4d29"/>
                <stop offset="48%" stop-color="#613117"/>
                <stop offset="100%" stop-color="#35190c"/>
            </linearGradient>
            <linearGradient id="marbleSide" x1="0" y1="0" x2="1" y2="0">
                <stop offset="0%" stop-color="#fbf9f4"/>
                <stop offset="52%" stop-color="#ded7c8"/>
                <stop offset="100%" stop-color="#9e9586"/>
            </linearGradient>
            <linearGradient id="slateSide" x1="0" y1="0" x2="1" y2="0">
                <stop offset="0%" stop-color="#4e446b"/>
                <stop offset="52%" stop-color="#2f2745"/>
                <stop offset="100%" stop-color="#191329"/>
            </linearGradient>
            <linearGradient id="steelSide" x1="0" y1="0" x2="1" y2="0">
                <stop offset="0%" stop-color="#47566e"/>
                <stop offset="50%" stop-color="#2a3447"/>
                <stop offset="100%" stop-color="#151b26"/>
            </linearGradient>
            ${defs}
        </defs>
        ${body}
    </svg>`;
}

// ---------------------------------------------------------------------------
// 30 Crafted 2:1 Isometric Hero Prop Templates (even integer drawW/drawH)
// ---------------------------------------------------------------------------
const SVG_PROPS = {
    dice_table: {
        drawW: 72,
        drawH: 58,
        groundOffsetY: 14,
        labelAnchorY: -52,
        svg: () =>
            wrapSvg(
                72,
                58,
                `<linearGradient id="crapsFelt" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#16b368"/><stop offset="100%" stop-color="#076438"/></linearGradient>`,
                `${baseAoEllipse(36, 47, 29, 0.36)}
                ${isoBoxSvg(36, 44, 24, 6, '#7d4423', '#5a2e16', '#33170b', { trim: 'url(#goldTrim)', sw: 1.4 })}
                ${isoCylSvg(36, 39, 15, 10, '#6a371b', 'woodSide', { sw: 1.2 })}
                ${isoBoxSvg(36, 30, 30, 8, '#7a3c1d', '#6e3418', '#3c1b0c', { trim: 'url(#goldTrim)', sw: 1.4, rim: 'rgba(255,243,190,0.55)' })}
                <polygon points="36,10 61,22 36,34 11,22" fill="url(#crapsFelt)" stroke="url(#goldTrim)" stroke-width="1.3" stroke-linejoin="round"/>
                <polygon points="36,10 61,22 36,34 11,22" fill="url(#feltBaize)"/>
                <polygon points="36,13.5 53,22 36,30.5 19,22" fill="none" stroke="rgba(255,243,170,0.5)" stroke-width="0.75" stroke-dasharray="2.5 1.5"/>
                <line x1="25" y1="16.5" x2="47" y2="27.5" stroke="rgba(255,243,170,0.35)" stroke-width="0.7"/>
                <line x1="47" y1="16.5" x2="25" y2="27.5" stroke="rgba(255,243,170,0.35)" stroke-width="0.7"/>
                <polygon points="36,4 42,7 42,11 36,8" fill="#fefefe" opacity="0.16"/>
                <rect x="28" y="19" width="4" height="4" rx="0.8" fill="#ffffff" stroke="${INK}" stroke-width="0.6"/>
                <circle cx="30" cy="21" r="0.6" fill="#dc2626"/>
                <rect x="38" y="21.5" width="4" height="4" rx="0.8" fill="#ffffff" stroke="${INK}" stroke-width="0.6"/>
                <circle cx="39.2" cy="22.7" r="0.45" fill="${INK}"/><circle cx="40.8" cy="24.3" r="0.45" fill="${INK}"/>
                <polygon points="36,22 66,22 66,30 36,45" fill="url(#woodGrain)" opacity="0.35"/>`
            )
    },

    roulette_table: {
        drawW: 72,
        drawH: 58,
        groundOffsetY: 14,
        labelAnchorY: -57,
        svg: () =>
            wrapSvg(
                72,
                58,
                `<radialGradient id="wheelWell" cx="45%" cy="40%" r="55%"><stop offset="0%" stop-color="#3a2a5e"/><stop offset="100%" stop-color="#140c24"/></radialGradient>`,
                `${baseAoEllipse(36, 47, 29, 0.36)}
                ${isoBoxSvg(36, 44, 24, 6, '#71381c', '#502410', '#2e1308', { trim: 'url(#goldTrim)', sw: 1.4 })}
                ${isoCylSvg(36, 39, 14, 10, '#5a2c16', 'woodSide', { sw: 1.2 })}
                ${isoCylSvg(36, 30, 30, 8, '#3f1e10', 'woodSide', { trim: 'url(#goldTrim)', sw: 1.4 })}
                <ellipse cx="36" cy="22" rx="25" ry="12.5" fill="url(#wheelWell)" stroke="url(#goldTrim)" stroke-width="1.2"/>
                <ellipse cx="36" cy="22" rx="21" ry="10.5" fill="none" stroke="#ff2e63" stroke-width="2.1" stroke-dasharray="3.5 3.5"/>
                <ellipse cx="36" cy="22" rx="18" ry="9" fill="none" stroke="#0f9f5b" stroke-width="1.1"/>
                <ellipse cx="36" cy="21" rx="7" ry="3.5" fill="url(#goldTrim)" stroke="${INK}" stroke-width="0.9"/>
                <line x1="36" y1="15" x2="36" y2="21" stroke="url(#goldTrim)" stroke-width="2.2" stroke-linecap="round"/>
                <circle cx="36" cy="14.5" r="2.2" fill="#fff3a8" stroke="${INK}" stroke-width="0.7"/>`
            )
    },

    blackjack_table: {
        drawW: 72,
        drawH: 58,
        groundOffsetY: 14,
        labelAnchorY: -52,
        svg: () =>
            wrapSvg(
                72,
                58,
                `<linearGradient id="bjFelt" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#1186c4"/><stop offset="100%" stop-color="#08446c"/></linearGradient>`,
                `${baseAoEllipse(36, 47, 29, 0.36)}
                ${isoBoxSvg(36, 44, 24, 6, '#33244a', '#241936', '#160e21', { trim: '#00e5ff', sw: 1.4 })}
                ${isoCylSvg(36, 39, 13, 10, '#2c1f40', 'slateSide', { sw: 1.2 })}
                ${isoCylSvg(36, 30, 31, 8, '#4e2615', 'woodSide', { trim: 'url(#goldTrim)', sw: 1.4 })}
                <ellipse cx="36" cy="22" rx="26.5" ry="13.25" fill="url(#bjFelt)" stroke="url(#goldTrim)" stroke-width="1.2"/>
                <ellipse cx="36" cy="22" rx="26" ry="13" fill="url(#feltBaize)"/>
                <path d="M 18 22 A 18 9 0 0 0 54 22" fill="none" stroke="rgba(255,235,150,0.65)" stroke-width="0.9" stroke-dasharray="3 2"/>
                <rect x="27" y="13.5" width="18" height="4.5" rx="1" fill="#1e293b" stroke="url(#goldTrim)" stroke-width="0.9"/>
                <rect x="29" y="14.5" width="3" height="2.5" fill="#ff2a85"/><rect x="33" y="14.5" width="3" height="2.5" fill="#00e5ff"/><rect x="37" y="14.5" width="3" height="2.5" fill="#ffd700"/><rect x="41" y="14.5" width="2.5" height="2.5" fill="#22c55e"/>
                <rect x="24" y="23.5" width="5" height="3.5" rx="0.5" fill="#ffffff" stroke="${INK}" stroke-width="0.5" transform="rotate(-14 26.5 25)"/>
                <rect x="42" y="24" width="5" height="3.5" rx="0.5" fill="#ffffff" stroke="${INK}" stroke-width="0.5" transform="rotate(12 44.5 25.5)"/>`
            )
    },

    slot_machine: {
        drawW: 50,
        drawH: 70,
        groundOffsetY: 10,
        glowAnchorY: -56,
        labelAnchorY: -66,
        svg: () =>
            wrapSvg(
                50,
                70,
                `<linearGradient id="slotBody" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#6b2bb5"/><stop offset="100%" stop-color="#2c104d"/></linearGradient>
                 <linearGradient id="slotScreen" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="#1d133d"/><stop offset="100%" stop-color="#090616"/></linearGradient>`,
                `${baseAoEllipse(24, 62, 18, 0.34)}
                ${isoBoxSvg(24, 59, 16, 15, '#4b1f7d', 'url(#slotBody)', '#200c38', { trim: 'url(#goldTrim)', sw: 1.4 })}
                ${isoBoxSvg(24, 44, 15, 22, '#ff2a85', 'url(#slotBody)', '#240d3f', { trim: 'url(#goldTrim)', sw: 1.4, rim: 'rgba(255,245,200,0.5)' })}
                ${isoBoxSvg(24, 22, 13, 8, '#fde047', '#eab308', '#a16207', { trim: '#fff7cc', sw: 1.25 })}
                <rect x="13" y="24" width="20" height="12" rx="1.8" fill="#090616" stroke="url(#goldTrim)" stroke-width="1.1"/>
                <rect x="14.5" y="25.5" width="17" height="9" rx="1" fill="url(#slotScreen)"/>
                <rect x="15.5" y="26.5" width="4.4" height="7" rx="0.6" fill="#fffdf5"/>
                <rect x="20.8" y="26.5" width="4.4" height="7" rx="0.6" fill="#fffdf5"/>
                <rect x="26.1" y="26.5" width="4.4" height="7" rx="0.6" fill="#fffdf5"/>
                <circle cx="17.7" cy="30" r="1.4" fill="#ff2a85"/><circle cx="23" cy="30" r="1.4" fill="#f59e0b"/><circle cx="28.3" cy="30" r="1.4" fill="#00e5ff"/>
                <rect x="14.5" y="25.5" width="17" height="3.2" fill="rgba(255,255,255,0.12)"/>
                <rect x="13.5" y="42" width="19" height="4.5" rx="0.8" fill="url(#goldTrim)" stroke="${INK}" stroke-width="0.9"/>
                <rect x="15.5" y="49" width="14" height="4.5" rx="0.8" fill="#0a0614" stroke="#a16207" stroke-width="0.8"/>
                <path d="M 38 40 L 43 24" stroke="url(#goldTrim)" stroke-width="2.4" stroke-linecap="round"/>
                <circle cx="43.5" cy="21" r="3.4" fill="#ff2255" stroke="${INK}" stroke-width="1.1"/>
                <circle cx="42.4" cy="19.8" r="1.1" fill="#ffc2d1"/>`
            )
    },

    crash_launchpad: {
        drawW: 70,
        drawH: 56,
        groundOffsetY: 15,
        labelAnchorY: -70,
        svg: () =>
            wrapSvg(
                70,
                56,
                `<linearGradient id="padGlow" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#3b2f61"/><stop offset="100%" stop-color="#171129"/></linearGradient>`,
                `${baseAoEllipse(35, 45, 29, 0.36)}
                ${isoBoxSvg(35, 42, 29, 8, 'url(#padGlow)', '#221a3b', '#120c21', { trim: '#00e5ff', sw: 1.4, rim: 'rgba(200,248,255,0.5)' })}
                <polygon points="35,20 60,32.5 35,45 10,32.5" fill="url(#brushedMetal)" opacity="0.45"/>
                ${isoCylSvg(35, 34, 21, 7, '#2d244a', 'steelSide', { trim: '#ff2a6d', sw: 1.3 })}
                <ellipse cx="35" cy="27" rx="16" ry="8" fill="#161028" stroke="#ffd700" stroke-width="1.2" stroke-dasharray="4 3"/>
                <ellipse cx="35" cy="27" rx="10" ry="5" fill="#0d091a" stroke="#00e5ff" stroke-width="1.1"/>
                <ellipse cx="35" cy="27" rx="4.5" ry="2.25" fill="#00e5ff" opacity="0.45"/>
                ${isoBoxSvg(18, 36, 6, 13, '#00e5ff', '#1c2a48', '#10182b', { trim: '#ffd700', sw: 1.1 })}
                <circle cx="18" cy="21" r="1.4" fill="#ff2a6d"/>`
            )
    },

    mines_table: {
        drawW: 62,
        drawH: 54,
        groundOffsetY: 13,
        labelAnchorY: -54,
        svg: () =>
            wrapSvg(
                62,
                54,
                `<linearGradient id="minesTop" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#19455e"/><stop offset="100%" stop-color="#0b2030"/></linearGradient>`,
                `${baseAoEllipse(31, 44, 25, 0.35)}
                ${isoBoxSvg(31, 41, 20, 6, '#1f334a', '#152436', '#0d1622', { trim: '#00ff88', sw: 1.35 })}
                ${isoCylSvg(31, 35, 12, 8, '#1e324a', 'steelSide', { sw: 1.15 })}
                ${isoBoxSvg(31, 27, 25, 6, 'url(#minesTop)', '#18364d', '#0d2030', { trim: '#00ff88', sw: 1.4, rim: 'rgba(180,255,220,0.45)' })}
                ${[-1, 0, 1]
                    .map((v) =>
                        [-1, 0, 1]
                            .map((u) => {
                                const cx = 31 + (u - v) * 6.5;
                                const cy = 21 + (u + v) * 3.25;
                                const isBomb = u === 0 && v === 0;
                                const isGem = (u === 1 && v === -1) || (u === -1 && v === 1);
                                const col = isBomb ? '#ff3366' : isGem ? '#ffd700' : '#00ffaa';
                                return `<polygon points="${r1(cx)},${r1(cy - 2.3)} ${r1(cx + 4.6)},${r1(cy)} ${r1(cx)},${r1(cy + 2.3)} ${r1(cx - 4.6)},${r1(cy)}" fill="${col}" stroke="${INK}" stroke-width="0.6" opacity="0.92"/>`;
                            })
                            .join('')
                    )
                    .join('')}`
            )
    },

    arcade_cabinet_1: {
        drawW: 48,
        drawH: 82,
        groundOffsetY: 12,
        glowAnchorY: -50,
        labelAnchorY: -78,
        svg: () => buildArcadeCabSvg('#00e5ff', '#ff00aa', '#331566', '#1b0b38')
    },
    arcade_cabinet_2: {
        drawW: 48,
        drawH: 82,
        groundOffsetY: 12,
        glowAnchorY: -50,
        labelAnchorY: -78,
        svg: () => buildArcadeCabSvg('#00ff88', '#ffd700', '#18423a', '#0c241f')
    },
    arcade_cabinet_3: {
        drawW: 48,
        drawH: 82,
        groundOffsetY: 12,
        glowAnchorY: -50,
        labelAnchorY: -78,
        svg: () => buildArcadeCabSvg('#ffd700', '#ff6b00', '#4f260d', '#2b1306')
    },

    dj_booth: {
        drawW: 132,
        drawH: 94,
        groundOffsetY: 22,
        glowAnchorY: -64,
        labelAnchorY: -74,
        svg: () =>
            wrapSvg(
                132,
                94,
                `<linearGradient id="djDeckTop" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#2c2459"/><stop offset="100%" stop-color="#14102b"/></linearGradient>
                 <linearGradient id="trussBar" x1="0" y1="0" x2="1" y2="0"><stop offset="0%" stop-color="#00e5ff"/><stop offset="50%" stop-color="#d946ef"/><stop offset="100%" stop-color="#ff2a85"/></linearGradient>`,
                `${baseAoEllipse(66, 76, 56, 0.38)}
                ${isoBoxSvg(66, 72, 54, 22, 'url(#djDeckTop)', '#1a1438', '#0e0a22', { trim: '#00e5ff', sw: 1.5, rim: 'rgba(200,250,255,0.5)' })}
                <polygon points="12,50 66,77 66,99 12,72" fill="url(#brushedMetal)" opacity="0.22"/>
                <rect x="26" y="61" width="80" height="10" rx="1.5" fill="#090616" stroke="#334155" stroke-width="0.9" opacity="0.9"/>
                ${[-30, -20, -10, 0, 10, 20, 30]
                    .map((dx, idx) => `<rect x="${66 + dx - 3}" y="${63 + (idx % 3)}" width="6" height="${7 - (idx % 3)}" rx="0.6" fill="${idx % 2 === 0 ? '#00e5ff' : '#ff2a85'}"/>`)
                    .join('')}
                <ellipse cx="44" cy="48" rx="13" ry="6.5" fill="#0b0b16" stroke="#00e5ff" stroke-width="1.1"/>
                <ellipse cx="44" cy="48" rx="8.5" ry="4.25" fill="none" stroke="rgba(255,255,255,0.22)" stroke-width="0.6"/>
                <ellipse cx="44" cy="48" rx="4" ry="2" fill="#00e5ff"/>
                <ellipse cx="88" cy="48" rx="13" ry="6.5" fill="#0b0b16" stroke="#ff2a85" stroke-width="1.1"/>
                <ellipse cx="88" cy="48" rx="8.5" ry="4.25" fill="none" stroke="rgba(255,255,255,0.22)" stroke-width="0.6"/>
                <ellipse cx="88" cy="48" rx="4" ry="2" fill="#ff2a85"/>
                <rect x="58" y="42" width="16" height="11" rx="1.2" fill="#334155" stroke="${INK}" stroke-width="1"/>
                <rect x="61" y="44" width="10" height="4" rx="0.5" fill="#ffd700"/>
                <circle cx="62" cy="50" r="1.1" fill="#00e5ff"/><circle cx="66" cy="50" r="1.1" fill="#ff2a85"/><circle cx="70" cy="50" r="1.1" fill="#00ff88"/>
                <rect x="18" y="12" width="5.5" height="46" rx="1" fill="url(#steelSide)" stroke="${INK}" stroke-width="1.1"/>
                <rect x="108.5" y="12" width="5.5" height="46" rx="1" fill="url(#steelSide)" stroke="${INK}" stroke-width="1.1"/>
                <rect x="15" y="9" width="102" height="5.5" rx="1.5" fill="url(#trussBar)" stroke="${INK}" stroke-width="1.2"/>
                <rect x="24" y="15" width="84" height="3.2" rx="1" fill="#ff00aa" stroke="${INK}" stroke-width="0.7"/>
                <circle cx="38" cy="18.5" r="2.6" fill="#e0faff" stroke="${INK}" stroke-width="0.7"/>
                <circle cx="66" cy="18.5" r="2.6" fill="#fff0fa" stroke="${INK}" stroke-width="0.7"/>
                <circle cx="94" cy="18.5" r="2.6" fill="#e0faff" stroke="${INK}" stroke-width="0.7"/>`
            )
    },

    club_speaker: {
        drawW: 40,
        drawH: 78,
        groundOffsetY: 10,
        svg: () =>
            wrapSvg(
                40,
                78,
                `<radialGradient id="coneCyan" cx="40%" cy="40%" r="55%"><stop offset="0%" stop-color="#00e5ff"/><stop offset="65%" stop-color="#0b1826"/><stop offset="100%" stop-color="#020308"/></radialGradient>
                 <radialGradient id="coneMag" cx="40%" cy="40%" r="55%"><stop offset="0%" stop-color="#ff2a85"/><stop offset="65%" stop-color="#22091b"/><stop offset="100%" stop-color="#020308"/></radialGradient>`,
                `${baseAoEllipse(20, 70, 15, 0.34)}
                ${isoBoxSvg(20, 68, 15, 52, '#342c52', '#221c38', '#120e21', { trim: '#00e5ff', sw: 1.4, rim: 'rgba(200,248,255,0.45)' })}
                <g transform="translate(12.5,31) skewY(26.565)">
                    <circle cx="0" cy="0" r="6.2" fill="#090712" stroke="#475569" stroke-width="1"/>
                    <circle cx="0" cy="0" r="4.6" fill="url(#coneCyan)"/>
                    <circle cx="0" cy="0" r="1.8" fill="#0b1220" stroke="#00e5ff" stroke-width="0.7"/>
                </g>
                <g transform="translate(12.5,51) skewY(26.565)">
                    <circle cx="0" cy="0" r="6.6" fill="#090712" stroke="#475569" stroke-width="1"/>
                    <circle cx="0" cy="0" r="5" fill="url(#coneMag)"/>
                    <circle cx="0" cy="0" r="2" fill="#1c0816" stroke="#ff2a85" stroke-width="0.7"/>
                </g>`
            )
    },

    bar_counter: {
        drawW: 74,
        drawH: 60,
        groundOffsetY: 14,
        svg: () =>
            wrapSvg(
                74,
                60,
                `<linearGradient id="barGlass" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#5ff2ff"/><stop offset="55%" stop-color="#14a8c4"/><stop offset="100%" stop-color="#0b677a"/></linearGradient>`,
                `${baseAoEllipse(37, 48, 31, 0.35)}
                ${isoBoxSvg(37, 45, 30, 18, '#3b153c', '#691840', '#3d0c24', { trim: '#00e5ff', sw: 1.4 })}
                ${isoBoxSvg(37, 27, 32, 4, 'url(#barGlass)', '#108ca3', '#095968', { trim: '#b8faff', sw: 1.35, rim: 'rgba(255,255,255,0.65)' })}
                <g stroke="${INK}" stroke-width="0.85">
                    <rect x="20" y="13" width="4.5" height="10" rx="1.2" fill="#ff2a85"/><rect x="21.2" y="9.5" width="2.1" height="4" fill="#ff8ec1"/>
                    <rect x="27" y="11" width="4.8" height="12" rx="1.2" fill="#00ff88"/><rect x="28.3" y="7.5" width="2.2" height="4" fill="#b3ffda"/>
                    <rect x="35" y="13.5" width="4.5" height="9.5" rx="1.2" fill="#ffd700"/><rect x="36.2" y="10" width="2.1" height="4" fill="#fff3b0"/>
                    <rect x="42" y="12" width="4.8" height="11" rx="1.2" fill="#b388ff"/><rect x="43.3" y="8.5" width="2.2" height="4" fill="#e2d1ff"/>
                </g>
                <polygon points="50,18 54,18 52,22" fill="#e0faff" opacity="0.85" stroke="${INK}" stroke-width="0.6"/>`
            )
    },

    stool_bar: {
        drawW: 22,
        drawH: 30,
        groundOffsetY: 5,
        svg: () =>
            wrapSvg(
                22,
                30,
                ``,
                `${baseAoEllipse(11, 25, 7, 0.32)}
                <ellipse cx="11" cy="24" rx="6.5" ry="3.25" fill="#64748b" stroke="${INK}" stroke-width="1"/>
                <rect x="9.6" y="10" width="2.8" height="14" fill="#94a3b8" stroke="${INK}" stroke-width="0.9"/>
                ${isoCylSvg(11, 12, 6.5, 4, '#ff2a85', 'woodSide', { trim: '#ffd700', sw: 1.1 })}`
            )
    },

    sofa_vip_ne: { drawW: 66, drawH: 54, groundOffsetY: 14, svg: () => buildVipSofaSvg(false, false) },
    sofa_vip_se: { drawW: 66, drawH: 54, groundOffsetY: 14, svg: () => buildVipSofaSvg(true, false) },
    sofa_long_ne: { drawW: 86, drawH: 60, groundOffsetY: 14, svg: () => buildVipSofaSvg(false, true) },

    vip_pillar: {
        drawW: 38,
        drawH: 96,
        groundOffsetY: 8,
        svg: () =>
            wrapSvg(
                38,
                96,
                ``,
                `${baseAoEllipse(19, 87, 13, 0.34)}
                ${isoBoxSvg(19, 84, 13, 7, 'url(#goldTrim)', '#c99a00', '#8a6800', { sw: 1.3 })}
                ${isoCylSvg(19, 77, 9, 58, '#4a3d6e', 'slateSide', { trim: 'url(#goldTrim)', sw: 1.25 })}
                ${isoBoxSvg(19, 19, 13, 7, '#fff1a8', 'url(#goldTrim)', '#997300', { sw: 1.3 })}`
            )
    },

    fountain_round: {
        drawW: 128,
        drawH: 94,
        groundOffsetY: 31,
        glowAnchorY: -49,
        svg: () =>
            wrapSvg(
                128,
                94,
                `<radialGradient id="waterPool" cx="46%" cy="42%" r="55%"><stop offset="0%" stop-color="#6ce8ff"/><stop offset="55%" stop-color="#0eaad9"/><stop offset="100%" stop-color="#06608c"/></radialGradient>`,
                `${baseAoEllipse(64, 67, 57, 0.35)}
                ${isoCylSvg(64, 62, 54, 16, '#ebe6dc', 'marbleSide', { trim: '#f8f6f0', sw: 1.5 })}
                <ellipse cx="64" cy="46" rx="46" ry="23" fill="url(#waterPool)" stroke="#e5dfd3" stroke-width="1.3"/>
                <ellipse cx="64" cy="46" rx="34" ry="17" fill="none" stroke="rgba(220,252,255,0.45)" stroke-width="1.1"/>
                <ellipse cx="64" cy="46" rx="22" ry="11" fill="none" stroke="rgba(220,252,255,0.35)" stroke-width="0.9"/>
                ${isoCylSvg(64, 47, 13, 22, '#f5f2eb', 'marbleSide', { trim: 'url(#goldTrim)', sw: 1.3 })}
                ${isoCylSvg(64, 25, 22, 6, 'url(#waterPool)', 'marbleSide', { trim: '#f5f2eb', sw: 1.3 })}
                <ellipse cx="64" cy="19" rx="18" ry="9" fill="url(#waterPool)" opacity="0.9"/>
                ${isoCylSvg(64, 19, 7, 10, '#ffd700', 'marbleSide', { trim: '#fff3b0', sw: 1.15 })}
                <ellipse cx="64" cy="8.5" rx="4.5" ry="2.25" fill="#fff7cc" stroke="${INK}" stroke-width="0.7"/>`
            )
    },

    street_lamp_casino: {
        drawW: 44,
        drawH: 98,
        groundOffsetY: 6,
        glowAnchorY: -82,
        svg: () =>
            wrapSvg(
                44,
                98,
                `<radialGradient id="lampBulb" cx="40%" cy="35%" r="60%"><stop offset="0%" stop-color="#ffffff"/><stop offset="55%" stop-color="#fff2a6"/><stop offset="100%" stop-color="#f59e0b"/></radialGradient>`,
                `${baseAoEllipse(22, 90, 11, 0.34)}
                ${isoBoxSvg(22, 88, 10, 7, '#475569', '#2b3446', '#151b26', { trim: 'url(#goldTrim)', sw: 1.25 })}
                <rect x="19.2" y="22" width="5.6" height="60" rx="1" fill="url(#steelSide)" stroke="${INK}" stroke-width="1.15"/>
                <rect x="20.4" y="23" width="1.2" height="58" fill="rgba(255,255,255,0.25)"/>
                <rect x="7" y="20" width="30" height="3.2" rx="1" fill="url(#goldTrim)" stroke="${INK}" stroke-width="0.95"/>
                <circle cx="9.5" cy="14" r="6.2" fill="url(#lampBulb)" stroke="${INK}" stroke-width="1.15"/>
                <circle cx="34.5" cy="14" r="6.2" fill="url(#lampBulb)" stroke="${INK}" stroke-width="1.15"/>
                <circle cx="7.5" cy="12" r="1.8" fill="#ffffff" opacity="0.85"/>
                <circle cx="32.5" cy="12" r="1.8" fill="#ffffff" opacity="0.85"/>`
            )
    },

    lantern_sakura: {
        drawW: 36,
        drawH: 88,
        groundOffsetY: 6,
        glowAnchorY: -56,
        svg: () =>
            wrapSvg(
                36,
                88,
                `<radialGradient id="lanternGlow" cx="50%" cy="50%" r="55%"><stop offset="0%" stop-color="#fff8d6"/><stop offset="65%" stop-color="#ffca28"/><stop offset="100%" stop-color="#f59e0b"/></radialGradient>`,
                `${baseAoEllipse(18, 81, 10, 0.34)}
                ${isoBoxSvg(18, 79, 9, 6, '#9ca3af', '#78716c', '#57534e', { sw: 1.2 })}
                <rect x="15.2" y="34" width="5.6" height="40" fill="#78716c" stroke="${INK}" stroke-width="1.15"/>
                <rect x="16.2" y="35" width="1.4" height="38" fill="#a8a29e" opacity="0.65"/>
                ${isoBoxSvg(18, 34, 9, 13, 'url(#lanternGlow)', '#ffca28', '#f59e0b', { sw: 1.2 })}
                ${isoBoxSvg(18, 21, 14, 5, '#6b7280', '#4b5563', '#292524', { sw: 1.25, rim: 'rgba(255,248,225,0.4)' })}
                ${isoBoxSvg(18, 15, 7, 4, '#9ca3af', '#57534e', '#292524', { sw: 1.1 })}`
            )
    },

    sakura_duel_table: {
        drawW: 72,
        drawH: 56,
        groundOffsetY: 14,
        glowAnchorY: -38,
        labelAnchorY: -56,
        svg: () =>
            wrapSvg(
                72,
                56,
                `<linearGradient id="lacquerTop" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#d62839"/><stop offset="100%" stop-color="#750f19"/></linearGradient>`,
                `${baseAoEllipse(36, 45, 29, 0.35)}
                ${isoBoxSvg(36, 42, 26, 6, '#4a1218', '#2d090d', '#1a0507', { trim: 'url(#goldTrim)', sw: 1.4 })}
                ${isoCylSvg(36, 36, 17, 8, '#6e1922', 'woodSide', { sw: 1.15 })}
                ${isoBoxSvg(36, 28, 29, 6, 'url(#lacquerTop)', '#8c1722', '#4f0c13', { trim: 'url(#goldTrim)', sw: 1.4, rim: 'rgba(255,240,210,0.55)' })}
                <polygon points="36,10 60,22 36,34 12,22" fill="url(#woodGrain)" opacity="0.22"/>
                <line x1="22" y1="18" x2="50" y2="26" stroke="#e2e8f0" stroke-width="2" stroke-linecap="round"/>
                <line x1="50" y1="18" x2="22" y2="26" stroke="#cbd5e1" stroke-width="2" stroke-linecap="round"/>
                <circle cx="36" cy="22" r="3" fill="url(#goldTrim)" stroke="${INK}" stroke-width="0.7"/>
                <rect x="15" y="13" width="5.5" height="7" rx="1.6" fill="#ffe082" stroke="${INK}" stroke-width="0.9"/>
                <rect x="51.5" y="13" width="5.5" height="7" rx="1.6" fill="#ff80ab" stroke="${INK}" stroke-width="0.9"/>`
            )
    },

    shrine_torii: {
        drawW: 104,
        drawH: 94,
        groundOffsetY: 10,
        glowAnchorY: -66,
        labelAnchorY: -87,
        svg: () =>
            wrapSvg(
                104,
                94,
                `<linearGradient id="toriiRed" x1="0" y1="0" x2="1" y2="0"><stop offset="0%" stop-color="#f87171"/><stop offset="45%" stop-color="#dc2626"/><stop offset="100%" stop-color="#881337"/></linearGradient>
                 <linearGradient id="toriiRoof" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="#475569"/><stop offset="100%" stop-color="#1e293b"/></linearGradient>`,
                `${baseAoEllipse(26, 84, 10, 0.35)}${baseAoEllipse(78, 84, 10, 0.35)}
                ${isoBoxSvg(26, 82, 8, 8, '#6b7280', '#44403c', '#292524', { sw: 1.25 })}
                ${isoBoxSvg(78, 82, 8, 8, '#6b7280', '#44403c', '#292524', { sw: 1.25 })}
                <rect x="22.5" y="21" width="7.2" height="56" fill="url(#toriiRed)" stroke="${INK}" stroke-width="1.35"/>
                <rect x="74.3" y="21" width="7.2" height="56" fill="url(#toriiRed)" stroke="${INK}" stroke-width="1.35"/>
                <rect x="14" y="34" width="76" height="6.2" rx="1" fill="url(#toriiRed)" stroke="${INK}" stroke-width="1.35"/>
                <path d="M 8 18 Q 52 24 96 18 L 94 25 Q 52 30 10 25 Z" fill="#b91c1c" stroke="${INK}" stroke-width="1.4" stroke-linejoin="round"/>
                <path d="M 4 11 Q 52 19 100 11 L 97 18 Q 52 25 7 18 Z" fill="url(#toriiRoof)" stroke="${INK}" stroke-width="1.45" stroke-linejoin="round"/>
                <path d="M 7 12.2 Q 52 19.6 97 12.2" fill="none" stroke="rgba(255,255,255,0.32)" stroke-width="1"/>
                <rect x="44" y="22" width="16" height="14" rx="1.5" fill="#1e1b2e" stroke="url(#goldTrim)" stroke-width="1.4"/>
                <rect x="47" y="25" width="10" height="8" rx="0.8" fill="url(#goldTrim)"/>`
            )
    },

    museum_pedestal: {
        drawW: 64,
        drawH: 60,
        groundOffsetY: 14,
        labelAnchorY: -96,
        svg: () =>
            wrapSvg(
                64,
                60,
                `<linearGradient id="pedTop" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#ffffff"/><stop offset="100%" stop-color="#e5dfd2"/></linearGradient>`,
                `${baseAoEllipse(32, 48, 25, 0.32)}
                ${isoBoxSvg(32, 45, 22, 8, '#f0ece3', '#d4cdc0', '#a69e90', { trim: 'url(#goldTrim)', sw: 1.35 })}
                ${isoBoxSvg(32, 37, 17, 17, 'url(#pedTop)', '#e2dcd0', '#b5ada0', { trim: 'url(#goldTrim)', sw: 1.35, rim: 'rgba(255,255,255,0.75)' })}
                <rect x="6" y="34" width="3" height="13" rx="0.8" fill="url(#goldTrim)" stroke="${INK}" stroke-width="0.9"/>
                <circle cx="7.5" cy="33" r="2.2" fill="#fff3b0" stroke="${INK}" stroke-width="0.75"/>
                <rect x="55" y="34" width="3" height="13" rx="0.8" fill="url(#goldTrim)" stroke="${INK}" stroke-width="0.9"/>
                <circle cx="56.5" cy="33" r="2.2" fill="#fff3b0" stroke="${INK}" stroke-width="0.75"/>
                <path d="M 9 36.5 Q 32 45 55 36.5" fill="none" stroke="#c81e3b" stroke-width="2.4" stroke-linecap="round"/>
                <path d="M 9 36.5 Q 32 45 55 36.5" fill="none" stroke="#ff5c77" stroke-width="0.8" stroke-linecap="round"/>`
            )
    },

    museum_column: {
        drawW: 36,
        drawH: 100,
        groundOffsetY: 8,
        svg: () =>
            wrapSvg(
                36,
                100,
                ``,
                `${baseAoEllipse(18, 92, 13, 0.34)}
                ${isoBoxSvg(18, 89, 13, 7, '#f7f5f0', '#dad4c8', '#a69f92', { trim: 'url(#goldTrim)', sw: 1.3 })}
                ${isoCylSvg(18, 82, 9.5, 62, '#fbf9f4', 'marbleSide', { trim: 'url(#goldTrim)', sw: 1.25 })}
                <line x1="13" y1="22" x2="13" y2="82" stroke="rgba(120,110,95,0.28)" stroke-width="0.9"/>
                <line x1="18" y1="23" x2="18" y2="83" stroke="rgba(120,110,95,0.22)" stroke-width="0.9"/>
                <line x1="23" y1="22" x2="23" y2="82" stroke="rgba(120,110,95,0.32)" stroke-width="0.9"/>
                ${isoBoxSvg(18, 20, 13, 7, '#ffffff', '#e5dfd2', '#b0a99c', { trim: 'url(#goldTrim)', sw: 1.3 })}`
            )
    },

    tree_sakura_1: { drawW: 76, drawH: 98, groundOffsetY: 8, svg: () => buildTreeSvg('sakura', 0, 76, 98) },
    tree_sakura_2: { drawW: 76, drawH: 98, groundOffsetY: 8, svg: () => buildTreeSvg('sakura', 1, 76, 98) },
    tree_pine_tall: { drawW: 68, drawH: 104, groundOffsetY: 7, svg: () => buildTreeSvg('pine', 0, 68, 104) },
    tree_pine_round: { drawW: 68, drawH: 94, groundOffsetY: 7, svg: () => buildTreeSvg('pine', 1, 68, 94) },
    tree_palm_1: { drawW: 84, drawH: 100, groundOffsetY: 6, svg: () => buildTreeSvg('palm', 0, 84, 100) },
    tree_palm_2: { drawW: 84, drawH: 100, groundOffsetY: 6, svg: () => buildTreeSvg('palm', 1, 84, 100) }
};

function buildArcadeCabSvg(accentHex, secHex, bodyMid, bodyDark) {
    return wrapSvg(
        48,
        82,
        `<linearGradient id="cabCrt" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#173866"/><stop offset="55%" stop-color="#0b1530"/><stop offset="100%" stop-color="#050814"/></linearGradient>
         <linearGradient id="cabMarq" x1="0" y1="0" x2="1" y2="0"><stop offset="0%" stop-color="${accentHex}"/><stop offset="50%" stop-color="#ffffff"/><stop offset="100%" stop-color="${secHex}"/></linearGradient>`,
        `${baseAoEllipse(24, 71, 18, 0.36)}
        ${isoBoxSvg(24, 68, 17, 26, bodyMid, bodyMid, bodyDark, { trim: accentHex, sw: 1.4 })}
        ${isoBoxSvg(24, 42, 16, 26, bodyMid, bodyMid, bodyDark, { trim: secHex, sw: 1.4, rim: 'rgba(255,255,255,0.45)' })}
        <rect x="11" y="16" width="24" height="7" rx="1.2" fill="url(#cabMarq)" stroke="${INK}" stroke-width="1.15"/>
        <rect x="12" y="26" width="22" height="16" rx="1.8" fill="#070a18" stroke="${accentHex}" stroke-width="1.1"/>
        <rect x="13.5" y="27.5" width="19" height="13" rx="1" fill="url(#cabCrt)"/>
        <line x1="14" y1="30.5" x2="32" y2="30.5" stroke="rgba(255,255,255,0.08)" stroke-width="0.7"/>
        <line x1="14" y1="33.5" x2="32" y2="33.5" stroke="rgba(255,255,255,0.08)" stroke-width="0.7"/>
        <line x1="14" y1="36.5" x2="32" y2="36.5" stroke="rgba(255,255,255,0.08)" stroke-width="0.7"/>
        <polygon points="14,28 24,28 16,38 14,38" fill="rgba(255,255,255,0.12)"/>
        <rect x="11" y="43" width="26" height="6" rx="1.2" fill="#1e293b" stroke="${INK}" stroke-width="1.1"/>
        <line x1="16.5" y1="44.5" x2="16.5" y2="41.2" stroke="#e2e8f0" stroke-width="1.3" stroke-linecap="round"/>
        <circle cx="16.5" cy="40.5" r="2.2" fill="#ff3366" stroke="${INK}" stroke-width="0.6"/>
        <circle cx="24" cy="46" r="1.7" fill="#ffd700" stroke="${INK}" stroke-width="0.5"/>
        <circle cx="29" cy="45.2" r="1.7" fill="#00ff88" stroke="${INK}" stroke-width="0.5"/>
        <circle cx="33.5" cy="46.5" r="1.5" fill="${accentHex}" stroke="${INK}" stroke-width="0.5"/>
        <rect x="16" y="54" width="12" height="11" rx="1" fill="#090714" stroke="#334155" stroke-width="0.9"/>
        <rect x="18" y="56.5" width="3" height="4" rx="0.5" fill="#f97316"/>
        <rect x="23" y="56.5" width="3" height="4" rx="0.5" fill="#f97316"/>`
    );
}

function buildVipSofaSvg(flip, long) {
    const w = long ? 86 : 66;
    const h = long ? 60 : 54;
    const cx = w / 2;
    const cy = h - 16;
    const rx = long ? 34 : 25;
    const backDx = flip ? 5 : -5;
    return wrapSvg(
        w,
        h,
        `<linearGradient id="velvetTop" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#e11d64"/><stop offset="100%" stop-color="#8a123e"/></linearGradient>`,
        `${baseAoEllipse(cx, cy + 4, rx + 2, 0.34)}
        ${isoBoxSvg(cx, cy, rx, 9, 'url(#velvetTop)', '#881337', '#520b24', { trim: 'url(#goldTrim)', sw: 1.4, rim: 'rgba(255,220,235,0.45)' })}
        ${isoBoxSvg(cx + backDx, cy - 10, rx - 6, 15, '#c81e58', '#961542', '#5c0c28', { trim: 'url(#goldTrim)', sw: 1.35, rim: 'rgba(255,230,240,0.5)' })}
        <line x1="${r1(cx + backDx)}" y1="${r1(cy - 22)}" x2="${r1(cx + backDx)}" y2="${r1(cy - 10)}" stroke="rgba(26,13,38,0.28)" stroke-width="0.9"/>`
    );
}

function buildTreeSvg(kind, variant, w, h) {
    const cx = w / 2;
    if (kind === 'sakura') {
        const lean = variant ? 3 : -3;
        return wrapSvg(
            w,
            h,
            `<radialGradient id="sakA" cx="38%" cy="32%" r="62%"><stop offset="0%" stop-color="#ffe6f2"/><stop offset="65%" stop-color="${variant ? '#ff8cc0' : '#ff9ecd'}"/><stop offset="100%" stop-color="#cc4987"/></radialGradient>
             <radialGradient id="sakB" cx="40%" cy="35%" r="62%"><stop offset="0%" stop-color="#ffcae2"/><stop offset="70%" stop-color="#e65fa0"/><stop offset="100%" stop-color="#a8326d"/></radialGradient>`,
            `${baseAoEllipse(cx, h - 9, 22, 0.34)}
            <path d="M ${cx - 5.5} ${h - 10} Q ${cx - 3 + lean * 0.3} ${h - 32} ${cx - 4 + lean} ${h - 50} L ${cx + 5 + lean} ${h - 50} Q ${cx + 3 + lean * 0.3} ${h - 30} ${cx + 6} ${h - 10} Z" fill="url(#woodSide)" stroke="${INK}" stroke-width="1.4" stroke-linejoin="round"/>
            <g stroke="${INK}" stroke-width="1.35" stroke-linejoin="round">
                <ellipse cx="${cx - 16}" cy="${h - 49}" rx="17" ry="13" fill="url(#sakB)"/>
                <ellipse cx="${cx + 15}" cy="${h - 47}" rx="17" ry="13" fill="url(#sakB)"/>
                <ellipse cx="${cx}" cy="${h - 62}" rx="25" ry="19" fill="url(#sakA)"/>
                <ellipse cx="${cx - 8}" cy="${h - 68}" rx="16" ry="11" fill="#ffe6f2" stroke="none" opacity="0.68"/>
                <ellipse cx="${cx + 11}" cy="${h - 56}" rx="12" ry="8" fill="#ffb8da" stroke="none" opacity="0.5"/>
            </g>
            ${Array.from({ length: 10 }, (_, i) => {
                const px = cx - 20 + ((i * 19 + variant * 7) % 40);
                const py = h - 74 + ((i * 13 + variant * 5) % 24);
                return `<circle cx="${px}" cy="${py}" r="1.4" fill="#fff5fa" opacity="0.9"/>`;
            }).join('')}`
        );
    }

    if (kind === 'pine') {
        const tiers = variant ? 3 : 4;
        const baseY = h - 10;
        const tierSvgs = Array.from({ length: tiers }, (_, t) => {
            const half = 27 - t * 5.2;
            const ty = baseY - 14 - t * (variant ? 19 : 16);
            const tipY = ty - (variant ? 29 : 25);
            return `<g stroke="${INK}" stroke-width="1.35" stroke-linejoin="round">
                <polygon points="${cx},${tipY} ${cx + half},${ty} ${cx},${ty + 5} ${cx - half},${ty}" fill="url(#pineGrad)"/>
                <polygon points="${cx},${tipY} ${cx},${ty + 5} ${cx - half},${ty}" fill="#48b88a" stroke="none" opacity="0.28"/>
            </g>`;
        }).join('');
        return wrapSvg(
            w,
            h,
            `<linearGradient id="pineGrad" x1="0" y1="0" x2="1" y2="0"><stop offset="0%" stop-color="#3da37b"/><stop offset="52%" stop-color="#22694f"/><stop offset="100%" stop-color="#113b2c"/></linearGradient>`,
            `${baseAoEllipse(cx, baseY + 1, 20, 0.34)}
            <rect x="${cx - 5}" y="${baseY - 22}" width="10" height="22" rx="1.5" fill="url(#woodSide)" stroke="${INK}" stroke-width="1.35"/>
            ${tierSvgs}`
        );
    }

    // Palm tree
    const dir = variant ? 1 : -1;
    const baseY = h - 8;
    const topX = cx + dir * 10;
    const topY = baseY - 58;
    return wrapSvg(
        w,
        h,
        `<linearGradient id="frondL" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#4ade80"/><stop offset="100%" stop-color="#15803d"/></linearGradient>`,
        `${baseAoEllipse(cx, baseY + 1, 16, 0.32)}
        <path d="M ${cx - 5} ${baseY} Q ${cx - 2 - dir * 5} ${baseY - 30} ${topX - 3} ${topY} L ${topX + 4} ${topY} Q ${cx + 5 - dir * 3} ${baseY - 30} ${cx + 5} ${baseY} Z" fill="url(#woodSide)" stroke="${INK}" stroke-width="1.35" stroke-linejoin="round"/>
        <g stroke="${INK}" stroke-width="1.25" stroke-linejoin="round">
            <path d="M ${topX} ${topY} Q ${topX - 24} ${topY - 12} ${topX - 32} ${topY + 10} Q ${topX - 18} ${topY - 2} ${topX} ${topY + 3} Z" fill="url(#frondL)"/>
            <path d="M ${topX} ${topY} Q ${topX - 16} ${topY - 24} ${topX - 26} ${topY - 14} Q ${topX - 12} ${topY - 14} ${topX} ${topY + 2} Z" fill="#4ade80"/>
            <path d="M ${topX} ${topY} Q ${topX + 24} ${topY - 12} ${topX + 32} ${topY + 10} Q ${topX + 18} ${topY - 2} ${topX} ${topY + 3} Z" fill="url(#frondL)"/>
            <path d="M ${topX} ${topY} Q ${topX + 18} ${topY - 24} ${topX + 28} ${topY - 12} Q ${topX + 12} ${topY - 14} ${topX} ${topY + 2} Z" fill="#22c55e"/>
            <path d="M ${topX} ${topY} Q ${topX - 2} ${topY - 28} ${topX + dir * 10} ${topY - 26} Q ${topX + 4} ${topY - 14} ${topX} ${topY + 2} Z" fill="#4ade80"/>
        </g>
        <circle cx="${topX - 3.5}" cy="${topY + 4}" r="3.4" fill="#5c381e" stroke="${INK}" stroke-width="1"/>
        <circle cx="${topX + 3}" cy="${topY + 4.5}" r="3.2" fill="#4a2b16" stroke="${INK}" stroke-width="1"/>`
    );
}

// ---------------------------------------------------------------------------
// 4 Soft 2× Radial Shadow Stamps
// ---------------------------------------------------------------------------
const SHADOW_STAMPS = {
    shadow_sm: { drawW: 36, drawH: 18, groundOffsetY: 0 },
    shadow_md: { drawW: 54, drawH: 26, groundOffsetY: 0 },
    shadow_lg: { drawW: 74, drawH: 34, groundOffsetY: 0 },
    shadow_xl: { drawW: 112, drawH: 50, groundOffsetY: 0 }
};

function buildShadowSvg(drawW, drawH) {
    const cx = drawW / 2;
    const cy = drawH / 2;
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${drawW} ${drawH}" width="${drawW * PIXEL_RATIO}" height="${drawH * PIXEL_RATIO}">
        <defs>
            <radialGradient id="sh" cx="50%" cy="50%" r="50%">
                <stop offset="0%" stop-color="rgba(8,4,18,0.48)"/>
                <stop offset="55%" stop-color="rgba(10,6,22,0.28)"/>
                <stop offset="100%" stop-color="rgba(10,6,22,0)"/>
            </radialGradient>
        </defs>
        <ellipse cx="${cx}" cy="${cy}" rx="${drawW * 0.48}" ry="${drawH * 0.48}" fill="url(#sh)"/>
    </svg>`;
}

// ---------------------------------------------------------------------------
// 17 Retained Kenney Nature Sprites (exact 2× Mitchell-scaled, NO hard outline!)
// ---------------------------------------------------------------------------
const RETAINED_NATURE_SPECS = {
    bridge_wood: { drawW: 72, drawH: 54, groundOffsetY: 16 },
    tent_open: { drawW: 68, drawH: 58, groundOffsetY: 12 },
    canoe: { drawW: 50, drawH: 34, groundOffsetY: 8 },
    log_seat_ne: { drawW: 44, drawH: 32, groundOffsetY: 8 },
    log_seat_nw: { drawW: 44, drawH: 32, groundOffsetY: 8 },
    rock_large: { drawW: 38, drawH: 34, groundOffsetY: 6 },
    stone_moss: { drawW: 38, drawH: 34, groundOffsetY: 6 },
    bush_detailed: { drawW: 32, drawH: 30, groundOffsetY: 6 },
    bush_large: { drawW: 32, drawH: 30, groundOffsetY: 6 },
    campfire_stones: { drawW: 46, drawH: 28, groundOffsetY: 9 },
    campfire_logs: { drawW: 30, drawH: 20, groundOffsetY: 7 },
    lily_large: { drawW: 16, drawH: 10, groundOffsetY: 0 },
    lily_small: { drawW: 12, drawH: 8, groundOffsetY: 0 },
    flower_red: { drawW: 14, drawH: 12, groundOffsetY: 0 },
    flower_purple: { drawW: 14, drawH: 12, groundOffsetY: 0 },
    flower_yellow: { drawW: 14, drawH: 12, groundOffsetY: 0 },
    mushroom_red: { drawW: 14, drawH: 14, groundOffsetY: 0 }
};

async function fileExists(p) {
    try {
        await fs.access(p);
        return true;
    } catch {
        return false;
    }
}

async function renderSvgToRgba(svg, expectedW, expectedH) {
    const { data, info } = await sharp(Buffer.from(svg))
        .resize(expectedW, expectedH, { fit: 'fill' })
        .ensureAlpha()
        .raw()
        .toBuffer({ resolveWithObject: true });
    if (info.width !== expectedW || info.height !== expectedH) {
        throw new Error(`SVG size mismatch: got ${info.width}x${info.height}, expected ${expectedW}x${expectedH}`);
    }
    return { w: info.width, h: info.height, data: new Uint8ClampedArray(data) };
}

async function loadAndScaleNatureSprite(srcPath, drawW, drawH) {
    const targetW = drawW * PIXEL_RATIO;
    const targetH = drawH * PIXEL_RATIO;
    const trimmed = await sharp(srcPath).ensureAlpha().trim({ threshold: 8 }).toBuffer();
    const { data, info } = await sharp(trimmed)
        .resize(targetW, targetH, {
            fit: 'contain',
            kernel: sharp.kernel.mitchell,
            background: { r: 0, g: 0, b: 0, alpha: 0 }
        })
        .ensureAlpha()
        .raw()
        .toBuffer({ resolveWithObject: true });
    return { w: info.width, h: info.height, data: new Uint8ClampedArray(data) };
}

async function main() {
    await fs.mkdir(OVERRIDES_DIR, { recursive: true });
    const entries = [];

    // 1. 30 Craft-grade 2× SVG Hero Props (with overrides/<key>.png hook)
    for (const [key, spec] of Object.entries(SVG_PROPS)) {
        const overridePath = path.join(OVERRIDES_DIR, `${key}.png`);
        const img = (await fileExists(overridePath))
            ? await loadAndScaleNatureSprite(overridePath, spec.drawW, spec.drawH)
            : await renderSvgToRgba(spec.svg(), spec.drawW * PIXEL_RATIO, spec.drawH * PIXEL_RATIO);
        entries.push({
            key,
            w: img.w,
            h: img.h,
            data: img.data,
            drawW: spec.drawW,
            drawH: spec.drawH,
            groundOffsetY: spec.groundOffsetY,
            glowAnchorY: spec.glowAnchorY,
            labelAnchorY: spec.labelAnchorY
        });
    }

    // 2. 4 Soft 2× Radial Shadow Stamps
    for (const [key, spec] of Object.entries(SHADOW_STAMPS)) {
        const img = await renderSvgToRgba(
            buildShadowSvg(spec.drawW, spec.drawH),
            spec.drawW * PIXEL_RATIO,
            spec.drawH * PIXEL_RATIO
        );
        entries.push({
            key,
            w: img.w,
            h: img.h,
            data: img.data,
            drawW: spec.drawW,
            drawH: spec.drawH,
            groundOffsetY: spec.groundOffsetY
        });
    }

    // 3. 17 Un-outlined Mitchell-2× Retained Kenney Nature Sprites
    for (const [key, spec] of Object.entries(RETAINED_NATURE_SPECS)) {
        const overridePath = path.join(OVERRIDES_DIR, `${key}.png`);
        const srcPath = (await fileExists(overridePath))
            ? overridePath
            : path.join(NATURE_DIR, `${key}.png`);
        if (!(await fileExists(srcPath))) {
            throw new Error(`Missing nature sprite: ${srcPath}`);
        }
        const img = await loadAndScaleNatureSprite(srcPath, spec.drawW, spec.drawH);
        entries.push({
            key,
            w: img.w,
            h: img.h,
            data: img.data,
            drawW: spec.drawW,
            drawH: spec.drawH,
            groundOffsetY: spec.groundOffsetY
        });
    }

    // 4. Shelf bin-pack with 4px gutter padding (power-of-two width 1024)
    entries.sort((a, b) => b.h - a.h || b.w - a.w);
    const pad = 4;
    const atlasW = 1024;
    let curX = pad;
    let curY = pad;
    let shelfH = 0;

    const placed = [];
    for (const e of entries) {
        if (curX + e.w + pad > atlasW) {
            curX = pad;
            curY += shelfH + pad;
            shelfH = 0;
        }
        placed.push({ ...e, ax: curX, ay: curY });
        curX += e.w + pad;
        if (e.h > shelfH) shelfH = e.h;
    }
    const atlasH = Math.ceil((curY + shelfH + pad) / 16) * 16;
    if (atlasH > 1024) {
        throw new Error(`Atlas overflow: ${atlasW}x${atlasH} exceeds 1024px cap!`);
    }

    const atlasBuf = Buffer.alloc(atlasW * atlasH * 4, 0);
    const frames = {};

    for (const e of placed) {
        for (let row = 0; row < e.h; row++) {
            const srcOff = row * e.w * 4;
            const dstOff = ((e.ay + row) * atlasW + e.ax) * 4;
            atlasBuf.set(e.data.subarray(srcOff, srcOff + e.w * 4), dstOff);
        }
        frames[e.key] = {
            x: e.ax,
            y: e.ay,
            w: e.w,
            h: e.h,
            drawW: e.drawW,
            drawH: e.drawH,
            groundOffsetY: e.groundOffsetY,
            ...(e.glowAnchorY !== undefined ? { glowAnchorY: e.glowAnchorY } : {}),
            ...(e.labelAnchorY !== undefined ? { labelAnchorY: e.labelAnchorY } : {})
        };
    }

    const webpPath = path.join(OUT_DIR, 'atlas.webp');
    const jsonPath = path.join(OUT_DIR, 'atlas.json');

    await sharp(atlasBuf, { raw: { width: atlasW, height: atlasH, channels: 4 } })
        .webp({ lossless: true, effort: 6 })
        .toFile(webpPath);

    await fs.writeFile(
        jsonPath,
        JSON.stringify({ version: 2, pixelRatio: PIXEL_RATIO, width: atlasW, height: atlasH, pad, frames }, null, 2) + '\n',
        'utf8'
    );

    const stat = await fs.stat(webpPath);
    console.log(
        `[bake:atlas] Packed ${placed.length} sprites (v2, 2x lossless) into ${atlasW}x${atlasH} atlas.webp (${(stat.size / 1024).toFixed(1)} KB)`
    );
}

main().catch((err) => {
    console.error('[bake:atlas] Failed:', err);
    process.exit(1);
});
