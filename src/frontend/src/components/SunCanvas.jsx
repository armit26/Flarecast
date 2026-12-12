import { useEffect, useRef } from 'react';

/**
 * Enhanced real-time procedural Sun + Curved Magnetic Coronal Flares + Random Shooting Stars.
 * Optimized with zero per-frame ctx.filter calls and smooth layout transition between
 * Landing Hero mode and Dashboard mode.
 */
export default function SunCanvas({ viewMode = 'landing', flareIntensity = 0.34 }) {
  const canvasRef = useRef(null);
  const modeRef = useRef(viewMode);
  const probRef = useRef(flareIntensity);

  useEffect(() => {
    modeRef.current = viewMode;
  }, [viewMode]);

  useEffect(() => {
    probRef.current = flareIntensity;
  }, [flareIntensity]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return undefined;
    const ctx = canvas.getContext('2d', { alpha: true });

    const reducedMotionQuery = window.matchMedia
      ? window.matchMedia('(prefers-reduced-motion: reduce)')
      : { matches: false };

    let W = window.innerWidth;
    let H = window.innerHeight;
    let sunX = 0;
    let sunY = H * 0.5;
    let sunR = 260;
    let targetSunX = 0;
    let targetSunY = H * 0.5;
    let targetSunR = 260;

    let pointerX = 0;
    let pointerY = 0;
    let parallaxX = 0;
    let parallaxY = 0;

    // ── 1. SEAMLESS SOLAR GRANULATION + FACULAE + SUNSPOT CLUSTERS ──
    const TEX_W = 360;
    const TEX_H = 180;
    const texData = new Float32Array(TEX_W * TEX_H);

    function hash2(ix, iy, periodX) {
      const x = ((ix % periodX) + periodX) % periodX;
      let n = Math.imul(x, 374761393) + Math.imul(iy, 668265263);
      n = (n ^ (n >>> 13)) >>> 0;
      n = Math.imul(n, 1274126177) >>> 0;
      return ((n ^ (n >>> 16)) >>> 0) / 4294967295;
    }

    function smoothNoise(u, v, freqX, freqY) {
      const x = u * freqX;
      const y = v * freqY;
      const x0 = Math.floor(x);
      const y0 = Math.floor(y);
      const fx = x - x0;
      const fy = y - y0;
      const sx = fx * fx * (3 - 2 * fx);
      const sy = fy * fy * (3 - 2 * fy);
      const n00 = hash2(x0, y0, freqX);
      const n10 = hash2(x0 + 1, y0, freqX);
      const n01 = hash2(x0, y0 + 1, freqX);
      const n11 = hash2(x0 + 1, y0 + 1, freqX);
      const nx0 = n00 + (n10 - n00) * sx;
      const nx1 = n01 + (n11 - n01) * sx;
      return nx0 + (nx1 - nx0) * sy;
    }

    const pores = [
      { u: 0.14, v: 0.43, rx: 0.012, ry: 0.014, depth: 0.54 },
      { u: 0.155, v: 0.44, rx: 0.007, ry: 0.008, depth: 0.36 },
      { u: 0.48, v: 0.57, rx: 0.014, ry: 0.012, depth: 0.58 },
      { u: 0.498, v: 0.562, rx: 0.008, ry: 0.009, depth: 0.42 },
      { u: 0.512, v: 0.575, rx: 0.005, ry: 0.006, depth: 0.30 },
      { u: 0.78, v: 0.39, rx: 0.010, ry: 0.012, depth: 0.50 },
      { u: 0.795, v: 0.398, rx: 0.006, ry: 0.007, depth: 0.32 }
    ];

    for (let y = 0; y < TEX_H; y++) {
      const v = y / TEX_H;
      for (let x = 0; x < TEX_W; x++) {
        const u = x / TEX_W;
        const warpU = u + 0.02 * (smoothNoise(u, v, 10, 5) - 0.5);
        const warpV = v + 0.02 * (smoothNoise(u + 0.37, v + 0.19, 10, 5) - 0.5);
        let val =
          0.38 * smoothNoise(warpU, warpV, 16, 8) +
          0.32 * smoothNoise(warpU, warpV, 36, 18) +
          0.20 * smoothNoise(warpU, warpV, 72, 36) +
          0.10 * smoothNoise(warpU, warpV, 140, 70);

        const plageMask = Math.max(0, smoothNoise(u, v, 14, 7) - 0.56) * 1.45;
        const eqBand = Math.exp(-Math.pow((v - 0.5) / 0.22, 2));
        val += plageMask * eqBand * 0.24;

        for (const p of pores) {
          let du = Math.abs(u - p.u);
          if (du > 0.5) du = 1 - du;
          const dv = v - p.v;
          const d = Math.hypot(du / p.rx, dv / p.ry);
          if (d < 1.35) {
            const k = Math.max(0, 1 - d / 1.35);
            val -= k * k * p.depth;
          }
        }
        texData[y * TEX_W + x] = Math.max(0.02, Math.min(1, val));
      }
    }

    // 156x156 orthographic sphere upscaled bilinearly for soft telescope bloom
    const DISC_SZ = 156;
    const discCanvas = document.createElement('canvas');
    discCanvas.width = DISC_SZ;
    discCanvas.height = DISC_SZ;
    const discCtx = discCanvas.getContext('2d');
    const discImg = discCtx.createImageData(DISC_SZ, DISC_SZ);
    const half = DISC_SZ / 2;
    const sphereLUT = [];

    for (let py = 0; py < DISC_SZ; py++) {
      const ny = (py - half) / (half - 2);
      for (let px = 0; px < DISC_SZ; px++) {
        const nx = (px - half) / (half - 2);
        const r2 = nx * nx + ny * ny;
        if (r2 <= 1.0) {
          const nz = Math.sqrt(1.0 - r2);
          const lat = Math.asin(ny);
          const lon = Math.atan2(nx, nz);
          const limb = Math.pow(nz, 0.54);
          const edgeFade = r2 > 0.85 ? Math.max(0, (1.0 - r2) / 0.15) : 1.0;
          const ty = Math.min(TEX_H - 1, Math.max(0, Math.floor(((lat / Math.PI) + 0.5) * TEX_H)));
          sphereLUT.push({ idx: (py * DISC_SZ + px) * 4, lon, ty, limb, alpha: Math.round(edgeFade * 255) });
        }
      }
    }

    function renderSolarDisc(rotAngle) {
      const data = discImg.data;
      const TWO_PI = Math.PI * 2;
      for (let i = 0; i < sphereLUT.length; i++) {
        const { idx, lon, ty, limb, alpha } = sphereLUT[i];
        let u = ((lon + rotAngle) / TWO_PI) % 1;
        if (u < 0) u += 1;
        const tx = Math.floor(u * TEX_W) % TEX_W;
        const g = texData[ty * TEX_W + tx];
        const heat = Math.max(0, Math.min(1.14, (0.38 + g * 0.74) * (0.28 + 0.76 * limb)));
        data[idx] = Math.min(255, Math.floor(255 * Math.pow(heat, 0.54)));
        data[idx + 1] = Math.min(255, Math.floor(230 * Math.pow(heat, 1.34)));
        data[idx + 2] = Math.min(255, Math.floor(162 * Math.pow(heat, 2.68)));
        data[idx + 3] = alpha;
      }
      discCtx.putImageData(discImg, 0, 0);
    }

    // ── 2. PARALLAX STARFIELD + RANDOM SHOOTING STARS ──
    const stars = Array.from({ length: 135 }, () => {
      const roll = Math.random();
      const color = roll > 0.88 ? '#6ee7b7' : (roll > 0.45 ? '#bae6fd' : '#f8fafc');
      return {
        rx: Math.random(),
        ry: Math.random(),
        r: 0.45 + Math.random() * 1.3,
        depth: 0.35 + Math.random() * 0.9,
        alpha: 0.16 + Math.random() * 0.58,
        speed: 0.35 + Math.random() * 1.4,
        phase: Math.random() * Math.PI * 2,
        color
      };
    });

    const meteors = [];
    let meteorCooldown = 1.2 + Math.random() * 2.0;

    function spawnShootingStar(originX = null, originY = null) {
      const startX = originX !== null ? originX : (W * (0.25 + Math.random() * 0.72));
      const startY = originY !== null ? originY : (H * (0.04 + Math.random() * 0.45));
      const dir = originX !== null ? (Math.random() > 0.5 ? 1 : -1) : (startX > W * 0.62 ? -1 : 1);
      const angle = dir > 0
        ? (0.28 + Math.random() * 0.42)
        : (Math.PI - 0.28 - Math.random() * 0.42);
      const speed = 580 + Math.random() * 520;
      const tintRoll = Math.random();
      const tailColor = tintRoll > 0.84 ? '16, 185, 129' : (tintRoll > 0.35 ? '56, 189, 248' : '226, 232, 240');

      meteors.push({
        x: startX,
        y: startY,
        vx: Math.cos(angle) * speed,
        vy: Math.sin(angle) * speed,
        len: 80 + Math.random() * 100,
        life: 0,
        maxLife: 0.65 + Math.random() * 0.55,
        width: 1.35 + Math.random() * 1.15,
        tailColor
      });
    }

    function drawShootingStars(dt) {
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      ctx.lineCap = 'round';

      for (let i = meteors.length - 1; i >= 0; i--) {
        const m = meteors[i];
        m.life += dt;
        if (m.life >= m.maxLife) {
          meteors.splice(i, 1);
          continue;
        }
        m.x += m.vx * dt;
        m.y += m.vy * dt;

        const prog = m.life / m.maxLife;
        const fade = Math.sin(prog * Math.PI);
        const spd = Math.hypot(m.vx, m.vy) || 1;
        const tx = m.x - (m.vx / spd) * m.len * (0.5 + 0.5 * fade);
        const ty = m.y - (m.vy / spd) * m.len * (0.5 + 0.5 * fade);

        const grad = ctx.createLinearGradient(m.x, m.y, tx, ty);
        grad.addColorStop(0, `rgba(255, 255, 255, ${(0.94 * fade).toFixed(3)})`);
        grad.addColorStop(0.24, `rgba(${m.tailColor}, ${(0.72 * fade).toFixed(3)})`);
        grad.addColorStop(1, `rgba(${m.tailColor}, 0)`);

        ctx.strokeStyle = grad;
        ctx.lineWidth = m.width * 2.5;
        ctx.globalAlpha = 0.28;
        ctx.beginPath();
        ctx.moveTo(tx, ty);
        ctx.lineTo(m.x, m.y);
        ctx.stroke();

        ctx.lineWidth = m.width;
        ctx.globalAlpha = 1;
        ctx.beginPath();
        ctx.moveTo(tx, ty);
        ctx.lineTo(m.x, m.y);
        ctx.stroke();

        ctx.fillStyle = `rgba(255, 255, 255, ${(0.95 * fade).toFixed(3)})`;
        ctx.beginPath();
        ctx.arc(m.x, m.y, m.width * 1.3, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    }

    // ── 3. CURVED MAGNETIC CORONAL LOOPS + CORONAL RAYS ──
    const arcs = [];
    const streamers = [];

    function cubicPt(p0, c1, c2, p3, t) {
      const mt = 1 - t;
      const mt2 = mt * mt;
      const t2 = t * t;
      return {
        x: mt2 * mt * p0.x + 3 * mt2 * t * c1.x + 3 * mt * t2 * c2.x + t2 * t * p3.x,
        y: mt2 * mt * p0.y + 3 * mt2 * t * c1.y + 3 * mt * t2 * c2.y + t2 * t * p3.y
      };
    }

    function spawnCoronalArc(intensity = 1, forcedAngle = null) {
      const center = forcedAngle !== null ? forcedAngle : ((Math.random() - 0.5) * Math.PI * 0.82);
      const span = (0.06 + Math.random() * 0.11) * Math.min(1.45, 0.82 + intensity * 0.3);
      const strands = Array.from({ length: 3 }, (_, idx) => ({
        heightMul: 0.88 + idx * 0.12 + (Math.random() - 0.5) * 0.08,
        twistOffset: (idx - 1) * 0.055 + (Math.random() - 0.5) * 0.04
      }));
      const beads = Array.from({ length: 3 }, () => ({
        t: Math.random(),
        speed: (0.18 + Math.random() * 0.24) * (Math.random() > 0.5 ? 1 : -1),
        r: 1.6 + Math.random() * 1.5
      }));
      arcs.push({
        a1: center - span * 0.5,
        a2: center + span * 0.5,
        archHeight: (0.13 + Math.random() * 0.23) * intensity,
        lean: (Math.random() - 0.5) * 0.35,
        strands,
        beads,
        life: 0,
        maxLife: 5.5 + Math.random() * 4.5,
        intensity
      });
    }

    function spawnProminenceStreamer(intensity = 1, forcedAngle = null) {
      streamers.push({
        angle: forcedAngle !== null ? forcedAngle : ((Math.random() - 0.5) * Math.PI * 0.78),
        bend: (Math.random() > 0.5 ? 1 : -1) * (0.28 + Math.random() * 0.38),
        reach: (0.28 + Math.random() * 0.36) * intensity,
        life: 0,
        maxLife: 4.5 + Math.random() * 3.5,
        intensity
      });
    }

    for (let i = 0; i < 4; i++) {
      spawnCoronalArc(1.0);
      arcs[i].life = 1.0 + Math.random() * 2.2;
    }

    function strokeBezierGlow(p0, c1, c2, p3, layers) {
      ctx.beginPath();
      ctx.moveTo(p0.x, p0.y);
      ctx.bezierCurveTo(c1.x, c1.y, c2.x, c2.y, p3.x, p3.y);
      for (const [width, color] of layers) {
        ctx.lineWidth = width;
        ctx.strokeStyle = color;
        ctx.stroke();
      }
    }

    function drawCoronalRays(sx, sy, rayRot) {
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      for (let i = 0; i < 7; i++) {
        const ang = rayRot + i * ((Math.PI * 2) / 7);
        const spread = 0.14;
        const outerR = sunR * 1.95;
        const grad = ctx.createRadialGradient(sx, sy, sunR * 0.85, sx, sy, outerR);
        grad.addColorStop(0, 'rgba(251, 146, 60, 0.085)');
        grad.addColorStop(0.55, 'rgba(56, 189, 248, 0.032)');
        grad.addColorStop(1, 'rgba(2, 4, 9, 0)');
        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.moveTo(sx, sy);
        ctx.arc(sx, sy, outerR, ang - spread, ang + spread);
        ctx.closePath();
        ctx.fill();
      }
      ctx.restore();
    }

    function drawCurvedFlares(dt, timeSec, sx, sy) {
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      ctx.lineCap = 'round';

      for (let i = arcs.length - 1; i >= 0; i--) {
        const arc = arcs[i];
        arc.life += dt;
        if (arc.life >= arc.maxLife) {
          arcs.splice(i, 1);
          continue;
        }
        arc.a1 += dt * 0.005;
        arc.a2 += dt * 0.005;
        const prog = arc.life / arc.maxLife;
        const env = Math.sin(prog * Math.PI);
        const rise = 0.65 + 0.35 * Math.sin(Math.min(1, prog * 1.5) * Math.PI * 0.5);

        for (let k = 0; k < arc.strands.length; k++) {
          const st = arc.strands[k];
          const rFoot = sunR * 0.86;
          const rApex = sunR * (1 + arc.archHeight * st.heightMul * rise);
          const phaseShift = Math.sin(timeSec * 0.9 + k * 1.7) * 0.012;
          const p0 = { x: sx + Math.cos(arc.a1) * rFoot, y: sy + Math.sin(arc.a1) * rFoot };
          const p3 = { x: sx + Math.cos(arc.a2) * rFoot, y: sy + Math.sin(arc.a2) * rFoot };
          const c1 = {
            x: sx + Math.cos(arc.a1 + arc.lean + st.twistOffset + phaseShift) * rApex,
            y: sy + Math.sin(arc.a1 + arc.lean + st.twistOffset + phaseShift) * rApex
          };
          const c2 = {
            x: sx + Math.cos(arc.a2 + arc.lean * 0.5 - st.twistOffset - phaseShift) * rApex,
            y: sy + Math.sin(arc.a2 + arc.lean * 0.5 - st.twistOffset - phaseShift) * rApex
          };

          strokeBezierGlow(p0, c1, c2, p3, [
            [16 * arc.intensity, `rgba(234, 88, 12, ${(0.075 * env).toFixed(3)})`],
            [7.5 * arc.intensity, `rgba(249, 115, 22, ${(0.18 * env).toFixed(3)})`],
            [2.2 * arc.intensity, `rgba(255, 224, 165, ${(0.44 * env).toFixed(3)})`]
          ]);

          if (k === 1) {
            for (const bead of arc.beads) {
              bead.t = (bead.t + bead.speed * dt + 1) % 1;
              const pt = cubicPt(p0, c1, c2, p3, bead.t);
              const alpha = Math.sin(bead.t * Math.PI) * env * 0.9;
              ctx.fillStyle = `rgba(254, 240, 138, ${alpha.toFixed(3)})`;
              ctx.beginPath();
              ctx.arc(pt.x, pt.y, bead.r, 0, Math.PI * 2);
              ctx.fill();
            }
          }
        }
      }

      for (let i = streamers.length - 1; i >= 0; i--) {
        const s = streamers[i];
        s.life += dt;
        if (s.life >= s.maxLife) {
          streamers.splice(i, 1);
          continue;
        }
        const prog = s.life / s.maxLife;
        const env = Math.sin(prog * Math.PI);
        const r0 = sunR * 0.86;
        const rEnd = sunR * (1 + s.reach * (0.35 + 0.65 * prog));
        const p0 = { x: sx + Math.cos(s.angle) * r0, y: sy + Math.sin(s.angle) * r0 };
        const c1 = {
          x: sx + Math.cos(s.angle + s.bend * 0.42) * (sunR * (1 + s.reach * 0.42)),
          y: sy + Math.sin(s.angle + s.bend * 0.42) * (sunR * (1 + s.reach * 0.42))
        };
        const c2 = {
          x: sx + Math.cos(s.angle + s.bend * 0.88) * (sunR * (1 + s.reach * 0.76)),
          y: sy + Math.sin(s.angle + s.bend * 0.88) * (sunR * (1 + s.reach * 0.76))
        };
        const p3 = {
          x: sx + Math.cos(s.angle + s.bend * 1.15) * rEnd,
          y: sy + Math.sin(s.angle + s.bend * 1.15) * rEnd
        };

        strokeBezierGlow(p0, c1, c2, p3, [
          [11 * s.intensity, `rgba(251, 146, 60, ${(0.095 * env).toFixed(3)})`],
          [3.2 * s.intensity, `rgba(56, 189, 248, ${(0.25 * env).toFixed(3)})`]
        ]);
      }
      ctx.restore();
    }

    function updateTargets() {
      const isLanding = modeRef.current === 'landing';
      targetSunR = isLanding
        ? Math.max(210, Math.min(W * 0.27, H * 0.50))
        : Math.max(185, Math.min(W * 0.24, H * 0.48));
      targetSunX = isLanding ? -targetSunR * 0.02 : -targetSunR * 0.06;
      targetSunY = H * 0.50;
    }

    function resize() {
      W = window.innerWidth;
      H = window.innerHeight;
      canvas.width = Math.max(1, Math.floor(W));
      canvas.height = Math.max(1, Math.floor(H));
      updateTargets();
      sunR = targetSunR;
      sunX = targetSunX;
      sunY = targetSunY;
    }

    window.addEventListener('resize', resize);
    resize();

    const onPointerMove = (e) => {
      pointerX = ((e.clientX / Math.max(1, W)) - 0.5) * 2;
      pointerY = ((e.clientY / Math.max(1, H)) - 0.5) * 2;
      const dist = Math.hypot(e.clientX - sunX, e.clientY - sunY);
      window.__flarecastSunHovered = dist <= sunR * 1.25;
    };

    const onDocClick = (e) => {
      if (e.target?.closest?.('button, a, select, input, .glass-panel, .glass-panel-interactive, .modal-box')) return;
      const dist = Math.hypot(e.clientX - sunX, e.clientY - sunY);
      if (dist <= sunR * 1.34) {
        const ang = Math.atan2(e.clientY - sunY, e.clientX - sunX);
        spawnCoronalArc(1.75, ang);
        spawnProminenceStreamer(1.45, ang);
        flashBoost = Math.min(1, flashBoost + 0.55);
      } else {
        spawnShootingStar(e.clientX, e.clientY);
      }
    };

    window.addEventListener('pointermove', onPointerMove, { passive: true });
    document.addEventListener('click', onDocClick);

    let rotAngle = 0;
    let rayRot = 0;
    let loopTimer = 0;
    let lastTs = performance.now();
    let lastDraw = 0;
    let lastDiscUpdate = 0;
    let flashBoost = 0;
    renderSolarDisc(0);

    window.triggerSolarFlare = (intensity = 1.65) => {
      for (let i = 0; i < 2; i++) spawnCoronalArc(intensity);
      spawnProminenceStreamer(intensity);
      flashBoost = Math.min(1, flashBoost + 0.55);
    };

    window.triggerShootingStar = () => {
      spawnShootingStar();
    };

    function renderFrame(now, dt) {
      updateTargets();
      sunR += (targetSunR - sunR) * 0.08;
      sunX += (targetSunX - sunX) * 0.08;
      sunY += (targetSunY - sunY) * 0.08;

      parallaxX += (pointerX * 11 - parallaxX) * 0.06;
      parallaxY += (pointerY * 11 - parallaxY) * 0.06;
      const sx = sunX - parallaxX * 0.45;
      const sy = sunY - parallaxY * 0.45;

      ctx.clearRect(0, 0, W, H);

      // A. Parallax twinkling starfield
      for (const s of stars) {
        const stX = s.rx * W - parallaxX * s.depth;
        const stY = s.ry * H - parallaxY * s.depth;
        if (Math.hypot(stX - sx, stY - sy) < sunR * 1.12) continue;
        const tw = 0.55 + 0.45 * Math.sin(now * 0.001 * s.speed + s.phase);
        ctx.globalAlpha = s.alpha * tw;
        ctx.fillStyle = s.color;
        ctx.beginPath();
        ctx.arc(stX, stY, s.r, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.globalAlpha = 1;

      // B. Random shooting stars
      if (!reducedMotionQuery.matches) {
        meteorCooldown -= dt;
        if (meteorCooldown <= 0) {
          spawnShootingStar();
          if (Math.random() > 0.76) spawnShootingStar();
          meteorCooldown = 2.2 + Math.random() * 4.0;
        }
        drawShootingStars(dt);
      }

      // C. Outer cosmic corona + slow rotating coronal rays
      const pBoost = Math.max(0, (probRef.current - 0.3) * 0.35);
      const coronaR = sunR * (1.95 + flashBoost * 0.16 + pBoost);
      const corona = ctx.createRadialGradient(sx, sy, sunR * 0.55, sx, sy, coronaR);
      corona.addColorStop(0.00, 'rgba(255, 228, 145, 0.58)');
      corona.addColorStop(0.30, `rgba(249, 115, 22, ${(0.28 + flashBoost * 0.18).toFixed(3)})`);
      corona.addColorStop(0.58, 'rgba(56, 189, 248, 0.14)');
      corona.addColorStop(0.84, 'rgba(16, 185, 129, 0.05)');
      corona.addColorStop(1.00, 'rgba(2, 4, 9, 0)');
      ctx.fillStyle = corona;
      ctx.beginPath();
      ctx.arc(sx, sy, coronaR, 0, Math.PI * 2);
      ctx.fill();

      drawCoronalRays(sx, sy, rayRot);

      // D. Rotating soft photosphere
      if (now - lastDiscUpdate > 65) {
        renderSolarDisc(rotAngle);
        lastDiscUpdate = now;
      }
      ctx.imageSmoothingEnabled = true;
      ctx.drawImage(discCanvas, sx - sunR, sy - sunR, sunR * 2, sunR * 2);

      // Subtle atmospheric chromosphere rim
      const rim = ctx.createRadialGradient(sx, sy, sunR * 0.80, sx, sy, sunR * 1.14);
      rim.addColorStop(0.0, 'rgba(253, 224, 71, 0)');
      rim.addColorStop(0.52, 'rgba(249, 115, 22, 0.34)');
      rim.addColorStop(0.80, 'rgba(56, 189, 248, 0.08)');
      rim.addColorStop(1.0, 'rgba(56, 189, 248, 0)');
      ctx.fillStyle = rim;
      ctx.beginPath();
      ctx.arc(sx, sy, sunR * 1.14, 0, Math.PI * 2);
      ctx.fill();

      // E. Curved plasma arcs & streamers
      loopTimer += dt;
      if (loopTimer > 2.0) {
        loopTimer = 0;
        const intensity = 0.85 + Math.random() * 0.45 + pBoost;
        if (arcs.length < 5) spawnCoronalArc(intensity);
        if (Math.random() > 0.52 && streamers.length < 3) spawnProminenceStreamer(0.95);
      }
      drawCurvedFlares(dt, now * 0.001, sx, sy);
    }

    let rafId = 0;
    function frame(now) {
      if (reducedMotionQuery.matches) {
        renderFrame(now, 0.016);
        return;
      }
      rafId = requestAnimationFrame(frame);
      if (document.hidden || now - lastDraw < 26) return;
      lastDraw = now;

      const dt = Math.min(0.06, (now - lastTs) / 1000);
      lastTs = now;
      rotAngle += dt * 0.034;
      rayRot -= dt * 0.045;
      flashBoost = Math.max(0, flashBoost - dt * 0.4);
      renderFrame(now, dt);
    }

    rafId = requestAnimationFrame(frame);

    return () => {
      cancelAnimationFrame(rafId);
      window.removeEventListener('resize', resize);
      window.removeEventListener('pointermove', onPointerMove);
      document.removeEventListener('click', onDocClick);
      window.__flarecastSunHovered = false;
    };
  }, []);

  return (
    <canvas
      ref={canvasRef}
      aria-hidden="true"
      className="pointer-events-none fixed inset-0 z-0 h-screen w-screen"
    />
  );
}
