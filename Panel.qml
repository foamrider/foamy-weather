pragma ComponentBehavior: Bound
import QtQuick
import Quickshell
import Quickshell.Io
import qs.Ui
import "kit"
import "kit/FoamyNative.js" as FoamyNative
import "kit/FoamyPrefs.js" as Prefs
import "kit/FoamyText.js" as FoamyText
import "Model.js" as Model
import "Preferences.js" as Preferences

// One per bar (4.5 draws a bar per monitor). Weather data, timers and helper
// processes live once per shell in WeatherService; this Panel owns its popup,
// the location search, and saving settings. WeatherView draws the popup body
// from the properties and functions below (preview/Preview.qml feeds it a
// mock with the same shape).
Panel {
  id: root

  moduleName: "foamy.weather"
  ipcTarget: "foamy.weather"
  manageIpc: false

  property var anchorItem: null
  property var hostWidget: null
  property bool openedFromHotkey: false
  readonly property var barIdentity: hostWidget || root
  readonly property string entryId: hostWidget && hostWidget.moduleName ? hostWidget.moduleName : root.moduleName
  readonly property alias popup: weatherPopup

  // --- shared state ----------------------------------------------------------------
  FoamyMember {
    id: member
    scope: "weather"
    demanding: root.opened
  }
  // Every instance shows the same widget entry; the leader hands its settings
  // over, and itself, so the service entry's IPC can open its popup.
  Binding {
    target: WeatherService
    property: "widgetSettings"
    value: prefs.effectiveSettings
    when: member.isLeader
  }
  Binding {
    target: WeatherService
    property: "widgetPanel"
    value: root
    when: member.isLeader
  }
  Binding {
    target: WeatherService
    property: "widgetClock"
    value: root.now
    when: member.isLeader
  }

  // Saves in order, newest value per key; reads show a pick at once.
  FoamyPrefsQueue {
    id: prefs
    bar: root.bar
    moduleName: root.entryId
    fields: Preferences.fields
    settings: root.settings
  }
  FoamySettingsState {
    id: settingsState
    panel: root
    onHidden: root.clearSearch()
  }

  readonly property var preferences: Prefs.values(Preferences.fields, prefs.effectiveSettings)
  readonly property string units: preferences.units
  readonly property bool animations: preferences.animations
  readonly property string backgroundTheme: preferences.backgroundTheme
  readonly property bool automaticLocation: WeatherService.automaticLocation
  readonly property var report: WeatherService.report
  readonly property var aurora: WeatherService.aurora
  onReportChanged: now = new Date()
  readonly property bool reportCurrent: WeatherService.reportCurrent
  readonly property bool loading: WeatherService.loading
  readonly property bool networkReady: WeatherService.networkReady
  readonly property bool resolvingLocation: WeatherService.resolvingLocation
  readonly property var configuredLocationState: WeatherService.configuredLocationState
  readonly property string configuredLocation: WeatherService.configuredLocation
  // The place the shown report belongs to: while a new location loads, the
  // previous report stays up under its own name.
  readonly property string reportLocation: report && !reportCurrent ? String(report.locationName || "") : configuredLocation
  readonly property string errorMessage: {
    var error = WeatherService.errorMessage
    if (!automaticLocation && !WeatherService.hasCoordinates && (!error || error === "Choose a location to load weather"))
      return WeatherService.migrationError || error
    return error
  }
  readonly property string errorText: errorMessage ? FoamyI18n.t(errorMessage, WeatherService.errorValues) : ""
  readonly property bool errorIsStale: errorMessage === "Showing last known weather"
  readonly property string statusText: report && !reportCurrent && loading ? (configuredLocation ? FoamyI18n.t("Loading weather for %1…", [configuredLocation]) : FoamyI18n.t("Loading weather for the new location…")) : ""
  readonly property string dynamicLocationErrorText: WeatherService.dynamicLocationError ? FoamyI18n.t(WeatherService.dynamicLocationError, WeatherService.dynamicLocationErrorValues) : ""
  readonly property bool automaticLabel: automaticLocation && String(configuredLocationState.source || "").indexOf("geoclue") === 0

  // Forecast rows exist only while the popup is shown (or fading out).
  readonly property bool contentActive: root.opened || weatherPopup.visible
  property date now: new Date()
  property int selectedDayIndex: 0

  readonly property var current: Model.currentCondition(report, now)
  readonly property string conditionIcon: current ? Model.iconForSymbol(current.symbol) : "\u{f0590}"
  readonly property string currentTemperature: current ? Preferences.temperature(current.temperature, units, FoamyI18n.number) : "--"
  readonly property string barLabel: conditionIcon + " " + currentTemperature
  readonly property string currentDescription: current ? FoamyI18n.t(Model.descriptionForSymbol(current.symbol)) : FoamyI18n.t("No weather data")

  // --- settings ----------------------------------------------------------------------
  readonly property bool editingLocation: settingsState.editing
  readonly property bool saving: prefs.busy
  readonly property string saveError: prefs.error
  readonly property bool canRetry: prefs.canRetry
  property var locationSaveCommand: FoamyNative.command(pluginDir, Model.HELPER, ["location", "--set"])
  property bool savingLocation: false
  property string settingsError: ""
  property var locationSuggestions: []
  property int suggestionIndex: 0
  property string searchText: ""
  property bool searchCompleted: false
  // A query waiting for the stopped search's helper to exit; "" when none.
  property string geocodePendingQuery: ""
  property string geocodeActiveQuery: ""
  // Bumped whenever the search text changes or is cleared. A search started
  // under an older value was cancelled: its exit and output are dropped, even
  // when the new text trims to the same query (a trailing space).
  property int geocodeGeneration: 0
  readonly property bool searching: geocodeProc.running
  readonly property string pluginDir: WeatherService.pluginDir

  signal searchCleared

  function windLabel(degrees) {
    var direction = Model.windDirection(degrees)
    var names = {
      N: "Northerly",
      NØ: "Northeasterly",
      Ø: "Easterly",
      SØ: "Southeasterly",
      S: "Southerly",
      SV: "Southwesterly",
      V: "Westerly",
      NV: "Northwesterly"
    }
    return names[direction] ? FoamyI18n.t(names[direction]) : direction
  }

  function open() {
    openedFromHotkey = false
    setCenterHoverRevealSuppressed(false)
    showPopup()
  }

  function openFromHotkey() {
    openedFromHotkey = true
    showPopup()
    Qt.callLater(function () {
      if (root.opened)
        setCenterHoverRevealSuppressed(true)
    })
  }

  function showPopup() {
    now = new Date()
    root.controller.show()
    WeatherService.reloadLocations()
    WeatherService.refresh(false)
  }

  function close() {
    setCenterHoverRevealSuppressed(false)
    if (editingLocation)
      cancelEditingLocation()
    root.controller.hide()
  }

  function toggle() {
    if (root.opened)
      root.close()
    else
      root.openFromHotkey()
  }

  function refresh(force) {
    now = new Date()
    WeatherService.refresh(force === true)
  }

  function switchPanel(direction) {
    if (root.bar && typeof root.bar.switchPanelFrom === "function")
      return root.bar.switchPanelFrom(root.barIdentity, direction)
    return false
  }

  function setCenterHoverRevealSuppressed(value) {
    if (root.bar && typeof root.bar.setCenterHoverRevealSuppressed === "function")
      root.bar.setCenterHoverRevealSuppressed(value)
    else if (root.bar && "centerHoverRevealSuppressed" in root.bar)
      root.bar.centerHoverRevealSuppressed = value
  }

  function notifySummary() {
    if (!current) {
      root.openFromHotkey()
      return
    }
    var wind = Preferences.wind(current.windSpeed, units, FoamyI18n.t, FoamyI18n.number)
    var windDirection = windLabel(current.windDirection)
    var rawBody = Model.singleLine(currentDescription + " · " + currentTemperature) + "\n" + Model.singleLine(FoamyI18n.t("Wind") + " " + wind + (windDirection ? " " + windDirection : "") + " · " + FoamyI18n.t("Humidity") + " " + (current.humidity === null ? "—" : FoamyI18n.number(current.humidity) + "%"))
    // A failed reverse lookup can leave a coordinate pair as the location label.
    var headlineLocation = Model.singleLine(reportLocation)
    if (!headlineLocation || /^-?[0-9.]+,\s*-?[0-9.]+$/.test(headlineLocation))
      headlineLocation = FoamyI18n.t("selected location")
    headlineLocation = FoamyText.cap(headlineLocation, 1, Model.REPLY_LIMITS.location)
    var headline = Model.notificationArg(FoamyText.cap(Model.singleLine(FoamyI18n.t("Weather in %1", [headlineLocation])), 1, 120))
    var body = Model.notificationArg(FoamyText.cap(rawBody, 2, 120))
    Quickshell.execDetached(["omarchy-notification-send", "-g", conditionIcon, headline, body])
  }

  function savePreference(key, value) {
    settingsError = ""
    prefs.save(key, value)
    if (key === "automaticLocation" && value === true)
      clearSearch()
  }

  function retrySave() {
    prefs.retry()
  }

  function clearSearch() {
    geocodeGeneration++
    geocodeDebounce.stop()
    geocodeProc.running = false
    geocodePendingQuery = ""
    geocodeActiveQuery = ""
    locationSuggestions = []
    searchCompleted = false
    searchText = ""
    root.searchCleared()
  }

  // Lands on Settings even when the popup was closed (IPC edit, `s`).
  function startEditingLocation() {
    settingsError = ""
    clearSearch()
    settingsState.show()
  }

  function cancelEditingLocation() {
    settingsError = ""
    settingsState.hide()
  }

  // The search field's text changed by typing or paste.
  function searchEdited(text) {
    geocodeGeneration++
    geocodeDebounce.stop()
    geocodeProc.running = false
    geocodePendingQuery = ""
    locationSuggestions = []
    searchCompleted = false
    settingsError = ""
    searchText = String(text || "")
    if (searchText.trim().length >= 2)
      geocodeDebounce.restart()
  }

  function moveSuggestion(delta) {
    suggestionIndex = Math.max(0, Math.min(locationSuggestions.length - 1, suggestionIndex + delta))
  }

  function commitLocation() {
    var location = Model.locationCommit(searchText, locationSuggestions, suggestionIndex)
    if (location.latitude === null || location.longitude === null) {
      settingsError = "Choose a location from the search results"
      return
    }
    pickSuggestion(location)
  }

  function pickSuggestion(suggestion) {
    if (!suggestion || savingLocation || automaticLocation)
      return
    settingsError = ""
    savingLocation = true
    locationSaveProc.requestInput = Model.locationRequest(suggestion)
    locationSaveProc.stdinEnabled = true
    locationSaveProc.running = true
  }

  function requestGeocode() {
    if (!editingLocation || automaticLocation)
      return
    var query = searchText.trim()
    if (query.length < 2) {
      locationSuggestions = []
      return
    }
    geocodePendingQuery = query
    if (!geocodeProc.running)
      startGeocode()
  }

  function geocodeLanguage() {
    var language = String(FoamyI18n.language || "en").toLowerCase()
    if (language === "nb" || language === "nn")
      return "no"
    return /^[a-z]{2}$/.test(language) ? language : "en"
  }

  function startGeocode() {
    if (!editingLocation || automaticLocation || geocodePendingQuery.length < 2)
      return
    geocodeActiveQuery = geocodePendingQuery
    geocodePendingQuery = ""
    geocodeProc.generation = geocodeGeneration
    // The typed place goes to the helper on stdin, not in its (procfs-visible) argv.
    geocodeProc.requestInput = JSON.stringify({
      query: geocodeActiveQuery,
      language: geocodeLanguage()
    }) + "\n"
    geocodeProc.stdinEnabled = true
    geocodeProc.running = true
  }

  Timer {
    // Ages and the hourly rows follow the clock only while someone looks.
    interval: 60 * 1000
    running: root.opened
    repeat: true
    onTriggered: root.now = new Date()
  }

  Timer {
    id: geocodeDebounce
    interval: 300
    onTriggered: root.requestGeocode()
  }

  Process {
    id: geocodeProc
    property string requestInput: ""
    property int generation: 0
    readonly property bool wanted: generation === root.geocodeGeneration && root.editingLocation && !root.automaticLocation && root.geocodeActiveQuery === root.searchText.trim()
    command: FoamyNative.command(root.pluginDir, Model.HELPER, ["geocode"])
    onStarted: {
      write(requestInput)
      stdinEnabled = false
    }
    onExited: function (exitCode) {
      // A stopped search can still be exiting when the next one is due;
      // requestGeocode then only queued it. Start it after this handler,
      // as the forecast restarts its process.
      if (root.geocodePendingQuery !== "")
        Qt.callLater(root.startGeocode)
      if (!geocodeProc.wanted)
        return
      // No helper for this CPU: say so; searches only run on typing, never retried.
      if (FoamyNative.unavailable(exitCode))
        root.settingsError = FoamyNative.UNAVAILABLE_TEXT
      else if (exitCode !== 0)
        root.settingsError = "Could not search for a location"
    }
    stdout: StdioCollector {
      waitForEnd: true
      onStreamFinished: {
        if (!geocodeProc.wanted)
          return
        var response
        try {
          response = JSON.parse(text)
        } catch (error) {
          if (root.settingsError !== FoamyNative.UNAVAILABLE_TEXT)
            root.settingsError = "Could not search for a location"
          return
        }
        if (response.error) {
          root.settingsError = response.error === Model.HTTPS_UNSUPPORTED ? Model.HTTPS_UNSUPPORTED : "Could not search for a location"
          return
        }
        root.locationSuggestions = Model.parseGeocodingResults(text)
        root.searchCompleted = true
        root.suggestionIndex = 0
      }
    }
  }

  Process {
    id: locationSaveProc
    command: root.locationSaveCommand
    property string requestInput: ""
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
      if (!root.savingLocation)
        return
      root.savingLocation = false
      if (FoamyNative.unavailable(exitCode)) {
        root.settingsError = FoamyNative.UNAVAILABLE_TEXT
        return
      }
      if (exitCode !== 0) {
        root.settingsError = "Could not save the location"
        return
      }
      WeatherService.migrationError = ""
      WeatherService.reloadLocations()
      root.clearSearch()
    }
  }

  // The service entry (Service.qml) owns the target while it is loaded and
  // calls this Panel for the popup; this handler answers only without it
  // (a host that loads no service, or the service failed to load).
  FoamyIpc {
    target: "foamy.weather"
    enabled: member.isLeader && !WeatherService.host

    function open(): void {
      root.openFromHotkey()
    }
    function close(): void {
      root.close()
    }
    function show(): void {
      root.openFromHotkey()
    }
    function hide(): void {
      root.close()
    }
    function toggle(): void {
      root.toggle()
    }
    // Open first: the settings page is built with the popup body.
    function edit(): void {
      root.openFromHotkey()
      root.startEditingLocation()
    }
    function refresh(): void {
      root.refresh(true)
    }
    function current(): string {
      return WeatherService.currentReply()
    }
  }

  FoamyPopup {
    id: weatherPopup
    anchorItem: root.anchorItem
    owner: root.barIdentity
    bar: root.bar
    open: root.opened
    wide: true
    // Follow the widget like 4.5's weather panel instead of the bar centre.
    centerOnBar: false
    body: Component {
      WeatherView {
        controller: root
        queue: prefs
        backgroundTheme: root.backgroundTheme
        aurora: root.aurora
      }
    }
  }
}
