#!/bin/bash
# The location helpers as processes: bin/<arch>/foamy-weather-helper, or the
# JSON argv prefix in FOAMY_HELPER (tests/fakenet.py). Network
# requests go to a loopback HTTPS stand-in, never to Nominatim.

set -euo pipefail

test_root=$(mktemp -d)
server_pid=""
trap '[[ -z $server_pid ]] || kill "$server_pid" 2>/dev/null; rm -rf "$test_root"' EXIT

plugin_root=$(cd -- "$(dirname "$0")/.." && pwd)
# helper_argv fills these through mapfile's name reference.
resolver=() location_writer=()
helper_argv() {
  mapfile -d '' -t "$1" < <(python3 "$plugin_root/tests/fakenet.py" argv "$2" </dev/null)
}
helper_argv resolver resolve-location
helper_argv location_writer location
mock_bin="$test_root/bin"
mkdir -p "$mock_bin" "$test_root/config" "$test_root/cache" "$test_root/runtime" "$test_root/net"

fail() {
  printf 'FAIL: %s\n' "$*" >&2
  exit 1
}

printf '%s\n' '{"address":{"town":"Example Town"}}' >"$test_root/net/reverse.json"
python3 "$plugin_root/tests/fakenet.py" serve "$test_root/net" &
server_pid=$!
for _ in $(seq 100); do
  [[ -e $test_root/net/port ]] && break
  sleep 0.1
done
[[ -e $test_root/net/port ]] || fail "the loopback server did not start"
for variable in http_proxy HTTP_PROXY https_proxy HTTPS_PROXY all_proxy ALL_PROXY no_proxy NO_PROXY SSL_CERT_DIR; do
  unset "$variable"
done
FOAMY_WEATHER_TEST_CONNECT="127.0.0.1:$(cat "$test_root/net/port")"
export FOAMY_WEATHER_TEST_CONNECT
export SSL_CERT_FILE="$test_root/net/ca.pem"

cat >"$mock_bin/where-am-i" <<'EOF'
#!/bin/bash
printf '%s\n' 'Latitude: 12.3456°' 'Longitude: 56.7890°'
EOF

chmod +x "$mock_bin"/*

export PATH="$mock_bin:$PATH"
export XDG_CONFIG_HOME="$test_root/config"
export XDG_STATE_HOME="$test_root/state"
export XDG_CACHE_HOME="$test_root/cache"
export WEATHER_LOCATION_RUNTIME_DIR="$test_root/runtime"
export WEATHER_GEOCLUE_COMMAND="$mock_bin/where-am-i"
location_file="$XDG_STATE_HOME/omarchy/settings/foamy-weather-location.json"
legacy_file="$XDG_CONFIG_HOME/omarchy/weather-location.local.json"
mkdir -p "$(dirname "$legacy_file")"

# Migration: a valid legacy file is copied to state once, owner-only.
"${location_writer[@]}" --migrate || fail "migrate without any file must succeed"
[[ ! -e $location_file ]] || fail "migrate without a legacy file created a location"
printf '%s\n' '{"name":"Old Town","latitude":59.91,"longitude":10.75,"extra":true}' >"$legacy_file"
chmod 644 "$legacy_file"
"${location_writer[@]}" --migrate || fail "migrate failed"
jq -e '. == {name: "Old Town", latitude: 59.91, longitude: 10.75}' "$location_file" >/dev/null \
  || fail "legacy location was not migrated"
[[ $(stat -c %a "$location_file") == 600 ]] || fail "migrated location must be owner-only"
jq -e '.extra == true' "$legacy_file" >/dev/null || fail "migration discarded extra legacy data"
[[ -z $(find "$XDG_STATE_HOME/omarchy/settings" -name '.*') ]] || fail "migrate left a temp file"

# Both present: the state file wins. A legacy file that holds another place
# (rewritten after a downgrade, say) is kept; one with the same place goes.
printf '%s\n' '{"name":"Newer","latitude":1,"longitude":2}' >"$legacy_file"
"${location_writer[@]}" --migrate || fail "migrate with both files failed"
jq -e '.name == "Old Town"' "$location_file" >/dev/null || fail "legacy location replaced the state location"
jq -e '.name == "Newer"' "$legacy_file" >/dev/null || fail "a different legacy location was removed"
printf '%s\n' '{"longitude":10.75,"name":"Old Town","latitude":59.91,"extra":1}' >"$legacy_file"
"${location_writer[@]}" --migrate || fail "migrate with the same location failed"
jq -e '.extra == 1' "$legacy_file" >/dev/null || fail "migration discarded an edit to the same place"

# An invalid legacy file is left alone, and so is an unreadable state file.
rm -f "$location_file" "$legacy_file"
printf '%s\n' '{"name":"Broken","latitude":91,"longitude":2}' >"$legacy_file"
"${location_writer[@]}" --migrate || fail "migrate with an invalid legacy file must succeed"
[[ ! -e $location_file ]] || fail "invalid legacy location was migrated"
jq -e '.name == "Broken"' "$legacy_file" >/dev/null || fail "invalid legacy location was changed"
printf '%s\n' '{"name":"Old","latitude":1,"longitude":2}' >"$legacy_file"
printf '%s\n' '{broken' >"$location_file"
"${location_writer[@]}" --migrate || fail "migrate with an invalid state file must succeed"
[[ $(cat "$location_file") == '{broken' ]] || fail "invalid state location was overwritten"
jq -e '.name == "Old"' "$legacy_file" >/dev/null || fail "legacy location removed without a valid state location"
rm -f "$location_file" "$legacy_file"

# Usage errors: exit 2, nothing written or removed. `--clear` had no caller
# and was removed; it must not delete the files any more.
printf '%s\n' '{"name":"Old","latitude":1,"longitude":2}' >"$legacy_file"
for usage in "--bogus" "--set extra" "--clear"; do
  set +e
  # shellcheck disable=SC2086
  "${location_writer[@]}" $usage </dev/null 2>/dev/null
  status=$?
  set -e
  [[ $status == 2 ]] || fail "usage error '$usage' must exit 2 (got $status)"
done
[[ ! -e $location_file ]] || fail "a usage error wrote a location"
[[ -e $legacy_file ]] || fail "a usage error removed the legacy location"
rm -f "$legacy_file"

geoclue=$("${resolver[@]}" --force)
jq -e '
  .name == "Example Town"
  and .latitude == 12.35
  and .longitude == 56.79
  and .source == "geoclue"' <<<"$geoclue" >/dev/null || fail "GeoClue location was not resolved and rounded to about 1 km"

cached=$("${resolver[@]}")
jq -e '.name == "Example Town" and .source == "geoclue-cache"' <<<"$cached" >/dev/null \
  || fail "fresh GeoClue location was not read from cache"
requests=$(wc -l <"$test_root/net/requests")
# The label cache answers a forced lookup of the same place.
"${resolver[@]}" --force >/dev/null
[[ $(wc -l <"$test_root/net/requests") == "$requests" ]] || fail "a cached place name was requested again"

# Caches dated in the future (the clock was set back) have no known age:
# GeoClue is asked again for the position and Nominatim for the place name.
position_cache="$WEATHER_LOCATION_RUNTIME_DIR/current-location.json"
printf '%s\n' '{"name":"Old Place","latitude":1.00,"longitude":2.00,"source":"geoclue"}' >"$position_cache"
touch -d tomorrow "$position_cache"
future_position=$("${resolver[@]}")
jq -e '.name == "Example Town" and .latitude == 12.35 and .source == "geoclue"' <<<"$future_position" >/dev/null \
  || fail "a position cache dated in the future was used: $future_position"
label_cache="$XDG_CACHE_HOME/omarchy-weather/location-$(printf '%s' 12.35_56.79 | sha256sum | cut -d' ' -f1).json"
[[ -f $label_cache ]] || fail "the place name was not cached at $label_cache"
printf '%s\n' '{"name":"Old Label"}' >"$label_cache"
touch -d tomorrow "$label_cache"
requests=$(wc -l <"$test_root/net/requests")
future_label=$("${resolver[@]}" --force)
jq -e '.name == "Example Town"' <<<"$future_label" >/dev/null \
  || fail "a place name cache dated in the future was used: $future_label"
[[ $(wc -l <"$test_root/net/requests") == $((requests + 1)) ]] \
  || fail "a place name cache dated in the future did not ask Nominatim"

unavailable=$(WEATHER_GEOCLUE_COMMAND="$test_root/missing" "${resolver[@]}" --force)
jq -e '.error == "Could not find automatic location"' <<<"$unavailable" >/dev/null \
  || fail "unavailable GeoClue must report an error"

# No private runtime directory: fail instead of falling back to /tmp.
no_runtime=$(env -u XDG_RUNTIME_DIR -u WEATHER_LOCATION_RUNTIME_DIR "${resolver[@]}" --force)
jq -e '.error == "Automatic location needs XDG_RUNTIME_DIR"' <<<"$no_runtime" >/dev/null \
  || fail "missing XDG_RUNTIME_DIR must not fall back to /tmp"
mkdir -m 700 "$test_root/xdg-runtime"
from_xdg=$(env -u WEATHER_LOCATION_RUNTIME_DIR XDG_RUNTIME_DIR="$test_root/xdg-runtime" "${resolver[@]}" --force)
jq -e '.source == "geoclue"' <<<"$from_xdg" >/dev/null || fail "XDG_RUNTIME_DIR was not used"
[[ -f $test_root/xdg-runtime/omarchy-weather-$UID/current-location.json ]] \
  || fail "the position must live in \$XDG_RUNTIME_DIR/omarchy-weather-\$UID"
ln -s "$test_root/runtime" "$test_root/runtime-link"
linked=$(WEATHER_LOCATION_RUNTIME_DIR="$test_root/runtime-link" "${resolver[@]}" --force)
jq -e '.error == "Automatic location storage is not private"' <<<"$linked" >/dev/null \
  || fail "a symlinked runtime directory must be refused"
unknown=$("${resolver[@]}" --bogus)
jq -e '.error == "Unknown option: %1" and .values == ["--bogus"]' <<<"$unknown" >/dev/null \
  || fail "errors must be English keys with separate values"
printf '%s\n' "Weather location tests passed."
