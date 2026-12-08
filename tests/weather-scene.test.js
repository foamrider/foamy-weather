const precipitationSymbols = require("./precipitation-symbols.cjs")
const assert = require("node:assert/strict")
const { inspect } = require("node:util")
const Scene = require("../WeatherScene.js")
const noon = new Date("2026-09-24T10:00:00Z")
const midnight = new Date("2026-12-15T23:00:00Z")
const location = { latitude: 51.48, longitude: 0 }
const tromso = { latitude: 69.65, longitude: 18.96 }
const bergen = { latitude: 60.39, longitude: 5.32 }
const scene = symbol => Scene.conditions({ symbol }, noon, location)

for (const symbol of ["clearsky_day", "fair_night", "partlycloudy_polartwilight", "cloudy", "fog"]) {
  assert.equal(scene(symbol).available, true)
  assert.equal(scene(symbol).rain, 0)
  assert.equal(scene(symbol).snow, 0)
  assert.equal(scene(symbol).thunder, 0)
}
for (const { symbol, precipitation, thunder } of precipitationSymbols()) {
  const result = scene(symbol)
  assert.equal(result.available, true, symbol)
  assert.equal(result.rain > 0, precipitation !== "snow", symbol)
  assert.equal(result.snow > 0, precipitation !== "rain", symbol)
  assert.equal(result.thunder, thunder !== "" ? 1 : 0, symbol)
  assert.ok(result.cover >= 0.75, symbol)
}
assert.ok(scene("heavyrain").rain > scene("lightrain").rain)
// MET keeps these two misspellings in its public codes; both must draw the
// sky of the correctly spelled code.
for (const code of ["lightssleetshowersandthunder", "lightssnowshowersandthunder"]) {
  for (const suffix of ["", "_day", "_night", "_polartwilight"]) {
    assert.equal(scene(code + suffix).available, true, code + suffix)
    assert.deepEqual(scene(code + suffix), scene(code.replace("lights", "light") + suffix), code + suffix)
  }
}
assert.ok(scene("fog").haze > scene("clearsky_day").haze)
assert.equal(Scene.conditions(null, noon, location).available, false)
assert.equal(scene("unrecognized").available, false)
assert.equal(Scene.conditions({ symbol: "rain", precipitation: 30 }, noon, location).rain, 0.5,
  "Do not treat a multi-hour precipitation sum as an hourly rate")
// Every value goes to the sky shader as a uniform, where NaN or an out of
// range value draws garbage: any current point gives bounded inputs.
const hostile = [NaN, Infinity, -Infinity, -50, 1e9, "80", null]
const points = [null, { symbol: 42 }, { symbol: {} }, { symbol: "x".repeat(100000) }]
for (const value of hostile) {
  points.push({ symbol: "rain", windSpeed: value }, { symbol: "rain", windGust: value },
    { symbol: "rain", windDirection: value }, { symbol: "cloudy", cloudCover: value },
    { symbol: "rain", precipitationOneHour: value })
}
const places = { "a place": [noon, location], "a polar night": [midnight, tromso],
  "latitude 91": [noon, { latitude: 91, longitude: 0 }],
  "text coordinates": [noon, { latitude: "59", longitude: "10" }], "an invalid date": [new Date(NaN), location] }
const auroras = [null, undefined, { probability: 0 }, { probability: 35 }, { probability: NaN }, { probability: 500, latitude: "bad" }]
const unit = (value, name) => assert.ok(Number.isFinite(value) && value >= 0 && value <= 1, name + " = " + value)
for (const point of points) {
  for (const [placeName, [when, place]] of Object.entries(places)) {
    for (const ovation of auroras) {
      const c = Scene.conditions(point, when, place, ovation)
      const name = inspect(point, { maxStringLength: 20, breakLength: Infinity }) + " with " + placeName
      for (const key of ["cover", "rain", "snow", "thunder", "wind", "haze", "aurora"]) unit(c[key], name + ": " + key)
      assert.ok(Number.isFinite(c.windDirection) && c.windDirection >= -1 && c.windDirection <= 1, name + ": windDirection")
      assert.ok(Number.isFinite(c.sunElevation) && !("sunAzimuth" in c), name + ": sun")
      const light = Scene.brightness(c)
      unit(light, name + ": brightness")
      unit(Scene.glare(light, false), name + ": dark theme glare")
      unit(Scene.glare(light, true), name + ": light theme glare")
      const pace = Scene.drift(c.wind)
      assert.ok(Number.isFinite(pace.offset) && pace.offset > 0, name + ": drift")
    }
  }
}
assert.equal(Scene.conditions({ symbol: "rain", precipitationOneHour: 100 }, noon, location).rain, 1)
assert.equal(Scene.conditions({ symbol: "clearsky_day", cloudCover: 100 }, noon, location).cover, 0.08)
assert.ok(Scene.conditions({ symbol: "fair_day", cloudCover: 98 }, noon, location).cover <= 0.32,
  "Mostly clear never turns overcast from boundary instant cloud cover")
assert.ok(Scene.conditions({ symbol: "partlycloudy_day", cloudCover: 0 }, noon, location).cover >= 0.35
  && Scene.conditions({ symbol: "partlycloudy_day", cloudCover: 100 }, noon, location).cover <= 0.65,
  "Partly cloudy keeps partial clouds and visible sun/stars")
assert.ok(Scene.conditions({ symbol: "cloudy", cloudCover: 10 }, midnight, tromso).cover >= 0.82
  && Scene.conditions({ symbol: "cloudy", cloudCover: 10 }, midnight, tromso).aurora === 0,
  "Cloudy forecast hides stars and aurora even when instant cloud cover lags")
assert.ok(Scene.conditions({ symbol: "heavyrain", precipitationOneHour: 1.2 }, noon, location).rain >= 0.72,
  "Heavy rain keeps heavy visual density on passing shower rates")
assert.ok(Scene.conditions({ symbol: "lightrain", precipitationOneHour: 3.0 }, noon, location).rain <= 0.42,
  "Light rain never escalates to a heavy downpour")
assert.equal(Scene.conditions({ symbol: "rain", windDirection: 90 }, noon, location).windDirection, -1,
  "Easterly wind blows right-to-left")
assert.equal(Scene.conditions({ symbol: "rain", windDirection: 270 }, noon, location).windDirection, 1,
  "Westerly wind blows left-to-right")
assert.equal(Scene.conditions({ symbol: "rain", windDirection: 0 }, noon, location).windDirection, 0,
  "Northerly wind has zero horizontal slant")
assert.equal(Scene.conditions({ symbol: "rain", windDirection: 180 }, noon, location).windDirection, 0,
  "Southerly wind has zero horizontal slant")
assert.ok(Scene.conditions({ symbol: "rain", windSpeed: 6, windGust: 18 }, noon, location).wind
  > Scene.conditions({ symbol: "rain", windSpeed: 6 }, noon, location).wind,
  "Steady gusts strengthen wind factor without exceeding [0, 1]")
assert.ok(Scene.solarPosition(noon, location.latitude, location.longitude).elevation > 0)
assert.ok(Scene.solarPosition(new Date("2026-09-24T22:00:00Z"), location.latitude, location.longitude).elevation < 0)
assert.ok(Scene.solarPosition(new Date("2026-06-21T22:00:00Z"), 78, 15).elevation > 0, "Polar summer remains daylight")
assert.ok(Scene.solarPosition(new Date("2026-12-21T10:00:00Z"), 78, 15).elevation < 0, "Polar winter remains dark")
assert.ok(Scene.conditions({ symbol: "clearsky_night" }, noon, null).sunElevation < 0)
assert.ok(Scene.conditions({ symbol: "fair_polartwilight" }, noon, { latitude: null, longitude: null }).sunElevation < 0)
// Period-boundary alignment: when MET's 1-hour symbol carries `_night` or `_day`
// around sunset or sunrise, sunElevation clamps to match the displayed symbol.
const sunsetNight = Scene.conditions({ symbol: "clearsky_night" }, noon, tromso, { probability: 36 })
assert.ok(sunsetNight.sunElevation <= -0.22 && sunsetNight.aurora > 0.9,
  "_night symbol with valid coordinates clamps into night sky: " + JSON.stringify(sunsetNight))
const sunriseDay = Scene.conditions({ symbol: "clearsky_day" }, midnight, tromso, { probability: 36 })
assert.ok(sunriseDay.sunElevation >= 0.03 && sunriseDay.aurora === 0,
  "_day symbol with valid coordinates clamps into daylight sky: " + JSON.stringify(sunriseDay))
// Retained report coordinates win while a new location is still loading.
assert.deepEqual(Scene.reportLocation({ query: "69.65,18.96" }, location), tromso)
for (const bad of [null, {}, { query: "" }, { query: "95,10" }, { query: "60,190" }, { query: "60," }, { query: "x,y" }]) {
  assert.equal(Scene.reportLocation(bad, location), location)
}
assert.equal(Scene.reportLocation(null, null), null)
// Aurora: requires darkness, open sky AND live NOAA OVATION Prime geomagnetic
// activity (>= 3%). Quiet nights (0–2%) or missing space weather draw 0 aurora.
const activeOvation = { probability: 36 }
const moderateOvation = { probability: 16 }
const quietOvation = { probability: 2 }
const tromsoStorm = Scene.conditions({ symbol: "clearsky_night" }, midnight, tromso, activeOvation)
const bergenModerate = Scene.conditions({ symbol: "clearsky_night" }, midnight, bergen, moderateOvation)
const bergenQuiet = Scene.conditions({ symbol: "clearsky_night" }, midnight, bergen, quietOvation)
const bergenUnloaded = Scene.conditions({ symbol: "clearsky_night" }, midnight, bergen, null)
const partlyNight = Scene.conditions({ symbol: "partlycloudy_night" }, midnight, tromso, activeOvation)
const polarNoon = Scene.conditions({ symbol: "clearsky_polartwilight" }, new Date("2026-12-21T11:00:00Z"), tromso, activeOvation)
assert.ok(tromsoStorm.aurora > 0.9, "active OVATION on clear Arctic night shows strong aurora: " + tromsoStorm.aurora)
assert.ok(bergenModerate.aurora > 0.25 && tromsoStorm.aurora > bergenModerate.aurora,
  "aurora scales smoothly with OVATION probability")
assert.equal(bergenQuiet.aurora, 0, "quiet clear winter night (OVATION < 3%) draws zero false aurora")
assert.equal(bergenUnloaded.aurora, 0, "missing OVATION data draws zero false aurora")
assert.equal(Scene.conditions({ symbol: "clearsky_night" }, midnight, bergen,
  { probability: 45, latitude: tromso.latitude, longitude: tromso.longitude }).aurora, 0,
  "OVATION reading for another city is never applied during a location change")
const stampedOvation = { probability: 36, fetchedAt: midnight.getTime(), validUntil: midnight.getTime() + 7200000 }
assert.ok(Scene.conditions({ symbol: "clearsky_night" }, new Date(midnight.getTime() + 3600000), tromso, stampedOvation).aurora > 0.9,
  "in-window OVATION reading displays normally")
assert.equal(Scene.conditions({ symbol: "clearsky_night" }, new Date(midnight.getTime() + 7201000), tromso, stampedOvation).aurora, 0,
  "OVATION reading expires past validUntil even while offline")
assert.equal(Scene.conditions({ symbol: "clearsky_night" }, new Date(midnight.getTime() + 86400000), tromso, stampedOvation).aurora, 0,
  "yesterday's OVATION reading never displays the following night")
assert.equal(Scene.conditions({ symbol: "clearsky_night" }, new Date(NaN), tromso, stampedOvation).aurora, 0,
  "time-bounded OVATION reading requires a valid clock")
assert.ok(polarNoon.aurora > 0.2, "polar winter twilight shows aurora when OVATION is active: " + polarNoon.aurora)
assert.ok(partlyNight.aurora > 0.2 && partlyNight.aurora < tromsoStorm.aurora,
  "partial night clouds dim aurora without hiding it: " + partlyNight.aurora)
assert.equal(Scene.conditions({ symbol: "clearsky_day" }, noon, tromso, activeOvation).aurora, 0, "daylight washes out aurora")
assert.equal(Scene.conditions({ symbol: "fog" }, midnight, tromso, activeOvation).aurora, 0, "dense fog hides aurora")
assert.equal(Scene.conditions({ symbol: "heavyrain" }, midnight, tromso, activeOvation).aurora, 0, "storm overcast hides aurora")
assert.equal(Scene.conditions({ symbol: "unrecognized" }, midnight, tromso, activeOvation).aurora, 0, "unknown weather draws no aurora")
assert.equal(Scene.auroraCandidate({ symbol: "clearsky_night" }, midnight, bergen), true)
assert.equal(Scene.auroraCandidate({ symbol: "clearsky_day" }, noon, bergen), false)
assert.equal(Scene.auroraCandidate({ symbol: "cloudy" }, midnight, bergen), false)
assert.equal(Scene.auroraCandidate({ symbol: "clearsky_night" }, midnight, { latitude: 25, longitude: 10 }), false)
// Drift: calm air and fog still move, and the pace never falls with the wind.
const calm = Scene.drift(0)
assert.ok(calm.offset >= 0.03, "calm weather drifts")
for (let w = 0; w < 1; w += 0.05) {
  assert.ok(Scene.drift(w + 0.05).offset >= Scene.drift(w).offset)
}
assert.deepEqual(Scene.drift(NaN), calm)
assert.deepEqual(Scene.drift(Scene.conditions({ symbol: "fog", windSpeed: 0.8 }, noon, location).wind), calm, "3 km/h fog drifts at the floor")
// Brightness: night 0, a clear day mid, overcast/fog/snow by day brightest.
const at = (symbol, when) => Scene.brightness(Scene.conditions({ symbol }, when, location))
assert.equal(at("cloudy", new Date("2026-09-24T23:00:00Z")), 0)
assert.ok(at("clearsky_day", noon) > 0.4 && at("clearsky_day", noon) < 0.7)
for (const symbol of ["cloudy", "fog", "heavysnow"]) assert.ok(at(symbol, noon) > 0.9, symbol)
assert.equal(Scene.brightness(Scene.conditions(null, noon, location)), 0)
// Glare: a dark theme's light text competes with bright skies only; a light
// theme's dark text with every sky, most at night.
assert.equal(Scene.glare(0, false), 0)
assert.equal(Scene.glare(1, false), 1)
assert.equal(Scene.glare(0, true), 1)
assert.ok(Scene.glare(1, true) >= 0.5)
assert.equal(Scene.glare(NaN, false), 0)
console.log("Weather scene tests passed (all MET precipitation variants, aurora visibility, boundary alignment, missing data, drift).")
