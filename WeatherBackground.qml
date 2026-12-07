import QtQuick
import qs.Commons as Commons
import "WeatherScene.js" as Scene

// The MET-driven Aurora & Celestial sky behind the weather hero. Costs nothing
// while hidden: no timer runs and a hidden popup window renders nothing. While
// `shown` it ticks at 20 Hz, or under reduced motion (`animate` false) renders
// a static frame that updates only when the weather or geometry changes.

Item {
  id: root
  property var current: null
  property date now: new Date()
  property var location: null
  property bool shown: false
  property bool animate: true
  property color surfaceColor: Commons.Color.popups.background
  property bool lightTheme: false
  property real cornerRadius: 13
  // Top rim of the frosted readings strip in band pixels (-1 when hidden),
  // where raindrops splash on impact.
  property real splashY: -1
  property real splashMargin: 20
  readonly property var conditions: Scene.conditions(current, now, location)
  // Per-second drift; calm weather still moves (see Scene.drift).
  readonly property var drift: Scene.drift(conditions.wind)
  // The software renderer (CPU rendering) draws no ShaderEffect; keep the
  // static header wash there.
  readonly property bool supported: GraphicsInfo.api !== GraphicsInfo.Software && GraphicsInfo.api !== GraphicsInfo.Unknown
  readonly property bool drawable: supported && shown && conditions.available && sky.status !== ShaderEffect.Error
  readonly property bool animating: drawable && animate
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
      root.windOffset += root.drift.offset * 0.05
    }
  }

  ShaderEffect {
    id: sky
    anchors.fill: parent
    visible: root.drawable
    vertexShader: "shaders/sky.vert.qsb"
    fragmentShader: "shaders/sky.frag.qsb"
    property real u_time: root.elapsed
    property vector2d u_res: Qt.vector2d(width, height)
    property vector2d u_sun: Qt.vector2d(root.conditions.sunElevation, root.conditions.sunAzimuth)
    property vector2d u_splash: Qt.vector2d(root.splashY, root.splashMargin)
    property real u_cover: root.conditions.cover
    property real u_rain: root.conditions.rain
    property real u_snow: root.conditions.snow
    property real u_thunder: root.conditions.thunder
    property real u_wind: root.conditions.wind
    property real u_haze: root.conditions.haze
    property real u_aurora: root.conditions.aurora
    property real u_windOff: root.windOffset
    property vector4d u_surface: Qt.vector4d(root.surfaceColor.r, root.surfaceColor.g, root.surfaceColor.b, root.lightTheme ? 1 : 0)
    property real u_cornerRadius: root.cornerRadius
    onStatusChanged: {
      if (status === ShaderEffect.Error) {
        console.warn("Weather background shader failed; keeping static header:", log)
        root.failed()
      }
    }
  }
}
