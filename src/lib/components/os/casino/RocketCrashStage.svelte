<script lang="ts">
	import { getContext, onDestroy, onMount } from 'svelte';
	import { casinoAudio } from '$lib/game/audio/casinoAudio';
	import { CASINO_FX_CONTEXT_KEY, type CasinoFxContext } from './casinoTypes';

	interface Props {
		phase: 'idle' | 'flying' | 'crashed' | 'cashed_out';
		multiplier: number;
		betAmount: number;
		selectedWager: number;
		history: number[];
		message: string;
		autoCashoutTarget: number | null;
		spaceTrigger?: number;
		onChangeAutoCashout: (val: number | null) => void;
		onStart: () => void;
		onCashOut: () => void;
	}

	let {
		phase,
		multiplier,
		betAmount,
		selectedWager,
		history,
		message,
		autoCashoutTarget,
		spaceTrigger = 0,
		onChangeAutoCashout,
		onStart,
		onCashOut
	}: Props = $props();

	const fx = getContext<CasinoFxContext | undefined>(CASINO_FX_CONTEXT_KEY);

	let canvasEl = $state<HTMLCanvasElement | null>(null);
	let rafId: number | null = null;
	let customAutoInput = $state('2.5');
	let prevPhase: Props['phase'] = 'idle';
	let lastHandledSpace = 0;

	interface Star {
		x: number;
		y: number;
		speed: number;
		size: number;
		alpha: number;
	}

	interface ExhaustParticle {
		x: number;
		y: number;
		vx: number;
		vy: number;
		life: number;
		maxLife: number;
		size: number;
		color: string;
	}

	let stars: Star[] = Array.from({ length: 78 }, () => ({
		x: Math.random(),
		y: Math.random(),
		speed: 0.25 + Math.random() * 0.9,
		size: 0.8 + Math.random() * 1.8,
		alpha: 0.35 + Math.random() * 0.65
	}));

	let exhaust: ExhaustParticle[] = [];
	let shrapnel: ExhaustParticle[] = [];
	let shockwaveRadius = 0;
	let shockwaveAlpha = 0;
	let flashAlpha = 0;
	let lastRocketPos = { x: 80, y: 240 };

	const livePayout = $derived(Math.round((phase === 'flying' ? betAmount : selectedWager) * multiplier));
	const autoPresets = [1.5, 2.0, 3.0, 5.0, 10.0];

	// Sync cabinet mood + explosion/win triggers cleanly on phase transitions
	$effect(() => {
		if (phase === 'flying') {
			if (multiplier >= 5) fx?.setMood('tension');
			else fx?.setMood('active');
		}
		if (phase !== prevPhase) {
			const old = prevPhase;
			prevPhase = phase;
			if (phase === 'crashed' && old === 'flying') {
				spawnExplosion(lastRocketPos.x, lastRocketPos.y);
				fx?.triggerLossFx(`CRASHED @ ${multiplier.toFixed(2)}×`);
			} else if (phase === 'cashed_out' && old === 'flying') {
				const payout = Math.round(betAmount * multiplier);
				const tier = multiplier >= 5 ? 'jackpot' : multiplier >= 2.2 ? 'big' : 'small';
				fx?.triggerWinFx(tier, payout, `BAILED OUT @ ${multiplier.toFixed(2)}×!`);
			}
		}
	});

	// Spacebar quick ignite / cashout
	$effect(() => {
		if (spaceTrigger > lastHandledSpace) {
			lastHandledSpace = spaceTrigger;
			if (phase === 'flying') onCashOut();
			else onStart();
		}
	});

	function spawnExplosion(cx: number, cy: number) {
		flashAlpha = 0.85;
		shockwaveRadius = 10;
		shockwaveAlpha = 1;
		const palette = ['#ff2e55', '#fb923c', '#fde047', '#ffffff', '#f43f5e'];
		for (let i = 0; i < 64; i++) {
			const ang = Math.random() * Math.PI * 2;
			const spd = 80 + Math.random() * 340;
			shrapnel.push({
				x: cx,
				y: cy,
				vx: Math.cos(ang) * spd,
				vy: Math.sin(ang) * spd,
				life: 0,
				maxLife: 0.65 + Math.random() * 0.55,
				size: 2.5 + Math.random() * 4.5,
				color: palette[i % palette.length]
			});
		}
	}

	function pillClass(m: number): string {
		if (m < 1.5) return 'crash-low';
		if (m < 3.0) return 'crash-mid';
		if (m < 10.0) return 'crash-high';
		return 'crash-moon';
	}

	function drawRocketSprite(ctx: CanvasRenderingContext2D, x: number, y: number, angleRad: number, flying: boolean) {
		ctx.save();
		ctx.translate(x, y);
		ctx.rotate(angleRad);

		// Engine thruster aura
		if (flying) {
			const flicker = 0.85 + Math.random() * 0.38;
			const flameLen = (24 + Math.min(28, (multiplier - 1) * 3.5)) * flicker;
			const grad = ctx.createLinearGradient(-18, 0, -18 - flameLen, 0);
			grad.addColorStop(0, '#ffffff');
			grad.addColorStop(0.25, '#fde047');
			grad.addColorStop(0.65, '#f97316');
			grad.addColorStop(1, 'rgba(239, 68, 68, 0)');
			ctx.fillStyle = grad;
			ctx.beginPath();
			ctx.moveTo(-16, -6);
			ctx.lineTo(-18 - flameLen, 0);
			ctx.lineTo(-16, 6);
			ctx.closePath();
			ctx.fill();
		}

		// Rocket fins
		ctx.fillStyle = '#e11d48';
		ctx.beginPath();
		ctx.moveTo(-14, -7);
		ctx.lineTo(-22, -15);
		ctx.lineTo(-6, -7);
		ctx.closePath();
		ctx.fill();

		ctx.beginPath();
		ctx.moveTo(-14, 7);
		ctx.lineTo(-22, 15);
		ctx.lineTo(-6, 7);
		ctx.closePath();
		ctx.fill();

		// Fuselage body
		const bodyGrad = ctx.createLinearGradient(0, -10, 0, 10);
		bodyGrad.addColorStop(0, '#f8fafc');
		bodyGrad.addColorStop(0.55, '#cbd5e1');
		bodyGrad.addColorStop(1, '#64748b');
		ctx.fillStyle = bodyGrad;
		ctx.beginPath();
		ctx.moveTo(22, 0);
		ctx.quadraticCurveTo(10, -10, -15, -8);
		ctx.lineTo(-15, 8);
		ctx.quadraticCurveTo(10, 10, 22, 0);
		ctx.fill();

		// Nose cone
		ctx.fillStyle = '#f43f5e';
		ctx.beginPath();
		ctx.moveTo(22, 0);
		ctx.quadraticCurveTo(16, -6, 10, -6.5);
		ctx.lineTo(10, 6.5);
		ctx.quadraticCurveTo(16, 6, 22, 0);
		ctx.fill();

		// Cockpit porthole
		ctx.fillStyle = '#38bdf8';
		ctx.strokeStyle = '#0f172a';
		ctx.lineWidth = 1.8;
		ctx.beginPath();
		ctx.arc(2, 0, 4.4, 0, Math.PI * 2);
		ctx.fill();
		ctx.stroke();

		ctx.fillStyle = 'rgba(255,255,255,0.75)';
		ctx.beginPath();
		ctx.arc(3.3, -1.4, 1.4, 0, Math.PI * 2);
		ctx.fill();

		ctx.restore();
	}

	onMount(() => {
		let lastTs = performance.now();

		const render = (now: number) => {
			const dt = Math.min(0.05, Math.max(0.004, (now - lastTs) / 1000));
			lastTs = now;

			if (canvasEl) {
				const dpr = Math.min(2, window.devicePixelRatio || 1);
				const rect = canvasEl.getBoundingClientRect();
				const w = Math.max(280, Math.floor(rect.width));
				const h = Math.max(180, Math.floor(rect.height));
				if (canvasEl.width !== Math.floor(w * dpr) || canvasEl.height !== Math.floor(h * dpr)) {
					canvasEl.width = Math.floor(w * dpr);
					canvasEl.height = Math.floor(h * dpr);
				}

				const ctx = canvasEl.getContext('2d');
				if (ctx) {
					ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

					// Micro cockpit vibration above 2.0x
					let jitterX = 0;
					let jitterY = 0;
					if (phase === 'flying' && multiplier > 2.0) {
						const amp = Math.min(5.5, (multiplier - 2.0) * 0.45);
						jitterX = (Math.random() - 0.5) * amp;
						jitterY = (Math.random() - 0.5) * amp;
					}

					ctx.save();
					ctx.translate(jitterX, jitterY);

					// Dynamic altitude space sky
					const sky = ctx.createLinearGradient(0, 0, 0, h);
					if (phase === 'crashed') {
						sky.addColorStop(0, '#2a0714');
						sky.addColorStop(1, '#09040b');
					} else if (multiplier >= 8) {
						sky.addColorStop(0, '#3b0764');
						sky.addColorStop(0.55, '#1e1b4b');
						sky.addColorStop(1, '#090814');
					} else if (multiplier >= 3) {
						sky.addColorStop(0, '#1e1b4b');
						sky.addColorStop(1, '#060919');
					} else {
						sky.addColorStop(0, '#07122b');
						sky.addColorStop(1, '#040611');
					}
					ctx.fillStyle = sky;
					ctx.fillRect(-10, -10, w + 20, h + 20);

					// Warp-speed parallax stars
					const speedFactor = phase === 'flying' ? 0.25 + Math.min(3.5, (multiplier - 1) * 0.42) : 0.06;
					for (const s of stars) {
						s.x -= s.speed * speedFactor * dt;
						s.y += s.speed * speedFactor * 0.28 * dt;
						if (s.x < -0.02) {
							s.x = 1.02;
							s.y = Math.random();
						}
						if (s.y > 1.02) s.y = -0.02;

						const sx = s.x * w;
						const sy = s.y * h;
						const streak = phase === 'flying' ? Math.min(24, 3 + (multiplier - 1) * 3.8 * s.speed) : 0;
						ctx.strokeStyle = `rgba(186, 230, 253, ${s.alpha})`;
						ctx.fillStyle = `rgba(255, 255, 255, ${s.alpha})`;
						if (streak > 2) {
							ctx.lineWidth = s.size * 0.85;
							ctx.beginPath();
							ctx.moveTo(sx, sy);
							ctx.lineTo(sx + streak, sy - streak * 0.28);
							ctx.stroke();
						} else {
							ctx.beginPath();
							ctx.arc(sx, sy, s.size, 0, Math.PI * 2);
							ctx.fill();
						}
					}

					// Telemetry gridlines
					ctx.strokeStyle = 'rgba(56, 189, 248, 0.12)';
					ctx.lineWidth = 1;
					const padL = 46;
					const padB = 26;
					const padT = 22;
					const padR = 36;
					const plotW = w - padL - padR;
					const plotH = h - padT - padB;

					const maxAxis = Math.max(2.5, multiplier * 1.28);
					const gridLevels = [1.5, 2, 3, 5, 10, 20, 40].filter((lv) => lv <= maxAxis);
					ctx.font = 'bold 10px monospace';
					ctx.fillStyle = 'rgba(148, 163, 184, 0.72)';
					ctx.textAlign = 'right';
					ctx.textBaseline = 'middle';

					for (const lv of gridLevels) {
						const norm = Math.log(lv) / Math.log(maxAxis);
						const gy = h - padB - norm * plotH;
						ctx.beginPath();
						ctx.moveTo(padL, gy);
						ctx.lineTo(w - padR, gy);
						ctx.stroke();
						ctx.fillText(`${lv.toFixed(lv < 2 ? 1 : 0)}×`, padL - 6, gy);
					}

					// Target auto-cashout dashed line
					if (autoCashoutTarget && autoCashoutTarget > 1.0 && autoCashoutTarget <= maxAxis) {
						const autoNorm = Math.log(autoCashoutTarget) / Math.log(maxAxis);
						const ay = h - padB - autoNorm * plotH;
						ctx.save();
						ctx.setLineDash([6, 5]);
						ctx.strokeStyle = 'rgba(74, 222, 128, 0.75)';
						ctx.lineWidth = 1.5;
						ctx.beginPath();
						ctx.moveTo(padL, ay);
						ctx.lineTo(w - padR, ay);
						ctx.stroke();
						ctx.fillStyle = '#4ade80';
						ctx.textAlign = 'left';
						ctx.fillText(`AUTO ${autoCashoutTarget.toFixed(2)}×`, padL + 8, ay - 9);
						ctx.restore();
					}

					// Exponential trajectory curve
					const progressNorm = phase === 'idle' ? 0 : Math.min(0.95, Math.log(Math.max(1, multiplier)) / Math.log(maxAxis));
					const curX = padL + Math.min(0.92, Math.max(0.05, Math.sqrt(Math.max(0.01, multiplier - 1) / Math.max(1.2, maxAxis - 1)))) * plotW;
					const curY = h - padB - progressNorm * plotH;

					if (phase !== 'idle') {
						const steps = 42;
						const pts: Array<{ x: number; y: number }> = [];
						for (let i = 0; i <= steps; i++) {
							const t = i / steps;
							const px = padL + (curX - padL) * t;
							const curveM = 1 + (multiplier - 1) * Math.pow(t, 1.85);
							const pyNorm = Math.log(Math.max(1, curveM)) / Math.log(maxAxis);
							const py = h - padB - pyNorm * plotH;
							pts.push({ x: px, y: py });
						}

						// Shaded plasma area under curve
						const areaGrad = ctx.createLinearGradient(0, curY, 0, h - padB);
						if (phase === 'crashed') {
							areaGrad.addColorStop(0, 'rgba(244, 63, 94, 0.34)');
							areaGrad.addColorStop(1, 'rgba(244, 63, 94, 0.02)');
						} else if (phase === 'cashed_out') {
							areaGrad.addColorStop(0, 'rgba(74, 222, 128, 0.36)');
							areaGrad.addColorStop(1, 'rgba(74, 222, 128, 0.02)');
						} else {
							areaGrad.addColorStop(0, 'rgba(34, 211, 238, 0.36)');
							areaGrad.addColorStop(1, 'rgba(168, 85, 247, 0.03)');
						}

						ctx.beginPath();
						ctx.moveTo(padL, h - padB);
						for (const p of pts) ctx.lineTo(p.x, p.y);
						ctx.lineTo(curX, h - padB);
						ctx.closePath();
						ctx.fillStyle = areaGrad;
						ctx.fill();

						// Glowing trajectory line
						ctx.save();
						ctx.lineWidth = 3.5;
						ctx.lineJoin = 'round';
						ctx.lineCap = 'round';
						ctx.strokeStyle =
							phase === 'crashed' ? '#fb7185' : phase === 'cashed_out' ? '#4ade80' : '#38bdf8';
						ctx.shadowColor = ctx.strokeStyle;
						ctx.shadowBlur = 14;
						ctx.beginPath();
						pts.forEach((p, idx) => {
							if (idx === 0) ctx.moveTo(p.x, p.y);
							else ctx.lineTo(p.x, p.y);
						});
						ctx.stroke();
						ctx.restore();

						// Spawn continuous exhaust sparks while flying
						if (phase === 'flying') {
							const tailPt = pts[pts.length - 1];
							const prevPt = pts[Math.max(0, pts.length - 3)];
							const tangent = Math.atan2(tailPt.y - prevPt.y, tailPt.x - prevPt.x);
							lastRocketPos = { x: tailPt.x, y: tailPt.y };

							for (let i = 0; i < 2; i++) {
								const spread = (Math.random() - 0.5) * 0.7;
								const spd = 70 + Math.random() * 110;
								exhaust.push({
									x: tailPt.x - Math.cos(tangent) * 14,
									y: tailPt.y - Math.sin(tangent) * 14,
									vx: -Math.cos(tangent + spread) * spd,
									vy: -Math.sin(tangent + spread) * spd + 18,
									life: 0,
									maxLife: 0.35 + Math.random() * 0.28,
									size: 2 + Math.random() * 3,
									color: Math.random() > 0.4 ? '#fde047' : '#fb7185'
								});
							}
						}
					} else {
						lastRocketPos = { x: padL + 28, y: h - padB - 14 };
					}

					// Update & draw exhaust particles
					const nextExhaust: ExhaustParticle[] = [];
					for (const p of exhaust) {
						p.life += dt;
						if (p.life >= p.maxLife) continue;
						p.x += p.vx * dt;
						p.y += p.vy * dt;
						const a = 1 - p.life / p.maxLife;
						ctx.globalAlpha = a;
						ctx.fillStyle = p.color;
						ctx.beginPath();
						ctx.arc(p.x, p.y, p.size * a, 0, Math.PI * 2);
						ctx.fill();
						nextExhaust.push(p);
					}
					exhaust = nextExhaust;
					ctx.globalAlpha = 1;

					// Draw rocket (unless blown up)
					if (phase === 'idle') {
						drawRocketSprite(ctx, padL + 28, h - padB - 14, -Math.PI * 0.25, false);
					} else if (phase === 'flying' || phase === 'cashed_out') {
						const angle = Math.atan2(curY - (h - padB), curX - padL) * 0.75;
						drawRocketSprite(ctx, curX, curY, angle, phase === 'flying');
					}

					// Draw explosion shockwave & shrapnel
					if (shockwaveAlpha > 0.02) {
						shockwaveRadius += 540 * dt;
						shockwaveAlpha = Math.max(0, shockwaveAlpha - 1.7 * dt);
						ctx.save();
						ctx.globalAlpha = shockwaveAlpha;
						ctx.strokeStyle = '#fb7185';
						ctx.lineWidth = 4;
						ctx.beginPath();
						ctx.arc(lastRocketPos.x, lastRocketPos.y, shockwaveRadius, 0, Math.PI * 2);
						ctx.stroke();
						ctx.restore();
					}

					const nextShrap: ExhaustParticle[] = [];
					for (const p of shrapnel) {
						p.life += dt;
						if (p.life >= p.maxLife) continue;
						p.vy += 260 * dt;
						p.x += p.vx * dt;
						p.y += p.vy * dt;
						const a = 1 - p.life / p.maxLife;
						ctx.globalAlpha = a;
						ctx.fillStyle = p.color;
						ctx.beginPath();
						ctx.arc(p.x, p.y, p.size * a, 0, Math.PI * 2);
						ctx.fill();
						nextShrap.push(p);
					}
					shrapnel = nextShrap;
					ctx.globalAlpha = 1;

					// White detonation flash overlay
					if (flashAlpha > 0.01) {
						ctx.fillStyle = `rgba(255, 225, 225, ${flashAlpha})`;
						ctx.fillRect(0, 0, w, h);
						flashAlpha = Math.max(0, flashAlpha - 3.6 * dt);
					}

					// Danger vignette above 2.2x while flying
					if (phase === 'flying' && multiplier >= 2.2) {
						const pulse = 0.14 + Math.sin(now * 0.012) * 0.08 + Math.min(0.2, (multiplier - 2.2) * 0.02);
						const vig = ctx.createRadialGradient(w * 0.5, h * 0.5, w * 0.25, w * 0.5, h * 0.5, w * 0.65);
						vig.addColorStop(0, 'rgba(0,0,0,0)');
						vig.addColorStop(1, `rgba(239, 68, 68, ${pulse})`);
						ctx.fillStyle = vig;
						ctx.fillRect(0, 0, w, h);
					}

					ctx.restore();
				}
			}

			rafId = requestAnimationFrame(render);
		};

		rafId = requestAnimationFrame(render);
	});

	onDestroy(() => {
		if (rafId !== null) cancelAnimationFrame(rafId);
	});
</script>

<div class="crash-stage">
	<!-- Flight History Ticker -->
	<div class="history-ticker">
		<span class="hist-label">RECENT FLIGHTS</span>
		<div class="hist-pills">
			{#each history.slice(0, 10) as h}
				<span class="hist-pill {pillClass(h)}">{h.toFixed(2)}×</span>
			{/each}
		</div>
	</div>

	<!-- 60FPS Cockpit Canvas + Huge Digital HUD -->
	<div class="cockpit-frame">
		<canvas bind:this={canvasEl} class="cockpit-canvas"></canvas>

		<div class="telemetry-overlay phase-{phase}">
			<div class="mult-readout">{multiplier.toFixed(2)}×</div>
			<div class="mult-sub">
				{#if phase === 'flying'}
					LIVE PAYOUT: <strong>+{livePayout.toLocaleString()} $UWU</strong>
				{:else if phase === 'crashed'}
					💥 ENGINE DETONATION — HOUSE WINS
				{:else if phase === 'cashed_out'}
					✅ BAILED OUT SAFELY!
				{:else}
					READY ON LAUNCHPAD • SPACE TO IGNITE
				{/if}
			</div>
		</div>
	</div>

	<!-- Auto-Cashout Bar & Giant Launch / Bailout Trigger -->
	<div class="cockpit-controls">
		<div class="auto-cashout-box">
			<span class="auto-label">AUTO BAILOUT</span>
			<div class="auto-presets">
				<button
					type="button"
					class="auto-pill {autoCashoutTarget === null ? 'active' : ''}"
					disabled={phase === 'flying'}
					onclick={() => {
						casinoAudio.playChipClack(1);
						onChangeAutoCashout(null);
					}}
				>
					OFF
				</button>
				{#each autoPresets as preset}
					<button
						type="button"
						class="auto-pill {autoCashoutTarget === preset ? 'active' : ''}"
						disabled={phase === 'flying'}
						onclick={() => {
							casinoAudio.playChipClack(1);
							onChangeAutoCashout(preset);
						}}
					>
						{preset}×
					</button>
				{/each}
				<div class="custom-auto-wrap">
					<input
						type="number"
						step="0.1"
						min="1.1"
						max="50"
						bind:value={customAutoInput}
						disabled={phase === 'flying'}
						class="custom-auto-input"
					/>
					<button
						type="button"
						class="auto-pill"
						disabled={phase === 'flying'}
						onclick={() => {
							const parsed = Math.max(1.1, Math.min(50, parseFloat(customAutoInput) || 2.0));
							casinoAudio.playChipClack(1);
							onChangeAutoCashout(Number(parsed.toFixed(2)));
						}}
					>
						SET
					</button>
				</div>
			</div>
		</div>

		{#if phase === 'flying'}
			<button type="button" class="primary-action-btn cashout" onclick={onCashOut}>
				<span class="btn-kicker">SPACE TO BAIL OUT</span>
				<span class="btn-main">💰 CASH OUT +{livePayout.toLocaleString()} $UWU ({multiplier.toFixed(2)}×)</span>
			</button>
		{:else}
			<button type="button" class="primary-action-btn launch" onclick={onStart}>
				<span class="btn-kicker">PRESS SPACE OR CLICK</span>
				<span class="btn-main">🚀 IGNITE &amp; LAUNCH ({selectedWager.toLocaleString()} $UWU)</span>
			</button>
		{/if}
	</div>

	<div class="stage-status-bar {phase}">{message}</div>
</div>

<style>
	.crash-stage {
		display: flex;
		flex-direction: column;
		gap: 9px;
	}

	.history-ticker {
		display: flex;
		align-items: center;
		gap: 8px;
		background: rgba(6, 10, 24, 0.85);
		border: 1px solid rgba(56, 189, 248, 0.22);
		border-radius: 8px;
		padding: 5px 10px;
		overflow-x: auto;
	}

	.hist-label {
		font-size: 9.5px;
		font-weight: 900;
		letter-spacing: 0.08em;
		color: #64748b;
		white-space: nowrap;
	}

	.hist-pills {
		display: flex;
		align-items: center;
		gap: 5px;
	}

	.hist-pill {
		font-family: 'Courier New', monospace;
		font-size: 11px;
		font-weight: 900;
		padding: 2px 7px;
		border-radius: 999px;
		white-space: nowrap;
	}

	.hist-pill.crash-low {
		background: rgba(244, 63, 94, 0.22);
		color: #fda4af;
		border: 1px solid rgba(244, 63, 94, 0.5);
	}

	.hist-pill.crash-mid {
		background: rgba(245, 158, 11, 0.2);
		color: #fcd34d;
		border: 1px solid rgba(245, 158, 11, 0.45);
	}

	.hist-pill.crash-high {
		background: rgba(34, 197, 94, 0.22);
		color: #86efac;
		border: 1px solid rgba(34, 197, 94, 0.55);
	}

	.hist-pill.crash-moon {
		background: rgba(250, 204, 21, 0.28);
		color: #fef08a;
		border: 1px solid #facc15;
		box-shadow: 0 0 10px rgba(250, 204, 21, 0.4);
	}

	.cockpit-frame {
		position: relative;
		width: 100%;
		height: 270px;
		border-radius: 12px;
		overflow: hidden;
		border: 2px solid rgba(56, 189, 248, 0.35);
		box-shadow: inset 0 0 36px rgba(0, 0, 0, 0.9), 0 8px 24px rgba(0, 0, 0, 0.5);
	}

	.cockpit-canvas {
		width: 100%;
		height: 100%;
		display: block;
	}

	.telemetry-overlay {
		position: absolute;
		top: 18px;
		left: 50%;
		transform: translateX(-50%);
		text-align: center;
		pointer-events: none;
		padding: 6px 18px;
		border-radius: 12px;
		background: rgba(4, 8, 22, 0.45);
		backdrop-filter: blur(2px);
	}

	.mult-readout {
		font-family: 'Courier New', monospace;
		font-size: 48px;
		font-weight: 900;
		line-height: 1;
		color: #38bdf8;
		text-shadow: 0 0 22px rgba(56, 189, 248, 0.7);
		font-variant-numeric: tabular-nums;
	}

	.telemetry-overlay.phase-flying .mult-readout {
		color: #fef08a;
		text-shadow: 0 0 24px rgba(250, 204, 21, 0.75);
	}

	.telemetry-overlay.phase-crashed .mult-readout {
		color: #fb7185;
		text-shadow: 0 0 26px rgba(244, 63, 94, 0.9);
	}

	.telemetry-overlay.phase-cashed_out .mult-readout {
		color: #4ade80;
		text-shadow: 0 0 26px rgba(74, 222, 128, 0.85);
	}

	.mult-sub {
		margin-top: 4px;
		font-size: 11px;
		font-weight: 800;
		letter-spacing: 0.08em;
		color: #cbd5e1;
	}

	.mult-sub strong {
		color: #4ade80;
	}

	.cockpit-controls {
		display: grid;
		grid-template-columns: 1fr 1.25fr;
		gap: 10px;
		align-items: stretch;
	}

	.auto-cashout-box {
		display: flex;
		flex-direction: column;
		justify-content: center;
		gap: 5px;
		background: rgba(15, 23, 42, 0.85);
		border: 1px solid rgba(255, 255, 255, 0.12);
		border-radius: 10px;
		padding: 8px 10px;
	}

	.auto-label {
		font-size: 9.5px;
		font-weight: 900;
		letter-spacing: 0.08em;
		color: #94a3b8;
	}

	.auto-presets {
		display: flex;
		flex-wrap: wrap;
		gap: 4px;
		align-items: center;
	}

	.auto-pill {
		background: rgba(255, 255, 255, 0.07);
		border: 1px solid rgba(255, 255, 255, 0.16);
		color: #cbd5e1;
		border-radius: 6px;
		padding: 4px 7px;
		font-size: 10.5px;
		font-weight: 800;
		cursor: pointer;
		font-family: inherit;
	}

	.auto-pill.active {
		background: #0ea5e9;
		border-color: #7dd3fc;
		color: #082f49;
	}

	.auto-pill:disabled {
		opacity: 0.45;
		cursor: not-allowed;
	}

	.custom-auto-wrap {
		display: inline-flex;
		align-items: center;
		gap: 3px;
	}

	.custom-auto-input {
		width: 48px;
		background: #020617;
		border: 1px solid rgba(255, 255, 255, 0.22);
		color: #fef08a;
		border-radius: 5px;
		padding: 3px 5px;
		font-size: 11px;
		font-weight: 800;
		font-family: monospace;
	}

	.primary-action-btn {
		border-radius: 10px;
		border: 2px solid transparent;
		padding: 10px 14px;
		display: flex;
		flex-direction: column;
		align-items: center;
		justify-content: center;
		gap: 2px;
		cursor: pointer;
		font-family: inherit;
		transition: transform 110ms ease, filter 110ms ease;
	}

	.primary-action-btn:hover {
		transform: translateY(-1px);
		filter: brightness(1.08);
	}

	.primary-action-btn:active {
		transform: translateY(1px);
	}

	.primary-action-btn.launch {
		background: linear-gradient(135deg, #2563eb, #7c3aed);
		border-color: #93c5fd;
		color: #ffffff;
		box-shadow: 0 6px 24px rgba(59, 130, 246, 0.45);
	}

	.primary-action-btn.cashout {
		background: linear-gradient(135deg, #16a34a, #22c55e);
		border-color: #bbf7d0;
		color: #052e16;
		box-shadow: 0 0 32px rgba(34, 197, 94, 0.72);
		animation: cashoutPulse 0.75s infinite alternate;
	}

	@keyframes cashoutPulse {
		from {
			box-shadow: 0 0 18px rgba(34, 197, 94, 0.55);
		}
		to {
			box-shadow: 0 0 34px rgba(74, 222, 128, 0.95);
		}
	}

	.btn-kicker {
		font-size: 9px;
		font-weight: 900;
		letter-spacing: 0.1em;
		opacity: 0.85;
	}

	.btn-main {
		font-size: 14px;
		font-weight: 900;
	}

	.stage-status-bar {
		text-align: center;
		font-size: 11.5px;
		font-weight: 800;
		padding: 6px 10px;
		border-radius: 8px;
		background: rgba(15, 23, 42, 0.75);
		border: 1px solid rgba(255, 255, 255, 0.1);
		color: #e2e8f0;
	}

	.stage-status-bar.crashed {
		background: rgba(127, 29, 29, 0.55);
		border-color: rgba(248, 113, 113, 0.5);
		color: #fecaca;
	}

	.stage-status-bar.cashed_out {
		background: rgba(6, 78, 59, 0.6);
		border-color: rgba(74, 222, 128, 0.5);
		color: #bbf7d0;
	}

	@media (max-width: 680px) {
		.cockpit-controls {
			grid-template-columns: 1fr;
		}
		.cockpit-frame {
			height: 220px;
		}
		.mult-readout {
			font-size: 36px;
		}
	}
</style>
