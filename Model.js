// The bundled helper, bin/<arch>/foamy-weather-helper (kit/FoamyNative.js).
var HELPER = "foamy-weather-helper"
// The helper's error key on a CPU without the instructions its HTTPS needs
// (foamy-helper's tls::UNSUPPORTED).
var HTTPS_UNSUPPORTED = "HTTPS isn't supported on this CPU (foamy helpers need AES, carry-less multiply, AVX2, BMI2 and ADX on x86-64, or the crypto extensions on ARMv8)"

function trimmed(value) {
  return String(value === undefined || value === null ? "" : value).replace(/^\s+|\s+$/g, "")
}

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value)
}

function storedCoordinate(value, bound) {
  if (typeof value === "string" && /^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(value.trim()))
    value = Number(value)
  return inRange(value, bound) ? value : null
}

function parseLocationFile(raw, previous) {
  var fallback = previous || { name: "", latitude: null, longitude: null }
  var data
  try {
    data = JSON.parse(raw)
  } catch (e) {
    return fallback
  }
  if (!isRecord(data)) return fallback
  var lat = data.latitude !== undefined ? data.latitude : data.lat
  var lon = data.longitude !== undefined ? data.longitude : data.lon
  var latitude = storedCoordinate(lat, 90)
  var longitude = storedCoordinate(lon, 180)
  var valid = latitude !== null && longitude !== null
  // An empty location clears the selection. An incomplete edit keeps it.
  if (!valid && previous && (lat != null || lon != null)) return previous
  return {
    name: typeof data.name === "string" ? trimmed(data.name)
      : (typeof data.label === "string" ? trimmed(data.label) : ""),
    latitude: valid ? latitude : null,
    longitude: valid ? longitude : null
  }
}

function parseResolvedLocation(raw) {
  var unset = { name: "", latitude: null, longitude: null, source: "", error: "", errorValues: [] }
  try {
    var data = JSON.parse(String(raw || ""))
    if (!data || typeof data !== "object") return unset

    var location = parseLocationFile(JSON.stringify(data))
    return {
      name: location.name,
      latitude: location.latitude,
      longitude: location.longitude,
      source: typeof data.source === "string" ? trimmed(data.source) : "",
      error: typeof data.error === "string" ? trimmed(data.error) : "",
      // %n values for the error key (a missing program's name, …).
      errorValues: Array.isArray(data.values) ? data.values.map(String) : []
    }
  } catch (e) {
    return unset
  }
}

// The search asks Open-Meteo for five places (count=5). Its reply is
// untrusted: keep at most that many, each with a string name and the numeric
// in-range coordinates `location --set` accepts, so every listed place can be
// saved.
var SEARCH_RESULTS = 5
var SEARCH_FAILED = "Could not search for a location"

function inRange(value, bound) {
  return typeof value === "number" && isFinite(value) && value >= -bound && value <= bound
}

function locationRequest(place) {
  return JSON.stringify({ name: place.name, latitude: place.latitude, longitude: place.longitude }) + "\n"
}

// Quickshell writes UTF-8 to stdin. Count bytes after JSON escaping,
// including the newline, against location --set's 64 KiB read limit.
function fitsLocationRequest(place) {
  var limit = 65536
  if (place.name.length >= limit) return false
  var name = place.name
  var bytes = locationRequest(place).length
  for (var i = 0; i < name.length && bytes <= limit; i++) {
    var code = name.charCodeAt(i)
    if (code >= 0xd800 && code <= 0xdbff) {
      var low = name.charCodeAt(++i)
      if (!(low >= 0xdc00 && low <= 0xdfff)) return false
      bytes += 2
    } else if (code >= 0xdc00 && code <= 0xdfff) return false
    else if (code >= 0x800) bytes += 2
    else if (code >= 0x80) bytes++
  }
  return bytes <= limit
}

function parseGeocodingReply(raw) {
  var failure = { error: SEARCH_FAILED }
  var data
  try {
    data = JSON.parse(raw)
  } catch (e) {
    return failure
  }
  if (!isRecord(data)) return failure
  if (data.error === HTTPS_UNSUPPORTED) return { error: HTTPS_UNSUPPORTED }
  if (data.error || (data.results !== undefined && !Array.isArray(data.results))) return failure
  // Open-Meteo omits results when there are no matches.
  var results = data.results || []
  var out = []
  for (var i = 0; i < results.length && out.length < SEARCH_RESULTS; i++) {
    var result = results[i]
    if (!result || typeof result !== "object" || typeof result.name !== "string" || !result.name
      || !inRange(result.latitude, 90) || !inRange(result.longitude, 180) || !fitsLocationRequest(result)) continue
    var region = [result.admin1, result.country].filter(function(part) {
      return typeof part === "string" && part !== ""
    }).join(", ")
    out.push({
      name: result.name,
      description: plainText(region, 256),
      latitude: result.latitude,
      longitude: result.longitude
    })
  }
  return { results: out }
}

function locationCommit(text, suggestions, selectedIndex) {
  var name = trimmed(text)
  if (name === "") return { name: "", latitude: null, longitude: null }

  var choices = suggestions || []
  var index = Math.max(0, Math.min(parseInt(selectedIndex, 10) || 0, choices.length - 1))
  return choices[index] || { name: name, latitude: null, longitude: null }
}

var INSTANT_VALUES = ["relative_humidity", "ultraviolet_index_clear_sky", "cloud_area_fraction", "wind_speed", "wind_speed_of_gust", "wind_from_direction"]
var PERIODS = ["next_1_hours", "next_6_hours", "next_12_hours"]

function optionalNumber(value) {
  return value == null || (typeof value === "number" && isFinite(value))
}

function validPeriod(period) {
  return period == null || (isRecord(period) && (period.summary == null || isRecord(period.summary))
    && (period.details == null || (isRecord(period.details) && optionalNumber(period.details.precipitation_amount))))
}

function validForecastEntry(row) {
  if (!row || typeof row.time !== "string" || !row.data || !row.data.instant) return false
  var details = row.data.instant.details
  // Rounding to tenths scales by ten, more than the Fahrenheit conversion's nine.
  if (!details || typeof details.air_temperature !== "number" || !isFinite(details.air_temperature * 10)) return false
  if (!INSTANT_VALUES.every(function(key) { return optionalNumber(details[key]) })
    || !PERIODS.every(function(key) { return validPeriod(row.data[key]) })) return false
  var time = row.time
  if (time.length > 40 || !/^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/.test(time)) return false
  var date = new Date(time.slice(0, 10) + "T00:00:00Z")
  return isFinite(Date.parse(time)) && isFinite(date.getTime()) && date.toISOString().slice(0, 10) === time.slice(0, 10)
}

function parseBundle(raw) {
  try {
    var bundle = typeof raw === "string" ? JSON.parse(raw) : raw
    if (!bundle || typeof bundle !== "object") return null
    var forecast = bundle.forecast
    var timeseries = forecast && forecast.properties ? forecast.properties.timeseries : null
    if (!forecast || forecast.type !== "Feature" || !Array.isArray(timeseries) || !timeseries.length || !timeseries.every(validForecastEntry)) return null
    if (bundle.sun === undefined || bundle.sun === null) bundle.sun = []
    if (!Array.isArray(bundle.sun)) return null
    bundle.stale = bundle.stale === true
    return bundle
  } catch (e) {
    return null
  }
}

function numberInRange(value, minimum, maximum) {
  return typeof value === "number" && isFinite(value) && value >= minimum && value <= maximum
}

function optionalPercent(value, fallback) {
  if (value == null) return fallback
  return numberInRange(value, 0, 100) ? round(value, 1) : null
}

function parseAurora(raw) {
  var reply
  try {
    reply = JSON.parse(raw)
  } catch (e) {
    return null
  }
  if (!isRecord(reply)) return null
  var a = reply.aurora
  if (a === null) return { probability: 0, overhead: 0, horizon: 0, ttlSeconds: 0, available: false, stale: false }
  if (!isRecord(a) || !numberInRange(a.probability, 0, 100) || !numberInRange(a.ttlSeconds, 1e-6, 7200)) return null
  var probability = round(a.probability, 1)
  var overhead = optionalPercent(a.overhead, probability)
  var horizon = optionalPercent(a.horizon, 0)
  if (overhead === null || horizon === null) return null
  return {
    probability: probability,
    overhead: overhead,
    horizon: horizon,
    ttlSeconds: Math.round(a.ttlSeconds),
    available: true,
    stale: reply.stale === true
  }
}

function round(value, digits) {
  var number = parseFloat(value)
  if (isNaN(number)) return null
  var scale = Math.pow(10, digits || 0)
  return Math.round(number * scale) / scale
}

// `number` is FoamyI18n.number (digits for the display language).
function uvIndex(value, number) {
  var rounded = round(value, 1)
  if (rounded === null) return "—"
  var decimals = rounded % 1 === 0 ? 0 : 1
  return typeof number === "function" ? number(rounded, decimals) : rounded.toFixed(decimals)
}

function localDateKey(date) {
  if (!(date instanceof Date) || isNaN(date.getTime())) return ""
  var year = date.getFullYear()
  var month = String(date.getMonth() + 1).padStart(2, "0")
  var day = String(date.getDate()).padStart(2, "0")
  return year + "-" + month + "-" + day
}

function dateFromKey(key) {
  var parts = String(key || "").split("-")
  if (parts.length !== 3) return new Date(NaN)
  return new Date(Number(parts[0]), Number(parts[1]) - 1, Number(parts[2]), 12, 0, 0)
}

function periodFor(data) {
  if (!data) return null
  return data.next_1_hours || data.next_6_hours || data.next_12_hours || null
}

// MET symbol codes are lowercase ASCII identifiers (`[a-z0-9_]`, <= 48 chars);
// reject non-strings, markup, options or overlong strings at entry.
var SYMBOL_PATTERN = /^[a-z0-9_]{1,48}$/

function validSymbol(symbol) {
  return typeof symbol === "string" && SYMBOL_PATTERN.test(symbol) ? symbol : "cloudy"
}

function pointFromEntry(entry) {
  if (!entry || !entry.data || !entry.data.instant) return null
  var date = new Date(entry.time)
  if (isNaN(date.getTime())) return null

  var details = entry.data.instant.details || {}
  var oneHour = entry.data.next_1_hours || null
  var period = periodFor(entry.data)
  var summary = period && period.summary ? period.summary : {}
  var periodDetails = period && period.details ? period.details : {}
  var oneHourDetails = oneHour && oneHour.details ? oneHour.details : {}

  return {
    date: date,
    dateKey: localDateKey(date),
    hour: date.getHours(),
    time: String(date.getHours()).padStart(2, "0") + ":00",
    temperature: round(details.air_temperature, 1),
    humidity: round(details.relative_humidity, 0),
    uvIndex: round(details.ultraviolet_index_clear_sky, 1),
    cloudCover: round(details.cloud_area_fraction, 0),
    windSpeed: round(details.wind_speed, 1),
    windGust: round(details.wind_speed_of_gust, 1),
    windDirection: round(details.wind_from_direction, 0),
    symbol: validSymbol(summary.symbol_code),
    precipitation: round(periodDetails.precipitation_amount, 1),
    precipitationOneHour: oneHour ? round(oneHourDetails.precipitation_amount, 1) : null
  }
}

function forecastPoints(bundle) {
  var timeseries = bundle && bundle.forecast && bundle.forecast.properties
    ? bundle.forecast.properties.timeseries : []
  var points = []
  for (var i = 0; i < timeseries.length; i++) {
    var point = pointFromEntry(timeseries[i])
    if (point) points.push(point)
  }
  return points
}

function currentCondition(bundle, now) {
  var points = forecastPoints(bundle)
  if (!points.length) return null
  if (!(now instanceof Date) || isNaN(now.getTime())) return points[0]
  var currentTime = now.getTime()
  var chosen = points[0]
  for (var i = 1; i < points.length; i++) {
    if (points[i].date.getTime() <= currentTime) chosen = points[i]
    else break
  }
  return chosen
}

function sunForDate(bundle, dateKey) {
  var rows = bundle && bundle.sun ? bundle.sun : []
  for (var i = 0; i < rows.length; i++) {
    if (rows[i] && rows[i].date === dateKey) return rows[i]
  }
  return { date: dateKey, sunrise: "", sunset: "" }
}

function nearestNoon(points) {
  if (!points || !points.length) return null
  var best = points[0]
  var bestDistance = Math.abs(best.hour - 12)
  for (var i = 1; i < points.length; i++) {
    var distance = Math.abs(points[i].hour - 12)
    if (distance < bestDistance) {
      best = points[i]
      bestDistance = distance
    }
  }
  return best
}

function dailyPrecipitation(points) {
  var total = 0
  var found = false
  for (var i = 0; i < points.length; i++) {
    var amount = points[i].precipitationOneHour
    if (amount === null || amount === undefined) continue
    total += amount
    found = true
  }
  return found ? round(total, 1) : null
}

function hourlyPoints(points, now, isToday) {
  var rows = []
  var currentTime = now instanceof Date ? now.getTime() : Date.now()
  for (var i = 0; i < points.length; i++) {
    var point = points[i]
    if (isToday && point.date.getTime() + 60 * 60 * 1000 < currentTime) continue
    if (point.hour % 3 !== 0 && rows.length > 0) continue
    rows.push(point)
    if (rows.length >= 8) break
  }
  return rows
}

function forecastDays(bundle, now) {
  var points = forecastPoints(bundle)
  if (!points.length) return []

  var currentDate = now instanceof Date && !isNaN(now.getTime()) ? now : new Date()
  var todayKey = localDateKey(currentDate)
  var groups = {}
  var keys = []

  for (var i = 0; i < points.length; i++) {
    var key = points[i].dateKey
    if (key < todayKey) continue
    if (!groups[key]) {
      if (keys.length >= 3) continue
      groups[key] = []
      keys.push(key)
    }
    groups[key].push(points[i])
  }

  var result = []
  for (var dayIndex = 0; dayIndex < keys.length; dayIndex++) {
    var dateKey = keys[dayIndex]
    var dayPoints = groups[dateKey]
    var high = null
    var low = null
    for (var pointIndex = 0; pointIndex < dayPoints.length; pointIndex++) {
      var value = dayPoints[pointIndex].temperature
      if (value === null) continue
      high = high === null ? value : Math.max(high, value)
      low = low === null ? value : Math.min(low, value)
    }
    var representative = nearestNoon(dayPoints) || dayPoints[0]
    var sun = sunForDate(bundle, dateKey)
    result.push({
      date: dateKey,
      dateObject: dateFromKey(dateKey),
      // Unrounded: the units conversion rounds once, after converting.
      high: high,
      low: low,
      symbol: representative ? representative.symbol : "cloudy",
      precipitation: dailyPrecipitation(dayPoints),
      sunrise: sun.sunrise || "",
      sunset: sun.sunset || "",
      // Today is a rolling forecast, so keep filling its eight slots across midnight.
      hours: hourlyPoints(dateKey === todayKey ? points : dayPoints, currentDate, dateKey === todayKey)
    })
  }
  return result
}

function normalizedSymbol(symbol) {
  var code = validSymbol(symbol)
    .replace(/_(day|night|polartwilight)$/, "")
    .replace(/^lightss/, "lights")
  return code || "cloudy"
}

function descriptionForSymbol(symbol) {
  var code = normalizedSymbol(symbol)
  var descriptions = {
    clearsky: "Clear",
    fair: "Mostly clear",
    partlycloudy: "Partly cloudy",
    cloudy: "Cloudy",
    fog: "Fog",
    lightrain: "Light rain",
    lightrainshowers: "Light rain showers",
    rain: "Rain",
    rainshowers: "Rain showers",
    heavyrain: "Heavy rain",
    heavyrainshowers: "Heavy rain showers",
    lightrainandthunder: "Light thunderstorms",
    lightrainshowersandthunder: "Light thunderstorms",
    rainandthunder: "Thunderstorms",
    rainshowersandthunder: "Thunderstorms",
    heavyrainandthunder: "Heavy thunderstorms",
    heavyrainshowersandthunder: "Heavy thunderstorms",
    lightsleet: "Light sleet",
    lightsleetshowers: "Light sleet",
    sleet: "Sleet",
    sleetshowers: "Sleet",
    heavysleet: "Heavy sleet",
    heavysleetshowers: "Heavy sleet",
    lightsleetandthunder: "Light sleet and thunder",
    lightsleetshowersandthunder: "Light sleet and thunder",
    sleetandthunder: "Sleet and thunder",
    sleetshowersandthunder: "Sleet and thunder",
    heavysleetandthunder: "Heavy sleet and thunder",
    heavysleetshowersandthunder: "Heavy sleet and thunder",
    lightsnow: "Light snow",
    lightsnowshowers: "Light snow",
    snow: "Snow",
    snowshowers: "Snow",
    heavysnow: "Heavy snow",
    heavysnowshowers: "Heavy snow",
    lightsnowandthunder: "Light snow and thunder",
    lightsnowshowersandthunder: "Light snow and thunder",
    snowandthunder: "Snow and thunder",
    snowshowersandthunder: "Snow and thunder",
    heavysnowandthunder: "Heavy snow and thunder",
    heavysnowshowersandthunder: "Heavy snow and thunder"
  }
  return Object.prototype.hasOwnProperty.call(descriptions, code) ? descriptions[code] : "Cloudy"
}

function iconForSymbol(symbol) {
  var raw = validSymbol(symbol)
  var code = normalizedSymbol(raw)
  var night = raw.endsWith("_night")
  if (code === "clearsky" || code === "fair") return night ? "\u{f0594}" : "\u{f0599}"
  if (code === "partlycloudy") return night ? "\u{f0f31}" : "\u{f0595}"
  if (code === "cloudy") return "\u{f0590}"
  if (code === "fog") return "\u{f0591}"
  if (code.indexOf("thunder") !== -1) return code.indexOf("snow") !== -1 ? "\u{f067f}" : "\u{f067e}"
  if (code.indexOf("snow") !== -1) return "\u{f0598}"
  if (code.indexOf("sleet") !== -1) return "\u{f0592}"
  if (code.indexOf("heavyrain") !== -1) return "\u{f0596}"
  if (code.indexOf("rain") !== -1) return "\u{f0597}"
  return "\u{f0590}"
}

function windDirection(degrees) {
  var value = parseFloat(degrees)
  if (isNaN(value)) return ""
  var directions = ["N", "NØ", "Ø", "SØ", "S", "SV", "V", "NV"]
  return directions[Math.round(((value % 360) + 360) % 360 / 45) % 8]
}

function formatIsoTime(value) {
  var date = new Date(value)
  if (isNaN(date.getTime())) return ""
  return String(date.getHours()).padStart(2, "0") + ":" + String(date.getMinutes()).padStart(2, "0")
}

// --- the service entry (Service.qml) -----------------------------------------------

// The plugin's own settings in shell.json for the service entry: the
// `plugins[]` entry, else the bar layout entry (the same keys either way).
// { valid: false } when the file can't be read as a shell config, so the
// service keeps what it had; { valid: true, found: false, settings: {} }
// when there is no entry.
function pluginEntry(raw, id) {
  var config
  try {
    config = JSON.parse(String(raw || ""))
  } catch (e) {
    return { valid: false, found: false, settings: {} }
  }
  if (!config || typeof config !== "object" || Array.isArray(config))
    return { valid: false, found: false, settings: {} }
  var wanted = String(id || "")
  var matches = function(entry) {
    return !!entry && typeof entry === "object" && !Array.isArray(entry) && entry.id === wanted
  }
  var copy = function(entry) {
    var settings = {}
    for (var key in entry) if (key !== "id") settings[key] = entry[key]
    return { valid: true, found: true, settings: settings }
  }
  var plugins = Array.isArray(config.plugins) ? config.plugins : []
  for (var i = 0; i < plugins.length; i++) if (matches(plugins[i])) return copy(plugins[i])
  var layout = config.bar && typeof config.bar === "object" ? config.bar.layout : null
  if (layout && typeof layout === "object") {
    for (var section in layout) {
      var entries = Array.isArray(layout[section]) ? layout[section] : []
      for (var j = 0; j < entries.length; j++) if (matches(entries[j])) return copy(entries[j])
    }
  }
  return { valid: true, found: false, settings: {} }
}

// Longest strings in a current() reply, in UTF-16 code units: readers such
// as the Foamy lock screen check a string's JavaScript length and drop the
// whole reply when one is longer.
var REPLY_LIMITS = { code: 48, condition: 64, location: 80 }

// Single line of plain text with control/line-separator characters turned into
// spaces, direction formatting characters (Unicode Bidi_Control) dropped, and
// runs of whitespace collapsed.
function singleLine(value) {
  return trimmed(String(value === undefined || value === null ? "" : value)
    .replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, " ")
    .replace(/[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, "")
    .replace(/\s+/g, " "))
}

// omarchy-notification-send has no `--` separator: a headline or body starting
// with `-` can be parsed as an option or flag (`--app-name=…`, `--exec`, `-p`).
// Prefix a space so positional text is never an option.
function notificationArg(value) {
  var text = String(value === undefined || value === null ? "" : value)
  return text.charAt(0) === "-" ? " " + text : text
}

// One line of plain text, at most `limit` UTF-16 code units and never cut
// inside a surrogate pair.
function plainText(value, limit) {
  var text = singleLine(value)
  if (text.length <= limit) return text
  var end = /[\uD800-\uDBFF]/.test(text.charAt(limit - 1)) ? limit - 1 : limit
  return trimmed(text.slice(0, end))
}

function wholeOrNull(value) {
  return typeof value === "number" && isFinite(value) ? Math.round(value) : null
}

function unavailableReason(state) {
  if (state.unsupported) return "unsupported"
  if (state.pending) return "pending"
  if (!state.hasCoordinates) return "no-location"
  if (!state.networkConnected) return "offline"
  return "error"
}

// The `current()` IPC reply, compact JSON-ready. `state`:
//   report, reportCurrent      WeatherService's last report and whether it is
//                              for the configured place
//   units                      "metric" | "imperial"
//   convert(celsius, units)    Preferences.converted (rounds)
//   translate(key)             FoamyI18n.t
//   now                        Date, for today's range
//   pending                    the service is starting, loading or retrying
//   unsupported                no helper or no HTTPS for this CPU
//   hasCoordinates, networkConnected
// Answers { ok: true, temperature, unit, code, condition, high, low,
// location, updatedAt } or { ok: false, reason } with reason "pending",
// "no-location", "offline", "unsupported" or "error".
function currentReply(state) {
  state = state || {}
  var report = state.report
  var point = report && state.reportCurrent ? currentCondition(report, state.now) : null
  if (point && point.temperature !== null) {
    var units = state.units === "imperial" ? "imperial" : "metric"
    var convert = typeof state.convert === "function" ? state.convert : function(value) { return Math.round(value) }
    var temperature = wholeOrNull(convert(point.temperature, units))
    if (temperature === null) return { ok: false, reason: unavailableReason(state) }
    var translate = typeof state.translate === "function" ? state.translate : function(key) { return key }
    var days = forecastDays(report, state.now instanceof Date ? state.now : new Date())
    var today = days.length ? days[0] : null
    var code = validSymbol(point.symbol)
    var fetched = new Date(report.fetchedAt)
    return {
      ok: true,
      temperature: temperature,
      unit: units === "imperial" ? "F" : "C",
      code: code,
      condition: plainText(translate(descriptionForSymbol(code)), REPLY_LIMITS.condition),
      high: today && today.high !== null ? wholeOrNull(convert(today.high, units)) : null,
      low: today && today.low !== null ? wholeOrNull(convert(today.low, units)) : null,
      location: plainText(report.locationName, REPLY_LIMITS.location),
      updatedAt: isNaN(fetched.getTime()) ? "" : fetched.toISOString()
    }
  }
  return { ok: false, reason: unavailableReason(state) }
}

if (typeof module !== "undefined") {
  module.exports = {
    HELPER: HELPER,
    HTTPS_UNSUPPORTED: HTTPS_UNSUPPORTED,
    SEARCH_FAILED: SEARCH_FAILED,
    isRecord: isRecord,
    parseLocationFile: parseLocationFile,
    parseResolvedLocation: parseResolvedLocation,
    parseGeocodingReply: parseGeocodingReply,
    locationCommit: locationCommit,
    parseBundle: parseBundle,
    parseAurora: parseAurora,
    uvIndex: uvIndex,
    localDateKey: localDateKey,
    forecastPoints: forecastPoints,
    currentCondition: currentCondition,
    forecastDays: forecastDays,
    descriptionForSymbol: descriptionForSymbol,
    iconForSymbol: iconForSymbol,
    windDirection: windDirection,
    formatIsoTime: formatIsoTime,
    pluginEntry: pluginEntry,
    REPLY_LIMITS: REPLY_LIMITS,
    singleLine: singleLine,
    notificationArg: notificationArg,
    plainText: plainText,
    currentReply: currentReply
  }
}
