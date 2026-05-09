(() => {
  'use strict';

  // ============================================================
  // SETUP
  // ============================================================
  const canvas = document.getElementById('game');
  const ctx = canvas.getContext('2d');
  const fractalCanvas = document.getElementById('fractal-layer');
  const gl = fractalCanvas.getContext('webgl2', { alpha: true, antialias: true, premultipliedAlpha: false });
  let fractalRenderer = null;
  if (gl) {
    try {
      fractalRenderer = createFractalRenderer(gl);
    } catch (err) {
      console.warn('Mandelbrot asteroid renderer unavailable, using vector fallback.', err);
    }
  }

  const isMobile = ('ontouchstart' in window) || navigator.maxTouchPoints > 0;
  if (isMobile) {
    document.body.classList.add('mobile');
    document.getElementById('desktop-instr').classList.add('hidden');
    document.getElementById('mobile-instr').classList.remove('hidden');
  }

  let W = 0, H = 0, DPR = 1;

  function resize() {
    DPR = Math.min(window.devicePixelRatio || 1, 2);
    const wrap = document.getElementById('game-wrap');
    W = wrap.clientWidth;
    H = wrap.clientHeight;
    canvas.style.width = W + 'px';
    canvas.style.height = H + 'px';
    canvas.width = Math.floor(W * DPR);
    canvas.height = Math.floor(H * DPR);
    fractalCanvas.style.width = W + 'px';
    fractalCanvas.style.height = H + 'px';
    fractalCanvas.width = Math.floor(W * DPR);
    fractalCanvas.height = Math.floor(H * DPR);
    ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
    if (fractalRenderer) {
      fractalRenderer.resize(fractalCanvas.width, fractalCanvas.height);
    }
  }
  window.addEventListener('resize', resize);
  resize();

  // ============================================================
  // AUDIO (Web Audio synth — beeps and boops)
  // ============================================================
  let audioCtx = null;
  function ensureAudio() {
    if (!audioCtx) {
      try { audioCtx = new (window.AudioContext || window.webkitAudioContext)(); }
      catch(e) { audioCtx = null; }
    }
    if (audioCtx && audioCtx.state === 'suspended') audioCtx.resume();
  }

  function beep(freq, dur, type = 'square', vol = 0.08) {
    if (!audioCtx) return;
    const o = audioCtx.createOscillator();
    const g = audioCtx.createGain();
    o.type = type;
    o.frequency.setValueAtTime(freq, audioCtx.currentTime);
    g.gain.setValueAtTime(vol, audioCtx.currentTime);
    g.gain.exponentialRampToValueAtTime(0.0001, audioCtx.currentTime + dur);
    o.connect(g).connect(audioCtx.destination);
    o.start();
    o.stop(audioCtx.currentTime + dur);
  }

  function noise(dur, vol = 0.15) {
    if (!audioCtx) return;
    const bufSize = Math.floor(audioCtx.sampleRate * dur);
    const buf = audioCtx.createBuffer(1, bufSize, audioCtx.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < bufSize; i++) data[i] = (Math.random() * 2 - 1) * (1 - i / bufSize);
    const src = audioCtx.createBufferSource();
    src.buffer = buf;
    const g = audioCtx.createGain();
    g.gain.value = vol;
    const filter = audioCtx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = 800;
    src.connect(filter).connect(g).connect(audioCtx.destination);
    src.start();
  }

  function sweepDown(f1, f2, dur, vol = 0.1) {
    if (!audioCtx) return;
    const o = audioCtx.createOscillator();
    const g = audioCtx.createGain();
    o.type = 'sawtooth';
    o.frequency.setValueAtTime(f1, audioCtx.currentTime);
    o.frequency.exponentialRampToValueAtTime(f2, audioCtx.currentTime + dur);
    g.gain.setValueAtTime(vol, audioCtx.currentTime);
    g.gain.exponentialRampToValueAtTime(0.0001, audioCtx.currentTime + dur);
    o.connect(g).connect(audioCtx.destination);
    o.start();
    o.stop(audioCtx.currentTime + dur);
  }

  const sfx = {
    fire: () => beep(880, 0.08, 'square', 0.05),
    thrust: () => { if (!audioCtx) return; noise(0.05, 0.04); },
    bangLarge: () => { sweepDown(160, 40, 0.4, 0.15); noise(0.3, 0.12); },
    bangMedium: () => { sweepDown(220, 60, 0.3, 0.12); noise(0.2, 0.1); },
    bangSmall: () => { sweepDown(320, 100, 0.2, 0.1); noise(0.15, 0.08); },
    death: () => { sweepDown(400, 50, 0.7, 0.18); noise(0.5, 0.15); },
    hyper: () => { for (let i = 0; i < 6; i++) setTimeout(() => beep(200 + Math.random()*800, 0.05, 'sawtooth', 0.06), i*30); },
    saucerLarge: null,
    saucerSmall: null,
    saucerFire: () => beep(660, 0.08, 'sawtooth', 0.06),
    extraLife: () => { [523, 659, 784, 1046].forEach((f,i) => setTimeout(()=>beep(f,0.1,'square',0.07), i*70)); }
  };

  // background "heartbeat" — classic asteroids vibe
  let beatHi = false;
  let beatInterval = 1.0;
  let beatTimer = 0;
  function updateBeat(dt) {
    beatTimer += dt;
    if (beatTimer >= beatInterval) {
      beatTimer = 0;
      if (state === 'playing') {
        beep(beatHi ? 110 : 90, 0.1, 'sine', 0.05);
        beatHi = !beatHi;
      }
    }
  }

  // ============================================================
  // INPUT
  // ============================================================
  const keys = {
    left: false, right: false, thrust: false, fire: false, hyper: false
  };
  let firePressed = false; // edge-trigger
  let hyperPressed = false;

  window.addEventListener('keydown', (e) => {
    ensureAudio();
    if (e.code === 'ArrowLeft' || e.code === 'KeyA') { keys.left = true; e.preventDefault(); }
    else if (e.code === 'ArrowRight' || e.code === 'KeyD') { keys.right = true; e.preventDefault(); }
    else if (e.code === 'ArrowUp' || e.code === 'KeyW') { keys.thrust = true; e.preventDefault(); }
    else if (e.code === 'Space') {
      if (!keys.fire) firePressed = true;
      keys.fire = true;
      e.preventDefault();
    }
    else if (e.code === 'ShiftLeft' || e.code === 'ShiftRight') {
      if (!keys.hyper) hyperPressed = true;
      keys.hyper = true;
      e.preventDefault();
    }
    else if (e.code === 'Enter') {
      if (state === 'title') startGame();
      else if (state === 'gameover') startGame();
    }
  });
  window.addEventListener('keyup', (e) => {
    if (e.code === 'ArrowLeft' || e.code === 'KeyA') keys.left = false;
    else if (e.code === 'ArrowRight' || e.code === 'KeyD') keys.right = false;
    else if (e.code === 'ArrowUp' || e.code === 'KeyW') keys.thrust = false;
    else if (e.code === 'Space') keys.fire = false;
    else if (e.code === 'ShiftLeft' || e.code === 'ShiftRight') keys.hyper = false;
  });

  // Touch controls
  function bindTouch(id, key, edge) {
    const el = document.getElementById(id);
    const press = (e) => {
      e.preventDefault();
      ensureAudio();
      keys[key] = true;
      if (edge === 'fire') firePressed = true;
      if (edge === 'hyper') hyperPressed = true;
      el.classList.add('active');
    };
    const release = (e) => {
      e.preventDefault();
      keys[key] = false;
      el.classList.remove('active');
    };
    el.addEventListener('touchstart', press, { passive: false });
    el.addEventListener('touchend', release, { passive: false });
    el.addEventListener('touchcancel', release, { passive: false });
    el.addEventListener('mousedown', press);
    el.addEventListener('mouseup', release);
    el.addEventListener('mouseleave', release);
  }
  bindTouch('btn-left', 'left');
  bindTouch('btn-right', 'right');
  bindTouch('btn-thrust', 'thrust');
  bindTouch('btn-fire', 'fire', 'fire');
  bindTouch('btn-hyper', 'hyper', 'hyper');

  // ============================================================
  // GAME STATE
  // ============================================================
  let state = 'title'; // title | playing | dying | wavebreak | gameover
  let score = 0;
  let lives = 3;
  let wave = 1;
  let nextExtraLife = 10000;
  let stateTimer = 0;

  let ship = null;
  let bullets = [];
  let asteroids = [];
  let particles = [];
  let shockwaves = [];
  let saucer = null;
  let saucerBullets = [];
  let saucerTimer = 0;
  let waveProfile = null;

  // Tunable constants (classic-ish)
  const SHIP_SIZE = 14;
  const SHIP_TURN = 4.5; // rad/s
  const SHIP_THRUST = 220; // px/s^2
  const SHIP_FRICTION = 0.4; // per second
  const SHIP_MAX_SPEED = 420;
  const BULLET_SPEED = 540;
  const BULLET_LIFE = 0.85;
  const MAX_BULLETS = 8; // power-of-two ammo ceiling
  const FIRE_COOLDOWN_BASE = 0.04;
  const FIRE_PATTERN = [1, 2, 1, 4, 1, 2, 1, 8];
  const SHIP_FRACTAL_CLASS = 'sierpinski'; // 'sierpinski' | 'mandelbrot_outline'
  const ASTEROID_FRACTAL_CLASS = 'mandelbrot'; // 'mandelbrot' | 'julia'
  const SHIP_FRACTAL_CLASSES = ['sierpinski', 'mandelbrot_outline'];
  const ASTEROID_FRACTAL_CLASSES = ['mandelbrot', 'julia'];
  const ASTEROID_CLASS_MODES = { mandelbrot: 0, julia: 1 };
  const JULIA_CONSTANTS = [
    { x: -0.8, y: 0.156 },
    { x: -0.4, y: 0.6 },
    { x: 0.285, y: 0.01 },
    { x: -0.7269, y: 0.1889 },
    { x: -0.74543, y: 0.11301 }
  ];

  const ASTEROID_SIZES = { 4: 74, 3: 44, 2: 26, 1: 14 }; // size key -> radius
  const ASTEROID_SCORE = { 4: 420, 3: 20, 2: 50, 1: 100 };
  const ASTEROID_BASE_SPEED = 40;
  const ASTEROID_GROWTH_LIFE = { 4: 36, 3: 22, 2: 16, 1: 11 };
  const ASTEROID_GROWTH_SCALE = { 4: 2.2, 3: 1.36, 2: 1.52, 1: 1.7 };
  const BOSS_WAVE_INTERVAL = 5;
  const BOSS_BASE_HP = 6;
  const SHOCKWAVE_LIFE = 0.62;
  const SHOCKWAVE_RADIUS_GAIN = 2.8;
  const SHOCKWAVE_WIDTH = 2.2;
  const WAVE_GENOMES = [
    { name: 'Filament', focusX: -0.7445, focusY: 0.1318, seedBias: 0.06, spread: 1.0, zoomBase: 1.62 },
    { name: 'Seahorse', focusX: -0.748, focusY: 0.104, seedBias: 0.24, spread: 0.9, zoomBase: 1.72 },
    { name: 'Needle', focusX: -1.25066, focusY: 0.02012, seedBias: 0.56, spread: 0.62, zoomBase: 1.86 },
    { name: 'Elephant', focusX: 0.285, focusY: 0.012, seedBias: 0.78, spread: 0.72, zoomBase: 1.78 }
  ];

  const SAUCER_LARGE = { r: 18, score: 200, speed: 90, fireRate: 1.6, accuracy: 0.0 };
  const SAUCER_SMALL = { r: 12, score: 1000, speed: 130, fireRate: 1.0, accuracy: 0.85 };

  // ============================================================
  // UTILITIES
  // ============================================================
  function rand(a, b) { return a + Math.random() * (b - a); }
  function randSign() { return Math.random() < 0.5 ? -1 : 1; }

  function fract(v) { return v - Math.floor(v); }
  function waveNoise(w, salt) { return fract(Math.sin(w * 127.1 + salt * 311.7) * 43758.5453123); }
  function waveRange(w, salt, min, max) { return min + (max - min) * waveNoise(w, salt); }

  function makeWaveProfile(w) {
    const genome = WAVE_GENOMES[(w - 1) % WAVE_GENOMES.length];
    const tier = Math.min(1.85, (w - 1) * 0.09);
    return {
      name: genome.name,
      focusX: genome.focusX + waveRange(w, 1, -0.018, 0.018),
      focusY: genome.focusY + waveRange(w, 2, -0.018, 0.018),
      seedBias: fract(genome.seedBias + waveRange(w, 3, 0, 0.32)),
      spreadMul: genome.spread * (1 + Math.min(0.68, (w - 1) * 0.05)),
      growthMul: 1 + tier * 0.62,
      growthRate: 1 + tier * 0.9,
      speedMul: 1 + tier * 0.44,
      zoomRate: 1 + tier * 0.52,
      zoomBase: genome.zoomBase + waveRange(w, 4, 0.04, 0.48),
      zoomVariance: 0.56 + waveRange(w, 5, 0.04, 0.44),
      paletteDrift: 0.04 + waveRange(w, 6, 0.03, 0.27)
    };
  }

  function getShipFractalClass() {
    return SHIP_FRACTAL_CLASSES.includes(SHIP_FRACTAL_CLASS) ? SHIP_FRACTAL_CLASS : 'sierpinski';
  }

  function getAsteroidFractalClass() {
    return ASTEROID_FRACTAL_CLASSES.includes(ASTEROID_FRACTAL_CLASS) ? ASTEROID_FRACTAL_CLASS : 'mandelbrot';
  }

  function pickJuliaConstant(profile, sizeKey, seedBias = 0) {
    const base = Math.floor((profile.seedBias + seedBias) * 23);
    const idx = Math.abs((wave * 7 + sizeKey * 11 + base) % JULIA_CONSTANTS.length);
    const c = JULIA_CONSTANTS[idx];
    const spread = Math.max(0.02, profile.spreadMul * 0.035);
    return {
      jx: c.x + rand(-spread, spread),
      jy: c.y + rand(-spread, spread)
    };
  }

  function wrap(obj) {
    if (obj.x < -obj.r) obj.x = W + obj.r;
    else if (obj.x > W + obj.r) obj.x = -obj.r;
    if (obj.y < -obj.r) obj.y = H + obj.r;
    else if (obj.y > H + obj.r) obj.y = -obj.r;
  }

  function dist2(a, b) {
    const dx = a.x - b.x, dy = a.y - b.y;
    return dx*dx + dy*dy;
  }

  function edgeSpawnPoint(spawnInset = 0) {
    let x, y;
    const edge = Math.floor(Math.random() * 4);
    if (edge === 0) { x = -spawnInset; y = Math.random() * H; }
    else if (edge === 1) { x = W + spawnInset; y = Math.random() * H; }
    else if (edge === 2) { x = Math.random() * W; y = -spawnInset; }
    else { x = Math.random() * W; y = H + spawnInset; }
    return { x, y };
  }

  function createFractalRenderer(glCtx) {
    const maxInstances = 220;
    const floatsPerInstance = 12;
    const maxWarpBullets = 18;

    const vertexSource = `#version 300 es
      precision highp float;
      layout(location=0) in vec2 a_pos;
      layout(location=1) in vec2 i_center;
      layout(location=2) in float i_radius;
      layout(location=3) in float i_spin;
      layout(location=4) in vec3 i_fractal;
      layout(location=5) in float i_palette;
      layout(location=6) in float i_sizeNorm;
      layout(location=7) in float i_mode;
      layout(location=8) in vec2 i_juliaC;

      uniform vec2 u_resolution;

      out vec2 v_local;
      out vec2 v_world;
      out vec3 v_fractal;
      out float v_palette;
      out float v_sizeNorm;
      out float v_spin;
      out float v_mode;
      out vec2 v_juliaC;

      void main() {
        float c = cos(i_spin);
        float s = sin(i_spin);
        mat2 rot = mat2(c, -s, s, c);
        vec2 world = i_center + rot * (a_pos * i_radius);
        vec2 clip = (world / u_resolution) * 2.0 - 1.0;
        clip.y *= -1.0;
        gl_Position = vec4(clip, 0.0, 1.0);

        v_local = a_pos;
        v_world = world;
        v_fractal = i_fractal;
        v_palette = i_palette;
        v_sizeNorm = i_sizeNorm;
        v_spin = i_spin;
        v_mode = i_mode;
        v_juliaC = i_juliaC;
      }
    `;

    const fragmentSource = `#version 300 es
      precision highp float;
      in vec2 v_local;
      in vec2 v_world;
      in vec3 v_fractal;
      in float v_palette;
      in float v_sizeNorm;
      in float v_spin;
      in float v_mode;
      in vec2 v_juliaC;

      uniform float u_time;
      uniform int u_warpCount;
      uniform vec3 u_warpBullets[${maxWarpBullets}];
      out vec4 outColor;

      vec3 palette(float t, float seed) {
        vec3 a = vec3(0.26, 0.30, 0.36);
        vec3 b = vec3(0.62, 0.50, 0.28);
        vec3 c = vec3(0.74, 0.92, 0.98);
        vec3 d = vec3(0.10 + seed * 0.31, 0.25 + seed * 0.19, 0.61 + seed * 0.16);
        return a + b * cos(6.28318 * (c * t + d));
      }

      void main() {
        float r = length(v_local);
        float ang = atan(v_local.y, v_local.x);
        float edgeNoise = 0.12 * sin(7.0 * ang + v_palette * 11.0 + v_spin * 0.4)
                        + 0.07 * sin(13.0 * ang + v_palette * 17.0);
        float edge = 1.0 + edgeNoise;
        if (r > edge) {
          discard;
        }

        vec2 p = v_local / edge;
        float c = cos(v_spin * 0.25 + u_time * 0.02);
        float s = sin(v_spin * 0.25 + u_time * 0.02);
        mat2 frot = mat2(c, -s, s, c);
        vec2 samplePoint = v_fractal.xy + frot * p * v_fractal.z;
        float warpEnergy = 0.0;
        vec2 warpOffset = vec2(0.0);
        for (int i = 0; i < ${maxWarpBullets}; i++) {
          if (i >= u_warpCount) break;
          vec2 d = v_world - u_warpBullets[i].xy;
          float dist2 = dot(d, d) + 1.0;
          float influence = u_warpBullets[i].z / (1.0 + dist2 * 0.00085);
          vec2 tangent = vec2(-d.y, d.x) * inversesqrt(dist2);
          warpOffset += tangent * influence * 0.045;
          warpEnergy += influence;
        }
        samplePoint += warpOffset;

        vec2 cplx = samplePoint;
        vec2 z = vec2(0.0);
        if (v_mode > 0.5) {
          z = samplePoint;
          vec2 cDrift = vec2(
            sin(u_time * 0.19 + v_palette * 8.3) * 0.0042,
            cos(u_time * 0.17 + v_palette * 6.7) * 0.0042
          );
          cplx = v_juliaC + cDrift;
        }

        int maxIter = int(mix(54.0, 108.0, v_sizeNorm));
        int iBreak = maxIter;
        for (int i = 0; i < 120; i++) {
          if (i >= maxIter) break;
          float x = z.x * z.x - z.y * z.y + cplx.x;
          float y = 2.0 * z.x * z.y + cplx.y;
          z = vec2(x, y);
          if (dot(z, z) > 4.0) {
            iBreak = i;
            break;
          }
        }

        float t = float(iBreak) / float(maxIter);
        t = fract(t + warpEnergy * 0.022);
        vec3 inside = vec3(0.09, 0.11, 0.15);
        vec3 outside = palette(pow(t, 0.82), v_palette);
        vec3 color = mix(outside, inside, step(float(maxIter - 1), float(iBreak)));

        float glow = smoothstep(edge + 0.16, 0.0, r);
        float rim = smoothstep(edge - 0.12, edge, r);
        color *= 0.96 + glow * 0.46;
        color += rim * vec3(0.46, 0.28, 0.10);
        color += vec3(0.04, 0.02, 0.07) * min(1.0, warpEnergy * 0.55);
        color += vec3(0.03, 0.03, 0.04);

        float alpha = smoothstep(edge + 0.06, edge - 0.05, r);
        outColor = vec4(color, alpha);
      }
    `;

    function compile(type, src) {
      const shader = glCtx.createShader(type);
      glCtx.shaderSource(shader, src);
      glCtx.compileShader(shader);
      if (!glCtx.getShaderParameter(shader, glCtx.COMPILE_STATUS)) {
        throw new Error(glCtx.getShaderInfoLog(shader) || 'Shader compile failed');
      }
      return shader;
    }

    const vs = compile(glCtx.VERTEX_SHADER, vertexSource);
    const fs = compile(glCtx.FRAGMENT_SHADER, fragmentSource);
    const program = glCtx.createProgram();
    glCtx.attachShader(program, vs);
    glCtx.attachShader(program, fs);
    glCtx.linkProgram(program);
    if (!glCtx.getProgramParameter(program, glCtx.LINK_STATUS)) {
      throw new Error(glCtx.getProgramInfoLog(program) || 'Shader link failed');
    }
    glCtx.deleteShader(vs);
    glCtx.deleteShader(fs);

    const vao = glCtx.createVertexArray();
    glCtx.bindVertexArray(vao);

    const quad = glCtx.createBuffer();
    glCtx.bindBuffer(glCtx.ARRAY_BUFFER, quad);
    glCtx.bufferData(glCtx.ARRAY_BUFFER, new Float32Array([
      -1, -1,
       1, -1,
      -1,  1,
       1,  1
    ]), glCtx.STATIC_DRAW);
    glCtx.enableVertexAttribArray(0);
    glCtx.vertexAttribPointer(0, 2, glCtx.FLOAT, false, 0, 0);

    const instances = glCtx.createBuffer();
    glCtx.bindBuffer(glCtx.ARRAY_BUFFER, instances);
    glCtx.bufferData(glCtx.ARRAY_BUFFER, maxInstances * floatsPerInstance * 4, glCtx.DYNAMIC_DRAW);

    glCtx.enableVertexAttribArray(1);
    glCtx.vertexAttribPointer(1, 2, glCtx.FLOAT, false, floatsPerInstance * 4, 0);
    glCtx.vertexAttribDivisor(1, 1);

    glCtx.enableVertexAttribArray(2);
    glCtx.vertexAttribPointer(2, 1, glCtx.FLOAT, false, floatsPerInstance * 4, 2 * 4);
    glCtx.vertexAttribDivisor(2, 1);

    glCtx.enableVertexAttribArray(3);
    glCtx.vertexAttribPointer(3, 1, glCtx.FLOAT, false, floatsPerInstance * 4, 3 * 4);
    glCtx.vertexAttribDivisor(3, 1);

    glCtx.enableVertexAttribArray(4);
    glCtx.vertexAttribPointer(4, 3, glCtx.FLOAT, false, floatsPerInstance * 4, 4 * 4);
    glCtx.vertexAttribDivisor(4, 1);

    glCtx.enableVertexAttribArray(5);
    glCtx.vertexAttribPointer(5, 1, glCtx.FLOAT, false, floatsPerInstance * 4, 7 * 4);
    glCtx.vertexAttribDivisor(5, 1);

    glCtx.enableVertexAttribArray(6);
    glCtx.vertexAttribPointer(6, 1, glCtx.FLOAT, false, floatsPerInstance * 4, 8 * 4);
    glCtx.vertexAttribDivisor(6, 1);

    glCtx.enableVertexAttribArray(7);
    glCtx.vertexAttribPointer(7, 1, glCtx.FLOAT, false, floatsPerInstance * 4, 9 * 4);
    glCtx.vertexAttribDivisor(7, 1);

    glCtx.enableVertexAttribArray(8);
    glCtx.vertexAttribPointer(8, 2, glCtx.FLOAT, false, floatsPerInstance * 4, 10 * 4);
    glCtx.vertexAttribDivisor(8, 1);

    glCtx.bindVertexArray(null);
    glCtx.enable(glCtx.BLEND);
    glCtx.blendFunc(glCtx.SRC_ALPHA, glCtx.ONE_MINUS_SRC_ALPHA);

    const uResolution = glCtx.getUniformLocation(program, 'u_resolution');
    const uTime = glCtx.getUniformLocation(program, 'u_time');
    const uWarpCount = glCtx.getUniformLocation(program, 'u_warpCount');
    const uWarpBullets = glCtx.getUniformLocation(program, 'u_warpBullets[0]');

    const data = new Float32Array(maxInstances * floatsPerInstance);
    const warpData = new Float32Array(maxWarpBullets * 3);
    let viewportW = 0;
    let viewportH = 0;

    function resize(pixelW, pixelH) {
      viewportW = pixelW;
      viewportH = pixelH;
    }

    function render(list, timeSec, dpr, warpBullets = []) {
      glCtx.viewport(0, 0, viewportW, viewportH);
      glCtx.clearColor(0, 0, 0, 0);
      glCtx.clear(glCtx.COLOR_BUFFER_BIT);

      if (!list || list.length === 0) return;

      const count = Math.min(list.length, maxInstances);
      for (let i = 0; i < count; i++) {
        const a = list[i];
        const o = i * floatsPerInstance;
        data[o + 0] = a.x * dpr;
        data[o + 1] = a.y * dpr;
        data[o + 2] = a.r * dpr;
        data[o + 3] = a.angle + a.frot;
        data[o + 4] = a.fx;
        data[o + 5] = a.fy;
        data[o + 6] = a.fzoom;
        data[o + 7] = a.fseed;
        data[o + 8] = Math.min(1, a.sizeKey / 4);
        data[o + 9] = a.mode || 0;
        data[o + 10] = a.jx || 0;
        data[o + 11] = a.jy || 0;
      }

      const warpCount = Math.min(warpBullets.length, maxWarpBullets);
      for (let i = 0; i < warpCount; i++) {
        const b = warpBullets[i];
        const o = i * 3;
        warpData[o + 0] = b.x * dpr;
        warpData[o + 1] = b.y * dpr;
        warpData[o + 2] = 0.7 + (1 - b.life) * 0.9;
      }
      for (let i = warpCount; i < maxWarpBullets; i++) {
        const o = i * 3;
        warpData[o + 0] = 0;
        warpData[o + 1] = 0;
        warpData[o + 2] = 0;
      }

      glCtx.useProgram(program);
      glCtx.uniform2f(uResolution, viewportW, viewportH);
      glCtx.uniform1f(uTime, timeSec);
      glCtx.uniform1i(uWarpCount, warpCount);
      glCtx.uniform3fv(uWarpBullets, warpData);
      glCtx.bindVertexArray(vao);
      glCtx.bindBuffer(glCtx.ARRAY_BUFFER, instances);
      glCtx.bufferSubData(glCtx.ARRAY_BUFFER, 0, data.subarray(0, count * floatsPerInstance));
      glCtx.drawArraysInstanced(glCtx.TRIANGLE_STRIP, 0, 4, count);
      glCtx.bindVertexArray(null);
    }

    return { resize, render };
  }

  // ============================================================
  // SHIP
  // ============================================================
  function makeShip() {
    return {
      x: W/2, y: H/2,
      vx: 0, vy: 0,
      angle: -Math.PI/2,
      r: SHIP_SIZE * 0.7,
      thrusting: false,
      fireTimer: 0,
      shotPhase: 0,
      invuln: 2.5, // spawn invulnerability
      blink: 0,
      alive: true
    };
  }

  function drawSierpinski(x1, y1, x2, y2, x3, y3, depth) {
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(x2, y2);
    ctx.lineTo(x3, y3);
    ctx.closePath();
    ctx.stroke();
    if (depth <= 0) return;

    const m12x = (x1 + x2) * 0.5, m12y = (y1 + y2) * 0.5;
    const m23x = (x2 + x3) * 0.5, m23y = (y2 + y3) * 0.5;
    const m31x = (x3 + x1) * 0.5, m31y = (y3 + y1) * 0.5;

    drawSierpinski(x1, y1, m12x, m12y, m31x, m31y, depth - 1);
    drawSierpinski(m12x, m12y, x2, y2, m23x, m23y, depth - 1);
    drawSierpinski(m31x, m31y, m23x, m23y, x3, y3, depth - 1);
  }

  function drawSierpinskiShipHull(sz) {
    const p1 = { x: sz, y: 0 };
    const p2 = { x: -sz * 0.74, y: sz * 0.72 };
    const p3 = { x: -sz * 0.74, y: -sz * 0.72 };
    drawSierpinski(p1.x, p1.y, p2.x, p2.y, p3.x, p3.y, 2);
  }

  function drawMandelbrotOutlineShipHull(sz) {
    const sx = sz * 0.84;
    const sy = sz * 0.88;
    const xOff = -sz * 0.11;
    const n = 88;

    ctx.beginPath();
    for (let i = 0; i <= n; i++) {
      const t = (i / n) * Math.PI * 2;
      const x = 0.5 * Math.cos(t) - 0.25 * Math.cos(2 * t);
      const y = 0.5 * Math.sin(t) - 0.25 * Math.sin(2 * t);
      const px = xOff + x * sx * 2.35;
      const py = y * sy * 1.95;
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.stroke();

    ctx.beginPath();
    const cx = xOff - sx * 1.72;
    const bulbN = 44;
    for (let i = 0; i <= bulbN; i++) {
      const t = (i / bulbN) * Math.PI * 2;
      const px = cx + Math.cos(t) * sx * 0.52;
      const py = Math.sin(t) * sy * 0.52;
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.stroke();
  }

  function drawShipHull(sz) {
    if (getShipFractalClass() === 'mandelbrot_outline') {
      drawMandelbrotOutlineShipHull(sz);
      return;
    }
    drawSierpinskiShipHull(sz);
  }

  function nextFireCooldown(s) {
    const step = FIRE_PATTERN[s.shotPhase % FIRE_PATTERN.length];
    s.shotPhase = (s.shotPhase + 1) % FIRE_PATTERN.length;
    return FIRE_COOLDOWN_BASE * step;
  }

  function drawShip(s) {
    if (!s.alive) return;
    if (s.invuln > 0) {
      // blink
      s.blink += 1;
      if (Math.floor(s.blink / 4) % 2 === 0) return;
    }
    ctx.save();
    ctx.translate(s.x, s.y);
    ctx.rotate(s.angle);
    ctx.strokeStyle = '#fff';
    ctx.lineWidth = 1.3;
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    const sz = SHIP_SIZE * 1.08;
    drawShipHull(sz);

    // small center spar so orientation stays obvious while moving fast
    ctx.beginPath();
    ctx.moveTo(-sz * 0.18, 0);
    ctx.lineTo(sz * 0.62, 0);
    ctx.stroke();

    // thrust flame
    if (s.thrusting && Math.random() > 0.3) {
      ctx.beginPath();
      ctx.moveTo(-sz * 0.72, sz * 0.26);
      ctx.lineTo(-sz * 1.15 - Math.random() * 5, 0);
      ctx.lineTo(-sz * 0.72, -sz * 0.26);
      ctx.stroke();
    }
    ctx.restore();
  }

  function updateShip(s, dt) {
    if (!s.alive) return;
    if (s.invuln > 0) s.invuln -= dt;

    if (keys.left) s.angle -= SHIP_TURN * dt;
    if (keys.right) s.angle += SHIP_TURN * dt;

    s.thrusting = keys.thrust;
    if (s.thrusting) {
      s.vx += Math.cos(s.angle) * SHIP_THRUST * dt;
      s.vy += Math.sin(s.angle) * SHIP_THRUST * dt;
      // cap speed
      const sp = Math.hypot(s.vx, s.vy);
      if (sp > SHIP_MAX_SPEED) {
        s.vx = s.vx/sp * SHIP_MAX_SPEED;
        s.vy = s.vy/sp * SHIP_MAX_SPEED;
      }
      if (Math.random() < 0.5) sfx.thrust();
    }

    // friction
    const fr = Math.pow(1 - SHIP_FRICTION, dt);
    s.vx *= fr;
    s.vy *= fr;

    s.x += s.vx * dt;
    s.y += s.vy * dt;
    wrap(s);

    s.fireTimer -= dt;
    if (!keys.fire && s.fireTimer <= FIRE_COOLDOWN_BASE) {
      s.shotPhase = 0;
    }

    if (keys.fire && s.fireTimer <= 0 && bullets.length < MAX_BULLETS) {
      fireBullet(s);
      s.fireTimer = nextFireCooldown(s);
    }
    firePressed = false;

    if (hyperPressed) {
      hyperspace(s);
    }
    hyperPressed = false;
  }

  function fireBullet(s) {
    const tipX = s.x + Math.cos(s.angle) * SHIP_SIZE;
    const tipY = s.y + Math.sin(s.angle) * SHIP_SIZE;
    bullets.push({
      x: tipX, y: tipY,
      vx: Math.cos(s.angle) * BULLET_SPEED + s.vx * 0.5,
      vy: Math.sin(s.angle) * BULLET_SPEED + s.vy * 0.5,
      life: BULLET_LIFE,
      r: 1.5
    });
    sfx.fire();
  }

  function hyperspace(s) {
    // small chance of malfunction (classic feature)
    sfx.hyper();
    if (Math.random() < 0.08) {
      killShip();
      return;
    }
    s.x = rand(40, W-40);
    s.y = rand(40, H-40);
    s.vx = 0; s.vy = 0;
    s.invuln = 0.5;
  }

  function killShip() {
    if (!ship.alive || ship.invuln > 0) return;
    ship.alive = false;
    explode(ship.x, ship.y, 24, 1.5);
    sfx.death();
    state = 'dying';
    stateTimer = 2.5;
  }

  // ============================================================
  // ASTEROIDS
  // ============================================================
  function makeFractalSeed(sizeKey) {
    const profile = waveProfile || makeWaveProfile(wave);
    const spread = (sizeKey === 4 ? 0.16 : sizeKey === 3 ? 0.11 : sizeKey === 2 ? 0.07 : 0.05) * profile.spreadMul;
    const className = getAsteroidFractalClass();
    const mode = ASTEROID_CLASS_MODES[className];
    const julia = mode === ASTEROID_CLASS_MODES.julia
      ? pickJuliaConstant(profile, sizeKey)
      : { jx: 0, jy: 0 };
    return {
      fx: profile.focusX + rand(-spread, spread),
      fy: profile.focusY + rand(-spread, spread),
      fzoom: profile.zoomBase + Math.random() * profile.zoomVariance,
      fseed: fract(profile.seedBias + Math.random() * 0.43),
      frot: Math.random() * Math.PI * 2,
      mode,
      jx: julia.jx,
      jy: julia.jy
    };
  }

  function deriveFractalChild(parent, hitPoint) {
    const profile = waveProfile || makeWaveProfile(wave);
    let nx = Math.cos(Math.random() * Math.PI * 2);
    let ny = Math.sin(Math.random() * Math.PI * 2);
    if (hitPoint) {
      const dx = hitPoint.x - parent.x;
      const dy = hitPoint.y - parent.y;
      const len = Math.hypot(dx, dy);
      if (len > 0.001) {
        nx = dx / len;
        ny = dy / len;
      }
    }
    const tx = -ny;
    const ty = nx;
    const parentSpan = Math.max(parent.fzoom, parent.baseFzoom * 0.55);
    const radial = parentSpan * (0.34 + Math.random() * 0.28);
    const tangent = parentSpan * rand(-0.25, 0.25);
    const mode = parent.mode != null ? parent.mode : ASTEROID_CLASS_MODES[getAsteroidFractalClass()];
    const julia = mode === ASTEROID_CLASS_MODES.julia
      ? {
          jx: (parent.jx || 0) + rand(-0.018, 0.018),
          jy: (parent.jy || 0) + rand(-0.018, 0.018)
        }
      : { jx: 0, jy: 0 };
    return {
      fx: parent.fx + nx * radial + tx * tangent,
      fy: parent.fy + ny * radial + ty * tangent,
      fzoom: parent.fzoom * (0.5 + Math.random() * 0.15),
      fseed: fract(parent.fseed + profile.paletteDrift + rand(0.04, 0.2)),
      frot: parent.frot + rand(-0.9, 0.9),
      mode,
      jx: julia.jx,
      jy: julia.jy
    };
  }

  function makeAsteroid(x, y, sizeKey, speedBoost = 0, parent = null, hitPoint = null, opts = null) {
    const options = opts || {};
    const profile = waveProfile || makeWaveProfile(wave);
    const r = ASTEROID_SIZES[sizeKey];
    // generate jagged polygon
    const verts = [];
    const n = 10 + Math.floor(Math.random() * 4);
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2;
      const variance = 0.4 + Math.random() * 0.5;
      verts.push({ a, d: r * variance });
    }
    const speed = (ASTEROID_BASE_SPEED + speedBoost + Math.random() * 30) * profile.speedMul;
    const dir = Math.random() * Math.PI * 2;
    const fractal = parent ? deriveFractalChild(parent, hitPoint) : makeFractalSeed(sizeKey);
    const jitter = parent ? parent.r * 0.2 : 0;
    const growthStart = parent ? 0.7 : 0.82;
    const growthMax = ASTEROID_GROWTH_SCALE[sizeKey] * profile.growthMul * rand(1.02, 1.13);
    const lifeSpan = (ASTEROID_GROWTH_LIFE[sizeKey] * rand(0.9, 1.12)) / profile.growthRate;
    const baseFzoom = fractal.fzoom;
    const zoomRate = profile.zoomRate * rand(0.9, 1.1);
    const isBoss = !!options.isBoss || sizeKey === 4;
    const maxHp = options.hp || (isBoss ? BOSS_BASE_HP + Math.floor(wave / BOSS_WAVE_INTERVAL) : 1);
    const seedCycleRate = options.seedCycleRate || (isBoss ? 0.29 + wave * 0.01 : rand(0.003, 0.018));
    return {
      x: x + rand(-jitter, jitter),
      y: y + rand(-jitter, jitter),
      vx: Math.cos(dir) * speed,
      vy: Math.sin(dir) * speed,
      angle: 0,
      spin: rand(-1.2, 1.2),
      baseR: r,
      r: r * growthStart,
      sizeKey,
      verts,
      age: 0,
      lifeSpan,
      growthStart,
      growthMax,
      zoomRate,
      isBoss,
      hp: maxHp,
      maxHp,
      seedCycleRate,
      fx: fractal.fx,
      fy: fractal.fy,
      baseFzoom,
      fzoom: baseFzoom * 1.08,
      fseed: fractal.fseed,
      frot: fractal.frot,
      mode: fractal.mode,
      jx: fractal.jx,
      jy: fractal.jy
    };
  }

  function spawnWave(w) {
    waveProfile = makeWaveProfile(w);
    asteroids = [];
    const isBossWave = w % BOSS_WAVE_INTERVAL === 0;
    if (isBossWave) {
      const bossSpawn = edgeSpawnPoint(40);
      asteroids.push(
        makeAsteroid(
          bossSpawn.x,
          bossSpawn.y,
          4,
          w * 6,
          null,
          null,
          { isBoss: true, hp: BOSS_BASE_HP + Math.floor(w / BOSS_WAVE_INTERVAL) }
        )
      );
      const escorts = Math.min(2 + Math.floor(w / 10), 4);
      for (let i = 0; i < escorts; i++) {
        const p = edgeSpawnPoint(0);
        asteroids.push(makeAsteroid(p.x, p.y, 3, w * 4.5));
      }
      return;
    }

    const count = Math.min(4 + w, 11);
    for (let i = 0; i < count; i++) {
      const p = edgeSpawnPoint(0);
      asteroids.push(makeAsteroid(p.x, p.y, 3, w * 4));
    }
  }

  function drawAsteroid(a) {
    ctx.save();
    ctx.translate(a.x, a.y);
    ctx.rotate(a.angle);
    ctx.strokeStyle = '#fff';
    ctx.lineWidth = 1.5;
    ctx.lineJoin = 'round';
    const scale = a.baseR ? a.r / a.baseR : 1;
    ctx.scale(scale, scale);
    ctx.beginPath();
    for (let i = 0; i < a.verts.length; i++) {
      const v = a.verts[i];
      const px = Math.cos(v.a) * v.d;
      const py = Math.sin(v.a) * v.d;
      if (i === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
    }
    ctx.closePath();
    ctx.stroke();
    ctx.restore();
  }

  function drawAsteroids(timeSec, warpBullets = []) {
    if (fractalRenderer) {
      fractalRenderer.render(asteroids, timeSec, DPR, warpBullets);
      return;
    }
    for (const a of asteroids) drawAsteroid(a);
  }

  function updateAsteroid(a, dt) {
    a.x += a.vx * dt;
    a.y += a.vy * dt;
    a.angle += a.spin * dt;
    a.age += dt;
    const lifeT = Math.min(1, a.age / a.lifeSpan);
    const growthT = Math.pow(lifeT, 0.78);
    const scale = a.growthStart + (a.growthMax - a.growthStart) * growthT;
    a.r = a.baseR * scale;
    const zoomRatio = Math.max(0.22, 1.08 - growthT * (0.56 * a.zoomRate));
    a.fzoom = a.baseFzoom * zoomRatio;
    const hpT = a.maxHp > 1 ? (1 - a.hp / a.maxHp) : 0;
    const cycleBoost = a.isBoss ? (1.4 + hpT * 2.8 + growthT * 1.7) : 1;
    a.fseed = fract(a.fseed + dt * a.seedCycleRate * cycleBoost);
    wrap(a);
  }

  function damageAsteroid(a, hitPoint, grantScore) {
    if (a.hp > 1) {
      a.hp -= 1;
      a.fseed = fract(a.fseed + 0.14 + Math.random() * 0.2);
      a.age = Math.min(a.lifeSpan, a.age + a.lifeSpan * 0.08);
      spawnShockwave(a.x, a.y, a.r * 0.66, a.fseed || 0);
      explode(a.x, a.y, 8, 0.45);
      if (grantScore) score += Math.max(8, Math.floor((ASTEROID_SCORE[a.sizeKey] || 40) * 0.12));
      return false;
    }

    splitAsteroid(a, hitPoint, grantScore);
    return true;
  }

  function splitAsteroid(a, hitPoint = null, grantScore = true) {
    spawnShockwave(a.x, a.y, a.r, a.fseed || 0);
    if (grantScore) score += ASTEROID_SCORE[a.sizeKey];
    if (a.sizeKey === 4) {
      sfx.bangLarge();
      explode(a.x, a.y, 30, 1.9);
      spawnShockwave(a.x, a.y, a.r * 1.2, a.fseed || 0);
      for (let i = 0; i < 3; i++) {
        asteroids.push(makeAsteroid(a.x, a.y, 3, wave * 6.2, a, hitPoint));
      }
      for (let i = 0; i < 2; i++) {
        asteroids.push(makeAsteroid(a.x, a.y, 2, wave * 6.8, a, hitPoint));
      }
    } else if (a.sizeKey === 3) {
      sfx.bangLarge();
      explode(a.x, a.y, 14, 1.0);
      asteroids.push(makeAsteroid(a.x, a.y, 2, wave * 4, a, hitPoint));
      asteroids.push(makeAsteroid(a.x, a.y, 2, wave * 4, a, hitPoint));
    } else if (a.sizeKey === 2) {
      sfx.bangMedium();
      explode(a.x, a.y, 10, 0.8);
      asteroids.push(makeAsteroid(a.x, a.y, 1, wave * 4, a, hitPoint));
      asteroids.push(makeAsteroid(a.x, a.y, 1, wave * 4, a, hitPoint));
    } else {
      sfx.bangSmall();
      explode(a.x, a.y, 8, 0.6);
    }
  }

  // ============================================================
  // SAUCER (UFO)
  // ============================================================
  function spawnSaucer() {
    // small saucer more likely as score climbs
    const isSmall = score > 10000 || Math.random() < Math.min(0.4 + score/30000, 0.7);
    const cfg = isSmall ? SAUCER_SMALL : SAUCER_LARGE;
    const fromLeft = Math.random() < 0.5;
    saucer = {
      x: fromLeft ? -30 : W + 30,
      y: rand(60, H - 60),
      vx: (fromLeft ? 1 : -1) * cfg.speed,
      vy: 0,
      r: cfg.r,
      isSmall,
      cfg,
      fireTimer: cfg.fireRate * 0.6,
      directionTimer: rand(1.5, 3)
    };
  }

  function updateSaucer(dt) {
    if (!saucer) return;
    saucer.x += saucer.vx * dt;
    saucer.y += saucer.vy * dt;

    saucer.directionTimer -= dt;
    if (saucer.directionTimer <= 0) {
      // change vertical direction occasionally
      saucer.vy = randSign() * saucer.cfg.speed * 0.5;
      saucer.directionTimer = rand(1.2, 2.5);
    }
    if (saucer.y < 30) saucer.vy = Math.abs(saucer.vy);
    if (saucer.y > H - 30) saucer.vy = -Math.abs(saucer.vy);

    // off-screen horizontally => done
    if (saucer.vx > 0 && saucer.x > W + 40) saucer = null;
    else if (saucer.vx < 0 && saucer.x < -40) saucer = null;
    if (!saucer) return;

    saucer.fireTimer -= dt;
    if (saucer.fireTimer <= 0 && ship && ship.alive) {
      saucerFire();
      saucer.fireTimer = saucer.cfg.fireRate;
    }
  }

  function saucerFire() {
    let angle;
    if (saucer.cfg.accuracy > 0 && ship && ship.alive) {
      // lead the ship a little
      const dx = ship.x - saucer.x, dy = ship.y - saucer.y;
      angle = Math.atan2(dy, dx);
      // jitter based on accuracy
      angle += (1 - saucer.cfg.accuracy) * (Math.random() - 0.5) * Math.PI;
    } else {
      angle = Math.random() * Math.PI * 2;
    }
    saucerBullets.push({
      x: saucer.x, y: saucer.y,
      vx: Math.cos(angle) * BULLET_SPEED * 0.85,
      vy: Math.sin(angle) * BULLET_SPEED * 0.85,
      life: 1.0,
      r: 1.5
    });
    sfx.saucerFire();
  }

  function drawSaucer() {
    if (!saucer) return;
    ctx.save();
    ctx.translate(saucer.x, saucer.y);
    ctx.strokeStyle = '#fff';
    ctx.lineWidth = 1.5;
    const r = saucer.r;
    // classic vector ufo
    ctx.beginPath();
    ctx.moveTo(-r, 0);
    ctx.lineTo(-r*0.5, -r*0.4);
    ctx.lineTo(r*0.5, -r*0.4);
    ctx.lineTo(r, 0);
    ctx.lineTo(r*0.5, r*0.4);
    ctx.lineTo(-r*0.5, r*0.4);
    ctx.closePath();
    ctx.moveTo(-r, 0); ctx.lineTo(r, 0);
    // dome
    ctx.moveTo(-r*0.5, -r*0.4);
    ctx.lineTo(-r*0.25, -r*0.75);
    ctx.lineTo(r*0.25, -r*0.75);
    ctx.lineTo(r*0.5, -r*0.4);
    ctx.stroke();
    ctx.restore();
  }

  // ============================================================
  // PARTICLES (explosions, debris)
  // ============================================================
  function explode(x, y, count, scale = 1) {
    for (let i = 0; i < count; i++) {
      const a = Math.random() * Math.PI * 2;
      const sp = rand(40, 180) * scale;
      particles.push({
        x, y,
        vx: Math.cos(a) * sp,
        vy: Math.sin(a) * sp,
        life: rand(0.4, 1.0) * scale,
        maxLife: 1,
        size: rand(1, 2.5)
      });
    }
  }

  function spawnShockwave(x, y, sourceRadius, seed = 0) {
    const r0 = Math.max(10, sourceRadius * 0.62);
    const r1 = r0 + sourceRadius * SHOCKWAVE_RADIUS_GAIN;
    shockwaves.push({
      x,
      y,
      r0,
      r1,
      age: 0,
      life: SHOCKWAVE_LIFE * rand(0.92, 1.08),
      phase: Math.random() * Math.PI * 2,
      seed
    });
  }

  function drawShockwaveRing(w, radius, alpha, width, harmonicScale) {
    const points = 84;
    ctx.beginPath();
    for (let i = 0; i <= points; i++) {
      const t = i / points;
      const a = t * Math.PI * 2;
      const jitter = 1 + Math.sin(a * 6 + w.phase) * 0.05 + Math.sin(a * 11 + w.seed * 9) * 0.025;
      const x = w.x + Math.cos(a) * radius * jitter;
      const y = w.y + Math.sin(a) * radius * jitter;
      if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    }
    ctx.globalAlpha = alpha;
    ctx.lineWidth = width;
    ctx.strokeStyle = `hsl(${38 + w.seed * 84}, 92%, ${62 + harmonicScale * 14}%)`;
    ctx.stroke();
  }

  function updateParticles(dt) {
    for (let i = particles.length - 1; i >= 0; i--) {
      const p = particles[i];
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.life -= dt;
      if (p.life <= 0) particles.splice(i, 1);
    }
  }

  function updateShockwaves(dt) {
    for (let i = shockwaves.length - 1; i >= 0; i--) {
      const w = shockwaves[i];
      w.age += dt;
      if (w.age >= w.life) {
        shockwaves.splice(i, 1);
      }
    }
  }

  function drawParticles() {
    ctx.fillStyle = '#fff';
    for (const p of particles) {
      ctx.globalAlpha = Math.max(0, Math.min(1, p.life));
      ctx.fillRect(p.x - p.size/2, p.y - p.size/2, p.size, p.size);
    }
    ctx.globalAlpha = 1;
  }

  function drawShockwaves() {
    if (shockwaves.length === 0) return;
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    for (const w of shockwaves) {
      const t = Math.min(1, w.age / w.life);
      const eased = 1 - Math.pow(1 - t, 2.2);
      const radius = w.r0 + (w.r1 - w.r0) * eased;
      const fade = Math.max(0, 1 - t);

      drawShockwaveRing(w, radius, fade * 0.42, SHOCKWAVE_WIDTH, 0.2);
      drawShockwaveRing(w, radius * 0.74, fade * 0.22, SHOCKWAVE_WIDTH * 0.58, 0.55);
    }
    ctx.restore();
    ctx.globalAlpha = 1;
  }

  // ============================================================
  // BULLETS
  // ============================================================
  function updateBullets(dt) {
    for (let i = bullets.length - 1; i >= 0; i--) {
      const b = bullets[i];
      b.x += b.vx * dt;
      b.y += b.vy * dt;
      b.life -= dt;
      // wrap bullets too (classic)
      if (b.x < 0) b.x += W;
      if (b.x > W) b.x -= W;
      if (b.y < 0) b.y += H;
      if (b.y > H) b.y -= H;
      if (b.life <= 0) bullets.splice(i, 1);
    }
    for (let i = saucerBullets.length - 1; i >= 0; i--) {
      const b = saucerBullets[i];
      b.x += b.vx * dt;
      b.y += b.vy * dt;
      b.life -= dt;
      if (b.x < 0) b.x += W;
      if (b.x > W) b.x -= W;
      if (b.y < 0) b.y += H;
      if (b.y > H) b.y -= H;
      if (b.life <= 0) saucerBullets.splice(i, 1);
    }
  }

  function drawBullets() {
    ctx.fillStyle = '#fff';
    for (const b of bullets) ctx.fillRect(b.x - 1.5, b.y - 1.5, 3, 3);
    for (const b of saucerBullets) {
      const t = 1 - b.life;
      ctx.fillStyle = `hsl(${280 + t * 70}, 95%, ${62 - t * 14}%)`;
      ctx.fillRect(b.x - 1.9, b.y - 1.9, 3.8, 3.8);
    }
  }

  // ============================================================
  // COLLISIONS
  // ============================================================
  function checkCollisions() {
    // bullets vs asteroids
    for (let i = bullets.length - 1; i >= 0; i--) {
      const b = bullets[i];
      for (let j = asteroids.length - 1; j >= 0; j--) {
        const a = asteroids[j];
        if (dist2(b, a) < a.r * a.r) {
          bullets.splice(i, 1);
          const destroyed = damageAsteroid(a, b, true);
          if (destroyed) asteroids.splice(j, 1);
          checkExtraLife();
          break;
        }
      }
    }
    // bullets vs saucer
    if (saucer) {
      for (let i = bullets.length - 1; i >= 0; i--) {
        const b = bullets[i];
        if (dist2(b, saucer) < saucer.r * saucer.r) {
          bullets.splice(i, 1);
          score += saucer.cfg.score;
          explode(saucer.x, saucer.y, 16, 1.0);
          sfx.bangMedium();
          saucer = null;
          checkExtraLife();
          break;
        }
      }
    }
    // ship vs asteroids
    if (ship && ship.alive && ship.invuln <= 0) {
      for (const a of asteroids) {
        if (dist2(ship, a) < (a.r + ship.r) * (a.r + ship.r)) {
          const destroyed = damageAsteroid(a, ship, true);
          if (destroyed) asteroids.splice(asteroids.indexOf(a), 1);
          killShip();
          return;
        }
      }
      // ship vs saucer
      if (saucer && dist2(ship, saucer) < (saucer.r + ship.r) * (saucer.r + ship.r)) {
        explode(saucer.x, saucer.y, 16, 1.0);
        sfx.bangMedium();
        saucer = null;
        killShip();
        return;
      }
      // ship vs saucer bullets
      for (let i = saucerBullets.length - 1; i >= 0; i--) {
        const b = saucerBullets[i];
        if (dist2(ship, b) < (ship.r + b.r) * (ship.r + b.r)) {
          saucerBullets.splice(i, 1);
          killShip();
          return;
        }
      }
    }
    // saucer bullets vs asteroids (saucer can break rocks too)
    for (let i = saucerBullets.length - 1; i >= 0; i--) {
      const b = saucerBullets[i];
      for (let j = asteroids.length - 1; j >= 0; j--) {
        const a = asteroids[j];
        if (dist2(b, a) < a.r * a.r) {
          saucerBullets.splice(i, 1);
          const destroyed = damageAsteroid(a, b, false);
          if (destroyed) asteroids.splice(j, 1);
          break;
        }
      }
    }
  }

  function checkExtraLife() {
    if (score >= nextExtraLife) {
      lives++;
      nextExtraLife += 10000;
      sfx.extraLife();
    }
  }

  // ============================================================
  // GAME FLOW
  // ============================================================
  function startGame() {
    ensureAudio();
    score = 0;
    lives = 3;
    wave = 1;
    nextExtraLife = 10000;
    bullets = [];
    asteroids = [];
    particles = [];
    shockwaves = [];
    saucer = null;
    saucerBullets = [];
    saucerTimer = rand(15, 25);
    ship = makeShip();
    state = 'playing';
    document.getElementById('title-screen').classList.add('hidden');
    document.getElementById('gameover-screen').classList.add('hidden');
    document.getElementById('hud').classList.remove('hidden');
    spawnWave(wave);
  }

  function endGame() {
    state = 'gameover';
    document.getElementById('final-score').textContent = 'SCORE: ' + score.toString().padStart(6, '0');
    document.getElementById('gameover-screen').classList.remove('hidden');
    document.getElementById('hud').classList.add('hidden');
  }

  function respawnShip() {
    // wait until center is clear-ish
    const center = { x: W/2, y: H/2, r: 60 };
    let clear = true;
    for (const a of asteroids) {
      if (dist2(center, a) < (a.r + center.r) * (a.r + center.r)) { clear = false; break; }
    }
    if (saucer && dist2(center, saucer) < (saucer.r + center.r) * (saucer.r + center.r)) clear = false;
    if (clear) {
      ship = makeShip();
      state = 'playing';
    }
  }

  document.getElementById('start-btn').addEventListener('click', startGame);
  document.getElementById('start-btn').addEventListener('touchend', (e) => { e.preventDefault(); startGame(); });
  document.getElementById('restart-btn').addEventListener('click', startGame);
  document.getElementById('restart-btn').addEventListener('touchend', (e) => { e.preventDefault(); startGame(); });

  // ============================================================
  // HUD
  // ============================================================
  function updateHUD() {
    document.getElementById('score').textContent = score.toString().padStart(6, '0');
    let livesStr = '';
    for (let i = 0; i < lives; i++) livesStr += '^';
    document.getElementById('lives').textContent = livesStr;
    const genomeLabel = waveProfile ? waveProfile.name.toUpperCase() : 'FRACTAL';
    const bossLabel = wave % BOSS_WAVE_INTERVAL === 0 ? ' • BOSS' : '';
    document.getElementById('wave').textContent = 'WAVE ' + wave + ' • ' + genomeLabel + bossLabel;
  }

  // ============================================================
  // STARFIELD (subtle background)
  // ============================================================
  const stars = [];
  for (let i = 0; i < 80; i++) {
    stars.push({ x: Math.random(), y: Math.random(), b: Math.random() * 0.4 + 0.1, tw: Math.random() });
  }
  function drawStars(t) {
    for (const s of stars) {
      const flicker = 0.7 + 0.3 * Math.sin(t * 2 + s.tw * 10);
      ctx.fillStyle = `rgba(255,255,255,${s.b * flicker})`;
      ctx.fillRect(s.x * W, s.y * H, 1, 1);
    }
  }

  // ============================================================
  // MAIN LOOP
  // ============================================================
  let lastTime = performance.now();
  let totalTime = 0;

  function frame(now) {
    let dt = (now - lastTime) / 1000;
    if (dt > 0.05) dt = 0.05; // clamp
    lastTime = now;
    totalTime += dt;

    // clear
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, W, H);

    drawStars(totalTime);

    if (state === 'playing' || state === 'dying' || state === 'wavebreak') {
      // dynamic beat speed by remaining asteroid count
      const baseInterval = 1.0;
      const minInterval = 0.3;
      const t = Math.min(1, asteroids.length / 12);
      beatInterval = minInterval + (baseInterval - minInterval) * t;
      updateBeat(dt);

      if (state === 'playing') {
        updateShip(ship, dt);
      }
      // asteroids and saucer always move
      for (const a of asteroids) updateAsteroid(a, dt);

      saucerTimer -= dt;
      if (!saucer && saucerTimer <= 0 && state === 'playing') {
        spawnSaucer();
        saucerTimer = rand(20, 35) - Math.min(wave * 1.5, 10);
      }
      updateSaucer(dt);

      updateBullets(dt);
      updateParticles(dt);
      updateShockwaves(dt);

      if (state === 'playing') checkCollisions();

      // draw
      drawAsteroids(totalTime, saucerBullets);
      drawShockwaves();
      drawSaucer();
      if (state === 'playing') drawShip(ship);
      drawBullets();
      drawParticles();

      // wave progression
      if (state === 'playing' && asteroids.length === 0) {
        state = 'wavebreak';
        stateTimer = 2.0;
      }

      if (state === 'wavebreak') {
        stateTimer -= dt;
        // big wave text
        ctx.save();
        ctx.fillStyle = '#fff';
        ctx.font = 'bold 32px "Press Start 2P", monospace';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.shadowBlur = 20;
        ctx.shadowColor = '#88f';
        ctx.fillText('WAVE ' + (wave + 1), W/2, H/2 - 20);
        ctx.font = '14px "VT323", monospace';
        const nextGenome = makeWaveProfile(wave + 1).name.toUpperCase();
        const nextBoss = (wave + 1) % BOSS_WAVE_INTERVAL === 0 ? ' • BOSS GENOTYPE' : '';
        ctx.fillText('incoming: ' + nextGenome + nextBoss, W/2, H/2 + 20);
        ctx.restore();
        if (stateTimer <= 0) {
          wave++;
          spawnWave(wave);
          state = 'playing';
        }
      }

      if (state === 'dying') {
        stateTimer -= dt;
        if (stateTimer <= 0) {
          lives--;
          if (lives <= 0) {
            endGame();
          } else {
            // wait for clear spawn area
            respawnShip();
            if (state === 'dying') stateTimer = 0.2; // try again shortly
          }
        }
      }

      updateHUD();
    } else if (state === 'title') {
      // animated demo asteroids on title screen
      if (asteroids.length === 0) {
        for (let i = 0; i < 5; i++) {
          asteroids.push(makeAsteroid(rand(0,W), rand(0,H), 3));
        }
      }
      for (const a of asteroids) updateAsteroid(a, dt);
      drawAsteroids(totalTime, []);
    } else if (fractalRenderer) {
      drawAsteroids(totalTime, []);
    }

    requestAnimationFrame(frame);
  }

  requestAnimationFrame(frame);
})();
