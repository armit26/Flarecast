/* ═══════════════════════════════════════════════════════════════════
   FLARECAST · PHOTOGRAPHIC BLURRED SUN & CURVED PLASMA FLARES
   - Centered on the left edge (half-disc visible, ~1/4 viewport width)
   - Fine solar granulation + realistic small sunspot pores (no bullseye)
   - Multi-strand tapered curved magnetic coronal loops & streamers
   ═══════════════════════════════════════════════════════════════════ */

(function () {
  const canvas = document.getElementById('cosmos-canvas');
  if (!canvas) return;
  const ctx = canvas.getContext('2d');

  let W = 0, H = 0, DPR = 1;
  let sunX = 0, sunY = 0, sunR = 280;

  // ── 1. SEAMLESS PROCEDURAL SOLAR GRANULATION + SMALL PORE CLUSTERS ──
  const TEX_W = 420;
  const TEX_H = 210;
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
    const x0 = Math.floor(x), y0 = Math.floor(y);
    const fx = x - x0, fy = y - y0;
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

  // Subtle realistic active-region sunspot pore clusters (small, irregular, no circular halos)
  const pores = [
    { u: 0.14, v: 0.43, rx: 0.011, ry: 0.014, depth: 0.52 },
    { u: 0.155, v: 0.44, rx: 0.007, ry: 0.008, depth: 0.36 },
    { u: 0.48, v: 0.57, rx: 0.013, ry: 0.011, depth: 0.55 },
    { u: 0.498, v: 0.562, rx: 0.008, ry: 0.009, depth: 0.40 },
    { u: 0.512, v: 0.575, rx: 0.005, ry: 0.006, depth: 0.30 },
    { u: 0.78, v: 0.39, rx: 0.010, ry: 0.012, depth: 0.48 },
    { u: 0.795, v: 0.398, rx: 0.006, ry: 0.007, depth: 0.32 }
  ];

  (function buildSolarTexture() {
    for (let y = 0; y < TEX_H; y++) {
      const v = y / TEX_H;
      for (let x = 0; x < TEX_W; x++) {
        const u = x / TEX_W;
        // Domain-warped convective granulation for organic plasma cells
        const warpU = u + 0.018 * (smoothNoise(u, v, 10, 5) - 0.5);
        const warpV = v + 0.018 * (smoothNoise(u + 0.37, v + 0.19, 10, 5) - 0.5);

        let val =
          0.38 * smoothNoise(warpU, warpV, 16, 8) +
          0.32 * smoothNoise(warpU, warpV, 36, 18) +
          0.20 * smoothNoise(warpU, warpV, 72, 36) +
          0.10 * smoothNoise(warpU, warpV, 128, 64);

        // Subtle bright active-region magnetic plage (irregular noise-modulated, never circular)
        const plageMask = Math.max(0, smoothNoise(u, v, 12, 6) - 0.58) * 1.4;
        const eqBand = Math.exp(-Math.pow((v - 0.5) / 0.22, 2));
        val += plageMask * eqBand * 0.22;

        // Small clustered sunspot pores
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
  })();

  // Offscreen sphere projection (240x240) upscaled with soft optical blur
  const DISC_SZ = 240;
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
        const limb = Math.pow(nz, 0.56); // deeper atmospheric limb darkening
        const ty = Math.min(TEX_H - 1, Math.max(0, Math.floor(((lat / Math.PI) + 0.5) * TEX_H)));
        sphereLUT.push({ idx: (py * DISC_SZ + px) * 4, lon, ty, limb });
      }
    }
  }

  function renderSolarDisc(rotAngle) {
    const data = discImg.data;
    const TWO_PI = Math.PI * 2;
    for (let i = 0; i < sphereLUT.length; i++) {
      const { idx, lon, ty, limb } = sphereLUT[i];
      let u = ((lon + rotAngle) / TWO_PI) % 1;
      if (u < 0) u += 1;
      const tx = Math.floor(u * TEX_W) % TEX_W;
      const g = texData[ty * TEX_W + tx];

      // Natural solar photosphere color temperature (incandescent white-gold core -> deep burnt orange limb)
      const heat = Math.max(0, Math.min(1.12, (0.36 + g * 0.74) * (0.28 + 0.76 * limb)));
      const r = Math.min(255, Math.floor(255 * Math.pow(heat, 0.55)));
      const gr = Math.min(255, Math.floor(228 * Math.pow(heat, 1.38)));
      const b = Math.min(255, Math.floor(158 * Math.pow(heat, 2.75)));

      data[idx] = r;
      data[idx + 1] = gr;
      data[idx + 2] = b;
      data[idx + 3] = 255;
    }
    discCtx.putImageData(discImg, 0, 0);
  }

  // ── 2. MINIMALISTIC STARFIELD ──
  const stars = Array.from({ length: 130 }, () => {
    const roll = Math.random();
    const color = roll > 0.90 ? '#6ee7b7' : (roll > 0.50 ? '#bae6fd' : '#f8fafc');
    return {
      rx: Math.random(),
      ry: Math.random(),
      r: 0.45 + Math.random() * 1.15,
      alpha: 0.14 + Math.random() * 0.50,
      speed: 0.35 + Math.random() * 1.4,
      phase: Math.random() * Math.PI * 2,
      color
    };
  });

  // ── 3. TAPERED CURVED MAGNETIC CORONAL PROMINENCES ──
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
    const center = forcedAngle !== null ? forcedAngle : ((Math.random() - 0.5) * Math.PI * 0.78);
    const span = (0.06 + Math.random() * 0.11) * Math.min(1.4, 0.8 + intensity * 0.3);
    const a1 = center - span * 0.5;
    const a2 = center + span * 0.5;
    const archHeight = (0.11 + Math.random() * 0.22) * intensity;
    const lean = (Math.random() - 0.5) * 0.35; // asymmetric magnetic tilt

    // 3 intertwined magnetic strands per flare
    const strands = Array.from({ length: 3 }, (_, idx) => ({
      heightMul: 0.88 + idx * 0.12 + (Math.random() - 0.5) * 0.08,
      twistOffset: (idx - 1) * 0.055 + (Math.random() - 0.5) * 0.04,
      wobbleFreq: 2 + Math.random() * 2,
      wobbleAmp: 0.008 + Math.random() * 0.012
    }));

    arcs.push({
      a1,
      a2,
      archHeight,
      lean,
      strands,
      life: 0,
      maxLife: 5.5 + Math.random() * 4.5,
      intensity
    });
  }

  function spawnProminenceStreamer(intensity = 1) {
    const a = (Math.random() - 0.5) * Math.PI * 0.76;
    const bend = (Math.random() > 0.5 ? 1 : -1) * (0.28 + Math.random() * 0.38);
    streamers.push({
      angle: a,
      bend,
      reach: (0.26 + Math.random() * 0.36) * intensity,
      life: 0,
      maxLife: 4.5 + Math.random() * 3.5,
      intensity
    });
  }

  for (let i = 0; i < 3; i++) {
    spawnCoronalArc(0.95);
    arcs[i].life = 1.2 + Math.random() * 2.0;
  }

  function drawTaperedStrand(p0, c1, c2, p3, wobbleFreq, wobbleAmp, maxWidth, colorFn, steps = 22) {
    let prev = p0;
    for (let s = 1; s <= steps; s++) {
      const t = s / steps;
      const pt = cubicPt(p0, c1, c2, p3, t);
      // Organic magnetic ripple
      const ripple = Math.sin(t * Math.PI * wobbleFreq) * Math.sin(t * Math.PI) * sunR * wobbleAmp;
      pt.x += ripple;
      pt.y -= ripple * 0.6;

      // Thick & luminous near footpoints, wispy & fine at crest
      const crestFade = 1 - 0.72 * Math.sin(t * Math.PI);
      const w = Math.max(0.5, maxWidth * crestFade);
      const alphaScale = 0.45 + 0.55 * (1 - 0.4 * Math.sin(t * Math.PI));

      ctx.strokeStyle = colorFn(t, alphaScale);
      ctx.lineWidth = w;
      ctx.beginPath();
      ctx.moveTo(prev.x, prev.y);
      ctx.lineTo(pt.x, pt.y);
      ctx.stroke();
      prev = pt;
    }
  }

  function drawCurvedFlares(dt, timeSec) {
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
        const rFoot = sunR * 0.962;
        const rApex = sunR * (1 + arc.archHeight * st.heightMul * rise);
        const phaseShift = Math.sin(timeSec * 0.9 + k * 1.7) * 0.012;

        const p0 = { x: sunX + Math.cos(arc.a1) * rFoot, y: sunY + Math.sin(arc.a1) * rFoot };
        const p3 = { x: sunX + Math.cos(arc.a2) * rFoot, y: sunY + Math.sin(arc.a2) * rFoot };
        const c1 = {
          x: sunX + Math.cos(arc.a1 + arc.lean + st.twistOffset + phaseShift) * rApex,
          y: sunY + Math.sin(arc.a1 + arc.lean + st.twistOffset + phaseShift) * rApex
        };
        const c2 = {
          x: sunX + Math.cos(arc.a2 + arc.lean * 0.5 - st.twistOffset - phaseShift) * rApex,
          y: sunY + Math.sin(arc.a2 + arc.lean * 0.5 - st.twistOffset - phaseShift) * rApex
        };

        // Outer soft crimson-orange plasma sheath
        ctx.filter = 'blur(8px)';
        drawTaperedStrand(
          p0, c1, c2, p3, st.wobbleFreq, st.wobbleAmp,
          7.5 * arc.intensity,
          (_t, a) => `rgba(234, 88, 12, ${0.26 * env * a})`
        );

        // Inner warm amber-white filament + faint ionized blue tint at crest
        ctx.filter = 'blur(2.5px)';
        drawTaperedStrand(
          p0, c1, c2, p3, st.wobbleFreq, st.wobbleAmp,
          2.6 * arc.intensity,
          (t, a) => {
            const crest = Math.sin(t * Math.PI);
            const r = Math.round(255 - crest * 35);
            const g = Math.round(196 + crest * 20);
            const b = Math.round(110 + crest * 120);
            return `rgba(${r}, ${g}, ${b}, ${0.42 * env * a})`;
          }
        );
      }
    }

    // Open curved prominence streamers drifting into deep blue space
    for (let i = streamers.length - 1; i >= 0; i--) {
      const s = streamers[i];
      s.life += dt;
      if (s.life >= s.maxLife) {
        streamers.splice(i, 1);
        continue;
      }
      const prog = s.life / s.maxLife;
      const env = Math.sin(prog * Math.PI);
      const r0 = sunR * 0.965;
      const rEnd = sunR * (1 + s.reach * (0.35 + 0.65 * prog));

      const p0 = { x: sunX + Math.cos(s.angle) * r0, y: sunY + Math.sin(s.angle) * r0 };
      const c1 = {
        x: sunX + Math.cos(s.angle + s.bend * 0.42) * (sunR * (1 + s.reach * 0.42)),
        y: sunY + Math.sin(s.angle + s.bend * 0.42) * (sunR * (1 + s.reach * 0.42))
      };
      const c2 = {
        x: sunX + Math.cos(s.angle + s.bend * 0.88) * (sunR * (1 + s.reach * 0.76)),
        y: sunY + Math.sin(s.angle + s.bend * 0.88) * (sunR * (1 + s.reach * 0.76))
      };
      const p3 = {
        x: sunX + Math.cos(s.angle + s.bend * 1.15) * rEnd,
        y: sunY + Math.sin(s.angle + s.bend * 1.15) * rEnd
      };

      ctx.filter = 'blur(5px)';
      drawTaperedStrand(
        p0, c1, c2, p3, 2.5, 0.012,
        4.4 * s.intensity,
        (t) => {
          const fade = (1 - t) * env;
          return t < 0.45
            ? `rgba(251, 146, 60, ${0.38 * fade})`
            : `rgba(56, 189, 248, ${0.26 * fade})`;
        }
      );
    }

    ctx.filter = 'none';
    ctx.restore();
  }

  // ── 4. RESIZE & ANIMATION LOOP ──
  function resize() {
    DPR = Math.min(window.devicePixelRatio || 1, 2);
    W = window.innerWidth;
    H = window.innerHeight;
    canvas.width = Math.floor(W * DPR);
    canvas.height = Math.floor(H * DPR);
    ctx.setTransform(DPR, 0, 0, DPR, 0, 0);

    // Covers ~1/4 of left viewport with only the right half visible behind the glass UI
    sunR = Math.max(200, Math.min(W * 0.24, H * 0.48));
    sunX = -sunR * 0.06;
    sunY = H * 0.50;
  }

  window.addEventListener('resize', resize);
  resize();

  let rotAngle = 0;
  let loopTimer = 0;
  let lastTs = performance.now();
  let flashBoost = 0;

  window.triggerSolarFlare = function (intensity = 1.6) {
    for (let i = 0; i < 2; i++) spawnCoronalArc(intensity);
    spawnProminenceStreamer(intensity);
    flashBoost = Math.min(1, flashBoost + 0.5);
  };

  function frame(now) {
    const dt = Math.min(0.05, (now - lastTs) / 1000);
    lastTs = now;
    rotAngle += dt * 0.032;
    flashBoost = Math.max(0, flashBoost - dt * 0.4);

    ctx.clearRect(0, 0, W, H);

    // A. Deep-space starfield
    for (const s of stars) {
      const sx = s.rx * W;
      const sy = s.ry * H;
      if (Math.hypot(sx - sunX, sy - sunY) < sunR * 1.12) continue;
      const tw = 0.55 + 0.45 * Math.sin(now * 0.001 * s.speed + s.phase);
      ctx.globalAlpha = s.alpha * tw;
      ctx.fillStyle = s.color;
      ctx.beginPath();
      ctx.arc(sx, sy, s.r, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 1;

    // B. Soft blurred solar-to-space corona
    ctx.save();
    ctx.filter = 'blur(36px)';
    const coronaR = sunR * (1.72 + flashBoost * 0.14);
    const corona = ctx.createRadialGradient(sunX, sunY, sunR * 0.68, sunX, sunY, coronaR);
    corona.addColorStop(0.00, 'rgba(255, 224, 130, 0.65)');
    corona.addColorStop(0.28, `rgba(249, 115, 22, ${0.30 + flashBoost * 0.18})`);
    corona.addColorStop(0.56, 'rgba(59, 130, 246, 0.14)');
    corona.addColorStop(0.82, 'rgba(16, 185, 129, 0.05)');
    corona.addColorStop(1.00, 'rgba(2, 4, 9, 0)');
    ctx.fillStyle = corona;
    ctx.beginPath();
    ctx.arc(sunX, sunY, coronaR, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    // C. Rotating softly blurred Sun disc (drawn behind the overlapping glass UI)
    renderSolarDisc(rotAngle);
    ctx.save();
    ctx.filter = 'blur(6.5px)';
    ctx.beginPath();
    ctx.arc(sunX, sunY, sunR, 0, Math.PI * 2);
    ctx.clip();
    ctx.drawImage(discCanvas, sunX - sunR, sunY - sunR, sunR * 2, sunR * 2);
    ctx.restore();

    // Subtle soft atmospheric edge scatter
    ctx.save();
    ctx.filter = 'blur(12px)';
    const rim = ctx.createRadialGradient(sunX, sunY, sunR * 0.86, sunX, sunY, sunR * 1.08);
    rim.addColorStop(0, 'rgba(253, 224, 71, 0)');
    rim.addColorStop(0.55, 'rgba(249, 115, 22, 0.38)');
    rim.addColorStop(1, 'rgba(56, 189, 248, 0)');
    ctx.fillStyle = rim;
    ctx.beginPath();
    ctx.arc(sunX, sunY, sunR * 1.08, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    // D. Curved tapered plasma arcs & streamers
    loopTimer += dt;
    if (loopTimer > 2.2) {
      loopTimer = 0;
      if (arcs.length < 5) spawnCoronalArc(0.8 + Math.random() * 0.5);
      if (Math.random() > 0.55 && streamers.length < 3) spawnProminenceStreamer(0.95);
    }
    drawCurvedFlares(dt, now * 0.001);

    requestAnimationFrame(frame);
  }

  requestAnimationFrame(frame);
})();
