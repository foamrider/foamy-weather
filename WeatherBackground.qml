import QtQuick
import qs.Commons as Commons
import "kit"
import "WeatherScene.js" as Scene

// The MET-driven sky behind the weather hero (Aurora, Fjord, or Pixel sky).
// Costs nothing while hidden: no timer runs and a hidden popup window renders
// nothing. While `shown` it ticks at 20 Hz, or under reduced motion (`animate`
// false) renders a static frame that updates only when weather or geometry changes.

Item {
  id: root
  property string theme: "aurora"
  property var current: null
  property date now: new Date()
  property var location: null
  property var aurora: null
  property bool shown: false
  property bool animate: true
  property color surfaceColor: Commons.Color.popups.background
  property color textColor: FoamyPalette.text
  property bool lightTheme: FoamyPalette.lightTheme
  property real cornerRadius: 13
  // Top rim of the frosted readings strip in band pixels (-1 when hidden),
  // where raindrops splash on impact.
  property real splashY: -1
  property real splashMargin: 20
  readonly property real themeCode: theme === "fjord" ? 1 : theme === "pixel" ? 2 : 0
  readonly property var conditions: Scene.conditions(current, now, location, aurora)
  // Per-second drift signed by horizontal wind direction; calm or N/S wind still drifts gently.
  readonly property var drift: Scene.drift(conditions.wind)
  readonly property real cloudDirection: conditions.windDirection < 0 ? Math.min(-0.35, conditions.windDirection) : Math.max(0.35, conditions.windDirection)
  // The software renderer (CPU rendering) draws no ShaderEffect; keep the
  // static header wash there.
  readonly property bool supported: GraphicsInfo.api !== GraphicsInfo.Software && GraphicsInfo.api !== GraphicsInfo.Unknown
  readonly property bool ready: supported && conditions.available && sky.status !== ShaderEffect.Error
  readonly property bool drawable: ready && shown
  readonly property bool animating: drawable && animate
  readonly property real textLuminance: FoamyPalette.contrastRatio(textColor, Qt.rgba(0, 0, 0, 1)) * 0.05 - 0.05
  // Linear luminance ceiling (dark themes) and floor (light themes) behind the
  // headline so `textColor` reads above 4.5:1 WCAG contrast on every sky.
  readonly property real calmCap: lightTheme ? 0 : Math.max(0.03, Math.min(0.115, (textLuminance + 0.05) / 4.85 - 0.05))
  readonly property real calmFloor: lightTheme ? Math.min(0.82, Math.max(0.50, 4.85 * (textLuminance + 0.05) - 0.05)) : 0
  // The shader could not be built; the view falls back to the plain band.
  signal failed
  property real elapsed: 6.4
  property real windOffset: 41.7
  clip: true

  // Limit both fragment work and updates; no animation timer runs while closed
  // or under reduced motion.
  Timer {
    interval: 50
    repeat: true
    running: root.animating
    onTriggered: {
      root.elapsed = (root.elapsed + 0.05) % 4096
      root.windOffset += root.drift.offset * root.cloudDirection * 0.05
    }
  }

  ShaderEffect {
    id: sky
    anchors.fill: parent
    // Keep the frozen last frame visible while the popup card fades out after
    // `opened` turns false; the timer above stops immediately on `!shown`.
    visible: root.ready
    vertexShader: "shaders/sky.vert.qsb"
    fragmentShader: "shaders/sky.frag.qsb"
    property real u_time: root.animate ? root.elapsed : 6.4
    property vector2d u_res: Qt.vector2d(width, height)
    property vector2d u_splash: Qt.vector2d(root.splashY, root.splashMargin)
    property vector2d u_calm: Qt.vector2d(root.calmCap, root.calmFloor)
    property real u_sunEl: root.conditions.sunElevation
    property real u_cover: root.conditions.cover
    property real u_rain: root.conditions.rain
    property real u_snow: root.conditions.snow
    property real u_thunder: root.conditions.thunder
    property real u_wind: root.conditions.wind
    property real u_haze: root.conditions.haze
    property real u_aurora: root.conditions.aurora
    property vector4d u_surface: Qt.vector4d(root.surfaceColor.r, root.surfaceColor.g, root.surfaceColor.b, root.lightTheme ? 1 : 0)
    property real u_windOff: root.windOffset
    property real u_cornerRadius: root.cornerRadius
    property real u_theme: root.themeCode
    property real u_windDir: root.conditions.windDirection
    onStatusChanged: {
      if (status === ShaderEffect.Error) {
        console.warn("Weather background shader failed; keeping static header:", log)
        root.failed()
      }
    }
  }
}
