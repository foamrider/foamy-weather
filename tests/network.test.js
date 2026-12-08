const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const test = require("node:test");

const service = fs.readFileSync(path.join(__dirname, "../WeatherService.qml"), "utf8");
const Model = require("../Model.js");
const FoamyNative = require("../kit/node-loader.cjs").load("FoamyNative");
function controller(values, functions) {
  const qml = service;
  const context = vm.createContext(values);
  context.root = context;
  context.forecastProcess = context.weatherProc;
  // Exercise the controller's production functions with observable process/timer boundaries.
  for (const name of functions) {
    const declaration = "function " + name + "(";
    const property = "property var " + name + ": function (";
    const start = qml.includes(declaration) ? qml.indexOf(declaration) : qml.indexOf(property);
    assert.ok(start >= 0, "Missing controller function: " + name);
    let end = qml.indexOf("{", start) + 1;
    let depth = 1;
    while (depth && end < qml.length) {
      if (qml[end] === "{") depth++;
      if (qml[end] === "}") depth--;
      end++;
    }
    vm.runInContext(qml.slice(start, end).replace(property, declaration), context);
  }
  return context;
}
function timer() {
  return { running: false, interval: 0, starts: 0,
    restart() { this.running = true; this.starts++; },
    stop() { this.running = false; } };
}

function fixture() {
  let wallMs = Date.parse("2026-12-15T22:00:00Z");
  return controller({ networkReady: false, loading: false, retries: 0, retryTimer: timer(), locationRetryTimer: timer(), auroraExpiryTimer: timer(),
    Qt: { callLater: fn => fn() },
    get wallMsValue() { return wallMs; }, set wallMsValue(v) { wallMs = v; },
    wallClock() { return wallMs; },
    now: new Date(wallMs), nextAuroraAutoMs: 0, auroraProcStartedMs: 0, auroraLastReplyStale: false, aurora: null,
    report: {cached:true}, hasCoordinates:true, configuredLocationState:{latitude:12,longitude:34},
    weatherProc:{running:false}, locationProc:{running:false}, auroraProc:{running:false},
    auroraWanted:false, skyLocation:{latitude:69.65,longitude:18.96}, auroraGeneration:0,
    auroraProcGeneration:0, auroraProcLocation:null, auroraProcInput:"", auroraInFlight:false, auroraRestart:false,
    pluginDir:"/fixture", helperUnavailable:false, FoamyNative, requestUserAgent:"", preferencesReady:true,
    automaticLocation:true, weatherGeneration:0, locationGeneration:0, coordinateQuery:"12,34",
    configuredLocation:"Example", errorMessage:"", errorValues:[], dynamicLocationError:"", dynamicLocationErrorValues:[], Model,
  }, ["forecastCommand", "auroraCommand", "currentMs", "clearAurora", "expireAurora", "tickClock", "handleSkyQueryChanged", "completeAuroraProc", "helperExited",
      "refresh", "refreshForecast", "refreshAurora", "finishAurora", "resolveLocation", "scheduleRetry", "setError", "finishWeather"]);
}
test("offline refresh preserves cached weather and starts no remote helper", () => {
  const c = fixture(); c.refresh(true); c.resolveLocation(true);
  assert.equal(c.weatherProc.running, false); assert.equal(c.locationProc.running, false);
  assert.equal(c.report.cached, true);
});
test("forecast and location requests resume after readiness and do not overlap themselves", () => {
  const c = fixture(); c.networkReady = true; c.refresh(true); c.resolveLocation(true);
  assert.equal(c.weatherProc.running, true); assert.equal(c.locationProc.running, true);
  const command = c.weatherProc.command; c.refresh(true);
  assert.equal(c.weatherProc.command, command);
  assert.deepEqual(Array.from(command), Array.from(FoamyNative.command("/fixture", "foamy-weather-helper", ["fetch", "--force"])));
  assert.deepEqual(Array.from(c.locationProc.command).slice(-2), ["resolve-location", "--force"]);
  assert.equal(c.weatherProc.requestInput, "12\n34\n");
  assert.equal(c.weatherProc.stdinEnabled, true);
  assert.equal(c.auroraProc.running, false, "aurora stays idle without open night sky demand");
  c.auroraWanted = true; c.requestUserAgent = "contact@example.test";
  assert.deepEqual(Array.from(c.forecastCommand(false)).slice(0, 2), ["env", "MET_WEATHER_USER_AGENT=contact@example.test"]);
  c.refresh(true);
  assert.equal(c.auroraProc.running, true);
  assert.deepEqual(Array.from(c.auroraProc.command), Array.from(FoamyNative.command("/fixture", "foamy-weather-helper", ["aurora", "--force"])),
    "NOAA never receives a custom MET/OpenStreetMap requestUserAgent");
  assert.equal(c.auroraProcInput, "69.65\n18.96\n");
});
test("aurora cancels and restarts on skyQuery change, clears on non-zero exit, bounds 15m failure retries, and expires", () => {
  const c = fixture();
  c.networkReady = true;
  c.auroraWanted = true;
  c.refreshAurora(false);
  assert.equal(c.auroraProc.running, true);
  assert.equal(c.auroraProcGeneration, 0);
  // Location changes while the first request is in flight: cancel, drop stale output, and restart for the new city.
  c.skyLocation = { latitude: 60.39, longitude: 5.32 };
  c.handleSkyQueryChanged();
  assert.equal(c.auroraGeneration, 1);
  assert.equal(c.auroraProc.running, false);
  c.completeAuroraProc(0, '{"aurora":{"probability":40,"overhead":40,"horizon":0,"ttlSeconds":7200},"stale":false}');
  assert.equal(c.aurora, null, "stale generation aurora reply is dropped");
  assert.equal(c.auroraProc.running, true, "auroraRestart starts the queued request for the new location");
  assert.equal(c.auroraProcGeneration, 1);
  assert.equal(c.auroraProcInput, "60.39\n5.32\n");

  // Active request succeeds 4 seconds after the last minute tick: stamps exact completion time and starts expiry timer.
  c.wallMsValue += 4000;
  c.auroraProc.running = false;
  c.completeAuroraProc(0, '{"aurora":{"probability":22.5,"overhead":10,"horizon":22.5,"ttlSeconds":3600},"stale":false}');
  assert.deepEqual({ ...c.aurora }, {
    probability: 22.5,
    fetchedAt: c.wallMsValue,
    validUntil: c.wallMsValue + 3600 * 1000,
    latitude: 60.39,
    longitude: 5.32
  });
  assert.equal(c.auroraExpiryTimer.running, true);
  assert.equal(c.auroraExpiryTimer.interval, 3600 * 1000);
  assert.equal(c.nextAuroraAutoMs, 0);

  // Stale fallback reply (`stale: true`) keeps the reading displayed AND enforces the 15-minute cooldown from attempt start.
  const attemptStart = c.wallMsValue;
  c.refreshAurora(false);
  assert.equal(c.auroraProc.running, true);
  c.wallMsValue += 5000;
  c.auroraProc.running = false;
  c.completeAuroraProc(0, '{"aurora":{"probability":19,"overhead":19,"horizon":0,"ttlSeconds":1800},"stale":true}');
  assert.equal(c.aurora.probability, 19, "stale fallback reading stays displayed");
  c.refreshAurora(false);
  assert.equal(c.auroraProc.running, false, "stale fallback enforces 15-minute cooldown across popup reopens");
  // When the popup stays open until the 15-minute auroraTimer tick (`attemptStart + 15m`), retry runs on schedule.
  c.wallMsValue = attemptStart + 15 * 60 * 1000;
  c.refreshAurora(false);
  assert.equal(c.auroraProc.running, true, "open popup 15-minute timer tick fires without slipping to 30 minutes");

  // Non-zero exit clears the previous reading and enforces the 15-minute automatic cooldown.
  c.auroraProc.running = false;
  c.completeAuroraProc(1, "");
  assert.equal(c.aurora, null, "non-zero helper exit clears previous aurora reading");
  assert.equal(c.auroraExpiryTimer.running, false);
  c.refreshAurora(false);
  assert.equal(c.auroraProc.running, false, "failed automatic attempt enforces 15-minute cooldown across popup reopens");
  c.refreshAurora(true);
  assert.equal(c.auroraProc.running, true, "manual forced refresh bypasses the automatic cooldown");
  c.auroraProc.running = false;
  c.completeAuroraProc(0, '{"aurora":{"probability":18,"overhead":18,"horizon":0,"ttlSeconds":10},"stale":false}');
  assert.ok(c.aurora !== null);
  c.wallMsValue += 10000;
  c.expireAurora();
  assert.equal(c.aurora, null, "auroraExpiryTimer expires reading at the exact deadline");
});
test("forecast retry bursts are bounded with increasing delays", () => {
  const c = fixture(); c.networkReady = true;
  for (const interval of [2500,5000,10000]) {c.scheduleRetry();assert.equal(c.retryTimer.interval,interval);}
  c.scheduleRetry(); assert.equal(c.retryTimer.starts,3);
  c.retries=0;c.networkReady=false;c.scheduleRetry();assert.equal(c.retryTimer.starts,3);
});

// Through the real service and helper instead (tests/fetch-runtime.py): a
// place change during a running fetch (the stopped fetch is never shown, no
// error, no retry), a failed fetch (the report stays, the error shows, the
// retry forces), and the coordinates on stdin, never in the helper's argv
// (also search-runtime.py for the query).
test("a missing helper (exit 127) is reported once and nothing retries", () => {
  const c = controller({ networkReady: true, loading: true, retries: 0, retryTimer: timer(), locationRetryTimer: timer(), auroraExpiryTimer: timer(),
    wallClock: () => Date.now(), auroraProcStartedMs: 0, auroraLastReplyStale: false,
    helperUnavailable: false, FoamyNative, errorMessage: "", errorValues: [], dynamicLocationError: "",
    dynamicLocationErrorValues: [], weatherProc: { running: false }, hasCoordinates: true, automaticLocation: true,
    now: new Date("2026-12-15T22:00:00Z"), nextAuroraAutoMs: 0, aurora: null,
    locationProc: { running: false }, auroraProc: { running: false }, auroraWanted: false, skyLocation: null,
    configuredLocationState: { latitude: 12, longitude: 34 }, pluginDir: "/fixture",
    requestUserAgent: "", weatherGeneration: 0, locationGeneration: 0, Model },
    ["helperExited", "currentMs", "clearAurora", "setError", "refresh", "refreshForecast", "refreshAurora", "resolveLocation", "finishWeather", "scheduleRetry"]);
  assert.equal(c.helperExited(1), false);
  assert.equal(c.helperUnavailable, false);
  c.finishWeather("", 0, "12,34", "");
  assert.equal(c.retryTimer.running, true);
  assert.equal(c.helperExited(127), true);
  assert.equal(c.retryTimer.running, false);
  assert.equal(c.errorMessage, FoamyNative.UNAVAILABLE_TEXT);
  assert.equal(c.dynamicLocationError, FoamyNative.UNAVAILABLE_TEXT);
  c.refresh(true); c.resolveLocation(true);
  assert.equal(c.weatherProc.running, false); assert.equal(c.locationProc.running, false);
  c.finishWeather("", 0, "12,34", "");
  assert.equal(c.retryTimer.running, false);
  assert.equal(c.errorMessage, FoamyNative.UNAVAILABLE_TEXT);
});
