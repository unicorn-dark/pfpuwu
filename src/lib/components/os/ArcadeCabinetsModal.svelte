<script lang="ts">
	import { onDestroy, onMount } from 'svelte';
	import { casinoAudio } from '$lib/game/audio/casinoAudio';
	import {
		ARCADE_CHAMPION_BONUS,
		ARCADE_TARGET_PAYOUT,
		ARCADE_TOKEN_COST,
		BREAKER_DAILY_TARGET,
		SNAKE_DAILY_TARGET,
		SNAKE_FEVER_WINDOW_MS,
		SNAKE_GRID_H,
		SNAKE_GRID_W,
		buildSnakeGhostPayload,
		computeBreakerComboPoints,
		computeGhostSnakeAtTick,
		computeProgressiveDailyPot,
		computeSnakeFeverMultiplier,
		computeSnakeTickMs,
		createMulberry32,
		decodeGhostSteps,
		generateBreakerWave,
		generateDailySnakeHazards,
		getDailyPeriodKey,
		getDailySeedString,
		hashSeed,
		parseSnakeGhostPayload,
		type ArcadeCabinetId,
		type BreakerBrickDef,
		type GhostDir
	} from '$lib/game/activities/arcadeEngine';
	import type { ArcadeCabinetBoards } from '$lib/game/economy/worldEconomy';

	interface Props {
		chips: number;
		myId: string;
		myUsername: string;
		myAvatarUrl: string;
		initialCabinet?: ArcadeCabinetId;
		boards: ArcadeCabinetBoards;
		onClose: () => void;
		onPayTokenEntry: () => boolean;
		onRunCompleted: (result: {
			gameId: ArcadeCabinetId;
			score: number;
			targetScore: number;
			playMode: 'free' | 'token';
			ghostJson: Record<string, unknown> | null;
		}) => Promise<void>;
	}

	let {
		chips,
		myId,
		myUsername,
		myAvatarUrl,
		initialCabinet = 'snake',
		boards,
		onClose,
		onPayTokenEntry,
		onRunCompleted
	}: Props = $props();

	const CW = 440;
	const CH = 308;
	const CELL = 22; // 20 * 22 = 440, 14 * 22 = 308

	let activeCab = $state<ArcadeCabinetId>('snake');
	let playMode = $state<'free' | 'token'>('free');
	let boardScope = $state<'daily' | 'alltime'>('daily');
	let runPhase = $state<'idle' | 'playing' | 'ended'>('idle');
	let statusBanner = $state('Pick a cabinet and beat the daily seed!');
	let currentScore = $state(0);
	let currentLives = $state(3);
	let currentStage = $state(1);
	let comboBadge = $state('');
	let crtCanvas = $state<HTMLCanvasElement | null>(null);

	let rafId: number | null = null;
	let lastFrameMs = 0;

	const dailySeed = $derived(getDailySeedString());
	const dailyPeriod = $derived(getDailyPeriodKey());
	const activeList = $derived(
		boardScope === 'daily' ? boards.daily[activeCab] : boards.alltime[activeCab]
	);
	const dailyChamp = $derived(boards.daily[activeCab][0] || null);
	const dailyPot = $derived(
		computeProgressiveDailyPot(boards.daily.snake.length + boards.daily.breaker.length)
	);
	const activeTarget = $derived(
		activeCab === 'snake' ? SNAKE_DAILY_TARGET : BREAKER_DAILY_TARGET
	);

	// Cached Ghost Avatar Image for #1 Snake Champion
	let ghostAvatarImg: HTMLImageElement | null = null;
	let ghostAvatarUrl = '';
	function preloadGhostAvatar(url?: string) {
		if (!url || typeof Image === 'undefined' || url === ghostAvatarUrl) return;
		ghostAvatarUrl = url;
		const img = new Image();
		img.crossOrigin = 'anonymous';
		img.onload = () => {
			ghostAvatarImg = img;
		};
		img.src = url;
	}

	// =========================================================================
	// HYPER SNAKE '98 STATE (Canvas-owned, non-reactive for smooth 60fps!)
	// =========================================================================
	let snakeSegs: Array<{ x: number; y: number }> = [];
	let snakeHazards: Array<{ x: number; y: number }> = [];
	let snakeDir: GhostDir = 'R';
	let snakeQueue: GhostDir[] = [];
	let snakeRecordedDirs: GhostDir[] = [];
	let snakeFood: { x: number; y: number; kind: 'orb' | 'unicorn' | 'slow' } = { x: 14, y: 7, kind: 'orb' };
	let snakeRng: () => number = Math.random;
	let snakeTickAccum = 0;
	let snakeTickCount = 0;
	let snakeCombo = 0;
	let snakeLastEatMs = 0;
	let snakeShieldReady = false;
	let snakeSlowUntilMs = 0;
	let snakeGhostSteps: GhostDir[] = [];
	let snakeGhostName = '';
	let touchStartPos: { x: number; y: number } | null = null;

	// =========================================================================
	// NEON BREAKER OVERDRIVE STATE (Canvas-owned 60fps physics)
	// =========================================================================
	interface BreakerBall {
		x: number;
		y: number;
		vx: number;
		vy: number;
	}
	interface BreakerCapsule {
		x: number;
		y: number;
		vy: number;
		kind: 'multi' | 'fire' | 'wide' | 'bonus';
	}
	interface Spark {
		x: number;
		y: number;
		vx: number;
		vy: number;
		color: string;
		life: number;
	}

	let bricks: BreakerBrickDef[] = [];
	let balls: BreakerBall[] = [];
	let capsules: BreakerCapsule[] = [];
	let sparks: Spark[] = [];
	let paddleX = (CW - 76) / 2;
	let paddleW = 76;
	let wideUntilMs = 0;
	let fireUntilMs = 0;
	let breakerCombo = 0;
	let breakerShake = 0;
	let breakerKeysLeft = false;
	let breakerKeysRight = false;

	function stopLoop() {
		if (rafId !== null) {
			cancelAnimationFrame(rafId);
			rafId = null;
		}
	}

	function dirDelta(d: GhostDir): { dx: number; dy: number } {
		if (d === 'U') return { dx: 0, dy: -1 };
		if (d === 'D') return { dx: 0, dy: 1 };
		if (d === 'L') return { dx: -1, dy: 0 };
		return { dx: 1, dy: 0 };
	}

	function isOppositeDir(a: GhostDir, b: GhostDir): boolean {
		return (
			(a === 'U' && b === 'D') ||
			(a === 'D' && b === 'U') ||
			(a === 'L' && b === 'R') ||
			(a === 'R' && b === 'L')
		);
	}

	function queueSnakeDir(d: GhostDir) {
		const last = snakeQueue.length > 0 ? snakeQueue[snakeQueue.length - 1] : snakeDir;
		if (d === last || isOppositeDir(last, d)) return;
		if (snakeQueue.length < 2) snakeQueue.push(d);
	}

	function spawnSnakeFood() {
		for (let i = 0; i < 80; i++) {
			const fx = Math.floor(snakeRng() * SNAKE_GRID_W);
			const fy = Math.floor(snakeRng() * SNAKE_GRID_H);
			if (snakeSegs.some((s) => s.x === fx && s.y === fy)) continue;
			if (snakeHazards.some((h) => h.x === fx && h.y === fy)) continue;
			const r = snakeRng();
			snakeFood = {
				x: fx,
				y: fy,
				kind: r < 0.2 ? 'unicorn' : r < 0.32 ? 'slow' : 'orb'
			};
			return;
		}
	}

	function startSnakeRun() {
		if (playMode === 'token' && !onPayTokenEntry()) return;
		stopLoop();
		casinoAudio.playChipClack(2);

		snakeHazards = generateDailySnakeHazards(dailySeed);
		snakeRng = createMulberry32(hashSeed(`snake-food:${dailySeed}`));
		snakeSegs = [
			{ x: 7, y: 7 },
			{ x: 6, y: 7 },
			{ x: 5, y: 7 }
		];
		snakeDir = 'R';
		snakeQueue = [];
		snakeRecordedDirs = [];
		snakeTickAccum = 0;
		snakeTickCount = 0;
		snakeCombo = 0;
		snakeLastEatMs = 0;
		snakeShieldReady = false;
		snakeSlowUntilMs = 0;
		currentScore = 0;
		currentStage = 1;
		currentLives = 1;
		comboBadge = '';
		spawnSnakeFood();

		// Load today's #1 PFP ghost replay if present
		const champ = boards.daily.snake[0];
		const parsed = parseSnakeGhostPayload(champ?.ghost_json, dailySeed);
		if (parsed) {
			snakeGhostSteps = decodeGhostSteps(parsed.r);
			snakeGhostName = parsed.u;
			preloadGhostAvatar(parsed.a || champ?.avatar_url);
		} else {
			snakeGhostSteps = [];
			snakeGhostName = '';
		}

		runPhase = 'playing';
		statusBanner = snakeGhostName
			? `Racing @${snakeGhostName}'s ghost! Eat fast for 4× FEVER & Shield!`
			: `Daily seed ${dailySeed} — chain pickups for 4× FEVER & Shield!`;
		lastFrameMs = performance.now();
		rafId = requestAnimationFrame(tickLoop);
	}

	function stepSnake(nowMs: number) {
		if (snakeQueue.length > 0) {
			snakeDir = snakeQueue.shift()!;
		}
		snakeRecordedDirs.push(snakeDir);
		snakeTickCount++;

		const { dx, dy } = dirDelta(snakeDir);
		const head = snakeSegs[0];
		let nx = head.x + dx;
		let ny = head.y + dy;

		const hitWall = nx < 0 || nx >= SNAKE_GRID_W || ny < 0 || ny >= SNAKE_GRID_H;
		const hitHaz = snakeHazards.some((h) => h.x === nx && h.y === ny);
		const hitSelf = snakeSegs.some((s) => s.x === nx && s.y === ny);

		if (hitWall || hitHaz || hitSelf) {
			if (snakeShieldReady) {
				// Fever Shield saves you once!
				snakeShieldReady = false;
				snakeCombo = 0;
				comboBadge = '🛡️ SHIELD BROKEN!';
				casinoAudio.playRevolverDryFire();
				if (hitWall) {
					nx = (nx + SNAKE_GRID_W) % SNAKE_GRID_W;
					ny = (ny + SNAKE_GRID_H) % SNAKE_GRID_H;
				} else if (hitHaz) {
					snakeHazards = snakeHazards.filter((h) => !(h.x === nx && h.y === ny));
				}
			} else {
				finishRun();
				return;
			}
		}

		snakeSegs.unshift({ x: nx, y: ny });
		if (nx === snakeFood.x && ny === snakeFood.y) {
			const withinFever = nowMs - snakeLastEatMs <= SNAKE_FEVER_WINDOW_MS;
			snakeCombo = withinFever ? snakeCombo + 1 : 1;
			snakeLastEatMs = nowMs;
			const mult = computeSnakeFeverMultiplier(snakeCombo);
			const basePts = snakeFood.kind === 'unicorn' ? 90 : snakeFood.kind === 'slow' ? 50 : 30;
			currentScore += Math.round(basePts * mult);

			if (snakeFood.kind === 'slow') {
				snakeSlowUntilMs = nowMs + 4500;
			}
			if (snakeCombo >= 4 && !snakeShieldReady) {
				snakeShieldReady = true;
				comboBadge = `🔥 ${mult}× FEVER + 🛡️ SHIELD!`;
			} else if (snakeCombo >= 2) {
				comboBadge = `🔥 ${mult}× COMBO`;
			} else {
				comboBadge = '';
			}
			casinoAudio.playSlotReelTick(snakeCombo >= 4 ? 760 : 480 + snakeCombo * 60);
			spawnSnakeFood();
		} else {
			snakeSegs.pop();
			if (snakeCombo > 0 && nowMs - snakeLastEatMs > SNAKE_FEVER_WINDOW_MS) {
				snakeCombo = 0;
				comboBadge = snakeShieldReady ? '🛡️ SHIELD READY' : '';
			}
		}
	}

	function drawSnake(nowMs: number) {
		const ctx = crtCanvas?.getContext('2d');
		if (!ctx) return;

		ctx.fillStyle = '#070914';
		ctx.fillRect(0, 0, CW, CH);

		// Subtle CRT grid
		ctx.strokeStyle = 'rgba(0, 229, 255, 0.08)';
		ctx.lineWidth = 1;
		for (let x = 0; x <= CW; x += CELL) {
			ctx.beginPath();
			ctx.moveTo(x, 0);
			ctx.lineTo(x, CH);
			ctx.stroke();
		}
		for (let y = 0; y <= CH; y += CELL) {
			ctx.beginPath();
			ctx.moveTo(0, y);
			ctx.lineTo(CW, y);
			ctx.stroke();
		}

		// Hazards
		for (const h of snakeHazards) {
			const hx = h.x * CELL;
			const hy = h.y * CELL;
			ctx.fillStyle = '#450a0a';
			ctx.fillRect(hx + 2, hy + 2, CELL - 4, CELL - 4);
			ctx.strokeStyle = '#ff2e63';
			ctx.lineWidth = 1.5;
			ctx.strokeRect(hx + 2, hy + 2, CELL - 4, CELL - 4);
		}

		// Ghost trail of #1 Daily Champion
		if (snakeGhostSteps.length > 0 && runPhase !== 'idle') {
			const gSegs = computeGhostSnakeAtTick(
				snakeGhostSteps,
				snakeTickCount,
				7,
				7,
				5,
				SNAKE_GRID_W,
				SNAKE_GRID_H
			);
			ctx.save();
			ctx.globalAlpha = 0.42;
			for (let i = gSegs.length - 1; i >= 0; i--) {
				const s = gSegs[i];
				ctx.fillStyle = i === 0 ? '#fde047' : '#38bdf8';
				ctx.fillRect(s.x * CELL + 4, s.y * CELL + 4, CELL - 8, CELL - 8);
			}
			if (gSegs[0] && ghostAvatarImg) {
				ctx.globalAlpha = 0.72;
				ctx.beginPath();
				ctx.arc(gSegs[0].x * CELL + CELL / 2, gSegs[0].y * CELL + CELL / 2, 9, 0, Math.PI * 2);
				ctx.save();
				ctx.clip();
				ctx.drawImage(ghostAvatarImg, gSegs[0].x * CELL + 2, gSegs[0].y * CELL + 2, 18, 18);
				ctx.restore();
			}
			ctx.restore();
		}

		// Food
		const pulse = Math.sin(nowMs / 150) * 1.6;
		const fx = snakeFood.x * CELL + CELL / 2;
		const fy = snakeFood.y * CELL + CELL / 2;
		ctx.font = '15px sans-serif';
		ctx.textAlign = 'center';
		ctx.textBaseline = 'middle';
		const icon = snakeFood.kind === 'unicorn' ? '🦄' : snakeFood.kind === 'slow' ? '🧲' : '🟣';
		ctx.fillText(icon, fx, fy + pulse * 0.4);

		// Local Snake
		const isFever = snakeCombo >= 4;
		for (let i = snakeSegs.length - 1; i >= 0; i--) {
			const s = snakeSegs[i];
			const x = s.x * CELL + 2;
			const y = s.y * CELL + 2;
			const sz = CELL - 4;
			if (i === 0) {
				ctx.fillStyle = isFever ? '#fde047' : '#00ff88';
			} else {
				const t = i / Math.max(1, snakeSegs.length);
				ctx.fillStyle = isFever ? `rgba(251, 191, 36, ${1 - t * 0.5})` : `rgba(0, 229, 255, ${1 - t * 0.55})`;
			}
			ctx.fillRect(x, y, sz, sz);
			if (i === 0 && snakeShieldReady) {
				ctx.strokeStyle = '#38bdf8';
				ctx.lineWidth = 2;
				ctx.strokeRect(x - 1, y - 1, sz + 2, sz + 2);
			}
		}
	}

	// --- NEON BREAKER ---
	function spawnSparks(x: number, y: number, color: string, count = 8) {
		for (let i = 0; i < count; i++) {
			const ang = Math.random() * Math.PI * 2;
			const spd = 40 + Math.random() * 110;
			sparks.push({ x, y, vx: Math.cos(ang) * spd, vy: Math.sin(ang) * spd, color, life: 0.35 });
		}
	}

	function resetBallOnPaddle() {
		balls = [{ x: paddleX + paddleW / 2, y: CH - 34, vx: 165 * (Math.random() > 0.5 ? 1 : -1), vy: -215 }];
	}

	function startBreakerRun() {
		if (playMode === 'token' && !onPayTokenEntry()) return;
		stopLoop();
		casinoAudio.playChipClack(2);

		currentScore = 0;
		currentStage = 1;
		currentLives = 3;
		breakerCombo = 0;
		comboBadge = '';
		paddleW = 76;
		paddleX = (CW - paddleW) / 2;
		wideUntilMs = 0;
		fireUntilMs = 0;
		capsules = [];
		sparks = [];
		bricks = generateBreakerWave(1, dailySeed);
		resetBallOnPaddle();
		runPhase = 'playing';
		statusBanner = `Stage 1 — Daily seed ${dailySeed}! Reach Stage 3 for the Cyber Boss Core!`;
		lastFrameMs = performance.now();
		rafId = requestAnimationFrame(tickLoop);
	}

	function stepBreaker(dtSec: number, nowMs: number) {
		if (breakerKeysLeft) paddleX -= 330 * dtSec;
		if (breakerKeysRight) paddleX += 330 * dtSec;
		paddleW = nowMs < wideUntilMs ? 114 : 76;
		paddleX = Math.max(4, Math.min(CW - paddleW - 4, paddleX));
		const fireActive = nowMs < fireUntilMs;

		// Capsules
		const nextCaps: BreakerCapsule[] = [];
		for (const cap of capsules) {
			cap.y += cap.vy * dtSec;
			if (cap.y >= CH - 24 && cap.y <= CH - 6 && cap.x >= paddleX - 6 && cap.x <= paddleX + paddleW + 6) {
				casinoAudio.playChipClack(2);
				if (cap.kind === 'multi' && balls.length < 3) {
					const ref = balls[0] || { x: paddleX + paddleW / 2, y: CH - 40, vx: 160, vy: -210 };
					balls.push({ x: ref.x, y: ref.y, vx: -ref.vx * 1.05, vy: ref.vy });
					comboBadge = '⚡ MULTI-BALL!';
				} else if (cap.kind === 'fire') {
					fireUntilMs = nowMs + 6000;
					comboBadge = '🔥 PIERCE BALL!';
				} else if (cap.kind === 'wide') {
					wideUntilMs = nowMs + 8000;
					comboBadge = '🧲 WIDE PADDLE!';
				} else if (cap.kind === 'bonus') {
					currentScore += 150;
					comboBadge = '💎 +150 BONUS!';
				}
			} else if (cap.y < CH + 20) {
				nextCaps.push(cap);
			}
		}
		capsules = nextCaps;

		// Balls
		const aliveBalls: BreakerBall[] = [];
		for (const ball of balls) {
			ball.x += ball.vx * dtSec;
			ball.y += ball.vy * dtSec;

			if (ball.x <= 6) {
				ball.x = 6;
				ball.vx = Math.abs(ball.vx);
			} else if (ball.x >= CW - 6) {
				ball.x = CW - 6;
				ball.vx = -Math.abs(ball.vx);
			}
			if (ball.y <= 6) {
				ball.y = 6;
				ball.vy = Math.abs(ball.vy);
			}

			// Paddle bounce
			if (
				ball.vy > 0 &&
				ball.y >= CH - 24 &&
				ball.y <= CH - 10 &&
				ball.x >= paddleX - 5 &&
				ball.x <= paddleX + paddleW + 5
			) {
				const norm = (ball.x - (paddleX + paddleW / 2)) / (paddleW / 2);
				const spd = Math.min(340, Math.hypot(ball.vx, ball.vy) * 1.015);
				const angle = norm * 1.1;
				ball.vx = Math.sin(angle) * spd;
				ball.vy = -Math.max(180, Math.cos(angle) * spd);
				ball.y = CH - 25;
				breakerCombo = 0;
				casinoAudio.playSlotReelTick(340);
			}

			// Brick collisions
			for (let i = bricks.length - 1; i >= 0; i--) {
				const b = bricks[i];
				if (
					ball.x >= b.x - 5 &&
					ball.x <= b.x + b.w + 5 &&
					ball.y >= b.y - 5 &&
					ball.y <= b.y + b.h + 5
				) {
					if (!fireActive) ball.vy = -ball.vy;
					b.hp -= fireActive ? 2 : 1;
					breakerCombo++;
					if (b.hp <= 0) {
						const earned = computeBreakerComboPoints(b.pts, breakerCombo);
						currentScore += earned;
						spawnSparks(b.x + b.w / 2, b.y + b.h / 2, b.color, b.kind === 'boss' ? 16 : 8);
						if (b.kind === 'boss') breakerShake = 6;
						if (Math.random() < (b.kind === 'gold' ? 0.55 : 0.16)) {
							const kinds: Array<BreakerCapsule['kind']> = ['multi', 'fire', 'wide', 'bonus'];
							capsules.push({
								x: b.x + b.w / 2,
								y: b.y + b.h / 2,
								vy: 115,
								kind: kinds[Math.floor(Math.random() * kinds.length)]
							});
						}
						bricks.splice(i, 1);
						casinoAudio.playSlotReelTick(Math.min(1100, 460 + breakerCombo * 40));
					} else {
						currentScore += 15;
						spawnSparks(ball.x, ball.y, '#ffffff', 5);
						casinoAudio.playSlotReelTick(400);
					}
					if (breakerCombo >= 3) comboBadge = `⚡ ${breakerCombo} HIT COMBO!`;
					break;
				}
			}

			if (ball.y < CH + 12) aliveBalls.push(ball);
		}
		balls = aliveBalls;

		// Sparks
		sparks = sparks
			.map((sp) => ({ ...sp, x: sp.x + sp.vx * dtSec, y: sp.y + sp.vy * dtSec, life: sp.life - dtSec }))
			.filter((sp) => sp.life > 0);
		breakerShake = Math.max(0, breakerShake - dtSec * 24);

		// Stage clear!
		if (bricks.length === 0) {
			const stageBonus = 150 + currentStage * 50;
			currentScore += stageBonus;
			currentStage++;
			currentLives = Math.min(4, currentLives + 1);
			bricks = generateBreakerWave(currentStage, dailySeed);
			resetBallOnPaddle();
			comboBadge = `STAGE ${currentStage}! +${stageBonus}`;
			statusBanner = currentStage >= 3 ? `⚠️ Stage ${currentStage}: CYBER BOSS CORE!` : `⚡ Stage ${currentStage} unleashed!`;
			casinoAudio.playWinFanfare('small');
			return;
		}

		// Lost all balls
		if (balls.length === 0) {
			currentLives--;
			breakerCombo = 0;
			if (currentLives <= 0) {
				finishRun();
			} else {
				casinoAudio.playRevolverDryFire();
				resetBallOnPaddle();
			}
		}
	}

	function drawBreaker(nowMs: number) {
		const ctx = crtCanvas?.getContext('2d');
		if (!ctx) return;

		ctx.save();
		if (breakerShake > 0.2) {
			ctx.translate((Math.random() - 0.5) * breakerShake, (Math.random() - 0.5) * breakerShake);
		}
		ctx.fillStyle = '#070914';
		ctx.fillRect(0, 0, CW, CH);

		// Bricks
		for (const b of bricks) {
			ctx.fillStyle = b.hp === 1 && b.kind === 'armored' ? '#fb7185' : b.color;
			ctx.fillRect(b.x, b.y, b.w, b.h);
			ctx.strokeStyle = b.kind === 'boss' ? '#ffffff' : 'rgba(0,0,0,0.6)';
			ctx.lineWidth = b.kind === 'boss' ? 2 : 1;
			ctx.strokeRect(b.x, b.y, b.w, b.h);
			if (b.hp > 1) {
				ctx.fillStyle = '#000000';
				ctx.font = 'bold 9px monospace';
				ctx.textAlign = 'center';
				ctx.textBaseline = 'middle';
				ctx.fillText(String(b.hp), b.x + b.w / 2, b.y + b.h / 2 + 0.5);
			}
		}

		// Capsules
		ctx.font = '13px sans-serif';
		ctx.textAlign = 'center';
		ctx.textBaseline = 'middle';
		for (const c of capsules) {
			const ico = c.kind === 'multi' ? '⚡' : c.kind === 'fire' ? '🔥' : c.kind === 'wide' ? '🧲' : '💎';
			ctx.fillText(ico, c.x, c.y);
		}

		// Paddle
		ctx.fillStyle = nowMs < wideUntilMs ? '#38bdf8' : '#00ff88';
		ctx.fillRect(paddleX, CH - 20, paddleW, 10);
		ctx.strokeStyle = '#ffffff';
		ctx.strokeRect(paddleX, CH - 20, paddleW, 10);

		// Balls
		const fireActive = nowMs < fireUntilMs;
		for (const ball of balls) {
			ctx.fillStyle = fireActive ? '#f97316' : '#ffffff';
			ctx.beginPath();
			ctx.arc(ball.x, ball.y, 5.5, 0, Math.PI * 2);
			ctx.fill();
		}

		// Sparks
		for (const sp of sparks) {
			ctx.globalAlpha = Math.max(0, sp.life / 0.35);
			ctx.fillStyle = sp.color;
			ctx.fillRect(sp.x, sp.y, 3, 3);
		}
		ctx.restore();
	}

	function tickLoop(nowMs: number) {
		if (runPhase !== 'playing') return;
		const dtSec = Math.min(0.05, Math.max(0.001, (nowMs - lastFrameMs) / 1000));
		lastFrameMs = nowMs;

		if (activeCab === 'snake') {
			const stepMs = computeSnakeTickMs(currentScore, nowMs < snakeSlowUntilMs);
			snakeTickAccum += dtSec * 1000;
			if (snakeTickAccum >= stepMs) {
				snakeTickAccum -= stepMs;
				stepSnake(nowMs);
			}
			drawSnake(nowMs);
		} else {
			stepBreaker(dtSec, nowMs);
			drawBreaker(nowMs);
		}

		if (runPhase === 'playing') {
			rafId = requestAnimationFrame(tickLoop);
		}
	}

	async function finishRun() {
		stopLoop();
		runPhase = 'ended';
		casinoAudio.playRevolverDryFire();

		const ghostJson =
			activeCab === 'snake'
				? (buildSnakeGhostPayload(
						dailySeed,
						myUsername,
						myAvatarUrl,
						snakeRecordedDirs
					) as unknown as Record<string, unknown>)
				: null;

		const beatTarget = currentScore >= activeTarget;
		statusBanner = beatTarget
			? `🏆 Target crushed! ${currentScore} pts (Target ${activeTarget})`
			: `Game Over — ${currentScore} pts (Target ${activeTarget})`;

		await onRunCompleted({
			gameId: activeCab,
			score: currentScore,
			targetScore: activeTarget,
			playMode,
			ghostJson
		});
	}

	function switchCabinet(next: ArcadeCabinetId) {
		stopLoop();
		activeCab = next;
		runPhase = 'idle';
		currentScore = 0;
		comboBadge = '';
		statusBanner =
			next === 'snake'
				? `Hyper Snake '98 — Daily seed ${dailySeed}`
				: `Neon Breaker Overdrive — Daily seed ${dailySeed}`;
		if (next === 'snake') drawSnake(performance.now());
		else {
			bricks = generateBreakerWave(1, dailySeed);
			drawBreaker(performance.now());
		}
	}

	function handleStart() {
		if (activeCab === 'snake') startSnakeRun();
		else startBreakerRun();
	}

	function handlePointerMove(e: MouseEvent | TouchEvent) {
		if (activeCab !== 'breaker' || !crtCanvas) return;
		const rect = crtCanvas.getBoundingClientRect();
		const clientX = 'touches' in e ? e.touches[0].clientX : e.clientX;
		const relX = ((clientX - rect.left) / rect.width) * CW;
		paddleX = Math.max(4, Math.min(CW - paddleW - 4, relX - paddleW / 2));
	}

	function handleTouchStart(e: TouchEvent) {
		if (activeCab === 'snake' && e.touches[0]) {
			touchStartPos = { x: e.touches[0].clientX, y: e.touches[0].clientY };
		}
	}

	function handleTouchEnd(e: TouchEvent) {
		if (activeCab !== 'snake' || !touchStartPos || !e.changedTouches[0]) return;
		const dx = e.changedTouches[0].clientX - touchStartPos.x;
		const dy = e.changedTouches[0].clientY - touchStartPos.y;
		touchStartPos = null;
		if (Math.hypot(dx, dy) < 16) return;
		if (Math.abs(dx) > Math.abs(dy)) queueSnakeDir(dx > 0 ? 'R' : 'L');
		else queueSnakeDir(dy > 0 ? 'D' : 'U');
	}

	function handleKeyDown(e: KeyboardEvent) {
		const tag = (e.target as HTMLElement | null)?.tagName;
		if (tag === 'INPUT' || tag === 'TEXTAREA') return;
		if (e.code === 'Escape') {
			e.preventDefault();
			onClose();
			return;
		}
		if (activeCab === 'snake') {
			if (e.code === 'ArrowUp' || e.code === 'KeyW') { e.preventDefault(); queueSnakeDir('U'); }
			else if (e.code === 'ArrowDown' || e.code === 'KeyS') { e.preventDefault(); queueSnakeDir('D'); }
			else if (e.code === 'ArrowLeft' || e.code === 'KeyA') { e.preventDefault(); queueSnakeDir('L'); }
			else if (e.code === 'ArrowRight' || e.code === 'KeyD') { e.preventDefault(); queueSnakeDir('R'); }
		} else {
			if (e.code === 'ArrowLeft' || e.code === 'KeyA') { e.preventDefault(); breakerKeysLeft = true; }
			else if (e.code === 'ArrowRight' || e.code === 'KeyD') { e.preventDefault(); breakerKeysRight = true; }
		}
		if (e.code === 'Space' && runPhase !== 'playing' && !e.repeat) {
			e.preventDefault();
			handleStart();
		}
	}

	function handleKeyUp(e: KeyboardEvent) {
		if (e.code === 'ArrowLeft' || e.code === 'KeyA') breakerKeysLeft = false;
		if (e.code === 'ArrowRight' || e.code === 'KeyD') breakerKeysRight = false;
	}

	onMount(() => {
		activeCab = initialCabinet;
		window.addEventListener('keydown', handleKeyDown);
		window.addEventListener('keyup', handleKeyUp);
		switchCabinet(initialCabinet);
	});

	onDestroy(() => {
		stopLoop();
		window.removeEventListener('keydown', handleKeyDown);
		window.removeEventListener('keyup', handleKeyUp);
	});
</script>

<!-- svelte-ignore a11y_click_events_have_key_events -->
<!-- svelte-ignore a11y_no_static_element_interactions -->
<div class="arc-overlay" onclick={onClose}>
	<div class="arc-window win98-window" onclick={(e) => e.stopPropagation()}>
		<div class="arc-titlebar">
			<div class="t-left">
				<span class="t-main">🕹️ UWU ARCADE — 2-CABINET CRT LOUNGE</span>
				<span class="seed-pill">📅 {dailySeed}</span>
			</div>
			<div class="t-right">
				<span class="pot-pill">🏆 POT: {dailyPot.toLocaleString()}</span>
				<span class="bal-pill">🪙 {chips.toLocaleString()}</span>
				<button type="button" class="win98-close-btn" onclick={onClose} title="Close (ESC)">✕</button>
			</div>
		</div>

		<div class="arc-body">
			<!-- Cabinet Tabs & Play Mode -->
			<div class="arc-top-bar">
				<div class="cab-tabs">
					<button
						type="button"
						class="cab-btn {activeCab === 'snake' ? 'active' : ''}"
						onclick={() => switchCabinet('snake')}
					>
						🐍 Hyper Snake '98
					</button>
					<button
						type="button"
						class="cab-btn {activeCab === 'breaker' ? 'active' : ''}"
						onclick={() => switchCabinet('breaker')}
					>
						🧱 Neon Breaker Overdrive
					</button>
				</div>

				<div class="mode-toggle">
					<button
						type="button"
						class="m-btn {playMode === 'free' ? 'active' : ''}"
						disabled={runPhase === 'playing'}
						onclick={() => (playMode = 'free')}
					>
						🆓 Free
					</button>
					<button
						type="button"
						class="m-btn token {playMode === 'token' ? 'active' : ''}"
						disabled={runPhase === 'playing'}
						onclick={() => (playMode = 'token')}
					>
						🪙 Token ({ARCADE_TOKEN_COST} → +{ARCADE_TARGET_PAYOUT}/+{ARCADE_TARGET_PAYOUT + ARCADE_CHAMPION_BONUS})
					</button>
				</div>
			</div>

			<div class="arc-grid">
				<!-- LEFT: CRT CABINET -->
				<div class="crt-panel">
					<div class="crt-hud">
						<span>SCORE: <strong>{currentScore}</strong></span>
						<span>TARGET: <strong>{activeTarget}</strong></span>
						{#if activeCab === 'breaker'}
							<span>STAGE: <strong>{currentStage}</strong></span>
							<span>❤️ <strong>{currentLives}</strong></span>
						{/if}
						{#if comboBadge}
							<span class="combo-pill">{comboBadge}</span>
						{/if}
					</div>

					<div class="crt-frame">
						<canvas
							bind:this={crtCanvas}
							width={CW}
							height={CH}
							class="crt-canvas"
							onmousemove={handlePointerMove}
							ontouchmove={handlePointerMove}
							ontouchstart={handleTouchStart}
							ontouchend={handleTouchEnd}
						></canvas>
						<div class="crt-scanlines" aria-hidden="true"></div>

						{#if runPhase !== 'playing'}
							<div class="crt-overlay">
								<div class="crt-title">
									{runPhase === 'ended'
										? currentScore >= activeTarget
											? '🏆 TARGET BEAT!'
											: '💀 GAME OVER'
										: activeCab === 'snake'
											? "🐍 HYPER SNAKE '98"
											: '🧱 NEON BREAKER'}
								</div>
								<div class="crt-sub">{statusBanner}</div>
								<button
									type="button"
									class="start-btn"
									disabled={playMode === 'token' && chips < ARCADE_TOKEN_COST}
									onclick={handleStart}
								>
									{runPhase === 'ended' ? '🔁 PLAY AGAIN [SPACE]' : '▶️ INSERT COIN / START [SPACE]'}
								</button>
							</div>
						{/if}
					</div>

					{#if activeCab === 'snake'}
						<div class="dpad-row">
							<button type="button" class="dp-btn" onclick={() => queueSnakeDir('U')}>▲</button>
							<button type="button" class="dp-btn" onclick={() => queueSnakeDir('L')}>◀</button>
							<button type="button" class="dp-btn" onclick={() => queueSnakeDir('D')}>▼</button>
							<button type="button" class="dp-btn" onclick={() => queueSnakeDir('R')}>▶</button>
						</div>
					{/if}
				</div>

				<!-- RIGHT: BOUNTY & LEADERBOARD -->
				<aside class="lb-panel">
					<div class="bounty-card">
						{#if dailyChamp}
							<div class="bounty-head">🎯 DAILY BOUNTY</div>
							<div class="bounty-text">
								Beat <strong>@{dailyChamp.username}</strong> ({dailyChamp.score} pts) in Token Mode for
								<strong>+{ARCADE_CHAMPION_BONUS} $UWU</strong> bonus!
							</div>
						{:else}
							<div class="bounty-head">👑 FIRST BLOOD</div>
							<div class="bounty-text">
								Set today's #1 {dailySeed} record in Token Mode to claim the crown &amp; hologram!
							</div>
						{/if}
					</div>

					<div class="scope-tabs">
						<button
							type="button"
							class="sc-btn {boardScope === 'daily' ? 'active' : ''}"
							onclick={() => (boardScope = 'daily')}
						>
							📅 Daily ({dailyPeriod.slice(6)})
						</button>
						<button
							type="button"
							class="sc-btn {boardScope === 'alltime' ? 'active' : ''}"
							onclick={() => (boardScope = 'alltime')}
						>
							🏆 All-Time
						</button>
					</div>

					<div class="lb-list">
						{#if activeList.length === 0}
							<div class="lb-empty">No runs posted yet — be #1!</div>
						{:else}
							{#each activeList as row, i (row.username)}
								<div class="lb-row {row.username === myUsername.replace(/^@/, '').toLowerCase() ? 'me' : ''}">
									<span class="lb-rank">{i === 0 ? '👑' : i === 1 ? '🥈' : i === 2 ? '🥉' : `#${i + 1}`}</span>
									<span class="lb-user">
										@{row.username}
										{#if activeCab === 'snake' && row.ghost_json && typeof row.ghost_json === 'object' && 'r' in row.ghost_json}
											<span title="Has ghost replay">👻</span>
										{/if}
									</span>
									<span class="lb-score">{row.score.toLocaleString()}</span>
								</div>
							{/each}
						{/if}
					</div>
				</aside>
			</div>
		</div>
	</div>
</div>

<style>
	.arc-overlay {
		position: absolute;
		inset: 0;
		z-index: 48;
		background: rgba(5, 3, 14, 0.8);
		display: flex;
		align-items: center;
		justify-content: center;
		padding: 8px;
	}

	.arc-window {
		width: min(860px, 98%);
		max-height: 95%;
		display: flex;
		flex-direction: column;
		background: #c0c0c0;
		border-top: 2px solid #ffffff;
		border-left: 2px solid #ffffff;
		border-right: 2px solid #404040;
		border-bottom: 2px solid #404040;
		box-shadow: 0 0 0 1px #000000, 0 14px 36px rgba(0, 0, 0, 0.85);
		overflow: hidden;
	}

	.arc-titlebar {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 8px;
		padding: 4px 7px;
		background: linear-gradient(90deg, #0b1120 0%, #0e7490 55%, #047857 100%);
		color: #ffffff;
		flex-shrink: 0;
	}

	.t-left,
	.t-right {
		display: flex;
		align-items: center;
		gap: 6px;
		min-width: 0;
	}

	.t-main { font-size: 11.5px; font-weight: 900; white-space: nowrap; }
	.seed-pill,
	.pot-pill,
	.bal-pill {
		font-size: 9.5px;
		font-weight: 900;
		font-family: monospace;
		padding: 1px 6px;
		background: rgba(0, 0, 0, 0.45);
		border: 1px solid rgba(255, 255, 255, 0.35);
		white-space: nowrap;
	}
	.pot-pill { color: #fde047; }
	.bal-pill { color: #00ff88; }

	.win98-close-btn {
		width: 20px;
		height: 18px;
		background: #c0c0c0;
		color: #000000;
		border-top: 2px solid #ffffff;
		border-left: 2px solid #ffffff;
		border-right: 2px solid #404040;
		border-bottom: 2px solid #404040;
		font-size: 10px;
		font-weight: 900;
		cursor: pointer;
	}

	.arc-body {
		flex: 1 1 auto;
		min-height: 0;
		overflow-y: auto;
		padding: 7px;
		display: flex;
		flex-direction: column;
		gap: 7px;
	}

	.arc-top-bar {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 6px;
		flex-wrap: wrap;
	}

	.cab-tabs,
	.mode-toggle {
		display: flex;
		gap: 4px;
		flex-wrap: wrap;
	}

	.cab-btn,
	.m-btn {
		padding: 4px 9px;
		font-family: inherit;
		font-size: 10.5px;
		font-weight: 900;
		background: #d4d0c8;
		color: #000000;
		border-top: 2px solid #ffffff;
		border-left: 2px solid #ffffff;
		border-right: 2px solid #404040;
		border-bottom: 2px solid #404040;
		cursor: pointer;
	}

	.cab-btn.active { background: #1e1b4b; color: #00ffff; }
	.m-btn.active { background: #064e3b; color: #6ee7b7; }
	.m-btn.token.active { background: #78350f; color: #fde047; }
	.m-btn:disabled { opacity: 0.45; cursor: not-allowed; }

	.arc-grid {
		display: grid;
		grid-template-columns: minmax(0, 1.6fr) minmax(220px, 0.9fr);
		gap: 8px;
		align-items: start;
	}

	.crt-panel {
		display: flex;
		flex-direction: column;
		gap: 5px;
		background: #0d111d;
		border-top: 2px solid #404040;
		border-left: 2px solid #404040;
		border-right: 2px solid #ffffff;
		border-bottom: 2px solid #ffffff;
		padding: 6px;
	}

	.crt-hud {
		display: flex;
		align-items: center;
		gap: 10px;
		flex-wrap: wrap;
		font-family: monospace;
		font-size: 10.5px;
		color: #cbd5e1;
	}

	.crt-hud strong { color: #00ff88; }
	.combo-pill {
		margin-left: auto;
		background: #ca8a04;
		color: #000000;
		padding: 1px 5px;
		font-weight: 900;
	}

	.crt-frame {
		position: relative;
		width: 100%;
		aspect-ratio: 440 / 308;
		background: #05070e;
		border: 2px solid #00e5ff;
		overflow: hidden;
	}

	.crt-canvas {
		width: 100%;
		height: 100%;
		display: block;
		touch-action: none;
		cursor: crosshair;
	}

	.crt-scanlines {
		position: absolute;
		inset: 0;
		pointer-events: none;
		background: repeating-linear-gradient(
			to bottom,
			transparent 0px,
			transparent 2px,
			rgba(0, 0, 0, 0.16) 3px
		);
	}

	.crt-overlay {
		position: absolute;
		inset: 0;
		display: flex;
		flex-direction: column;
		align-items: center;
		justify-content: center;
		gap: 8px;
		padding: 14px;
		text-align: center;
		background: rgba(5, 7, 16, 0.78);
	}

	.crt-title {
		font-size: 18px;
		font-weight: 900;
		color: #00ffff;
		text-shadow: 0 0 12px rgba(0, 255, 255, 0.8);
	}

	.crt-sub {
		font-size: 11px;
		color: #e2e8f0;
		max-width: 340px;
	}

	.start-btn {
		padding: 7px 14px;
		font-family: inherit;
		font-size: 11.5px;
		font-weight: 900;
		background: #15803d;
		color: #fef08a;
		border-top: 2px solid #ffffff;
		border-left: 2px solid #ffffff;
		border-right: 2px solid #404040;
		border-bottom: 2px solid #404040;
		cursor: pointer;
	}

	.start-btn:disabled { opacity: 0.45; cursor: not-allowed; }

	.dpad-row {
		display: flex;
		justify-content: center;
		gap: 6px;
	}

	.dp-btn {
		width: 38px;
		height: 28px;
		background: #1e293b;
		color: #00ffff;
		border: 1px solid #00ffff;
		font-weight: 900;
		cursor: pointer;
	}

	/* RIGHT SIDEBAR */
	.lb-panel {
		display: flex;
		flex-direction: column;
		gap: 6px;
	}

	.bounty-card {
		background: #1f0e2e;
		border: 2px solid #fde047;
		padding: 7px 8px;
		color: #f8fafc;
	}

	.bounty-head {
		font-size: 10px;
		font-weight: 900;
		color: #fde047;
		margin-bottom: 2px;
	}

	.bounty-text {
		font-size: 10.5px;
		line-height: 1.35;
	}

	.scope-tabs {
		display: flex;
		gap: 4px;
	}

	.sc-btn {
		flex: 1;
		padding: 3px 6px;
		font-family: inherit;
		font-size: 10px;
		font-weight: 800;
		background: #d4d0c8;
		color: #000000;
		border-top: 2px solid #ffffff;
		border-left: 2px solid #ffffff;
		border-right: 2px solid #404040;
		border-bottom: 2px solid #404040;
		cursor: pointer;
	}

	.sc-btn.active { background: #0f172a; color: #00ff88; }

	.lb-list {
		background: #0d111d;
		border-top: 2px solid #404040;
		border-left: 2px solid #404040;
		border-right: 2px solid #ffffff;
		border-bottom: 2px solid #ffffff;
		padding: 5px;
		display: flex;
		flex-direction: column;
		gap: 3px;
		max-height: 245px;
		overflow-y: auto;
	}

	.lb-empty {
		font-size: 10.5px;
		color: #94a3b8;
		text-align: center;
		padding: 12px 6px;
	}

	.lb-row {
		display: flex;
		align-items: center;
		gap: 6px;
		padding: 4px 6px;
		background: #161d31;
		color: #e2e8f0;
		font-size: 10.5px;
	}

	.lb-row.me {
		border: 1px solid #00ff88;
		background: #0b2d26;
	}

	.lb-rank { width: 24px; text-align: center; font-weight: 900; }
	.lb-user { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
	.lb-score { font-family: monospace; font-weight: 900; color: #fde047; }

	@container mmo (max-width: 680px) {
		.arc-grid {
			grid-template-columns: 1fr;
		}
		.seed-pill,
		.pot-pill {
			display: none;
		}
	}
</style>
