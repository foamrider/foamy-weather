process.env.TZ = "Europe/Oslo"
const assert = require("node:assert/strict")
const test = require("node:test")
const Model = require("../Model.js")
const Preferences = require("../Preferences.js")

function entry(time, temperature, symbol, precipitation = 0, uvIndex = 0) {
  return {
    time,
    data: {
      instant: {
        details: {
          air_pressure_at_sea_level: 1004.2,
          air_temperature: temperature,
          cloud_area_fraction: 72.4,
          relative_humidity: 81.2,
          ultraviolet_index_clear_sky: uvIndex,
          wind_from_direction: 224,
          wind_speed: 2.5
        }
      },
      next_1_hours: {
        summary: { symbol_code: symbol },
        details: { precipitation_amount: precipitation }
      }
    }
  }
}

const bundle = {
  fetchedAt: "2026-08-21T08:00:00+02:00",
  stale: false,
  forecast: {
    type: "Feature",
    properties: {
      timeseries: [
        entry("2026-08-21T06:00:00Z", 11.4, "cloudy", 0, 2.4),
        entry("2026-08-21T10:00:00Z", 15.7, "partlycloudy_day", 0.2),
        entry("2026-08-21T16:00:00Z", 13.1, "lightrain", 0.8),
        entry("2026-08-21T22:00:00Z", 9.2, "clearsky_night"),
        entry("2026-08-22T04:00:00Z", 8.1, "clearsky_day"),
        entry("2026-08-22T10:00:00Z", 18.6, "fair_day"),
        entry("2026-08-22T16:00:00Z", 16.2, "partlycloudy_day"),
        entry("2026-08-22T22:00:00Z", 10.3, "cloudy"),
        entry("2026-08-23T04:00:00Z", 10.8, "cloudy"),
        entry("2026-08-23T10:00:00Z", 17.4, "rain", 1.4),
        entry("2026-08-23T16:00:00Z", 14.1, "rainshowers_day", 0.6)
      ]
    }
  },
  sun: [
    { date: "2026-08-21", sunrise: "2026-08-21T05:50:00+02:00", sunset: "2026-08-21T20:46:00+02:00" },
    { date: "2026-08-22", sunrise: "2026-08-22T05:52:00+02:00", sunset: "2026-08-22T20:43:00+02:00" },
    { date: "2026-08-23", sunrise: "2026-08-23T05:55:00+02:00", sunset: "2026-08-23T20:40:00+02:00" }
  ]
}

test("location files", () => {
  const unset = { name: "", latitude: null, longitude: null }
  for (const [raw, expected] of [
    ['{"name":"Example","latitude":12.34,"longitude":56.78}', { name: "Example", latitude: 12.34, longitude: 56.78 }],
    ['{"label":"Example","lat":"12.34","lon":"56.78"}', { name: "Example", latitude: 12.34, longitude: 56.78 }],
    // Out-of-range coordinates keep the name but give no place to fetch.
    ['{"name":"Far","latitude":91,"longitude":0}', { name: "Far", latitude: null, longitude: null }],
    ['{"name":"X","latitude":1,"longitude":181}', { name: "X", latitude: null, longitude: null }],
    // A name that is not text falls back to the label.
    ['{"name":5,"label":"Kept","lat":1,"lon":2}', { name: "Kept", latitude: 1, longitude: 2 }],
    ["broken", unset], ["null", unset], ["5", unset], ["", unset]
  ]) assert.deepEqual(Model.parseLocationFile(raw), expected, raw)
  const previous = { name: "Home", latitude: 1, longitude: 2 }
  for (const raw of ["{", "null", "[]", '{"lat":"1 wrong","lon":2}', '{"lat":1}'])
    assert.deepEqual(Model.parseLocationFile(raw, previous), previous, raw)
  assert.deepEqual(Model.parseLocationFile("{}", previous), unset, "clearing a location still applies")
})

test("automatic location replies", () => {
  assert.deepEqual(Model.parseResolvedLocation('{"name":"Example Town","latitude":12.3456,"longitude":56.7890,"source":"geoclue"}'), {
    name: "Example Town",
    latitude: 12.3456,
    longitude: 56.7890,
    source: "geoclue",
    error: "",
    errorValues: []
  })
  assert.deepEqual(Model.parseResolvedLocation('{"error":"Could not find automatic location"}'), {
    name: "",
    latitude: null,
    longitude: null,
    source: "",
    error: "Could not find automatic location",
    errorValues: []
  })
  // Script errors carry their %n values separately so the key stays translatable.
  assert.deepEqual(Model.parseResolvedLocation('{"error":"Unknown option: %1","values":["--bogus"]}').errorValues, ["--bogus"])
})

const parsed = Model.parseBundle(JSON.stringify(bundle))
test("bundle", () => {
  for (const timeseries of ["x", { length: 2 }]) {
    assert.equal(Model.parseBundle(JSON.stringify({ forecast: { properties: { timeseries } } })), null)
  }
  assert.equal(Model.parseBundle(JSON.stringify({ ...bundle, sun: { length: 2 } })), null)
  const good = bundle.forecast.properties.timeseries[0]
  for (const bad of [null, {}, { ...good, time: null }, { ...good, time: "2026-02-30T06:00:00Z" },
    { ...good, data: { instant: { details: { air_temperature: "12" } } } },
    { ...good, data: { instant: { details: { air_temperature: 12, wind_speed_of_gust: "9" } } } },
    { ...good, data: { instant: good.data.instant, next_6_hours: { details: { precipitation_amount: {} } } } }]) {
    const forecast = { ...bundle.forecast, properties: { timeseries: [good, bad] } }
    assert.equal(Model.parseBundle(JSON.stringify({ ...bundle, forecast })), null, JSON.stringify(bad))
  }
  assert.ok(parsed)
  assert.equal(Model.parseBundle('{"forecast":{}}'), null)
  assert.deepEqual(Model.parseAurora('{"aurora":{"probability":24.64,"overhead":18.2,"horizon":24.64,"ttlSeconds":7200},"stale":false}'), {
    probability: 24.6,
    overhead: 18.2,
    horizon: 24.6,
    ttlSeconds: 7200,
    available: true,
    stale: false
  })
  assert.deepEqual(Model.parseAurora('{"aurora":null,"stale":false}'), {
    probability: 0,
    overhead: 0,
    horizon: 0,
    ttlSeconds: 0,
    available: false,
    stale: false
  })
  for (const bad of ["", "{broken", "null", "[]", "{}", '{"aurora":[]}', '{"aurora":{}}',
    '{"aurora":{"probability":"25","ttlSeconds":7200}}', '{"aurora":{"probability":25,"overhead":"10","ttlSeconds":7200}}',
    '{"aurora":{"probability":25,"overhead":-1,"ttlSeconds":7200}}', '{"aurora":{"probability":25,"horizon":101,"ttlSeconds":7200}}',
    '{"aurora":{"probability":25}}', '{"aurora":{"probability":25,"ttlSeconds":0}}', '{"aurora":{"probability":25,"ttlSeconds":0.2}}', '{"aurora":{"probability":25,"ttlSeconds":7201}}',
    '{"aurora":{"probability":-1,"ttlSeconds":7200}}', '{"aurora":{"probability":101,"ttlSeconds":7200}}']) {
    assert.equal(Model.parseAurora(bad), null, bad)
  }
})

test("current readings", () => {
  const current = Model.currentCondition(parsed)
  assert.equal(current.temperature, 11.4)
  assert.equal(current.windGust, null)
  assert.equal(current.uvIndex, 2.4)
  assert.equal(Model.uvIndex(current.uvIndex), "2.4")
  assert.equal(Model.uvIndex(null), "—")
  assert.equal(Model.uvIndex(current.uvIndex, (v, d) => v.toFixed(d).replace(".", ",")), "2,4")
  assert.equal(Model.uvIndex(3), "3")
  assert.equal(Model.iconForSymbol(current.symbol), "\u{f0590}")
  assert.equal(Model.descriptionForSymbol("partlycloudy_day"), "Partly cloudy")
  assert.equal(Model.windDirection(current.windDirection), "SV")

  // As the clock crosses into a later forecast hour before the next fetch,
  // currentCondition and currentReply advance to the active slot.
  const midday = Model.currentCondition(parsed, new Date("2026-08-21T11:30:00Z"))
  assert.equal(midday.symbol, "partlycloudy_day")
  assert.equal(midday.temperature, 15.7)
  assert.equal(Model.currentCondition(parsed, new Date("2026-08-21T05:00:00Z")).temperature, 11.4)
  const afterEnd = Model.currentCondition(parsed, new Date("2026-09-01T00:00:00Z"))
  assert.equal(afterEnd.temperature, 14.1, "stale forecasts hold the latest known slot instead of rewinding to the first")
  const reply = Model.currentReply({
    report: Object.assign({ locationName: "Oslo" }, parsed),
    reportCurrent: true,
    units: "metric",
    now: new Date("2026-08-21T11:30:00Z"),
    hasCoordinates: true,
    networkConnected: true
  })
  assert.equal(reply.code, "partlycloudy_day")
  assert.equal(reply.temperature, 16)

  const gustEntry = entry("2026-08-21T06:00:00Z", 12, "fair_day")
  gustEntry.data.instant.details.wind_speed_of_gust = 9.44
  assert.equal(Model.currentCondition({ forecast: { properties: { timeseries: [gustEntry] } } }).windGust, 9.4)
})

test("symbol codes are validated and unknown or prototype keys fall back safely", () => {
  const symbolFrom = raw => Model.currentCondition({
    forecast: { properties: { timeseries: [entry("2026-08-21T06:00:00Z", 10, raw)] } }
  }).symbol
  assert.equal(symbolFrom("lightssleetshowersandthunder_polartwilight"), "lightssleetshowersandthunder_polartwilight")
  assert.equal(symbolFrom("x".repeat(48)), "x".repeat(48))
  for (const hostile of ["--app-name=spoof", "Rain<b>", "UPPER", "a b", "x".repeat(49), "", null, 42, {}, []]) {
    assert.equal(symbolFrom(hostile), "cloudy", `pointFromEntry rejects ${JSON.stringify(hostile)}`)
  }
  for (const key of ["constructor", "toString", "valueOf", "hasOwnProperty", "__proto__", "unknown_symbol", "--app-name=spoof", "_day", "", null, 42, {}]) {
    assert.equal(Model.descriptionForSymbol(key), "Cloudy", `descriptionForSymbol(${JSON.stringify(key)})`)
    assert.equal(Model.iconForSymbol(key), "\u{f0590}", `iconForSymbol(${JSON.stringify(key)})`)
  }
  assert.equal(Model.singleLine("  \u202eOslo\u202c\n\tSentrum\u0007  "), "Oslo Sentrum")
  assert.equal(Model.singleLine("\u200e\u2066\n\t\u2069"), "")
  assert.equal(Model.notificationArg("--app-name=spoof"), " --app-name=spoof")
  assert.equal(Model.notificationArg("-p"), " -p")
  assert.equal(Model.notificationArg("Weather in Bergen"), "Weather in Bergen")
})

test("three days from today", () => {
  const days = Model.forecastDays(parsed, new Date("2026-08-21T08:15:00+02:00"))
  assert.equal(days.length, 3)
  assert.equal(days[0].date, "2026-08-21")
  // Unrounded, so imperial units round once: 15.7 °C is 60.26 °F, shown as
  // 60, not 61 from a high first rounded to 16 °C.
  assert.equal(days[0].high, 15.7)
  assert.equal(days[0].low, 11.4)
  assert.equal(Preferences.temperature(days[0].high, "imperial"), "60°")
  assert.equal(Preferences.temperature(days[0].low, "imperial"), "53°")
  assert.equal(Preferences.temperature(days[0].high, "metric"), "16°")
  assert.equal(Preferences.temperature(days[0].low, "metric"), "11°")
  assert.equal(days[0].precipitation, 1)
  assert.equal(days[0].sunrise, "2026-08-21T05:50:00+02:00")
  assert.equal(days[1].symbol, "fair_day")
  assert.equal(days[2].precipitation, 2)
  assert.ok(days.every(day => day.hours.length > 0))
})

test("hourly slots keep filling across midnight", () => {
  const rollingEntries = []
  const rollingStart = new Date("2026-08-21T21:00:00+02:00")
  for (let index = 0; index < 17; index++) {
    const time = new Date(rollingStart.getTime() + index * 3 * 60 * 60 * 1000)
    rollingEntries.push(entry(time.toISOString(), 12 + index / 10, "partlycloudy_day"))
  }
  const rollingDays = Model.forecastDays({
    forecast: { properties: { timeseries: rollingEntries } },
    sun: []
  }, new Date("2026-08-21T20:30:00+02:00"))
  assert.deepEqual(rollingDays[0].hours.map(point => point.time), [
    "21:00", "00:00", "03:00", "06:00", "09:00", "12:00", "15:00", "18:00"
  ])
  assert.equal(rollingDays[0].hours.length, rollingDays[1].hours.length)
  assert.equal(rollingDays[0].hours[7].dateKey, "2026-08-22")
})

test("sunset time", () => {
  assert.equal(Model.formatIsoTime("2026-08-21T05:50:00+02:00"), "05:50")
})

test("search replies are untrusted", () => {
  // Search replies are untrusted: at most the five places asked for (count=5),
  // each with a string name and numeric coordinates the location file accepts.
  const results = raw => Model.parseGeocodingReply(raw).results
  const place = (name, latitude, longitude, extra = {}) => ({ name, latitude, longitude, ...extra })
  assert.deepEqual(results(JSON.stringify({ results: [
    place("Oslo", 59.91, 10.75, { admin1: "Oslo", country: "Norway" }),
    place("Bergen", 60.39, 5.32, { admin1: { nested: true }, country: "Norway" })
  ] })), [
    { name: "Oslo", description: "Oslo, Norway", latitude: 59.91, longitude: 10.75 },
    { name: "Bergen", description: "Norway", latitude: 60.39, longitude: 5.32 }
  ])
  assert.deepEqual(results(JSON.stringify({ results: [
    place("Text", "59.91", 10.75), place("North", 91, 0), place("East", 0, 181), place("Gone", null, 0),
    place({ name: "Object" }, 1, 1), place("", 1, 1), null, "Oslo", place("Kept", -90, 180)
  ] })).map(result => result.name), ["Kept"])
  // Include escaped characters, UTF-8 and the terminating newline in the save limit.
  const room = 65536 - Buffer.byteLength(JSON.stringify(place("", 1, 1)) + "\n")
  const exact = "ø".repeat(Math.floor(room / 2)) + "a".repeat(room % 2)
  const sizes = ["broken\ud800", exact + "x", '"'.repeat(room), "🌦".repeat(room / 4 + 1), exact, "Town"]
  const offered = results(JSON.stringify({ results: sizes.map(name => place(name, 1, 1)) }))
  assert.deepEqual(offered.map(item => item.name.length), [exact.length, 4])
  const many = Array.from({ length: 2000 }, (_, i) => place("Place " + i, 1, 1))
  assert.deepEqual(results(JSON.stringify({ results: many })).map(result => result.name),
    ["Place 0", "Place 1", "Place 2", "Place 3", "Place 4"])
  for (const raw of ["", "{", "null", "[]", '{"results":"Oslo"}', '{"results":{"length":3}}', '{"error":true}'])
    assert.equal(Model.parseGeocodingReply(raw).error, "Could not search for a location", raw)
})
