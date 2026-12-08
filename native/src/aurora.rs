//! `aurora [--force]`: NOAA SWPC OVATION Prime 30-minute aurora nowcast
//! evaluated locally for the requested coordinates. Zero coordinates are sent
//! over the network: one global grid (`ovation_aurora_latest.json`) is cached
//! in `~/.cache/omarchy-weather/ovation-aurora.json` and sampled locally.

use std::ffi::OsString;
use std::process::ExitCode;
use std::time::Duration;

use serde_json::Value;

use crate::fetch::{plain_date, read_two_lines, save_meta_capped};
use crate::http::{self, Error, Request};
use crate::util;

const HOST: &str = "services.swpc.noaa.gov";
const TARGET: &str = "/json/ovation_aurora_latest.json";
const OVATION_MAX_BYTES: usize = 2 * 1024 * 1024;
const MAX_COORDINATE_ROWS: usize = 100_000;
const EXPIRES_MAX_AGE: i64 = 3600;
/// Maximum age of a cached OVATION file when NOAA cannot be reached (2 hours),
/// and maximum skew/age of the upstream model timestamp (3 hours).
const STALE_FILE_MAX_AGE: i64 = 7200;
const MODEL_TIME_WINDOW: i64 = 10800;
const CONNECT_TIMEOUT: Duration = Duration::from_secs(3);
const OVATION_TIMEOUT: Duration = Duration::from_secs(8);

pub fn main(args: &[OsString]) -> ExitCode {
    foamy_helper::process::set_umask(0o077);
    util::print_line(&run(args));
    ExitCode::SUCCESS
}

struct OvationGrid {
    model_time: i64,
    /// `181` latitude rows (`-90..=90`) × `360` longitude columns (`0..=359`).
    cells: Vec<f32>,
}

#[derive(Debug, PartialEq)]
struct Reading {
    probability: f64,
    overhead: f64,
    horizon: f64,
}

fn round1(value: f64) -> f64 {
    (value * 10.0).round() / 10.0
}

fn format_num(value: f64) -> String {
    let r = round1(value);
    if (r.fract()).abs() < 1e-9 {
        format!("{}", r as i64)
    } else {
        format!("{r:.1}")
    }
}

/// Parses an ISO 8601 / NOAA SWPC UTC timestamp (`YYYY-MM-DD[T ]HH:MM[:SS][.fff][Z|±HH:MM]`).
fn utc_timestamp(text: &str) -> Option<i64> {
    let text = text.trim();
    if !(16..=40).contains(&text.len()) || !text.is_ascii() {
        return None;
    }
    let (date_part, rest) = text
        .split_once('T')
        .or_else(|| text.split_once('t'))
        .or_else(|| text.split_once(' '))?;
    let mut date_fields = date_part.split('-');
    let year: i64 = date_fields.next()?.parse().ok()?;
    let month: u32 = date_fields.next()?.parse().ok()?;
    let day: u32 = date_fields.next()?.parse().ok()?;
    if date_fields.next().is_some() || !(1970..=9999).contains(&year) || !(1..=12).contains(&month)
    {
        return None;
    }
    let days = util::days_from_civil(year, month, day);
    if util::civil_from_days(days) != (year, month, day) {
        return None;
    }

    let (clock_and_frac, tz_offset) =
        if let Some(stripped) = rest.strip_suffix('Z').or_else(|| rest.strip_suffix('z')) {
            (stripped, 0_i64)
        } else if let Some(idx) = rest.rfind(['+', '-']) {
            let (left, right) = rest.split_at(idx);
            let sign = if right.starts_with('-') {
                -1_i64
            } else {
                1_i64
            };
            let digits = &right[1..];
            let (zh, zm): (i64, i64) = if let Some((h, m)) = digits.split_once(':') {
                if h.len() != 2
                    || m.len() != 2
                    || !h.bytes().all(|b| b.is_ascii_digit())
                    || !m.bytes().all(|b| b.is_ascii_digit())
                {
                    return None;
                }
                (h.parse().ok()?, m.parse().ok()?)
            } else if digits.len() == 4 && digits.bytes().all(|b| b.is_ascii_digit()) {
                (digits[..2].parse().ok()?, digits[2..].parse().ok()?)
            } else {
                return None;
            };
            if zh > 23 || zm > 59 {
                return None;
            }
            (left, sign * (zh * 3600 + zm * 60))
        } else {
            (rest, 0_i64)
        };

    let clock_part = match clock_and_frac.split_once('.') {
        Some((clock, frac)) => {
            if frac.is_empty() || !frac.bytes().all(|b| b.is_ascii_digit()) {
                return None;
            }
            clock
        }
        None => clock_and_frac,
    };

    let mut time_fields = clock_part.split(':');
    let hour: i64 = time_fields.next()?.parse().ok()?;
    let minute: i64 = time_fields.next()?.parse().ok()?;
    let second: i64 = match time_fields.next() {
        Some(sec) => sec.parse().ok()?,
        None => 0,
    };
    if time_fields.next().is_some()
        || !(0..24).contains(&hour)
        || !(0..60).contains(&minute)
        || !(0..=60).contains(&second)
    {
        return None;
    }

    Some(days * 86400 + hour * 3600 + minute * 60 + second - tz_offset)
}

fn parse_ovation(data: &[u8]) -> Option<OvationGrid> {
    if data.is_empty() || data.len() > OVATION_MAX_BYTES {
        return None;
    }
    let doc = util::parse_one(data)?;
    let obj = doc.as_object()?;
    let model_time = obj
        .get("Forecast Time")
        .and_then(Value::as_str)
        .and_then(utc_timestamp)
        .or_else(|| {
            obj.get("Observation Time")
                .and_then(Value::as_str)
                .and_then(utc_timestamp)
        })?;
    let rows = obj.get("coordinates")?.as_array()?;
    if rows.is_empty() || rows.len() > MAX_COORDINATE_ROWS {
        return None;
    }

    let mut cells = vec![0.0_f32; 360 * 181];
    for row in rows {
        let triple = row.as_array()?;
        if triple.len() != 3 {
            return None;
        }
        let (lon, lat, val) = (
            triple[0].as_f64()?,
            triple[1].as_f64()?,
            triple[2].as_f64()?,
        );
        if !lon.is_finite()
            || !lat.is_finite()
            || !val.is_finite()
            || !(-180.0..=360.0).contains(&lon)
            || !(-90.0..=90.0).contains(&lat)
            || !(0.0..=1000.0).contains(&val)
        {
            return None;
        }
        let xi = (lon.rem_euclid(360.0).round() as usize) % 360;
        let yi = ((lat.round() as i32) + 90).clamp(0, 180) as usize;
        let slot = &mut cells[yi * 360 + xi];
        let clamped = val.clamp(0.0, 100.0) as f32;
        if clamped > *slot {
            *slot = clamped;
        }
    }
    Some(OvationGrid { model_time, cells })
}

impl OvationGrid {
    fn sample(&self, lon: f64, lat: f64) -> f64 {
        let x = lon.rem_euclid(360.0);
        let y = (lat + 90.0).clamp(0.0, 180.0);
        let x0 = (x.floor() as usize) % 360;
        let x1 = (x0 + 1) % 360;
        let y0 = (y.floor() as usize).min(180);
        let y1 = (y0 + 1).min(180);
        let tx = x - x.floor();
        let ty = y - y.floor();
        let c00 = self.cells[y0 * 360 + x0] as f64;
        let c10 = self.cells[y0 * 360 + x1] as f64;
        let c01 = self.cells[y1 * 360 + x0] as f64;
        let c11 = self.cells[y1 * 360 + x1] as f64;
        let top = c00 + (c10 - c00) * tx;
        let bot = c01 + (c11 - c01) * tx;
        top + (bot - top) * ty
    }

    /// Evaluates overhead aurora plus a poleward viewing arc (110–250 km
    /// altitude curtains visible 1°–4° poleward above the northern/southern horizon).
    fn evaluate(&self, lat: f64, lon: f64) -> Reading {
        let overhead = self.sample(lon, lat);
        let mut horizon = 0.0_f64;
        if lat.abs() >= 35.0 {
            let pole_dir = if lat >= 0.0 { 1.0 } else { -1.0 };
            for (step, weight) in [(1.0, 0.80), (2.0, 0.60), (3.0, 0.40), (4.0, 0.22)] {
                let target_lat = (lat + pole_dir * step).clamp(-89.5, 89.5);
                for dlon in [-2.0, 0.0, 2.0] {
                    horizon = horizon.max(self.sample(lon + dlon, target_lat) * weight);
                }
            }
        }
        let probability = overhead.max(horizon);
        Reading {
            probability: round1(probability),
            overhead: round1(overhead),
            horizon: round1(horizon),
        }
    }
}

enum Download {
    Fresh(http::Response, OvationGrid),
    NotModified(http::Response),
    Failed,
}

fn valid_model_time(grid: &OvationGrid, now: i64) -> bool {
    (now - grid.model_time).abs() <= MODEL_TIME_WINDOW
}

fn download_ovation(last_modified: Option<&str>) -> Download {
    let request = Request {
        host: HOST,
        target: TARGET,
        user_agent: util::DEFAULT_USER_AGENT,
        if_modified_since: last_modified,
        connect_timeout: CONNECT_TIMEOUT,
        timeout: OVATION_TIMEOUT,
        limit: OVATION_MAX_BYTES,
    };
    match http::get(&request) {
        Ok(response) if response.status == 304 => Download::NotModified(response),
        Ok(response) => match parse_ovation(&response.body) {
            Some(grid) if valid_model_time(&grid, util::now()) => Download::Fresh(response, grid),
            _ => Download::Failed,
        },
        Err(
            Error::Unsupported
            | Error::Timeout
            | Error::Status(_)
            | Error::TooLarge
            | Error::Failed(_),
        ) => Download::Failed,
    }
}

fn null_reply() -> String {
    "{\"aurora\":null,\"stale\":false}".to_string()
}

fn run(args: &[OsString]) -> String {
    let force = match args {
        [] => false,
        [mode] if mode == "--force" => true,
        _ => return null_reply(),
    };
    let Some((lat_raw, lon_raw)) = read_two_lines(&mut std::io::stdin().lock()) else {
        return null_reply();
    };
    let Some((latitude, longitude)) = util::coordinates(&lat_raw, &lon_raw) else {
        return null_reply();
    };

    let root = util::cache_root();
    if util::private_dir(&root, true).is_err() {
        return null_reply();
    }
    let cache_path = root.join("ovation-aurora.json");
    let meta_path = root.join("ovation-aurora.meta");

    let cache_max_age = util::env_seconds("MET_WEATHER_AURORA_CACHE_MAX_AGE", 900);
    let force_min_age = util::env_seconds("MET_WEATHER_FORCE_MIN_AGE", 60);
    let now = util::now();

    let cached_entry = util::read_regular(&cache_path, OVATION_MAX_BYTES as u64).and_then(|c| {
        parse_ovation(&c.data)
            .filter(|grid| valid_model_time(grid, now))
            .map(|grid| (c, grid))
    });

    let mut fresh = false;
    let mut cached_age = i64::MAX;
    let mut cached_last_modified = String::new();
    if let Some((cache, _)) = &cached_entry {
        let age = now - cache.mtime.tv_sec;
        cached_age = age;
        let meta = util::read_regular(&meta_path, 4096)
            .map(|m| String::from_utf8_lossy(&m.data).into_owned())
            .unwrap_or_default();
        let mut lines = meta.split('\n');
        let expires = lines
            .next()
            .filter(|e| !e.is_empty() && e.bytes().all(|b| b.is_ascii_digit()))
            .and_then(|e| e.parse::<i64>().ok());
        cached_last_modified = plain_date(lines.next().unwrap_or(""))
            .unwrap_or("")
            .to_string();
        // NOAA's CDN can advertise a 1-minute Expires on a 30-40 minute forecast;
        // enforce cache_max_age as a floor for automatic requests.
        fresh = if age < 0 {
            false
        } else if force {
            age < force_min_age
        } else {
            age < cache_max_age || expires.is_some_and(|e| now < e)
        };
    }

    let mut stale = false;
    let active_grid = if fresh {
        cached_entry.map(|(_, grid)| (grid, cached_age.max(0)))
    } else {
        let validator = (cached_entry.is_some()
            && (0..=STALE_FILE_MAX_AGE).contains(&cached_age)
            && !cached_last_modified.is_empty())
        .then_some(cached_last_modified.as_str());
        match download_ovation(validator) {
            Download::Fresh(response, grid) => {
                if util::write_private(&cache_path, &response.body).is_ok() {
                    save_meta_capped(&meta_path, &response, "", util::now(), EXPIRES_MAX_AGE);
                }
                Some((grid, 0))
            }
            Download::NotModified(response) if cached_entry.is_some() => {
                let _ = util::set_times(&cache_path, None);
                save_meta_capped(
                    &meta_path,
                    &response,
                    &cached_last_modified,
                    util::now(),
                    EXPIRES_MAX_AGE,
                );
                cached_entry.map(|(_, grid)| (grid, 0))
            }
            Download::NotModified(_) | Download::Failed => {
                if (0..=STALE_FILE_MAX_AGE).contains(&cached_age) {
                    stale = true;
                    cached_entry.map(|(_, grid)| (grid, cached_age.max(0)))
                } else {
                    None
                }
            }
        }
    };

    let eval_now = util::now();
    let Some((grid, used_age)) = active_grid.filter(|(g, _)| valid_model_time(g, eval_now)) else {
        return null_reply();
    };
    let file_ttl = (STALE_FILE_MAX_AGE - used_age).clamp(0, STALE_FILE_MAX_AGE);
    let model_ttl =
        (MODEL_TIME_WINDOW - (eval_now - grid.model_time).max(0)).clamp(0, MODEL_TIME_WINDOW);
    let ttl_seconds = file_ttl.min(model_ttl);
    if ttl_seconds <= 0 {
        return null_reply();
    }

    let reading = grid.evaluate(latitude, longitude);
    format!(
        "{{\"aurora\":{{\"probability\":{},\"overhead\":{},\"horizon\":{},\"ttlSeconds\":{ttl_seconds}}},\"stale\":{stale}}}",
        format_num(reading.probability),
        format_num(reading.overhead),
        format_num(reading.horizon)
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_iso_and_swpc_utc_timestamps() {
        assert_eq!(utc_timestamp("1970-01-01T00:00:00Z"), Some(0));
        assert_eq!(utc_timestamp("2026-12-07T18:55:00Z"), Some(1796669700));
        assert_eq!(utc_timestamp("2026-12-07 18:55:00"), Some(1796669700));
        assert_eq!(utc_timestamp("2026-12-07T18:55Z"), Some(1796669700));
        assert_eq!(utc_timestamp("2026-12-07T19:55:00+01:00"), Some(1796669700));
        assert_eq!(utc_timestamp("2026-12-07T18:55:00.250Z"), Some(1796669700));
        for bad in [
            "",
            "yesterday",
            "2026-02-30T12:00:00Z",
            "2026-13-01T12:00:00Z",
            "2026-12-07T25:00:00Z",
            "2026-12-07T18:55:00.badZ",
            "2026-12-08T18:55:00+€1",
            "2026-12-07T18:55:00+0é0",
            "2026-12-07T18:55:00+1:00",
        ] {
            assert_eq!(utc_timestamp(bad), None, "{bad}");
        }
    }

    #[test]
    fn validates_ovation_documents_and_samples_overhead_and_poleward_horizon() {
        let doc = br#"{
            "Observation Time": "2026-12-07T18:55:00Z",
            "Forecast Time": "2026-12-07T19:35:00Z",
            "Data Format": "[Longitude, Latitude, Aurora]",
            "coordinates": [
                [10, 60, 0],
                [10, 63, 25],
                [19, 70, 34],
                [359, 60, 20],
                [0, 60, 30]
            ]
        }"#;
        let grid = parse_ovation(doc).expect("valid OVATION document");
        assert_eq!(grid.model_time, 1796672100);

        // Tromsø (~69.65°N, 18.96°E) sees strong overhead aurora.
        let tromso = grid.evaluate(69.65, 18.96);
        assert!(tromso.overhead > 20.0 && tromso.probability >= tromso.overhead);

        // Mjøndalen (~60°N, 10°E) has 0 overhead, but sees the 25% curtain 3° north (25 * 0.40 = 10).
        let mjondalen = grid.evaluate(60.0, 10.0);
        assert_eq!(mjondalen.overhead, 0.0);
        assert_eq!(mjondalen.horizon, 10.0);
        assert_eq!(mjondalen.probability, 10.0);

        // Prime-meridian wrap (-0.5° = 359.5°E) interpolates smoothly between 359° (20) and 0° (30).
        let greenwich = grid.evaluate(60.0, -0.5);
        assert_eq!(greenwich.overhead, 25.0);

        // Quiet mid-latitude point far from any active cell reads 0.
        assert_eq!(
            grid.evaluate(48.0, 10.0),
            Reading {
                probability: 0.0,
                overhead: 0.0,
                horizon: 0.0
            }
        );

        for bad in [
            &br#"{}"#[..],
            br#"{"Forecast Time":"2026-12-07T19:35:00Z","coordinates":[]}"#,
            br#"{"Forecast Time":"bad","coordinates":[[10,60,5]]}"#,
            br#"{"Forecast Time":"2026-12-07T19:35:00Z","coordinates":[[10,95,5]]}"#,
            br#"{"Forecast Time":"2026-12-07T19:35:00Z","coordinates":[[10,60,-1]]}"#,
            br#"{"Forecast Time":"2026-12-07T19:35:00Z","coordinates":[[10,60]]}"#,
        ] {
            assert!(
                parse_ovation(bad).is_none(),
                "{}",
                String::from_utf8_lossy(bad)
            );
        }
    }
}
