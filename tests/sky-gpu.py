"""The Aurora & Celestial sky on a real GPU (headless: eglfs on a DRM render
node), on the Omarchy test host via the foamy-kit harness. Skipped when there
is no render node or no eglfs platform plugin; the offscreen software renderer
draws no ShaderEffect.

Checks:
1. Clear winter night renders the Aurora Borealis curtains and starfield, and
   keeps them intact when Quickshell replaces the popup's window across close
   and open (both animated and reduced-motion still mode).
2. Overcast night hides the aurora curtains behind the cloud deck.
3. Motion and visibility gates: idle while hidden, frozen clock under reduced
   motion (`animate: false`), animating when shown with motion, and undrawn
   for unknown weather symbols.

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
ShellRoot {
  id: shell
  property int step: 0
  property var win: null
  property Item holder: null
  property Item sky: null
  property real frozenElapsed: -1
  function makeWindow() { return Qt.createQmlObject('import Quickshell; FloatingWindow { implicitWidth: 560; implicitHeight: 230; color: "#1e1e2e" }', shell) }
  function grab(name) { sky.grabToImage(function(r) { r.saveToFile("%OUT%/" + name + ".png"); console.log("GRAB " + name) }) }
  function check(ok, what) { console.log((ok ? "FOAMY OK " : "FOAMY FAIL ") + what) }
  Component.onCompleted: {
    win = makeWindow()
    holder = Qt.createQmlObject('import QtQuick; Item { width: 560; height: 230 }', shell)
    holder.parent = win.contentItem
    sky = Qt.createQmlObject('import QtQuick; import "plugin" as W; W.WeatherBackground { width: 560; height: 230; shown: true; animate: %ANIMATE%;'
      + ' current: ({ symbol: "clearsky_night", windSpeed: 2.4, cloudCover: 5 }); now: new Date(2026, 11, 15, 22, 30, 0); location: ({ latitude: 69.65, longitude: 18.96 }) }', holder)
  }
  Timer {
    interval: 800; repeat: true; running: true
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
      case 5: shell.grab("overcast"); break
      case 6:
        var sky = shell.sky
        sky.shown = false
        shell.check(!sky.animating && !sky.drawable, "the sky is idle while hidden")
        sky.shown = true; sky.animate = false
        shell.frozenElapsed = sky.elapsed
        shell.check(!sky.animating && sky.drawable, "the sky stays still under reduced motion")
        break
      case 7:
        var s = shell.sky
        shell.check(s.elapsed === shell.frozenElapsed, "reduced motion advances no shader clock")
        s.animate = true
        shell.check(s.animating, "the sky animates when shown with motion")
        s.current = { symbol: "nonsense" }
        shell.check(!s.drawable && !s.animating, "the sky draws nothing without known weather")
        s.current = { symbol: "clearsky_night", windSpeed: 2.4, cloudCover: 5 }
        s.animate = %ANIMATE%
        break
      default: console.log(shell.sky.supported ? "FOAMY DONE" : "FOAMY FAIL no GPU renderer"); Qt.quit()
      }
    }
  }
}
"""


def aurora_chroma(path):
    """98th-percentile emerald green excess over the red/blue average in the upper sky."""
    from PIL import Image
    import numpy as np

    rgb = np.asarray(Image.open(path).convert("RGB"), dtype=float)[12:140, 16:-16]
    # Emerald aurora (#34d399) lifts green well above (R + B) / 2; plain navy/slate night skies stay <= 0.
    emerald = np.maximum(0.0, rgb[:, :, 1] - 0.5 * (rgb[:, :, 0] + rgb[:, :, 2]))
    return float(np.percentile(emerald, 98))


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
    status = 0
    for animate in ("true", "false"):
        run = harness.Run(harness.test_host(), SHELL, plugin=ROOT, prefix="foamy-weather-sky-gpu-")
        shots = run.base / "shots"
        shots.mkdir()
        run.root.joinpath("shell.qml").write_text(SHELL.replace("%OUT%", str(shots)).replace("%ANIMATE%", animate))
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
        run.run(timeout=60)
        mode = "animated" if animate == "true" else "still (reduced motion)"
        if not run.ok or not (shots / "overcast.png").exists():
            print(f"sky-gpu {mode}: FAILED (log {run.base}/qs.log)")
            print("\n".join(run.failures() or run.log.splitlines()[-20:]))
            status = 1
            continue
        start = aurora_chroma(shots / "start.png")
        moved = aurora_chroma(shots / "moved.png")
        overcast = aurora_chroma(shots / "overcast.png")
        ok = start >= 16.0 and moved >= 16.0 and overcast <= 2.0
        print(
            f"sky-gpu {mode}: aurora chroma {start:.1f} -> {moved:.1f} in new window, "
            f"overcast night {overcast:.1f}: {'ok' if ok else 'FAILED'}"
        )
        if ok:
            run.cleanup()
        else:
            status = 1
            print(f"  shots in {shots}")
    return status


if __name__ == "__main__":
    sys.exit(main())
