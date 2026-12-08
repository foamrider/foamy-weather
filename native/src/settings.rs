//! Read-only snapshots of the files watched by Service and WeatherService.
use std::ffi::OsString;
use std::fs::OpenOptions;
use std::io::{self, Write};
use std::os::unix::fs::OpenOptionsExt;
use std::path::Path;
use std::process::ExitCode;

pub const LOCATION_LIMIT: u64 = 64 * 1024;
const SHELL_LIMIT: u64 = 1024 * 1024;

fn snapshot(path: &Path) -> io::Result<String> {
    let limit = match path.file_name().and_then(|name| name.to_str()) {
        Some("shell.json") => SHELL_LIMIT,
        Some("foamy-weather-location.json" | "weather.json") => LOCATION_LIMIT,
        _ => return Err(io::ErrorKind::InvalidInput.into()),
    };
    // Omarchy config can be symlinked. Check the open target; a FIFO must
    // neither block on open nor be read as a settings file.
    let file = OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NONBLOCK | libc::O_NOCTTY)
        .open(path)?;
    if !file.metadata()?.is_file() {
        return Err(io::ErrorKind::InvalidInput.into());
    }
    foamy_helper::io::read_limited_string(file, limit)
}

pub fn main(args: &[OsString]) -> ExitCode {
    let [path] = args else {
        return ExitCode::from(2);
    };
    match snapshot(Path::new(path)) {
        Ok(text) if io::stdout().lock().write_all(text.as_bytes()).is_ok() => ExitCode::SUCCESS,
        Err(error) if error.kind() == io::ErrorKind::NotFound => ExitCode::from(3),
        _ => ExitCode::FAILURE,
    }
}
