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

function auroraProbability(aurora, location, hasCoords) {
  if (!aurora || typeof aurora !== "object" || aurora.available === false) return 0
  if (typeof aurora.latitude === "number" || typeof aurora.longitude === "number") {
    if (!hasCoords
        || typeof aurora.latitude !== "number" || !isFinite(aurora.latitude)
        || typeof aurora.longitude !== "number" || !isFinite(aurora.longitude)
        || Math.abs(aurora.latitude - location.latitude) > 0.05
        || Math.abs(aurora.longitude - location.longitude) > 0.05) {
      return 0
    }
  }
  return bounded(aurora.probability, 0, 0, 100)
}

function conditions(current, now, location, aurora) {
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
  // Keep cloud cover strictly aligned with the displayed forecast symbol so a
  // fair sky never turns overcast and a cloudy or wet sky never exposes sun/stars.
  if (code === "clearsky") cover = Math.min(cover, 0.08)
  else if (code === "fair") cover = Math.max(0.12, Math.min(0.32, cover))
  else if (code === "partlycloudy") cover = Math.max(0.35, Math.min(0.65, cover))
  else if (wet || code === "cloudy" || code === "fog") cover = Math.max(cover, 0.82)
  var heavy = code.indexOf("heavy") === 0
  var lightWeight = code.indexOf("light") === 0
  var intensity = heavy ? 0.85 : lightWeight ? 0.2 : 0.5
  var amount = bounded(current && current.precipitationOneHour, -1, 0, 100)
  if (wet && amount > 0) {
    var minIntensity = heavy ? 0.72 : lightWeight ? 0.12 : 0.35
    var maxIntensity = lightWeight ? 0.42 : 1
    intensity = Math.max(minIntensity, Math.min(maxIntensity, Math.sqrt(amount / 10)))
  }
  var hasCoords = location
    && typeof location.latitude === "number" && isFinite(location.latitude) && Math.abs(location.latitude) <= 90
    && typeof location.longitude === "number" && isFinite(location.longitude) && Math.abs(location.longitude) <= 180
  var sunElevation = symbol.endsWith("_night") ? -0.5 : symbol.endsWith("_polartwilight") ? -0.06 : 0.6
  if (now instanceof Date && isFinite(now.getTime()) && hasCoords) {
    sunElevation = solarPosition(now, location.latitude, location.longitude).elevation
    // Keep day/night sky consistent with MET's 1-hour symbol around sunrise and sunset.
    if (symbol.endsWith("_night")) sunElevation = Math.min(sunElevation, -0.22)
    else if (symbol.endsWith("_day")) sunElevation = Math.max(sunElevation, 0.03)
  }
  var available = !!current && known
  var haze = code === "fog" ? 0.92 : wet ? 0.3 : 0.06
  var baseWind = bounded(current && current.windSpeed, 2, 0, 30)
  var gust = bounded(current && current.windGust, baseWind, baseWind, 45)
  var windDeg = current && typeof current.windDirection === "number" && isFinite(current.windDirection)
    ? current.windDirection : null
  // Horizontal flow from meteorological wind_from_direction: Easterly (90°)
  // blows right-to-left (-1), Westerly (270°) left-to-right (+1), N/S vertical (0).
  var rawDir = windDeg === null ? 1 : -Math.sin(windDeg * Math.PI / 180)
  var windDirection = Math.abs(rawDir) < 1e-6 ? 0 : Math.max(-1, Math.min(1, rawDir))
  // Aurora Borealis / Australis: requires astronomical/nautical darkness,
  // open sky (not hidden by clouds or fog), and live NOAA OVATION Prime
  // geomagnetic activity (`aurora.probability` >= 3% overhead or on the
  // poleward viewing horizon). Quiet or unknown space weather renders 0.
  var darkness = smoothstep(0.01, -0.13, sunElevation)
  var clearSky = (1 - smoothstep(0.18, 0.78, cover)) * (1 - smoothstep(0.30, 0.85, haze))
  var ovation = auroraProbability(aurora, location, hasCoords)
  var geomagnetic = ovation >= 3 ? smoothstep(3, 35, ovation) : 0
  return {
    available: available,
    cover: cover,
    rain: rain ? intensity : sleet ? intensity * 0.55 : 0,
    snow: snow ? intensity : sleet ? intensity * 0.45 : 0,
    thunder: thunder ? 1 : 0,
    wind: Math.min(30, baseWind * 0.75 + gust * 0.25) / 30,
    windDirection: windDirection,
    haze: haze,
    aurora: available ? darkness * clearSky * geomagnetic : 0,
    sunElevation: sunElevation
  }
}

// Whether an open sky view at `(current, now, location)` is dark and clear
// enough at a high enough latitude (`>= 35°`) that live OVATION space weather
// could produce visible aurora. Gates helper calls so daytime, overcast, low
// latitude, and closed popups send zero space-weather requests.
function auroraCandidate(current, now, location) {
  if (!location || typeof location.latitude !== "number" || !isFinite(location.latitude)
      || Math.abs(location.latitude) < 35
      || typeof location.longitude !== "number" || !isFinite(location.longitude)
      || Math.abs(location.longitude) > 180) {
    return false
  }
  var c = conditions(current, now, location, { probability: 100 })
  return c.available && c.aurora > 0.005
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
    auroraCandidate: auroraCandidate,
    solarPosition: solarPosition,
    reportLocation: reportLocation,
    drift: drift,
    brightness: brightness,
    glare: glare
  }
}
