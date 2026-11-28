#!/bin/bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
export PATH="$HOME/.cargo/bin:/usr/bin:/bin:/usr/sbin:/sbin:/opt/homebrew/bin:/usr/local/bin"

BIN="${CLOAK_BROWSER_BIN:-$HOME/.cloakbrowser/current/Chromium.app/Contents/MacOS/Chromium}"
RUNTIME_SHA_FILE="$HOME/.cloakbrowser/current.sha256"
DEFAULT_SHA_FILE="$ROOT/packaging/cloakbrowser-current.sha256"
SHA_FILE="${CLOAK_BROWSER_SHA_FILE:-}"
if [[ -z "$SHA_FILE" && -f "$RUNTIME_SHA_FILE" ]]; then
  SHA_FILE="$RUNTIME_SHA_FILE"
fi
if [[ -z "$SHA_FILE" ]]; then
  SHA_FILE="$DEFAULT_SHA_FILE"
fi
ACCOUNT_NAME="${CLOAK_VERIFY_ACCOUNT:-challenge-smoke-9i}"

fail() {
  printf 'FAIL: %s\n' "$*" >&2
  exit 1
}

require_file() {
  [[ -f "$1" ]] || fail "missing file: $1"
}

require_executable() {
  [[ -x "$1" ]] || fail "not executable: $1"
}

require_executable "$BIN"
bin_dir="$(cd "$(dirname "$BIN")" && pwd -P)"
engine_dir="${bin_dir%/Chromium.app/Contents/MacOS}"
if [[ -e "$engine_dir/.notrace-independent-engine.json" ]]; then
  node "$ROOT/packaging/verify-independent-runtime.mjs" "$engine_dir"
  unset CLOAKBROWSER_LICENSE_KEY CLOAKBROWSER_LICENSE_STATUS_FILE
elif [[ "$engine_dir" == *-pro || "$engine_dir" == *-pro-notrace ]]; then
  license_file="${CLOAKBROWSER_LICENSE_FILE:-${CLOAKBROWSER_CACHE_DIR:-$HOME/.cloakbrowser}/license.key}"
  if [[ -z "${CLOAKBROWSER_LICENSE_KEY:-}" && -f "$license_file" && ! -L "$license_file" ]]; then
    IFS= read -r CLOAKBROWSER_LICENSE_KEY < "$license_file" || true
    export CLOAKBROWSER_LICENSE_KEY
  fi
fi

if [[ -n "${CLOAK_BROWSER_EXPECTED_SHA256:-}" ]]; then
  expected_hash="$(printf '%s' "$CLOAK_BROWSER_EXPECTED_SHA256" | tr '[:upper:]' '[:lower:]')"
  [[ "$expected_hash" =~ ^[0-9a-f]{64}$ ]] || fail "CLOAK_BROWSER_EXPECTED_SHA256 must be a 64-character SHA256"
else
  require_file "$SHA_FILE"
  expected_hash="$(awk 'NR == 1 { print $1 }' "$SHA_FILE" | tr '[:upper:]' '[:lower:]')"
fi
current_hash="$(shasum -a 256 "$BIN" | awk '{ print $1 }')"
[[ "$current_hash" == "$expected_hash" ]] || fail "CloakBrowser hash changed: got $current_hash expected $expected_hash"

tmpdir="$(mktemp -d "${TMPDIR:-/tmp}/cloak-contract.XXXXXX")"
cleanup() {
  bash "$ROOT/packaging/recycle-paths.sh" "$tmpdir"
}
trap cleanup EXIT

# CloakBrowser 0.7+ requires a per-launch denial-status path for keyed Pro
# binaries. Without it the binary can keep the CDP page target alive while a
# license decision is pending, which looks like a hung self-test. Older builds
# ignore this variable.
export CLOAKBROWSER_LICENSE_STATUS_FILE="$tmpdir/license-status.json"

export CLOAK_ACCOUNT_BASE="$tmpdir/accounts"
mkdir -p "$CLOAK_ACCOUNT_BASE"

cargo build -p cloak-cli >/dev/null

"$ROOT/target/debug/cloak" account create "$ACCOUNT_NAME" --json >/dev/null

LOCALE=1 "$ROOT/target/debug/cloak" launch "$ACCOUNT_NAME" --dry-run --json > "$tmpdir/rust-plan.json"
LOCALE=1 DRY_RUN=1 "$ROOT/packaging/launch-account.sh" "$ACCOUNT_NAME" > "$tmpdir/bash-dry-run.txt"

node - "$tmpdir/rust-plan.json" "$tmpdir/identity-mode" <<'NODE'
const fs = require("fs");
const plan = JSON.parse(fs.readFileSync(process.argv[2], "utf8"));
const argv = plan.argv || [];
const joined = argv.join("\n");
function assert(condition, message) {
  if (!condition) {
    console.error(`FAIL: ${message}`);
    process.exit(1);
  }
}
assert(argv.some((arg) => arg.startsWith("--user-data-dir=")), "missing --user-data-dir");
assert(plan.runtime?.blocks_launch === false, "selected runtime is blocked by the core provenance/TCC gate");
assert((plan.privacy_failures || []).length === 0, "core launch privacy preflight did not pass");
assert(argv.some((arg) => arg.startsWith("--fingerprint=")), "missing --fingerprint");
assert(argv.includes("--fingerprint-platform=macos"), "missing --fingerprint-platform=macos");
const independent = argv.includes("--uxr-synthetic-device-tests=true");
const keyless145 = plan.identity?.engine_version === "145.0.7632.109.2";
const nativeIdentity = !independent && !keyless145 && !argv.some((arg) => arg.startsWith("--user-agent="));
fs.writeFileSync(process.argv[3], independent ? "independent\n" : keyless145 ? "keyless145\n" : nativeIdentity ? "native\n" : "legacy\n");
if (nativeIdentity || independent || keyless145) {
  assert(!argv.some((arg) => arg.startsWith("--user-agent=")), "modern engine must keep native --user-agent");
} else {
  assert(argv.some((arg) => arg.startsWith("--user-agent=Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)")), "legacy engine missing coherent macOS --user-agent");
}
assert(argv.some((arg) => arg.startsWith("--load-extension=")), "missing --load-extension");
assert(!argv.some((arg) => arg.startsWith("--disable-extensions-except=")), "--disable-extensions-except blocks Web Store installs");
assert(argv.includes("--ip-address-space-overrides=198.18.0.0/15=public,[fdfe:dcba:9876::]/48=public"), "missing fake-IP address-space override");
assert(argv.includes("--ignore-gpu-blocklist"), "missing --ignore-gpu-blocklist");
assert(argv.includes("--test-type"), "missing bad-flags infobar suppression");
assert(!argv.includes("--enable-automation"), "must not enable Chromium automation mode");
assert(argv.includes("--disable-blink-features=AutomationControlled"), "missing AutomationControlled blink feature guard");
assert(argv.some((arg) => arg.startsWith("--fingerprint-timezone=")), "missing --fingerprint-timezone");
assert(argv.some((arg) => arg.startsWith("--lang=")), "missing --lang");
assert(argv.some((arg) => arg.startsWith("--fingerprint-locale=")), "missing --fingerprint-locale");
assert(argv.some((arg) => arg.startsWith("--accept-lang=")), "missing --accept-lang");
assert(!argv.includes("--no-sandbox"), "Chromium sandbox must remain enabled");
if (keyless145) {
  const tags = String(plan.locale || "").split(",").map(item => item.split(";", 1)[0].trim()).filter(Boolean).join(",");
  assert(tags && argv.includes(`--accept-lang=${tags}`), "keyless 145 language list contains HTTP quality weights");
  assert(argv.some(arg => /^--fingerprint-screen-width=\d+$/.test(arg)), "missing native screen width alignment");
  assert(argv.some(arg => /^--fingerprint-screen-height=\d+$/.test(arg)), "missing native screen height alignment");
}
if (independent) {
  const languages = String(plan.locale || "").split(",").map(item => item.split(";", 1)[0].trim()).filter(Boolean).join(",");
  assert(languages && argv.includes(`--uxr-languages=${languages}`), "independent locale lost fallback languages");
  assert(argv.includes("--fingerprint-hardware-concurrency=8"), "missing independent hardware profile");
  assert(argv.includes("--fingerprint-device-memory=8"), "missing independent memory profile");
  assert(argv.includes("--force-webrtc-ip-handling-policy=disable_non_proxied_udp"), "missing independent WebRTC guard");
  assert(!argv.some((arg) => arg.startsWith("--fingerprint-webrtc-ip=")), "unsupported independent WebRTC override");
  assert(!argv.includes("--no-sandbox"), "independent runtime must retain Chromium sandbox");
} else if (keyless145) {
  assert(argv.includes("--force-webrtc-ip-handling-policy=disable_non_proxied_udp"), "missing keyless proxy-only UDP guard");
  assert(!argv.some(arg => arg.startsWith("--fingerprint-webrtc-ip=")), "keyless runtime claims unverified exit-IP rewriting");
} else {
  assert(argv.some((arg) => arg.startsWith("--fingerprint-webrtc-ip=")), "missing --fingerprint-webrtc-ip");
}
for (const prefix of [
  "--fingerprint-brand=",
  "--fingerprint-brand-version=",
  "--fingerprint-gpu-vendor=",
  "--fingerprint-gpu-renderer=",
]) {
  const present = argv.some((arg) => arg.startsWith(prefix));
  assert(nativeIdentity ? !present : present, `${nativeIdentity ? "modern" : "legacy"} engine identity flag mismatch: ${prefix}`);
}
assert(nativeIdentity
  ? argv.includes("--fingerprint-platform-version=15.5.0")
  : argv.some((arg) => arg.startsWith("--fingerprint-platform-version=")),
  "macOS platformVersion flag mismatch");
assert(plan.browser_identity?.userAgent?.includes("Mac OS X 10_15_7"), "browser identity missing coherent UA");
assert(plan.browser_identity?.uaData?.platform === "macOS", "browser identity missing low-entropy UA-CH platform");
assert(plan.browser_identity?.uaData?.platformVersion === "15.5.0", "browser identity missing platformVersion");
assert(plan.browser_identity?.uaData?.architecture === "arm", "browser identity missing architecture");
assert(plan.browser_identity?.uaData?.bitness === "64", "browser identity missing bitness");
assert(Array.isArray(plan.browser_identity?.uaData?.fullVersionList), "browser identity missing fullVersionList");
assert(typeof plan.browser_identity?.uaData?.uaFullVersion === "string", "browser identity missing uaFullVersion");
assert(typeof plan.engine_major === "string" && plan.engine_major.length > 0, "missing detected engine major");
assert(typeof plan.engine_version === "string" && plan.engine_version.startsWith(`${plan.engine_major}.`), "engine version is not coherent");
assert(!Object.prototype.hasOwnProperty.call(plan.proxy || {}, "raw_url"), "proxy credentials crossed JSON boundary");
// Version consistency: UA major must match fullVersionList major
const uaMajor = plan.browser_identity?.userAgent?.match(/Chrome\/(\d+)/)?.[1];
const fvlMajor = plan.browser_identity?.uaData?.fullVersionList?.[0]?.version?.split(".")?.[0];
assert(uaMajor === fvlMajor, `UA major (${uaMajor}) != fullVersionList major (${fvlMajor})`);
assert(!joined.includes("沉浸式翻译"), "immersive translate must not be default-loaded");
assert((plan.selftest_extension_paths || []).every((path) => !path.includes("Chromium Web Store")), "headless selftest must exclude Chromium Web Store extension");
assert((plan.selftest_extension_paths || []).every((path) => !path.includes("沉浸式翻译")), "headless selftest must exclude immersive translate");
NODE

if LC_ALL=C grep -aq -- "--disable-extensions-except=" "$tmpdir/bash-dry-run.txt"; then
  fail "Bash dry-run blocks Web Store installs with --disable-extensions-except"
fi
identity_mode="$(awk 'NR == 1 { print $1 }' "$tmpdir/identity-mode")"
if [[ "$identity_mode" == "native" || "$identity_mode" == "independent" || "$identity_mode" == "keyless145" ]]; then
  if LC_ALL=C grep -aq -- "--user-agent=" "$tmpdir/bash-dry-run.txt"; then
    fail "Bash dry-run overrides modern engine user-agent"
  fi
else
  LC_ALL=C grep -aq -- "--user-agent=Mozilla/5.0" "$tmpdir/bash-dry-run.txt" || fail "Bash dry-run missing legacy --user-agent"
  LC_ALL=C grep -aq -- "10_15_7" "$tmpdir/bash-dry-run.txt" || fail "Bash dry-run missing coherent legacy macOS UA version"
fi
LC_ALL=C grep -Fq -- "--ip-address-space-overrides=198.18.0.0/15=public" "$tmpdir/bash-dry-run.txt" || fail "Bash dry-run missing IPv4 fake-IP address-space override"
LC_ALL=C grep -Fq -- "fdfe:dcba:9876::" "$tmpdir/bash-dry-run.txt" || fail "Bash dry-run missing IPv6 fake-IP address-space override"
LC_ALL=C grep -aq -- "--ignore-gpu-blocklist" "$tmpdir/bash-dry-run.txt" || fail "Bash dry-run missing --ignore-gpu-blocklist"
LC_ALL=C grep -aq -- "--test-type" "$tmpdir/bash-dry-run.txt" || fail "Bash dry-run missing bad-flags infobar suppression"
if LC_ALL=C grep -aq -- "--enable-automation" "$tmpdir/bash-dry-run.txt"; then
  fail "Bash dry-run enabled Chromium automation mode"
fi
LC_ALL=C grep -aq -- "--disable-blink-features=AutomationControlled" "$tmpdir/bash-dry-run.txt" || fail "Bash dry-run missing AutomationControlled blink feature guard"
LC_ALL=C grep -aq -- "--fingerprint-timezone=" "$tmpdir/bash-dry-run.txt" || fail "Bash dry-run missing --fingerprint-timezone"
if [[ "$identity_mode" == "independent" ]]; then
  LC_ALL=C grep -aq -- "--uxr-languages=" "$tmpdir/bash-dry-run.txt" || fail "Bash dry-run missing full independent language list"
  for flag in --uxr-synthetic-device-tests=true --uxr-native-fingerprint-noise=true --fingerprint-hardware-concurrency=8 --fingerprint-device-memory=8 --force-webrtc-ip-handling-policy=disable_non_proxied_udp; do
    LC_ALL=C grep -Fq -- "$flag" "$tmpdir/bash-dry-run.txt" || fail "Bash dry-run missing $flag"
  done
  if LC_ALL=C grep -aq -- "--fingerprint-webrtc-ip=" "$tmpdir/bash-dry-run.txt"; then
    fail "Bash dry-run advertises unsupported independent WebRTC override"
  fi
elif [[ "$identity_mode" == "keyless145" ]]; then
  LC_ALL=C grep -Fq -- "--force-webrtc-ip-handling-policy=disable_non_proxied_udp" "$tmpdir/bash-dry-run.txt" || fail "Bash dry-run missing keyless UDP guard"
  LC_ALL=C grep -Fq -- "--fingerprint-screen-width=" "$tmpdir/bash-dry-run.txt" || fail "Bash dry-run missing keyless screen alignment"
  if LC_ALL=C grep -aq -- "--fingerprint-webrtc-ip=" "$tmpdir/bash-dry-run.txt"; then
    fail "Bash dry-run claims unverified keyless exit-IP rewriting"
  fi
else
  LC_ALL=C grep -aq -- "--fingerprint-webrtc-ip=" "$tmpdir/bash-dry-run.txt" || fail "Bash dry-run missing --fingerprint-webrtc-ip"
fi
for identity_flag in \
  --fingerprint-brand= \
  --fingerprint-brand-version= \
  --fingerprint-gpu-vendor= \
  --fingerprint-gpu-renderer=
do
  if [[ "$identity_mode" == "native" ]]; then
    if LC_ALL=C grep -aq -- "$identity_flag" "$tmpdir/bash-dry-run.txt"; then
      fail "Bash dry-run overrides modern engine identity: $identity_flag"
    fi
  else
    LC_ALL=C grep -aq -- "$identity_flag" "$tmpdir/bash-dry-run.txt" \
      || fail "Bash dry-run missing legacy identity flag: $identity_flag"
  fi
done
if [[ "$identity_mode" == "native" ]]; then
  LC_ALL=C grep -Fq -- "--fingerprint-platform-version=15.5.0" "$tmpdir/bash-dry-run.txt" \
    || fail "Bash dry-run missing stable modern macOS platform version"
else
  LC_ALL=C grep -aq -- "--fingerprint-platform-version=" "$tmpdir/bash-dry-run.txt" \
    || fail "Bash dry-run missing legacy --fingerprint-platform-version"
fi
if LC_ALL=C grep -aq "沉浸式翻译" "$tmpdir/bash-dry-run.txt"; then
  fail "Bash dry-run default-loaded immersive translate"
fi

selftest_args=(--pair --headless --quiet --result-file "$tmpdir/report.json")
canvas_baseline_report="${CLOAK_CANVAS_BASELINE_REPORT:-}"
if [[ -z "$canvas_baseline_report" ]]; then
  engine_name="$(basename "$engine_dir")"
  if [[ "$engine_name" =~ ^chromium-([0-9]+([.][0-9]+){3,4})(-pro)?(-notrace)?$ ]]; then
    candidate_version="${BASH_REMATCH[1]}"
    candidate_gate_dir="$HOME/.cloakbrowser/update-gates/$engine_name"
    default_baseline="$candidate_gate_dir/baseline-${candidate_version}-contract-headless.json"
    if [[ -f "$default_baseline" ]]; then
      canvas_baseline_report="$default_baseline"
    fi
  fi
fi
if [[ -n "$canvas_baseline_report" ]]; then
  selftest_args+=(--canvas-baseline "$canvas_baseline_report")
fi
node "$ROOT/selftest/run-selftest.mjs" "${selftest_args[@]}"

printf 'PASS: CloakBrowser challenge contract holds for %s\n' "$ACCOUNT_NAME"
