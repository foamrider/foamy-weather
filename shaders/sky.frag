#version 440
// MET-driven header sky shader for Foamy Weather (`aurora`, `fjord`, `pixel`).
// Renders solar/twilight/midnight sky palettes, twinkling stars, dual emerald
// and violet Aurora Borealis curtains, crisp daytime sun + breathing sunbeams,
// drifting clouds, rolling fog banks, wind-directed rain streaks, strip-rim
// splashes, multi-depth snowflakes, forked lightning, and theme-aware headline
// luminance bounds for >= 4.5:1 WCAG text contrast across all three themes.
layout(location = 0) in vec2 qt_TexCoord0;
layout(location = 0) out vec4 fragColor;

layout(std140, binding = 0) uniform buf {
    mat4 qt_Matrix;
    float qt_Opacity;
    float u_time;
    vec2 u_res;
    vec2 u_splash;
    vec2 u_calm;
    float u_sunEl;
    float u_cover;
    float u_rain;
    float u_snow;
    float u_thunder;
    float u_wind;
    float u_haze;
    float u_aurora;
    vec4 u_surface;
    float u_windOff;
    float u_cornerRadius;
    float u_theme;
    float u_windDir;
};

const vec3 LUMA = vec3(0.2126, 0.7152, 0.0722);

vec3 rgb(float r, float g, float b) {
    return vec3(r, g, b) / 255.0;
}

vec3 toLinear(vec3 c) {
    c = max(c, 0.0);
    return mix(c / 12.92, pow((c + 0.055) / 1.055, vec3(2.4)), step(0.04045, c));
}

vec3 toSrgb(vec3 c) {
    c = max(c, 0.0);
    return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c));
}

float hash(float n) {
    return fract(sin(mod(n * 127.1 + 311.7, 6283.1853)) * 43758.5453);
}

float distToSegment(vec2 p, vec2 a, vec2 b) {
    vec2 ab = b - a;
    float len2 = max(dot(ab, ab), 1e-4);
    float h = clamp(dot(p - a, ab) / len2, 0.0, 1.0);
    return length(p - (a + ab * h));
}

// WCAG-safe thunderstorm flash (0.25 Hz: 1024 exact cycles per 4096 s wrap).
float lightningFlash(float thunder, float t) {
    if (thunder <= 0.001) {
        return 0.0;
    }
    float cycle = fract(t * 0.25);
    float d1 = (cycle - 0.22) * 26.0;
    float d2 = (cycle - 0.29) * 34.0;
    float f1 = exp(-d1 * d1);
    float f2 = 0.55 * exp(-d2 * d2);
    return clamp((f1 + f2) * (0.45 + 0.75 * thunder), 0.0, 1.0);
}

// Anti-aliased top rounded corners matching FoamyHeroBand.topRadius.
float topCornerMask(vec2 px, vec2 res, float radius) {
    float r = clamp(radius, 0.0, min(res.x * 0.5, res.y));
    if (r <= 0.5 || px.y >= r) {
        return 1.0;
    }
    if (px.x < r) {
        return 1.0 - smoothstep(r - 0.75, r + 0.75, length(px - vec2(r, r)));
    }
    if (px.x > res.x - r) {
        return 1.0 - smoothstep(r - 0.75, r + 0.75, length(px - vec2(res.x - r, r)));
    }
    return 1.0;
}

// Theme-aware headline luminance bounds: rolls bright day clouds, fog, sun,
// and lightning highlights under `u_calm.x` in dark themes while keeping dark
// night aurora untouched, and lifts dark storm/night skies above `u_calm.y` in
// light themes while preserving pastel chroma.
vec3 applyCalm(vec3 col, float yNorm, bool light) {
    float headZone = 1.0 - smoothstep(0.56, 0.70, yNorm);
    vec3 lin = toLinear(col);
    if (!light && u_calm.x > 0.001) {
        float localCap = u_calm.x * mix(2.2, 1.0, headZone);
        float knee = 0.52 * localCap;
        float lum = dot(lin, LUMA);
        if (lum > knee) {
            float span = max(localCap - knee, 1e-4);
            float hi = lum - knee;
            float rolled = knee + span * (hi / (span + hi));
            lin *= rolled / max(lum, 1e-5);
            lin = max(mix(vec3(rolled), lin, 1.12), vec3(0.0));
            float newLum = dot(lin, LUMA);
            if (newLum > localCap) {
                lin *= localCap / max(newLum, 1e-5);
            }
        }
    } else if (light && u_calm.y > 0.001) {
        float floorL = u_calm.y * mix(0.88, 1.0, headZone);
        float lum = dot(lin, LUMA);
        if (lum < floorL) {
            vec3 chroma = lin - vec3(lum);
            lin = clamp(vec3(floorL) + chroma * 1.45, 0.0, 1.0);
            float liftedLum = dot(lin, LUMA);
            if (liftedLum < floorL) {
                lin = mix(lin, vec3(1.0), (floorL - liftedLum) / max(1.0 - liftedLum, 1e-4));
            }
        }
    }
    return clamp(toSrgb(lin), 0.0, 1.0);
}

// Dual emerald & violet Aurora Borealis ribbon curtains within `0..hMax`.
vec3 drawAuroraCurtains(vec3 col, vec2 px, float w, float hMax, float nightGate, bool light, float scale) {
    if (u_aurora <= 0.005) {
        return col;
    }
    float maxAlpha = (light ? 0.24 : 0.58) * u_aurora * nightGate;
    float nx = px.x / w;
    for (int band = 0; band < 2; ++band) {
        float fb = float(band);
        vec3 bandCol = light
            ? (band == 0 ? rgb(16.0, 175.0, 122.0) : rgb(124.0, 68.0, 232.0))
            : (band == 0 ? rgb(52.0, 211.0, 153.0) : rgb(139.0, 92.0, 246.0));
        float wave = (sin(nx * 5.2 + u_time * (0.55 + fb * 0.20) + fb * 1.7) * 14.0
                    + sin(nx * 11.0 - u_time * 0.80) * 6.0) * scale;
        float curtainTop = hMax * (0.14 + fb * 0.08) + wave;
        float curtainLen = max(hMax * (0.36 + 0.14 * sin(nx * 8.0 + u_time * 0.90)), 1.0);
        float u = (px.y - curtainTop) / curtainLen;
        if (u > 0.0 && u < 1.0) {
            float vertGrad = u < 0.35 ? (u / 0.35) : ((1.0 - u) / 0.65);
            float rays = 0.88 + 0.12 * sin(nx * 84.0 + u_time * 0.65 + fb * 2.1);
            float intensity = (0.45 + 0.55 * sin(nx * 9.0 + u_time * 1.10 + fb)) * maxAlpha * rays;
            col = mix(col, bandCol, clamp(vertGrad * max(0.0, intensity), 0.0, 1.0));
        }
    }
    return col;
}

// Soft breathing sunbeams fanning from `sunCenter` on clear / mostly-clear days.
vec3 drawSunbeams(vec3 col, vec2 px, vec2 sunCenter, vec3 sunCol, float coreR, float w, float sunset, bool light) {
    if (u_cover >= 0.44 || u_haze >= 0.50) {
        return col;
    }
    vec2 rel = px - sunCenter;
    float dist = length(rel);
    float outerR = max(w * 0.56, coreR * 4.0);
    if (rel.y < -12.0 || dist <= coreR * 0.75 || dist >= outerR) {
        return col;
    }
    float beamVis = (1.0 - smoothstep(0.20, 0.44, u_cover)) * (1.0 - sunset * 0.35);
    float ang = atan(rel.y, rel.x);
    float rays = 0.5 + 0.5 * sin(ang * 7.0 - u_time * 0.32 + sin(ang * 3.0 + u_time * 0.20));
    float shafts = rays * rays * (0.65 + 0.35 * sin(ang * 11.0 + u_time * 0.22));
    float innerFade = smoothstep(coreR * 0.75, coreR * 2.6, dist);
    float midStart = max(w * 0.15, coreR * 2.7);
    float outerFade = 1.0 - smoothstep(midStart, max(outerR, midStart + 1.0), dist);
    float downBias = smoothstep(-12.0, 18.0, rel.y);
    float a = (light ? 0.17 : 0.13) * shafts * innerFade * outerFade * downBias * beamVis;
    return mix(col, sunCol, clamp(a, 0.0, 1.0));
}

// Rolling, horizontally drifting fog banks for `fog` forecasts (`u_haze > 0.50`).
vec3 drawRollingFog(vec3 col, vec2 px, float w, float h, float fogDir, bool light, float scale) {
    if (u_haze <= 0.50) {
        return col;
    }
    vec3 fogCol = light ? rgb(255.0, 255.0, 255.0) : rgb(200.0, 214.0, 232.0);
    float bandHalf = 25.0 * scale;
    float fogGate = smoothstep(0.50, 0.62, u_haze);
    float nx = px.x / w;
    for (int b = 0; b < 3; ++b) {
        float fb = float(b);
        float driftPhase = u_time * (0.34 + fb * 0.11) * fogDir;
        float undulate = (sin(nx * 4.6 - driftPhase + fb * 2.1) * 7.0
                        + sin(nx * 9.2 - driftPhase * 1.3 - fb) * 3.5) * scale;
        float fy = h * (0.27 + fb * 0.22) + undulate;
        float dy = abs(px.y - fy);
        if (dy < bandHalf) {
            float density = 0.76 + 0.24 * sin(nx * 3.5 - driftPhase * 0.8 + fb * 1.7);
            float a = (1.0 - dy / bandHalf) * u_haze * (light ? 0.38 : 0.22) * fogGate * density;
            col = mix(col, fogCol, clamp(a, 0.0, 1.0));
        }
    }
    return col;
}

// Shared vector lightning bolt, wind-slanted rain + strip-rim splashes, and
// multi-depth snowflakes for `aurora` and `fjord`.
vec3 drawVectorParticles(
    vec3 col, vec2 px, float w, float h, float flash,
    float scale, float wScale, float particleClear, bool light, float maxBoltY
) {
    if (flash > 0.45 && px.y <= maxBoltY) {
        float strikeSeed = floor(u_time * 0.25);
        vec2 prev = vec2(w * 0.74, 0.0);
        vec2 forkRoot = prev;
        float boltMask = 0.0;
        for (int s = 1; s <= 6; ++s) {
            float fs = float(s);
            vec2 next = vec2(
                prev.x + sin(fs * 3.7 + strikeSeed * 5.3) * 10.0 * wScale,
                (fs / 6.0) * h * 0.66
            );
            float segD = distToSegment(px, prev, next);
            boltMask = max(boltMask, 1.0 - smoothstep(0.25 * scale, 1.55 * scale, segD));
            if (s == 3) {
                forkRoot = next;
            }
            prev = next;
        }
        float forkDir = sin(4.0 * 3.7 + strikeSeed * 5.3) >= 0.0 ? -1.0 : 1.0;
        vec2 forkMid = forkRoot + vec2(forkDir * 16.0 * wScale, h * 0.11);
        vec2 forkTip = forkMid + vec2(forkDir * (14.0 + 4.0 * sin(strikeSeed * 7.1)) * wScale, h * 0.12);
        float forkD = min(distToSegment(px, forkRoot, forkMid), distToSegment(px, forkMid, forkTip));
        boltMask = max(boltMask, 0.85 * (1.0 - smoothstep(0.20 * scale, 1.30 * scale, forkD)));
        if (boltMask > 0.001) {
            vec3 boltCol = light ? rgb(255.0, 255.0, 255.0) : rgb(220.0, 236.0, 255.0);
            float boltAlpha = (light ? 0.85 : 0.52) * particleClear;
            col = mix(col, boltCol, clamp(boltMask * flash * boltAlpha, 0.0, 1.0));
        }
    }

    if (u_rain > 0.05) {
        float dropCount = floor(38.0 * u_rain);
        float slant = (0.08 + u_wind * 0.44) * u_windDir;
        vec3 rainCol = light ? rgb(2.0, 132.0, 199.0) : rgb(186.0, 230.0, 253.0);
        float rainAlpha = 0.34 * particleClear;
        float margin = 24.0 * wScale;
        float span = w + 2.0 * margin;
        float streakLen = (9.0 + 8.0 * u_rain) * (h / 210.0);
        float lineMask = 0.0;

        for (int i = 0; i < 38; ++i) {
            float fi = float(i);
            if (fi >= dropCount) {
                break;
            }
            float prog = fract(hash(fi * 11.3) + u_time * (1.40 + 0.70 * hash(fi * 5.1)));
            float x0 = fract(hash(fi * 27.9) + prog * slant * 0.35) * span - margin;
            float y0 = prog * h;
            vec2 p0 = vec2(x0, y0);
            vec2 p1 = vec2(x0 + streakLen * slant, y0 + streakLen);
            if (abs(px.y - (y0 + streakLen * 0.5)) < streakLen + 2.0) {
                float d = distToSegment(px, p0, p1);
                lineMask = max(lineMask, 1.0 - smoothstep(0.20 * scale, 1.15 * scale, d));
            }
        }
        col = mix(col, rainCol, clamp(lineMask * rainAlpha, 0.0, 1.0));

        // Semicircular splash arcs right along the top edge of weatherMetricStrip
        // when the strip is visible (`u_splash.x > 0`).
        if (u_splash.x > 0.0 && px.y <= u_splash.x + 1.0 && px.y >= u_splash.x - 10.0 * scale) {
            float stripY = u_splash.x;
            vec3 splashCol = light ? rgb(2.0, 132.0, 199.0) : rgb(224.0, 242.0, 254.0);
            float baseSplashA = light ? 0.45 : 0.48;
            float inset = max(u_splash.y, 16.0);
            float innerW = max(w - 2.0 * inset, 1.0);

            for (int i = 0; i < 10; ++i) {
                float fi = float(i);
                float sp = fract(u_time * 2.40 + hash(fi * 19.7));
                if (sp < 0.55) {
                    float k = sp / 0.55;
                    float sx = inset + (0.04 + 0.92 * hash(fi * 37.1)) * innerW;
                    float rad = (1.5 + k * 5.5) * scale;
                    float ringD = abs(length(px - vec2(sx, stripY)) - rad);
                    float arc = (1.0 - smoothstep(0.15 * scale, 1.10 * scale, ringD))
                              * (1.0 - smoothstep(stripY - 0.5, stripY + 0.5, px.y));
                    float a = (1.0 - k) * u_rain * baseSplashA;
                    col = mix(col, splashCol, clamp(arc * a, 0.0, 1.0));
                }
            }
        }
    }

    if (u_snow > 0.05) {
        float flakeCount = floor(42.0 * u_snow);
        vec3 snowCol = light ? rgb(30.0, 64.0, 125.0) : rgb(241.0, 245.0, 255.0);
        for (int i = 0; i < 42; ++i) {
            float fi = float(i);
            if (fi >= flakeCount) {
                break;
            }
            float depth = hash(fi * 7.7);
            float speed = 0.22 + depth * 0.38;
            float prog = fract(hash(fi * 15.1) + u_time * speed);
            float fx = fract(hash(fi * 33.3) + prog * u_wind * 0.28 * u_windDir + sin(u_time * 1.40 + fi) * 0.025) * w;
            float fy = prog * h;
            float r = (1.1 + depth * 2.6) * max(0.75, w / 430.0);
            float d = length(px - vec2(fx, fy));
            if (d < r + 1.0) {
                float dotMask = 1.0 - smoothstep(max(0.0, r - 0.55), r + 0.65, d);
                float a = (light ? (0.22 + depth * 0.28) : (0.35 + depth * 0.48)) * particleClear;
                col = mix(col, snowCol, clamp(dotMask * a, 0.0, 1.0));
            }
        }
    }
    return col;
}

float fjordRidgeY(float nx, float yBase, float amp, float freq, float phase, float h) {
    return h * (yBase
        - sin(nx * freq + phase) * amp
        - cos(nx * freq * 2.3 - phase * 0.7) * amp * 0.42
        - sin(nx * freq * 4.7 + phase * 1.3) * amp * 0.10);
}

void main() {
    vec2 res = max(u_res, vec2(1.0));
    float w = res.x;
    float h = res.y;
    vec2 px = qt_TexCoord0 * res;
    float yNorm = qt_TexCoord0.y;
    bool light = u_surface.w > 0.5;
    float scale = max(0.75, h / 225.0);
    float wScale = max(0.75, w / 460.0);
    int theme = int(floor(clamp(u_theme, 0.0, 2.0) + 0.5));
    float fogDir = u_windDir < -0.05 ? -1.0 : 1.0;

    // ── Shared MET sky palette from solar elevation, cover, precipitation & theme ──
    float sunEl = clamp(u_sunEl, -1.570796, 1.570796);
    float night = sunEl < -0.10 ? 1.0 : (sunEl < 0.08 ? (0.08 - sunEl) / 0.18 : 0.0);
    float overcast = clamp(max(u_haze, max(u_snow, max(u_rain, (u_cover - 0.55) * 1.8))), 0.0, 1.0);
    float sunset = max(0.0, 1.0 - abs(sunEl - 0.03) / 0.18) * (1.0 - overcast);
    float gloom = clamp(max(u_rain * 0.65, max(u_thunder * 0.85, u_cover * 0.45)), 0.0, 1.0);
    float flash = lightningFlash(u_thunder, u_time);

    vec3 top = rgb(34.0, 78.0, 148.0);
    vec3 mid = rgb(64.0, 116.0, 186.0);
    vec3 hor = rgb(128.0, 168.0, 218.0);

    if (sunset > 0.0) {
        top = mix(top, rgb(44.0, 48.0, 96.0), sunset * 0.85);
        mid = mix(mid, rgb(138.0, 76.0, 108.0), sunset * 0.85);
        hor = mix(hor, rgb(226.0, 134.0, 78.0), sunset * 0.92);
    }
    if (night > 0.0) {
        top = mix(top, rgb(11.0, 16.0, 33.0), night);
        mid = mix(mid, rgb(18.0, 28.0, 54.0), night);
        hor = mix(hor, rgb(30.0, 44.0, 76.0), night);
    }
    if (gloom > 0.0) {
        vec3 greyTop = night > 0.5 ? rgb(14.0, 18.0, 30.0) : rgb(42.0, 52.0, 70.0);
        vec3 greyMid = night > 0.5 ? rgb(22.0, 27.0, 42.0) : rgb(64.0, 76.0, 96.0);
        vec3 greyHor = night > 0.5 ? rgb(34.0, 40.0, 56.0) : rgb(96.0, 108.0, 126.0);
        top = mix(top, greyTop, gloom * 0.82);
        mid = mix(mid, greyMid, gloom * 0.82);
        hor = mix(hor, greyHor, gloom * 0.75);
    }
    float whiteout = max(u_haze * 0.72, u_snow * 0.52);
    if (whiteout > 0.0 && night < 0.5) {
        top = mix(top, rgb(96.0, 108.0, 126.0), whiteout);
        mid = mix(mid, rgb(118.0, 130.0, 148.0), whiteout);
        hor = mix(hor, rgb(142.0, 152.0, 168.0), whiteout);
    }

    if (!light) {
        top = mix(top, rgb(20.0, 24.0, 38.0), 0.34);
        mid = mix(mid, rgb(24.0, 29.0, 45.0), 0.30);
        hor = mix(hor, rgb(28.0, 33.0, 49.0), 0.24);
    } else {
        top = mix(top, rgb(212.0, 226.0, 248.0), 0.58);
        mid = mix(mid, rgb(225.0, 235.0, 250.0), 0.60);
        hor = mix(hor, rgb(238.0, 243.0, 252.0), 0.64);
    }

    vec3 flashCol = light ? rgb(242.0, 248.0, 255.0) : rgb(215.0, 228.0, 255.0);
    vec3 s0 = mix(top, flashCol, flash * (light ? 0.50 : 0.42));
    vec3 s1 = mix(mid, flashCol, flash * (light ? 0.45 : 0.38));
    vec3 s2 = mix(hor, flashCol, flash * (light ? 0.36 : 0.30));

    vec2 textPocket = (vec2(px.x / w, yNorm) - vec2(0.50, 0.36)) * vec2(2.7, 3.9);
    float particleClear = 1.0 - 0.70 * exp(-dot(textPocket, textPocket));
    vec2 starBox = (vec2(px.x / w, yNorm) - vec2(0.52, 0.42)) * vec2(3.6, 5.2);
    float textClear = 1.0 - 0.65 * exp(-dot(starBox, starBox));
    float starClear = clamp((0.76 - u_cover) / 0.66, 0.0, 1.0) * (1.0 - u_haze * 0.85);
    vec3 col;

    if (theme == 2) {
        // ══════════════════════════════════════════════════════════════════════
        // Theme 2: PIXEL SKY — 4x integer pixel-art Nordic sky & pine silhouette
        // ══════════════════════════════════════════════════════════════════════
        float pixSize = max(3.0, floor(4.0 * scale + 0.5));
        vec2 ppx = floor(px / pixSize);
        vec2 pres = max(ceil(res / pixSize), vec2(24.0, 16.0));
        float pw = pres.x;
        float ph = pres.y;
        float pxNorm = (ppx.x + 0.5) / pw;
        float pyNorm = (ppx.y + 0.5) / ph;
        vec2 pPocket = (vec2(pxNorm, pyNorm) - vec2(0.50, 0.36)) * vec2(2.7, 3.9);
        float pParticleClear = 1.0 - 0.70 * exp(-dot(pPocket, pPocket));
        vec2 pStarBox = (vec2(pxNorm, pyNorm) - vec2(0.52, 0.42)) * vec2(3.6, 5.2);
        float pTextClear = 1.0 - 0.65 * exp(-dot(pStarBox, pStarBox));

        // 5 quantized sky color bands with 2x2 Bayer checkerboard dithered seams.
        float bandH = max(ph / 5.0, 1.0);
        int bi = clamp(int(floor(ppx.y / bandH)), 0, 4);
        float seamY = floor(float(bi) * bandH);
        if (bi > 0 && abs(ppx.y - seamY) < 0.5 && mod(ppx.x + seamY, 2.0) < 0.5) {
            bi -= 1;
        }
        col = bi == 0 ? s0
            : (bi == 1 ? mix(s0, s1, 0.5)
            : (bi == 2 ? s1
            : (bi == 3 ? mix(s1, s2, 0.5) : s2)));

        if (night > 0.35) {
            float nightGate = smoothstep(0.35, 0.65, night);
            if (starClear > 0.02) {
                vec3 pStarCol = light ? rgb(30.0, 54.0, 102.0) : rgb(232.0, 240.0, 252.0);
                for (int i = 0; i < 20; ++i) {
                    float fi = float(i);
                    float sx = floor(hash(fi * 11.7) * pw);
                    float sy = floor(hash(fi * 23.3) * max(ph * 0.50, 2.0));
                    if (abs(ppx.x - sx) < 0.5 && abs(ppx.y - sy) < 0.5) {
                        float s = sin(u_time * 2.2 + fi * 3.0);
                        if (s > -0.25) {
                            float tw = s > 0.45 ? 1.0 : 0.55;
                            float a = tw * starClear * (light ? 0.42 : 0.88) * nightGate * pTextClear;
                            col = mix(col, pStarCol, clamp(a, 0.0, 1.0));
                        }
                    }
                }
            }

            // Crisp pixel crescent moon when night sky isn't overcast.
            if (u_cover < 0.74 && u_haze < 0.74) {
                vec2 mCenter = vec2(floor(pw * 0.80), floor(ph * 0.20));
                vec2 md = ppx - mCenter;
                float moonVis = (1.0 - smoothstep(0.50, 0.74, u_cover)) * nightGate;
                if (dot(md, md) <= 6.5 && dot(md - vec2(1.4, -0.5), md - vec2(1.4, -0.5)) > 4.2) {
                    vec3 moonCol = light ? rgb(96.0, 125.0, 178.0) : rgb(226.0, 236.0, 255.0);
                    col = mix(col, moonCol, clamp(moonVis * (light ? 0.55 : 0.85), 0.0, 1.0));
                }
            }

            // Vertical 1-cell pixel aurora columns (emerald curtain + violet crown).
            if (u_aurora > 0.005) {
                float pt = floor(u_time * 10.0) / 10.0;
                float ay = floor(ph * 0.16 + sin(ppx.x * 0.16 + pt * 0.9) * 3.5);
                float alen = 6.0 + floor(sin(ppx.x * 0.30 - pt * 1.1) * 2.5);
                float aWave = 0.55 + 0.45 * sin(ppx.x * 0.22 + pt * 1.15);
                if (ppx.y >= ay && ppx.y < ay + alen) {
                    vec3 emCol = light ? rgb(16.0, 178.0, 124.0) : rgb(52.0, 211.0, 153.0);
                    float a = (light ? 0.28 : 0.50) * u_aurora * nightGate * aWave;
                    col = mix(col, emCol, clamp(a, 0.0, 1.0));
                } else if (ppx.y >= ay - 2.0 && ppx.y < ay) {
                    vec3 viCol = light ? rgb(124.0, 68.0, 232.0) : rgb(167.0, 139.0, 250.0);
                    float a = (light ? 0.22 : 0.36) * u_aurora * nightGate * aWave;
                    col = mix(col, viCol, clamp(a, 0.0, 1.0));
                }
            }
        } else if (u_cover < 0.74) {
            // Stepped pixel sun + animated cardinal/diagonal pixel sun-ray pips.
            vec2 sCenter = vec2(floor(pw * 0.80), floor(ph * (sunset > 0.3 ? 0.45 : 0.20)));
            vec2 sd = ppx - sCenter;
            float sunVis = 1.0 - smoothstep(0.50, 0.74, u_cover);
            vec3 pSunCol = sunset > 0.3 ? rgb(251.0, 146.0, 60.0) : rgb(252.0, 211.0, 77.0);
            vec3 pCoreCol = sunset > 0.3 ? rgb(255.0, 214.0, 153.0) : rgb(254.0, 243.0, 199.0);
            float adx = abs(sd.x);
            float ady = abs(sd.y);

            if ((adx <= 2.0 && ady <= 3.0) || (adx <= 3.0 && ady <= 2.0)) {
                vec3 discC = (adx <= 1.0 && ady <= 1.0) ? pCoreCol : pSunCol;
                col = mix(col, discC, clamp(sunVis * (light ? 0.90 : 0.84), 0.0, 1.0));
            } else if (u_cover < 0.44 && u_haze < 0.50) {
                float rayVis = (1.0 - smoothstep(0.20, 0.44, u_cover)) * sunVis;
                float beat = sin(u_time * 2.2);
                bool cardRay = ((adx == 5.0 && ady == 0.0) || (adx == 0.0 && ady == 5.0)) && beat >= -0.25;
                bool diagRay = (adx == 4.0 && ady == 4.0) && beat <= 0.35;
                bool ditherHalo = (adx + ady <= 7.0) && mod(ppx.x + ppx.y, 2.0) < 0.5;
                if (cardRay || diagRay) {
                    col = mix(col, pCoreCol, clamp(rayVis * (light ? 0.80 : 0.72), 0.0, 1.0));
                } else if (ditherHalo) {
                    col = mix(col, pSunCol, clamp(rayVis * (light ? 0.26 : 0.20), 0.0, 1.0));
                }
            }
        }

        // Flat-bottomed 2-tone shaded pixel cumulus clouds.
        if (u_cover > 0.10) {
            float nC = 1.0 + u_cover * 5.0;
            vec3 dayFill = light ? mix(rgb(255.0, 255.0, 255.0), rgb(192.0, 204.0, 222.0), gloom * 0.65) : rgb(203.0, 215.0, 232.0);
            vec3 cFill = sunset > 0.3 ? rgb(240.0, 178.0, 150.0) : mix(dayFill, flashCol, flash * 0.48);
            vec3 cShade = mix(light ? rgb(156.0, 172.0, 194.0) : rgb(104.0, 120.0, 146.0), flashCol, flash * 0.45);
            float fillA = light ? (0.64 - gloom * 0.20) : (0.28 + u_cover * 0.14);
            float shadeA = light ? 0.38 : 0.28;
            float pSpan = pw + 32.0;

            for (int i = 0; i < 6; ++i) {
                float fi = float(i);
                if (fi >= nC) {
                    break;
                }
                float weight = clamp(nC - fi, 0.0, 1.0);
                float tier = float(i - (i / 3) * 3);
                float cx = floor(mod(hash(fi * 19.1) * pSpan + u_windOff * (13.0 + tier * 8.0), pSpan) - 16.0);
                float cy = floor(ph * (0.16 + 0.30 * hash(fi * 7.9)));
                float cw = 12.0 + floor(hash(fi * 3.3) * 10.0);
                bool inMain = ppx.x >= cx && ppx.x < cx + cw && ppx.y >= cy && ppx.y < cy + 3.0;
                bool inTop1 = ppx.x >= cx + 2.0 && ppx.x < cx + cw - 2.0 && ppx.y >= cy - 2.0 && ppx.y < cy;
                bool inTop2 = ppx.x >= cx + 4.0 && ppx.x < cx + cw - 5.0 && abs(ppx.y - (cy - 3.0)) < 0.5;
                bool inBase = ppx.x >= cx && ppx.x < cx + cw && abs(ppx.y - (cy + 3.0)) < 0.5;
                if (inMain || inTop1 || inTop2) {
                    col = mix(col, cFill, clamp(fillA * weight, 0.0, 1.0));
                } else if (inBase) {
                    col = mix(col, cShade, clamp(shadeA * weight, 0.0, 1.0));
                }
            }
        }

        // Stepped pixel fog banks with checkerboard-dithered edges (`fog` only).
        if (u_haze > 0.50) {
            vec3 pFogCol = light ? rgb(255.0, 255.0, 255.0) : rgb(204.0, 216.0, 234.0);
            float fogGate = smoothstep(0.50, 0.62, u_haze);
            float fogA = (light ? 0.42 : 0.25) * u_haze * fogGate;
            float fStep = floor(u_time * 4.0) * 0.25 * fogDir;
            for (int b = 0; b < 3; ++b) {
                float fb = float(b);
                float fy = floor(ph * (0.23 + fb * 0.16) + sin(ppx.x * 0.14 - fStep + fb * 2.0) * 1.6);
                float dy = abs(ppx.y - fy);
                if (dy <= 1.0 || (dy <= 2.0 && mod(ppx.x + ppx.y, 2.0) < 0.5)) {
                    col = mix(col, pFogCol, clamp(fogA, 0.0, 1.0));
                }
            }
        }

        // Stepped Nordic pine-and-ridge horizon silhouette cresting above the strip.
        float ridgeY = floor(ph * 0.64 - sin(ppx.x * 0.09) * 2.5 - cos(ppx.x * 0.22) * 1.4);
        float treeCell = floor(ppx.x / 4.0);
        float lx = mod(ppx.x, 4.0);
        float treeTop = ridgeY;
        if (hash(treeCell * 17.3) > 0.26) {
            float spire = hash(treeCell * 31.1) > 0.5 ? 3.0 : 2.0;
            if (abs(lx - 1.0) < 0.5) {
                treeTop = ridgeY - spire;
            } else if (lx <= 2.0) {
                treeTop = ridgeY - max(1.0, spire - 1.0);
            }
        }
        if (ppx.y >= treeTop) {
            vec3 pineBase = light
                ? mix(u_surface.rgb, rgb(66.0, 96.0, 140.0), 0.80)
                : mix(u_surface.rgb, rgb(14.0, 19.0, 33.0), 0.82);
            vec3 pineCol = mix(s2, pineBase, 0.80);
            if (ppx.y >= ridgeY + 2.0) {
                pineCol = mix(pineCol, pineBase, 0.45);
            }
            col = pineCol;
        }

        col = applyCalm(col, pyNorm, light);

        // Stepped 1-art-pixel forked lightning bolt.
        float pBoltMaxY = min(treeTop, floor(ph * 0.64));
        if (flash > 0.45 && ppx.y <= pBoltMaxY) {
            float strikeSeed = floor(u_time * 0.25);
            float prevX = floor(pw * 0.74);
            float prevY = 0.0;
            float forkRootX = prevX;
            float forkRootY = 0.0;
            bool hitBolt = false;
            float totalH = max(floor(ph * 0.64), 6.0);

            for (int s = 1; s <= 6; ++s) {
                float fs = float(s);
                float nextX = prevX + floor(sin(fs * 3.7 + strikeSeed * 5.3) * 2.5 + 0.5);
                float nextY = floor((fs / 6.0) * totalH);
                if (ppx.y >= prevY && ppx.y <= nextY) {
                    float segT = (ppx.y - prevY) / max(nextY - prevY, 1.0);
                    float bx = floor(mix(prevX, nextX, segT) + 0.5);
                    if (abs(ppx.x - bx) < 0.6) {
                        hitBolt = true;
                    }
                }
                if (s == 3) {
                    forkRootX = nextX;
                    forkRootY = nextY;
                }
                prevX = nextX;
                prevY = nextY;
            }
            float forkDir = sin(4.0 * 3.7 + strikeSeed * 5.3) >= 0.0 ? -1.0 : 1.0;
            float forkEndY = forkRootY + max(floor(ph * 0.23), 3.0);
            if (!hitBolt && ppx.y >= forkRootY && ppx.y <= forkEndY) {
                float ft = (ppx.y - forkRootY) / max(forkEndY - forkRootY, 1.0);
                float fx = floor(forkRootX + forkDir * ft * (7.5 + sin(strikeSeed * 7.1)) + 0.5);
                if (abs(ppx.x - fx) < 0.6) {
                    hitBolt = true;
                }
            }
            if (hitBolt) {
                vec3 pBoltCol = light ? rgb(255.0, 255.0, 255.0) : rgb(224.0, 238.0, 255.0);
                float boltA = (light ? 0.90 : 0.58) * pParticleClear;
                col = mix(col, pBoltCol, clamp(flash * boltA, 0.0, 1.0));
            }
        }

        // Wind-slanted 1x2 / 1x3 pixel rain streaks + pixel strip-rim splash pips.
        if (u_rain > 0.05) {
            float nR = floor(28.0 * u_rain);
            float pSlant = (0.12 + u_wind * 0.50) * u_windDir;
            vec3 pRainCol = light ? rgb(2.0, 132.0, 199.0) : rgb(146.0, 218.0, 253.0);
            float pRainA = (light ? 0.52 : 0.48) * pParticleClear;
            bool hitRain = false;

            for (int i = 0; i < 28; ++i) {
                float fi = float(i);
                if (fi >= nR) {
                    break;
                }
                float pr = fract(hash(fi * 13.3) + u_time * (1.35 + 0.55 * hash(fi * 5.7)));
                float rx = floor(fract(hash(fi * 29.9) + pr * pSlant * 0.35) * pw);
                float ry = floor(pr * ph);
                float dy = ppx.y - ry;
                if (dy >= 0.0 && dy <= 2.0) {
                    float sx = floor(rx + dy * pSlant + 0.5);
                    if (abs(ppx.x - sx) < 0.5) {
                        hitRain = true;
                        break;
                    }
                }
            }
            if (hitRain) {
                col = mix(col, pRainCol, clamp(pRainA, 0.0, 1.0));
            }

            if (u_splash.x > 0.0) {
                float pStripY = floor(u_splash.x / pixSize);
                if (ppx.y <= pStripY && ppx.y >= pStripY - 2.0) {
                    vec3 pSplashCol = light ? rgb(2.0, 132.0, 199.0) : rgb(224.0, 242.0, 254.0);
                    float pInset = ceil(max(u_splash.y, 16.0) / pixSize);
                    float pInnerW = max(pw - 2.0 * pInset, 1.0);
                    for (int i = 0; i < 10; ++i) {
                        float fi = float(i);
                        float sp = fract(u_time * 2.40 + hash(fi * 19.7));
                        if (sp < 0.55) {
                            float k = sp / 0.55;
                            float psx = floor(pInset + (0.04 + 0.92 * hash(fi * 37.1)) * pInnerW);
                            float spread = k < 0.45 ? 1.0 : 2.0;
                            float lift = k < 0.45 ? 1.0 : 2.0;
                            if (abs(abs(ppx.x - psx) - spread) < 0.5 && abs(ppx.y - (pStripY - lift)) < 0.5) {
                                float sa = (1.0 - k * 0.7) * u_rain * (light ? 0.55 : 0.62);
                                col = mix(col, pSplashCol, clamp(sa, 0.0, 1.0));
                            }
                        }
                    }
                }
            }
        }

        // Wind-drifting 1x1 & 2x2 pixel snowflakes.
        if (u_snow > 0.05) {
            float nS = floor(28.0 * u_snow);
            vec3 pSnowCol = light ? rgb(30.0, 64.0, 125.0) : rgb(244.0, 248.0, 255.0);
            for (int i = 0; i < 28; ++i) {
                float fi = float(i);
                if (fi >= nS) {
                    break;
                }
                float depth = hash(fi * 7.7);
                float pr = fract(hash(fi * 17.7) + u_time * (0.24 + depth * 0.34));
                float sx = floor(fract(hash(fi * 31.1) + pr * u_wind * 0.28 * u_windDir + sin(u_time * 1.3 + fi) * 0.025) * pw);
                float sy = floor(pr * ph);
                float extent = depth > 0.72 ? 1.0 : 0.0;
                if (ppx.x >= sx && ppx.x <= sx + extent && ppx.y >= sy && ppx.y <= sy + extent) {
                    float a = (light ? (0.34 + depth * 0.26) : (0.50 + depth * 0.40)) * pParticleClear;
                    col = mix(col, pSnowCol, clamp(a, 0.0, 1.0));
                    break;
                }
            }
        }

        // Quantized bottom fade into the popup surface so 4x4 pixel blocks stay flat.
        float pv0 = light ? 0.08 : 0.04;
        float pv1 = light ? 0.12 : 0.07;
        float pVeil = pyNorm < 0.66 ? mix(pv0, pv1, pyNorm / 0.66) : mix(pv1, 1.0, (pyNorm - 0.66) / 0.34);
        col = mix(col, u_surface.rgb, clamp(pVeil, 0.0, 1.0));
    } else if (theme == 1) {
        // ══════════════════════════════════════════════════════════════════════
        // Theme 1: FJORD — Nordic mountain parallax ridges, valley mist & sky
        // ══════════════════════════════════════════════════════════════════════
        col = yNorm < 0.55 ? mix(s0, s1, yNorm / 0.55) : mix(s1, s2, (yNorm - 0.55) / 0.45);

        if (night > 0.35) {
            float nightGate = smoothstep(0.35, 0.65, night);
            if (starClear > 0.01 && px.y < h * 0.60) {
                vec3 starCol = light ? rgb(38.0, 64.0, 114.0) : rgb(240.0, 248.0, 255.0);
                for (int i = 0; i < 26; ++i) {
                    float fi = float(i);
                    vec2 sPos = vec2(hash(fi * 17.3) * w, hash(fi * 23.9) * h * 0.54);
                    float sr = (hash(fi) > 0.78 ? 1.40 : 0.92) * scale;
                    float d = length(px - sPos);
                    if (d < sr + 1.0) {
                        float twinkle = max(0.0, 0.32 + 0.68 * sin(u_time * 2.2 + fi * 3.1));
                        float a = twinkle * starClear * (light ? 0.35 : 0.82) * nightGate * textClear;
                        float sMask = 1.0 - smoothstep(max(0.0, sr - 0.55), sr + 0.65, d);
                        col = mix(col, starCol, clamp(a * sMask, 0.0, 1.0));
                    }
                }
            }
            col = drawAuroraCurtains(col, px, w, h * 0.70, nightGate, light, scale);
        }

        // Celestial disc (Sun by day with sunbeams, crescent Moon on clear night).
        if (u_cover < 0.75 && u_haze < 0.75) {
            vec2 cPos = vec2(w * 0.78, h * (night > 0.5 ? 0.22 : (sunset > 0.3 ? 0.46 : 0.21)));
            vec3 discCol = night > 0.5
                ? rgb(214.0, 230.0, 255.0)
                : (sunset > 0.3 ? rgb(255.0, 166.0, 84.0) : rgb(255.0, 226.0, 134.0));
            float discR = max(7.0 * scale, w * 0.025);
            float cVis = (1.0 - smoothstep(0.50, 0.75, u_cover)) * (1.0 - smoothstep(0.40, 0.75, u_haze));

            if (night <= 0.35) {
                col = drawSunbeams(col, px, cPos, discCol, discR, w, sunset, light);
            }

            float glowR = max(w * 0.17, discR + 4.0);
            float d = length(px - cPos);
            if (d < glowR) {
                float r = clamp((d - 2.0) / max(glowR - 2.0, 1.0), 0.0, 1.0);
                float glowA = (1.0 - r) * (1.0 - r) * (light ? 0.48 : 0.38) * cVis;
                col = mix(col, discCol, clamp(glowA, 0.0, 1.0));
            }
            if (d < discR + 1.2) {
                float dMask = 1.0 - smoothstep(max(0.0, discR - 0.75), discR + 0.75, d);
                float phase = 1.0;
                if (night > 0.5) {
                    float shadowD = length(px - (cPos + vec2(-discR * 0.48, -discR * 0.18)));
                    phase = 0.18 + 0.82 * smoothstep(discR * 0.76, discR * 0.94, shadowD);
                }
                float discA = dMask * phase * cVis * (light ? 0.86 : 0.80);
                col = mix(col, discCol, clamp(discA, 0.0, 1.0));
            }
        }

        // Flat-bottomed vector cumulus cloud bands drifting behind peaks.
        if (u_cover > 0.10) {
            float nClouds = 1.0 + u_cover * 5.0;
            vec3 fDayCloud = light
                ? mix(rgb(255.0, 255.0, 255.0), rgb(194.0, 206.0, 224.0), gloom * 0.65)
                : mix(s2, rgb(215.0, 228.0, 248.0), 0.48);
            vec3 cCol = sunset > 0.3 ? rgb(240.0, 178.0, 148.0) : mix(fDayCloud, flashCol, flash * 0.42);
            float baseA = light ? (0.54 - gloom * 0.18) : (0.20 + u_cover * 0.14);
            float margin = 96.0 * wScale;
            float span = w + 2.0 * margin;

            for (int i = 0; i < 6; ++i) {
                float fi = float(i);
                if (fi >= nClouds) {
                    break;
                }
                float weight = clamp(nClouds - fi, 0.0, 1.0);
                float cx = mod(hash(fi * 31.7) * span + u_windOff * (38.0 + fi * 16.0) * wScale, span) - margin;
                float cy = h * (0.16 + 0.27 * hash(fi * 14.3));
                float cw = (68.0 + 54.0 * hash(fi * 9.1)) * wScale;
                float ch = max(cw * 0.26, 4.0);
                if (abs(px.x - cx) < cw * 0.65 && abs(px.y - cy) < ch * 1.4) {
                    float halfSeg = max((cw - ch) * 0.5, 0.5);
                    float dPill = distToSegment(px, vec2(cx - halfSeg, cy + ch * 0.5), vec2(cx + halfSeg, cy + ch * 0.5)) - ch * 0.5;
                    float dL1 = length(px - vec2(cx - cw * 0.16, cy + ch * 0.18)) - ch * 0.62;
                    float dL2 = length(px - vec2(cx + cw * 0.15, cy + ch * 0.26)) - ch * 0.50;
                    float sdf = max(min(dPill, min(dL1, dL2)), px.y - (cy + ch));
                    if (sdf < 1.0) {
                        float cMask = 1.0 - smoothstep(-0.7, 0.7, sdf);
                        col = mix(col, cCol, clamp(cMask * baseA * weight, 0.0, 1.0));
                    }
                }
            }
        }

        col = drawRollingFog(col, px, w, h, fogDir, light, scale);

        // 3 Parallax Nordic Fjord Mountain Ridges + Valley Mist weaving between them.
        float nx = px.x / w;
        vec3 ridgeAnchor = light
            ? mix(u_surface.rgb, rgb(76.0, 106.0, 152.0), 0.78)
            : mix(u_surface.rgb, rgb(16.0, 22.0, 38.0), 0.78);
        vec3 farCol = mix(s2, ridgeAnchor, light ? 0.44 : 0.54);
        vec3 midCol = mix(s2, ridgeAnchor, light ? 0.68 : 0.76);
        vec3 nearCol = mix(s2, ridgeAnchor, light ? 0.86 : 0.92);

        float farY = fjordRidgeY(nx, 0.63, 0.105, 4.2, 0.5, h);
        col = mix(col, farCol, smoothstep(farY - 0.75, farY + 0.75, px.y));

        if (u_haze > 0.20 || u_rain > 0.20 || u_snow > 0.20) {
            float mistStr = clamp(u_haze * 0.46 + u_rain * 0.18 + u_snow * 0.16, 0.0, 0.50);
            float mistCenter = h * (0.61 + 0.024 * sin(nx * 5.0 - u_time * 0.36 * fogDir));
            float mistHalf = max(h * 0.13, 1.0);
            float mistBand = max(0.0, 1.0 - abs(px.y - mistCenter) / mistHalf);
            mistBand *= 0.72 + 0.28 * sin(nx * 7.5 + u_time * 0.42 * fogDir);
            vec3 mistCol = light ? rgb(246.0, 249.0, 255.0) : rgb(182.0, 200.0, 228.0);
            col = mix(col, mistCol, clamp(mistBand * mistStr, 0.0, 1.0));
        }

        float midY = fjordRidgeY(nx, 0.72, 0.082, 5.5, 2.1, h);
        col = mix(col, midCol, smoothstep(midY - 0.75, midY + 0.75, px.y));

        float nearY = fjordRidgeY(nx, 0.82, 0.055, 3.6, 4.0, h);
        col = mix(col, nearCol, smoothstep(nearY - 0.75, nearY + 0.75, px.y));

        col = applyCalm(col, yNorm, light);
        col = drawVectorParticles(col, px, w, h, flash, scale, wScale, particleClear, light, farY + 6.0 * scale);

        float fv0 = light ? 0.08 : 0.04;
        float fv1 = light ? 0.12 : 0.07;
        float fVeil = yNorm < 0.64 ? mix(fv0, fv1, yNorm / 0.64) : mix(fv1, 1.0, (yNorm - 0.64) / 0.36);
        col = mix(col, u_surface.rgb, clamp(fVeil, 0.0, 1.0));
        float fDither = fract(sin(dot(px + fract(u_time), vec2(12.9898, 78.233))) * 43758.5453) - 0.5;
        col = clamp(col + fDither * (2.0 / 255.0), 0.0, 1.0);
    } else {
        // ══════════════════════════════════════════════════════════════════════
        // Theme 0: AURORA (default) — Aurora & Celestial procedural sky
        // ══════════════════════════════════════════════════════════════════════
        col = yNorm < 0.55 ? mix(s0, s1, yNorm / 0.55) : mix(s1, s2, (yNorm - 0.55) / 0.45);

        if (night > 0.35) {
            float nightGate = smoothstep(0.35, 0.65, night);
            if (starClear > 0.01) {
                vec3 starCol = light ? rgb(38.0, 64.0, 114.0) : rgb(240.0, 248.0, 255.0);
                for (int i = 0; i < 34; ++i) {
                    float fi = float(i);
                    vec2 sPos = vec2(hash(fi * 13.1) * w, hash(fi * 29.7) * h * 0.75);
                    float sr = (hash(fi) > 0.8 ? 1.45 : 0.95) * scale;
                    float d = length(px - sPos);
                    if (d < sr + 1.0) {
                        float twinkle = max(0.0, 0.30 + 0.70 * sin(u_time * 2.5 + fi * 2.1));
                        float a = twinkle * starClear * (light ? 0.35 : 0.85) * nightGate * textClear;
                        float sMask = 1.0 - smoothstep(max(0.0, sr - 0.55), sr + 0.65, d);
                        col = mix(col, starCol, clamp(a * sMask, 0.0, 1.0));
                    }
                }
            }
            col = drawAuroraCurtains(col, px, w, h * 0.92, nightGate, light, scale);
        } else if (u_cover < 0.74) {
            // Crisp solar core, radial corona & gentle breathing sunbeams.
            vec2 sunCenter = vec2(w * 0.20, h * (sunset > 0.3 ? 0.58 : 0.19));
            vec3 sunCol = sunset > 0.3 ? rgb(255.0, 158.0, 74.0) : rgb(255.0, 228.0, 148.0);
            vec3 coreCol = sunset > 0.3 ? rgb(255.0, 210.0, 142.0) : rgb(255.0, 246.0, 206.0);
            float coreR = max(9.5 * scale, w * 0.021);
            float sunVis = 1.0 - smoothstep(0.50, 0.74, u_cover);

            col = drawSunbeams(col, px, sunCenter, sunCol, coreR, w, sunset, light);

            float maxR = max(w * 0.34, coreR + 4.0);
            float d = length(px - sunCenter);
            if (d < maxR) {
                float r = clamp((d - 2.0) / (maxR - 2.0), 0.0, 1.0);
                float pulse = 0.94 + 0.06 * sin(u_time * 0.9);
                float a0 = (light ? 0.54 : 0.44) * pulse;
                float a1 = light ? 0.18 : 0.14;
                float sunA = r < 0.40 ? mix(a0, a1, r / 0.40) : mix(a1, 0.0, (r - 0.40) / 0.60);
                col = mix(col, sunCol, clamp(sunA * sunVis, 0.0, 1.0));
            }
            if (d < coreR + 1.5) {
                float cMask = 1.0 - smoothstep(max(0.0, coreR - 0.9), coreR + 0.9, d);
                col = mix(col, coreCol, clamp(cMask * sunVis * (light ? 0.76 : 0.66), 0.0, 1.0));
            }
        }

        // Soft multi-layered volumetric cloud puffs.
        if (u_cover > 0.10) {
            float puffCount = 10.0 + u_cover * 14.0;
            vec3 baseCloudCol = sunset > 0.3
                ? rgb(236.0, 168.0, 142.0)
                : (light ? rgb(255.0, 255.0, 255.0) : rgb(178.0, 196.0, 224.0));
            float baseAlpha = (light ? 0.32 : 0.16) * (0.50 + u_cover * 0.60);
            float margin = 90.0 * wScale;
            float span = w + 2.0 * margin;

            for (int i = 0; i < 24; ++i) {
                float fi = float(i);
                if (fi >= puffCount) {
                    break;
                }
                float weight = clamp(puffCount - fi, 0.0, 1.0);
                float tier = float(i - (i / 3) * 3);
                float driftPx = u_windOff * (52.0 + tier * 38.0) * wScale;
                float cx = mod(hash(fi * 43.1) * span + driftPx, span) - margin;
                float cy = (0.12 + 0.52 * hash(fi * 19.9)) * h;
                float cr = (28.0 + 38.0 * hash(fi * 7.3)) * (w / 420.0);
                float d = length(px - vec2(cx, cy));
                if (d < cr) {
                    float k = clamp((d - cr * 0.10) / max(cr * 0.90, 1.0), 0.0, 1.0);
                    col = mix(col, baseCloudCol, clamp(baseAlpha * (1.0 - k) * weight, 0.0, 1.0));
                }
            }
        }

        col = drawRollingFog(col, px, w, h, fogDir, light, scale);
        col = applyCalm(col, yNorm, light);
        col = drawVectorParticles(col, px, w, h, flash, scale, wScale, particleClear, light, h * 0.68);

        float v0 = light ? 0.10 : 0.05;
        float v1 = light ? 0.14 : 0.08;
        float veil = yNorm < 0.58 ? mix(v0, v1, yNorm / 0.58) : mix(v1, 1.0, (yNorm - 0.58) / 0.42);
        col = mix(col, u_surface.rgb, clamp(veil, 0.0, 1.0));
        float dither = fract(sin(dot(px + fract(u_time), vec2(12.9898, 78.233))) * 43758.5453) - 0.5;
        col = clamp(col + dither * (2.0 / 255.0), 0.0, 1.0);
    }

    float mask = topCornerMask(px, res, u_cornerRadius) * qt_Opacity;
    fragColor = vec4(col * mask, mask);
}
