#!/bin/bash
set -euo pipefail

if [[ "$(uname -s)" != "Darwin" ]]; then
  printf '%s\n' 'native Picker E2E requires macOS' >&2
  exit 1
fi

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
node - "$ROOT/cloak-picker/src-tauri/src/native_e2e.rs" <<'JS'
const fs = require('node:fs');
const source = fs.readFileSync(process.argv[2], 'utf8');
const driver = source.match(/const NATIVE_E2E_DRIVER: &str = r#"([\s\S]*?)"#;/)?.[1];
if (!driver) throw new Error('native E2E driver missing');
new Function(driver);
JS
APP="${CLOAK_PICKER_INSTALL_APP:-/Applications/Cloak Picker.app}"
[[ -d "$APP" ]] || { printf 'Picker app not found: %s\n' "$APP" >&2; exit 1; }
/usr/bin/codesign --verify --deep --strict "$APP"
bundle_id="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleIdentifier' "$APP/Contents/Info.plist")"
[[ "$bundle_id" == "local.cloak.picker" ]] || { printf 'unexpected bundle id: %s\n' "$bundle_id" >&2; exit 1; }
executable_name="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleExecutable' "$APP/Contents/Info.plist")"
executable="$APP/Contents/MacOS/$executable_name"
[[ -x "$executable" ]] || { printf 'Picker executable not found: %s\n' "$executable" >&2; exit 1; }

tmp="$(mktemp -d "${TMPDIR:-/tmp}/cloak-picker-native-e2e.XXXXXX")"
tmp_real="$(cd "$tmp" && pwd -P)"
case "$tmp_real" in
  /private/tmp/cloak-picker-native-e2e.*|/private/var/folders/*/T/cloak-picker-native-e2e.*) ;;
  *) printf '%s\n' 'native E2E fixture is outside the permitted temporary root' >&2; exit 1 ;;
esac
fixture_parent="$(dirname "$tmp_real")"
parent_identity="$(stat -f '%d:%i' "$fixture_parent")"
picker_pid=""
broker_pid=""
cleanup() {
  if [[ -n "$broker_pid" ]]; then kill "$broker_pid" 2>/dev/null || true; wait "$broker_pid" 2>/dev/null || true; fi
  if [[ -n "$picker_pid" ]] && kill -0 "$picker_pid" 2>/dev/null; then
    kill -TERM "$picker_pid" 2>/dev/null || true
    wait "$picker_pid" 2>/dev/null || true
  fi
  test "$(stat -f '%d:%i' "$fixture_parent")" = "$parent_identity"
  if [[ "${CLOAK_PICKER_NATIVE_E2E_KEEP_TMP:-}" != "1" ]]; then
    bash "$ROOT/packaging/recycle-paths.sh" "$tmp_real"
    test -d "$HOME/.Trash/$(basename "$tmp_real")"
    printf 'native-e2e-recovery=%s\n' "$HOME/.Trash/$(basename "$tmp_real")" >&2
  else
    printf 'native-e2e-temp=%s\n' "$tmp_real" >&2
  fi
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

browser_root="$tmp/browser"
version_dir="$browser_root/chromium-145.0.7632.109.2"
browser="$version_dir/Chromium.app/Contents/MacOS/Chromium"
account_base="$tmp/accounts/native-e2e-profile-root-with-a-deliberately-long-path-for-layout-verification/segment-one-for-real-webview-overflow/segment-two-for-real-webview-overflow/segment-three-for-real-webview-overflow"
account_dir="$account_base/native-e2e-account"
sync_account_dir="$account_base/native-e2e-sync-account"
close_account_dir="$account_base/native-e2e-auth-close-account"
success_account_dir="$account_base/native-e2e-work-profile"
report="$tmp/cloak-picker-native-e2e-report.json"
log="$tmp/picker.log"
mkdir -p "$(dirname "$browser")" "$account_dir" "$sync_account_dir" "$close_account_dir" "$success_account_dir"
/usr/bin/xcrun clang -framework AppKit -fblocks \
  "$ROOT/packaging/auth-browser-window-fixture.m" -o "$browser"
chmod 700 "$browser"
# Resolve current to a plain executable for the synthetic launch failure; real
# browsers still use their ordinary LaunchServices bundle path.
mv "$browser" "$version_dir/chromium-fixture"
ln -s "$version_dir/chromium-fixture" "$browser"
ln -s "$version_dir" "$browser_root/current"
cp "$version_dir/chromium-fixture" "$tmp/chromium-fixture-bin"
chmod 700 "$tmp/chromium-fixture-bin"
sha="$(shasum -a 256 "$browser" | awk '{print $1}')"
printf '%s  %s\n' "$sha" "$browser_root/current/Chromium.app/Contents/MacOS/Chromium" > "$browser_root/current.sha256"
chmod 600 "$browser_root/current.sha256"
printf '%s\n' '48152' > "$account_dir/.cloak-seed"
printf '%s\n' '1700000000000000' > "$account_dir/.cloak-created-at"
chmod 600 "$account_dir/.cloak-seed" "$account_dir/.cloak-created-at"
printf '%s\n' '48153' > "$sync_account_dir/.cloak-seed"
printf '%s\n' '1690000000000000' > "$sync_account_dir/.cloak-created-at"
chmod 600 "$sync_account_dir/.cloak-seed" "$sync_account_dir/.cloak-created-at"
touch "$sync_account_dir/.cloak-trashed"
printf '%s\n' '48154' > "$close_account_dir/.cloak-seed"
printf '%s\n' '1680000000000000' > "$close_account_dir/.cloak-created-at"
chmod 600 "$close_account_dir/.cloak-seed" "$close_account_dir/.cloak-created-at"
printf '%s\n' '48155' > "$success_account_dir/.cloak-seed"
printf '%s\n' '1670000000000000' > "$success_account_dir/.cloak-created-at"
chmod 600 "$success_account_dir/.cloak-seed" "$success_account_dir/.cloak-created-at"

# An isolated metadata-only Broker and synthetic OAuth provider exercise the
# real native click path without using a real account or OpenAI credentials.
cat > "$tmp/broker-fixture.py" <<'PYFIX'
import json, sys, time
import base64
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
class Handler(BaseHTTPRequestHandler):
    attempts = 0
    completed_grant = None
    reset_request_ids = set()
    metadata = {"key": "", "email": "native-e2e-sync-account", "account_id": "synthetic-account", "plan_type": "pro", "expires_at": 1900000000, "last_refresh_at": 1899000000, "generation": 2, "refresh_count": 0, "automatic_refresh_count": 0, "next_refresh_at": 1899900000, "next_retry_at": None, "error": None, "cpa_enabled": False, "cpa_synced_generation": 1, "cpa_sync_error": None, "cockpit_synced_generation": None}
    def do_GET(self) -> None:
        profile = Path(sys.argv[2]) / ".cloak-profile.json"
        if self.path.endswith("/credential"):
            # An unavailable credential must fail before opening Cockpit.
            self.send_response(409)
            self.send_header("Content-Type", "application/json")
            self.end_headers()
            self.wfile.write(json.dumps({"error": "reauth_required"}).encode())
            return
        if self.path.endswith("/quota"):
            value = Handler.completed_grant if Handler.completed_grant and self.path.split("/")[-2] == Handler.completed_grant["key"] else Handler.metadata
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.end_headers()
            self.wfile.write(json.dumps({"account_id": value["account_id"], "email": value["email"], "fetched_at": 1899000000, "generation": value["generation"], "windows": [{"name": "周", "used_percent": 0 if Handler.reset_request_ids else 16, "remaining_percent": 100 if Handler.reset_request_ids else 84, "reset_at": 1900003600, "limit_window_seconds": 604800}], "reset_count": 0 if Handler.reset_request_ids else 1, "reset_count_available": True}).encode())
            return
        rows = []
        if profile.exists():
            Handler.metadata["key"] = json.loads(profile.read_text())["profile_id"]
            rows = [Handler.metadata]
        if Handler.completed_grant is not None:
            rows.append(Handler.completed_grant)
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.end_headers()
        self.wfile.write(json.dumps(rows).encode())
    def do_POST(self) -> None:
        settings = json.loads(self.rfile.read(int(self.headers.get("Content-Length", "0"))))
        if self.path.endswith("/quota-reset"):
            if settings.get("account_id") != "synthetic-account" or not settings.get("redeem_request_id"):
                self.send_error(400)
                return
            request_id = settings["redeem_request_id"]
            outcome = "already_redeemed" if request_id in Handler.reset_request_ids else "reset"
            Handler.reset_request_ids.add(request_id)
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.end_headers()
            self.wfile.write(json.dumps({"outcome": outcome}).encode())
            return
        if self.path.endswith("/grant"):
            # Only disposable synthetic OAuth bytes from this test can arrive.
            profile_id = self.path.split("/")[-2]
            values = settings["tokens"]
            payload = values["_".join(("id", "token"))].split(".")[1]
            email = json.loads(base64.urlsafe_b64decode(payload + "=" * (-len(payload) % 4)))["email"]
            account_id = values["account_id"]
            current = Handler.completed_grant
            if current and (current["key"] != profile_id or current["account_id"] != account_id):
                self.send_error(409)
                return
            Handler.completed_grant = {**Handler.metadata, "key": profile_id, "email": email, "account_id": account_id, "generation": current["generation"] + 1 if current else 1, "cpa_enabled": False, "cpa_synced_generation": None, "cpa_sync_error": None}
            time.sleep(1)
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.end_headers()
            self.wfile.write(json.dumps(Handler.completed_grant).encode())
            return
        if self.path.endswith("/reset"):
            current = Handler.completed_grant
            if not current or self.path.split("/")[-2] != current["key"]:
                self.send_error(404)
                return
            Handler.completed_grant = None
            receipt = {"key": current["key"], "old_email": current["email"], "archived": True, "cpa_archived_files": 0}
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.end_headers()
            self.wfile.write(json.dumps(receipt).encode())
            return
        if self.path.endswith("/cpa") and settings.get("enabled") is False:
            Handler.metadata["cpa_enabled"] = False
            Handler.metadata["cpa_projection_removed"] = True
            Handler.metadata["cpa_sync_error"] = None
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.end_headers()
            self.wfile.write(json.dumps(Handler.metadata).encode())
            return
        if not self.path.endswith("/cpa") or settings.get("enabled") is not True:
            self.send_error(400)
            return
        Handler.attempts += 1
        Handler.metadata["cpa_enabled"] = True
        Handler.metadata["cpa_projection_removed"] = False
        Handler.metadata["cpa_sync_error"] = "storage" if Handler.attempts == 1 else None
        if Handler.attempts > 1:
            Handler.metadata["cpa_synced_generation"] = Handler.metadata["generation"]
        time.sleep(0.2)
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.end_headers()
        self.wfile.write(json.dumps(Handler.metadata).encode())
    def log_message(self, *args) -> None: pass
server = HTTPServer(("127.0.0.1", 0), Handler)
Path(sys.argv[1]).write_text(json.dumps({"endpoint": f"http://127.0.0.1:{server.server_port}", "admin_key": "synthetic-native-e2e-key-000000000000"}))
server.serve_forever()
PYFIX
connection="$(dirname "$account_base")/.notrace-broker-client.json"
python3 "$tmp/broker-fixture.py" "$connection" "$sync_account_dir" >"$tmp/broker.log" 2>&1 &
broker_pid="$!"
for attempt in $(seq 1 50); do [[ -s "$connection" ]] && break; sleep 0.1; done
[[ -s "$connection" ]] || { printf '%s\n' 'fixture broker failed to start' >&2; exit 1; }
cat > "$tmp/codex-fixture" <<'PYFIX'
#!/usr/bin/env python3
import base64, json, os, sys, time
from pathlib import Path
home = Path(os.environ["CODEX_HOME"])
account_base = Path(os.environ["CLOAK_ACCOUNT_BASE"])
profile = account_base / "native-e2e-work-profile"
login_count = profile / ".native-auth-logins"
email = ""
events = home.parent / ".native-auth-events"
def trace(event):
    with events.open("a") as log:
        log.write(f"{time.monotonic():.3f} {event}\n")
def emit(value):
    print(json.dumps(value), flush=True)
def jwt(value):
    return "synthetic." + base64.urlsafe_b64encode(json.dumps(value).encode()).decode().rstrip("=") + ".signature"
for line in sys.stdin:
    message = json.loads(line)
    if message.get("method") == "initialize":
        result = {}
    elif message.get("method") == "account/login/start":
        result = {"loginId": "native-e2e", "authUrl": "https://auth.openai.com/oauth/authorize?state=synthetic"}
        trace("login-start")
        phases = profile / ".native-auth-window-phases"
        attempt = int(login_count.read_text()) + 1 if login_count.exists() else 1
        if phases.exists() and attempt == 1:
            phases.rename(phases.with_name(phases.name + ".previous"))
        emit({"id": message["id"], "result": result})
        deadline = time.monotonic() + 30
        while attempt == 1 and (not phases.exists() or "close" not in phases.read_text().splitlines()):
            if time.monotonic() >= deadline:
                raise RuntimeError("synthetic browser did not close")
            time.sleep(0.05)
        if attempt == 1:
            trace("window-closed")
            time.sleep(4.2)
        test_domain = ".".join(("example", "test"))
        email = {1: "native-e2e-auth-confirmed@" + test_domain, 2: "native-e2e-auth-renamed@" + test_domain, 3: "native-e2e-auth-switched@" + test_domain}[attempt]
        account_id = "synthetic-account" if attempt < 3 else "synthetic-replacement"
        expiry = int(time.time()) + 864000
        access = jwt({"exp": expiry, "https://api.openai.com/profile": {"email": email}, "https://api.openai.com/auth": {"chatgpt_plan_type": "pro"}})
        tokens = {"_".join(("access", "token")): access, "_".join(("id", "token")): jwt({"email": email, "exp": expiry}), "_".join(("refresh", "token")): f"synthetic-native-success-{attempt}", "account_id": account_id}
        (home / "auth.json").write_text(json.dumps({"auth_mode": "chatgpt", "tokens": tokens}))
        os.chmod(home / "auth.json", 0o600)
        login_count.write_text(str(attempt))
        trace("credentials-written")
        emit({"method": "account/login/completed", "params": {"loginId": "native-e2e", "success": True}})
        trace("success-sent")
        continue
    elif message.get("method") == "account/read":
        trace("account-read")
        result = {"account": {"type": "chatgpt", "email": email, "planType": "pro"}, "requiresOpenaiAuth": True}
    else:
        continue
    emit({"id": message["id"], "result": result})
PYFIX
chmod 700 "$tmp/codex-fixture"
# Keep the synthetic profiles recoverable even when the permanent-delete UI
# test removes them. No live account tree or real credentials are copied.
/usr/bin/ditto "$tmp/accounts" "$tmp/profile-recovery"
printf '%s\n' 'outside-account-root-sentinel' > "$tmp/outside-account-root-sentinel"
CLOAK_SKIP_GEO=1 \
CLOAK_AUTH_TEST_TIMED=1 \
CLOAK_AUTH_TEST_SINGLETON=1 \
CLOAK_AUTH_FIXTURE_PROFILE_GATE=1 \
CLOAK_CODEX_BINARY="$tmp/codex-fixture" \
CLOAK_BROWSER_BIN="$tmp/chromium-fixture-bin" \
CLOAK_ACCOUNT_BASE="$account_base" \
CLOAK_BROWSER_ROOT="$browser_root" \
CLOAK_EXTENSION_SOURCE="$ROOT/extension/cloak-companion" \
CLOAK_PICKER_LOCK="$tmp/picker.lock" \
CLOAK_PICKER_NATIVE_E2E_REPORT="$report" \
CLOAK_REPO_ROOT="$ROOT" \
  "$executable" >"$log" 2>&1 &
picker_pid="$!"

if ! xcrun swift "$ROOT/packaging/picker-native-window-check.swift" "$picker_pid"; then
  if kill -0 "$picker_pid" 2>/dev/null; then
    printf '%s\n' 'Picker is running but has no visible native window.' >&2
  else
    printf '%s\n' 'Picker exited before its native window became visible.' >&2
  fi
  sed -n '1,100p' "$log" >&2
  exit 1
fi

attempt=0
while [[ ! -s "$report" ]] && [[ "$attempt" -lt 450 ]]; do
  if ! kill -0 "$picker_pid" 2>/dev/null; then
    printf '%s\n' 'Picker exited before producing the native E2E report:' >&2
    sed -n '1,160p' "$log" >&2
    exit 1
  fi
  sleep 0.2
  attempt=$((attempt + 1))
done
[[ -s "$report" ]] || { printf '%s\n' 'native Picker E2E report timed out' >&2; sed -n '1,160p' "$log" >&2; exit 1; }

node -e '
  const fs = require("fs");
  const report = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
  const required = [
    "renewal-pane-visible-search",
    "renewal-search-authorize-seat-error",
    "renewal-header-active-and-trash-launch",
    "cpa-sync-pending-retry-success",
    "cpa-pause-removes-managed-object",
    "cpa-explicit-sync-recreates-object",
    "native-cockpit-import-layout-and-order",
    "native-quota-weekly-only-progress",
    "native-quota-semantic-colors",
    "native-quota-reset-confirm-and-refresh",
    "native-auth-browser-close-stops-and-retry-recovers",
    "native-auth-reuses-existing-profile-tab",
    "native-auth-success-after-browser-close-retained",
    "native-auth-first-login-replaces-custom-name-with-email",
    "native-auth-same-account-email-change",
    "native-auth-switch-without-closing-browser",
    "searched-account-context-preserves-selection",
    "account-context-submenu-and-restore",
    "bulk-workspace-large-actions",
    "account-tab-aria-controls",
    "account-tab-keyboard-focus",
    "path-ellipsis-copy-source",
    "path-copy-action",
    "runtime-source-provenance",
    "close-all-native-command",
    "migration-tab-keyboard-aria-controls",
    "native-tag-membership-counts-and-navigation",
    "native-tag-delete-removes-members-preserves-accounts",
    "native-tag-permanent-delete-accounts-and-tag",
    "account-delete-native-confirmation",
    "rename-running-account-closes-window",
  ];
  const missing = required.filter((check) => !report.checks.includes(check));
  if (!report.passed || report.error || missing.length) {
    throw new Error(JSON.stringify({ report, missing }));
  }
' "$report"

printf '%s\n' 'native Picker E2E checks passed'
test "$(stat -f '%d:%i' "$fixture_parent")" = "$parent_identity"
test "$(< "$tmp/outside-account-root-sentinel")" = 'outside-account-root-sentinel'
test -d "$tmp/profile-recovery"
