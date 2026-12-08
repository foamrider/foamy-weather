// Solar calculation adapted from Atmosphere sun.ts; see LICENSE-ATMOSPHERE.
function solarPosition(now, latitude, longitude) {
  var rad = Math.PI / 180
  var d = now.getTime() / 86400000 - 0.5 + 2440588 - 2451545
  var m = rad * (357.5291 + 0.98560028 * d)
  var c = rad * (1.9148 * Math.sin(m) + 0.02 * Math.sin(2 * m) + 0.0003 * Math.sin(3 * m))
  var l = m + c + rad * 102.9372 + Math.PI
  var obliquity = 23.4397 * rad
  var dec = Math.asin(Math.sin(obliquity) * Math.sin(l))
  var ra = Math.atan2(Math.sin(l) * Math.cos(obliquity), Math.cos(l))
  var phi = rad * latitude
  var h = rad * (280.16 + 360.9856235 * d + longitude) - ra
  return {
    elevation: Math.asin(Math.sin(phi) * Math.sin(dec) + Math.cos(phi) * Math.cos(dec) * Math.cos(h)),
    azimuth: Math.atan2(Math.sin(h), Math.cos(h) * Math.sin(phi) - Math.tan(dec) * Math.cos(phi)) + Math.PI
  }
}

function bounded(value, fallback, minimum, maximum) {
  return typeof value === "number" && isFinite(value)
    ? Math.max(minimum, Math.min(maximum, value)) : fallback
}

function cloudCover(code, wet, measured) {
  var cover = code === "clearsky" ? 0 : code === "fair" ? 0.22
    : code === "partlycloudy" ? 0.5 : 0.92
  cover = bounded(measured, cover * 100, 0, 100) / 100
  // Keep the visual consistent with the displayed forecast symbol at period boundaries.
  if (code === "clearsky") cover = Math.min(cover, 0.08)
  if (wet || code === "cloudy" || code === "fog") cover = Math.max(cover, 0.75)
  return cover
}

function precipitationIntensity(code, wet, measured) {
  var intensity = code.indexOf("heavy") === 0 ? 0.85 : code.indexOf("light") === 0 ? 0.2 : 0.5
  var amount = bounded(measured, -1, 0, 100)
  if (wet && amount > 0) intensity = Math.max(0.12, Math.min(1, Math.sqrt(amount / 10)))
  return intensity
}

function sceneSunPosition(symbol, now, location) {
  var sun = { elevation: symbol.endsWith("_night") ? -0.5 : symbol.endsWith("_polartwilight") ? -0.06 : 0.6, azimuth: Math.PI }
  if (now instanceof Date && isFinite(now.getTime()) && location
      && typeof location.latitude === "number" && isFinite(location.latitude) && Math.abs(location.latitude) <= 90
      && typeof location.longitude === "number" && isFinite(location.longitude) && Math.abs(location.longitude) <= 180) {
    sun = solarPosition(now, location.latitude, location.longitude)
  }
  return sun
}

function symbolConditions(symbol) {
  var code = symbol.replace(/_(day|night|polartwilight)$/, "")
  // MET retains these two misspellings in its public Locationforecast contract.
  code = code.replace(/^lights(sleet|snow)showersandthunder$/, "light$1showersandthunder")
  var known = /^(clearsky|fair|partlycloudy|cloudy|fog)$/.test(code)
    || /^(light|heavy)?(rain|sleet|snow)(showers)?(andthunder)?$/.test(code)
  var rain = code.indexOf("rain") !== -1
  var snow = code.indexOf("snow") !== -1
  var sleet = code.indexOf("sleet") !== -1
  var thunder = code.indexOf("thunder") !== -1
  return { code: code, known: known, rain: rain, snow: snow, sleet: sleet, thunder: thunder, wet: rain || snow || sleet }
}

function conditions(current, now, location) {
  var symbol = current ? String(current.symbol || "") : ""
  var weather = symbolConditions(symbol)
  var cover = cloudCover(weather.code, weather.wet, current && current.cloudCover)
  var intensity = precipitationIntensity(weather.code, weather.wet, current && current.precipitationOneHour)
  var sun = sceneSunPosition(symbol, now, location)
  return {
    available: !!current && weather.known,
    cover: cover,
    rain: weather.rain ? intensity : weather.sleet ? intensity * 0.55 : 0,
    snow: weather.snow ? intensity : weather.sleet ? intensity * 0.45 : 0,
    thunder: weather.thunder ? 0.25 : 0,
    wind: bounded(current && current.windSpeed, 2, 0, 30) / 30,
    haze: weather.code === "fog" ? 0.92 : weather.wet ? 0.3 : 0.06,
    high: [cover * 0.12, 0, 0],
    mid: [weather.wet ? cover * 0.2 : 0, 0, weather.wet ? cover * 0.72 : 0],
    low: [weather.code === "fog" ? 0.8 : 0, weather.wet ? 0 : cover * 0.65, weather.wet ? 0 : cover * 0.55, weather.thunder ? 0.55 : 0],
    sunElevation: sun.elevation,
    sunAzimuth: sun.azimuth
  }
}

// Sky drift per second for `wind` (0..1, conditions().wind): the cloud
// layers' offset and the clouds' evolution. Both follow the wind, with a floor
// (about a light breeze) so calm weather and fog still visibly move; strong
// wind keeps its old pace.
function drift(wind) {
  var w = bounded(wind, 0, 0, 1)
  return { offset: Math.max(0.03, 0.006 + w * 0.22), evolution: Math.max(0.12, 0.07 + w * 0.09) }
}

// How bright the drawn sky is, 0 (night) … 1 (overcast, fog or snow by
// day), for the veil and surfaces that keep text readable over it. Daylight
// follows the sun's elevation; a clear day sky is a mid blue, cloud, haze
// and snow whiten it.
function brightness(c) {
  if (!c || !c.available) return 0
  var t = Math.max(0, Math.min(1, (bounded(c.sunElevation, 0, -2, 2) + 0.12) / 0.32))
  var day = t * t * (3 - 2 * t)
  var white = Math.max(c.cover || 0, c.haze || 0, c.snow || 0)
  return day * (0.55 + 0.45 * white)
}

// How much the sky competes with the text, 0 … 1: a dark theme's light text
// against bright skies; a light theme's dark text against nearly every sky
// (even fog, snow and overcast are drawn mid grey), most at night.
function glare(skyBrightness, lightTheme) {
  var b = bounded(skyBrightness, 0, 0, 1)
  return lightTheme ? 1 - 0.3 * b : b
}

if (typeof module !== "undefined") module.exports = { conditions: conditions, solarPosition: solarPosition, drift: drift, brightness: brightness, glare: glare }
