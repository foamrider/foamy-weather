#version 440
// Aurora & Celestial header sky shader for Foamy Weather.
// Direct GPU implementation of the Aurora & Celestial canvas scene:
// solar/twilight/midnight sky gradients, 34 twinkling stars, dual
// emerald-and-violet Aurora Borealis ribbon waves, soft radial volumetric
// cloud puffs, distant forked lightning, drifting mist bands, multi-depth
// vector snow dots, slanted rain threads, semicircular splash ripples along
// the top rim of the frosted readings strip, and theme-aware headline
// luminance bounds for >= 4.5:1 WCAG text contrast.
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

void main() {
    vec2 res = max(u_res, vec2(1.0));
    float w = res.x;
    float h = res.y;
    vec2 px = qt_TexCoord0 * res;
    float yNorm = qt_TexCoord0.y;
    bool light = u_surface.w > 0.5;
    float scale = max(0.75, h / 225.0);
    float wScale = max(0.75, w / 460.0);

    // ── Sky palette from solar elevation, cover, precipitation & theme ──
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

    vec3 flashCol = rgb(215.0, 228.0, 255.0);
    vec3 s0 = mix(top, flashCol, flash * 0.42);
    vec3 s1 = mix(mid, flashCol, flash * 0.38);
    vec3 s2 = mix(hor, flashCol, flash * 0.30);
    vec3 col = yNorm < 0.55 ? mix(s0, s1, yNorm / 0.55) : mix(s1, s2, (yNorm - 0.55) / 0.45);

    // ── Twinkling stars & dual Aurora Borealis curtains ──
    if (night > 0.35) {
        float nightGate = smoothstep(0.35, 0.65, night);
        float starClear = clamp(1.0 - u_cover, 0.0, 1.0) * (1.0 - u_haze * 0.85);
        if (starClear > 0.01) {
            vec3 starCol = rgb(240.0, 248.0, 255.0);
            for (int i = 0; i < 34; ++i) {
                float fi = float(i);
                vec2 sPos = vec2(hash(fi * 13.1) * w, hash(fi * 29.7) * h * 0.75);
                float sr = (hash(fi) > 0.8 ? 1.45 : 0.95) * scale;
                float d = length(px - sPos);
                if (d < sr + 1.0) {
                    float twinkle = max(0.0, 0.30 + 0.70 * sin(u_time * 2.5 + fi * 2.1));
                    vec2 readBox = (vec2(px.x / w, yNorm) - vec2(0.52, 0.42)) * vec2(3.6, 5.2);
                    float textClear = 1.0 - 0.65 * exp(-dot(readBox, readBox));
                    float a = twinkle * starClear * (light ? 0.35 : 0.85) * nightGate * textClear;
                    float mask = 1.0 - smoothstep(max(0.0, sr - 0.55), sr + 0.65, d);
                    col = mix(col, starCol, clamp(a * mask, 0.0, 1.0));
                }
            }
        }

        if (u_aurora > 0.005) {
            float hMax = h * 0.92;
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
        }
    } else if (u_cover < 0.75) {
        // ── Solar radial glow & atmospheric halo ──
        vec2 sunCenter = vec2(w * 0.22, h * (sunset > 0.3 ? 0.62 : 0.20));
        vec3 sunCol = sunset > 0.3 ? rgb(255.0, 158.0, 74.0) : rgb(255.0, 228.0, 148.0);
        float maxR = max(w * 0.34, 4.0);
        float d = length(px - sunCenter);
        if (d < maxR) {
            float r = clamp((d - 2.0) / (maxR - 2.0), 0.0, 1.0);
            float a0 = light ? 0.52 : 0.42;
            float a1 = light ? 0.18 : 0.14;
            float sunA = r < 0.40 ? mix(a0, a1, r / 0.40) : mix(a1, 0.0, (r - 0.40) / 0.60);
            sunA *= 1.0 - smoothstep(0.55, 0.75, u_cover);
            col = mix(col, sunCol, clamp(sunA, 0.0, 1.0));
        }
    }

    // ── Soft multi-layered volumetric cloud puffs ──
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

    // ── Drifting mist & fog bands ──
    if (u_haze > 0.50) {
        vec3 fogCol = light ? rgb(255.0, 255.0, 255.0) : rgb(200.0, 214.0, 232.0);
        float bandHalf = 24.0 * scale;
        float fogGate = smoothstep(0.50, 0.62, u_haze);
        for (int b = 0; b < 3; ++b) {
            float fb = float(b);
            float fy = h * (0.28 + fb * 0.22) + sin(u_time * 0.60 + fb) * 6.0 * scale;
            float dy = abs(px.y - fy);
            if (dy < bandHalf) {
                float a = (1.0 - dy / bandHalf) * u_haze * (light ? 0.36 : 0.20) * fogGate;
                col = mix(col, fogCol, clamp(a, 0.0, 1.0));
            }
        }
    }

    // ── Headline text readability bounds on continuous sky/cloud/fog layers ──
    // Dark themes (`u_calm.x > 0`): identity below 52% of the luminance cap so
    // dark-night stars and aurora stay untouched, smoothly rolling bright day
    // clouds, fog, sun, and lightning highlights under `u_calm.x` behind the
    // headline while relaxing below the readings strip rim (`yNorm > 0.56`).
    // Light themes (`u_calm.y > 0`): lift dark night and storm layers above
    // `u_calm.y` while preserving pastel aurora and cloud chroma.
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
            // Lift luminance to floorL while keeping saturated pastel chroma.
            vec3 chroma = lin - vec3(lum);
            lin = clamp(vec3(floorL) + chroma * 1.45, 0.0, 1.0);
            float liftedLum = dot(lin, LUMA);
            if (liftedLum < floorL) {
                lin = mix(lin, vec3(1.0), (floorL - liftedLum) / max(1.0 - liftedLum, 1e-4));
            }
        }
    }
    col = clamp(toSrgb(lin), 0.0, 1.0);

    // ── Distant forked lightning, rain streaks, strip-rim splashes & snowflakes ──
    // Soften foreground particle opacity right behind the centered headline text
    // while keeping full intensity across the flanks and readings strip rim.
    vec2 textPocket = (vec2(px.x / w, yNorm) - vec2(0.50, 0.36)) * vec2(2.7, 3.9);
    float particleClear = 1.0 - 0.70 * exp(-dot(textPocket, textPocket));

    if (flash > 0.45 && px.y <= h * 0.68) {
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
        // Fork to the side opposite segment 4 so both branches separate clearly.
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
        float slant = 0.12 + u_wind * 0.42;
        vec3 rainCol = light ? rgb(2.0, 132.0, 199.0) : rgb(186.0, 230.0, 253.0);
        float rainAlpha = 0.34 * particleClear;
        float margin = 20.0 * wScale;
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

    // ── Multi-depth circular snowflakes ──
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
            float fx = fract(hash(fi * 33.3) + prog * u_wind * 0.25 + sin(u_time * 1.40 + fi) * 0.025) * w;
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

    // ── Bottom veil fading seamlessly into the popup surface ──
    float v0 = light ? 0.10 : 0.05;
    float v1 = light ? 0.14 : 0.08;
    float veil = yNorm < 0.58 ? mix(v0, v1, yNorm / 0.58) : mix(v1, 1.0, (yNorm - 0.58) / 0.42);
    col = mix(col, u_surface.rgb, clamp(veil, 0.0, 1.0));

    // Sub-LSB 8-bit dither to prevent gradient banding.
    float dither = fract(sin(dot(px + fract(u_time), vec2(12.9898, 78.233))) * 43758.5453) - 0.5;
    col = clamp(col + dither * (2.0 / 255.0), 0.0, 1.0);

    float mask = topCornerMask(px, res, u_cornerRadius) * qt_Opacity;
    fragColor = vec4(col * mask, mask);
}
