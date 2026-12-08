pragma Singleton
import QtQuick
import Quickshell
import Quickshell.Io
import Quickshell.Networking
import "kit"
import "kit/FoamyNative.js" as FoamyNative
import "kit/FoamyPrefs.js" as Prefs
import "Model.js" as Model
import "Preferences.js" as Preferences
import "WeatherScene.js" as Scene

// Weather state for the whole shell. 4.5 draws a bar (and so a Panel) per
// monitor; this plugin-local singleton is shared by all of them and by the
// service entry (Service.qml), so there is one forecast fetch, one GeoClue
// lookup and one set of location-file watchers per shell. Panels read it, ask
// it to refresh, and the first live Panel (FoamyMember leader of scope
// "weather") feeds it the widget settings; without a widget the service
// entry feeds it the plugin's shell.json entry. It runs while a widget exists
// or for 30 minutes after the last current() call.
QtObject {
  id: root

  // --- inputs ------------------------------------------------------------------
  // The leader Panel's settings win while a widget exists (they include a
  // save not yet written back); otherwise the service entry's.
  property var widgetSettings: ({})
  property var serviceSettings: ({})
  readonly property bool widgetPresent: FoamyShared.memberCount("weather") > 0
  readonly property var settings: widgetPresent ? widgetSettings : serviceSettings
  readonly property var preferences: Prefs.values(Preferences.fields, settings)
  readonly property bool automaticLocation: preferences.automaticLocation
  // Trimmed after the schema read: the scripts only use their identifying
  // default (MET's terms) when the agent is empty, so a blank one must be.
  readonly property string requestUserAgent: preferences.requestUserAgent.trim()
  // Nothing runs until a bar widget exists or current() asks (and it stops
  // when the last widget has gone and no call came for 30 minutes).
  property bool onDemand: false
  readonly property bool active: widgetPresent || onDemand

  // The service entry while it is loaded: it owns the IPC target then.
  property QtObject host: null
  // The leader Panel, so the service's IPC can open its popup.
  property QtObject widgetPanel: null
  // Shared clock across all monitors' bar labels, popups, current() IPC, and
  // aurora demand/expiry.
  property date now: new Date()

  // The helper is bin/<arch>/foamy-weather-helper under this directory.
  readonly property string pluginDir: FoamyNative.localPath(Qt.resolvedUrl("."))
  // No helper for this CPU (exit 126/127): say so once and stop starting it.
  property bool helperUnavailable: false
  readonly property string settingsRoot: (Quickshell.env("XDG_STATE_HOME") || Quickshell.env("HOME") + "/.local/state") + "/omarchy/settings"

  // --- report --------------------------------------------------------------------
  // The last good report. It stays while a new location loads; `report.query`
  // says which coordinates it is for and `report.locationName` names them.
  property var report: null
  readonly property bool reportCurrent: !!report && report.query === coordinateQuery
  // Translation key plus its %n values (scripts send English keys).
  property string errorMessage: ""
  property var errorValues: []
  property string migrationError: ""
  property bool loading: false
  property int retries: 0
  property int weatherGeneration: 0
  property bool weatherRestart: false
  // Live NOAA OVATION Prime aurora probability evaluated for `skyLocation`
  // only while a popup visibly renders a dark, non-overcast sky at |latitude| >= 35°.
  property var aurora: null
  property var wallClock: function () {
    return Date.now()
  }
  property double nextAuroraAutoMs: 0
  property double auroraProcStartedMs: 0
  property bool auroraLastReplyStale: false
  property int auroraGeneration: 0
  property int auroraProcGeneration: 0
  property var auroraProcLocation: null
  property string auroraProcInput: ""
  property bool auroraInFlight: false
  property bool auroraRestart: false

  // --- location ------------------------------------------------------------------
  property var storedLocationState: ({
      name: "",
      latitude: null,
      longitude: null
    })
  property var localLocationState: ({
      name: "",
      latitude: null,
      longitude: null
    })
  property var dynamicLocationState: ({
      name: "",
      latitude: null,
      longitude: null,
      source: ""
    })
  property string dynamicLocationError: ""
  property var dynamicLocationErrorValues: []
  property int locationRetries: 0
  property int locationGeneration: 0
  readonly property bool resolvingLocation: locationProc.running
  readonly property bool manualLocationEnabled: localLocationState.latitude !== null && localLocationState.longitude !== null
  readonly property var configuredLocationState: automaticLocation ? dynamicLocationState : (manualLocationEnabled ? localLocationState : storedLocationState)
  readonly property string configuredLocation: configuredLocationState.name
  readonly property bool hasCoordinates: !isNaN(parseFloat(String(configuredLocationState.latitude))) && !isNaN(parseFloat(String(configuredLocationState.longitude)))
  readonly property string coordinateQuery: hasCoordinates ? String(configuredLocationState.latitude) + "," + String(configuredLocationState.longitude) : ""
  readonly property bool skyDemanded: FoamyShared.demandCount("weather") > 0
  readonly property var skyLocation: Scene.reportLocation(report, configuredLocationState)
  readonly property string skyQuery: skyLocation ? String(skyLocation.latitude) + "," + String(skyLocation.longitude) : ""
  readonly property bool auroraWanted: skyDemanded && preferences.animations && networkReady && !helperUnavailable && Scene.auroraCandidate(Model.currentCondition(report, now), now, skyLocation)

  // --- network -------------------------------------------------------------------
  // WARP can leave NetworkManager's external probe at Limited while routed
  // internet access is working, so only block truly offline/portal states.
  readonly property bool networkConnected: Networking.connectivity === NetworkConnectivity.Full || Networking.connectivity === NetworkConnectivity.Limited
  property bool networkSettled: false
  readonly property bool networkReady: active && networkConnected && networkSettled
  onNetworkConnectedChanged: networkSettled = false

  onNetworkReadyChanged: {
    retryTimer.stop()
    locationRetryTimer.stop()
    retries = 0
    locationRetries = 0
    nextAuroraAutoMs = 0
  }

  onSkyQueryChanged: handleSkyQueryChanged()

  function handleSkyQueryChanged() {
    auroraGeneration++
    nextAuroraAutoMs = 0
    if (auroraProc.running) {
      auroraRestart = true
      auroraProc.running = false
    } else if (auroraWanted) {
      Qt.callLater(function () {
        root.refreshAurora(false)
      })
    }
  }

  onCoordinateQueryChanged: {
    retries = 0
    retryTimer.stop()
    // Keep the previous report visible until the new one arrives (panels
    // label it with its own place). A fetch already running is for the old
    // place: drop its result and start again once it has gone.
    weatherGeneration++
    if (weatherProc.running) {
      weatherRestart = true
      weatherProc.running = false
    } else {
      Qt.callLater(function () {
        root.refreshForecast(false)
      })
    }
  }

  onAutomaticLocationChanged: {
    locationRetryTimer.stop()
    locationRetries = 0
    locationGeneration++
    locationProc.running = false
    if (!automaticLocation && !helperUnavailable && (locationErrorShown || !hasCoordinates))
      setError(hasCoordinates ? "" : "Choose a location to load weather")
    dynamicLocationError = ""
    dynamicLocationErrorValues = []
    if (automaticLocation && errorMessage === "Choose a location to load weather")
      setError("")
    if (automaticLocation)
      Qt.callLater(function () {
        root.resolveLocation(false)
      })
  }

  function currentMs() {
    return now && typeof now.getTime === "function" && isFinite(now.getTime()) ? now.getTime() : Date.now()
  }

  function clearAurora() {
    aurora = null
    auroraExpiryTimer.stop()
  }

  function expireAurora() {
    var wall = wallClock()
    if (Math.abs(currentMs() - wall) < 120000)
      now = new Date(wall)
    clearAurora()
  }

  function tickClock() {
    now = new Date(wallClock())
    if (aurora && typeof aurora.validUntil === "number" && currentMs() >= aurora.validUntil)
      clearAurora()
  }

  onActiveChanged: if (active) {
    tickClock()
    loadLocations()
  }
  Component.onCompleted: if (active) {
    tickClock()
    loadLocations()
  }

  // The helper (the only writer) first copies a searched place older versions
  // kept in config; the files are read again once it has.
  function loadLocations() {
    reloadLocations()
    if (!locationMigrateProc.running)
      locationMigrateProc.running = true
  }

  function reloadLocations() {
    locationFile.readFile()
    localLocationFile.readFile()
  }

  // A current() call: start on demand and stay up 30 minutes after it.
  function touch() {
    demandTimer.restart()
    onDemand = true
  }

  // Starting, loading, retrying, resolving the automatic location, or
  // waiting for the network to settle: an answer is on its way.
  readonly property bool pending: active && (loading || retryTimer.running || locationMigrateProc.running || locationFile.reading || localLocationFile.reading || resolvingLocation || locationRetryTimer.running || (networkConnected && !networkSettled))

  // The `current()` IPC reply (compact JSON; Model.currentReply). Never
  // waits: an idle service starts and answers "pending" until it has data.
  function currentReply() {
    var starting = !active
    touch()
    return JSON.stringify(Model.currentReply({
      report: report,
      reportCurrent: reportCurrent,
      units: preferences.units,
      convert: Preferences.converted,
      translate: function (key) {
        return FoamyI18n.t(key)
      },
      now: now,
      // Just started: the bindings above haven't seen the network yet.
      pending: starting || pending,
      unsupported: helperUnavailable || errorMessage === Model.HTTPS_UNSUPPORTED,
      hasCoordinates: hasCoordinates,
      networkConnected: networkConnected
    }))
  }

  property bool locationErrorShown: false

  function setError(key, values, fromLocation) {
    locationErrorShown = fromLocation === true
    errorMessage = String(key || "")
    errorValues = Array.isArray(values) ? values.map(String) : []
  }

  // A helper exit of 126/127: no binary for this CPU. Report it and stop
  // the retries; nothing starts the helper again.
  function helperExited(exitCode) {
    if (!FoamyNative.unavailable(exitCode))
      return false
    helperUnavailable = true
    retryTimer.stop()
    locationRetryTimer.stop()
    loading = false
    setError(FoamyNative.UNAVAILABLE_TEXT)
    dynamicLocationError = FoamyNative.UNAVAILABLE_TEXT
    dynamicLocationErrorValues = []
    return true
  }

  property var forecastCommand: function (force) {
    var command = FoamyNative.command(pluginDir, Model.HELPER, force ? ["fetch", "--force"] : ["fetch"])
    return requestUserAgent ? ["env", "MET_WEATHER_USER_AGENT=" + requestUserAgent].concat(command) : command
  }

  // Custom requestUserAgent identifies MET Norway and OpenStreetMap requests;
  // NOAA always uses the generic plugin User-Agent.
  property var auroraCommand: function (force) {
    return FoamyNative.command(pluginDir, Model.HELPER, force ? ["aurora", "--force"] : ["aurora"])
  }

  function refresh(force) {
    if (automaticLocation && !hasCoordinates)
      resolveLocation(force)
    refreshForecast(force)
    if (force === true)
      refreshAurora(true)
  }

  function refreshAurora(force) {
    var wall = wallClock()
    var ms = Math.abs(currentMs() - wall) < 120000 ? wall : currentMs()
    if (aurora && typeof aurora.validUntil === "number" && ms >= aurora.validUntil)
      clearAurora()
    if (!auroraWanted || !skyLocation || auroraProc.running)
      return
    if (force !== true && nextAuroraAutoMs > wall)
      return
    auroraRestart = false
    auroraProcStartedMs = wall
    auroraProcGeneration = auroraGeneration
    auroraProcLocation = {
      latitude: skyLocation.latitude,
      longitude: skyLocation.longitude
    }
    auroraProcInput = String(skyLocation.latitude) + "\n" + String(skyLocation.longitude) + "\n"
    auroraProc.command = auroraCommand(force === true)
    auroraInFlight = true
    auroraProc.stdinEnabled = true
    auroraProc.running = true
  }

  function completeAuroraProc(exitCode, raw) {
    if (!auroraInFlight)
      return
    auroraInFlight = false
    if (helperExited(exitCode))
      return
    auroraLastReplyStale = false
    if (exitCode === 0)
      finishAurora(raw, auroraProcGeneration, auroraProcLocation)
    else if (auroraProcGeneration === auroraGeneration)
      clearAurora()
    // Measure the 15-minute failure cooldown from attempt start (with 2s timer
    // slack) for both failed and stale-cache fallback replies, so popup reopens
    // do not hammer NOAA while an open popup's 15m timer tick still fires.
    if (auroraProcGeneration === auroraGeneration && (aurora === null || auroraLastReplyStale))
      nextAuroraAutoMs = auroraProcStartedMs + 15 * 60 * 1000 - 2000
    if (auroraRestart) {
      auroraRestart = false
      Qt.callLater(function () {
        root.refreshAurora(false)
      })
    }
  }

  function finishAurora(raw, generation, location) {
    if (generation !== auroraGeneration || helperUnavailable || !location)
      return
    var parsed = Model.parseAurora(raw)
    if (!parsed || !parsed.available) {
      clearAurora()
      return
    }
    var wall = wallClock()
    if (Math.abs(currentMs() - wall) < 120000)
      now = new Date(wall)
    var baseMs = currentMs()
    auroraLastReplyStale = parsed.stale === true
    if (!auroraLastReplyStale)
      nextAuroraAutoMs = 0
    aurora = {
      probability: parsed.probability,
      fetchedAt: baseMs,
      validUntil: baseMs + parsed.ttlSeconds * 1000,
      latitude: location.latitude,
      longitude: location.longitude
    }
    auroraExpiryTimer.interval = parsed.ttlSeconds * 1000
    auroraExpiryTimer.restart()
  }

  function refreshForecast(force) {
    if (!networkReady || helperUnavailable) {
      loading = false
      return
    }
    if (!hasCoordinates) {
      loading = false
      if (!automaticLocation)
        setError("Choose a location to load weather")
      return
    }
    if (weatherProc.running)
      return
    loading = true
    setError("")
    weatherRestart = false
    weatherProc.generation = weatherGeneration
    weatherProc.query = coordinateQuery
    weatherProc.locationName = configuredLocation
    weatherProc.command = forecastCommand(force)
    // Process arguments are visible to other users through procfs; use the private pipe.
    weatherProc.requestInput = String(configuredLocationState.latitude) + "\n" + String(configuredLocationState.longitude) + "\n"
    forecastProcess.inFlight = true
    weatherProc.stdinEnabled = true
    weatherProc.running = true
  }

  function resolveLocation(force) {
    if (!networkReady || !automaticLocation || locationProc.running || helperUnavailable)
      return
    locationProc.generation = locationGeneration
    locationProc.command = FoamyNative.command(pluginDir, Model.HELPER, force ? ["resolve-location", "--force"] : ["resolve-location"])
    if (requestUserAgent)
      locationProc.command = ["env", "WEATHER_LOCATION_USER_AGENT=" + requestUserAgent].concat(locationProc.command)
    locationProc.running = true
  }

  function scheduleRetry() {
    loading = false
    if (!networkReady || retries >= 3)
      return
    retryTimer.interval = 2500 * Math.pow(2, retries)
    retries++
    retryTimer.restart()
  }

  // A finished fetch: ignore it if the location changed meanwhile.
  function finishWeather(raw, generation, query, locationName) {
    if (generation !== weatherGeneration || helperUnavailable) {
      loading = false
      return
    }
    raw = String(raw || "").trim()
    var response
    try {
      response = JSON.parse(raw || "{}")
      if (response.error) {
        setError(response.error, response.values)
        scheduleRetry()
        return
      }
    } catch (e) {
      setError("Could not read weather data")
      scheduleRetry()
      return
    }

    var parsed = Model.isRecord(response) ? Model.parseBundle(response) : null
    if (!parsed) {
      setError("Invalid response from MET Norway")
      scheduleRetry()
      return
    }
    parsed.query = query
    parsed.locationName = locationName
    report = parsed
    loading = false
    setError(parsed.stale ? "Showing last known weather" : "")
    if (parsed.stale)
      scheduleRetry()
    else
      retries = 0
  }

  function finishLocation(raw, generation) {
    if (generation !== locationGeneration || helperUnavailable)
      return
    var resolved = Model.parseResolvedLocation(raw)
    if (resolved.latitude === null || resolved.longitude === null) {
      dynamicLocationError = resolved.error || "Could not read automatic location"
      dynamicLocationErrorValues = resolved.errorValues
      if (!hasCoordinates)
        setError(dynamicLocationError, dynamicLocationErrorValues, true)
      // Automatic location needs its own recovery; weather cannot load without it.
      if (networkReady && automaticLocation && locationRetries < 3) {
        locationRetryTimer.interval = 2500 * Math.pow(2, locationRetries++)
        locationRetryTimer.restart()
      }
      return
    }

    dynamicLocationState = resolved
    locationRetries = 0
    locationRetryTimer.stop()
    dynamicLocationError = ""
    dynamicLocationErrorValues = []
    if (locationErrorShown)
      setError("")
  }

  // The searched place (localLocationFile) first, then Omarchy's own weather
  // location; both are state.
  property WeatherFileReader locationFile: WeatherFileReader {
    path: root.settingsRoot + "/weather.json"
    watchChanges: root.active
    onReadFinished: function (exitCode, contents) {
      if (exitCode === 0)
        root.storedLocationState = Model.parseLocationFile(contents, root.storedLocationState)
      else if (exitCode === 3)
        root.storedLocationState = Model.parseLocationFile("")
    }
  }

  property WeatherFileReader localLocationFile: WeatherFileReader {
    path: root.settingsRoot + "/foamy-weather-location.json"
    watchChanges: root.active
    onReadFinished: function (exitCode, contents) {
      if (exitCode === 0)
        root.localLocationState = Model.parseLocationFile(contents, root.localLocationState)
      else if (exitCode === 3)
        root.localLocationState = Model.parseLocationFile("")
    }
  }

  property Timer networkSettleTimer: Timer {
    // NetworkManager can report a connection before DNS and routes are usable.
    interval: 2000
    running: root.active && root.networkConnected && !root.networkSettled
    onTriggered: root.networkSettled = true
  }

  property Timer refreshTimer: Timer {
    interval: root.preferences.refreshMinutes * 60 * 1000
    // Start after the connection settles, including Limited connectivity on VPNs.
    running: root.networkReady
    repeat: true
    triggeredOnStart: true
    onTriggered: root.refreshForecast(false)
  }

  property Timer locationTimer: Timer {
    interval: root.preferences.locationRefreshMinutes * 60 * 1000
    running: root.networkReady && root.automaticLocation
    repeat: true
    triggeredOnStart: true
    onTriggered: root.resolveLocation(false)
  }

  property Timer demandTimer: Timer {
    interval: 30 * 60 * 1000
    onTriggered: root.onDemand = false
  }

  property Timer retryTimer: Timer {
    interval: 2500
    onTriggered: root.refreshForecast(true)
  }

  property Timer locationRetryTimer: Timer {
    onTriggered: root.resolveLocation(true)
  }

  property Timer clockTimer: Timer {
    interval: 60 * 1000
    running: root.active
    repeat: true
    onTriggered: root.tickClock()
  }

  property Timer auroraExpiryTimer: Timer {
    onTriggered: root.expireAurora()
  }

  property Timer auroraTimer: Timer {
    interval: 15 * 60 * 1000
    running: root.auroraWanted
    repeat: true
    triggeredOnStart: true
    onTriggered: root.refreshAurora(false)
  }

  // No outer timeout: the helper bounds each request itself (3 s to connect,
  // 10 s for the forecast, 8 s for each of up to three sunrise requests, which
  // stop at the first failure), so a fetch ends within about 35 s and
  // `loading` always settles in finishWeather.
  property Process weatherProc: Process {
    id: forecastProcess
    property bool inFlight: false
    property string requestInput: ""
    property int generation: 0
    property string query: ""
    property string locationName: ""
    onStarted: {
      write(requestInput)
      stdinEnabled = false
    }
    onExited: function (exitCode) {
      finish(exitCode)
    }
    onRunningChanged: if (!running)
      finish(-1)
    function finish(exitCode) {
      if (!inFlight)
        return
      inFlight = false
      if (root.helperExited(exitCode))
        return
      if (exitCode === -1 && generation === root.weatherGeneration) {
        root.setError("Could not read weather data")
        root.scheduleRetry()
      } else
        root.finishWeather(weatherOutput.text, generation, query, locationName)
      if (root.weatherRestart) {
        root.weatherRestart = false
        Qt.callLater(function () {
          root.refreshForecast(false)
        })
      }
    }
    stdout: StdioCollector {
      id: weatherOutput
      waitForEnd: true
    }
  }

  property Process locationMigrateProc: Process {
    command: FoamyNative.command(root.pluginDir, Model.HELPER, ["location", "--migrate"])
    onExited: function (exitCode) {
      root.migrationError = !root.helperExited(exitCode) && exitCode !== 0 ? "Could not migrate the saved location" : ""
      root.reloadLocations()
    }
  }

  property Process locationProc: Process {
    property int generation: 0
    onExited: function (exitCode) {
      root.helperExited(exitCode)
    }
    stdout: StdioCollector {
      waitForEnd: true
      onStreamFinished: root.finishLocation(text, root.locationProc.generation)
    }
  }

  property Process auroraProc: Process {
    onStarted: {
      write(root.auroraProcInput)
      stdinEnabled = false
    }
    onExited: function (exitCode) {
      root.completeAuroraProc(exitCode, auroraOutput.text)
    }
    onRunningChanged: if (!running)
      root.completeAuroraProc(-1, "")
    stdout: StdioCollector {
      id: auroraOutput
      waitForEnd: true
    }
  }
}
