// The forecast helper as a process (tests/fakenet.py: bin/<arch>/
// foamy-weather-helper, FOAMY_HELPER overrides it) against a loopback HTTPS
// stand-in for MET Norway. Nothing is sent to api.met.no: the helper connects
// to FOAMY_WEATHER_TEST_CONNECT and trusts the throwaway CA through
// SSL_CERT_FILE.
const assert = require("node:assert/strict");
const { execFile, execFileSync, spawn } = require("node:child_process");
const { createHash } = require("node:crypto");
const fs = require("node:fs/promises");
const http = require("node:http");
const https = require("node:https");
const net = require("node:net");
const os = require("node:os");
const path = require("node:path");
const { promisify } = require("node:util");
const { gzipSync } = require("node:zlib");
const test = require("node:test");
const Model = require("../Model.js");
const Preferences = require("../Preferences.js");

const exec = promisify(execFile);
const fakenet = path.join(__dirname, "fakenet.py");
const helper = execFileSync("python3", [fakenet, "argv", "fetch"], { encoding: "utf8" }).split("\0").slice(0, -1);
const auroraHelper = execFileSync("python3", [fakenet, "argv", "aurora"], { encoding: "utf8" }).split("\0").slice(0, -1);
const proxyVariables = ["http_proxy", "HTTP_PROXY", "https_proxy", "HTTPS_PROXY", "all_proxy", "ALL_PROXY", "no_proxy", "NO_PROXY", "SSL_CERT_DIR"];
const forecastLimit = 2 * 1024 * 1024;
const sunLimit = 64 * 1024;
const forecast = JSON.stringify({
  type: "Feature",
  properties: { timeseries: [{
    time: new Date().toISOString(),
    data: { instant: { details: { air_temperature: 12 } } }
  }] }
});
const sun = JSON.stringify({ properties: {
  sunrise: { time: "2026-09-27T06:00:00Z" },
  sunset: { time: "2026-09-27T18:00:00Z" }
} });

// Cache entries other than MET's Expires/Last-Modified bookkeeping.
async function files(dir) {
  return (await fs.readdir(dir)).filter(name => !name.endsWith(".meta"));
}

async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "weather-fetch-test-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const cache = path.join(root, "cache/omarchy-weather");
  await fs.mkdir(cache, { recursive: true });
  const tls = path.join(root, "tls");
  execFileSync("python3", [fakenet, "certs", tls]);
  const responses = {
    forecast: { body: forecast },
    sun: { body: sun },
    aurora: {
      body: JSON.stringify({
        "Observation Time": new Date().toISOString(),
        "Forecast Time": new Date().toISOString(),
        "Data Format": "[Longitude, Latitude, Aurora]",
        coordinates: [[19, 70, 34], [10, 63, 25], [10, 60, 0]]
      })
    }
  };
  const requests = [];
  const forecastHeaders = [];
  const auroraHeaders = [];
  const server = https.createServer({
    key: await fs.readFile(path.join(tls, "server.key")),
    cert: await fs.readFile(path.join(tls, "server.pem"))
  }, (req, res) => {
    const kind = req.url.includes("/locationforecast/") ? "forecast"
      : req.url.includes("/ovation_aurora") ? "aurora" : "sun";
    requests.push(kind);
    if (kind === "forecast") forecastHeaders.push(req.headers);
    if (kind === "aurora") auroraHeaders.push(req.headers);
    const response = responses[kind];
    if (response.handle) {
      response.handle(req, res);
      return;
    }
    if ((kind === "forecast" || kind === "aurora") && response.notModified && req.headers["if-modified-since"] === response.lastModified) {
      res.statusCode = 304;
      res.end();
      return;
    }
    for (const [name, value] of Object.entries(response.headers || {})) res.setHeader(name, value);
    let body = Buffer.from(response.body);
    if (response.gzip) {
      body = gzipSync(body);
      res.setHeader("Content-Encoding", "gzip");
    }
    if (response.invalidGzip) res.setHeader("Content-Encoding", "gzip");
    // flushHeaders forces chunked delivery without a Content-Length header.
    if (!response.chunked) res.setHeader("Content-Length", body.length + (response.truncated ? 100 : 0));
    res.statusCode = response.status || 200;
    res.flushHeaders();
    res.end(body);
  });
  server.keepAliveTimeout = 1;
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  t.after(() => new Promise(resolve => {
    server.close(resolve);
    server.closeAllConnections();
  }));

  const port = server.address().port;
  const env = { ...process.env, XDG_CACHE_HOME: path.join(root, "cache"),
    FOAMY_WEATHER_TEST_CONNECT: `127.0.0.1:${port}`,
    SSL_CERT_FILE: path.join(tls, "ca.pem"),
    // Forced refreshes download at once unless a test asks for the minimum age.
    MET_WEATHER_FORCE_MIN_AGE: "0" };
  for (const name of proxyVariables) delete env[name];
  const cacheKey = createHash("sha256").update("12.000_34.000").digest("hex");
  const forecastPath = path.join(cache, `forecast-complete-${cacheKey}.json`);
  return { responses, requests, forecastHeaders, auroraHeaders, cache, forecastPath, env, port,
    async run(force = false, extraEnv = {}) {
      const request = exec(helper[0], [...helper.slice(1), ...(force ? ["--force"] : [])],
        { env: { ...env, ...extraEnv }, timeout: 25000, maxBuffer: 8 * 1024 * 1024 });
      request.child.stdin.end("12\n34\n");
      const { stdout } = await request;
      assert.equal((await fs.readdir(cache)).some(name => name.startsWith(".")), false,
        "temporary files must be cleaned up");
      return JSON.parse(stdout);
    },
    async runAurora(coords = "69.65\n18.96\n", force = false, extraEnv = {}) {
      const request = exec(auroraHelper[0], [...auroraHelper.slice(1), ...(force ? ["--force"] : [])],
        { env: { ...env, ...extraEnv }, timeout: 25000, maxBuffer: 8 * 1024 * 1024 });
      request.child.stdin.end(coords);
      const { stdout } = await request;
      assert.equal((await fs.readdir(cache)).some(name => name.startsWith(".")), false,
        "temporary files must be cleaned up");
      return JSON.parse(stdout);
    },
    async seedSun(body, offsets = [0, 1, 2]) {
      for (const offset of offsets) {
        const date = (await exec("date", ["-d", `+${offset} day`, "+%Y-%m-%d"])).stdout.trim();
        await fs.writeFile(path.join(cache, `sun-${cacheKey}-${date}.json`), body);
      }
    }
  };
}

test("normal compressed downloads produce a usable forecast and reuse fresh caches", async t => {
  const f = await fixture(t);
  f.responses.forecast.gzip = true;
  f.responses.sun.gzip = true;
  const report = await f.run();
  assert.equal(report.stale, false);
  assert.equal(Model.currentCondition(Model.parseBundle(JSON.stringify(report))).temperature, 12);
  assert.equal(report.sun.length, 3);
  assert.ok(report.sun.every(day => day.sunrise && day.sunset));
  assert.equal(f.requests.length, 4);
  await f.run();
  assert.equal(f.requests.length, 4);
});

// The limit applies on the plain and on the decoded path; the exact boundary
// with a known length is checked below.
for (const [label, options] of Object.entries({
  "chunked": { chunked: true }, "chunked gzip": { gzip: true, chunked: true }
})) {
  for (const kind of ["forecast", "sun"]) {
    test(`rejects oversized ${kind} with ${label} before parsing or caching`, async t => {
      const f = await fixture(t);
      const limit = kind === "forecast" ? forecastLimit : sunLimit;
      // A valid JSON prefix plus whitespace catches silent truncation acceptance.
      f.responses[kind] = { ...options, body: (kind === "forecast" ? forecast : sun) + " ".repeat(limit * 2) };
      const report = await f.run();
      if (kind === "forecast") {
        assert.ok(report.error);
        assert.deepEqual(await files(f.cache), []);
      } else {
        assert.equal(report.stale, false);
        assert.ok(report.sun.every(day => day.sunrise === "" && day.sunset === ""));
        assert.deepEqual(await files(f.cache), [path.basename(f.forecastPath)]);
      }
    });
  }
}

test("accepts the exact byte limits and rejects one byte over", async t => {
  const f = await fixture(t);
  f.responses.forecast.body = forecast.padEnd(forecastLimit);
  f.responses.sun.body = sun.padEnd(sunLimit);
  assert.equal((await f.run()).stale, false);
  const original = await fs.readFile(f.forecastPath, "utf8");
  f.responses.forecast.body += " ";
  assert.equal((await f.run(true)).stale, true);
  assert.equal(await fs.readFile(f.forecastPath, "utf8"), original);
  await f.seedSun("invalid");
  f.responses.sun.body += " ";
  assert.ok((await f.run()).sun.every(day => day.sunrise === ""));
});

test("an overflowing temperature preserves the cached forecast", async t => {
  const f = await fixture(t);
  await f.run();
  const original = await fs.readFile(f.forecastPath, "utf8");
  const updated = JSON.parse(original);
  const details = updated.properties.timeseries[0].data.instant.details;
  for (const temperature of [1e308, -1e308]) {
    details.air_temperature = temperature;
    f.responses.forecast.body = JSON.stringify(updated);
    const reply = await f.run(true);
    assert.equal(reply.stale, true, "an unusable temperature must fail the refresh");
    assert.deepEqual(reply.forecast, JSON.parse(original));
    assert.equal(await fs.readFile(f.forecastPath, "utf8"), original);
  }
  // Keep the wire decimal: rounding it in the fixture would hide differences
  // between the cache parser and the view at the last finite tenths value.
  details.air_temperature = "wire-temperature";
  const wire = JSON.stringify(updated);
  for (const token of ["1.79769313486231569e307", "-1.79769313486231569e307", "-10.5"]) {
    f.responses.forecast.body = wire.replace('"wire-temperature"', token);
    details.air_temperature = Number(token);
    const recovered = await f.run(true);
    assert.equal(recovered.stale, false, "a temperature that still rounds to tenths must recover");
    assert.deepEqual(recovered.forecast, updated);
    const shown = Model.currentCondition(Model.parseBundle(recovered)).temperature;
    for (const units of ["metric", "imperial"])
      assert.ok(Number.isFinite(Preferences.converted(shown, units)), "the displayed degrees must be finite");
  }
});

// One failure per layer: a document the helper refuses, an HTTP status, a cut
// transfer and a broken decoder. The helper's unit tests list the other inputs.
for (const [label, response] of Object.entries({
  "invalid schema": { body: '{"type":"Feature","properties":{"timeseries":"wrong"}}' },
  "malformed row after a usable row": { body: JSON.stringify({
    type: "Feature", properties: { timeseries: [...JSON.parse(forecast).properties.timeseries, {}] }
  }) },
  "HTTP failure": { body: forecast, status: 503 },
  "interrupted transfer": { body: forecast, truncated: true },
  "invalid gzip": { body: forecast, invalidGzip: true }
})) {
  test(`${label} preserves a valid forecast and reports stale data`, async t => {
    const f = await fixture(t);
    await f.run();
    const original = await fs.readFile(f.forecastPath, "utf8");
    f.responses.forecast = response;
    assert.equal((await f.run(true)).stale, true);
    assert.equal(await fs.readFile(f.forecastPath, "utf8"), original);
    await fs.unlink(f.forecastPath);
    assert.ok((await f.run()).error);
  });
}

// A reply the helper refuses, and a request that fails.
for (const [label, response] of Object.entries({
  "invalid schema": { body: '{"properties":{"sunrise":{"time":123},"sunset":{"time":true}}}' },
  "HTTP failure": { body: sun, status: 503 }
})) {
  test(`${label} sunrise response leaves the forecast usable without caching bad data`, async t => {
    const f = await fixture(t);
    f.responses.sun = response;
    const report = await f.run();
    assert.equal(report.stale, false);
    assert.ok(report.sun.every(day => day.sunrise === "" && day.sunset === ""));
    assert.deepEqual(await files(f.cache), [path.basename(f.forecastPath)]);
    // The next two days would fail the same way: one sunrise request only.
    assert.deepEqual(f.requests, ["forecast", "sun"]);
  });
}

test("a sunrise request that hangs costs one deadline, not three", async t => {
  const f = await fixture(t);
  f.responses.sun = { handle: () => {} };
  const started = Date.now();
  const report = await f.run();
  const elapsed = Date.now() - started;
  assert.equal(report.stale, false);
  assert.ok(report.sun.every(day => day.sunrise === "" && day.sunset === ""));
  assert.deepEqual(f.requests, ["forecast", "sun"]);
  assert.ok(elapsed >= 7500 && elapsed < 16000, `took ${elapsed} ms`);
});

test("a failed forecast refresh sends no sunrise request and keeps the cached days", async t => {
  const f = await fixture(t);
  await f.run();
  for (const name of await files(f.cache)) if (name.startsWith("sun-")) await fs.unlink(path.join(f.cache, name));
  await f.seedSun(sun, [0]);
  f.requests.length = 0;
  f.responses.forecast.status = 503;
  const report = await f.run(true);
  assert.equal(report.stale, true);
  assert.deepEqual(f.requests, ["forecast"], "offline: no sunrise requests after the forecast failed");
  assert.ok(report.sun[0].sunrise && report.sun[0].sunset, "a cached day is still reported");
  assert.ok(report.sun.slice(1).every(day => day.sunrise === "" && day.sunset === ""));
});

for (const label of ["oversized", "malformed"]) {
  test(`${label} existing caches are rejected and can be replaced`, async t => {
    const f = await fixture(t);
    await fs.writeFile(f.forecastPath, label === "oversized" ? forecast + " ".repeat(forecastLimit) : "{broken");
    await f.seedSun(label === "oversized" ? sun + " ".repeat(sunLimit) : "{broken");
    f.responses.forecast.status = 503;
    assert.ok((await f.run()).error);
    f.responses.forecast.status = 200;
    f.responses.sun.status = 503;
    const report = await f.run();
    assert.equal(report.stale, false);
    assert.ok(report.sun.every(day => day.sunrise === "" && day.sunset === ""));
    f.responses.sun.status = 200;
    assert.ok((await f.run()).sun.every(day => day.sunrise && day.sunset));
  });
}

test("honours MET Expires, revalidates with If-Modified-Since and spaces forced refreshes", async t => {
  const f = await fixture(t);
  const lastModified = "Thu, 29 Oct 2026 10:00:00 GMT";
  f.responses.forecast.headers = { Expires: new Date(Date.now() + 3600 * 1000).toUTCString(), "Last-Modified": lastModified };
  assert.equal((await f.run()).stale, false);
  assert.equal(f.forecastHeaders.length, 1);
  // Within Expires: no request even though the fallback max age is zero.
  await f.run(false, { MET_WEATHER_CACHE_MAX_AGE: "0" });
  assert.equal(f.forecastHeaders.length, 1);
  // --force inside the minimum age reuses the cache too.
  await f.run(true, { MET_WEATHER_FORCE_MIN_AGE: "60" });
  assert.equal(f.forecastHeaders.length, 1);
  // Expired: revalidate; MET answers 304 and the cache is current again.
  const old = new Date(Date.now() - 7200 * 1000);
  await fs.utimes(f.forecastPath, old, old);
  await fs.writeFile(f.forecastPath.replace(/\.json$/, ".meta"), `${Math.floor(Date.now() / 1000) - 10}\n${lastModified}\n`);
  f.responses.forecast = { body: "", notModified: true, lastModified, headers: { Expires: new Date(Date.now() + 1800 * 1000).toUTCString() } };
  const report = await f.run();
  assert.equal(report.stale, false);
  assert.equal(f.forecastHeaders.length, 2);
  assert.equal(f.forecastHeaders[1]["if-modified-since"], lastModified);
  assert.ok(Date.now() - (await fs.stat(f.forecastPath)).mtimeMs < 60000, "a 304 refreshes the cache age");
  assert.equal(Model.currentCondition(Model.parseBundle(JSON.stringify(report))).temperature, 12);
  // A 304 without Last-Modified keeps the cached validator for the next request.
  await f.run(true);
  assert.equal(f.forecastHeaders.length, 3);
  assert.equal(f.forecastHeaders[2]["if-modified-since"], lastModified);
});

// After the clock is set back, the cache and its Expires are dated in the
// future; such a cache has no known age and is refreshed.
for (const [label, force, meta] of [
  ["without Expires", false, () => "\n\n"],
  ["with an Expires from the old clock", false, future => `${future + 3600}\n\n`],
  ["on a forced refresh", true, () => "\n\n"]
]) {
  test(`a cache dated in the future is refreshed ${label}`, async t => {
    const f = await fixture(t);
    await f.run();
    assert.equal(f.forecastHeaders.length, 1);
    const future = Math.floor(Date.now() / 1000) + 24 * 3600;
    await fs.writeFile(f.forecastPath.replace(/\.json$/, ".meta"), meta(future));
    await fs.utimes(f.forecastPath, future, future);
    const report = await f.run(force, { MET_WEATHER_FORCE_MIN_AGE: "60" });
    assert.equal(f.forecastHeaders.length, 2, "the future cache counted as fresh");
    assert.equal(report.stale, false);
    assert.ok((await fs.stat(f.forecastPath)).mtimeMs / 1000 < future, "the refresh did not renew the cache date");
  });
}

test("a 304 carrying Content-Encoding renews the cache without decoding", async t => {
  const f = await fixture(t);
  const lastModified = "Thu, 29 Oct 2026 10:00:00 GMT";
  f.responses.forecast.headers = { "Last-Modified": lastModified };
  assert.equal((await f.run()).stale, false);
  const metaPath = f.forecastPath.replace(/\.json$/, ".meta");
  const old = new Date(Date.now() - 7200 * 1000);
  await fs.utimes(f.forecastPath, old, old);
  await fs.writeFile(metaPath, `${Math.floor(Date.now() / 1000) - 10}\n${lastModified}\n`);
  const expires = Math.floor(Date.now() / 1000) + 1800;
  // Content-Encoding (and Content-Length) describe the representation; a 304 has no body.
  f.responses.forecast = { handle(req, res) {
    assert.equal(req.headers["if-modified-since"], lastModified);
    res.writeHead(304, { "Content-Encoding": "gzip", "Content-Length": "1234",
      Expires: new Date(expires * 1000).toUTCString(), "Last-Modified": lastModified });
    res.end();
  } };
  const report = await f.run();
  assert.equal(report.stale, false);
  assert.ok(Date.now() - (await fs.stat(f.forecastPath)).mtimeMs < 60000, "a 304 refreshes the cache age");
  assert.equal(await fs.readFile(metaPath, "utf8"), `${expires}\n${lastModified}\n`);
  assert.equal(Model.currentCondition(Model.parseBundle(JSON.stringify(report))).temperature, 12);
});

test("a 304 for a cache removed during the request shows the cached forecast, dated now", async t => {
  const f = await fixture(t);
  const lastModified = "Thu, 29 Oct 2026 10:00:00 GMT";
  f.responses.forecast.headers = { "Last-Modified": lastModified };
  assert.equal((await f.run()).stale, false);
  const old = new Date(Date.now() - 7200 * 1000);
  await fs.utimes(f.forecastPath, old, old);
  // The helper reads the cache before the request; the file is gone when
  // MET answers 304, so its time cannot be renewed.
  f.responses.forecast = { async handle(req, res) {
    assert.equal(req.headers["if-modified-since"], lastModified);
    await fs.unlink(f.forecastPath);
    res.writeHead(304);
    res.end();
  } };
  const before = Math.floor(Date.now() / 1000);
  const report = await f.run();
  const after = Math.ceil(Date.now() / 1000);
  assert.equal(f.forecastHeaders.length, 2);
  assert.equal(report.stale, false);
  assert.equal(Model.currentCondition(Model.parseBundle(JSON.stringify(report))).temperature, 12);
  const fetchedAt = Date.parse(report.fetchedAt) / 1000;
  assert.ok(fetchedAt >= before && fetchedAt <= after, `fetchedAt ${report.fetchedAt}`);
});

test("an empty 200 with Content-Encoding is an empty body, as with curl, and a failed refresh", async t => {
  const f = await fixture(t);
  assert.equal((await f.run()).stale, false);
  const cached = await fs.readFile(f.forecastPath, "utf8");
  for (const headers of [{ "Content-Length": "0" }, { "Transfer-Encoding": "chunked" }]) {
    f.responses.forecast = { handle(req, res) {
      res.writeHead(200, { "Content-Encoding": "gzip", ...headers });
      res.end();
    } };
    assert.equal((await f.run(true)).stale, true);
    assert.equal(await fs.readFile(f.forecastPath, "utf8"), cached);
  }
});

test("an address that drops connection attempts costs one Happy Eyeballs delay, not the budget", async t => {
  const f = await fixture(t);
  const blackhole = spawn("python3", [fakenet, "blackhole"], { stdio: ["pipe", "pipe", "inherit"] });
  t.after(() => blackhole.kill());
  const port = await new Promise((resolve, reject) => {
    blackhole.once("error", reject);
    blackhole.stdout.once("data", data => resolve(Number(String(data).trim())));
  });
  assert.ok(port > 0);
  const started = Date.now();
  const report = await f.run(false, { FOAMY_WEATHER_TEST_CONNECT: `127.0.0.1:${port},127.0.0.1:${f.port}` });
  const elapsed = Date.now() - started;
  assert.equal(report.stale, false);
  assert.ok(report.sun.every(day => day.sunrise && day.sunset));
  assert.equal(f.requests.length, 4);
  // Four requests, each 200 ms behind the dropped address; one request's
  // connect budget is 3 s, which the old serial connect spent on the first.
  assert.ok(elapsed < 3000, `took ${elapsed} ms`);
});

test("migrates 1.1 caches hashed from four-decimal coordinates", async t => {
  const f = await fixture(t);
  const oldKey = createHash("sha256").update("12.0000_34.0000").digest("hex");
  const oldPath = path.join(f.cache, `forecast-complete-${oldKey}.json`);
  await fs.writeFile(oldPath, forecast);
  const old = new Date(Date.now() - 3 * 3600 * 1000);
  await fs.utimes(oldPath, old, old);
  for (const offset of [0, 1, 2]) {
    const date = (await exec("date", ["-d", `+${offset} day`, "+%Y-%m-%d"])).stdout.trim();
    await fs.writeFile(path.join(f.cache, `sun-${oldKey}-${date}.json`), sun);
  }
  // MET is down after the upgrade: the old forecast is still shown, as stale data.
  f.responses.forecast.status = 503;
  f.responses.sun.status = 503;
  const report = await f.run();
  assert.equal(report.stale, true);
  assert.equal(Model.currentCondition(Model.parseBundle(JSON.stringify(report))).temperature, 12);
  assert.ok(report.sun.every(day => day.sunrise && day.sunset), "sun caches migrate too");
  assert.equal(Math.round((await fs.stat(f.forecastPath)).mtimeMs / 1000), Math.round(old.getTime() / 1000), "age preserved");
});

test("the forecast needs no other program", async t => {
  const f = await fixture(t);
  const report = await f.run(false, { PATH: "" });
  assert.equal(report.stale, false);
  assert.ok(report.sun.every(day => day.sunrise && day.sunset));
});

test("a forecast trickled byte by byte ends at the 10 s deadline", async t => {
  const f = await fixture(t);
  const timers = [];
  t.after(() => timers.forEach(clearInterval));
  f.responses.forecast = { handle(req, res) {
    res.writeHead(200, { "Content-Length": String(forecast.length) });
    let sent = 0;
    const timer = setInterval(() => {
      if (res.destroyed || sent >= forecast.length - 1) return clearInterval(timer);
      res.write(forecast[sent++]);
    }, 200);
    timers.push(timer);
  } };
  const started = Date.now();
  const report = await f.run();
  const elapsed = Date.now() - started;
  assert.deepEqual(report, { error: "Weather data is unavailable", values: [] });
  assert.ok(elapsed >= 9000 && elapsed < 14000, `took ${elapsed} ms`);
  assert.deepEqual(await files(f.cache), []);
});

async function connectProxy(t, port) {
  const connects = [];
  const proxy = http.createServer((req, res) => { res.statusCode = 405; res.end(); });
  proxy.on("connect", (req, socket, head) => {
    connects.push({ target: req.url, authorization: req.headers["proxy-authorization"] || "" });
    // Every tunnel ends at the loopback stand-in, whatever the target.
    const upstream = net.connect(port, "127.0.0.1", () => {
      socket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      upstream.write(head);
      upstream.pipe(socket);
      socket.pipe(upstream);
    });
    upstream.on("error", () => socket.destroy());
    socket.on("error", () => upstream.destroy());
  });
  await new Promise(resolve => proxy.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise(resolve => { proxy.close(resolve); proxy.closeAllConnections(); }));
  return { connects, url: `http://127.0.0.1:${proxy.address().port}` };
}

test("https_proxy and all_proxy tunnel through CONNECT, no_proxy bypasses, an unusable proxy never goes direct", async t => {
  const f = await fixture(t);
  const proxy = await connectProxy(t, f.port);
  const report = await f.run(true, { https_proxy: proxy.url });
  assert.equal(report.stale, false);
  assert.equal(report.sun.length, 3);
  assert.equal(proxy.connects.length, 4);
  // The tunnel asks for MET's name, never the test's connect override.
  assert.deepEqual(proxy.connects.map(c => c.target), Array(4).fill("api.met.no:443"));
  assert.ok(proxy.connects.every(c => c.authorization === ""), "no credentials were configured");
  let before = f.requests.length;
  await f.run(true, { https_proxy: proxy.url, no_proxy: "example.org, .met.no" });
  assert.equal(proxy.connects.length, 4, "no_proxy must bypass the proxy");
  assert.equal(f.requests.length, before + 1);
  // Percent-encoded credentials are decoded before they are sent.
  const withUser = proxy.url.replace("http://", "http://us%40er:p%3Ass@");
  assert.equal((await f.run(true, { https_proxy: withUser })).stale, false);
  assert.equal(proxy.connects.length, 5);
  assert.equal(proxy.connects.at(-1).authorization, "Basic " + Buffer.from("us@er:p:ss").toString("base64"));
  // all_proxy is used when no https_proxy is set.
  assert.equal((await f.run(true, { ALL_PROXY: proxy.url })).stale, false);
  assert.equal(proxy.connects.length, 6, "ALL_PROXY must be used");
  // A proxy the helper cannot use fails the request; it must not go direct.
  const cached = await fs.readFile(f.forecastPath, "utf8");
  before = f.requests.length;
  // They point at the live CONNECT proxy: a helper that spoke HTTP to a socks
  // proxy would reach it.
  const socks = [{ https_proxy: proxy.url.replace("http://", "socks5://") }, { all_proxy: proxy.url.replace("http://", "socks5h://") }];
  for (const env of socks) {
    assert.equal((await f.run(true, env)).stale, true, JSON.stringify(env));
    assert.equal(f.requests.length, before, `${JSON.stringify(env)} sent a request around the proxy`);
    assert.equal(proxy.connects.length, 6);
  }
  assert.equal(await fs.readFile(f.forecastPath, "utf8"), cached);
});

test("identifies the plugin to MET, caps Expires at six hours and reports local times", async t => {
  const f = await fixture(t);
  f.responses.forecast.headers = { Expires: new Date(Date.now() + 24 * 3600 * 1000).toUTCString() };
  const report = await f.run();
  assert.equal(f.forecastHeaders[0]["user-agent"], "foamy-weather (+https://github.com/foamrider/foamy-weather)");
  const [expires, lastModified] = (await fs.readFile(f.forecastPath.replace(/\.json$/, ".meta"), "utf8")).split("\n");
  const now = Math.floor(Date.now() / 1000);
  assert.ok(Number(expires) > now + 21500 && Number(expires) <= now + 21600, `Expires ${expires}`);
  assert.equal(lastModified, "");
  const mtime = Math.floor((await fs.stat(f.forecastPath)).mtimeMs / 1000);
  assert.equal(report.fetchedAt, (await exec("date", ["-Iseconds", "-d", `@${mtime}`])).stdout.trim());
  for (const [offset, day] of report.sun.entries())
    assert.equal(day.date, (await exec("date", ["-d", `+${offset} day`, "+%Y-%m-%d"])).stdout.trim());
  // A custom agent replaces the default; an Expires in the past is ignored.
  f.responses.forecast.headers = { Expires: new Date(Date.now() - 1000).toUTCString(), "Last-Modified": "Thu, 29 Oct 2026 10:00:00 GMT" };
  await f.run(true, { MET_WEATHER_USER_AGENT: "example-agent/1.0" });
  assert.equal(f.forecastHeaders[1]["user-agent"], "example-agent/1.0");
  assert.equal(await fs.readFile(f.forecastPath.replace(/\.json$/, ".meta"), "utf8"), "\nThu, 29 Oct 2026 10:00:00 GMT\n");
  // An agent that could break the request head is replaced by the default.
  await f.run(true, { MET_WEATHER_USER_AGENT: "bad\r\nX-Injected: 1" });
  assert.equal(f.forecastHeaders.length, 3);
  assert.equal(f.forecastHeaders.at(-1)["user-agent"], "foamy-weather (+https://github.com/foamrider/foamy-weather)");
  assert.equal("x-injected" in f.forecastHeaders.at(-1), false, "the agent injected a header");
});

test("sun dates and fetchedAt follow TZ east and west of UTC", async t => {
  const f = await fixture(t);
  const inZone = (zone, args) => exec("date", args, { env: { ...process.env, TZ: zone } }).then(r => r.stdout.trim());
  // UTC+14 and UTC-12 never share a date, so a helper that used the UTC date
  // fails in at least one of them at any time; NST3:30 has a half-hour offset.
  for (const zone of ["EAST-14", "WEST12", "NST3:30"]) {
    const report = await f.run(true, { TZ: zone });
    assert.equal(report.stale, false, zone);
    const mtime = Math.floor((await fs.stat(f.forecastPath)).mtimeMs / 1000);
    assert.equal(report.fetchedAt, await inZone(zone, ["-Iseconds", "-d", `@${mtime}`]), zone);
    assert.deepEqual(report.sun.map(day => day.date), [
      await inZone(zone, ["-d", "+0 day", "+%Y-%m-%d"]),
      await inZone(zone, ["-d", "+1 day", "+%Y-%m-%d"]),
      await inZone(zone, ["-d", "+2 day", "+%Y-%m-%d"])
    ], zone);
    assert.ok(report.sun.every(day => day.sunrise && day.sunset), zone);
  }
});

test("a symlinked or FIFO cache is neither read nor written through", async t => {
  const f = await fixture(t);
  // Another file than the one MET sends, so a write through the link shows.
  const victim = path.join(f.cache, "..", "victim.json");
  const victimBody = forecast.replace('"air_temperature":12', '"air_temperature":-7');
  assert.notEqual(victimBody, forecast);
  await fs.writeFile(victim, victimBody);
  await fs.symlink(victim, f.forecastPath);
  const today = (await exec("date", ["+%Y-%m-%d"])).stdout.trim();
  const cacheKey = path.basename(f.forecastPath).replace(/^forecast-complete-|\.json$/g, "");
  const sunPath = path.join(f.cache, `sun-${cacheKey}-${today}.json`);
  execFileSync("mkfifo", [sunPath]);
  const unchanged = async () => {
    assert.equal(await fs.readFile(victim, "utf8"), victimBody, "a write followed the link");
    assert.ok((await fs.lstat(f.forecastPath)).isSymbolicLink(), "the link was replaced");
    assert.ok((await fs.lstat(sunPath)).isFIFO(), "the FIFO was replaced");
  };
  // With MET down, the forecast behind the link is not shown as a cache: a
  // followed link looks fresh and would send no request.
  f.responses.forecast.status = 503;
  assert.deepEqual(await f.run(), { error: "Weather data is unavailable", values: [] });
  assert.deepEqual(f.requests, ["forecast"], "the file behind the link was used as a cache");
  await unchanged();
  // Opening the FIFO to read or write would block the helper until the exec
  // timeout kills it.
  const blocked = e => {
    if (e.killed) assert.fail("the helper blocked on the FIFO sun cache");
    throw e;
  };
  f.responses.forecast.status = 200;
  const before = Math.floor(Date.now() / 1000);
  const uncached = await f.run().catch(blocked);
  const after = Math.ceil(Date.now() / 1000);
  assert.equal(f.requests[1], "forecast", "the file behind the link was used as a cache");
  await unchanged();
  // The download is shown although it could not be cached, dated now.
  assert.equal(uncached.stale, false);
  assert.equal(Model.currentCondition(Model.parseBundle(JSON.stringify(uncached))).temperature, 12);
  const fetchedAt = Date.parse(uncached.fetchedAt) / 1000;
  assert.ok(fetchedAt >= before && fetchedAt <= after, `fetchedAt ${uncached.fetchedAt}`);
  await fs.unlink(f.forecastPath);
  const report = await f.run().catch(blocked);
  assert.equal(report.stale, false);
  assert.ok(report.sun.every(day => day.sunrise && day.sunset), "the day of the FIFO comes from MET");
  assert.ok((await fs.lstat(sunPath)).isFIFO(), "the FIFO was replaced");
});

test("sun caches older than eight days are pruned after the reply", async t => {
  const f = await fixture(t);
  const day = 24 * 3600 * 1000;
  const old = path.join(f.cache, "sun-old-2000-01-01.json");
  const recent = path.join(f.cache, "sun-recent-2000-01-02.json");
  const other = path.join(f.cache, "location-old.json");
  for (const [file, age] of [[old, 8 * day + 60000], [recent, 7 * day], [other, 30 * day]]) {
    await fs.writeFile(file, sun);
    const time = new Date(Date.now() - age);
    await fs.utimes(file, time, time);
  }
  await f.run();
  const names = await fs.readdir(f.cache);
  assert.ok(!names.includes(path.basename(old)), "an old sun cache stayed");
  assert.ok(names.includes(path.basename(recent)), "a week-old sun cache was removed");
  assert.ok(names.includes(path.basename(other)), "only sun caches are pruned");
});

test("aurora caches NOAA OVATION globally, isolates User-Agent, honours the 15m floor and preserves valid caches", async t => {
  const f = await fixture(t);
  const lastModified = "Mon, 07 Dec 2026 18:30:00 GMT";
  const shortExpires = new Date(Date.now() + 60 * 1000).toUTCString();
  f.responses.aurora.gzip = true;
  f.responses.aurora.headers = { "Last-Modified": lastModified, Expires: shortExpires };

  // Tromsø sees overhead aurora; Mjøndalen (60°N, 10°E) sees the 63°N curtain on its northern horizon
  // from the same cached download; a quiet mid-latitude location (48°N, 10°E) reads 0.
  const tromso = await f.runAurora("69.65\n18.96\n", false, { MET_WEATHER_USER_AGENT: "personal@example.test" });
  assert.equal(tromso.stale, false);
  assert.ok(tromso.aurora.overhead > 20 && tromso.aurora.probability >= tromso.aurora.overhead);
  assert.ok(tromso.aurora.ttlSeconds > 7000 && tromso.aurora.ttlSeconds <= 7200);
  assert.equal(f.auroraHeaders[0]["user-agent"], "foamy-weather (+https://github.com/foamrider/foamy-weather)",
    "MET_WEATHER_USER_AGENT must never leak to NOAA");
  const mjondalen = await f.runAurora("60.0\n10.0\n");
  assert.equal(mjondalen.stale, false);
  assert.equal(mjondalen.aurora.probability, 10);
  assert.equal(mjondalen.aurora.overhead, 0);
  assert.equal(mjondalen.aurora.horizon, 10);
  const quiet = await f.runAurora("48.0\n10.0\n");
  assert.equal(quiet.aurora.probability, 0);

  // Even when NOAA sent a 60-second Expires (expired 4 minutes ago on a 5-minute-old cache),
  // the 15-minute floor keeps automatic requests cached without re-downloading.
  const ovationPath = path.join(f.cache, "ovation-aurora.json");
  const ovationMetaPath = path.join(f.cache, "ovation-aurora.meta");
  const fiveMinAgo = new Date(Date.now() - 5 * 60 * 1000);
  await fs.utimes(ovationPath, fiveMinAgo, fiveMinAgo);
  await fs.writeFile(ovationMetaPath, `${Math.floor(fiveMinAgo.getTime() / 1000) + 60}\n${lastModified}\n`);
  const cachedFloor = await f.runAurora("60.0\n10.0\n");
  assert.equal(cachedFloor.stale, false);
  assert.equal(cachedFloor.aurora.probability, 10);
  assert.deepEqual(f.requests, ["aurora"], "a short 60s upstream Expires does not defeat the 15m automatic floor");

  // Revalidates with If-Modified-Since when older than 15 minutes; 304 renews without re-downloading.
  const twentyMinAgo = new Date(Date.now() - 20 * 60 * 1000);
  await fs.utimes(ovationPath, twentyMinAgo, twentyMinAgo);
  await fs.writeFile(ovationMetaPath, `${Math.floor(twentyMinAgo.getTime() / 1000) + 60}\n${lastModified}\n`);
  f.responses.aurora = { body: "", notModified: true, lastModified };
  const renewed = await f.runAurora("60.0\n10.0\n");
  assert.equal(renewed.stale, false);
  assert.equal(renewed.aurora.probability, 10);
  assert.equal(f.auroraHeaders[1]["if-modified-since"], lastModified);

  // An HTTP 200 carrying an expired model timestamp (> 3 hours old) must not overwrite a usable cached grid.
  const originalCache = await fs.readFile(ovationPath, "utf8");
  await fs.utimes(ovationPath, twentyMinAgo, twentyMinAgo);
  const stalledIso = new Date(Date.now() - 4 * 3600 * 1000).toISOString();
  f.responses.aurora = {
    body: JSON.stringify({
      "Observation Time": stalledIso,
      "Forecast Time": stalledIso,
      coordinates: [[19, 70, 80]]
    })
  };
  const preserved = await f.runAurora("60.0\n10.0\n", true);
  assert.equal(preserved.stale, true, "an expired model HTTP 200 falls back to the valid cached grid");
  assert.equal(preserved.aurora.probability, 10);
  assert.ok(preserved.aurora.ttlSeconds <= 6100, "stale fallback reports remaining TTL rather than a fresh 2 hours");
  assert.equal(await fs.readFile(ovationPath, "utf8"), originalCache, "expired HTTP 200 must not clobber ovation-aurora.json");

  // Within the 2-hour nowcast window, a 503 also falls back to the cached OVATION grid with stale: true;
  // past 2 hours, it expires to aurora: null so old solar storms never linger overnight.
  f.responses.aurora = { body: "{}", status: 503 };
  const fallback = await f.runAurora("60.0\n10.0\n", true);
  assert.equal(fallback.stale, true);
  assert.equal(fallback.aurora.probability, 10);

  // A cache that crosses the 2-hour boundary while waiting for a slow 503 expires at reply time.
  const nearlyExpired = new Date(Date.now() - 7199 * 1000);
  await fs.utimes(ovationPath, nearlyExpired, nearlyExpired);
  f.responses.aurora = {
    handle(_req, res) {
      setTimeout(() => {
        res.statusCode = 503;
        res.end("{}");
      }, 1500);
    }
  };
  assert.deepEqual(await f.runAurora("60.0\n10.0\n", true), { aurora: null, stale: false },
    "cache age is re-evaluated after the HTTP request finishes");

  const threeHoursAgo = new Date(Date.now() - 3 * 3600 * 1000);
  await fs.utimes(ovationPath, threeHoursAgo, threeHoursAgo);
  assert.deepEqual(await f.runAurora("60.0\n10.0\n", true), { aurora: null, stale: false });

  // With no usable cache left, an expired-model HTTP 200 answers aurora: null without caching it.
  f.responses.aurora = {
    body: JSON.stringify({
      "Observation Time": stalledIso,
      "Forecast Time": stalledIso,
      coordinates: [[19, 70, 80]]
    })
  };
  assert.deepEqual(await f.runAurora("69.65\n18.96\n", true), { aurora: null, stale: false });
});
