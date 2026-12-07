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

function smoothstep(edge0, edge1, value) {
  var t = bounded((value - edge0) / (edge1 - edge0), 0, 0, 1)
  return t * t * (3 - 2 * t)
}

// Coordinates of the displayed report while a location change is still loading,
// falling back to the configured location once current or when unset.
function reportLocation(report, fallback) {
  if (report && typeof report.query === "string") {
    var parts = report.query.split(",")
    if (parts.length === 2) {
      var lat = Number(parts[0])
      var lon = Number(parts[1])
      if (parts[0].trim() !== "" && parts[1].trim() !== ""
          && isFinite(lat) && Math.abs(lat) <= 90 && isFinite(lon) && Math.abs(lon) <= 180) {
        return { latitude: lat, longitude: lon }
      }
    }
  }
  return fallback || null
}

function controllerLocation(controller) {
  return reportLocation(controller && controller.report, controller && controller.configuredLocationState)
}

function controllerConditions(current, controller, location) {
  return conditions(current, controller && controller.now, location)
}

function conditions(current, now, location) {
  var symbol = current ? String(current.symbol || "") : ""
  var code = symbol.replace(/_(day|night|polartwilight)$/, "")
  // MET retains these two misspellings in its public Locationforecast contract.
  code = code.replace(/^lights(sleet|snow)showersandthunder$/, "light$1showersandthunder")
  var known = /^(clearsky|fair|partlycloudy|cloudy|fog)$/.test(code)
    || /^(light|heavy)?(rain|sleet|snow)(showers)?(andthunder)?$/.test(code)
  var rain = code.indexOf("rain") !== -1
  var snow = code.indexOf("snow") !== -1
  var sleet = code.indexOf("sleet") !== -1
  var thunder = code.indexOf("thunder") !== -1
  var wet = rain || snow || sleet
  var cover = code === "clearsky" ? 0 : code === "fair" ? 0.22
    : code === "partlycloudy" ? 0.5 : 0.92
  cover = bounded(current && current.cloudCover, cover * 100, 0, 100) / 100
  // Keep the visual consistent with the displayed forecast symbol at period boundaries.
  if (code === "clearsky") cover = Math.min(cover, 0.08)
  if (wet || code === "cloudy" || code === "fog") cover = Math.max(cover, 0.75)
  var intensity = code.indexOf("heavy") === 0 ? 0.85 : code.indexOf("light") === 0 ? 0.2 : 0.5
  var amount = bounded(current && current.precipitationOneHour, -1, 0, 100)
  if (wet && amount > 0) intensity = Math.max(0.12, Math.min(1, Math.sqrt(amount / 10)))
  var hasCoords = location
    && typeof location.latitude === "number" && isFinite(location.latitude) && Math.abs(location.latitude) <= 90
    && typeof location.longitude === "number" && isFinite(location.longitude) && Math.abs(location.longitude) <= 180
  var sun = { elevation: symbol.endsWith("_night") ? -0.5 : symbol.endsWith("_polartwilight") ? -0.06 : 0.6, azimuth: Math.PI }
  if (now instanceof Date && isFinite(now.getTime()) && hasCoords) {
    sun = solarPosition(now, location.latitude, location.longitude)
    // Keep day/night sky consistent with MET's 1-hour symbol around sunrise and sunset.
    if (symbol.endsWith("_night")) sun = { elevation: Math.min(sun.elevation, -0.22), azimuth: sun.azimuth }
    else if (symbol.endsWith("_day")) sun = { elevation: Math.max(sun.elevation, 0.03), azimuth: sun.azimuth }
  }
  var available = !!current && known
  var haze = code === "fog" ? 0.92 : wet ? 0.3 : 0.06
  // Aurora Borealis / Australis: emerges from polar twilight into night where
  // clouds and fog leave the upper sky open, strongest toward auroral latitudes.
  var darkness = smoothstep(0.01, -0.13, sun.elevation)
  var clearSky = (1 - smoothstep(0.18, 0.85, cover)) * (1 - smoothstep(0.30, 0.85, haze))
  var absLat = hasCoords ? Math.abs(location.latitude) : 60
  var geomagnetic = 0.35 + 0.65 * smoothstep(40, 68, absLat)
  return {
    available: available,
    cover: cover,
    rain: rain ? intensity : sleet ? intensity * 0.55 : 0,
    snow: snow ? intensity : sleet ? intensity * 0.45 : 0,
    thunder: thunder ? 1 : 0,
    wind: bounded(current && current.windSpeed, 2, 0, 30) / 30,
    haze: haze,
    aurora: available ? darkness * clearSky * geomagnetic : 0,
    sunElevation: sun.elevation,
    sunAzimuth: sun.azimuth
  }
}

// Cloud drift per second for `wind` (0..1, conditions().wind). Follows the
// wind with a light-breeze floor so calm weather still visibly moves.
function drift(wind) {
  var w = bounded(wind, 0, 0, 1)
  return { offset: Math.max(0.03, 0.006 + w * 0.22) }
}

// How bright the drawn sky is, 0 (night) … 1 (overcast, fog or snow by
// day), for surfaces that keep text readable over it. Daylight follows the
// sun's elevation; cloud, haze and snow whiten it.
function brightness(c) {
  if (!c || !c.available) return 0
  var t = Math.max(0, Math.min(1, (bounded(c.sunElevation, 0, -2, 2) + 0.12) / 0.32))
  var day = t * t * (3 - 2 * t)
  var white = Math.max(c.cover || 0, c.haze || 0, c.snow || 0)
  return day * (0.55 + 0.45 * white)
}

// How much the sky competes with text on the readings strip, 0 … 1: a dark
// theme's light text competes with bright daylight skies; a light theme's dark
// text competes most when the unlifted scene is dark.
function glare(skyBrightness, lightTheme) {
  var b = bounded(skyBrightness, 0, 0, 1)
  return lightTheme ? 1 - 0.3 * b : b
}

if (typeof module !== "undefined") {
  module.exports = {
    conditions: conditions,
    controllerConditions: controllerConditions,
    controllerLocation: controllerLocation,
    solarPosition: solarPosition,
    reportLocation: reportLocation,
    drift: drift,
    brightness: brightness,
    glare: glare
  }
}
