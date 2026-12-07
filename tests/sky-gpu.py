"""The Aurora & Celestial sky on a real GPU (headless: eglfs on a DRM render
node), on the Omarchy test host via the foamy-kit harness. Skipped when there
is no render node or no eglfs platform plugin; the offscreen software renderer
draws no ShaderEffect.

Checks:
1. Clear winter night renders the Aurora Borealis curtains and starfield, and
   keeps them intact when Quickshell replaces the popup's window across close
   and open (both animated and reduced-motion still mode). Overcast night hides
   both behind the cloud deck.
2. Rain with `splashY: 140` draws semicircular splash arcs along the readings
   strip's top rim, while `splashY: -1` suppresses them across the whole band;
   `WeatherView` aligns `splashY` to `weatherMetricStrip`'s top rim; snow draws
   circular flakes over the overcast sky.
3. Peak thunderstorm flash brightens the sky and renders a forked lightning
   strike (both main trunk and side branch), while worst-case 5% headline pixels
   maintain >= 4.5:1 WCAG contrast against Catppuccin Mocha text (`#cdd6f4`) in
   dark themes and Catppuccin Latte text (`#4c4f69`) in light themes.
4. Motion and close-fade gates: hiding stops the 20 Hz timer while keeping the
   frozen sky frame visible for popup fade-out, reduced motion pins `u_time` so
   thunderstorms never freeze on a flash, showing with motion animates, and
   unknown weather draws nothing.

  python3 tests/sky-gpu.py
"""

import glob
import os
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
KIT = Path(os.environ.get("FOAMY_KIT", Path.home() / "GitHub/Personal/foamy-kit"))
sys.path.insert(0, str(KIT / "preview"))
import harness  # noqa: E402

SHELL = r"""
import QtQuick
import Quickshell
import "plugin/Model.js" as Model
import "plugin/preview/MockWeather.js" as Mock
ShellRoot {
  id: shell
  property int step: 0
  property var win: null
  property Item holder: null
  property Item sky: null
  property QtObject viewMock: null
  property Item viewItem: null
  property real frozenElapsed: -1
  function makeWindow() { return Qt.createQmlObject('import Quickshell; FloatingWindow { implicitWidth: 560; implicitHeight: 520; color: "#1e1e2e" }', shell) }
  function grab(name) { sky.grabToImage(function(r) { r.saveToFile("%OUT%/" + name + ".png"); console.log("GRAB " + name) }) }
  function check(ok, what) { console.log((ok ? "FOAMY OK " : "FOAMY FAIL ") + what) }
  function find(item, name) {
    if (!item) return null
    if (item.objectName === name) return item
    var kids = item.children || []
    for (var i = 0; i < kids.length; i++) { var hit = find(kids[i], name); if (hit) return hit }
    return null
  }
  Component.onCompleted: {
    win = makeWindow()
    holder = Qt.createQmlObject('import QtQuick; Item { width: 560; height: 225 }', shell)
    holder.parent = win.contentItem
    sky = Qt.createQmlObject('import QtQuick; import "plugin" as W; W.WeatherBackground { width: 560; height: 225; shown: true; animate: %ANIMATE%;'
      + ' lightTheme: %LIGHT%; textColor: %LIGHT% ? "#4c4f69" : "#cdd6f4"; surfaceColor: %LIGHT% ? "#eff1f5" : "#1e1e2e";'
      + ' current: ({ symbol: "clearsky_night", windSpeed: 2.4, cloudCover: 5 }); now: new Date(2026, 11, 15, 22, 30, 0); location: ({ latitude: 69.65, longitude: 18.96 }) }', holder)
  }
  Timer {
    interval: 340; repeat: true; running: true
    onTriggered: {
      switch (shell.step++) {
      case 0: shell.grab("start"); break
      // One window at a time (eglfs): destroy the first, then move to a new one.
      case 1: shell.holder.parent = null; shell.win.destroy(); break
      case 2: shell.win = shell.makeWindow(); shell.holder.parent = shell.win.contentItem; break
      case 3: shell.grab("moved"); break
      case 4:
        shell.sky.current = { symbol: "cloudy", windSpeed: 2.4, cloudCover: 100 }
        break
      case 5: shell.grab("overcast-night"); break
      case 6:
        shell.sky.animate = false
        shell.sky.elapsed = 6.4
        shell.sky.now = new Date(2026, 5, 21, 13, 0, 0)
        shell.sky.location = { latitude: 59.91, longitude: 10.75 }
        shell.sky.current = { symbol: "fair_day", windSpeed: 3.5, cloudCover: 28 }
        break
      case 7: shell.grab("fair-day"); break
      case 8:
        shell.sky.current = { symbol: "fog", windSpeed: 1.0, cloudCover: 100 }
        break
      case 9: shell.grab("fog-day"); break
      case 10:
        shell.sky.current = { symbol: "heavysnow", windSpeed: 6.0, cloudCover: 100, precipitationOneHour: 4.0 }
        break
      case 11: shell.grab("snow-day"); break
      case 12:
        shell.sky.current = { symbol: "cloudy", windSpeed: 6.0, cloudCover: 100 }
        break
      case 13: shell.grab("cloudy-day"); break
      case 14:
        shell.sky.elapsed = 6.4
        shell.sky.splashY = 140
        shell.sky.splashMargin = 20
        shell.sky.current = { symbol: "heavyrain", windSpeed: 9.0, cloudCover: 95, precipitationOneHour: 5.0 }
        break
      case 15: shell.grab("rain-splash"); break
      case 16:
        shell.sky.splashY = -1
        break
      case 17: shell.grab("rain-nosplash"); break
      case 18:
        shell.sky.splashY = 500
        break
      case 19: shell.grab("rain-offscreen"); break
      case 20:
        // Peak lightning flash (0.25 Hz * 4.88 = 1.22 -> cycle 0.22 peak).
        // Keep `animate = true` and `shown = false` so `u_time` reads `4.88`
        // while the 20 Hz Timer must remain stopped across this tick.
        shell.sky.shown = false
        shell.sky.animate = true
        shell.sky.elapsed = 4.88
        shell.sky.splashY = 140
        shell.sky.current = { symbol: "heavyrainshowersandthunder_day", windSpeed: 14.0, cloudCover: 100, precipitationOneHour: 6.0 }
        break
      case 21:
        shell.check(!shell.sky.animating && !shell.sky.drawable && shell.sky.ready && Math.abs(shell.sky.elapsed - 4.88) < 1e-4,
          "hidden sky stops 20 Hz timer even when animate is true")
        shell.grab("storm-flash")
        break
      case 22:
        shell.sky.elapsed = 6.4
        break
      case 23: shell.grab("storm-noflash"); break
      case 24:
        // Under reduced motion (`animate = false`), `u_time` pins to 6.4 even
        // when `elapsed` holds a flash timestamp (4.88).
        shell.sky.shown = true
        shell.sky.animate = false
        shell.sky.elapsed = 4.88
        shell.frozenElapsed = shell.sky.elapsed
        shell.check(!shell.sky.animating && shell.sky.drawable, "the sky stays still under reduced motion")
        break
      case 25:
        shell.check(shell.sky.elapsed === shell.frozenElapsed, "reduced motion advances no shader clock")
        shell.grab("storm-still")
        break
      case 26:
        // Close-fade frame retention: grab clear night while shown at u_time=6.4,
        // then close (`shown = false, animate = true`) and verify the rendered
        // frame stays visible and unchanged across a tick.
        shell.sky.now = new Date(2026, 11, 15, 22, 30, 0)
        shell.sky.location = { latitude: 69.65, longitude: 18.96 }
        shell.sky.splashY = -1
        shell.sky.current = { symbol: "clearsky_night", windSpeed: 2.4, cloudCover: 5 }
        shell.sky.shown = true
        shell.sky.animate = false
        shell.sky.elapsed = 6.4
        break
      case 27: shell.grab("close-before"); break
      case 28:
        shell.sky.animate = true
        shell.sky.shown = false
        shell.sky.elapsed = 6.4
        break
      case 29:
        shell.check(shell.sky.elapsed === 6.4 && shell.sky.ready && !shell.sky.drawable,
          "close fade freezes elapsed while keeping shader ready")
        shell.grab("close-fade")
        break
      case 30:
        var s = shell.sky
        s.shown = true
        s.animate = true
        shell.check(s.animating, "the sky animates when shown with motion")
        s.current = { symbol: "nonsense" }
        shell.check(!s.drawable && !s.ready && !s.animating, "the sky draws nothing without known weather")
        if (%ANIMATE% && !%LIGHT%) {
          shell.viewMock = Qt.createQmlObject('import QtQuick; QtObject {'
            + ' property bool contentActive: true; property bool opened: true; property bool editingLocation: false;'
            + ' property var report: null; property date now: new Date(2026, 9, 30, 15, 0, 0);'
            + ' property int selectedDayIndex: 0; property var current: null;'
            + ' property string units: "metric"; property bool animations: true;'
            + ' property var configuredLocationState: ({ name: "Bergen", latitude: 60.39, longitude: 5.32, source: "" });'
            + ' property string reportLocation: "Bergen"; property bool loading: false; property bool networkReady: true;'
            + ' property bool savingLocation: false; property string currentDescription: "Heavy rain";'
            + ' property string statusText: ""; property bool errorIsStale: false; property string errorText: "";'
            + ' property bool automaticLocation: false; property bool automaticLabel: false;'
            + ' property bool resolvingLocation: false; property string dynamicLocationErrorText: "";'
            + ' property bool saving: false; property string settingsError: ""; property string saveError: "";'
            + ' property bool canRetry: false; property var locationSuggestions: []; property int suggestionIndex: 0;'
            + ' property bool searching: false; property bool searchCompleted: false; signal searchCleared;'
            + ' function windLabel() { return "SW" } function close() {} function switchPanel() {}'
            + ' function startEditingLocation() {} function cancelEditingLocation() {} function refresh() {}'
            + ' function savePreference() {} function retrySave() {} function searchEdited() {}'
            + ' function moveSuggestion() {} function commitLocation() {} function pickSuggestion() {} }', shell)
          var rep = Mock.bundle(shell.viewMock.now, { symbol: "heavyrain", wind: 9, cloud: 95 })
          rep.query = "60.39,5.32"
          shell.viewMock.report = rep
          shell.viewMock.current = Model.currentCondition(rep)
          shell.viewItem = Qt.createQmlObject('import QtQuick; import "plugin" as W; W.WeatherView { width: 560; height: 480; controller: shell.viewMock }', shell.win.contentItem)
        }
        break
      case 31:
        if (shell.viewItem) {
          var vSky = shell.find(shell.viewItem, "weatherSky")
          var vStrip = shell.find(shell.viewItem, "weatherMetricStrip")
          var vBandSurf = shell.find(shell.viewItem, "foamyHeroBandSurface")
          var vBand = vBandSurf ? vBandSurf.parent : null
          var stripTop = vStrip && vBand ? vStrip.mapToItem(vBand, 0, 0).y : -999
          shell.check(vSky !== null && vSky.splashY > 80 && Math.abs(vSky.splashY - stripTop) <= 1.5,
            "WeatherView aligns sky splashY with metric strip top rim (" + (vSky && vSky.splashY) + " vs " + stripTop + ")")
          shell.viewMock.current = null
          shell.check(!shell.viewItem.skyShown, "WeatherView hides sky when current weather clears")
        }
        break
      default: console.log(shell.sky.supported ? "FOAMY DONE" : "FOAMY FAIL no GPU renderer"); Qt.quit()
      }
    }
  }
}
"""

EXPECTED_SHOTS = (
    "start",
    "moved",
    "overcast-night",
    "fair-day",
    "fog-day",
    "snow-day",
    "cloudy-day",
    "rain-splash",
    "rain-nosplash",
    "rain-offscreen",
    "storm-flash",
    "storm-noflash",
    "storm-still",
    "close-before",
    "close-fade",
)


def srgb_to_rel_lum(rgb):
    import numpy as np

    v = rgb / 255.0
    lin = np.where(v <= 0.04045, v / 12.92, np.power((v + 0.055) / 1.055, 2.4))
    return 0.2126 * lin[:, :, 0] + 0.7152 * lin[:, :, 1] + 0.0722 * lin[:, :, 2]


def max_abs_diff(path_a, path_b):
    from PIL import Image
    import numpy as np

    a = np.asarray(Image.open(path_a).convert("RGBA"), dtype=float)
    b = np.asarray(Image.open(path_b).convert("RGBA"), dtype=float)
    return float(np.abs(a - b).max())


def aurora_chroma(path):
    """98th-percentile emerald green excess over (R + B) / 2 in the upper sky."""
    from PIL import Image
    import numpy as np

    rgb = np.asarray(Image.open(path).convert("RGB"), dtype=float)[12:135, 16:-16]
    emerald = np.maximum(0.0, rgb[:, :, 1] - 0.5 * (rgb[:, :, 0] + rgb[:, :, 2]))
    return float(np.percentile(emerald, 98))


def star_peaks(path):
    """Mean of the 10 sharpest bright pinpoint peaks above a 3 px box blur."""
    from PIL import Image, ImageFilter
    import numpy as np

    gray = Image.open(path).convert("L")
    a = np.asarray(gray, dtype=float)
    b = np.asarray(gray.filter(ImageFilter.BoxBlur(3)), dtype=float)
    diff = (a - b)[6:140, 12:-12]
    return float(np.sort(diff.ravel())[-10:].mean())


def highpass_peak(path):
    """99.5th-percentile local high-pass detail for snowflakes."""
    from PIL import Image, ImageFilter
    import numpy as np

    gray = Image.open(path).convert("L")
    a = np.asarray(gray, dtype=float)
    b = np.asarray(gray.filter(ImageFilter.BoxBlur(4)), dtype=float)
    return float(np.percentile(np.abs(a - b)[12:125, 20:-20], 99.5))


def splash_delta(with_splash, without_splash):
    """99.7th-percentile pixel excursion along the strip rim (`y = 130..141`)."""
    from PIL import Image
    import numpy as np

    a = np.asarray(Image.open(with_splash).convert("RGB"), dtype=float)[130:141, 24:-24]
    b = np.asarray(Image.open(without_splash).convert("RGB"), dtype=float)[130:141, 24:-24]
    return float(np.percentile(np.abs(a - b).max(axis=2), 99.7))


def lightning_metrics(flash_path, noflash_path):
    """Ambient flash lift plus local bolt peaks on main trunk and side fork."""
    from PIL import Image, ImageFilter
    import numpy as np

    flash_gray = Image.open(flash_path).convert("L")
    noflash_gray = Image.open(noflash_path).convert("L")
    f = np.asarray(flash_gray, dtype=float)
    n = np.asarray(noflash_gray, dtype=float)
    ambient_lift = float(np.median((f - n)[18:115, 60:320]))
    f_hp = f - np.asarray(flash_gray.filter(ImageFilter.BoxBlur(3)), dtype=float)
    # At u_time=4.88 (strikeSeed=1, w=560, h=225), segment 3 forks at ~(413, 74):
    # main trunk continues in x=408..430 while side branch forks left in x=370..397.
    # Rain streaks in light theme are dark blue (negative luma high-pass) and in
    # dark theme peak well below the bolt stroke; check red-channel high-pass too
    # where rain adds almost nothing (rgb(186,230,253) vs white bolt rgb(220..255)).
    flash_r = Image.open(flash_path).convert("RGB").getchannel("R")
    r_arr = np.asarray(flash_r, dtype=float)
    r_hp = r_arr - np.asarray(flash_r.filter(ImageFilter.BoxBlur(3)), dtype=float)
    trunk_peak = float(np.percentile(np.minimum(f_hp, r_hp)[92:126, 408:432], 99.0))
    fork_peak = float(np.percentile(np.minimum(f_hp, r_hp)[92:126, 370:397], 99.0))
    return ambient_lift, trunk_peak, fork_peak


def worst_5pct_contrast(path, text_hex, light_theme):
    """WCAG contrast of `text_hex` against the least-favorable 5% of headline pixels."""
    from PIL import Image
    import numpy as np

    tr, tg, tb = int(text_hex[1:3], 16), int(text_hex[3:5], 16), int(text_hex[5:7], 16)
    text_lum = float(srgb_to_rel_lum(np.array([[[tr, tg, tb]]], dtype=float))[0, 0])
    rgb = np.asarray(Image.open(path).convert("RGB"), dtype=float)[16:122, 80:480]
    sky_lum = srgb_to_rel_lum(rgb)
    bound_lum = float(np.percentile(sky_lum, 5 if light_theme else 95))
    hi, lo = max(text_lum, bound_lum), min(text_lum, bound_lum)
    return (hi + 0.05) / (lo + 0.05)


def run_pass(nodes, animate, light):
    mode = f"{'light' if light else 'dark'} {'animated' if animate else 'still'}"
    run = harness.Run(harness.test_host(), SHELL, plugin=ROOT, prefix="foamy-weather-sky-gpu-")
    shots = run.base / "shots"
    shots.mkdir()
    qml = (
        SHELL.replace("%OUT%", str(shots))
        .replace("%ANIMATE%", "true" if animate else "false")
        .replace("%LIGHT%", "true" if light else "false")
    )
    run.root.joinpath("shell.qml").write_text(qml)
    kms = run.base / "kms.json"
    kms.write_text('{ "device": "%s", "headless": "1920x1080", "hwcursor": false }' % nodes[0])
    run.env.update(
        {
            "QT_QPA_PLATFORM": "eglfs",
            "QT_QPA_EGLFS_INTEGRATION": "eglfs_kms",
            "QT_QPA_EGLFS_KMS_CONFIG": str(kms),
            "QT_QPA_EGLFS_PHYSICAL_WIDTH": "508",
            "QT_QPA_EGLFS_PHYSICAL_HEIGHT": "286",
        }
    )
    run.env.pop("QT_QUICK_BACKEND", None)
    run.run(timeout=90)
    if not run.ok or not all((shots / f"{name}.png").exists() for name in EXPECTED_SHOTS):
        print(f"sky-gpu ({mode}): FAILED (log {run.base}/qs.log)")
        print("\n".join(run.failures() or run.log.splitlines()[-20:]))
        return False

    problems = []
    start_c = aurora_chroma(shots / "start.png")
    moved_c = aurora_chroma(shots / "moved.png")
    overcast_c = aurora_chroma(shots / "overcast-night.png")
    close_c = aurora_chroma(shots / "close-fade.png")
    min_aurora = 7.0 if light else 14.0
    if not (start_c >= min_aurora and moved_c >= min_aurora and overcast_c <= 2.0):
        problems.append(f"aurora chroma start={start_c:.1f} moved={moved_c:.1f} overcast={overcast_c:.1f}")

    close_diff = max_abs_diff(shots / "close-before.png", shots / "close-fade.png")
    if close_c < min_aurora or close_diff > 1.0:
        problems.append(f"close-fade lost or changed frozen sky (chroma={close_c:.1f}, diff={close_diff:.1f})")

    if not light:
        star_hp = star_peaks(shots / "start.png")
        overcast_hp = star_peaks(shots / "overcast-night.png")
        if star_hp <= overcast_hp + 20.0:
            problems.append(f"stars missing on clear night ({star_hp:.2f} vs overcast {overcast_hp:.2f})")

    snow_hp = highpass_peak(shots / "snow-day.png")
    cloudy_hp = highpass_peak(shots / "cloudy-day.png")
    if snow_hp <= cloudy_hp + 6.0:
        problems.append(f"snowflakes missing ({snow_hp:.2f} vs cloudy {cloudy_hp:.2f})")

    rim_splash = splash_delta(shots / "rain-splash.png", shots / "rain-nosplash.png")
    if rim_splash < 12.0:
        problems.append(f"metric-strip rain splashes missing at splashY=140 (delta {rim_splash:.1f})")

    nosplash_diff = max_abs_diff(shots / "rain-nosplash.png", shots / "rain-offscreen.png")
    if nosplash_diff > 1.0:
        problems.append(f"splashY=-1 drew fallback splashes (diff vs offscreen={nosplash_diff:.1f})")

    ambient_lift, trunk_peak, fork_peak = lightning_metrics(shots / "storm-flash.png", shots / "storm-noflash.png")
    min_lift = 3.0 if light else 4.5
    min_bolt = 7.0 if light else 16.0
    if ambient_lift < min_lift or trunk_peak < min_bolt or fork_peak < min_bolt:
        problems.append(
            f"storm flash or forked bolt missing (lift={ambient_lift:.1f}, trunk={trunk_peak:.1f}, fork={fork_peak:.1f})"
        )

    still_diff = max_abs_diff(shots / "storm-still.png", shots / "storm-noflash.png")
    if still_diff > 1.0:
        problems.append(f"reduced motion failed to pin u_time away from flash (diff={still_diff:.1f})")

    text_hex = "#4c4f69" if light else "#cdd6f4"
    contrasts = {
        name: worst_5pct_contrast(shots / f"{name}.png", text_hex, light)
        for name in ("start", "fair-day", "fog-day", "snow-day", "rain-splash", "storm-flash")
    }
    low = {k: round(v, 2) for k, v in contrasts.items() if v < 4.5}
    if low:
        problems.append(f"headline contrast < 4.5:1 against {text_hex}: {low}")

    min_ratio = min(contrasts.values())
    if problems:
        print(f"sky-gpu ({mode}): FAILED — " + "; ".join(problems))
        print(f"  shots in {shots}")
        return False

    print(
        f"sky-gpu ({mode}): aurora {start_c:.1f}->{moved_c:.1f}, "
        f"bolt {trunk_peak:.1f}/{fork_peak:.1f}, splash {rim_splash:.1f}, "
        f"min contrast {min_ratio:.2f}:1: ok"
    )
    run.cleanup()
    return True


def main():
    nodes = sorted(glob.glob("/dev/dri/renderD*"))
    eglfs = any(Path(p, "platforms/libqeglfs.so").exists() for p in ("/usr/lib/qt6/plugins", "/usr/lib64/qt6/plugins"))
    if not nodes or not eglfs:
        print("sky-gpu: skipped (no DRM render node or eglfs plugin)")
        return 0
    try:
        import numpy  # noqa: F401
        from PIL import Image  # noqa: F401
    except ImportError:
        print("sky-gpu: skipped (needs numpy and Pillow)")
        return 0
    ok = True
    for animate, light in ((True, False), (False, False), (False, True)):
        ok = run_pass(nodes, animate=animate, light=light) and ok
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(main())
