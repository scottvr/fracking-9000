(() => {
  'use strict';

function createFractalRenderer(glCtx) {
  const maxInstances = 220;
  const floatsPerInstance = 13;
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
    layout(location=9) in float i_paletteMode;

    uniform vec2 u_resolution;

    out vec2 v_local;
    out vec2 v_world;
    out vec3 v_fractal;
    out float v_palette;
    out float v_sizeNorm;
    out float v_spin;
    out float v_mode;
    out vec2 v_juliaC;
    out float v_paletteMode;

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
      v_paletteMode = i_paletteMode;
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
    in float v_paletteMode;

    uniform float u_time;
    uniform int u_warpCount;
    uniform vec3 u_warpBullets[${maxWarpBullets}];
    out vec4 outColor;

    vec3 paletteCosmic(float t, float seed, float cycle) {
      float phase = seed * 6.28318;
      return vec3(
        0.5 + 0.5 * cos(3.0 + t + cycle * 0.5 + phase * 0.31),
        0.5 + 0.5 * cos(3.0 + t * 0.7 + cycle * 0.3 + phase * 0.19),
        0.5 + 0.5 * cos(3.0 + t * 0.5 + cycle * 0.2 + phase * 0.11)
      );
    }

    vec3 paletteEmber(float t, float seed, float cycle) {
      vec3 c0 = vec3(0.010, 0.000, 0.000);
      vec3 c1 = vec3(0.180, 0.000, 0.000);
      vec3 c2 = vec3(0.600, 0.080, 0.000);
      vec3 c3 = vec3(1.000, 0.420, 0.060);
      vec3 c4 = vec3(1.000, 0.900, 0.350);
      float q = fract(t + cycle * 0.05 + seed * 0.37);
      if (q < 0.22) return mix(c0, c1, q / 0.22);
      if (q < 0.50) return mix(c1, c2, (q - 0.22) / 0.28);
      if (q < 0.78) return mix(c2, c3, (q - 0.50) / 0.28);
      return mix(c3, c4, (q - 0.78) / 0.22);
    }

    vec3 paletteFirefly(float t, float seed, float cycle) {
      float p = (t + seed * 0.11) * 6.28318 + cycle * 1.1;
      float g = pow(0.5 + 0.5 * sin(p + 0.7), 2.5);
      return vec3(
        0.02 + 0.18 * g,
        0.08 + 0.55 * g,
        0.01 + 0.10 * sin(p * 0.6 + 2.0 + seed * 4.0)
      );
    }

    vec3 paletteGold(float t, float seed, float cycle) {
      float sn = max(t + seed * 0.06, 0.000001);
      float q = fract(pow(sn, 0.35) * 0.15 + cycle * 0.02 + seed * 0.28);
      vec3 c0 = vec3(0.000, 0.027, 0.392);
      vec3 c1 = vec3(0.125, 0.420, 0.796);
      vec3 c2 = vec3(0.929, 1.000, 1.000);
      vec3 c3 = vec3(1.000, 0.667, 0.000);
      vec3 c4 = vec3(0.000, 0.008, 0.000);
      if (q < 0.1600) return mix(c0, c1, q / 0.1600);
      if (q < 0.4200) return mix(c1, c2, (q - 0.1600) / 0.2600);
      if (q < 0.6425) return mix(c2, c3, (q - 0.4200) / 0.2225);
      if (q < 0.8575) return mix(c3, c4, (q - 0.6425) / 0.2150);
      return mix(c4, c0, (q - 0.8575) / 0.1425);
    }

    vec3 palettePlasma(float t, float seed, float cycle) {
      float p = t * 2.0 + cycle * 2.0 + seed * 6.28318;
      return vec3(
        0.5 + 0.5 * sin(p),
        0.5 + 0.5 * sin(p + 2.094),
        0.5 + 0.5 * sin(p + 4.188)
      );
    }

    vec3 paletteByMode(float t, float seed, float cycle, float mode) {
      if (mode < 0.5) return paletteCosmic(t, seed, cycle);
      if (mode < 1.5) return paletteEmber(t, seed, cycle);
      if (mode < 2.5) return paletteFirefly(t, seed, cycle);
      if (mode < 3.5) return paletteGold(t, seed, cycle);
      return palettePlasma(t, seed, cycle);
    }

    float chromaOf(vec3 color) {
      float hi = max(max(color.r, color.g), color.b);
      float lo = min(min(color.r, color.g), color.b);
      return hi - lo;
    }

    float lumaOf(vec3 color) {
      return dot(color, vec3(0.2126, 0.7152, 0.0722));
    }

    float paletteCycleRate(float mode, float seed) {
      float drift = fract(seed * 7.13);
      if (mode < 0.5) return 0.045 + drift * 0.085;
      if (mode < 1.5) return 0.060 + drift * 0.110;
      if (mode < 2.5) return 0.050 + drift * 0.080;
      if (mode < 3.5) return 0.060 + drift * 0.105;
      return 0.050 + drift * 0.090;
    }

    vec2 cMul(vec2 a, vec2 b) {
      return vec2(a.x * b.x - a.y * b.y, a.x * b.y + a.y * b.x);
    }

    vec2 cDiv(vec2 a, vec2 b) {
      float denom = dot(b, b);
      if (denom < 1e-10) return vec2(1e6, 1e6);
      return vec2(
        (a.x * b.x + a.y * b.y) / denom,
        (a.y * b.x - a.x * b.y) / denom
      );
    }

    vec2 cPowReal(vec2 z, float power) {
      float r = length(z);
      if (r < 1e-10) return vec2(0.0);
      float theta = atan(z.y, z.x);
      float rp = pow(r, power);
      float phi = theta * power;
      return vec2(rp * cos(phi), rp * sin(phi));
    }

    void main() {
      const float MODE_TAU = 0.0;
      const float MODE_JULIA = 1.0;
      const float MODE_MAGNET = 2.0;
      const float MODE_BUFFALO = 3.0;
      const float MODE_TRICORN = 4.0;
      const float TAU_POWER = 6.28318530718;

      float mode = floor(v_mode + 0.5);
      float r = length(v_local);
      bool isJulia = abs(mode - MODE_JULIA) < 0.5;
      float ang = atan(v_local.y, v_local.x);
      float edgeNoise = 0.12 * sin(7.0 * ang + v_palette * 11.0 + v_spin * 0.4)
                      + 0.07 * sin(13.0 * ang + v_palette * 17.0);
      float edge = 1.0 + edgeNoise;
      // Non-Julia classes keep the rock shell; Julia derives visible silhouette from iteration field.
      if (!isJulia && r > edge) {
        discard;
      }
      if (isJulia && r > 1.22) {
        discard;
      }

      vec2 p = isJulia ? v_local : (v_local / edge);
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
      if (isJulia) {
        z = samplePoint;
        vec2 cDrift = vec2(
          sin(u_time * 0.19 + v_palette * 8.3) * 0.0042,
          cos(u_time * 0.17 + v_palette * 6.7) * 0.0042
        );
        cplx = v_juliaC + cDrift;
      }

      float zoomInv = max(1.0 / max(v_fractal.z, 0.0008), 1.0);
      float zoomBoost = clamp(log2(zoomInv), 0.0, 7.0);
      // Higher base iterations improve micro-detail on small gameplay-sized fractaloids.
      int maxIter = int(clamp(mix(112.0, 312.0, v_sizeNorm) + zoomBoost * 34.0, 100.0, 480.0));
      int iBreak = maxIter;
      float smoothIter = float(maxIter);
      float smoothBase = 2.0;
      float escapeRadius = 2.0;
      if (abs(mode - MODE_TAU) < 0.5) {
        smoothBase = TAU_POWER;
      } else if (abs(mode - MODE_MAGNET) < 0.5) {
        escapeRadius = 10.0;
      }
      float escape2 = escapeRadius * escapeRadius;
      float orbitTrapCross = 1e9;
      float orbitTrapCircle = 1e9;

      for (int i = 0; i < 520; i++) {
        if (i >= maxIter) break;

        if (isJulia) {
          z = vec2(
            z.x * z.x - z.y * z.y + cplx.x,
            2.0 * z.x * z.y + cplx.y
          );
        } else if (abs(mode - MODE_TAU) < 0.5) {
          z = cPowReal(z, TAU_POWER) + cplx;
        } else if (abs(mode - MODE_MAGNET) < 0.5) {
          vec2 z2 = cMul(z, z);
          vec2 numerator = z2 + cplx - vec2(1.0, 0.0);
          vec2 denominator = 2.0 * z + cplx - vec2(2.0, 0.0);
          vec2 q = cDiv(numerator, denominator);
          z = cMul(q, q);
        } else if (abs(mode - MODE_BUFFALO) < 0.5) {
          float zx = z.x;
          float zy = z.y;
          z = vec2(
            abs(zx * zx - zy * zy) + cplx.x,
            abs(2.0 * zx * zy) + cplx.y
          );
        } else if (abs(mode - MODE_TRICORN) < 0.5) {
          float zx = z.x;
          float zy = z.y;
          z = vec2(
            zx * zx - zy * zy + cplx.x,
            -2.0 * zx * zy + cplx.y
          );
        } else {
          z = vec2(
            z.x * z.x - z.y * z.y + cplx.x,
            2.0 * z.x * z.y + cplx.y
          );
        }

        orbitTrapCross = min(orbitTrapCross, min(abs(z.x), abs(z.y)));
        orbitTrapCircle = min(orbitTrapCircle, abs(length(z) - 1.0));

        float mag2 = dot(z, z);
        if (mag2 > escape2) {
          iBreak = i;
          float logZn = 0.5 * log(max(mag2, 1.000001));
          float baseLn = log(max(smoothBase, 2.0));
          float nu = log(max(logZn / log(2.0), 1.000001)) / baseLn;
          smoothIter = float(i) + 1.0 - nu;
          break;
        }
      }

      float iterRatio = clamp(smoothIter / float(maxIter), 0.0, 1.0);
      float bandPhase = warpEnergy * 0.022 + v_palette * 0.17;
      // Force visible variation on tiny fractaloids by quantizing coarse bands.
      float bandCoordWide = smoothIter * mix(0.0052, 0.0096, v_sizeNorm);
      float bandWideQuant = floor(bandCoordWide * 44.0) / 14.0;
      float bandCoordDetail = smoothIter * mix(0.015, 0.044, v_sizeNorm);
      float tWide = fract(bandWideQuant + bandPhase);
      float tDetail = fract(bandCoordDetail + bandPhase * 0.52);
      float t = mix(tWide, tDetail, 0.18);
      float paletteCycle = u_time * paletteCycleRate(v_paletteMode, v_palette) + v_palette * 6.28318;
      float insideMask = step(float(maxIter), float(iBreak));
      float trapCrossTone = exp(-orbitTrapCross * 1.0);
      float trapCircleTone = exp(-orbitTrapCircle * 9.0);
      float trapTone = clamp(trapCrossTone * 0.65 + trapCircleTone * 0.35, 0.0, 1.0);
      vec3 insideBase = vec3(0.09, 0.11, 0.15);
      vec3 insideAccent = paletteByMode(
        fract(t * 0.42 + trapTone * 0.85 + v_palette * 0.19),
        fract(v_palette + 0.13),
        paletteCycle * 0.5 + 0.7,
        mod(v_paletteMode + 0.5, 5.0)
      );
      vec3 inside = mix(insideBase, insideAccent, 0.15 + trapTone * 0.35);
      vec3 outside = paletteByMode(pow(t, 0.9), v_palette, paletteCycle, v_paletteMode);
      float outsideLuma = lumaOf(outside);
      if (outsideLuma < 0.08) {
        vec3 lift = palettePlasma(fract(t * 0.55 + 0.19), fract(v_palette + 0.21), paletteCycle + 0.7);
        float liftMix = smoothstep(0.08, 0.0, outsideLuma) * 0.42;
        outside = mix(outside, lift, liftMix);
      }
      vec3 color = mix(outside, inside, insideMask);

      float edgeForEffects = isJulia ? mix(0.84, 1.03, iterRatio) : edge;
      float glow = smoothstep(edgeForEffects + 0.16, 0.0, r);
      float rim = smoothstep(edgeForEffects - 0.12, edgeForEffects, r);
      color *= 0.96 + glow * 0.46;
      color += rim * vec3(0.46, 0.28, 0.10);
      color += vec3(0.04, 0.02, 0.07) * min(1.0, warpEnergy * 0.55);
      color += vec3(0.03, 0.03, 0.04);
      float colorChroma = chromaOf(color);
      if (colorChroma < 0.12) {
        float accentMode = mod(v_paletteMode + 1.0, 5.0);
        vec3 accent = paletteByMode(fract(v_palette * 1.73 + iterRatio * 0.33), fract(v_palette + 0.37), paletteCycle + 0.83, accentMode);
        float fixAmount = smoothstep(0.12, 0.0, colorChroma);
        color = mix(color, accent + vec3(0.05, 0.03, 0.02), 0.16 + fixAmount * 0.52);
      }

      float alpha = smoothstep(edge + 0.06, edge - 0.05, r);
      if (isJulia) {
        float boundaryBand = smoothstep(0.36, 0.78, iterRatio) * (1.0 - smoothstep(0.88, 0.997, iterRatio));
        float interior = step(float(maxIter), float(iBreak));
        float radialFade = smoothstep(1.22, 0.88, r);
        float filament = 0.65 + 0.35 * sin((samplePoint.x - samplePoint.y) * 18.0 + v_palette * 6.28318 + u_time * 0.32);
        float interiorGate = mix(0.08, 0.28, clamp(filament, 0.0, 1.0));
        alpha = max(boundaryBand * 1.35, interior * interiorGate) * radialFade;
        float structure = max(boundaryBand, interior * interiorGate);
        if (structure < 0.012) {
          float ghost = 0.06 * smoothstep(1.14, 0.26, r) * (0.4 + 0.6 * abs(sin((samplePoint.x + samplePoint.y) * 9.0 + v_palette * 6.28318)));
          alpha = max(alpha, ghost);
        }
        color += vec3(0.06, 0.05, 0.08) * boundaryBand;
      }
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

  glCtx.enableVertexAttribArray(9);
  glCtx.vertexAttribPointer(9, 1, glCtx.FLOAT, false, floatsPerInstance * 4, 12 * 4);
  glCtx.vertexAttribDivisor(9, 1);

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
      const detailNorm = Math.min(1, (a.r * dpr) / Math.max(1, Math.min(viewportW, viewportH) * 0.18));
      data[o + 8] = detailNorm;
      data[o + 9] = a.mode || 0;
      data[o + 10] = a.jx || 0;
      data[o + 11] = a.jy || 0;
      data[o + 12] = a.paletteMode || 0;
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

  window.FrackingFractalRenderer = {
    create: createFractalRenderer
  };
})();
