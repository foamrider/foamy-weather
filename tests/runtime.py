"""Load the real plugin offscreen on Omarchy 4.5 or 4.6 (foamy-kit harness) and check
the shared service, leader election, lazy popup body, settings read through
the schema and saving (a Units pick the save queue refuses gives way to the
saved choice at once), copying a legacy searched location to state, report
retention across a location change, the hourly header, the bar button (a
left click opens, a right click sends the summary to
omarchy-notification-send without coordinates, a middle click and `r` start
no fetch offline; tests/fetch-runtime.py checks that they refresh online),
the bar's hover reveal, the footer and the note offline (its alert icon
reads at 4.5:1 on the note's red tint), the search field's
wiring, and the IPC target: the service entry's handler is the one live
handler beside the widgets and every popup function and refresh act through
it; refresh starts an idle service; settings come from its shell.json entry,
which it never writes; current() on demand and its idle timeout. On a host
with no service entry, two bars still give one live handler (the leader
Panel's), and every function acts through it. The steps wait on conditions.
The kit selects the configured test shell or the installed Omarchy release.

  python3 tests/runtime.py

Needs foamy-kit (FOAMY_KIT, default ~/GitHub/Personal/foamy-kit), dbus-daemon,
dbus-python and PyGObject. Temporary HOME/XDG dirs; automatic location is off
and the network is down (the kit's fake NetworkManager, preview/fake_nm.py,
reports no connectivity), so only the location helper runs (to migrate) and
no network request starts. The helper is still pointed at the loopback
stand-in (tests/fakenet.py, also needs openssl), which must see no request:
a service that fetched anyway fails the test instead of reaching MET Norway.
The notification command is a stand-in that records its arguments. The run
uses the kit's dim-red fixture theme (tests/fixtures/themes/dim-red.toml), a
dark theme whose raw red does not read on the note's tint.
"""

import argparse
import os
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
KIT = Path(os.environ.get("FOAMY_KIT", Path.home() / "GitHub/Personal/foamy-kit"))
sys.path.insert(0, str(KIT / "preview"))
sys.path.insert(0, str(ROOT / "tests"))
import fake_nm  # noqa: E402
import fakenet  # noqa: E402
import harness  # noqa: E402

SHELL = r"""
import QtQuick
import Quickshell
import Quickshell.Io
import "harness"
import "plugin" as Weather
import "plugin/kit" as Kit
import "plugin/Model.js" as Model
import "plugin/kit/FoamyIpcResolver.js" as Resolver

ShellRoot {
  id: shell
  property int failures: 0
  property var widgets: []
  property var service: null
  function handlers() { return Resolver.handlersFor(shell, "foamy.weather") }
  function call(name) { return Resolver.call(shell, "foamy.weather", name, []) }
  function current() {
    var result = call("current")
    return result.ran ? JSON.parse(result.output) : null
  }
  function check(ok, what) { if (!ok) { failures++; console.log("FOAMY FAIL " + what) } else console.log("FOAMY OK " + what) }
  function panel(i) { return widgets[i] ? widgets[i].panel : null }
  function finish() {
    console.log(shell.failures === 0 ? "FOAMY DONE" : "FOAMY FAIL " + shell.failures + " failures")
    Qt.quit()
  }
  // Wait for a condition, then go on; a timeout fails the run and ends it.
  function go(condition, label, next) {
    wait.waitFor(condition, 10000, function(ok) { if (ok) next(); else shell.finish() }, label)
  }
  function last(list) { return list.length ? list[list.length - 1] : undefined }
  // Call every popup function through the live handler and wait for its
  // effect on the popup `a`, then refresh (offline it only has to run).
  function drive(through, a, done) {
    var calls = [
      ["edit", function() { return a.opened && a.editingLocation }],
      ["close", function() { return !a.opened && !a.editingLocation }],
      ["toggle", function() { return a.opened }],
      ["hide", function() { return !a.opened }],
      ["open", function() { return a.opened }],
      ["toggle", function() { return !a.opened }],
      ["show", function() { return a.opened }],
      ["close", function() { return !a.opened }]
    ]
    var next = function(i) {
      if (i === calls.length) {
        shell.check(shell.call("refresh").ran, "refresh through " + through + " runs")
        done()
        return
      }
      shell.check(shell.call(calls[i][0]).ran, calls[i][0] + " through " + through + " runs")
      shell.go(calls[i][1], calls[i][0] + " through " + through + " acts on the popup", function() { next(i + 1) })
    }
    next(0)
  }
  // The widget's bar button (the item with the pressed(button) signal).
  function button(widget) {
    var kids = widget ? widget.children : []
    for (var i = 0; i < kids.length; i++)
      if (typeof kids[i].pressed === "function" && "labelVisible" in kids[i]) return kids[i]
    return null
  }

  // The bar of the first instance records the hover-reveal calls the Panel
  // makes (Omarchy's bar exposes the setter; the property is read-only there).
  MockBar {
    id: barA
    property var hoverCalls: []
    readonly property bool centerHoverRevealSuppressed: false
    function setCenterHoverRevealSuppressed(value) { hoverCalls = hoverCalls.concat([value]) }
  }
  MockBar { id: barB }
  Item { id: holder }
  FoamyWait { id: wait }
  Kit.FoamyCursor { id: keys }
  // What the fake omarchy-notification-send got (main() below).
  FileView { id: notified; path: Quickshell.env("FOAMY_OUT") + "/notify.argv"; blockLoading: true; printErrors: false }
  function notifications() {
    notified.reload()
    var fields = notified.text().split("\u0000")
    var calls = []
    for (var i = 0; i + 4 <= fields.length - 1; i += 4) calls.push(fields.slice(i, i + 4))
    return calls
  }

  Component.onCompleted: {
    // Offline (the fake NetworkManager, main() below): nothing is fetched.
    // tests/fetch-runtime.py covers the fetch.
    var component = Qt.createComponent(Qt.resolvedUrl("plugin/BarWidget.qml"))
    if (component.status !== Component.Ready) { console.log("FOAMY FAIL load " + component.errorString()); Qt.quit(); return }
    // Out-of-range or mistyped stored values read as their defaults; the agent is trimmed.
    var settings = { id: "foamy.weather", units: "metric", animations: true, refreshMinutes: 2,
                     locationRefreshMinutes: "45", requestUserAgent: "  example-agent/1.0  " }
    widgets = [component.createObject(holder, { bar: barA, moduleName: "foamy.weather", settings: settings }),
               component.createObject(holder, { bar: barB, moduleName: "foamy.weather", settings: settings })]
    // The service entry, as the shell makes it: once, with no parent.
    var entry = Qt.createComponent(Qt.resolvedUrl("plugin/Service.qml"))
    if (entry.status !== Component.Ready) { console.log("FOAMY FAIL load service " + entry.errorString()); Qt.quit(); return }
    service = entry.createObject(null)
    // The steps start once the helper has migrated the seeded legacy file
    // (a real process, slow on a loaded machine).
    wait.waitFor(function() {
      return !Weather.WeatherService.locationMigrateProc.running
        && Weather.WeatherService.localLocationState.name === "Legacy Town"
        && Weather.WeatherService.serviceSettings.units === "imperial"
    }, 30000, function(ok) { if (ok) checkFileReads(); else finish() }, "the legacy location and settings are loaded")
  }

  // Write only in the fixture HOME. Wait for the worker that handled each
  // replacement before checking the service or restoring the original file.
  FileView { id: writer; preload: false; blockLoading: true; blockAllReads: true; blockWrites: true; printErrors: false }
  function checkFileReads() {
    var weather = Weather.WeatherService
    var place = JSON.stringify({ name: "Other town", latitude: 1, longitude: 2 })
    var shellConfig = '{"plugins":[{"id":"foamy.weather","units":"metric"}]}'
    var cases = [
      [service.configFile, shellConfig, 1048576, function() { return weather.serviceSettings.units }, "imperial", "metric"],
      [weather.localLocationFile, place, 65536, function() { return weather.localLocationState.name }, "Legacy Town", "Other town"]
    ]
    function probe(i) {
      if (i === cases.length) { step0(); return }
      var c = cases[i], reader = c[0]
      writer.path = reader.path
      writer.reload()
      var original = writer.text()
      function replace(text, follow) {
        function completed() { reader.readFinished.disconnect(completed); Qt.callLater(follow) }
        reader.readFinished.connect(completed)
        writer.setText(text)
      }
      replace(c[1].padEnd(c[2] + 1), function() {
        shell.check(c[3]() === c[4], "oversized " + reader.path.split("/").pop() + " preserves the previous settings")
        replace(c[1].padEnd(c[2]), function() {
          shell.check(c[3]() === c[5], "a replacement at the byte limit applies after a failed read")
          replace(original, function() { probe(i + 1) })
        })
      })
    }
    probe(0)
  }

  readonly property var sample: ({ forecast: { type: "Feature", properties: { timeseries: [
    { time: new Date().toISOString(), data: { instant: { details: { air_temperature: 13.2, wind_speed: 3 } },
      next_1_hours: { summary: { symbol_code: "rain" }, details: { precipitation_amount: 1 } } } } ] } },
    sun: [], fetchedAt: new Date().toISOString(), stale: false })

  function step0() {
    var a = shell.panel(0), b = shell.panel(1)
    shell.check(a && b, "both bar instances built their Panel")
    shell.check(Kit.FoamyShared.memberCount("weather") === 2, "two members in scope weather")
    shell.check(Weather.WeatherService.active, "service active with members")
    shell.check(Weather.WeatherService.settings.units === "metric", "leader handed its settings to the service")
    shell.check(Weather.WeatherService.serviceSettings.units === "imperial", "service entry read its plugins[] entry")
    shell.check(Weather.WeatherService.host === shell.service && Weather.WeatherService.widgetPanel === a,
      "service entry and leader Panel registered")
    shell.check(shell.handlers().length === 1 && shell.handlers()[0] === shell.service.ipc,
      "one live foamy.weather handler, the service entry's: " + shell.handlers().length)
    var early = shell.current()
    shell.check(early && early.ok === false && ["pending", "offline"].indexOf(early.reason) !== -1,
      "current() before any report: " + JSON.stringify(early))
    var prefs = Weather.WeatherService.preferences
    shell.check(prefs.refreshMinutes === 30 && Weather.WeatherService.refreshTimer.interval === 30 * 60 * 1000
      && prefs.locationRefreshMinutes === 15, "invalid intervals read as the defaults: " + JSON.stringify(prefs))
    shell.check(Weather.WeatherService.requestUserAgent === "example-agent/1.0", "agent trimmed after the schema read")
    // The seeded legacy file (main() below) was copied to state and read.
    shell.check(Weather.WeatherService.localLocationState.latitude === 69.65, "legacy searched location migrated and read: "
      + JSON.stringify(Weather.WeatherService.localLocationState))
    shell.check(!a.popup.bodyItem && !b.popup.bodyItem, "popup bodies are lazy")
    shell.check(!Weather.WeatherService.weatherProc.running && !Weather.WeatherService.locationProc.running, "no fetch while offline")
    // A report for the configured coordinates, shared by every instance.
    Weather.WeatherService.localLocationState = { name: "Bergen", latitude: 60.39, longitude: 5.32 }
    var report = JSON.parse(JSON.stringify(shell.sample))
    report.query = Weather.WeatherService.coordinateQuery
    report.locationName = "Bergen"
    Weather.WeatherService.report = report
    var malformed = JSON.parse(JSON.stringify(shell.sample))
    malformed.forecast.properties.timeseries.push({})
    for (var [problem, raw] of [["a malformed forecast row", JSON.stringify(malformed)],
                                ["a string instead of a forecast object", JSON.stringify(JSON.stringify(shell.sample))]]) {
      Weather.WeatherService.finishWeather(raw, Weather.WeatherService.weatherGeneration, report.query, "Bad")
      shell.check(Weather.WeatherService.report.locationName === "Bergen"
        && Weather.WeatherService.errorMessage === "Invalid response from MET Norway" && !Weather.WeatherService.loading,
        problem + " leaves the good report visible and explains the failure")
    }
    var extreme = JSON.parse(JSON.stringify(shell.sample))
    for (var temperature of [1e308, -1e308]) {
      extreme.forecast.properties.timeseries[0].data.instant.details.air_temperature = temperature
      Weather.WeatherService.finishWeather(JSON.stringify(extreme), Weather.WeatherService.weatherGeneration, report.query, "Bergen")
      var reading = shell.current()
      shell.check(a.currentTemperature === "13°" && reading && reading.ok && reading.temperature === 13
        && reading.high === 13 && reading.low === 13 && Weather.WeatherService.errorMessage === "Invalid response from MET Norway",
        "an overflowing temperature leaves the bar and current() readings intact: " + JSON.stringify(reading))
    }
    Weather.WeatherService.finishWeather(JSON.stringify(shell.sample), Weather.WeatherService.weatherGeneration, report.query, "Bergen")
    shell.go(function() { return a.reportCurrent }, "the report is current for Bergen", step1)
  }

  function step1() {
    var a = shell.panel(0), b = shell.panel(1)
    shell.check(a.barLabel === b.barLabel && a.barLabel.indexOf("13°") > 0, "both bars show the shared report: " + a.barLabel)
    shell.check(a.reportLocation === "Bergen", "report is current for Bergen")
    var now = shell.current()
    shell.check(now && now.ok === true && now.temperature === 13 && now.unit === "C" && now.code === "rain"
      && now.condition === "Rain" && now.location === "Bergen" && now.high === 13 && now.low === 13
      && !isNaN(Date.parse(now.updatedAt)), "current() answers from the shared report in the widget's units: " + JSON.stringify(now))
    // A right click sends the summary as a notification. The second one
    // comes after a failed reverse lookup left the coordinates as the name
    // (same place, so the report stays current).
    var button = shell.button(shell.widgets[0])
    shell.check(button !== null, "the widget's bar button found")
    button.pressed(Qt.RightButton)
    // One at a time: the command runs detached, so two could land in either order.
    shell.go(function() { return shell.notifications().length === 1 }, "the summary reaches omarchy-notification-send", function() {
      Weather.WeatherService.localLocationState = { name: "60.39, 5.32", latitude: 60.39, longitude: 5.32 }
      shell.check(a.reportCurrent && a.reportLocation === "60.39, 5.32", "a coordinate label names the current place")
      button.pressed(Qt.RightButton)
      shell.go(function() { return shell.notifications().length === 2 }, "the second summary reaches omarchy-notification-send", function() {
        var hostileName = "Evil\nPlace\u202e\t" + new Array(121).join("B")
        Weather.WeatherService.localLocationState = { name: hostileName, latitude: 60.39, longitude: 5.32 }
        var hostileReport = JSON.parse(JSON.stringify(shell.sample))
        hostileReport.forecast.properties.timeseries[0].data.next_1_hours.summary.symbol_code = "constructor"
        hostileReport.query = Weather.WeatherService.coordinateQuery
        hostileReport.locationName = hostileName
        Weather.WeatherService.report = hostileReport
        button.pressed(Qt.RightButton)
        shell.go(function() { return shell.notifications().length === 3 }, "the hostile summary reaches omarchy-notification-send", function() {
          var originalCatalogs = Kit.FoamyI18n.catalogDirectory
          Kit.FoamyI18n.catalogDirectory = "file://" + Quickshell.env("FOAMY_OUT") + "/dash-i18n"
          shell.go(function() { return Kit.FoamyI18n.t("Cloudy") === "--exec" }, "dash-leading test catalog active", function() {
            Weather.WeatherService.localLocationState = { name: "--app-name=spoof", latitude: 60.39, longitude: 5.32 }
            var dashReport = JSON.parse(JSON.stringify(shell.sample))
            dashReport.forecast.properties.timeseries[0].data.next_1_hours.summary.symbol_code = "cloudy"
            dashReport.query = Weather.WeatherService.coordinateQuery
            dashReport.locationName = "--app-name=spoof"
            Weather.WeatherService.report = dashReport
            button.pressed(Qt.RightButton)
            shell.go(function() { return shell.notifications().length === 4 }, "the dash-leading summary reaches omarchy-notification-send", function() {
              Kit.FoamyI18n.catalogDirectory = originalCatalogs
              shell.go(function() { return Kit.FoamyI18n.t("Cloudy") === "Cloudy" }, "plugin catalogs restored", function() {
                Weather.WeatherService.localLocationState = { name: "Bergen", latitude: 60.39, longitude: 5.32 }
                var restored = JSON.parse(JSON.stringify(shell.sample))
                restored.query = Weather.WeatherService.coordinateQuery
                restored.locationName = "Bergen"
                Weather.WeatherService.report = restored
                // Moving keeps the old report under its own name while the new one loads.
                Weather.WeatherService.localLocationState = { name: "Oslo", latitude: 59.91, longitude: 10.75 }
                shell.go(function() { return a.configuredLocation === "Oslo" }, "the new place is configured", step2)
              })
            })
          })
        })
      })
    })
  }

  function step2() {
    var a = shell.panel(0), b = shell.panel(1)
    shell.check(Weather.WeatherService.report !== null, "report kept across a location change")
    shell.check(!a.reportCurrent && a.reportLocation === "Bergen" && a.configuredLocation === "Oslo", "old report keeps its place name")
    shell.check(a.barLabel.indexOf("13°") > 0, "bar keeps the previous reading")
    // A left click opens the popup (and asks the bar to hold back its hover reveal).
    shell.button(shell.widgets[0]).pressed(Qt.LeftButton)
    shell.go(function() { return a.opened && a.popup.bodyItem !== null }, "a left click opens the popup and builds its body", function() {
      shell.go(function() { return shell.last(barA.hoverCalls) === true }, "the open popup suppresses the bar's hover reveal", step3)
    })
  }

  function step3() {
    var a = shell.panel(0), b = shell.panel(1)
    var body = a.popup.bodyItem
    shell.check(!b.popup.bodyItem, "other monitor's body still unbuilt")
    shell.check(a.popup.width >= 559 || a.popup.contentWidth >= 559, "wide popup (560): " + a.popup.contentWidth)
    var bandSurface = shell.find(body, "foamyHeroBandSurface")
    shell.check(bandSurface !== null && bandSurface.parent.y === 0 && bandSurface.parent.width === body.width, "hero band is first and full width")
    shell.check(bandSurface.parent.background === null, "software renderer: band keeps the static wash instead of the sky")
    var band = bandSurface.parent
    var headline = shell.find(body, "weatherHeadline")
    shell.check(headline !== null && !headline.layer.enabled, "text is never drawn through a layer")
    shell.check(String(band.settingsButton.foreground) === String(Kit.FoamyPalette.secondaryText),
      "Settings keeps the kit's tone without the sky")
    var place = shell.find(body, "weatherPlace")
    shell.check(place !== null && place.text === "Bergen" && shell.inside(place, band), "the place leads the band: " + (place && place.text))
    shell.check(body.skyLocation && body.skyLocation.latitude === 60.39 && body.skyLocation.longitude === 5.32,
      "retained forecast keeps its own sky coordinates while Oslo loads: " + JSON.stringify(body.skyLocation))
    var retainedReport = Weather.WeatherService.report
    var arrivedReport = JSON.parse(JSON.stringify(retainedReport))
    arrivedReport.query = "59.91,10.75"
    arrivedReport.locationName = "Oslo"
    Weather.WeatherService.report = arrivedReport
    shell.check(body.skyLocation && body.skyLocation.latitude === 59.91 && body.skyLocation.longitude === 10.75,
      "sky coordinates update reactively when Oslo forecast arrives: " + JSON.stringify(body.skyLocation))
    Weather.WeatherService.report = retainedReport
    // (The body has no window here, so layouts are not polished: the
    // strip's place at the band's foot is checked in the preview renders.)
    var strip = shell.find(body, "weatherMetricStrip")
    shell.check(strip !== null && shell.inside(strip, band)
      && Math.abs(strip.width - (band.width - 2 * Kit.FoamyStyle.padding)) <= 1,
      "metric strip in the band, band width less its padding: " + (strip && strip.width) + " of " + band.width)
    shell.check(shell.find(body, "weatherMetricStrip") === strip && !shell.inside(strip, shell.find(body, "weatherBody")),
      "no metric row in the body")
    // The hourly header names the first wet hour as the hour cards do (HH:00).
    shell.check(/^Precipitation from \d\d:00$/.test(body.hourSummary),
      "hourly header names the full hour: " + body.hourSummary)
    // Offline: the footer says so and its refresh is inert; `r` and a middle
    // click start no fetch (main() checks that no request went out).
    var status = shell.find(body, "foamyFooterStatus")
    shell.check(status !== null && status.text === "Waiting for network…", "the footer waits for the network: " + (status && status.text))
    var refresh = shell.find(body, "foamyFooterRefresh")
    shell.check(refresh !== null && refresh.actionEnabled === false, "the footer's refresh is inert offline")
    shell.check(shell.findText(body, "MET Norway") !== null, "the footer names the data source")
    keys.emitTextKey(body, "r")
    shell.button(shell.widgets[0]).pressed(Qt.MiddleButton)
    shell.check(!Weather.WeatherService.weatherProc.running && !Weather.WeatherService.loading, "`r` and a middle click fetch nothing offline")
    // The note above the forecast shows the service's message, translated
    // with its values.
    Weather.WeatherService.setError("Showing last known weather")
    var note = shell.findText(body, "Showing last known weather")
    shell.check(note !== null, "a stale report shows its note")
    Weather.WeatherService.migrationError = "Could not migrate the saved location"
    Weather.WeatherService.setError("Unknown option: %1", ["--x"])
    shell.check(note !== null && note.text === "Unknown option: --x", "an error note carries its values: " + (note && note.text))
    Weather.WeatherService.migrationError = ""
    // Its alert icon reads at 4.5:1 on the note's red tint as drawn. main()
    // runs in a dark theme with a dim red, where the raw red reads 2.48:1 there.
    var noteBox = shell.find(body, "weatherNote")
    var alert = shell.find(body, "weatherNoteIcon")
    shell.check(noteBox !== null, "the note is found by its name")
    shell.check(alert !== null && alert.name === "triangle-alert", "an error note has its alert icon: " + (alert && alert.name))
    if (alert && noteBox) {
      var ratio = Kit.FoamyPalette.contrastRatio(alert.color, Qt.tint(Kit.FoamyPalette.background, noteBox.color))
      shell.check(ratio >= 4.5, "the error note's icon " + alert.color + " reads " + ratio.toFixed(2) + ":1 on its tint (4.5:1 needed)")
    }
    Weather.WeatherService.setError("")
    shell.check(note !== null && note.text === "", "no note without a message: " + (note && note.text))
    // `s` opens Settings.
    keys.emitTextKey(body, "s")
    shell.go(function() { return a.editingLocation && shell.find(a.popup.bodyItem, "weatherLocationField") !== null },
      "`s` opens Settings with the search field", step4)
  }

  function step4() {
    var a = shell.panel(0)
    var field = shell.find(a.popup.bodyItem, "weatherLocationField")
    shell.check(shell.find(field, "safeEditor") !== null, "the search field is the kit's clipboard-safe field")
    // The field drives the search, a cleared search clears it, and its paste
    // errors reach the page.
    field.text = "Os"
    field.textEdited()
    shell.check(a.searchText === "Os", "typing in the field starts the search: " + JSON.stringify(a.searchText))
    a.clearSearch()
    shell.check(field.text === "", "a cleared search clears the field: " + JSON.stringify(field.text))
    field.pasteError = "Clipboard paste timed out. Copy the text again."
    shell.check(a.settingsError === "Clipboard paste timed out. Copy the text again.", "a paste error shows on the page: " + a.settingsError)
    a.settingsError = ""
    a.locationSuggestions = [{ name: "Bergen", latitude: 60.39, longitude: 5.32 }, { name: "Bergen", latitude: 52.81, longitude: 9.96 }]
    a.moveSuggestion(1); a.moveSuggestion(1)
    shell.check(a.suggestionIndex === 1, "suggestion cursor clamps to the list")
    a.commitLocation()
    shell.check(a.settingsError === "Choose a location from the search results" && !a.savingLocation, "empty search is not saved")
    a.settingsError = ""
    a.savePreference("units", "imperial")
    shell.check(barA.saved.length === 1 && barA.saved[0].id === "foamy.weather" && barA.saved[0].settings.units === "imperial"
      && barA.saved[0].settings.animations === true, "units saved inline as the full entry: " + JSON.stringify(barA.saved))
    a.savePreference("units", "kelvin")
    shell.check(a.saveError === "That value isn't allowed." && barA.saved.length === 1, "invalid value refused")
    // A Units pick the settings queue refuses gives way to the saved choice
    // at once, not after the dropdown's 10 s pick hold. Without a bar entry
    // id (the widget's and the Panel's module name empty) the queue refuses
    // every save.
    var units = shell.dropdown(a.popup.bodyItem, "Units")
    shell.check(units !== null, "the Units dropdown is on the settings page")
    if (units) {
      var savedUnits = a.units
      shell.widgets[0].moduleName = ""
      a.moduleName = ""
      units.select(savedUnits === "metric" ? "imperial" : "metric")
      shell.check(a.saveError === "Settings can't be saved: this widget has no bar entry." && barA.saved.length === 1
        && units.shownValue === savedUnits, "a refused Units pick shows the saved choice again at once: shows "
        + units.shownValue + ", saved " + savedUnits + ", error " + JSON.stringify(a.saveError))
      shell.widgets[0].moduleName = "foamy.weather"
      a.moduleName = "foamy.weather"
    }
    var bgTheme = shell.dropdown(a.popup.bodyItem, "Background theme")
    shell.check(bgTheme !== null && a.backgroundTheme === "aurora" && a.popup.bodyItem.backgroundTheme === "aurora",
      "the Background theme dropdown defaults to aurora")
    if (bgTheme) {
      bgTheme.select("fjord")
      shell.check(a.backgroundTheme === "fjord" && a.popup.bodyItem.backgroundTheme === "fjord"
        && barA.saved.length === 2 && barA.saved[1].settings.backgroundTheme === "fjord",
        "selecting Fjord updates the view and saves backgroundTheme: " + JSON.stringify(barA.saved[barA.saved.length - 1]))
      a.savePreference("backgroundTheme", "retro")
      shell.check(a.saveError === "That value isn't allowed." && a.backgroundTheme === "fjord",
        "invalid backgroundTheme value refused")
    }
    a.close()
    shell.check(shell.last(barA.hoverCalls) === false, "closing gives the bar its hover reveal back")
    shell.go(function() { return !a.opened && !a.editingLocation }, "close leaves settings", step5)
  }

  function step5() {
    var a = shell.panel(0)
    shell.check(a.conditionIcon === "\u{f0597}" && a.conditionIcon.length === 2, "escaped rain glyph survives: " + escape(a.conditionIcon))
    // Settings IPC on a closed popup must land on Settings, not the overview.
    a.startEditingLocation()
    shell.check(a.opened && a.editingLocation, "edit on a closed popup opens Settings")
    a.close()
    shell.check(!a.opened && !a.editingLocation, "close resets Settings")
    // The service entry's handler drives the leader's popup.
    shell.drive("the service entry", a, function() {
      // Leader goes away (monitor unplugged): the other instance takes over.
      shell.widgets[0].destroy()
      shell.go(function() { return Kit.FoamyShared.memberCount("weather") === 1 }, "one member left", step6)
    })
  }

  function step6() {
    shell.check(Weather.WeatherService.active, "service still active")
    // As if the 30 minutes since the current() calls above had passed.
    Weather.WeatherService.demandTimer.stop()
    Weather.WeatherService.onDemand = false
    shell.widgets[1].destroy()
    shell.go(function() { return !Weather.WeatherService.active }, "service idles with no widgets", step7)
  }

  function step7() {
    shell.check(Weather.WeatherService.settings.units === "imperial", "without a widget the plugins[] entry applies")
    shell.check(shell.handlers().length === 1 && shell.handlers()[0] === shell.service.ipc, "service handler still answers")
    // An idle service starts on a call and says so.
    var cold = shell.current()
    shell.check(cold && cold.ok === false && cold.reason === "pending", "cold current() is pending: " + JSON.stringify(cold))
    shell.check(Weather.WeatherService.active && Weather.WeatherService.onDemand, "current() starts the service")
    shell.check(Weather.WeatherService.demandTimer.running && Weather.WeatherService.demandTimer.interval === 30 * 60 * 1000,
      "it stays up 30 minutes after the call")
    // The popup functions do nothing without a widget (main() checks the log).
    shell.check(shell.call("open").ran && shell.call("toggle").ran && shell.call("edit").ran,
      "open, toggle and edit answer without a widget")
    // Started again, the service migrates and reads the files first.
    shell.go(function() { return !Weather.WeatherService.pending }, "the started service settles", step8)
  }

  function step8() {
    var warm = shell.current()
    shell.check(warm && warm.ok === false && warm.reason === "offline",
      "no report for the place yet: " + JSON.stringify(warm))
    var report = JSON.parse(JSON.stringify(shell.sample))
    report.query = Weather.WeatherService.coordinateQuery
    report.locationName = "Oslo"
    Weather.WeatherService.report = report
    var hot = shell.current()
    shell.check(hot && hot.ok === true && hot.unit === "F" && hot.temperature === 56 && hot.location === "Oslo",
      "current() in the entry's units: " + JSON.stringify(hot))
    // The idle timeout (shortened here) stops it again.
    Weather.WeatherService.demandTimer.interval = 100
    Weather.WeatherService.touch()
    shell.go(function() { return !Weather.WeatherService.active && !Weather.WeatherService.onDemand },
      "service idles after the timeout", step9)
  }

  function step9() {
    shell.check(Weather.WeatherService.report !== null, "the last report is kept while idle")
    // A refresh (a keybinding) starts an idle service with no widget, as current() does.
    shell.check(shell.call("refresh").ran && Weather.WeatherService.active && Weather.WeatherService.onDemand,
      "refresh through the service entry starts an idle service")
    shell.go(function() {
      return !Weather.WeatherService.active && !Weather.WeatherService.onDemand
        && !Weather.WeatherService.locationMigrateProc.running
    }, "the refreshed service idles after the timeout", function() {
      shell.service.destroy()
      shell.go(function() { return shell.handlers().length === 0 }, "no handler without service or widget", step10)
    })
  }

  function step10() {
    shell.check(Weather.WeatherService.host === null, "the service entry is gone")
    // A host that loads no service, two monitors: only the leader Panel answers.
    var bars = Qt.createComponent(Qt.resolvedUrl("plugin/BarWidget.qml"))
    shell.widgets = [bars.createObject(holder, { bar: barA, moduleName: "foamy.weather", settings: { units: "metric" } }),
                     bars.createObject(holder, { bar: barB, moduleName: "foamy.weather", settings: { units: "metric" } })]
    shell.go(function() { return shell.panel(0) !== null && shell.panel(1) !== null && shell.handlers().length === 1 },
      "two bars without a service entry give one live handler", function() {
        // The leader goes away: the other Panel's handler takes the target.
        shell.widgets[0].destroy()
        shell.widgets = [shell.widgets[1]]
        shell.go(function() { return Kit.FoamyShared.memberCount("weather") === 1 && shell.handlers().length === 1 },
          "the remaining Panel's handler takes the target", step11)
      })
  }

  function step11() {
    var a = shell.panel(0)
    var fallback = shell.current()
    shell.check(fallback && fallback.ok === true && fallback.unit === "C", "and answers current(): " + JSON.stringify(fallback))
    // Every function of the Panel's handler does what the service entry's does.
    shell.drive("the Panel's handler", a, function() {
      shell.widgets[0].destroy()
      shell.finish()
    })
  }

  function inside(item, ancestor) {
    for (var it = item; it; it = it.parent) if (it === ancestor) return true
    return false
  }

  function find(item, name) {
    if (!item) return null
    if (item.objectName === name) return item
    var kids = item.children || []
    for (var i = 0; i < kids.length; i++) { var hit = find(kids[i], name); if (hit) return hit }
    return null
  }

  function findText(item, text) {
    if (!item) return null
    if (item.text === text) return item
    var kids = item.children || []
    for (var i = 0; i < kids.length; i++) { var hit = findText(kids[i], text); if (hit) return hit }
    return null
  }

  // The settings dropdown with this label.
  function dropdown(item, label) {
    if (!item) return null
    if (item.label === label && item.shownValue !== undefined) return item
    var kids = item.children || []
    for (var i = 0; i < kids.length; i++) { var hit = dropdown(kids[i], label); if (hit) return hit }
    return null
  }
}
"""


def notification_problems(calls, fields):
    problems = []
    if len(calls) != 4:
        return [f"expected 4 right-click notifications, saw {calls}"]
    if (
        calls[0][:3] != ["-g", "\U000f0597", "Weather in Bergen"]
        or not calls[0][3].startswith("Rain · 13°")
        or "Humidity" not in calls[0][3]
        or calls[1][2] != "Weather in selected location"
    ):
        problems.append(f"unexpected Bergen/coordinate notifications: {calls[:2]}")
    hostile_title, hostile_body = calls[2][2], calls[2][3]
    if (
        calls[2][:2] != ["-g", "\U000f0590"]
        or not hostile_title.startswith("Weather in Evil Place BBB")
        or not hostile_title.endswith("…")
        or len(hostile_title) > 95
        or any(ch in hostile_title for ch in ("\n", "\r", "\t", "\u202e"))
        or not hostile_body.startswith("Cloudy · 13°")
        or "function" in hostile_body
    ):
        problems.append(f"hostile notification was not sanitized/capped: {calls[2]}")
    dash_title, dash_body = calls[3][2], calls[3][3]
    if (
        dash_title.startswith("-")
        or "--app-name=spoof" not in dash_title
        or dash_body.startswith("-")
        or "--exec · 13°" not in dash_body
    ):
        problems.append(f"notification positional args started with '-': {calls[3]}")
    if any(value in field for value in ("60.39", "5.32") for field in fields):
        problems.append(f"coordinates reached the notification command: {calls}")
    return problems


def main():
    argparse.ArgumentParser(description=__doc__.splitlines()[0]).parse_args()
    host = harness.test_host()
    # The right-click summary goes to this stand-in, never to a real notification.
    notify = '#!/bin/sh\nprintf \'%s\\0\' "$@" >> "$FOAMY_OUT/notify.argv"\n'
    run = harness.Run(
        host,
        SHELL,
        plugin=ROOT,
        prefix="foamy-weather-runtime-",
        # The kit's dark theme with a dim red: the error note's icon must
        # lighten to read on its tint.
        theme=str(KIT / "tests/fixtures/themes/dim-red.toml"),
        system_bus="private",
        fakebin={"omarchy-notification-send": notify},
    )
    dash_i18n = run.out / "dash-i18n"
    dash_i18n.mkdir(parents=True, exist_ok=True)
    (dash_i18n / "en.json").write_text('{"Weather in %1": "%1", "Cloudy": "--exec"}\n')
    connectivity = run.base / "connectivity"
    fake_nm.set_connectivity(connectivity, fake_nm.NONE)
    home = run.base / "home"
    legacy = home / ".config/omarchy/weather-location.local.json"
    legacy.parent.mkdir(parents=True, exist_ok=True)
    legacy.write_text('{"name":"Legacy Town","latitude":69.65,"longitude":18.96}\n')
    shell_json = home / ".config/omarchy/shell.json"
    shell_json_bytes = b'{"version":1,"plugins":[{"id":"foamy.weather","units":"imperial","language":"nb"}]}\n'
    shell_json.write_bytes(shell_json_bytes)
    with tempfile.TemporaryDirectory(prefix="foamy-weather-runtime-") as scratch:
        certs = fakenet.make_certs(Path(scratch) / "tls")
        with fakenet.Server(certs) as server:
            run.env = fakenet.network_env(run.env, server.port, certs["ca"])
            # The fake goes on the bus before qs: Quickshell looks for
            # NetworkManager only once, at start.
            run.start_buses()
            with fake_nm.start(run.system_bus_address, connectivity):
                run.run(timeout=60)
            requests = server.paths()
    if requests:
        run.ok = False
        print(f"{run.host_name}: requests went out while offline: {requests}")
    checks = [line.split("FOAMY OK ", 1)[1] for line in run.log.splitlines() if "FOAMY OK " in line]
    state = home / ".local/state/omarchy/settings/foamy-weather-location.json"
    if not legacy.is_file() or not state.is_file() or (state.stat().st_mode & 0o777) != 0o600:
        run.ok = False
        print(f"{run.host_name}: the legacy location was not copied to an owner-only state file")
    # The service entry reads shell.json and never writes it (only the bar saves).
    if shell_json.read_bytes() != shell_json_bytes:
        run.ok = False
        print(f"{run.host_name}: shell.json was rewritten: {shell_json.read_text()!r}")
    # NUL-separated, four fields per call: -g, the glyph, the title, the body.
    argv_file = run.out / "notify.argv"
    fields = argv_file.read_text().split("\0")[:-1] if argv_file.exists() else []
    calls = [fields[i : i + 4] for i in range(0, len(fields), 4)]
    for problem in notification_problems(calls, fields):
        run.ok = False
        print(f"{run.host_name}: {problem}")
    if run.ok:
        print(f"{run.host_name}: {len(checks)} checks passed")
        run.cleanup()
        sys.exit(0)
    print(f"{run.host_name}: FAILED (log {run.base}/qs.log)")
    print("\n".join(run.failures() or run.log.splitlines()[-30:]))
    sys.exit(1)


if __name__ == "__main__":
    main()
