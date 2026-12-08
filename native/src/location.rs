//! `location --set | --migrate`: the searched place
//! (weather-location.sh).

use std::ffi::OsString;
use std::fs::File;
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::process::ExitCode;

use rustix::fs::{self as rfs, AtFlags, Mode, OFlags};
use rustix::io::Errno;
use serde_json::Value;

use crate::settings::LOCATION_LIMIT;
use crate::util;

const USAGE: &str = "Usage: foamy-weather-helper location --set < location.json | --migrate";

struct Paths {
    state_root: PathBuf,
    location: PathBuf,
    legacy: PathBuf,
}

fn paths() -> Paths {
    // The searched place is state, next to Omarchy's own weather.json.
    // Older versions kept it in config; --migrate copies it.
    let state_root = util::xdg("STATE", ".local/state").join("omarchy/settings");
    Paths {
        location: state_root.join("foamy-weather-location.json"),
        legacy: util::xdg("CONFIG", ".config").join("omarchy/weather-location.local.json"),
        state_root,
    }
}

/// The script's `read_location`: one JSON object with a non-empty string
/// `name` and numeric coordinates in range, as the line to store.
fn read_location(data: &[u8]) -> Option<String> {
    let doc = util::parse_one(data)?;
    let name = doc.get("name")?.as_str().filter(|n| !n.is_empty())?;
    let number = |key: &str, bound: f64| {
        doc.get(key)
            .filter(|v| v.is_number())
            .filter(|v| v.as_f64().is_some_and(|x| (-bound..=bound).contains(&x)))
            .map(Value::to_string)
    };
    let latitude = number("latitude", 90.0)?;
    let longitude = number("longitude", 180.0)?;
    Some(format!(
        "{{\"name\":{},\"latitude\":{latitude},\"longitude\":{longitude}}}",
        util::json_string(name)
    ))
}

fn read_location_file(path: &Path) -> io::Result<Option<String>> {
    match foamy_helper::fs::read_file_limited(path, LOCATION_LIMIT) {
        Ok(data) => Ok(read_location(&data)),
        Err(error)
            if error.kind() == io::ErrorKind::NotFound
                || foamy_helper::io::is_over_limit(&error) =>
        {
            Ok(None)
        }
        Err(error) => Err(error),
    }
}

/// Links an owner-only copy into place; fails if `path` exists (the
/// script's `ln -T`), so a concurrent `--set` is never replaced.
fn write_no_clobber(dir: &Path, path: &Path, data: &[u8]) -> io::Result<()> {
    let name = path.file_name().ok_or(io::ErrorKind::InvalidInput)?;
    let dirfd = rfs::open(
        dir,
        OFlags::RDONLY | OFlags::DIRECTORY | OFlags::CLOEXEC,
        Mode::empty(),
    )?;
    let mut temp = None;
    for attempt in 0..64 {
        let candidate = format!(".foamy-weather-location.{}-{attempt}", std::process::id());
        let flags =
            OFlags::WRONLY | OFlags::CREATE | OFlags::EXCL | OFlags::NOFOLLOW | OFlags::CLOEXEC;
        match rfs::openat(
            &dirfd,
            candidate.as_str(),
            flags,
            Mode::from_raw_mode(0o600),
        ) {
            Ok(fd) => {
                temp = Some((candidate, fd));
                break;
            }
            Err(Errno::EXIST) => continue,
            Err(error) => return Err(error.into()),
        }
    }
    let (temp, fd) = temp.ok_or(io::ErrorKind::AlreadyExists)?;
    let result = (|| -> io::Result<()> {
        rfs::fchmod(&fd, Mode::from_raw_mode(0o600))?;
        let mut file = File::from(fd);
        file.write_all(data)?;
        file.sync_all()?;
        rfs::linkat(&dirfd, temp.as_str(), &dirfd, name, AtFlags::empty())?;
        Ok(())
    })();
    let _ = rfs::unlinkat(&dirfd, temp.as_str(), AtFlags::empty());
    result?;
    rfs::fsync(&dirfd)?;
    Ok(())
}

fn migrate(paths: &Paths) -> ExitCode {
    // Copy without unlinking: the legacy path can be edited or replaced at
    // any time, even between a final comparison and unlink.
    if util::exists(&paths.location) {
        return ExitCode::SUCCESS;
    }
    let location = match read_location_file(&paths.legacy) {
        Ok(Some(location)) => location,
        Ok(None) => return ExitCode::SUCCESS,
        Err(error) => {
            eprintln!("Could not read the legacy location: {}", error.kind());
            return ExitCode::FAILURE;
        }
    };
    let written = std::fs::create_dir_all(&paths.state_root).and_then(|()| {
        write_no_clobber(
            &paths.state_root,
            &paths.location,
            format!("{location}\n").as_bytes(),
        )
    });
    // A concurrent writer may have installed its own valid location first.
    if (written.is_ok() || written.is_err_and(|error| error.kind() == io::ErrorKind::AlreadyExists))
        && matches!(read_location_file(&paths.location), Ok(Some(_)))
    {
        return ExitCode::SUCCESS;
    }
    eprintln!("Could not migrate the saved location");
    ExitCode::FAILURE
}

fn set(paths: &Paths) -> ExitCode {
    // The whole location stays in stdin, never in argv.
    let location = foamy_helper::io::read_stdin_limited(LOCATION_LIMIT)
        .ok()
        .and_then(|data| read_location(&data));
    let Some(location) = location else {
        eprintln!("Invalid location");
        return ExitCode::from(2);
    };
    let written = std::fs::create_dir_all(&paths.state_root)
        .and_then(|()| util::write_private(&paths.location, format!("{location}\n").as_bytes()));
    match written {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            eprintln!("Could not save the location: {error}");
            ExitCode::FAILURE
        }
    }
}

pub fn main(args: &[OsString]) -> ExitCode {
    let paths = paths();
    let action = args.first().map(|a| a.as_os_str());
    match action.and_then(|a| a.to_str()) {
        Some("--migrate") if args.len() == 1 => migrate(&paths),
        Some("--set") if args.len() == 1 => set(&paths),
        _ => {
            eprintln!("{USAGE}");
            ExitCode::from(2)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn migration_reports_a_legacy_read_failure() {
        let root =
            std::env::temp_dir().join(format!("foamy-weather-read-error-{}", std::process::id()));
        std::fs::create_dir(&root).unwrap();
        let config = root.join("config");
        std::fs::write(&config, b"user data").unwrap();
        // A regular file in the parent path makes open fail even when run as root.
        let paths = Paths {
            legacy: config.join("legacy.json"),
            location: root.join("location.json"),
            state_root: root.clone(),
        };
        let result = migrate(&paths);
        let preserved = std::fs::read(config).unwrap();
        let created = paths.location.exists();
        std::fs::remove_dir_all(root).unwrap();
        assert_eq!(result, ExitCode::FAILURE);
        assert_eq!(preserved, b"user data");
        assert!(!created);
    }

    #[test]
    fn migration_reports_a_failed_write_and_preserves_the_legacy_file() {
        let root =
            std::env::temp_dir().join(format!("foamy-weather-migration-{}", std::process::id()));
        std::fs::create_dir(&root).unwrap();
        let paths = Paths {
            state_root: root.clone(),
            location: root.join("location.json"),
            legacy: root.join("legacy.json"),
        };
        let original = br#"{"name":"Town","latitude":1,"longitude":2,"note":"my edit"}"#;
        std::fs::write(&paths.legacy, original).unwrap();
        // Occupy every temporary name, independently of the user's privileges.
        for attempt in 0..64 {
            std::fs::write(
                root.join(format!(
                    ".foamy-weather-location.{}-{attempt}",
                    std::process::id()
                )),
                b"",
            )
            .unwrap();
        }
        let result = migrate(&paths);
        let preserved = std::fs::read(&paths.legacy).unwrap();
        let created = paths.location.exists();
        std::fs::remove_dir_all(root).unwrap();
        assert_eq!(result, ExitCode::FAILURE);
        assert!(!created);
        assert_eq!(preserved, original);
    }

    #[test]
    fn locations_are_validated_and_normalised() {
        assert_eq!(
            read_location(
                br#"{"latitude":59.91,"extra":true,"name":"Old Town","longitude":10.75}"#
            )
            .as_deref(),
            Some(r#"{"name":"Old Town","latitude":59.91,"longitude":10.75}"#)
        );
        assert_eq!(
            read_location(b"{\"name\":\"Example\\nTown\",\"latitude\":-90,\"longitude\":180}")
                .as_deref(),
            Some(r#"{"name":"Example\nTown","latitude":-90,"longitude":180}"#)
        );
        for bad in [
            &b""[..],
            b"{broken",
            b"{}",
            b"[]",
            br#"{"name":"","latitude":1,"longitude":2}"#,
            br#"{"name":1,"latitude":1,"longitude":2}"#,
            br#"{"name":"x","latitude":"1","longitude":2}"#,
            br#"{"name":"x","latitude":91,"longitude":2}"#,
            br#"{"name":"x","latitude":1,"longitude":-180.5}"#,
            br#"{"name":"x","latitude":1}"#,
            br#"{"name":"x","latitude":1,"longitude":2} {"name":"x","latitude":1,"longitude":2}"#,
        ] {
            assert_eq!(read_location(bad), None, "{}", String::from_utf8_lossy(bad));
        }
    }
}
